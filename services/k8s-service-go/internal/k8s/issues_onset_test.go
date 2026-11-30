package k8s

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

// warningRow is an event row as warningEventRows makes it, about kind/name in namespace a.
func warningRow(kind, apiVersion, name, reason, message string, first, last time.Duration, count int) m {
	return m{"type": "Warning", "reason": reason, "message": message, "count": count,
		"first_timestamp": iso(issuesNow.Add(-first)), "last_timestamp": iso(issuesNow.Add(-last)),
		"involved_object": m{"kind": kind, "api_version": apiVersion, "namespace": "a", "name": name}}
}

// Each row says when it was first seen and why it is background, and the background rows come last in the check's order.
func TestMarkOnsetSaysWhenEachIssueBeganAndListsTheBackgroundLast(t *testing.T) {
	pod := func(name, reason string, since time.Duration, restarts int) Issue {
		is := Issue{ID: "Pod/a/" + name, Kind: "Pod", Namespace: "a", Name: name, Severity: severityCritical, Reason: reason, Restarts: restarts}
		if since > 0 {
			is.Since = iso(issuesNow.Add(-since))
		}
		return is
	}
	restarted := func(name string, restarts int) Issue {
		is := pod(name, restartedReason+"Error", 0, restarts)
		is.Severity, is.LastSeen = severityWarning, iso(issuesNow.Add(-5*time.Minute))
		return is
	}
	own := []Issue{
		pod("fresh", "CrashLoopBackOff", 15*time.Minute, 7),
		pod("old", "Phase Pending", 3*time.Hour, 0),
		pod("hours", "Ready 0/1", 90*time.Minute, 0),
		restarted("once", 1),
		restarted("thrice", 3),
		pod("unknown", "CrashLoopBackOff", 0, 4),
	}
	events := toMaps([]m{
		warningRow("Pod", "v1", "ready-blip", "Unhealthy", "Readiness probe failed: connect: connection refused", 4*time.Minute, 4*time.Minute, 1),
		warningRow("Pod", "v1", "ready-slow", "Unhealthy", "Readiness probe failed: HTTP probe failed with statuscode: 503", 9*time.Minute, time.Minute, 8),
		warningRow("Pod", "v1", "liveness", "Unhealthy", "Liveness probe failed: HTTP probe failed with statuscode: 500", 9*time.Minute, time.Minute, 8),
		warningRow("Pod", "v1", "gone-once", "FailedMount", "MountVolume.SetUp failed", 40*time.Minute, 40*time.Minute, 1),
		warningRow("Pod", "v1", "quiet", "FailedMount", "MountVolume.SetUp failed", 50*time.Minute, 20*time.Minute, 6),
		warningRow("HorizontalPodAutoscaler", "autoscaling/v2", "hpa", "FailedGetResourceMetric", "no metrics", 30*time.Hour, 2*time.Minute, 900),
		warningRow("Pod", "example.com/v1", "other-group", "Sync", "failed", 3*time.Minute, 3*time.Minute, 1),
		warningRow("Pod", "v1", "unknown", "BackOff", "Back-off restarting failed container", 12*time.Minute, time.Minute, 11),
	})
	read := func(opts IssuesOptions, unread ...string) map[string]Issue {
		t.Helper()
		issues := append([]Issue{}, own...)
		for _, list := range unread {
			issues = append(issues, Issue{ID: "Collector/" + list, Kind: "Collector", Name: list, Severity: severityInfo})
		}
		mine := issueIDs(issues)
		issues = mergeEvents(issues, events, issuesNow, 48*time.Hour)
		opts.Now, opts.Window, opts.Onset = issuesNow, time.Hour, true
		issues = markOnset(issues, mine, events, opts)
		seenBackground := false
		byID := map[string]Issue{}
		for _, is := range issues {
			if is.Background != "" {
				seenBackground = true
			} else if seenBackground && is.Kind != "Collector" {
				t.Fatalf("a row without background after a background one: %+v", issues)
			}
			byID[is.ID] = is
		}
		return byID
	}

	byID := read(IssuesOptions{})
	for id, want := range map[string]struct {
		first      time.Duration
		background string
	}{
		"Pod/a/fresh":                   {15 * time.Minute, ""},
		"Pod/a/old":                     {3 * time.Hour, BackgroundBeforeWindow},
		"Pod/a/hours":                   {90 * time.Minute, ""}, // within the window and the hour an alert may wait
		"Pod/a/once":                    {5 * time.Minute, BackgroundStopped},
		"Pod/a/thrice":                  {5 * time.Minute, ""},
		"Pod/a/unknown":                 {12 * time.Minute, ""}, // no since: dated by its event, never background by time
		"Pod/a/ready-blip":              {4 * time.Minute, BackgroundStopped},
		"Pod/a/ready-slow":              {9 * time.Minute, BackgroundStopped}, // the pod is ready now or gone
		"Pod/a/liveness":                {9 * time.Minute, ""},                // it keeps coming, and a ready pod says nothing of it
		"Pod/a/gone-once":               {40 * time.Minute, BackgroundStopped},
		"Pod/a/quiet":                   {50 * time.Minute, BackgroundStopped},
		"HorizontalPodAutoscaler/a/hpa": {30 * time.Hour, ""}, // the check does not read an autoscaler's failures
		"Pod.example.com/a/other-group": {3 * time.Minute, ""},
	} {
		is, ok := byID[id]
		if !ok {
			t.Fatalf("%s missing: %v", id, byID)
		}
		if is.FirstSeen != iso(issuesNow.Add(-want.first)) || is.Background != want.background {
			t.Errorf("%s: first_seen %q background %q, want %v ago %q", id, is.FirstSeen, is.Background, want.first, want.background)
		}
	}

	// against a symptom that began 6 minutes ago: what failed from more than 11 minutes ago is background, the stopped stay so
	byID = read(IssuesOptions{SymptomStart: issuesNow.Add(-6 * time.Minute)})
	for id, want := range map[string]string{
		"Pod/a/fresh": BackgroundBeforeSymptom, "Pod/a/old": BackgroundBeforeSymptom, "Pod/a/hours": BackgroundBeforeSymptom,
		"Pod/a/once": BackgroundStopped, "Pod/a/unknown": "", "Pod/a/ready-blip": BackgroundStopped, "Pod/a/liveness": "",
	} {
		if got := byID[id].Background; got != want {
			t.Errorf("symptom 6m ago: %s background %q, want %q", id, got, want)
		}
	}
	// a cause that began within OnsetSlack before the symptom is no background
	byID = read(IssuesOptions{SymptomStart: issuesNow.Add(-12 * time.Minute)})
	if got := byID["Pod/a/fresh"].Background; got != "" {
		t.Errorf("began 3 minutes before the symptom: background %q", got)
	}
	// a list that could not be read says nothing of its objects' state
	byID = read(IssuesOptions{}, "pods")
	for _, id := range []string{"Pod/a/ready-blip", "Pod/a/gone-once"} {
		if got := byID[id].Background; got != "" {
			t.Errorf("pods not read: %s background %q", id, got)
		}
	}
}

