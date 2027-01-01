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

	"github.com/prometheus/client_golang/prometheus"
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
	return s.l.arrive(s.now, again, false, class)
}

// screenWaited is the line as after a screen's request waited in it.
func (s *lineSim) screenWaited() { s.l.reserveUntil = s.now.Add(reserveFor) }

// appsBusy is the line as after a minute of the applications' requests filling it: large graphs stand behind.
func (s *lineSim) appsBusy() {
	s.l.tick(s.now)
	for i := range s.l.apps {
		s.l.apps[i] = 100
	}
	s.l.apps[s.l.sec%int64(len(s.l.apps))] = 0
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
	s.screenWaited()
	s.appsBusy()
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

// Half the burst is kept for the screens from when one of their requests waited more than reserveAfterWait, for
// reserveFor after it.
func TestTheReserveIsKeptOnlyAfterAScreenWaited(t *testing.T) {
	// behindAtOnce is how many of a burst's requests behind go at once when the bucket is full again, at at.
	behindAtOnce := func(s *lineSim, at time.Duration) (n int) {
		s.now = s.start.Add(at)
		for range 200 {
			if s.ask(turnBehind, false) == nil {
				n++
			}
		}
		s.run(time.Hour)
		return n
	}
	for _, c := range []struct{ screen, kept int }{{219, 200}, {222, 100}} {
		s := newLineSim(100, 200)
		var last *turnWaiter
		for range c.screen {
			last = s.ask(turnFront, false)
		}
		s.run(time.Hour)
		came := s.given[last]
		if n := behindAtOnce(s, came+10*time.Second); n != c.kept {
			t.Errorf("after a screen waited %v: %d behind went at once, want %d", came, n, c.kept)
		}
		if c.kept == 200 {
			continue
		}
		if n := behindAtOnce(s, came+reserveFor-time.Second); n != 100 {
			t.Errorf("a second before reserveFor ends %d went at once, want 100", n)
		}
		if n := behindAtOnce(s, came+reserveFor+10*time.Second); n != 200 {
			t.Errorf("after reserveFor %d went at once, want 200", n)
		}
	}
}

// With screens asking 40 a second, which none waits for, a large graph and three at once end as soon as they did when
// every request stood in one line.
func TestLargeGraphsAreNotSlowerWithNoScreenWaiting(t *testing.T) {
	const serve, warm = 30 * time.Millisecond, 2 * time.Second
	// a graph is its pod pages one after another beside its other lists, 18 side by side
	end := func(graphs int, pages, lists turnClass) time.Duration {
		type stream struct {
			class turnClass
			left  *int
			free  time.Duration
		}
		var streams []*stream
		total := 0
		for range graphs {
			p, l := 103, 160
			total += p + l
			streams = append(streams, &stream{class: pages, left: &p, free: warm})
			for range 18 {
				streams = append(streams, &stream{class: lists, left: &l, free: warm})
			}
		}
		s := newLineSim(100, 200)
		s.appsBusy()
		waiting := map[*turnWaiter]*stream{}
		var now, last time.Duration
		done := 0
		went := func(st *stream) {
			done++
			last, st.free = now+serve, now+serve
		}
		for next := time.Duration(0); done < total && now < 10*time.Minute; now += time.Millisecond {
			s.now = s.start.Add(now)
			for ; next <= now; next += time.Second / 40 {
				s.ask(turnFront, false)
			}
			for _, st := range streams {
				if st.free < 0 || st.free > now || *st.left == 0 {
					continue
				}
				*st.left--
				st.free = -1
				if w := s.ask(st.class, false); w != nil {
					waiting[w] = st
				} else {
					went(st)
				}
			}
			for s.l.waiting() > 0 && s.l.hold(s.now) == 0 && s.l.bucket.TokensAt(s.now) >= 1 {
				r, _, _ := s.l.take(s.now)
				if st := waiting[s.l.give(r, s.now)]; st != nil {
					went(st)
				}
			}
		}
		if done != total {
			t.Fatalf("%d of %d requests went", done, total)
		}
		return last - warm
	}
	for _, graphs := range []int{1, 3} {
		before, after := end(graphs, turnFront, turnFront), end(graphs, turnGraphPages, turnGraphLists)
		t.Logf("%d graphs: %v in one line, %v behind", graphs, before, after)
		if after > before+100*time.Millisecond {
			t.Errorf("%d graphs ended after %v, %v in one line", graphs, after, before)
		}
	}
}

// While the screens keep the line full, those behind still get one token in backEvery, the applications' and the large
// graphs' as behind any line (appsPerGraph to one) and each in the order it came.
func TestRequestsBehindEndUnderAFullLine(t *testing.T) {
	s := newLineSim(100, 1)
	s.appsBusy()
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
	want := []turnClass{turnBehind, turnBehind, turnBehind, turnGraphPages, turnBehind, turnGraphPages, turnGraphPages, turnGraphPages}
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

// A screen's request that comes to an empty bucket while the line sleeps for one behind has the next token.
func TestAScreenWakesTheLine(t *testing.T) {
	l := newTurnLimiter(20, 4, clientWait.forLimiter(limiterUser))
	l.reserveUntil = time.Now().Add(reserveFor)
	for range 4 {
		if err := l.Wait(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	// the one behind waits for three tokens, 150 ms; one is 50 ms
	ctx, leave := context.WithCancel(behind(context.Background(), turnBehind))
	var done sync.WaitGroup
	done.Add(1)
	go func() { defer done.Done(); _ = l.Wait(ctx) }()
	time.Sleep(10 * time.Millisecond)
	start := time.Now()
	if err := l.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took > 90*time.Millisecond {
		t.Errorf("a screen's request took %v while the line slept for one behind", took)
	}
	leave()
	done.Wait()
}

// One behind that screens' requests went past counts as passed over, though none of them waited.
func TestABehindRequestPassedByScreensThatDidNotWaitIsCounted(t *testing.T) {
	passed := 0
	waits := clientWait.forLimiter(limiterUser)
	waits.passedOver = prometheus.ObserverFunc(func(float64) { passed++ })
	s := newLineSim(100, 200)
	s.l.waits = waits
	s.screenWaited()
	for range 100 {
		s.ask(turnFront, false)
	}
	s.ask(turnBehind, false)
	s.now = s.now.Add(time.Millisecond)
	for range 40 {
		s.ask(turnFront, false)
	}
	s.run(time.Minute)
	if passed != 1 {
		t.Errorf("%d counted as passed over, want 1", passed)
	}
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

// Every request of the applications' screens to the cluster as the person waits behind the screens; of a list of pods
// kept to one application, what the filter needs does. Pod rows listed as the person never wait behind.
func TestTheApplicationsAskBehind(t *testing.T) {
	var podLists atomic.Int64 // pod rows' lists as the person
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.Header.Get("Impersonate-User") == "reader@example.com" && strings.HasSuffix(r.URL.Path, "/pods") {
			podLists.Add(1)
		}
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
		podLists.Store(0)
		mu.Unlock()
		s = &Service{cache: cache.New("", 0, 0, "")}
		s.defaultBundle.Store(b)
		err := read()
		mu.Lock()
		t.Logf("%s: asked by class %v (%v)", name, seen, err)
		// in front are only the pod rows' lists, made where the watch of them has not synced
		if seen[turnBehind] == 0 || int64(seen[turnFront]) != podLists.Load() || seen[turnGraphPages] != 0 {
			t.Errorf("%s: asked by class %v, want all but the pod rows behind", name, seen)
		}
		mu.Unlock()
	}
	// pod rows listed as the person, the watch of them not yet synced
	mu.Lock()
	clear(seen)
	podLists.Store(0)
	mu.Unlock()
	s = &Service{cache: cache.New("", 0, 0, ""), podSyncWait: time.Nanosecond}
	fresh, err := buildClientBundle(cluster.Info{ID: "default", KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)})
	if err != nil {
		t.Fatal(err)
	}
	s.defaultBundle.Store(fresh)
	set, err := s.callerPodRowsIn(behind(ctx, turnBehind), nil, "", false)
	if err != nil {
		t.Fatal(err)
	}
	set.done()
	mu.Lock()
	if seen[turnFront] == 0 {
		t.Errorf("pod rows as the person: asked by class %v, want the list in front", seen)
	}
	clear(seen)
	podLists.Store(0)
	mu.Unlock()
	s = &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(b)
	_, err = s.GetPodPageJSON(ctx, PodPageQuery{App: appKeyNone})
	mu.Lock()
	defer mu.Unlock()
	t.Logf("pods of an application: asked by class %v (%v)", seen, err)
	if err != nil || seen[turnBehind] == 0 || int64(seen[turnFront]) != podLists.Load() || seen[turnGraphPages] != 0 {
		t.Errorf("pods of an application: asked by class %v (%v), want the filter's checks behind", seen, err)
	}
}

// A graph of more than a page asks its later pods behind the screens and takes its place among the big reads again
// once it held it for yieldHeld, its other lists behind too; a graph of one page asks as any screen does.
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
	old := yieldHeld
	taken := 0
	yieldHeld, placeTaken = 0, func() { taken++ }
	t.Cleanup(func() { yieldHeld, placeTaken = old, nil })

	if _, err := s.GetResourceGraph(context.Background(), []string{"big"}, ResourceGraphOptions{}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if want := []turnClass{turnFront, turnGraphPages, turnGraphPages, turnGraphPages}; !slices.Equal(asked["pods"], want) {
		t.Errorf("the pods' pages asked as %v, want %v", asked["pods"], want)
	}
	for kind, classes := range asked {
		if kind != "pods" && slices.ContainsFunc(classes, func(c turnClass) bool { return c != turnGraphLists }) {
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

// An application's screen reading a list of more than a page holds the big read's place, which a screen's read of two
// pages waits for: that read ends no later than with every request in one line, as it was before there were classes.
func TestAnApplicationsPageHoldingAPlaceDoesNotSlowAScreen(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			writeJSON(w, map[string]any{"apiVersion": "authorization.k8s.io/v1", "kind": "SelfSubjectAccessReview", "status": map[string]any{"allowed": true}})
			return
		}
		meta := map[string]any{}
		if r.URL.Query().Get("continue") == "" {
			meta["continue"] = "1"
		}
		if strings.HasSuffix(r.URL.Path, "/configmaps") {
			writeJSON(w, map[string]any{"apiVersion": "meta.k8s.io/v1", "kind": "PartialObjectMetadataList", "metadata": meta, "items": []any{}})
			return
		}
		writeJSON(w, map[string]any{"apiVersion": "v1", "kind": "PodList", "metadata": meta, "items": []any{}})
	}))
	t.Cleanup(srv.Close)
	impersonationEnabled, clientRates = true, rates{qps: 20, burst: 4}
	t.Cleanup(func() { impersonationEnabled, clientRates = false, rates{} })
	bigReadShare.registered(2) // one place for this cluster, as with two clusters registered
	t.Cleanup(func() { bigReadShare.registered(1) })
	screen := func(app func(context.Context) context.Context) time.Duration {
		b, err := buildClientBundle(cluster.Info{ID: "default", KubeconfigBlob: strings.Replace(testKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)})
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{cache: cache.New("", 0, 0, "")}
		s.defaultBundle.Store(b)
		ctx, stop := context.WithCancel(wideCaller("reader@example.com"))
		var wg sync.WaitGroup
		defer wg.Wait()
		defer stop()
		ask := func(ctx context.Context, namespace string) {
			wg.Add(1)
			go func() { defer wg.Done(); _, _ = s.mayList(ctx, b, "pods", namespace) }()
		}
		held := make(chan struct{})
		var once sync.Once
		placeTaken = func() {
			once.Do(func() {
				// 100 access checks of the applications' screens come before the next page is asked
				for i := range 100 {
					ask(app(ctx), "app-"+strconv.Itoa(i))
				}
				time.Sleep(150 * time.Millisecond)
				close(held)
			})
		}
		defer func() { placeTaken = nil }()
		// screens ask 12 a second of the 20
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; ctx.Err() == nil; i++ {
				ask(ctx, "screen-"+strconv.Itoa(i))
				time.Sleep(83 * time.Millisecond)
			}
		}()
		time.Sleep(300 * time.Millisecond)
		r := s.newTableRead()
		ended := make(chan error, 1)
		go func() {
			ended <- readAppKinds(app(ctx), r, []appKind{appMetadata(b.clientset, []string{"api", "v1"}, "", "ConfigMap", "configmaps", func(*metav1.ObjectMeta) {})}, []string{""},
				func(string) error { return nil })
		}()
		<-held
		start := time.Now()
		if err := eachPod(ctx, b.clientset.CoreV1(), "", metav1.ListOptions{}, func(*corev1.Pod) {}); err != nil {
			t.Fatal(err)
		}
		took := time.Since(start)
		if err := <-ended; err != nil {
			t.Error(err)
		}
		return took
	}
	oneLine := screen(func(ctx context.Context) context.Context { return ctx })
	classes := screen(func(ctx context.Context) context.Context { return behind(ctx, turnBehind) })
	t.Logf("a screen's read of two pages: %v in one line, %v with the classes", oneLine.Round(100*time.Millisecond), classes.Round(100*time.Millisecond))
	if classes > oneLine {
		t.Errorf("a screen's read of two pages took %v, %v with every request in one line", classes, oneLine)
	}
}

// The pages of an applications' list past the first stand with a large graph's pods, apart from the access checks, and
// give their place up once they held it for yieldHeld.
func TestAnApplicationsLongListTakesTurns(t *testing.T) {
	var mu sync.Mutex
	var asked []turnClass
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page, _ := strconv.Atoi(r.URL.Query().Get("continue"))
		meta := map[string]any{}
		if page < 3 {
			meta["continue"] = strconv.Itoa(page + 1)
		}
		writeJSON(w, map[string]any{"apiVersion": "meta.k8s.io/v1", "kind": "PartialObjectMetadataList", "metadata": meta, "items": []any{}})
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1, WrapTransport: func(rt http.RoundTripper) http.RoundTripper {
		return roundTripperFunc(func(r *http.Request) (*http.Response, error) {
			mu.Lock()
			asked = append(asked, classOf(r.Context()))
			mu.Unlock()
			return rt.RoundTrip(r)
		})
	}})
	if err != nil {
		t.Fatal(err)
	}
	old := yieldHeld
	taken := 0
	yieldHeld, placeTaken = 0, func() { taken++ }
	t.Cleanup(func() { yieldHeld, placeTaken = old, nil })
	s := &Service{cache: cache.New("", 0, 0, "")}
	err = readAppKinds(behind(context.Background(), turnBehind), s.newTableRead(), []appKind{appMetadata(cs, []string{"api", "v1"}, "", "ConfigMap", "configmaps", func(*metav1.ObjectMeta) {})}, []string{""},
		func(string) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if want := []turnClass{turnBehind, turnAppPages, turnAppPages, turnAppPages}; !slices.Equal(asked, want) || taken != 3 {
		t.Errorf("pages asked as %v with %d places taken, want %v and 3", asked, taken, want)
	}
}

