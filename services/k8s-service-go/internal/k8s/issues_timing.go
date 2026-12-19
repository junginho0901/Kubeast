package k8s

import (
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
)

// When and how often each issue happened (IssuesOptions.Timing, which the AI tools ask with ai.causeDiscovery), out of
// the lists the check reads anyway: how many times (its newest Warning event's count, else a pod's restarts), the first
// and last time the record shows it, for a pod how many seconds after the pod started it began, and whether it still
// happens. One that began within a minute of its pod's start, ended within two and has not come back is marked
// at_start_only: a pod's start-up, which a question about now is seldom about. It is a mark and nothing more: a row keeps
// its severity, and a pod whose container keeps restarting is failing now.

// The values of IssueTiming.Still.
const (
	StillYes     = "yes"
	StillNo      = "no"
	StillUnknown = "unknown"
)

// AtStartWithin and AtStartEnded: a failure that began within the first of a pod's start and ended within the second is
// one of its start-up.
const (
	AtStartWithin = time.Minute
	AtStartEnded  = 2 * time.Minute
)

// IssueTiming is when and how often an issue happened.
type IssueTiming struct {
	// Count is how many times: of its newest Warning event (CountOf "events"), else of a pod's restarts ("restarts").
	Count   int    `json:"count,omitempty"`
	CountOf string `json:"count_of,omitempty"`
	// First and Last are the first and last time the record shows it ("" not known).
	First string `json:"first,omitempty"`
	Last  string `json:"last,omitempty"`
	// AfterStartSeconds is First less the pod's start, for a pod's row whose both are known.
	AfterStartSeconds *int64 `json:"after_start_seconds,omitempty"`
	// Still: yes (failing as the object reads now, restarting again within eventQuiet, or its event came within it), no
	// (runs again, or its event no longer comes), unknown.
	Still       string `json:"still"`
	AtStartOnly bool   `json:"at_start_only,omitempty"`
}

// podStarts keeps when each pod read started, by its issue ID (the namespaces of a limited grant are read side by side).
type podStarts struct {
	mu sync.Mutex
	at map[string]time.Time
}

func (s *podStarts) pod(p *corev1.Pod) {
	if s == nil || p.Status.StartTime == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.at == nil {
		s.at = map[string]time.Time{}
	}
	s.at[issueID("Pod", p.Namespace, p.Name)] = p.Status.StartTime.Time
}

func (s *podStarts) of(id string) time.Time {
	if s == nil {
		return time.Time{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.at[id]
}

// markTiming sets Timing on the merged issues (own: the check's own rows, before the events').
func markTiming(issues []Issue, own map[string]bool, events []map[string]interface{}, loops *backOffs, starts *podStarts, now time.Time) {
	runs := map[string]eventRun{}
	for _, e := range events {
		obj := mapMap(e, "involved_object")
		id := issueID(eventObjectKind(mapStr(obj, "kind"), mapStr(obj, "api_version")), mapStr(obj, "namespace"), mapStr(obj, "name"))
		first, err := time.Parse(time.RFC3339, mapStr(e, "first_timestamp"))
		last, lastErr := time.Parse(time.RFC3339, mapStr(e, "last_timestamp"))
		if err == nil && lastErr == nil {
			runs[id] = eventRun{first: first, last: last, count: mapInt(e, "count")}
		}
	}
	for i := range issues {
		is := &issues[i]
		if is.Kind == "Collector" {
			continue
		}
		t := IssueTiming{Still: StillUnknown}
		var first, last time.Time
		r, evented := runs[is.ID]
		if evented {
			first, last, t.Count, t.CountOf = r.first, r.last, r.count, "events"
		}
		mine := own[is.ID]
		restarted := strings.HasPrefix(is.Reason, restartedReason)
		if mine && is.Kind == "Pod" {
			at := is.pod.at
			if is.pod.loops {
				at = loops.since(is.pod.uid, now)
			}
			if !at.IsZero() && (first.IsZero() || at.Before(first)) {
				first = at
			}
			if t.Count == 0 && is.Restarts > 0 {
				t.Count, t.CountOf = is.Restarts, "restarts"
			}
		}
		if seen, err := time.Parse(time.RFC3339, is.LastSeen); err == nil && seen.After(last) {
			last = seen
		}
		switch {
		case mine && restarted && is.Restarts > 1 && !last.IsZero() && now.Sub(last) <= eventQuiet:
			t.Still = StillYes // it runs now between restarts that keep coming
		case mine && restarted:
			t.Still = StillNo
		case mine:
			t.Still = StillYes
		case is.EndedBecause != "":
			t.Still = StillNo // its object is gone or replaced
		case evented && now.Sub(r.last) <= eventQuiet:
			t.Still = StillYes
		case evented:
			t.Still = StillNo
		}
		t.First, t.Last = isoOrEmpty(first), isoOrEmpty(last)
		if start := starts.of(is.ID); is.Kind == "Pod" && !start.IsZero() && !first.IsZero() {
			secs := int64(first.Sub(start) / time.Second)
			t.AfterStartSeconds = &secs
			ended := last.IsZero() || last.Sub(start) <= AtStartEnded
			t.AtStartOnly = secs >= 0 && first.Sub(start) <= AtStartWithin && ended && t.Still == StillNo
		}
		is.Timing = &t
	}
}

func isoOrEmpty(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
