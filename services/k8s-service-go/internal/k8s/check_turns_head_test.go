package k8s

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// askHead is a check atHead coming now: nil when it went at once.
func (s *lineSim) askHead(class turnClass, again bool) *turnWaiter {
	return s.l.arrive(s.now, again, true, class)
}

// A Timeline's first checks that come to a full line have its next tokens, in the order they came.
func TestChecksAtHeadGoBeforeAFullLine(t *testing.T) {
	s := newLineSim(100, 1)
	var line, head []*turnWaiter
	for range 300 {
		if w := s.ask(turnFront, false); w != nil {
			line = append(line, w)
		}
	}
	for range 4 {
		head = append(head, s.askHead(turnFront, false))
	}
	s.run(time.Minute)
	if !slices.Equal(s.order[:4], head) {
		t.Errorf("the 4 checks at the head did not have the next 4 tokens, in order")
	}
	if !slices.Equal(s.order[4:], line) {
		t.Errorf("the rest of the line lost its order or a request: %d given, want %d", len(s.order)-4, len(line))
	}
}

// A check asked again stays where checks asked again wait, and a request behind stays behind.
func TestOnlyAFirstCheckOfTheFrontGoesToTheHead(t *testing.T) {
	s := newLineSim(100, 1)
	s.ask(turnFront, false) // takes the bucket's one
	first := s.ask(turnFront, false)
	again := s.askHead(turnFront, true)
	behind := s.askHead(turnBehind, false)
	last := s.ask(turnFront, false)
	s.run(time.Minute)
	if want := []*turnWaiter{first, last, again, behind}; !slices.Equal(s.order, want) {
		t.Errorf("a check asked again or a request behind went to the head: tokens at %v %v %v %v", s.given[first], s.given[last], s.given[again], s.given[behind])
	}
}

// A check asked again that waited the bound goes before the checks at the head; one that did not waits for them.
func TestACheckAskedAgainThatWaitedTheBoundGoesBeforeTheHead(t *testing.T) {
	withPassOverLimit(t, time.Second)
	for _, c := range []struct {
		name  string
		wait  time.Duration
		place int
	}{{"waited", 2 * time.Second, 0}, {"did not wait", 100 * time.Millisecond, 4}} {
		s := newLineSim(100, 1)
		s.ask(turnFront, false)
		again := s.ask(turnFront, true)
		s.now = s.now.Add(c.wait)
		s.l.bucket.AllowN(s.now, 1) // the line is busy when they come
		for range 4 {
			s.askHead(turnFront, false)
		}
		s.run(time.Minute)
		if at := slices.Index(s.order, again); at != c.place {
			t.Errorf("%s: the check asked again had token %d, want %d", c.name, at, c.place)
		}
	}
}

// While checks at the head keep coming, one token in backEvery still goes behind.
func TestTheHeadLeavesATokenInFiftyToThoseBehind(t *testing.T) {
	s := newLineSim(100, 1)
	s.ask(turnFront, false)
	var behind []*turnWaiter
	for range 3 {
		behind = append(behind, s.ask(turnBehind, false))
	}
	for range 200 {
		s.askHead(turnFront, false)
	}
	s.run(time.Minute)
	for i, w := range behind {
		if at, want := slices.Index(s.order, w), backEvery*(i+1)-1; at != want {
			t.Errorf("request %d behind had token %d, want %d", i, at, want)
		}
	}
}

func TestACheckAtHeadThatLeavesIsOutOfTheLine(t *testing.T) {
	l := newTurnLimiter(5, 1, clientWait.forLimiter(limiterUser))
	if err := l.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, leave := context.WithCancel(atHead(context.Background()))
	var left sync.WaitGroup
	for range 20 {
		left.Add(1)
		go func() {
			defer left.Done()
			_ = l.Wait(ctx)
		}()
	}
	time.Sleep(30 * time.Millisecond)
	l.mu.Lock()
	queued := len(l.head)
	l.mu.Unlock()
	leave()
	left.Wait()
	l.mu.Lock()
	defer l.mu.Unlock()
	if queued == 0 || l.waiting() != 0 || len(l.head) != 0 {
		t.Fatalf("%d queued at the head, %d left in the line", queued, l.waiting())
	}
}

// headAsks counts the requests a caller put on the client's rate atHead.
func headAsks(t *testing.T) func() int {
	var mu sync.Mutex
	n := 0
	turnAsked = func(ctx context.Context) {
		if _, ok := auth.FromContext(ctx); ok && isAtHead(ctx) {
			mu.Lock()
			n++
			mu.Unlock()
		}
	}
	t.Cleanup(func() { turnAsked = nil })
	return func() int {
		mu.Lock()
		defer mu.Unlock()
		return n
	}
}

