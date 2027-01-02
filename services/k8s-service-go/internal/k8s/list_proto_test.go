package k8s

// The list GETs of the screens read the API server's protobuf, and JSON from what has none (list_proto.go).

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"testing/iotest"

	"google.golang.org/protobuf/encoding/protowire"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	configmaprow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/configmap"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/podrow"
	pvcrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/pvc"
)

var screenItems = map[string]itemRow{
	"deployments":            deploymentItem,
	"configmaps":             {configmaprow.RowOfProto, configmaprow.RowOfJSON},
	"persistentvolumeclaims": {pvcrow.RowOfProto, pvcrow.RowOfJSON},
	"pods":                   {podrow.RowOfProto, podrow.RowOfJSON},
}

// readBody reads body as a list of resource, and says how many rows it gave.
func readBody(body io.Reader, resource string) (int, metav1.ListMeta, error) {
	n, row := 0, screenItems[resource]
	meta, err := eachItemOf(body,
		func(raw []byte) error { n++; _, err := row.proto(raw); return err },
		func(raw []byte) error { n++; _, err := row.json(raw); return err })
	return n, meta, err
}

func TestTheScreenListsAskForProtobufFirst(t *testing.T) {
	api := &screenListAPI{}
	s := api.service(t)
	r := rand.New(rand.NewSource(31))
	for _, resource := range screenListResources {
		api.set(t, resource, randomList(r, resource, 2))
	}
	ctx := context.Background()
	for _, resource := range screenListResources {
		if _, err := screenRows(s, resource, "demo"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.GetAllDeployments(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetAllPods(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := listWorkloadItems(ctx, s.clientsetCtx(ctx), WorkloadDeployments, "demo", func(int, *int64, bool) error { return nil }); err != nil {
		t.Fatal(err)
	}
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.accepts) != 7 {
		t.Fatalf("%d requests for 7 reads: %q", len(api.accepts), api.accepts)
	}
	for _, a := range api.accepts {
		if !strings.HasSuffix(a, " application/vnd.kubernetes.protobuf,application/json") {
			t.Errorf("a list GET asked with Accept %q", a)
		}
	}
}

// A string that is not UTF-8, which the API server's protobuf carries as stored and its JSON writes as U+FFFD, gives
// the same answer either way.
func TestAScreenListStringThatIsNotUTF8ReadsAsItsJSON(t *testing.T) {
	words := fillWords
	t.Cleanup(func() { fillWords = words })
	fillWords = []string{"a\xffb", "\xc3", "é"}
	r := rand.New(rand.NewSource(32))
	api := &screenListAPI{}
	s := api.service(t)
	for _, resource := range screenListResources {
		api.set(t, resource, randomList(r, resource, 40))
		api.jsonOnly = false
		fromProto, err := screenRows(s, resource, "demo")
		if err != nil {
			t.Fatal(resource, err)
		}
		api.jsonOnly = true
		fromJSON, err := screenRows(s, resource, "demo")
		if err != nil {
			t.Fatal(resource, err)
		}
		if g, w := rowsJSON(t, fromProto), rowsJSON(t, fromJSON); g != w {
			t.Errorf("%s:\n from protobuf %.600s\n from JSON     %.600s", resource, g, w)
		}
	}
}

// An answer cut anywhere is an error or, cut after the whole list, the whole list; a changed byte is an error or a
// list, never a panic.
func TestAProtobufListCutShortOrChanged(t *testing.T) {
	r := rand.New(rand.NewSource(33))
	for _, resource := range screenListResources {
		body := encodeAs(t, randomList(r, resource, 4), screenListGV[resource], kruntime.ContentTypeProtobuf)
		if n, _, err := readBody(bytes.NewReader(body), resource); n != 4 || err != nil {
			t.Fatal(resource, n, err)
		}
		open := 0
		for end := range len(body) {
			if n, _, err := readBody(bytes.NewReader(body[:end]), resource); err == nil {
				open++
				if n != 4 {
					t.Errorf("%s cut at %d of %d: %d items and no error", resource, end, len(body), n)
				}
			}
		}
		if open > 2 { // the envelope's two empty fields after the list
			t.Errorf("%s: %d cuts of %d read with no error", resource, open, len(body))
		}
		for range 5000 {
			b := bytes.Clone(body)
			for range 1 + r.Intn(3) {
				b[r.Intn(len(b))] = byte(r.Intn(256))
			}
			_, _, _ = readBody(bytes.NewReader(b), resource)
		}
	}
}

// A read that fails part way keeps its own error, as the JSON read does: the caller tells a deadline from a bad answer
// by it.
func TestAListReadThatFailsKeepsItsError(t *testing.T) {
	r := rand.New(rand.NewSource(34))
	list := randomList(r, "deployments", 4)
	stopped := errors.New("stopped")
	for _, mediaType := range []string{kruntime.ContentTypeProtobuf, kruntime.ContentTypeJSON} {
		body := encodeAs(t, list, appsv1.SchemeGroupVersion, mediaType)
		for _, end := range []int{0, 2, 4, 5, 20, len(body) / 2, len(body) - 5} {
			read := io.MultiReader(bytes.NewReader(body[:end]), iotest.ErrReader(stopped))
			if _, _, err := readBody(read, "deployments"); !errors.Is(err, stopped) {
				t.Errorf("%s failing at %d: %v", mediaType, end, err)
			}
		}
	}
}

// A length far past what follows is an error, and no room is made for it before its bytes come.
func TestAProtobufListLengthThatLiesTakesNoRoom(t *testing.T) {
	huge := append(append([]byte{}, protoMagic...), 0x12)
	huge = protowire.AppendVarint(huge, 1<<40)
	huge = append(huge, 0x12)
	huge = protowire.AppendVarint(huge, 1<<39)
	huge = append(huge, "short"...)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, _, err := readBody(bytes.NewReader(huge), "deployments")
	runtime.ReadMemStats(&after)
	if !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Errorf("a list shorter than its length: %v", err)
	}
	if got := after.TotalAlloc - before.TotalAlloc; got > 1<<20 {
		t.Errorf("%d bytes taken for it", got)
	}
	past := append(append([]byte{}, protoMagic...), 0x12, 2, 0x12, 100) // an item longer than its list
	// enough follows for the item to be read, so only the list's own length says it is wrong
	past = append(past, make([]byte, 200)...)
	if _, _, err := readBody(bytes.NewReader(past), "deployments"); !errors.Is(err, errNotAProtoList) {
		t.Errorf("an item past its list: %v", err)
	}
}

// Fields a later server may add, in the envelope, the list and the item, are passed over; the list's metadata is read
// and a list of nothing is an empty one.
func TestAProtobufListWithMoreFieldsAndWithNone(t *testing.T) {
	extra := func(b []byte) []byte {
		b = protowire.AppendBytes(protowire.AppendTag(b, 901, protowire.BytesType), []byte("later"))
		b = protowire.AppendVarint(protowire.AppendTag(b, 902, protowire.VarintType), 7)
		b = protowire.AppendFixed32(protowire.AppendTag(b, 903, protowire.Fixed32Type), 7)
		return protowire.AppendFixed64(protowire.AppendTag(b, 904, protowire.Fixed64Type), 7)
	}
	d := appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "a", Namespace: "demo"}}
	item, err := d.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	remaining := int64(9)
	meta, err := (&metav1.ListMeta{ResourceVersion: "42", Continue: "next", RemainingItemCount: &remaining}).Marshal()
	if err != nil {
		t.Fatal(err)
	}
	envelope := func(list []byte) []byte {
		b := extra(append([]byte{}, protoMagic...))
		return extra(protowire.AppendBytes(protowire.AppendTag(b, 2, protowire.BytesType), list))
	}
	list := protowire.AppendBytes(protowire.AppendTag(extra(nil), 1, protowire.BytesType), meta)
	n, got, err := readBody(bytes.NewReader(envelope(extra(protowire.AppendBytes(protowire.AppendTag(list, 2, protowire.BytesType), extra(item))))), "deployments")
	if err != nil || n != 1 || got.ResourceVersion != "42" || got.Continue != "next" || got.RemainingItemCount == nil || *got.RemainingItemCount != 9 {
		t.Errorf("%d items, %+v, %v", n, got, err)
	}
	api := &screenListAPI{}
	s := api.service(t)
	for _, resource := range screenListResources {
		api.set(t, resource, randomList(rand.New(rand.NewSource(35)), resource, 0))
		rows, err := screenRows(s, resource, "demo")
		if err != nil || rows == nil || len(rows) != 0 {
			t.Errorf("%s of nothing: %#v, %v", resource, rows, err)
		}
	}
}