// A large graph's pods keep their place for yieldHeld whatever they read, then give it up to a read that waits, and
// keep it when none does: one that comes to wait then has it before the next page. A read made again of the Timeline
// still takes turns by pages.
func TestAReadBehindGivesItsPlaceUpByTime(t *testing.T) {
	turns(t, 20) // one place
	now := time.Unix(1000, 0)
	yieldClock = func() time.Time { return now }
	t.Cleanup(func() { yieldClock = time.Now })
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var held pagedRead
	defer held.done()
	of := yielding(behind(ctx, turnGraphPages))
	page := func() {
		if err := held.nextPage(of); err != nil {
			t.Fatal(err)
		}
	}
	// waits says whether a read that comes to wait now has the place before the next page
	waits := func() bool {
		var w waiter
		w.start(t)
		page()
		got := w.got.Load()
		if !got {
			held.done()
		}
		w.wg.Wait()
		return got
	}

	page()
	var w waiter
	w.start(t)
	now = now.Add(yieldHeld - time.Millisecond)
	for range 30 {
		page()
	}
	if w.got.Load() {
		t.Fatal("the place was given up before yieldHeld")
	}
	now = now.Add(time.Millisecond)
	page()
	if !w.got.Load() {
		t.Fatal("the place was not given up to the read that waited past yieldHeld")
	}
	w.wg.Wait()

	// counted again from the place taken back
	if waits() {
		t.Fatal("given up at once after it was taken back")
	}
	page()
	now = now.Add(yieldHeld)
	page()
	if _, ok := bigReadShare.tryTake(""); ok {
		t.Fatal("with no one waiting the place was given up")
	}
	if !waits() {
		t.Fatal("a read that came to wait past yieldHeld did not have the place before the next page")
	}

	// a read waiting for the place again that ends leaves none taken
	held.done()
	page()
	now = now.Add(yieldHeld)
	other := make(chan func(), 1)
	go func() {
		give, err := bigReadShare.all.Take(context.Background())
		if err != nil {
			t.Error(err)
		}
		other <- give
	}()
	if !eventually(t, 5*time.Second, func() bool { return waitingForAPlace() == 1 }) {
		t.Fatal("nothing waits for the place")
	}
	ending, end := context.WithTimeout(of, 50*time.Millisecond)
	defer end()
	if err := held.nextPage(ending); err == nil {
		t.Fatal("the place was had while another held it")
	}
	(<-other)()
	held.done()
	give, ok := bigReadShare.tryTake("")
	if !ok {
		t.Fatal("the place was lost")
	}
	give()

	timeline := yielding(ctx)
	var read pagedRead
	defer read.done()
	if err := read.nextPage(timeline); err != nil {
		t.Fatal(err)
	}
	var next waiter
	next.start(t)
	now = now.Add(2 * yieldHeld)
	for range 19 {
		if err := read.nextPage(timeline); err != nil {
			t.Fatal(err)
		}
	}
	if next.got.Load() {
		t.Fatal("a Timeline's read gave its place up before its pages")
	}
	if err := read.nextPage(timeline); err != nil {
		t.Fatal(err)
	}
	if !next.got.Load() {
		t.Fatal("a Timeline's read kept its place past yieldPages")
	}
	next.wg.Wait()
}