// A Timeline's first opening puts its 4 access checks at the head, and none of its reads.
func TestTheTimelinesFirstChecksAreAtTheHead(t *testing.T) {
	var asked askedChecks
	api := &rolloutCluster{may: asked.may}
	srv := httptest.NewServer(http.HandlerFunc(api.serve))
	t.Cleanup(srv.Close)
	t.Cleanup(api.release)
	impersonationEnabled = true
	t.Cleanup(func() { impersonationEnabled = false })
	build := func() *Service {
		b, err := buildClientBundle(cluster.Info{ID: "default", KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)})
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{cache: cache.New("", 0, 0, "")}
		s.defaultBundle.Store(b)
		return s
	}
	heads := headAsks(t)
	s := build()
	if _, err := s.GetNamespaceTimeline(wideCaller("reader@example.com"), "alpha", 24, 100, ""); err != nil {
		t.Fatal(err)
	}
	asked.mu.Lock()
	got := len(asked.asked)
	asked.mu.Unlock()
	if want := len(timelineCheckedKinds); heads() != want || got != want {
		t.Errorf("%d requests at the head and %d kinds checked, want %d of each", heads(), got, want)
	}

	// the events' check asked by the read for everyone, when its answer is not remembered
	s = build()
	before := heads()
	if _, _, err := s.eventWindowFor(wideCaller("reader@example.com"), "alpha", metav1.ListOptions{}, 100, "", true); err != nil {
		t.Fatal(err)
	}
	if n := heads() - before; n != 1 {
		t.Errorf("%d requests at the head reading the events for everyone, want its 1 check", n)
	}
}

// The same question is one review whether or not a caller that joins it is atHead: it waits where the first asked it.
func TestACheckAtHeadJoinsTheSameQuestionAlreadyWaiting(t *testing.T) {
	var mu sync.Mutex
	var order []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(raw, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		mu.Lock()
		order = append(order, review.Spec.ResourceAttributes.Namespace)
		mu.Unlock()
		review.APIVersion, review.Kind, review.Status.Allowed = "authorization.k8s.io/v1", "SelfSubjectAccessReview", true
		writeJSON(w, review)
	}))
	t.Cleanup(srv.Close)
	impersonationEnabled, clientRates = true, rates{qps: 20, burst: 1}
	t.Cleanup(func() { impersonationEnabled, clientRates = false, rates{} })
	b, err := buildClientBundle(cluster.Info{ID: "default", KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(b)
	ctx := wideCaller("reader@example.com")
	var wg sync.WaitGroup
	ask := func(ctx context.Context, ns string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.mayList(ctx, b, "pods", ns); err != nil {
				t.Error(err)
			}
		}()
	}
	for _, ns := range []string{"a", "b", "c", "d", "e", "f"} {
		ask(ctx, "other-"+ns)
	}
	time.Sleep(20 * time.Millisecond)
	ask(ctx, "same")
	time.Sleep(20 * time.Millisecond)
	ask(atHead(ctx), "same")
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	if len(order) != 7 || order[len(order)-1] != "same" {
		t.Errorf("reviews in order %v, want 7 with the shared question last, where it was first asked", order)
	}
}

// A check asked again that a check at the head passed is counted as passed over, whatever goes between.
func TestACheckAskedAgainPassedByTheHeadIsCounted(t *testing.T) {
	passed := 0
	waits := clientWait.forLimiter(limiterUser)
	waits.passedOver = prometheus.ObserverFunc(func(float64) { passed++ })
	s := newLineSim(100, 1)
	s.l = newTurnLimiter(100, 1, waits)
	s.ask(turnFront, false)
	s.ask(turnFront, false)
	s.now = s.now.Add(time.Millisecond)
	s.ask(turnFront, true)
	s.now = s.now.Add(time.Millisecond)
	s.askHead(turnFront, false)
	s.run(time.Minute)
	if passed != 1 {
		t.Errorf("%d counted as passed over, want the 1 check asked again", passed)
	}
}

// With the front waiting longer than the bound too, a check at the head does not wait for the front's other requests,
// nor for a check asked again that waited the bound while first requests that came before that one still wait.
func TestTheHeadDoesNotWaitWithTheLineWhenAChecksAskedAgainWaitedTheBound(t *testing.T) {
	withPassOverLimit(t, time.Second)
	for _, againFirst := range []bool{true, false} {
		s := newLineSim(100, 1)
		s.ask(turnFront, false)
		var line, head []*turnWaiter
		var again *turnWaiter
		for range 50 {
			line = append(line, s.ask(turnFront, false))
		}
		askAgain := func() { again = s.ask(turnFront, true) }
		askHeads := func() {
			for range 4 {
				head = append(head, s.askHead(turnFront, false))
			}
		}
		first, second := askAgain, askHeads
		if !againFirst {
			first, second = askHeads, askAgain
		}
		s.now = s.now.Add(time.Millisecond)
		first()
		s.now = s.now.Add(time.Millisecond)
		second()
		s.now = s.now.Add(2 * time.Second)
		s.run(time.Minute)
		want := head
		if !slices.Equal(s.order[:len(want)], want) {
			at := []int{}
			for _, w := range head {
				at = append(at, slices.Index(s.order, w))
			}
			t.Errorf("the check asked again first %v: the checks at the head had tokens %v, the check asked again %d", againFirst, at, slices.Index(s.order, again))
		}
		if len(s.order) != len(line)+5 {
			t.Errorf("%d given, want %d", len(s.order), len(line)+5)
		}
		// every other first request came before it, so it keeps its place by arrival
		if last := slices.Index(s.order, again); last != len(line)+4 {
			t.Errorf("the check asked again first %v: it had token %d, want the last", againFirst, last)
		}
	}
}
