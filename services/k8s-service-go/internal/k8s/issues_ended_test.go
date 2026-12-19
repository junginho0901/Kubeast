package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// endedAPI answers the issue check's lists: the pods, Warning events and ReplicaSets given (the ReplicaSets refused when
// refuseSets), every other list empty.
func endedAPI(t *testing.T, pods []corev1.Pod, events []corev1.Event, sets []appsv1.ReplicaSet, refuseSets bool) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: pods})
		case strings.HasSuffix(r.URL.Path, "/events"):
			_ = json.NewEncoder(w).Encode(corev1.EventList{TypeMeta: metav1.TypeMeta{Kind: "EventList", APIVersion: "v1"}, Items: events})
		case strings.HasSuffix(r.URL.Path, "/replicasets") && refuseSets:
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure, Reason: metav1.StatusReasonForbidden, Code: 403})
		case strings.HasSuffix(r.URL.Path, "/replicasets"):
			_ = json.NewEncoder(w).Encode(appsv1.ReplicaSetList{TypeMeta: metav1.TypeMeta{Kind: "ReplicaSetList", APIVersion: "apps/v1"}, Items: sets})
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

func setEvent(name, reason string, last time.Time) corev1.Event {
	return corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: name + "." + reason, Namespace: "shop"}, Type: corev1.EventTypeWarning, Reason: reason, Message: "quota",
		InvolvedObject: corev1.ObjectReference{Kind: "ReplicaSet", Namespace: "shop", Name: name, APIVersion: "apps/v1"},
		FirstTimestamp: metav1.NewTime(last.Add(-time.Minute)), LastTimestamp: metav1.NewTime(last), Count: 3}
}

func replicaSet(name, owner, revision string, replicas int32) appsv1.ReplicaSet {
	rs := appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop", Annotations: map[string]string{}}, Spec: appsv1.ReplicaSetSpec{Replicas: &replicas}, Status: appsv1.ReplicaSetStatus{Replicas: replicas}}
	if revision != "" {
		rs.Annotations[revisionAnnotation] = revision
	}
	if owner != "" {
		yes := true
		rs.OwnerReferences = []metav1.OwnerReference{{Kind: "Deployment", Name: owner, Controller: &yes}}
	}
	return rs
}

func endedRows(t *testing.T, s *Service, now time.Time, ended bool) map[string]Issue {
	t.Helper()
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: now, Window: time.Hour, Namespace: "shop", Onset: true, Timing: true, EndedByObject: ended})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]Issue{}
	for _, is := range issues {
		out[is.Name] = is
	}
	return out
}

// A row only an event made about a pod the pod list does not hold is over (gone) however recent the event; a pod the list
// holds, running, with an event ten minutes back reads as it did (yes, inside the quiet time); a new pod of the same
// workload that fails for the same reason is a row of its own, still yes. Not asked for, no row says ended_because and the
// rows are the bytes they were.
func TestIssuesEnded_APodTheListDoesNotHoldIsGone(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	web := startedPod("web-1", now.Add(-time.Hour))
	crash := startedPod("api-2", now.Add(-5*time.Minute))
	crash.Status.ContainerStatuses[0] = corev1.ContainerStatus{Name: "main", RestartCount: 4,
		State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}}
	events := []corev1.Event{
		podEvent("api-1", "BackOff", "Back-off restarting failed container", now.Add(-8*time.Minute), now.Add(-2*time.Minute), 9),
		podEvent("web-1", "Unhealthy", "Readiness probe failed: refused", now.Add(-20*time.Minute), now.Add(-10*time.Minute), 3),
		podEvent("api-2", "BackOff", "Back-off restarting failed container", now.Add(-4*time.Minute), now.Add(-time.Minute), 4),
	}
	s := endedAPI(t, []corev1.Pod{web, crash}, events, nil, false)
	on, off := endedRows(t, s, now, true), endedRows(t, s, now, false)

	gone := on["api-1"]
	if gone.EndedBecause != EndedGone || gone.Timing == nil || gone.Timing.Still != StillNo || gone.Background != BackgroundStopped {
		t.Fatalf("api-1 on: %+v timing %+v", gone, gone.Timing)
	}
	if off["api-1"].Timing.Still != StillYes || off["api-1"].EndedBecause != "" {
		t.Fatalf("api-1 off: %+v", off["api-1"])
	}
	if w := on["web-1"]; w.EndedBecause != "" || w.Timing.Still != StillYes {
		t.Fatalf("web-1 on: %+v timing %+v", w, w.Timing)
	}
	if n := on["api-2"]; n.EndedBecause != "" || n.Timing.Still != StillYes {
		t.Fatalf("api-2 on: %+v timing %+v", n, n.Timing)
	}
	for name, is := range off {
		if is.EndedBecause != "" {
			t.Fatalf("%s off says ended_because", name)
		}
		if name == "api-1" {
			continue
		}
		a, _ := json.Marshal(is)
		b, _ := json.Marshal(on[name])
		if string(a) != string(b) {
			t.Fatalf("%s differs: off %s, on %s", name, a, b)
		}
	}
	raw, _ := json.Marshal(gone)
	if !strings.Contains(string(raw), `"ended_because":"gone"`) {
		t.Fatalf("json %s", raw)
	}
}