// Asked for, the rows of the fixture say when they began and the readiness blip of a pod that is ready is background, last;
// nothing more is read than without it, and without it the answer is the bytes it was.
func TestIssuesMarkTheirOnsetOnlyWhenAsked(t *testing.T) {
	for _, namespace := range []string{"", "a"} {
		s, asked := issuesAPI(t)
		read := func(opts IssuesOptions) (string, []Issue) {
			t.Helper()
			opts.Now, opts.Window, opts.Namespace = issuesNow, time.Hour, namespace
			issues, err := s.CollectIssues(context.Background(), opts)
			if err != nil {
				t.Fatal(err)
			}
			out, err := json.Marshal(issues)
			if err != nil {
				t.Fatal(err)
			}
			return string(out), issues
		}
		off, _ := read(IssuesOptions{})
		readOff := asked()
		since, _ := read(IssuesOptions{Since: true})
		asked()
		on, issues := read(IssuesOptions{Onset: true})
		if readOn := asked(); !reflect.DeepEqual(readOn, readOff) {
			t.Fatalf("with onset it reads %v, without %v", readOn, readOff)
		}
		if strings.Contains(off, "first_seen") || strings.Contains(since, "first_seen") || strings.Contains(since, "background") {
			t.Fatalf("not asked for:\n%s\n%s", off, since)
		}
		last := issues[len(issues)-1]
		if last.ID != "Pod/a/catalog-545d4cb75-dg69q" || last.Background != BackgroundStopped || last.FirstSeen != iso(issuesNow.Add(-15*time.Minute-30*time.Second)) {
			t.Fatalf("namespace %q: last row %+v", namespace, last)
		}
		began := iso(issuesNow.Add(-15*time.Minute - 50*time.Second))
		for _, id := range []string{"Pod/a/notifier-545d4cb75-xpb7k", "Deployment/a/notifier"} {
			if is := findIssue(t, issues, id); is.FirstSeen != began || is.Background != "" || is.Since != began {
				t.Errorf("namespace %q: %+v", namespace, is)
			}
		}
		// against a symptom 5 minutes old the crash loop, ten minutes older, is background too
		_, issues = read(IssuesOptions{Onset: true, SymptomStart: issuesNow.Add(-5 * time.Minute)})
		if is := findIssue(t, issues, "Pod/a/notifier-545d4cb75-xpb7k"); is.Background != BackgroundBeforeSymptom {
			t.Errorf("namespace %q: %+v", namespace, is)
		}
		var sorted []Issue
		if err := json.Unmarshal([]byte(on), &sorted); err != nil || len(sorted) != len(issues) {
			t.Fatalf("%v %d", err, len(sorted))
		}
	}
}
