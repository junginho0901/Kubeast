package k8s

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// lineSim drives a turnLimiter on a clock of its own, as serve does.
type lineSim struct {
	l          *turnLimiter
	start, now time.Time
	given      map[*turnWaiter]time.Duration
	order      []*turnWaiter
}

func newLineSim(qps float32, burst int) *lineSim {
	start := time.Now()
	return &lineSim{l: newTurnLimiter(qps, burst, clientWait.forLimiter(limiterUser)), start: start, now: start, given: map[*turnWaiter]time.Duration{}}
}

// ask is a request coming now: nil when it went at once.
func (s *lineSim) ask(class turnClass, again bool) *turnWaiter {
	return s.l.arrive(s.now, again, class)
}

// run hands out tokens until until, or no one waits.
func (s *lineSim) run(until time.Duration) {
	end := s.start.Add(until)
	for s.l.waiting() > 0 && s.now.Before(end) {
		if d := s.l.hold(s.now); d > 0 {
			s.now = s.now.Add(d)
			continue
		}
		r, delay, _ := s.l.take(s.now)
		s.now = s.now.Add(delay)
		if w := s.l.give(r, s.now); w != nil {
			s.given[w] = s.now.Sub(s.start)
			s.order = append(s.order, w)
		}
	}
}

// With hundreds of requests waiting behind it a screen's request still goes at once: they leave it half the burst.
func TestRequestsBehindDoNotHoldUpAScreen(t *testing.T) {
	s := newLineSim(100, 200)
	s.ask(turnFront, false)
	for range 1000 {
		s.ask(turnBehind, false)
		s.ask(turnGraphPages, false)
	}
	s.run(500 * time.Millisecond)
	var screen []*turnWaiter
	for range 90 {
		if w := s.ask(turnFront, false); w != nil {
			screen = append(screen, w)
		}
	}
	came := s.now.Sub(s.start)
	s.run(time.Second)
	// the one token in backEvery that goes behind may make one of them wait for the next
	for i, w := range screen {
		if at, ok := s.given[w]; !ok || at-came > 20*time.Millisecond {
			t.Fatalf("request %d of the screen waited %v behind %d others (%v)", i, at-came, s.l.waitingBack(), ok)
		}
	}
}

// With no screen asking, those behind are read as fast as before: the whole burst, then the rate.
func TestRequestsBehindAreNotSlowerOnAQuietCluster(t *testing.T) {
	s := newLineSim(100, 200)
	var last *turnWaiter
	atOnce := 0
	for range 400 {
		if w := s.ask(turnBehind, false); w != nil {
			last = w
		} else {
			atOnce++
		}
	}
	s.run(time.Minute)
	if atOnce != 200 || s.given[last] > 2100*time.Millisecond {
		t.Fatalf("%d went at once and the last after %v, want 200 and 2 s", atOnce, s.given[last])
	}
}

// While the screens keep the line full, those behind still get one token in backEvery, their two classes taking turns
// and each in the order it came.
func TestRequestsBehindEndUnderAFullLine(t *testing.T) {
	s := newLineSim(100, 1)
	s.ask(turnFront, false)
	var front []*turnWaiter
	for range 3000 {
		front = append(front, s.ask(turnFront, false))
	}
	var behind []*turnWaiter
	for range 4 {
		behind = append(behind, s.ask(turnGraphPages, false))
	}
	for range 4 {
		behind = append(behind, s.ask(turnBehind, false))
	}
	s.run(10 * time.Second)
	var got []turnClass
	for i, w := range s.order {
		if w.class != turnFront {
			got = append(got, w.class)
			if i%backEvery != backEvery-1 {
				t.Errorf("one behind got turn %d, want one in %d", i, backEvery)
			}
		}
	}
	want := []turnClass{turnGraphPages, turnBehind, turnGraphPages, turnBehind, turnGraphPages, turnBehind, turnGraphPages, turnBehind}
	if !slices.Equal(got, want) {
		t.Fatalf("turns behind went to %v", got)
	}
	for _, class := range [][]*turnWaiter{behind[:4], behind[4:]} {
		for i := 1; i < len(class); i++ {
			if s.given[class[i]] <= s.given[class[i-1]] {
				t.Fatal("a class was not served in the order it came")
			}
		}
	}
}

