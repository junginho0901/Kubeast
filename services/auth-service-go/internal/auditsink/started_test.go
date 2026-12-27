package auditsink

import (
	"fmt"
	"testing"
)

// A Helm write leaves a row before it runs, result unknown and after.phase started. It is not a failure to alert on; an
// unknown with no such phase, a cluster registration or anything else, still is.
func TestARowOfAStartIsNotAFailure(t *testing.T) {
	events := []Event{
		{ID: 1, Action: "helm.release.upgrade", Result: "unknown", After: []byte(`{"phase":"started"}`)},
		{ID: 2, Action: "helm.release.upgrade", Result: "success", After: []byte(`{"phase":"finished"}`)},
		{ID: 3, Action: "admin.cluster.register", Result: "unknown", After: []byte(`{"display_name":"a"}`)},
		{ID: 4, Action: "admin.cluster.register", Result: "unknown"},
		{ID: 5, Action: "k8s.node.drain", Result: "success", After: []byte(`{"phase":"started"}`)},
	}
	ids := func(got []Event) (out []int64) {
		for _, e := range got {
			out = append(out, int64(e.ID))
		}
		return out
	}
	for _, c := range []struct {
		filter Filter
		want   string
	}{
		{Filter{Results: []string{"failure"}}, "[3 4]"},
		{Filter{Results: []string{"unknown"}}, "[1 3 4]"},
		{Filter{}, "[1 2 3 4 5]"},
		{Filter{Actions: []string{"helm.*"}}, "[1 2]"},
	} {
		if got := fmt.Sprint(ids(c.filter.Apply(events))); got != c.want {
			t.Errorf("%+v sends %s, want %s", c.filter, got, c.want)
		}
	}
	for i, want := range []bool{false, false, true, true, false} {
		if got := batchOf(events).Pages[i].AtLeastError; got != want {
			t.Errorf("event %d: AtLeastError %v, want %v", events[i].ID, got, want)
		}
	}
}
