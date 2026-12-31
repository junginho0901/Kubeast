package k8s

import (
	"context"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
)

func (l *followSetup) memory(ctx context.Context, namespace string, late bool) (*TimelineResult, bool) {
	return l.s.TimelineFromMemory(ctx, namespace, 24, 500, "", late)
}

func (l *followSetup) requests() int {
	l.api.mu.Lock()
	defer l.api.mu.Unlock()
	return l.api.asked
}

func TestTheTimelineFromMemoryIsWhatWasLastReadAndAsksNothing(t *testing.T) {
	l := followingAll(t)
	ctx := wideCaller("f@example.com")
	want := l.read(t, l.s, ctx, "", 24)
	was := l.requests()
	l.silence(t)
	for range 100 {
		start := time.Now()
		res, ok := l.memory(ctx, "", false)
		if !ok || time.Since(start) > time.Second {
			t.Fatalf("ok %v after %v", ok, time.Since(start))
		}
		if shown(t, res) != shown(t, want) {
			t.Fatal("other events than were read")
		}
		if res.Summary["read_at"] == nil || res.Summary["newer_not_ready"] != true || res.Summary["cluster_unreachable"] != true || res.Summary["rollouts_error"] != nil {
			t.Fatalf("summary %v", res.Summary)
		}
	}
	if n := l.requests() - was; n != 0 {
		t.Errorf("%d requests", n)
	}
}

func TestTheTimelineFromMemoryNeedsTheRememberedRight(t *testing.T) {
	l := followingAll(t)
	ctx := wideCaller("f@example.com")
	if _, ok := l.memory(wideCaller("never@example.com"), "", false); ok {
		t.Error("answered to who never asked")
	}
	l.api.mu.Lock()
	l.api.may = func(user, _ string) bool { return user != "no@example.com" }
	l.api.mu.Unlock()
	_, _ = l.s.GetNamespaceTimeline(wideCaller("no@example.com"), "", 24, 500, "")
	if _, ok := l.memory(wideCaller("no@example.com"), "", false); ok {
		t.Error("answered to who was refused")
	}
	// a right dropped while the answer is made
	was := memoryAnswerMade
	t.Cleanup(func() { memoryAnswerMade = was })
	memoryAnswerMade = l.s.accessAnswers.clear
	if res, ok := l.memory(ctx, "", false); ok {
		t.Errorf("answered with a right dropped meanwhile: %d events", len(res.Events))
	}
	memoryAnswerMade = was
	if _, ok := l.memory(ctx, "", false); ok {
		t.Error("answered with the right dropped")
	}
}

func TestTheTimelineFromMemoryOfAGrantOfTwoNamespacesNeedsBoth(t *testing.T) {
	l := followingAll(t)
	both := grantCaller("g@example.com", "a", "a-b")
	want := l.read(t, l.s, both, "", 24)
	res, ok := l.memory(both, "", false)
	if !ok || shown(t, res) != shown(t, want) {
		t.Fatalf("ok %v", ok)
	}
	for _, e := range res.Events {
		if ns := e["resource"].(map[string]interface{})["namespace"]; ns != "a" && ns != "a-b" {
			t.Fatalf("a row of %v", ns)
		}
	}
	// one of the two is not remembered for someone else
	one := grantCaller("h@example.com", "a")
	l.read(t, l.s, one, "a", 24)
	if _, ok := l.memory(grantCaller("h@example.com", "a", "a-b"), "", false); ok {
		t.Error("answered with one namespace of two remembered")
	}
	if _, ok := l.memory(one, "c", false); ok {
		t.Error("answered of a namespace outside the grant")
	}
}

func TestTheTimelineFromMemoryLeavesOutRolloutsItMayNotOrDoesNotHold(t *testing.T) {
	l := following(t, 900) // the apps lists are refused by the reviews, and none is held
	ctx := wideCaller("f@example.com")
	l.read(t, l.s, ctx, "", 24)
	l.same(t)
	res, ok := l.memory(ctx, "", false)
	if !ok || res.Summary["rollouts_error"] == nil || len(res.RolloutHistory) != 0 || len(res.Events) == 0 {
		t.Fatalf("ok %v %v", ok, res)
	}
}

func TestTheTimelineFromMemoryKeepsTheTypeAskedFor(t *testing.T) {
	l := followingAll(t)
	ctx := wideCaller("f@example.com")
	want, err := l.s.GetNamespaceTimeline(ctx, "", 24, 500, "Warning")
	if err != nil {
		t.Fatal(err)
	}
	all := l.read(t, l.s, ctx, "", 24)
	l.silence(t)
	res, ok := l.s.TimelineFromMemory(ctx, "", 24, 500, "Warning", false)
	if !ok || shown(t, res) != shown(t, want) || shown(t, res) == shown(t, all) {
		t.Fatalf("ok %v", ok)
	}
}

// The tables are held for who read them; one right of the three missing leaves the rollouts out.
func TestTheTimelineFromMemoryWithoutOneRightOfTheRolloutsHasNone(t *testing.T) {
	l := followingAll(t)
	for _, resource := range rolloutResources {
		l.api.mu.Lock()
		l.api.noRight = resource
		l.api.mu.Unlock()
		ctx := wideCaller("without-" + resource + "@example.com")
		l.read(t, l.s, ctx, "", 24)
		res, ok := l.memory(ctx, "", false)
		if !ok || res.Summary["rollouts_error"] == nil || len(res.RolloutHistory) != 0 || len(res.Events) == 0 {
			t.Errorf("without %s: ok %v %v", resource, ok, res)
		}
	}
}