// A check asked again keeps its bound however many wait behind.
func TestACheckAskedAgainIsNotHeldByRequestsBehind(t *testing.T) {
	withPassOverLimit(t, time.Second)
	s := newLineSim(100, 1)
	s.ask(turnFront, false)
	for range 500 {
		s.ask(turnBehind, false)
	}
	again := s.ask(turnFront, true)
	s.now = s.now.Add(time.Millisecond)
	for range 1000 {
		s.ask(turnFront, false)
	}
	s.run(3 * time.Second)
	// a thousand that came after it would take 10 s: only its bound lets it go after about one
	if at, ok := s.given[again]; !ok || at > 1100*time.Millisecond {
		t.Fatalf("the check asked again went after %v (%v)", at, ok)
	}
}

// A request that leaves takes no token and no place with it, and the line goes on.
func TestARequestBehindThatLeavesIsOutOfTheLine(t *testing.T) {
	l := newTurnLimiter(20, 4, clientWait.forLimiter(limiterUser))
	if err := l.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, leave := context.WithCancel(behind(context.Background(), turnBehind))
	var left sync.WaitGroup
	var gone atomic.Int64
	for range 20 {
		left.Add(1)
		go func() {
			defer left.Done()
			if l.Wait(ctx) != nil {
				gone.Add(1)
			}
		}()
	}
	time.Sleep(30 * time.Millisecond)
	leave()
	left.Wait()
	l.mu.Lock()
	n := l.waiting()
	l.mu.Unlock()
	if n != 0 || gone.Load() == 0 {
		t.Fatalf("%d left in the line, %d gone", n, gone.Load())
	}
	within, cancel := context.WithTimeout(behind(context.Background(), turnGraphPages), 3*time.Second)
	defer cancel()
	if err := l.Wait(within); err != nil {
		t.Fatal(err)
	}
}

// A screen's request that comes while those behind wait for spare tokens does not wait with them, and they end.
func TestAScreenWakesTheLine(t *testing.T) {
	l := newTurnLimiter(10, 10, clientWait.forLimiter(limiterUser))
	if err := l.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	var done sync.WaitGroup
	for range 12 {
		done.Add(1)
		go func() {
			defer done.Done()
			if err := l.Wait(behind(context.Background(), turnBehind)); err != nil {
				t.Error(err)
			}
		}()
	}
	time.Sleep(50 * time.Millisecond)
	// the reserve, five, is the screen's
	start := time.Now()
	for range 5 {
		if err := l.Wait(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if took := time.Since(start); took > 80*time.Millisecond {
		t.Errorf("five requests of a screen took %v with the reserve kept for them", took)
	}
	done.Wait()
}

// A person's own question from a screen does not join the same question waiting behind the line for an applications' read.
func TestAScreensCheckDoesNotWaitWithTheSameCheckBehind(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(raw, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		mu.Lock()
		asked = append(asked, review.Spec.ResourceAttributes.Namespace)
		mu.Unlock()
		review.APIVersion, review.Kind, review.Status.Allowed = "authorization.k8s.io/v1", "SelfSubjectAccessReview", true
		writeJSON(w, review)
	}))
	t.Cleanup(srv.Close)
	impersonationEnabled, clientRates = true, rates{qps: 5, burst: 2}
	t.Cleanup(func() { impersonationEnabled, clientRates = false, rates{} })
	b, err := buildClientBundle(cluster.Info{ID: "default", KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(b)
	ctx := wideCaller("reader@example.com")
	later, leave := context.WithCancel(behind(ctx, turnBehind))
	var wg sync.WaitGroup
	for i := range 30 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = s.mayList(later, b, "pods", "other-"+strconv.Itoa(i))
		}()
	}
	time.Sleep(100 * time.Millisecond)
	wg.Add(1)
	go func() { defer wg.Done(); _, _ = s.mayList(later, b, "pods", "same") }()
	time.Sleep(100 * time.Millisecond)
	start := time.Now()
	if _, err := s.mayList(ctx, b, "pods", "same"); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took > time.Second {
		t.Errorf("the screen's check took %v behind 30 others at 5 a second", took)
	}
	leave()
	wg.Wait()
}

