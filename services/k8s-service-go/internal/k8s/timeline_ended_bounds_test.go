package k8s

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

func missingPodRows(t *testing.T, namespaces int, now time.Time) *TimelineResult {
	t.Helper()
	var events []corev1.Event
	for i := 0; i < namespaces; i++ {
		e := podEvent(fmt.Sprintf("app-%d-x", i), "BackOff", "back-off", now.Add(-8*time.Minute), now.Add(-5*time.Minute), 3)
		e.InvolvedObject.Namespace = fmt.Sprintf("shop-%d", i)
		events = append(events, e)
	}
	return timelineEvents(t, events)
}

// The marks are a help to the timeline, not a part of it: rows in more namespaces than timelineEndedNamespaces are left
// as they are (and no list is read), and lists that are slower than timelineEndedWait leave every row unmarked while the
// call still answers in about that time.
func TestTimelineEnded_TooManyNamespacesOrTooSlowAListMarksNothing(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)

	few := missingPodRows(t, timelineEndedNamespaces, now)
	endedAPI(t, nil, nil, nil, false).MarkTimelineEnded(context.Background(), few, now)
	if got := endedOf(few, "app-0-x"); got[0] != EndedGone {
		t.Fatalf("at the limit: %v", got)
	}
	many := missingPodRows(t, timelineEndedNamespaces+1, now)
	endedAPI(t, nil, nil, nil, false).MarkTimelineEnded(context.Background(), many, now)
	for i := 0; i <= timelineEndedNamespaces; i++ {
		if got := endedOf(many, fmt.Sprintf("app-%d-x", i)); got[0] != "" {
			t.Fatalf("past the limit app-%d-x: %v", i, got)
		}
	}

	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(10 * time.Second):
		case <-r.Context().Done():
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"kind":"PodList","apiVersion":"v1","items":[]}`))
	}))
	t.Cleanup(slow.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: slow.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	res := missingPodRows(t, 2, now)
	began := time.Now()
	s.MarkTimelineEnded(context.Background(), res, now)
	if took := time.Since(began); took > timelineEndedWait+2*time.Second {
		t.Fatalf("the marks took %s past their %s", took, timelineEndedWait)
	}
	for _, name := range []string{"app-0-x", "app-1-x"} {
		if got := endedOf(res, name); got[0] != "" {
			t.Fatalf("%s marked after a list that did not answer: %v", name, got)
		}
	}
}