// A right of the rollouts alone dropped while the answer is made gives nothing.
func TestTheTimelineFromMemoryLooksAtTheRolloutsRightsAgain(t *testing.T) {
	l := followingAll(t)
	ctx := wideCaller("f@example.com")
	a := &l.s.accessAnswers
	was := memoryAnswerMade
	t.Cleanup(func() { memoryAnswerMade = was })
	a.mu.RLock()
	kept := maps.Clone(a.kept)
	a.mu.RUnlock()
	restore := func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.kept = maps.Clone(kept)
	}
	ofRollouts := 0
	for key := range kept {
		drop := func() {
			a.mu.Lock()
			defer a.mu.Unlock()
			delete(a.kept, key)
		}
		memoryAnswerMade = was
		restore()
		drop()
		res, ok := l.memory(ctx, "", false)
		if !ok || res.Summary["rollouts_error"] == nil {
			continue // not one of the rollouts' rights
		}
		ofRollouts++
		restore()
		memoryAnswerMade = drop
		if _, ok := l.memory(ctx, "", false); ok {
			t.Error("answered with a right of the rollouts dropped meanwhile")
		}
	}
	if ofRollouts != len(rolloutResources) {
		t.Errorf("%d rights of the rollouts", ofRollouts)
	}
}

func TestTheTimelineFromMemoryIsOfOnePageOfEventsAtMost(t *testing.T) {
	l := followingAll(t)
	ctx := wideCaller("f@example.com")
	if _, ok := l.s.TimelineFromMemory(ctx, "", 24, eventPageSize+1, "", false); ok || l.s.TimelineInMemory(ctx, "", eventPageSize+1, false) {
		t.Error("answered more events than a page")
	}
}

type countedRequests int

func (c *countedRequests) RoundTrip(*http.Request) (*http.Response, error) {
	*c++
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: http.NoBody}, nil
}

func TestAMarkedRequestIsNotSent(t *testing.T) {
	var sent countedRequests
	req := httptest.NewRequest(http.MethodGet, "http://c/api", nil)
	_, err := answerNotice{base: &sent}.RoundTrip(req.WithContext(WithTimelineFromMemory(context.Background())))
	if err == nil || sent != 0 {
		t.Errorf("%v, %d sent", err, sent)
	}
}

func TestTheTimelineFromMemoryHasAnAge(t *testing.T) {
	l := followingAll(t)
	ctx := wideCaller("f@example.com")
	l.clock.advance(31 * time.Second)
	if _, ok := l.memory(ctx, "", false); ok {
		t.Error("31 s without late reads")
	}
	if _, ok := l.memory(ctx, "", true); !ok {
		t.Error("31 s with late reads")
	}
	l.clock.advance(90 * time.Second)
	if _, ok := l.memory(ctx, "", true); ok {
		t.Error("2 min 1 s")
	}
}

// A watch closed and on again long ago is on: the age is of the last answer, not of that break.
func TestAWatchOnAgainIsNotBrokenOff(t *testing.T) {
	l := followingAll(t)
	f := &l.s.defaultBundle.Load().follows
	now := l.clock.read()
	age := func(broken, healed time.Duration, confirmed time.Duration) time.Duration {
		f.mu.Lock()
		w := f.kinds[followEventsKind]
		was, wasH, wasC, wasW := w.broken, w.healed, f.confirmed, w.wholeAt
		w.broken, w.healed, f.confirmed, w.wholeAt = now.Add(-broken), time.Time{}, now.Add(-confirmed), now.Add(-time.Hour)
		if healed != 0 {
			w.healed = now.Add(-healed)
		}
		heard := w.heard.Swap(0)
		f.mu.Unlock()
		_, at, ok := f.peek(followEventsKind)
		f.mu.Lock()
		w.broken, w.healed, f.confirmed, w.wholeAt = was, wasH, wasC, wasW
		w.heard.Store(heard)
		f.mu.Unlock()
		if !ok {
			t.Fatal("no table")
		}
		return now.Sub(at)
	}
	if got := age(3*time.Minute, 3*time.Minute, 5*time.Second); got != 5*time.Second {
		t.Errorf("on again 3 min ago: %v", got)
	}
	if got := age(time.Minute, followSettle/2, 5*time.Second); got != time.Minute {
		t.Errorf("on again just now: %v", got)
	}
	if got := age(0, 0, 20*time.Second); got != 20*time.Second {
		t.Errorf("closed with no error: %v", got)
	}
}

func TestTheFileOfTheAnswerFromMemoryNamesNoReadOfTheCluster(t *testing.T) {
	src, err := os.ReadFile("timeline_outage.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"clientset", "cacheClient", "follows.ask", ".do(", "mayListGroup(", "mayListAsked", "mayList(", "askOnce", "grantWatchFor"} {
		if strings.Contains(string(src), name) {
			t.Errorf("timeline_outage.go names %s", name)
		}
	}
}

func TestAMarkedRequestAsksForNoGuardedNamespaces(t *testing.T) {
	asked := 0
	b := &clientBundle{protected: &guardedNamespaces{rules: protectedns.Namespaces{Install: "kubeast"}, ask: func() (bool, bool) { asked++; return false, false }}}
	s := &Service{}
	s.defaultBundle.Store(b)
	ctx := WithTimelineFromMemory(auth.WithPayload(context.Background(), auth.TokenPayload{}))
	if got := s.ProtectedNamespaces(ctx); asked != 0 || got.Install != "kubeast" {
		t.Errorf("asked %d, rules %v", asked, got)
	}
}
