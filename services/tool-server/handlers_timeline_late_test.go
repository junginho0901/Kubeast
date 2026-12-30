package main

import (
	"net/http"
	"testing"
)

// The AI says no read time to the person, so its timeline waits for a new read: it never takes one past its time.
func TestTimeline_DoesNotAskForAReadPastItsTime(t *testing.T) {
	seen := fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, timelineReply(t, []timelineRow{}, []timelineRow{}, timelineSummary(0, 0, 0, 0))
	})
	for _, a := range []args{{}, {"namespace": "shop"}, {"namespace": "shop", "since_time": "6h", "event_type": "Warning"}, {"namespace": "shop", "kind": "Deployment", "name": "web"}} {
		if _, err := handleTimeline(ctxFor("c1"), a, bearer()); err != nil {
			t.Fatal(err)
		}
	}
	for _, r := range *seen {
		if r.URL.Query().Has("late_ok") {
			t.Errorf("asked %s?%s", r.URL.Path, r.URL.RawQuery)
		}
	}
}