// With no request of the applications' screens, a large graph's requests are given their tokens in the order of a line
// with no classes, as 0.9.2 gave them, but for checks asked again: one of the graph's goes before one that came first only
// graphLeastShare after the graph's last turn, and in a line with no classes at any time.
func TestWithNoApplicationsScreensTheLineIsAsWithoutClasses(t *testing.T) {
	// againAt is whether the request i is a check asked again: some of the screens' own requests are.
	againAt := func(i int) bool { return i%3 == 0 && i%7 == 3 }
	// early counts the graph's waiting requests given before a check asked again that came first, within graphLeastShare of
	// the graph's last turn.
	var early int
	order := func(classes [3]turnClass, again func(int) bool) (got []int) {
		early = 0
		s := newLineSim(100, 5)
		came, waiting := map[*turnWaiter]int{}, map[int]bool{}
		var turn time.Time
		given := func(w *turnWaiter, at time.Time) {
			i := came[w]
			got = append(got, i)
			delete(waiting, i)
			if i%3 == 0 {
				return
			}
			if at.Sub(turn) < graphLeastShare {
				for j := range waiting {
					if j < i && againAt(j) {
						early++
						break
					}
				}
			}
			turn = at
		}
		for i := range 600 {
			s.now = s.now.Add(time.Microsecond) // no two come at once
			if w := s.ask(classes[i%3], again(i)); w != nil {
				came[w], waiting[i] = i, true
			} else {
				got = append(got, i)
			}
			if i%3 == 0 {
				s.now = s.now.Add(20 * time.Millisecond)
				for s.l.waiting() > 0 && s.l.hold(s.now) == 0 && s.l.bucket.TokensAt(s.now) >= 1 {
					r, _, _ := s.l.take(s.now)
					given(s.l.give(r, s.now), s.now)
				}
			}
		}
		s.order = nil
		s.run(time.Hour)
		for _, w := range s.order {
			given(w, s.start.Add(s.given[w]))
		}
		if len(got) != 600 {
			t.Fatalf("%d given", len(got))
		}
		return got
	}
	oneLine := [3]turnClass{turnFront, turnFront, turnFront}
	classed := [3]turnClass{turnFront, turnGraphPages, turnGraphLists}

	never := func(int) bool { return false }
	if !slices.Equal(order(classed, never), order(oneLine, never)) {
		t.Fatal("not in the order of a line with no classes")
	}

	order(classed, againAt)
	if early != 0 {
		t.Errorf("%d of the graph's requests went before a check asked again that came first, within graphLeastShare", early)
	}
	order(oneLine, againAt)
	if early == 0 {
		t.Error("no early request in a line with no classes: the order tells nothing")
	}
}