// A refusal, and a continue token the API server no longer takes, are the same errors whether it answers in protobuf,
// in JSON, or in JSON that names no content type (a server in front of it).
func TestAScreenListRefusalReadsAsBefore(t *testing.T) {
	for _, c := range []struct {
		code    int32
		reason  metav1.StatusReason
		message string
		is      func(error) bool
	}{
		{http.StatusForbidden, metav1.StatusReasonForbidden, `pods is forbidden: User "a" cannot list resource "pods"`, apierrors.IsForbidden},
		{http.StatusGone, metav1.StatusReasonExpired, "the provided continue parameter is too old", apierrors.IsResourceExpired},
	} {
		status := &metav1.Status{Status: metav1.StatusFailure, Code: c.code, Reason: c.reason, Message: c.message}
		for _, form := range []string{kruntime.ContentTypeProtobuf, kruntime.ContentTypeJSON, ""} {
			mediaType := form
			if mediaType == "" {
				mediaType = kruntime.ContentTypeJSON
			}
			body := encodeAs(t, status, corev1.SchemeGroupVersion, mediaType)
			var asked atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				asked.Add(1)
				if form == "" {
					w.Header()["Content-Type"] = nil
				} else {
					w.Header().Set("Content-Type", form)
				}
				w.WriteHeader(int(c.code))
				_, _ = w.Write(body)
			}))
			cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
			if err != nil {
				t.Fatal(err)
			}
			s := &Service{}
			s.defaultBundle.Store(&clientBundle{clientset: cs})
			for _, resource := range screenListResources {
				_, err := screenRows(s, resource, "demo")
				var api apierrors.APIStatus
				if !c.is(err) || !errors.As(err, &api) || api.Status().Message != c.message {
					t.Errorf("%d in %q, %s: %v", c.code, form, resource, err)
				}
				// a refusal is not asked again
				if n := asked.Swap(0); n != 1 {
					t.Errorf("%d in %q, %s: %d requests", c.code, form, resource, n)
				}
			}
			srv.Close()
		}
	}
}