// A ReplicaSet row ends when a newer revision of its Deployment holds, or when it is scaled to zero; the newest revision
// with a replica is read as before; a ReplicaSet the list does not hold is gone; a list it may not read changes nothing.
func TestIssuesEnded_ReplicaSetsEndByRevisionAndByCount(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	recent := now.Add(-2 * time.Minute)
	events := []corev1.Event{
		setEvent("web-old", "FailedCreate", recent), setEvent("web-new", "FailedCreate", recent),
		setEvent("api-1", "FailedCreate", recent), setEvent("app-1", "FailedCreate", recent),
	}
	sets := []appsv1.ReplicaSet{
		replicaSet("web-old", "web", "1", 1), replicaSet("web-new", "web", "2", 1),
		replicaSet("api-1", "api", "1", 0), replicaSet("app-1", "", "", 1),
	}
	s := endedAPI(t, nil, events, sets, false)
	on := endedRows(t, s, now, true)
	want := map[string]string{"web-old": EndedSuperseded, "web-new": "", "api-1": EndedScaledToZero, "app-1": ""}
	for name, because := range want {
		is := on[name]
		if is.EndedBecause != because {
			t.Fatalf("%s: ended_because %q, want %q", name, is.EndedBecause, because)
		}
		if because != "" && (is.Timing.Still != StillNo || is.Background != BackgroundStopped) {
			t.Fatalf("%s: %+v timing %+v", name, is, is.Timing)
		}
		if because == "" && is.Timing.Still != StillYes {
			t.Fatalf("%s: still %s", name, is.Timing.Still)
		}
	}
	gone := endedAPI(t, nil, events[:1], nil, false)
	if is := endedRows(t, gone, now, true)["web-old"]; is.EndedBecause != EndedGone {
		t.Fatalf("a ReplicaSet the list does not hold: %+v", is)
	}
	refused := endedAPI(t, nil, events, sets, true)
	for name, is := range endedRows(t, refused, now, true) {
		if is.EndedBecause != "" || is.Timing.Still != StillYes {
			t.Fatalf("%s with the list refused: %+v timing %+v", name, is, is.Timing)
		}
	}
}

// An object made after the lists were read has an event newer than the check's start and is not in them: it is not gone. An
// event two minutes old about an object not in the list is.
func TestIssuesEnded_AnObjectMadeAfterTheListsIsNotGone(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	events := []corev1.Event{
		podEvent("api-3", "FailedScheduling", "0/3 nodes are available", now.Add(-20*time.Second), now.Add(-10*time.Second), 1),
		podEvent("api-1", "FailedScheduling", "0/3 nodes are available", now.Add(-4*time.Minute), now.Add(-2*time.Minute), 3),
	}
	on := endedRows(t, endedAPI(t, nil, events, nil, false), now, true)
	if is := on["api-3"]; is.EndedBecause != "" || is.Timing.Still != StillYes {
		t.Fatalf("api-3: %+v timing %+v", is, is.Timing)
	}
	if is := on["api-1"]; is.EndedBecause != EndedGone || is.Timing.Still != StillNo {
		t.Fatalf("api-1: %+v timing %+v", is, is.Timing)
	}
}

// A replaced ReplicaSet that is still short of its pods keeps trying to make them: what it fails at is now. One that has
// made all its pods, or is scaled to zero, is over.
func TestIssuesEnded_AReplacedReplicaSetStillShortOfItsPodsIsNotOver(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	recent := now.Add(-30 * time.Second)
	short := replicaSet("web-old", "web", "1", 2)
	short.Status.Replicas = 1
	full := replicaSet("api-old", "api", "1", 2)
	zero := replicaSet("app-old", "app", "1", 0)
	sets := []appsv1.ReplicaSet{short, replicaSet("web-new", "web", "2", 2), full, replicaSet("api-new", "api", "2", 2), zero, replicaSet("app-new", "app", "2", 1)}
	events := []corev1.Event{setEvent("web-old", "FailedCreate", recent), setEvent("api-old", "FailedCreate", recent), setEvent("app-old", "FailedCreate", recent)}
	on := endedRows(t, endedAPI(t, nil, events, sets, false), now, true)
	if is := on["web-old"]; is.EndedBecause != "" || is.Timing.Still != StillYes {
		t.Fatalf("web-old: %+v timing %+v", is, is.Timing)
	}
	if is := on["api-old"]; is.EndedBecause != EndedSuperseded {
		t.Fatalf("api-old: %+v", is)
	}
	if is := on["app-old"]; is.EndedBecause != EndedSuperseded {
		t.Fatalf("app-old: %+v", is)
	}
}

// Without Timing the switch does nothing, and the options not set leave every row the bytes it was.
func TestIssuesEnded_NeedsTiming(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	events := []corev1.Event{podEvent("api-1", "BackOff", "x", now.Add(-4*time.Minute), now.Add(-time.Minute), 3)}
	s := endedAPI(t, nil, events, nil, false)
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: now, Window: time.Hour, Namespace: "shop", EndedByObject: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, is := range issues {
		if is.EndedBecause != "" || is.Timing != nil {
			t.Fatalf("row %+v", is)
		}
	}
}