// Large graphs stand behind from more than appsOn of the applications' requests a second on the mean of a minute, until
// under appsOff, each cluster's line by its own.
func TestLargeGraphsStandBehindByTheApplicationsRequests(t *testing.T) {
	s, other := newLineSim(100, 200), newLineSim(100, 200)
	at := s.start.Truncate(time.Second)
	// asks sends n of the applications' requests a second to the first line for the seconds from from
	asks := func(from, seconds, n int) {
		for i := range seconds {
			s.now = at.Add(time.Duration(from+i) * time.Second)
			for k := range n {
				s.ask([]turnClass{turnBehind, turnAppPages}[k%2], false)
			}
			s.l.first, s.l.again, s.l.back = nil, nil, [turnClasses][]*turnWaiter{}
		}
	}
	behind := func(second int, l *turnLimiter) bool {
		return l.standsBehind(at.Add(time.Duration(second) * time.Second))
	}
	asks(0, 1, 600)
	if behind(1, s.l) {
		t.Fatal("on at 10 a second")
	}
	asks(1, 1, 1)
	if !behind(2, s.l) {
		t.Fatal("not on over 10 a second")
	}
	if behind(2, other.l) {
		t.Fatal("another cluster's line is on")
	}
	if !behind(60, s.l) {
		t.Fatal("off within the window")
	}
	// the first second leaves the window: 1 request in the minute
	if behind(61, s.l) {
		t.Fatal("on a minute after the requests")
	}
	asks(200, 60, 11)
	if !behind(260, s.l) {
		t.Fatal("not on at 11 a second")
	}
	asks(260, 60, 5)
	if !behind(320, s.l) {
		t.Fatal("off at 5 a second, having been on")
	}
	asks(320, 1, 4)
	if behind(381, s.l) || behind(380, other.l) {
		t.Fatal("on under 5 a second")
	}
	s.l.apps, s.l.behindNow = [appsWindow + 1]int{}, false
	asks(500, 60, 9)
	if behind(560, s.l) {
		t.Fatal("on at 9 a second, having been off")
	}
}