// A paged read takes each next page with the continue token of the page in protobuf, and a token the API server no
// longer takes fails it.
func TestAPagedScreenListInProtobuf(t *testing.T) {
	page := func(name, next string) []byte {
		l := &corev1.PodList{ListMeta: metav1.ListMeta{Continue: next}, Items: []corev1.Pod{{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "demo"}}}}
		return encodeAs(t, l, corev1.SchemeGroupVersion, kruntime.ContentTypeProtobuf)
	}
	expired := encodeAs(t, &metav1.Status{Status: metav1.StatusFailure, Code: http.StatusGone, Reason: metav1.StatusReasonExpired, Message: "too old"},
		corev1.SchemeGroupVersion, kruntime.ContentTypeProtobuf)
	gone := false
	pages := map[string][]byte{"": page("one", "c1"), "c1": page("two", "")}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", kruntime.ContentTypeProtobuf)
		cont := r.URL.Query().Get("continue")
		if gone && cont != "" {
			w.WriteHeader(http.StatusGone)
			_, _ = w.Write(expired)
			return
		}
		_, _ = w.Write(pages[cont])
	}))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	rows, err := s.GetPods(context.Background(), "demo", "")
	if err != nil || len(rows) != 2 || rows[0]["name"] != "one" || rows[1]["name"] != "two" {
		t.Fatalf("%v %v", rows, err)
	}
	gone = true
	if _, err := s.GetPods(context.Background(), "demo", ""); !apierrors.IsResourceExpired(err) {
		t.Errorf("a continue token too old: %v", err)
	}
}

// Over a list of ordinary objects (labels, kubectl's copy of the object, a pod template) the protobuf read takes no
// more memory than the JSON read.
func TestAProtobufListTakesNoMoreMemoryThanJSON(t *testing.T) {
	copyOf := strings.Repeat(`{"name":"x","value":"y"},`, 60)
	l := &appsv1.DeploymentList{}
	for i := range 500 {
		d := appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("orders-%04d", i), Namespace: "demo",
			Labels: map[string]string{"app": "orders", "team": "commerce"}, Annotations: map[string]string{"kubectl.kubernetes.io/last-applied-configuration": copyOf}}}
		d.Spec.Selector = &metav1.LabelSelector{MatchLabels: d.Labels}
		d.Spec.Template.Spec.Containers = []corev1.Container{{Name: "app", Image: "registry.example.com/orders/api:1.42.0",
			Env:       []corev1.EnvVar{{Name: "URL", Value: "https://orders.example.svc:8443/v1"}},
			Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{"cpu": resource.MustParse("100m")}}}}
		d.Status.Conditions = []appsv1.DeploymentCondition{{Type: "Available", Status: "True", Reason: "MinimumReplicasAvailable", Message: "Deployment has minimum availability."}}
		l.Items = append(l.Items, d)
	}
	taken := func(mediaType string) uint64 {
		body := encodeAs(t, l, appsv1.SchemeGroupVersion, mediaType)
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		for range 5 {
			if n, _, err := readBody(bytes.NewReader(body), "deployments"); n != 500 || err != nil {
				t.Fatal(n, err)
			}
		}
		runtime.ReadMemStats(&after)
		return after.TotalAlloc - before.TotalAlloc
	}
	js, pb := taken(kruntime.ContentTypeJSON), taken(kruntime.ContentTypeProtobuf)
	t.Logf("json %d bytes, protobuf %d", js, pb)
	if pb > js {
		t.Errorf("the protobuf read takes %d bytes, the JSON read %d", pb, js)
	}
}
