package logsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

func labelsFrom(t *testing.T, body string, label string) LabelsResult {
	t.Helper()
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(body)) })
	now := time.Now()
	res, err := v.searcher(t, nil).Labels(context.Background(), LabelsRequest{Cluster: "self", Label: label, Start: now.Add(-time.Hour), End: now})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestLabelValuesCarryTheStoresOwnHitsInValueOrder(t *testing.T) {
	res := labelsFrom(t, `{"values":[{"value":"web","hits":7},{"value":"api","hits":120}]}`, "k8s.pod.name")
	if !reflect.DeepEqual(res.Values, []string{"api", "web"}) || !reflect.DeepEqual(res.Counts, []int64{120, 7}) {
		t.Fatalf("%+v", res)
	}
}

func TestLabelValuesGiveNoCountsWhenAHitIsZeroOrTheListIsCut(t *testing.T) {
	// the store zeroes hits once its limit is reached
	if res := labelsFrom(t, `{"values":[{"value":"a","hits":0},{"value":"b","hits":0}]}`, "k8s.pod.name"); res.Counts != nil {
		t.Errorf("zero hits: %+v", res)
	}
	var vals []string
	for i := 0; i < MaxLabelValues+1; i++ {
		vals = append(vals, fmt.Sprintf(`{"value":"v%03d","hits":2}`, i))
	}
	res := labelsFrom(t, `{"values":[`+strings.Join(vals, ",")+`]}`, "k8s.pod.name")
	if !res.Truncated || res.Counts != nil {
		t.Errorf("cut list: truncated=%v counts=%d", res.Truncated, len(res.Counts))
	}
	// an answer without hits at all, and field names, carry none
	if res := labelsFrom(t, `{"values":[{"value":"a"}]}`, "k8s.pod.name"); res.Counts != nil {
		t.Errorf("no hits: %+v", res)
	}
	if res := labelsFrom(t, `{"values":[{"value":"a","hits":3}]}`, ""); res.Counts != nil {
		t.Errorf("names: %+v", res)
	}
}

// A value list a cluster gave without all of its storage nodes says so: a value it lacks may be on the node that did not answer.
func TestLabelValuesSayAPartialAnswer(t *testing.T) {
	for _, label := range []string{"", "k8s.pod.name"} {
		v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("VL-Partial-Response", "true")
			_, _ = w.Write([]byte(`{"values":[{"value":"web","hits":7}]}`))
		})
		now := time.Now()
		res, err := v.searcher(t, nil).Labels(context.Background(), LabelsRequest{Cluster: "self", Label: label, Start: now.Add(-time.Hour), End: now})
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(res)
		if !strings.Contains(string(b), `"warnings":["the log store answered with part of the data`) {
			t.Errorf("label %q: %s", label, b)
		}
	}
}
