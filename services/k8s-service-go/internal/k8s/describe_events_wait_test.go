package k8s

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// eventWaits gives the test its own waits for the events of a describe, and the server's back when it ends.
func eventWaits(t *testing.T, place, all time.Duration) {
	t.Helper()
	oldPlace, oldAll := eventPlaceWait, eventsWait
	eventPlaceWait, eventsWait = place, all
	t.Cleanup(func() { eventPlaceWait, eventsWait = oldPlace, oldAll })
}

// holdEventPlaces takes every place for lists of events of cluster "default" and returns the function that gives them back.
func holdEventPlaces(t *testing.T) func() {
	t.Helper()
	var releases []func()
	for i := 0; i < defaultEventLists; i++ {
		release, err := eventListPlaces.take(context.Background(), "default")
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}
	give := sync.OnceFunc(func() {
		for _, release := range releases {
			release()
		}
	})
	t.Cleanup(give)
	return give
}

// notRead is that an answer has no events and says they were not read in time.
func notRead(answer map[string]interface{}) bool {
	return answer["events"] == nil && strings.Contains(fmt.Sprint(answer["events_error"]), ErrEventsNotRead.Error())
}

// describeApp is the describe of shop/app by user within 10 s, and how long it took.
func describeApp(s *Service, user string) (map[string]interface{}, time.Duration, error) {
	ctx, cancel := context.WithTimeout(wideCaller(user), 10*time.Second)
	defer cancel()
	start := time.Now()
	got, err := s.DescribeConfigMap(ctx, "shop", "app")
	return got, time.Since(start), err
}

// E1: a drawer that gets no place in time answers with its object, and sends no list.
func TestADescribeWithNoPlaceForItsEventsAnswersWithTheObject(t *testing.T) {
	eventWaits(t, 200*time.Millisecond, 5*time.Second)
	api := &eventsAPI{}
	s, _ := api.start(t)
	holdEventPlaces(t)
	got, took, err := describeApp(s, "late@example.com")
	_, _, all := api.listsOfEvents()
	if err != nil || got["name"] != "app" || !notRead(got) || took > 3*time.Second || all != 0 {
		t.Errorf("%v after %v, events %v, events_error %q, lists %d", err, took, got["events"], got["events_error"], all)
	}
}

// E2: a list that does not end is cut at the bound of the whole, and the drawer answers with its object.
func TestADescribeCutsAnEventListThatDoesNotEnd(t *testing.T) {
	eventWaits(t, 2*time.Second, time.Second)
	api := &eventsAPI{hold: make(chan struct{})}
	s, _ := api.start(t)
	defer close(api.hold)
	got, took, err := describeApp(s, "u@example.com")
	if err != nil || got["name"] != "app" || !notRead(got) || took > 3*time.Second {
		t.Errorf("%v after %v, events %v, events_error %q", err, took, got["events"], got["events_error"])
	}
	if !eventually(t, 3*time.Second, func() bool { now, _, all := api.listsOfEvents(); return now == 0 && all == 1 }) {
		now, _, all := api.listsOfEvents()
		t.Errorf("lists still running %d of %d, want the one cut", now, all)
	}
}

// E3: a place got just before the place wait ends leaves the list the rest of the whole.
func TestADescribeThatGotItsPlaceLateStillReadsItsEvents(t *testing.T) {
	eventWaits(t, 2*time.Second, 30*time.Second)
	api := &eventsAPI{hold: make(chan struct{})}
	s, _ := api.start(t)
	give := holdEventPlaces(t)
	answer := make(chan map[string]interface{}, 1)
	go func() {
		got, _, _ := describeApp(s, "u@example.com")
		answer <- got
	}()
	time.Sleep(200 * time.Millisecond)
	give()
	if !eventually(t, 5*time.Second, func() bool { _, _, all := api.listsOfEvents(); return all == 1 }) {
		t.Error("the list never started")
	}
	time.Sleep(2200 * time.Millisecond) // past the place wait
	close(api.hold)
	got := <-answer
	if events, _ := got["events"].([]map[string]interface{}); len(events) != 3 || got["events_error"] != nil {
		t.Errorf("events %v, events_error %q", got["events"], got["events_error"])
	}
}

// E4: of those waiting on one read of an object's events, the first leaving fails no one else.
func TestOneLeavingTheSharedEventReadFailsNoOneElse(t *testing.T) {
	eventWaits(t, 5*time.Second, 30*time.Second)
	api := &eventsCluster{may: func(string, string) bool { return true }, hold: make(chan struct{})}
	s, b := api.start(t)
	key := "shop\x00involvedObject.name=app,involvedObject.kind=ConfigMap"
	var wg sync.WaitGroup
	describe := func(ctx context.Context, got map[string]interface{}) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.setObjectEvents(ctx, got, "shop", "ConfigMap", "app", about())
		}()
	}
	first, leaving, staying := map[string]interface{}{}, map[string]interface{}{}, map[string]interface{}{}
	describe(wideCaller("a@example.com"), first)
	eventually(t, 5*time.Second, func() bool { return api.listsBy(overviewCacheUser) == 1 })
	ctx, leave := context.WithCancel(wideCaller("b@example.com"))
	defer leave()
	describe(ctx, leaving)
	eventually(t, 5*time.Second, func() bool { return b.events.Waiting(key) == 1 })
	describe(wideCaller("c@example.com"), staying)
	eventually(t, 5*time.Second, func() bool { return b.events.Waiting(key) == 2 })
	leave()
	eventually(t, 5*time.Second, func() bool { return b.events.Waiting(key) == 1 })
	close(api.hold)
	wg.Wait()
	if events, _ := staying["events"].([]map[string]interface{}); len(events) != 2 || staying["events_error"] != nil {
		t.Errorf("the one that stayed: events %v, events_error %q", staying["events"], staying["events_error"])
	}
	if n := api.listsBy(overviewCacheUser); n != 2 {
		t.Errorf("%d lists, want the first one's and one for the other two", n)
	}
}