// What a large graph has waiting behind when its line goes off is given in the order it came among the screens'.
func TestAGraphsRequestsBehindAreInTheFrontByArrivalOnceOff(t *testing.T) {
	s := newLineSim(100, 1)
	s.appsBusy()
	s.ask(turnFront, false)
	ask := func(class turnClass) *turnWaiter {
		s.now = s.now.Add(time.Microsecond)
		return s.ask(class, false)
	}
	screen1 := ask(turnFront)
	page := ask(turnGraphPages)
	screen2 := ask(turnFront)
	list := ask(turnGraphLists)
	screen3 := ask(turnFront)
	s.l.apps = [appsWindow + 1]int{}
	s.run(time.Second)
	if want := []*turnWaiter{screen1, page, screen2, list, screen3}; !slices.Equal(s.order, want) {
		var got []turnClass
		for _, w := range s.order {
			got = append(got, w.class)
		}
		t.Fatalf("%d given, as %v", len(got), got)
	}
}

// A large graph keeps its place to its end while its line has graphs in front, and gives it up by time while behind,
// whatever the line was when it took it.
func TestAGraphsPlaceFollowsTheLineAsItIsNow(t *testing.T) {
	turns(t, 20) // one place
	now := time.Unix(1000, 0)
	yieldClock = func() time.Time { return now }
	t.Cleanup(func() { yieldClock = time.Now })
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	l := newTurnLimiter(100, 200, clientWait.forLimiter(limiterUser))
	rc, err := rest.RESTClientFor(&rest.Config{Host: "http://127.0.0.1:1", APIPath: "/api", RateLimiter: l,
		ContentConfig: rest.ContentConfig{GroupVersion: &corev1.SchemeGroupVersion, NegotiatedSerializer: scheme.Codecs}})
	if err != nil {
		t.Fatal(err)
	}
	busy := func(on bool) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.tick(time.Now())
		n := 0
		if on {
			n = 100
		}
		for i := range l.apps {
			l.apps[i] = n
		}
	}
	graph := graphPagesPlace(ctx, rc)
	var held pagedRead
	defer held.done()
	page := func() {
		if err := held.nextPage(graph); err != nil {
			t.Fatal(err)
		}
	}
	page()
	var w waiter
	w.start(t)
	now = now.Add(2 * yieldHeld)
	page()
	if w.got.Load() {
		t.Fatal("taken with the line off, the place was given up")
	}
	busy(true)
	page()
	if !w.got.Load() {
		t.Fatal("taken with the line off, the place was kept once it was on")
	}
	w.wg.Wait()
	busy(false) // taken back while on
	var next waiter
	next.start(t)
	now = now.Add(2 * yieldHeld)
	page()
	if next.got.Load() {
		t.Fatal("taken with the line on, the place was given up once it was off")
	}
	held.done()
	next.wg.Wait()
}

