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
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func objectEvent(kind, apiVersion, namespace, name string, last time.Time) corev1.Event {
	return corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: name + ".e", Namespace: "shop"}, Type: corev1.EventTypeWarning, Reason: "Failed", Message: "m",
		InvolvedObject: corev1.ObjectReference{Kind: kind, Namespace: namespace, Name: name, APIVersion: apiVersion},
		FirstTimestamp: metav1.NewTime(last.Add(-time.Minute)), LastTimestamp: metav1.NewTime(last), Count: 2}
}

// Each kind the check reads by its list is gone when the list does not hold it.
func TestIssuesEnded_EachListedKindTheListDoesNotHoldIsGone(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	last := now.Add(-5 * time.Minute)
	s := endedAPI(t, nil, []corev1.Event{
		objectEvent("Node", "v1", "", "node-gone", last),
		objectEvent("Deployment", "apps/v1", "shop", "deploy-gone", last),
		objectEvent("StatefulSet", "apps/v1", "shop", "sts-gone", last),
		objectEvent("DaemonSet", "apps/v1", "shop", "ds-gone", last),
		objectEvent("PersistentVolumeClaim", "v1", "shop", "pvc-gone", last),
	}, nil, false)
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: now, Window: time.Hour, Onset: true, Timing: true, EndedByObject: true})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, is := range issues {
		got[is.Name] = is.EndedBecause
	}
	for _, name := range []string{"node-gone", "deploy-gone", "sts-gone", "ds-gone", "pvc-gone"} {
		if got[name] != EndedGone {
			t.Errorf("%s: ended_because %q", name, got[name])
		}
	}
}

// A pod list refused in one namespace of the caller's grant leaves the pod rows as they are.
func TestIssuesEnded_APodListRefusedInPartSaysNothing(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	events := []corev1.Event{objectEvent("Pod", "v1", "shop", "api-1", now.Add(-5*time.Minute))}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/namespaces/locked/pods"):
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: metav1.StatusFailure, Reason: metav1.StatusReasonForbidden, Code: 403})
		case strings.HasSuffix(r.URL.Path, "/events"):
			_ = json.NewEncoder(w).Encode(corev1.EventList{TypeMeta: metav1.TypeMeta{Kind: "EventList", APIVersion: "v1"}, Items: events})
		default:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "scoped", Email: "scoped", Namespaces: map[string][]string{"default": {"shop", "locked"}}})
	issues, err := s.CollectIssues(ctx, IssuesOptions{Now: now, Window: time.Hour, Onset: true, Timing: true, EndedByObject: true})
	if err != nil {
		t.Fatal(err)
	}
	seen := false
	for _, is := range issues {
		if is.Name == "api-1" {
			seen = true
			if is.EndedBecause != "" {
				t.Errorf("api-1 with a namespace's pods unread: %q", is.EndedBecause)
			}
		}
	}
	if !seen {
		t.Errorf("no row for api-1: %+v", issues)
	}
}