// E5: a list not read in time is not sent again as the caller.
func TestAnEventListNotReadInTimeIsNotSentAsTheCaller(t *testing.T) {
	eventWaits(t, 200*time.Millisecond, 5*time.Second)
	api := &eventsCluster{may: func(user, _ string) bool { return user != "refused@example.com" }}
	s, _ := api.start(t)
	holdEventPlaces(t)
	var turns atomic.Int64
	waited := eventListPlaces.waited
	eventListPlaces.waited = prometheus.ObserverFunc(func(float64) { turns.Add(1) })
	t.Cleanup(func() { eventListPlaces.waited = waited })
	for _, user := range []string{"refused@example.com", "allowed@example.com"} {
		got := map[string]interface{}{}
		ctx, cancel := context.WithTimeout(wideCaller(user), 10*time.Second)
		turns.Store(0)
		s.setObjectEvents(ctx, got, "shop", "ConfigMap", "app", about())
		cancel()
		if n := turns.Load(); n != 1 {
			t.Errorf("%s waited for a place %d times, want once", user, n)
		}
		if !notRead(got) {
			t.Errorf("%s: events %v, events_error %q", user, got["events"], got["events_error"])
		}
	}
	if callers, cache := api.listsByCallers(), api.listsBy(overviewCacheUser); callers != 0 || cache != 0 {
		t.Errorf("lists as the callers %d, as kubeast:cache %d, want none", callers, cache)
	}
}

// E6: a list cut at the bound of the whole says nothing against the cluster.
func TestACutEventListDoesNotCountAgainstTheCluster(t *testing.T) {
	eventWaits(t, 2*time.Second, time.Second)
	api := &eventsAPI{hold: make(chan struct{})}
	s := &Service{cache: cache.New("", 0, 0, "")}
	defer close(api.hold)
	srv := httptest.NewServer(http.HandlerFunc(api.serve))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL, QPS: -1}
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper {
		return auth.ImpersonationRoundTripper(newReadWait(answerNotice{base: rt, id: "default"}, "default", "", 20*time.Second), "default")
	})
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.defaultBundle.Store(&clientBundle{clientset: cs, authz: cs.AuthorizationV1(), id: "default"})
	ctx, cancel := context.WithTimeout(wideCaller("u@example.com"), 10*time.Second)
	defer cancel()
	ctx, calls := WithClusterCalls(ctx, "default", func() {})
	got, err := s.DescribeConfigMap(ctx, "shop", "app")
	if err != nil || !notRead(got) {
		t.Fatalf("%v, events_error %q", err, got["events_error"])
	}
	if _, _, all := api.listsOfEvents(); all != 1 {
		t.Errorf("lists %d, want the one cut", all)
	}
	if calls.Unreached() || calls.Unanswered() || calls.WaitedOut() {
		t.Errorf("unreached %v, unanswered %v, waited out %v, want none", calls.Unreached(), calls.Unanswered(), calls.WaitedOut())
	}
}

// E7: an object with no events says so with an empty list and no reason.
func TestADescribeWithNoEventsSaysNone(t *testing.T) {
	api := &eventsCluster{may: func(string, string) bool { return true }}
	s, _ := api.start(t)
	got := map[string]interface{}{}
	s.setObjectEvents(wideCaller("u@example.com"), got, "shop", "ConfigMap", "quiet", about())
	if raw := answerJSON(t, got); raw != answerJSON(t, map[string]interface{}{"events": []interface{}{}}) {
		t.Errorf("answer %s, want an empty list and nothing else", raw)
	}
}

// E8: the events of a node answer with the reason as an error, not with an empty list.
func TestNodeEventsNotReadInTimeAreAnError(t *testing.T) {
	eventWaits(t, 200*time.Millisecond, 5*time.Second)
	api := &eventsCluster{may: func(string, string) bool { return true }}
	s, _ := api.start(t)
	holdEventPlaces(t)
	ctx, cancel := context.WithTimeout(wideCaller("u@example.com"), 10*time.Second)
	defer cancel()
	events, err := s.GetNodeEvents(ctx, "n1")
	if !errors.Is(err, ErrEventsNotRead) || events != nil {
		t.Errorf("events %v, err %v", events, err)
	}
}