// Behind, the applications' requests get appsPerGraph tokens for each of the large graphs', their checks and pages
// taking turns; either side alone gets every token.
func TestBehindTheApplicationsGetThreeTokensForEachOfTheGraphs(t *testing.T) {
	s := newLineSim(100, 1)
	s.appsBusy()
	s.ask(turnFront, false)
	came := func(class turnClass, n int) {
		for range n {
			s.now = s.now.Add(time.Microsecond)
			if s.ask(class, false) == nil {
				t.Fatalf("class %d went at once", class)
			}
		}
	}
	// the graphs' requests came first: the split is not by arrival
	came(turnGraphLists, 20)
	came(turnGraphPages, 20)
	came(turnBehind, 45)
	came(turnAppPages, 45)
	s.run(2 * time.Second)
	count := map[turnClass]int{}
	for i, w := range s.order {
		count[w.class]++
		if (i+1)%4 == 0 && i < 120 {
			if graph := count[turnGraphLists] + count[turnGraphPages]; graph != (i+1)/4 {
				t.Fatalf("after %d tokens the graphs had %d", i+1, graph)
			}
			if d := count[turnBehind] - count[turnAppPages]; d < -1 || d > 1 {
				t.Fatalf("after %d tokens: %d checks, %d pages", i+1, count[turnBehind], count[turnAppPages])
			}
		}
	}
	// the applications' 90 took 30 of the graphs'; the graphs' other 10 follow
	if len(s.order) != 130 || count[turnGraphLists] != 20 || count[turnGraphPages] != 20 {
		t.Fatalf("%d given, %v", len(s.order), count)
	}
	for _, w := range s.order[120:] {
		if w.class != turnGraphLists && w.class != turnGraphPages {
			t.Fatalf("class %d after the applications' last", w.class)
		}
	}
}
