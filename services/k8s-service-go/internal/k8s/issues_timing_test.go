package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8stypes "k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// timingAPI answers the issue check's lists: the pods and Warning events given, every other list empty.
func timingAPI(t *testing.T, pods []corev1.Pod, events []corev1.Event) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: pods})
		case strings.HasSuffix(r.URL.Path, "/events"):
			_ = json.NewEncoder(w).Encode(corev1.EventList{TypeMeta: metav1.TypeMeta{Kind: "EventList", APIVersion: "v1"}, Items: events})
		default:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	return s
}

func startedPod(name string, started time.Time) corev1.Pod {
	p := endpointPod(name, true, map[string]string{"app": name})
	p.UID = k8stypes.UID("uid-" + name)
	at := metav1.NewTime(started)
	p.Status.StartTime = &at
	p.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "main", Ready: true, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{StartedAt: at}}}}
	return p
}

func podEvent(pod, reason, message string, first, last time.Time, count int32) corev1.Event {
	return corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: pod + "." + reason, Namespace: "shop"}, Type: corev1.EventTypeWarning, Reason: reason, Message: message,
		InvolvedObject: corev1.ObjectReference{Kind: "Pod", Namespace: "shop", Name: pod, APIVersion: "v1"},
		FirstTimestamp: metav1.NewTime(first), LastTimestamp: metav1.NewTime(last), Count: count}
}

// Asked for, each row says how often and when: a readiness failure in a pod's first seconds that did not come back is
// at_start_only; a pod in CrashLoopBackOff still fails and keeps its severity; one that restarted once and runs again does
// not. Not asked for, no row has timing, and every row's severity is the same either way.
func TestIssueTiming_MarksWhenAndHowOftenAndChangesNoSeverity(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	web := startedPod("web-1", now.Add(-20*time.Minute))
	api := startedPod("api-1", now.Add(-30*time.Minute))
	api.Status.ContainerStatuses[0] = corev1.ContainerStatus{Name: "main", RestartCount: 6,
		State:                corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}},
		LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Error", ExitCode: 1, FinishedAt: metav1.NewTime(now.Add(-time.Minute))}}}
	api.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionFalse, LastTransitionTime: metav1.NewTime(now.Add(-29 * time.Minute))}}
	cart := startedPod("cart-1", now.Add(-50*time.Minute))
	cart.Status.ContainerStatuses[0].RestartCount = 1
	cart.Status.ContainerStatuses[0].LastTerminationState = corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Error", ExitCode: 1, FinishedAt: metav1.NewTime(now.Add(-30 * time.Minute))}}
	events := []corev1.Event{
		podEvent("web-1", "Unhealthy", "Readiness probe failed: connection refused", now.Add(-20*time.Minute+5*time.Second), now.Add(-20*time.Minute+10*time.Second), 2),
	}
	s := timingAPI(t, []corev1.Pod{web, api, cart}, events)
	collect := func(on bool) map[string]Issue {
		issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: now, Window: time.Hour, Namespace: "shop", Timing: on})
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]Issue{}
		for _, is := range issues {
			out[is.ID] = is
		}
		return out
	}
	off, on := collect(false), collect(true)
	if len(off) != len(on) || len(on) != 3 {
		t.Fatalf("off %d rows, on %d", len(off), len(on))
	}
	for id, is := range off {
		if is.Timing != nil {
			t.Fatalf("off, %s has timing", id)
		}
		if on[id].Severity != is.Severity || on[id].Reason != is.Reason {
			t.Fatalf("%s: off %s %s, on %s %s", id, is.Severity, is.Reason, on[id].Severity, on[id].Reason)
		}
	}
	w := on["Pod/shop/web-1"].Timing
	if w == nil || w.Count != 2 || w.CountOf != "events" || w.Still != StillNo || !w.AtStartOnly || w.AfterStartSeconds == nil || *w.AfterStartSeconds != 5 ||
		w.First != now.Add(-20*time.Minute+5*time.Second).Format(time.RFC3339) {
		t.Fatalf("web-1 timing %+v", w)
	}
	a := on["Pod/shop/api-1"]
	if a.Severity != severityCritical || a.Timing == nil || a.Timing.Still != StillYes || a.Timing.AtStartOnly || a.Timing.Count != 6 || a.Timing.CountOf != "restarts" {
		t.Fatalf("api-1 %+v timing %+v", a, a.Timing)
	}
	c := on["Pod/shop/cart-1"].Timing
	if c == nil || c.Still != StillNo || c.AtStartOnly || c.Last != now.Add(-30*time.Minute).Format(time.RFC3339) {
		t.Fatalf("cart-1 timing %+v", c)
	}
	raw, _ := json.Marshal(on["Pod/shop/web-1"])
	if !strings.Contains(string(raw), `"timing":{"count":2,"count_of":"events"`) {
		t.Fatalf("json %s", raw)
	}
	if raw, _ := json.Marshal(off["Pod/shop/web-1"]); strings.Contains(string(raw), "timing") {
		t.Fatalf("off json %s", raw)
	}
}

// A pod restarting again within the quiet time is still failing, whatever its state reads at that moment.
func TestIssueTiming_RestartsThatKeepComingAreStill(t *testing.T) {
	now := time.Now()
	issues := []Issue{{ID: "Pod/shop/a", Kind: "Pod", Namespace: "shop", Name: "a", Reason: restartedReason + "Error", Restarts: 4, LastSeen: now.Add(-2 * time.Minute).UTC().Format(time.RFC3339)}}
	markTiming(issues, map[string]bool{"Pod/shop/a": true}, nil, &backOffs{}, nil, now)
	if issues[0].Timing.Still != StillYes {
		t.Fatalf("timing %+v", issues[0].Timing)
	}
	collector := []Issue{{ID: "Collector/x", Kind: "Collector"}}
	markTiming(collector, nil, nil, &backOffs{}, nil, now)
	if collector[0].Timing != nil {
		t.Fatal("a Collector row has timing")
	}
}
