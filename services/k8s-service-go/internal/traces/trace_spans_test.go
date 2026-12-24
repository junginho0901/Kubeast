package traces

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func manySpansStore(t *testing.T, n int) *Store {
	t.Helper()
	var sb strings.Builder
	sb.WriteString(tempoSpanHead)
	for i := 0; i < n; i++ {
		if i > 0 {
			sb.WriteString(",")
		}
		fmt.Fprintf(&sb, `{"spanId":"AKGhoaGhoQE=","name":"s%d","startTimeUnixNano":"%d","endTimeUnixNano":"%d","attributes":[],"status":{}}`, i, 1796690400000000000+int64(i)*1000, 1796690400000000000+int64(i)*1000+500)
	}
	sb.WriteString(`]}]}]}}`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(sb.String())) }))
	t.Cleanup(srv.Close)
	s, err := New(Config{
		Enabled: true, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "demo"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: 5 * time.Second, PerUserPerMinute: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

const spansTraceID = "0a1b2c3d4e5f60718293a4b5c6d7e8f1"

func TestTraceKeepsItsDefaultOf300AndTraceSpansAsksForMore(t *testing.T) {
	s := manySpansStore(t, 2500)
	ctx := context.Background()
	def, err := s.Trace(ctx, Scope{Cluster: "self"}, spansTraceID, time.Time{}, time.Time{})
	if err != nil || len(def.Spans) != MaxTraceSpans || !def.Truncated || def.Total != 2500 {
		t.Fatalf("default: %d spans truncated %v total %d err %v", len(def.Spans), def.Truncated, def.Total, err)
	}
	more, err := s.TraceSpans(ctx, Scope{Cluster: "self"}, spansTraceID, time.Time{}, time.Time{}, MaxTraceSpansAsked)
	if err != nil || len(more.Spans) != MaxTraceSpansAsked || !more.Truncated {
		t.Fatalf("2000: %d spans truncated %v err %v", len(more.Spans), more.Truncated, err)
	}
	// the first 300 of the longer answer are the 300 of the default
	for i := 0; i < MaxTraceSpans; i++ {
		if more.Spans[i].Name != def.Spans[i].Name {
			t.Fatalf("span %d: %s then %s", i, def.Spans[i].Name, more.Spans[i].Name)
		}
	}
}

func TestTraceSpansIsNotTruncatedWhenItHoldsTheWholeTrace(t *testing.T) {
	s := manySpansStore(t, 450)
	def, _ := s.Trace(context.Background(), Scope{Cluster: "self"}, spansTraceID, time.Time{}, time.Time{})
	all, err := s.TraceSpans(context.Background(), Scope{Cluster: "self"}, spansTraceID, time.Time{}, time.Time{}, 2000)
	if !def.Truncated || len(def.Spans) != 300 || err != nil || all.Truncated || len(all.Spans) != 450 {
		t.Fatalf("default %d %v; asked %d %v %v", len(def.Spans), def.Truncated, len(all.Spans), all.Truncated, err)
	}
}

func TestTraceSpansRefusesACountOutsideOneTo2000(t *testing.T) {
	s := manySpansStore(t, 3)
	for _, n := range []int{0, -1, 2001, 1 << 30} {
		if _, err := s.TraceSpans(context.Background(), Scope{Cluster: "self"}, spansTraceID, time.Time{}, time.Time{}, n); !errors.Is(err, ErrInvalidRequest) {
			t.Errorf("%d: %v", n, err)
		}
	}
}
