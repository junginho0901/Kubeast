package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/apache/arrow-go/v18/arrow"
	"github.com/apache/arrow-go/v18/arrow/array"
	"github.com/apache/arrow-go/v18/arrow/ipc"
	"github.com/apache/arrow-go/v18/arrow/memory"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// parcaFlameAnswer is Parca's answer of a flame chart record of n frames, near the most the reader takes: with lanes,
// every frame under a thread of its own; without, one thread whose frames are all under one call.
func parcaFlameAnswer(t *testing.T, n int, lanes bool) string {
	t.Helper()
	mem := memory.DefaultAllocator
	labels, parent := array.NewBooleanBuilder(mem), array.NewInt32Builder(mem)
	cumulative, stamp := array.NewInt64Builder(mem), array.NewInt64Builder(mem)
	addr := array.NewUint64Builder(mem)
	words := &arrow.DictionaryType{IndexType: arrow.PrimitiveTypes.Int32, ValueType: arrow.BinaryTypes.Binary}
	function := array.NewDictionaryBuilder(mem, words).(*array.BinaryDictionaryBuilder)
	thread := array.NewDictionaryBuilder(mem, words).(*array.BinaryDictionaryBuilder)
	cpu := array.NewDictionaryBuilder(mem, words).(*array.BinaryDictionaryBuilder)
	// inside the range a read since a few minutes asks for
	now := time.Now().UnixNano()
	row := func(p int, label bool, name, tid string) {
		labels.Append(label)
		parent.Append(int32(p))
		cumulative.Append(1)
		stamp.Append(now + int64(labels.Len()))
		addr.Append(255)
		cpu.AppendNull()
		for b, v := range map[*array.BinaryDictionaryBuilder]string{function: name, thread: tid} {
			if v == "" {
				b.AppendNull()
			} else if err := b.AppendString(v); err != nil {
				t.Fatal(err)
			}
		}
	}
	row(-1, false, "", "")
	rows := 1
	if lanes {
		for i := range n {
			row(0, true, "", strconv.Itoa(i))
			row(rows, false, "main", "")
			rows += 2
		}
	} else {
		row(0, true, "", "1")
		row(1, false, "main", "")
		for range n {
			row(2, false, "work", "")
		}
	}
	cols := []arrow.Array{labels.NewArray(), parent.NewArray(), cumulative.NewArray(), stamp.NewArray(), addr.NewArray(),
		function.NewArray(), thread.NewArray(), cpu.NewArray()}
	var fields []arrow.Field
	for i, name := range []string{"labels_only", "parent", "cumulative", "timestamp", "location_address", "function_name", "labels.thread_id", "labels.cpu"} {
		fields = append(fields, arrow.Field{Name: name, Type: cols[i].DataType(), Nullable: true})
	}
	schema := arrow.NewSchema(fields, nil)
	var buf bytes.Buffer
	w := ipc.NewWriter(&buf, ipc.WithSchema(schema), ipc.WithLZ4())
	if err := w.Write(array.NewRecordBatch(schema, cols, int64(cols[0].Len()))); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return `{"flamegraphArrow":{"record":"` + base64.StdEncoding.EncodeToString(buf.Bytes()) + `","unit":"nanoseconds"}}`
}

const flameChartTarget = "/api/v1/profiles/flamechart?since=5m&pod=web&type=" + parcaFlameType

// Ten flame chart reads of a small answer that opens into some 30 MiB, at once behind the gate: they take turns and the
// heap stays under the Go limit of the query pool's pod.
func TestFlameChartReadsAtOnceStayInMemory(t *testing.T) {
	// the peak heap is measured over hundreds of MiB, which -short leaves out and -race would swell
	if testing.Short() {
		t.Skip("allocates hundreds of MiB")
	}
	for name, body := range map[string]string{"deep": parcaFlameAnswer(t, 530_000, false), "lanes": parcaFlameAnswer(t, 99_000, true)} {
		f := profileListFixture(t, profiles.KindParca, body)
		g := newByteGate(defaultPodBudget)
		serve := g.middleware(queryPoolGateWait, http.HandlerFunc(f.h.ProfileFlameChart))
		var ok, busy atomic.Int64
		peak := peakHeap(func() {
			var wg sync.WaitGroup
			for i := range 10 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					w := &discard{header: http.Header{}, code: http.StatusOK}
					person := auth.TokenPayload{UserID: "u" + strconv.Itoa(i%5), Perms: auth.PermissionMatrix{"*": {"*"}}}
					serve.ServeHTTP(w, logSearchRequestAs(flameChartTarget, "self", "", person))
					switch w.code {
					case http.StatusOK:
						ok.Add(1)
					case http.StatusServiceUnavailable:
						busy.Add(1)
					default:
						t.Errorf("answered %d", w.code)
					}
				}()
			}
			wg.Wait()
		})
		t.Logf("10 flame charts, %s, of %d KiB: %d answered, %d busy, peak heap %.1f MiB", name, len(body)>>10, ok.Load(), busy.Load(), float64(peak)/(1<<20))
		if ok.Load()+busy.Load() != 10 || ok.Load() == 0 {
			t.Fatalf("%s: %d answered, %d busy of 10", name, ok.Load(), busy.Load())
		}
		if peak > 435<<20 {
			t.Errorf("%s: peak heap %d MiB, over the pod's memory limit", name, peak>>20)
		}
		if g.used != 0 || len(g.growing) != 0 || g.over != nil {
			t.Fatalf("%s: left in the gate: %d bytes, %d growing", name, g.used, len(g.growing))
		}
	}
}

// A flame chart read whose time runs out while it waits for room is told the server is busy, as other reads are.
func TestAFlameChartThatWaitsItsTimeOutForRoomIsBusy(t *testing.T) {
	f := profileListFixture(t, profiles.KindParca, parcaFlameAnswer(t, 100_000, false))
	g := newByteGate(64 << 20)
	// room to ask the store, none to read the record
	for person, n := range map[string]int64{"a": g.budget / 2, "b": g.budget/2 - 4<<20} {
		r, err := g.reserve(context.Background(), person, n)
		if err != nil {
			t.Fatal(err)
		}
		defer r.release()
	}
	g.mu.Lock()
	g.over = &reservation{g: g, person: "c"}
	g.mu.Unlock()
	serve := g.middleware(time.Minute, http.HandlerFunc(f.h.ProfileFlameChart))
	r := logSearchRequestAs(flameChartTarget, "self", "", poolReader)
	ctx, cancel := context.WithTimeout(r.Context(), time.Second)
	defer cancel()
	w := httptest.NewRecorder()
	serve.ServeHTTP(w, r.WithContext(ctx))
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Fatalf("%d %q %.300s", w.Code, w.Header().Get("Retry-After"), w.Body)
	}
}
