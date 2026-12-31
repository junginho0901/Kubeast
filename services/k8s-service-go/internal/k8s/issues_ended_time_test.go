package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
)

// The ReplicaSet lists stop at endedReadTime: the namespaces are read in name order, so two calls answer the same, and
// those not read by then are named.
func TestIssuesEnded_ReplicaSetListsStopAtTheTimeLimit(t *testing.T) {
	prev := endedReadTime
	endedReadTime = 300 * time.Millisecond
	t.Cleanup(func() { endedReadTime = prev })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, "/namespaces/a/") {
			select {
			case <-r.Context().Done():
				return
			case <-time.After(2 * time.Second):
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"kind":"ReplicaSetList","apiVersion":"apps/v1","items":[]}`))
	}))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	for call := 1; call <= 2; call++ {
		var issues []Issue
		for _, ns := range []string{"c", "a", "b"} {
			issues = append(issues, Issue{ID: issueID("ReplicaSet", ns, "web-1"), Kind: "ReplicaSet", APIVersion: "apps/v1", Namespace: ns, Name: "web-1"})
		}
		start := time.Now()
		unread := s.markEnded(context.Background(), issues, map[string]bool{}, &listedObjects{}, time.Now())
		if took := time.Since(start); took > time.Second {
			t.Errorf("took %v", took)
		}
		for _, is := range issues {
			want := ""
			if is.Namespace == "a" {
				want = EndedGone
			}
			if is.EndedBecause != want {
				t.Errorf("call %d, %s: %q, want %q", call, is.ID, is.EndedBecause, want)
			}
		}
		if len(unread) != 1 || unread[0].Kind != "Collector" || unread[0].Reason != anomaly.ReasonEndedNotChecked || !strings.HasPrefix(unread[0].Message, "whether ReplicaSet rows are over was not checked, not read in b, c: ") ||
			!slices.Equal(unread[0].Namespaces, []string{"b", "c"}) {
			t.Errorf("call %d: %+v", call, unread)
		}
	}
}
