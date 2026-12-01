package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"reflect"
	"runtime"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	jsonserializer "k8s.io/apimachinery/pkg/runtime/serializer/json"
	"k8s.io/apimachinery/pkg/runtime/serializer/streaming"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
	restclientwatch "k8s.io/client-go/rest/watch"
)

// watchStreamSerializer is the serializer client-go's dynamic client decodes a watch event's envelope with.
func watchStreamSerializer(t testing.TB) k8sruntime.Serializer {
	t.Helper()
	for _, info := range dynamic.ConfigFor(&rest.Config{}).NegotiatedSerializer.SupportedMediaTypes() {
		if info.MediaType == k8sruntime.ContentTypeJSON && info.StreamSerializer != nil {
			return info.StreamSerializer.Serializer
		}
	}
	t.Fatal("no JSON stream serializer")
	return nil
}

// frameRecorder is a decoder that keeps the frames the streaming decoder gives it.
type frameRecorder struct{ frames [][]byte }

func (r *frameRecorder) Decode(data []byte, _ *schema.GroupVersionKind, into k8sruntime.Object) (k8sruntime.Object, *schema.GroupVersionKind, error) {
	r.frames = append(r.frames, append([]byte(nil), data...))
	return into, nil, nil
}

// chunkReader gives its bytes in pieces of 1 to 40 bytes, as a stream's DATA frames come.
type chunkReader struct {
	b []byte
	r *rand.Rand
}

func (c *chunkReader) Read(p []byte) (int, error) {
	if len(c.b) == 0 {
		return 0, io.EOF
	}
	n := min(len(p), len(c.b), 1+c.r.Intn(40))
	copy(p, c.b[:n])
	c.b = c.b[n:]
	return n, nil
}

func (c *chunkReader) Close() error { return nil }

// framedBy reads stream through client-go's streaming decoder framed by framer: the frames and the error it ended with.
func framedBy(framer k8sruntime.Framer, stream []byte, seed int64) ([][]byte, error) {
	rec := &frameRecorder{}
	d := streaming.NewDecoder(framer.NewFrameReader(&chunkReader{b: stream, r: rand.New(rand.NewSource(seed))}), rec)
	for {
		if _, _, err := d.Decode(nil, &metav1.WatchEvent{}); err != nil {
			return rec.frames, err
		}
	}
}

// randomFrame is a JSON object as a watch sends one, or with the space and the strings a stream may hold.
func randomFrame(r *rand.Rand, i int) []byte {
	var b []byte
	switch r.Intn(5) {
	case 0:
		b = watchPodJSON(i)
	case 1:
		b = memNodeJSON(i)
	case 2:
		b = memDeploymentJSON(i)
	default:
		obj := map[string]interface{}{"type": "MODIFIED", "object": randomJSON(r, 4), "x": []interface{}{randomJSON(r, 3), "{\"}\\", "\u007b"}}
		b, _ = json.Marshal(obj)
	}
	if r.Intn(4) == 0 {
		var out bytes.Buffer
		_ = json.Indent(&out, b, "", " \t")
		b = out.Bytes()
	}
	return b
}

// The row framer gives the streaming decoder the frames json.Framer gives it, and ends the stream as it does, over
// random streams read in random pieces: whole, cut between two frames and cut inside one.
func TestTheRowFramerFramesWhatJSONFramerFrames(t *testing.T) {
	r := rand.New(rand.NewSource(11))
	spaces := []string{"", "\n", " \t\r\n", "\n\n"}
	for run := range 300 {
		var stream []byte
		var starts, ends []int
		for i := range 1 + r.Intn(6) {
			stream = append(stream, spaces[r.Intn(len(spaces))]...)
			starts = append(starts, len(stream))
			stream = append(stream, randomFrame(r, i)...)
			ends = append(ends, len(stream))
		}
		stream = append(stream, spaces[r.Intn(len(spaces))]...)
		inside := starts[0] + 1 + r.Intn(ends[0]-starts[0]-1)
		cuts := map[string][]byte{"whole": stream, "between": stream[:ends[0]], "inside": stream[:inside]}
		for name, s := range cuts {
			want, wantErr := framedBy(jsonserializer.Framer, s, int64(run))
			got, gotErr := framedBy(rowFramer{jsonserializer.Framer}, s, int64(run))
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("run %d %s: %d frames, json.Framer %d\n got %q\nwant %q", run, name, len(got), len(want), got, want)
			}
			if !errors.Is(gotErr, wantErr) && !(errors.Is(gotErr, io.ErrUnexpectedEOF) && errors.Is(wantErr, io.ErrUnexpectedEOF)) {
				t.Fatalf("run %d %s: ended with %v, json.Framer with %v", run, name, gotErr, wantErr)
			}
			if name == "inside" && !errors.Is(gotErr, io.ErrUnexpectedEOF) {
				t.Fatalf("run %d: a stream cut inside a frame ended with %v, want io.ErrUnexpectedEOF", run, gotErr)
			}
			if name != "inside" && gotErr != io.EOF {
				t.Fatalf("run %d %s: ended with %v, want io.EOF", run, name, gotErr)
			}
		}
	}
}

