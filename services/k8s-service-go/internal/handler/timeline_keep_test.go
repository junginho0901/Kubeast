package handler

import (
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// A person's answer is kept 30 s; one of kept reads alone is not, one that costs reads to make again is, never past the
// kept reads' end.
func TestTimelineKeepForEndsWithTheKeptRead(t *testing.T) {
	now := time.Now()
	for _, c := range []struct {
		until               time.Time
		withEnded, readAnew bool
		want                time.Duration
	}{
		{time.Time{}, false, false, 30 * time.Second},
		{time.Time{}, true, true, 30 * time.Second},
		{now.Add(time.Minute), false, false, 0},
		{now.Add(time.Minute), true, false, 30 * time.Second},
		{now.Add(time.Minute), false, true, 30 * time.Second},
		{now.Add(5 * time.Second), false, true, 5 * time.Second},
		{now.Add(-time.Second), true, false, 0},
	} {
		if got := timelineKeepFor(&k8s.TimelineResult{FreshUntil: c.until, ReadAnew: c.readAnew}, c.withEnded, now); got != c.want {
			t.Errorf("until %v, with ended %v, read anew %v: %v, want %v", c.until, c.withEnded, c.readAnew, got, c.want)
		}
	}
}

// An answer that says a newer list is not ready is kept 5 s at most.
func TestTimelineKeepForIsFiveSecondsWithAListPastItsTime(t *testing.T) {
	now := time.Now()
	for _, c := range []struct {
		left                time.Duration
		withEnded, readAnew bool
		want                time.Duration
	}{
		{time.Minute, false, true, 5 * time.Second},
		{time.Minute, true, false, 5 * time.Second},
		{2 * time.Second, false, true, 2 * time.Second},
		{time.Minute, false, false, 0},
	} {
		result := &k8s.TimelineResult{FreshUntil: now.Add(c.left), ReadAnew: c.readAnew, Summary: map[string]interface{}{"newer_not_ready": true}}
		if got := timelineKeepFor(result, c.withEnded, now); got != c.want {
			t.Errorf("%v left, with ended %v, read anew %v: %v, want %v", c.left, c.withEnded, c.readAnew, got, c.want)
		}
	}
}