// Every request of the applications' screens to the cluster as the person waits behind the screens.
func TestTheApplicationsAskBehind(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			writeJSON(w, map[string]any{"apiVersion": "authorization.k8s.io/v1", "kind": "SelfSubjectAccessReview", "status": map[string]any{"allowed": true}})
			return
		}
		writeJSON(w, map[string]any{"items": []any{}})
	}))
	t.Cleanup(srv.Close)
	impersonationEnabled, clientRates = true, rates{qps: 100, burst: 200}
	t.Cleanup(func() { impersonationEnabled, clientRates = false, rates{} })
	b, err := buildClientBundle(cluster.Info{ID: "default", KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)})
	if err != nil {
		t.Fatal(err)
	}
	var s *Service
	var mu sync.Mutex
	seen := map[turnClass]int{}
	// discovery asks without a caller, once for everyone
	turnAsked = func(ctx context.Context) {
		if _, ok := auth.FromContext(ctx); !ok {
			return
		}
		mu.Lock()
		seen[classOf(ctx)]++
		mu.Unlock()
	}
	t.Cleanup(func() { turnAsked = nil })
	ctx := wideCaller("reader@example.com")
	for name, read := range map[string]func() error{
		"applications": func() error { _, err := s.GetApplications(ctx, nil, false); return err },
		"members": func() error {
			_, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "pods"})
			return err
		},
	} {
		mu.Lock()
		clear(seen)
		mu.Unlock()
		s = &Service{cache: cache.New("", 0, 0, "")}
		s.defaultBundle.Store(b)
		err := read()
		mu.Lock()
		t.Logf("%s: asked by class %v (%v)", name, seen, err)
		if seen[turnBehind] == 0 || seen[turnFront] != 0 || seen[turnGraphPages] != 0 {
			t.Errorf("%s: asked by class %v, want all behind", name, seen)
		}
		mu.Unlock()
	}
}

// A graph of more than a page asks its later pods behind the screens and takes its place among the big reads again
// every yieldPages pages, its other lists behind too; a graph of one page asks as any screen does.
func TestALargeGraphAsksBehindAndTakesTurns(t *testing.T) {
	var mu sync.Mutex
	asked := map[string][]turnClass{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if !strings.HasSuffix(r.URL.Path, "/pods") {
			_, _ = w.Write([]byte(`{"items":[]}`))
			return
		}
		page, _ := strconv.Atoi(r.URL.Query().Get("continue"))
		list := corev1.PodList{Items: []corev1.Pod{{ObjectMeta: metav1.ObjectMeta{Name: "p" + strconv.Itoa(page)}}}}
		if strings.Contains(r.URL.Path, "/namespaces/big/") && page < 3 {
			list.Continue = strconv.Itoa(page + 1)
		}
		_ = json.NewEncoder(w).Encode(list)
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1, WrapTransport: func(rt http.RoundTripper) http.RoundTripper {
		return roundTripperFunc(func(r *http.Request) (*http.Response, error) {
			kind := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
			mu.Lock()
			asked[kind] = append(asked[kind], classOf(r.Context()))
			mu.Unlock()
			return rt.RoundTrip(r)
		})
	}})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	old := yieldPages
	taken := 0
	yieldPages, placeTaken = 1, func() { taken++ }
	t.Cleanup(func() { yieldPages, placeTaken = old, nil })

	if _, err := s.GetResourceGraph(context.Background(), []string{"big"}, ResourceGraphOptions{}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if want := []turnClass{turnFront, turnGraphPages, turnGraphPages, turnGraphPages}; !slices.Equal(asked["pods"], want) {
		t.Errorf("the pods' pages asked as %v, want %v", asked["pods"], want)
	}
	for kind, classes := range asked {
		if kind != "pods" && slices.ContainsFunc(classes, func(c turnClass) bool { return c != turnBehind }) {
			t.Errorf("%s of a large graph asked as %v", kind, classes)
		}
	}
	if taken != 3 {
		t.Errorf("%d places taken for 3 pages past the first, want 3: it gives its place up between them", taken)
	}
	clear(asked)
	mu.Unlock()
	if _, err := s.GetResourceGraph(context.Background(), []string{"small"}, ResourceGraphOptions{}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	for kind, classes := range asked {
		if slices.ContainsFunc(classes, func(c turnClass) bool { return c != turnFront }) {
			t.Errorf("%s of a small graph asked as %v", kind, classes)
		}
	}
}
