package k8s

import (
	"sort"
	"strings"
	"time"
)

// When each issue was first seen and which ones began before what is asked about (IssuesOptions.Onset), out of the lists
// the check reads anyway. An issue is background when the record shows it is no longer failing, or failing without a gap
// since well before the symptom's start (the caller's SymptomStart) or, with none given, since before the window of
// Warning events read and BeforeWindowGrace more. Background issues are listed after the rest, each part in the check's order: they stay in the
// answer, since one of them is still the cause when what is asked about is that object or a result ties the symptom to it.

// The reasons of Issue.Background.
const (
	BackgroundStopped       = "stopped"
	BackgroundBeforeSymptom = "before_symptom"
	BackgroundBeforeWindow  = "before_window"
)

// OnsetSlack is how much earlier than the symptom's start a failure must have begun to be background: a cause usually
// shows within a minute or two of what it breaks (a ConfigMap's volume refresh, a dependency's restart), so only what
// began more than this before is set apart. anomaly.OnsetSlack is the same.
const OnsetSlack = 5 * time.Minute

// BeforeWindowGrace is added to the window when no symptom start is given: an alert's rule may wait up to an hour before
// it fires (anomaly.AlertWait), so what it is about may have failed that long before the window it is read in.
const BeforeWindowGrace = time.Hour

// stoppedLists are the kinds whose failures the check reads from the objects themselves, by the list that reads them: an
// event about one of them that the list did not find failing is about an object that is well now or gone.
var stoppedLists = map[string]string{
	"Pod": "pods", "Node": "nodes", "Deployment": "deployments", "StatefulSet": "statefulsets", "DaemonSet": "daemonsets",
	"PersistentVolumeClaim": "pvcs",
}

// markOnset sets FirstSeen and Background on the merged issues (own: the check's own rows, before the events') and lists
// the background ones last.
func markOnset(issues []Issue, own map[string]bool, events []map[string]interface{}, opts IssuesOptions) []Issue {
	type seen struct {
		first, last time.Time
		count       int
	}
	runs := map[string]seen{}
	for _, e := range events {
		obj := mapMap(e, "involved_object")
		id := issueID(eventObjectKind(mapStr(obj, "kind"), mapStr(obj, "api_version")), mapStr(obj, "namespace"), mapStr(obj, "name"))
		first, err := time.Parse(time.RFC3339, mapStr(e, "first_timestamp"))
		last, lastErr := time.Parse(time.RFC3339, mapStr(e, "last_timestamp"))
		if err == nil && lastErr == nil {
			runs[id] = seen{first: first, last: last, count: mapInt(e, "count")}
		}
	}
	unread := map[string]bool{}
	for _, is := range issues {
		if is.Kind == "Collector" {
			unread[is.Name] = true
		}
	}
	for i := range issues {
		is := &issues[i]
		if is.Kind == "Collector" {
			continue
		}
		since, _ := time.Parse(time.RFC3339, is.Since)
		first := since
		if r, ok := runs[is.ID]; ok && (first.IsZero() || r.first.Before(first)) {
			first = r.first
		}
		if last, err := time.Parse(time.RFC3339, is.LastSeen); err == nil && first.IsZero() {
			first = last
		}
		if !first.IsZero() {
			is.FirstSeen = first.UTC().Format(time.RFC3339)
		}
		r, evented := runs[is.ID]
		switch {
		case is.EndedBecause != "":
			is.Background = BackgroundStopped
		case stopped(*is, own[is.ID], evented && (r.count <= 1 || opts.Now.Sub(r.last) > eventQuiet), unread):
			is.Background = BackgroundStopped
		case since.IsZero():
		case !opts.SymptomStart.IsZero():
			if since.Before(opts.SymptomStart.Add(-OnsetSlack)) {
				is.Background = BackgroundBeforeSymptom
			}
		case opts.Window > 0 && since.Before(opts.Now.Add(-opts.Window-BeforeWindowGrace)):
			is.Background = BackgroundBeforeWindow
		}
	}
	sort.SliceStable(issues, func(a, b int) bool { return issues[a].Background == "" && issues[b].Background != "" })
	return issues
}

// stopped reports whether the record shows an issue is no longer failing: a pod that restarted once and runs again, or
// a row only a Warning event made about an object its list read and did not find failing, the event no longer coming
// (quiet: once, or not for eventQuiet) or a readiness or startup probe's (the pod is ready now, or gone).
func stopped(is Issue, own, quiet bool, unread map[string]bool) bool {
	if own {
		return is.Kind == "Pod" && strings.HasPrefix(is.Reason, restartedReason) && is.Restarts == 1
	}
	list, ok := stoppedLists[is.Kind]
	if !ok || unread[list] || !strings.HasPrefix(is.ID, is.Kind+"/") {
		return false
	}
	return quiet || (is.Kind == "Pod" && is.Reason == "Unhealthy" &&
		(strings.HasPrefix(is.Message, "Readiness probe failed") || strings.HasPrefix(is.Message, "Startup probe failed")))
}