// A value that is no object or array ends the stream with an error, as the event decoder ends json.Framer's frame of it.
func TestAStreamValueThatIsNoObjectEndsTheStream(t *testing.T) {
	for _, s := range []string{`1`, `"text"`, `true`, `{"type":"ADDED","object":{}} 7`, `}`} {
		frames, err := framedBy(rowFramer{jsonserializer.Framer}, []byte(s), 1)
		if err == nil || err == io.EOF {
			t.Errorf("%s: ended with %v after %d frames, want an error", s, err, len(frames))
		}
	}
}

// The event envelope is the metav1.WatchEvent client-go's serializer decodes, its object the same bytes, for the frames
// it takes apart and, through that serializer, for the others.
func TestTheEventEnvelopeIsTheWatchEventClientGoDecodes(t *testing.T) {
	plain := watchStreamSerializer(t)
	env := eventEnvelope{plain}
	cases := []string{
		`{"type":"ADDED","object":{"kind":"Pod","apiVersion":"v1","metadata":{"name":"a"}}}`,
		`{"object":{"kind":"Pod"},"type":"MODIFIED"}`,
		` { "type" : "DELETED" , "object" : { "a" : [ 1 , 2 ] } } `,
		`{"type":"BOOKMARK","object":{"kind":"Pod","apiVersion":"v1","metadata":{"resourceVersion":"12"}}}`,
		`{"type":"ERROR","object":{"kind":"Status","apiVersion":"v1","status":"Failure","code":410,"reason":"Expired"}}`,
		`{"type":"ADDED","object":"text"}`,
		`{"type":"ADDED","object":null}`,
		`{"type":"ADDED"}`,
		`{"object":{}}`,
		`{"type":"SOMETHING","object":{}}`,
		`{"type":"ADD\u0045D","object":{}}`,
		`{"\u0074ype":"ADDED","object":{"a":1}}`,
		`{"type":"ADDED","object":{"a":1},"type":"DELETED"}`,
		`{"type":"ADDED","object":{"a":1},"object":{"b":2}}`,
		`{"type":"ADDED","object":{},"kind":"Pod"}`,
		`{"type":"ADDED","object":{},"extra":1}`,
		`{"Type":"ADDED","object":{}}`,
		`{"type":1,"object":{}}`,
		`{"type":"ADDED","object":{"a":tru}}`,
		`{"type":"ADDED","object":{"a":"\u007b}"}}`,
		`[{"type":"ADDED","object":{}}]`,
		`{"type":"ADDED","object":{}}}`,
	}
	r := rand.New(rand.NewSource(5))
	for i := range 200 {
		cases = append(cases, string(randomFrame(r, i)))
	}
	for _, data := range cases {
		var want, got metav1.WatchEvent
		wantRes, _, wantErr := plain.Decode([]byte(data), nil, &want)
		res, _, gotErr := env.Decode([]byte(data), nil, &got)
		if (gotErr == nil) != (wantErr == nil) {
			t.Fatalf("%s: error %v, client-go's %v", data, gotErr, wantErr)
		}
		if gotErr != nil {
			continue
		}
		if (res == &got) != (wantRes == &want) {
			t.Fatalf("%s: decoded into the event %v, client-go's %v", data, res == &got, wantRes == &want)
		}
		if got.Type != want.Type || !bytes.Equal(got.Object.Raw, want.Object.Raw) || got.Object.Object != nil || want.Object.Object != nil {
			t.Fatalf("%s:\n got %q %q\nwant %q %q", data, got.Type, got.Object.Raw, want.Type, want.Object.Raw)
		}
	}
}

// oldRowWatchClient is newRowWatchClient before watch_frames.go: client-go's framer and envelope.
func oldRowWatchClient(t testing.TB, cfg *rest.Config) dynamic.Interface {
	t.Helper()
	c := dynamic.ConfigFor(watchStreamConfig(cfg, 0))
	c.ContentType, c.AcceptContentTypes = k8sruntime.ContentTypeJSON, k8sruntime.ContentTypeJSON
	var infos []k8sruntime.SerializerInfo
	for _, info := range c.NegotiatedSerializer.SupportedMediaTypes() {
		if info.MediaType == k8sruntime.ContentTypeJSON {
			info.Serializer = rowSerializer{Serializer: info.Serializer, shapeOf: rowShapes}
			infos = append(infos, info)
		}
	}
	c.NegotiatedSerializer = rowNegotiator{NegotiatedSerializer: c.NegotiatedSerializer, infos: infos}
	c.GroupVersion = nil
	c.APIPath = "/if-you-see-this-search-for-the-break"
	rc, err := rest.UnversionedRESTClientFor(c)
	if err != nil {
		t.Fatal(err)
	}
	return dynamic.New(rc)
}

type seenEvent struct {
	Type   watch.EventType
	Object k8sruntime.Object
}

func watchAll(t *testing.T, d dynamic.Interface) []seenEvent {
	t.Helper()
	w, err := d.Resource(schema.GroupVersionResource{Version: "v1", Resource: "pods"}).Namespace("bulk").Watch(context.Background(), metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Stop()
	var seen []seenEvent
	for e := range w.ResultChan() {
		seen = append(seen, seenEvent{e.Type, e.Object})
	}
	return seen
}

// A watch through the row client gives the events the row client gave before its stream was framed apart: the same
// types and the same objects, a bookmark, a Status of an expired version and a stream that ends inside an event.
func TestARowWatchGivesTheEventsItGaveWithClientGosFramer(t *testing.T) {
	var stream bytes.Buffer
	for i := range 40 {
		stream.Write(watchPodJSON(i))
		stream.WriteByte('\n')
	}
	stream.WriteString(`{"type":"BOOKMARK","object":{"kind":"Pod","apiVersion":"v1","metadata":{"resourceVersion":"2000","annotations":{"k8s.io/initial-events-end":"true"}}}}` + "\n")
	modified := bytes.Replace(watchPodJSON(3), []byte(`"ADDED"`), []byte(`"MODIFIED"`), 1)
	stream.Write(modified)
	stream.WriteString(`{"type":"ERROR","object":{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"too old resource version","reason":"Expired","code":410}}` + "\n")
	cut := watchPodJSON(99)
	stream.Write(cut[:len(cut)/2])
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(stream.Bytes())
	}))
	defer server.Close()
	cfg := &rest.Config{Host: server.URL, QPS: -1}
	newClient, err := newRowWatchClient(cfg, rowShapes, 0)
	if err != nil {
		t.Fatal(err)
	}
	got, want := watchAll(t, newClient), watchAll(t, oldRowWatchClient(t, cfg))
	if len(want) != 43 {
		t.Fatalf("client-go's framer gave %d events, want 43", len(want))
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%d events, before %d", len(got), len(want))
	}
	if _, ok := got[0].Object.(*unstructured.Unstructured); !ok {
		t.Fatalf("an event's object is %T", got[0].Object)
	}
}

// heapAfter is the live heap after a collection, with keep alive until it is read.
func heapAfter(keep any) uint64 {
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	runtime.KeepAlive(keep)
	return m.HeapAlloc
}

// An open watch that has read its events keeps frameReadAhead of its stream, not the buffer encoding/json's decoder
// grew to its largest event: 300 watches of pods that each read one event.
func TestAnOpenWatchKeepsLittleOfItsStreamBetweenEvents(t *testing.T) {
	const watches = 300
	event := append(watchPodJSON(1), '\n')
	held := func(framer k8sruntime.Framer) float64 {
		decoders := make([]streaming.Decoder, watches)
		before := heapAfter(nil)
		for i := range decoders {
			decoders[i] = streaming.NewDecoder(framer.NewFrameReader(io.NopCloser(bytes.NewReader(event))), &frameRecorder{})
			if _, _, err := decoders[i].Decode(nil, &metav1.WatchEvent{}); err != nil {
				t.Fatal(err)
			}
		}
		return float64(heapAfter(decoders)-before) / watches
	}
	plain, rows := held(jsonserializer.Framer), held(rowFramer{jsonserializer.Framer})
	t.Logf("a watch of pods holds %.0f bytes of its stream with json.Framer, %.0f with the row framer (event %d bytes)", plain, rows, len(event))
	if rows > plain-1024 {
		t.Errorf("the row framer holds %.0f bytes a watch, json.Framer %.0f: want 1 KiB less at least", rows, plain)
	}
}

// BenchmarkWatchEventDecode decodes 1 000 pod events as a watch of the row client does, through client-go's framer and
// envelope and through the row ones.
func BenchmarkWatchEventDecode(b *testing.B) {
	var stream bytes.Buffer
	for i := range 1000 {
		stream.Write(watchPodJSON(i))
		stream.WriteByte('\n')
	}
	object := rowSerializer{Serializer: wholeDecoder(b), shapeOf: rowShapes}
	plain := watchStreamSerializer(b)
	for _, c := range []struct {
		name   string
		framer k8sruntime.Framer
		env    k8sruntime.Decoder
	}{{"client-go", jsonserializer.Framer, plain}, {"rows", rowFramer{jsonserializer.Framer}, eventEnvelope{plain}}} {
		b.Run(c.name, func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(stream.Len()))
			for b.Loop() {
				d := restclientwatch.NewDecoder(streaming.NewDecoder(c.framer.NewFrameReader(io.NopCloser(bytes.NewReader(stream.Bytes()))), c.env), object)
				n := 0
				for {
					_, _, err := d.Decode()
					if err == io.EOF {
						break
					}
					if err != nil {
						b.Fatal(err)
					}
					n++
				}
				if n != 1000 {
					b.Fatalf("%d events", n)
				}
			}
		})
	}
}
