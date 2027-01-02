package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// followAPI is a cluster whose events change: lists a page at a time as of their first page, and watches from a version.
type followAPI struct {
	mu         sync.Mutex
	now        map[string]corev1.Event // namespace/name
	log        []followChange
	version    int
	may        func(user, namespace string) bool
	lists      map[string][]corev1.Event // continue token → the rest
	firstPages map[string]int            // by user
	watches    int
	open       []chan string // closes the watches open: "" cleanly, else an error event of that code
	watchCode  int           // watches are answered with it while set
	expireNext int           // the next so many watches are answered 410
	holdSecond chan struct{} // second pages wait while set
	pagesHeld  int
	changed    chan struct{}
	reviews    []string // user, resource and namespace of each
	noApps     bool     // the apps lists are refused
	hangWatch  bool     // watches are not answered at all

	onList func(user, namespace string) // called as a list is asked from its start

	silent   chan struct{} // while set no request is answered; closed, they are dropped
	bigApps  bool          // the apps lists take two pages, so they are followed, and may be listed by everyone
	anyApps  bool          // the apps lists may be listed by everyone, of one page
	appsCode int           // the apps lists are answered with it while set
	ownCode  bool          // appsCode as from in front of the API server: without its Audit-ID
	noRight  string        // the resource the reviews refuse to everyone
	slow     time.Duration // lists of one item wait it
	checks   int           // lists of one item (checkTarget)
	asked    int           // requests received
	selected []string      // who sent a list with a field selector
	noReview bool          // events reviews are answered 500
	mute     bool          // the open watches give nothing, without closing
}

type followChange struct {
	version int
	kind    string
	e       corev1.Event
}

func newFollowAPI(n int) *followAPI {
	a := &followAPI{now: map[string]corev1.Event{}, lists: map[string][]corev1.Event{}, firstPages: map[string]int{}, version: 100,
		may: func(string, string) bool { return true }, changed: make(chan struct{})}
	for i := range n {
		a.set(randomEvent(i))
	}
	return a
}

// followRand draws the events and the changes of a test, from the seed following logs (FOLLOW_SEED draws them again).
var followRand *rand.Rand

// randomEvent is event i: of one of three namespaces, last seen within the last two days, some at the same second.
func randomEvent(i int) corev1.Event {
	ns := []string{"a", "a-b", "c"}[i%3]
	at := metav1.NewTime(time.Now().Truncate(time.Second).Add(-time.Duration(followRand.IntN(48*60)) * time.Minute))
	return corev1.Event{
		ObjectMeta:     metav1.ObjectMeta{Name: fmt.Sprintf("p%d.%x", i%50, i), Namespace: ns, UID: types.UID(fmt.Sprintf("u%d", i))},
		InvolvedObject: corev1.ObjectReference{Kind: "Pod", Namespace: ns, Name: fmt.Sprintf("p%d", i%50), APIVersion: "v1"},
		Type:           []string{"Normal", "Warning"}[followRand.IntN(2)], Reason: "R", Message: fmt.Sprintf("m %d", i),
		Source: corev1.EventSource{Component: "kubelet"}, FirstTimestamp: at, LastTimestamp: at, Count: int32(1 + i%3),
	}
}

func (a *followAPI) set(e corev1.Event) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.version++
	e.ResourceVersion = strconv.Itoa(a.version)
	key, kind := e.Namespace+"/"+e.Name, "ADDED"
	if _, ok := a.now[key]; ok {
		kind = "MODIFIED"
	}
	a.now[key] = e
	a.noteLocked(followChange{a.version, kind, e})
}

func (a *followAPI) remove(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e, ok := a.now[key]
	if !ok {
		return
	}
	delete(a.now, key)
	a.version++
	e.ResourceVersion = strconv.Itoa(a.version)
	a.noteLocked(followChange{a.version, "DELETED", e})
}

func (a *followAPI) noteLocked(c followChange) {
	a.log = append(a.log, c)
	close(a.changed)
	a.changed = make(chan struct{})
}

func (a *followAPI) keys() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var keys []string
	for k := range a.now {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

// closeWatches ends the watches open, cleanly with "".
func (a *followAPI) closeWatches(code string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, c := range a.open {
		c <- code
	}
	a.open = nil
}

func (a *followAPI) counts() (first, watches int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.firstPages[overviewCacheUser], a.watches
}

func (a *followAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	w.Header().Set("Content-Type", "application/json")
	a.mu.Lock()
	a.asked++
	silent := a.silent
	if strings.HasSuffix(r.URL.Path, "/controllerrevisions") && r.URL.Query().Get("limit") == "1" {
		a.checks++
	}
	a.mu.Unlock()
	if silent != nil {
		select {
		case <-silent:
			panic(http.ErrAbortHandler)
		case <-r.Context().Done():
			return
		}
	}
	if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		ra := review.Spec.ResourceAttributes
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		a.mu.Lock()
		may, noRight, failed := a.may, a.noRight, a.noReview
		a.reviews = append(a.reviews, strings.Join([]string{user, ra.Verb, ra.Group, ra.Resource, ra.Namespace}, " "))
		a.mu.Unlock()
		if failed {
			writeStatus(w, http.StatusInternalServerError, "InternalError", "the review could not be answered")
			return
		}
		a.mu.Lock()
		apps := (a.bigApps || a.anyApps) && ra.Group == "apps"
		a.mu.Unlock()
		review.Status.Allowed = (ra.Resource == "events" || apps) && ra.Resource != noRight && may(user, ra.Namespace)
		writeJSON(w, review)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/apis/apps/") {
		a.mu.Lock()
		refused, big, code, front, slow := a.noApps, a.bigApps, a.appsCode, a.ownCode, a.slow
		a.mu.Unlock()
		if slow > 0 && r.URL.Query().Get("limit") == "1" {
			time.Sleep(slow)
		}
		if code != 0 {
			if !front {
				w.Header().Set("Audit-Id", "1")
			}
			writeStatus(w, code, "InternalError", "apps failed")
			return
		}
		if refused {
			writeStatus(w, http.StatusForbidden, "Forbidden", "apps is forbidden")
			return
		}
		meta := map[string]string{"resourceVersion": "1"}
		switch q := r.URL.Query(); {
		case big && q.Get("watch") == "true":
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			return
		case big && q.Get("continue") == "" && q.Get("limit") != "1":
			meta["continue"] = "more"
		}
		writeJSON(w, map[string]any{"metadata": meta, "items": []any{}})
		return
	}
	namespace := ""
	if parts := strings.Split(r.URL.Path, "/"); len(parts) > 5 {
		namespace = parts[4]
	}
	q := r.URL.Query()
	a.mu.Lock()
	if q.Get("fieldSelector") != "" {
		a.selected = append(a.selected, user)
	}
	onList := a.onList
	a.mu.Unlock()
	if onList != nil && q.Get("watch") != "true" && q.Get("continue") == "" {
		onList(user, namespace)
	}
	a.mu.Lock()
	allowed := user == overviewCacheUser || a.may(user, namespace)
	a.mu.Unlock()
	if !allowed {
		writeStatus(w, http.StatusForbidden, "Forbidden", "events is forbidden")
		return
	}
	if q.Get("watch") == "true" {
		a.watch(w, r, q.Get("resourceVersion"))
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	token := q.Get("continue")
	selector := q.Get("fieldSelector")
	a.mu.Lock()
	var items []corev1.Event
	version := a.version
	if token == "" {
		a.firstPages[user]++
		var keys []string
		for k := range a.now {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			if e := a.now[k]; (namespace == "" || e.Namespace == namespace) &&
				(selector == "" || selector == "involvedObject.name="+e.InvolvedObject.Name+",involvedObject.kind="+e.InvolvedObject.Kind) {
				items = append(items, e)
			}
		}
	} else {
		items = a.lists[token]
		held := a.holdSecond
		if held != nil {
			a.pagesHeld++
			a.mu.Unlock()
			select {
			case <-held:
			case <-r.Context().Done():
				return
			}
			a.mu.Lock()
		}
	}
	meta := metav1.ListMeta{ResourceVersion: strconv.Itoa(version)}
	if limit > 0 && len(items) > limit {
		meta.Continue = fmt.Sprintf("t%d-%d", len(a.lists), limit)
		a.lists[meta.Continue] = items[limit:]
		left := int64(len(items) - limit)
		meta.RemainingItemCount = &left
		items = items[:limit]
	}
	a.mu.Unlock()
	writeJSON(w, &corev1.EventList{TypeMeta: metav1.TypeMeta{Kind: "EventList", APIVersion: "v1"}, ListMeta: meta, Items: items})
}

func (a *followAPI) watch(w http.ResponseWriter, r *http.Request, from string) {
	since, _ := strconv.Atoi(from)
	a.mu.Lock()
	if a.hangWatch {
		a.watches++
		a.mu.Unlock()
		<-r.Context().Done()
		return
	}
	a.watches++
	code := a.watchCode
	if a.expireNext > 0 {
		a.expireNext--
		code = http.StatusGone
	}
	end := make(chan string, 1)
	if code == 0 {
		a.open = append(a.open, end)
	}
	a.mu.Unlock()
	if code != 0 {
		writeStatus(w, code, map[int]string{403: "Forbidden", 410: "Expired", 503: "ServiceUnavailable"}[code], "no watch")
		return
	}
	flusher := w.(http.Flusher)
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
	sent := 0
	for {
		a.mu.Lock()
		changed := a.changed
		var log []followChange
		if !a.mute {
			log, sent = a.log[sent:], len(a.log)
		}
		a.mu.Unlock()
		for _, c := range log {
			if c.version > since {
				e := c.e
				e.TypeMeta = metav1.TypeMeta{Kind: "Event", APIVersion: "v1"}
				raw, _ := json.Marshal(&e)
				fmt.Fprintf(w, `{"type":%q,"object":%s}`+"\n", c.kind, raw)
			}
		}
		flusher.Flush()
		select {
		case <-changed:
		case code := <-end:
			if code != "" {
				fmt.Fprintf(w, `{"type":"ERROR","object":{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Expired","code":%s,"message":"too old"}}`+"\n", code)
				flusher.Flush()
			}
			return
		case <-r.Context().Done():
			return
		}
	}
}

type followSetup struct {
	api   *followAPI
	clock *keptClock
	s     *Service        // follows
	plain func() *Service // follows nothing and has kept no read, so it reads everything now
	fresh func(on bool) *Service
}

func following(t *testing.T, events int) *followSetup {
	t.Helper()
	most, mostAll := followMost, followMostAll
	t.Cleanup(func() { followMost, followMostAll = most, mostAll })
	keptSettings(t, 32, 1<<30, 30*time.Second)
	wasMade := eventMadeFor
	eventMadeFor = 0
	seed := rand.Uint64()
	if v := os.Getenv("FOLLOW_SEED"); v != "" {
		var err error
		if seed, err = strconv.ParseUint(v, 10, 64); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("FOLLOW_SEED=%d", seed)
	followRand = rand.New(rand.NewPCG(seed, 0))
	l := &followSetup{clock: newKeptClock(), api: newFollowAPI(events)}
	srv := httptest.NewServer(l.api)
	cfg := &rest.Config{Host: srv.URL, QPS: -1}
	cache, person := rest.CopyConfig(cfg), rest.CopyConfig(cfg)
	cache.Impersonate = rest.ImpersonationConfig{UserName: overviewCacheUser}
	cache.Wrap(func(rt http.RoundTripper) http.RoundTripper {
		return answerNotice{base: rt, id: clusterOf(wideCaller("x@example.com"))}
	})
	wrapPerson(person, "test")
	clientOf := func(c *rest.Config) *kubernetes.Clientset {
		k, err := kubernetes.NewForConfig(c)
		if err != nil {
			t.Fatal(err)
		}
		return k
	}
	service := func(on bool) *Service {
		p := clientOf(person)
		b := &clientBundle{clientset: p, authz: p.AuthorizationV1(), cacheClient: clientOf(cache)}
		b.follows.on = on
		b.keepPagesWhileFollowing()
		s := &Service{}
		s.defaultBundle.Store(b)
		return s
	}
	l.s, l.plain = service(true), func() *Service { return service(false) }
	l.fresh = func(on bool) *Service {
		s := service(on)
		t.Cleanup(func() { s.defaultBundle.Load().follows.close() })
		return s
	}
	t.Cleanup(func() {
		l.s.defaultBundle.Load().follows.close()
		followRuns.Wait()
		srv.Close()
		eventMadeFor = wasMade
	})
	return l
}

func (l *followSetup) read(t *testing.T, s *Service, ctx context.Context, namespace string, hours int) *TimelineResult {
	t.Helper()
	res, err := s.GetNamespaceTimeline(ctx, namespace, hours, 500, "")
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// shown is what an answer says of the events: the rows and the three counts.
func shown(t *testing.T, res *TimelineResult) string {
	t.Helper()
	out, err := json.Marshal([]any{res.Events, res.Summary["total_events"], res.Summary["warning_count"], res.Summary["normal_count"]})
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// same is true once the followed answer is what a read from the start gives, for every namespace and two windows.
func (l *followSetup) same(t *testing.T) {
	t.Helper()
	for _, namespace := range []string{"", "a", "a-b"} {
		for _, hours := range []int{1, 24} {
			var got, want string
			if !eventually(t, 10*time.Second, func() bool {
				res := l.read(t, l.s, wideCaller("f@example.com"), namespace, hours)
				got, want = shown(t, res), shown(t, l.read(t, l.plain(), wideCaller("p@example.com"), namespace, hours))
				return res.Live && got == want
			}) {
				t.Fatalf("namespace %q over %d h: followed\n%.600s\nread from the start\n%.600s", namespace, hours, got, want)
			}
		}
	}
}

func (l *followSetup) change(n int) {
	for range n {
		keys := l.api.keys()
		switch k := keys[followRand.IntN(len(keys))]; followRand.IntN(3) {
		case 0:
			l.api.set(randomEvent(10000 + followRand.IntN(100000)))
		case 1:
			l.api.mu.Lock()
			e := l.api.now[k]
			l.api.mu.Unlock()
			e.LastTimestamp, e.Type, e.Count = metav1.NewTime(time.Now().Truncate(time.Second)), "Warning", e.Count+1
			l.api.set(e)
		default:
			l.api.remove(k)
		}
	}
}

func TestAFollowedAnswerIsWhatAReadFromTheStartGives(t *testing.T) {
	l := following(t, 1800)
	l.same(t)
	for range 5 {
		l.change(120)
		l.same(t)
	}
	if first, _ := l.api.counts(); first > 1+40 { // the follower's one, and the plain reads of a namespace it shares
		t.Logf("%d reads by kubeast:cache", first)
	}
}

func TestWhatChangesWhileTheFirstReadGoesOnIsInTheTable(t *testing.T) {
	l := following(t, 3200)
	held := make(chan struct{})
	l.api.holdSecond = held
	done := make(chan *TimelineResult, 1)
	go func() {
		res, err := l.s.GetNamespaceTimeline(wideCaller("f@example.com"), "", 24, 500, "")
		if err != nil {
			t.Error(err)
		}
		done <- res
	}()
	if !eventually(t, 10*time.Second, func() bool {
		l.api.mu.Lock()
		defer l.api.mu.Unlock()
		return l.api.pagesHeld == 1 && l.api.watches == 1
	}) {
		t.Fatal("no watch from the first page while the second is read")
	}
	l.change(400) // the pages left still hold what was removed and what was before
	time.Sleep(200 * time.Millisecond)
	l.api.mu.Lock()
	l.api.holdSecond = nil
	l.api.mu.Unlock()
	close(held)
	<-done
	l.same(t)
}

func TestAFollowedTableGoesOnlyToWhoMayList(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("first@example.com"), "", 24)
	l.api.mu.Lock()
	l.api.may = func(user, namespace string) bool {
		return user == "first@example.com" || (user == "grant@example.com" && namespace != "" && namespace != "c")
	}
	l.api.mu.Unlock()
	_, err := l.s.GetNamespaceTimeline(wideCaller("none@example.com"), "", 24, 500, "")
	if !apierrors.IsForbidden(err) {
		t.Errorf("one who may not list: %v", err)
	}
	res := l.read(t, l.s, grantCaller("grant@example.com", "a", "a-b"), "", 48)
	for _, row := range res.Events {
		if ns := row["resource"].(map[string]interface{})["namespace"]; ns == "c" {
			t.Fatalf("a row of c for a grant of a and a-b: %v", row)
		}
	}
	if res.Summary["total_events"] != 600 {
		t.Errorf("counted %v of a and a-b, want 600", res.Summary["total_events"])
	}
	l.s.accessAnswers.clear() // as a minute on
	if _, err := l.s.GetNamespaceTimeline(wideCaller("none@example.com"), "a", 24, 500, ""); !apierrors.IsForbidden(err) {
		t.Errorf("one namespace: %v", err)
	}
}

func TestAWatchClosedByTheServerGoesOnWithoutAList(t *testing.T) {
	l := following(t, 900)
	l.same(t)
	first, _ := l.api.counts()
	l.clock.advance(2 * time.Second)
	l.api.closeWatches("")
	if !eventually(t, 10*time.Second, func() bool { _, w := l.api.counts(); return w == 2 }) {
		t.Fatal("not watched again")
	}
	if again, _ := l.api.counts(); again != first {
		t.Errorf("listed %d times again", again-first)
	}
	l.change(50)
	l.clock.advance(followSettle)
	l.same(t)
}

func TestAVersionTooOldReadsEverythingOnceAgain(t *testing.T) {
	for name, expire := range map[string]func(*followAPI){
		"in the stream": func(a *followAPI) { a.closeWatches("410") },
		"as the answer": func(a *followAPI) { a.mu.Lock(); a.expireNext = 1; a.mu.Unlock(); a.closeWatches("") },
	} {
		t.Run(name, func(t *testing.T) {
			l := following(t, 900)
			l.read(t, l.s, wideCaller("f@example.com"), "", 24)
			before, _ := l.api.counts()
			l.clock.advance(2 * time.Second)
			expire(l.api)
			if !eventually(t, 10*time.Second, func() bool {
				l.clock.advance(2 * time.Second) // the pause before the watch opens again
				first, _ := l.api.counts()
				return first == before+1
			}) {
				t.Fatal("not read again")
			}
			l.change(30)
			l.clock.advance(followSettle)
			l.same(t)
		})
	}
}

func TestAClusterThatMayNotBeWatchedIsReadAsBefore(t *testing.T) {
	l := following(t, 900)
	l.api.watchCode = http.StatusForbidden
	res := l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	res = l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	if res.Live {
		t.Error("followed")
	}
	if _, watches := l.api.counts(); watches != 1 {
		t.Errorf("%d watches in the five minutes, want 1", watches)
	}
}

func TestAClusterOfOnePageIsNotFollowedAndAskedNoMoreThanBefore(t *testing.T) {
	l := following(t, 300)
	for range 3 {
		l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	}
	first, watches := l.api.counts()
	if watches != 0 || first != 3 {
		t.Errorf("%d reads and %d watches for three askings, want 3 and none", first, watches)
	}
}

func TestAFollowNoOneAsksForEnds(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	f := &l.s.defaultBundle.Load().follows
	on := func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.kinds[followEventsKind] != nil
	}
	l.clock.advance(followIdle - time.Second)
	if !on() {
		t.Fatal("ended before its time")
	}
	l.clock.advance(followCheck)
	if on() {
		t.Fatal("still followed")
	}
	followRuns.Wait()
}

func TestAFollowBrokenOffSaysSinceWhen(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	at := l.clock.read()
	l.api.mu.Lock()
	l.api.watchCode = http.StatusServiceUnavailable
	l.api.mu.Unlock()
	l.api.closeWatches("")
	f := &l.s.defaultBundle.Load().follows
	if !eventually(t, 10*time.Second, func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return !f.kinds[followEventsKind].broken.IsZero()
	}) {
		t.Fatal("not noted")
	}
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); res.Summary["read_at"] != nil {
		t.Errorf("read_at %v at once", res.Summary["read_at"])
	}
	l.clock.advance(3 * time.Second)
	res := l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	if res.Summary["read_at"] != at.UTC().Format(time.RFC3339) || res.Summary["newer_not_ready"] != true {
		t.Errorf("summary %v, want read_at %v", res.Summary, at)
	}
}

func TestAProgressCallerIsToldHowFarTheFirstFollowedReadIs(t *testing.T) {
	l := following(t, 3200)
	held := make(chan struct{})
	l.api.holdSecond = held
	defer close(held)
	ch := make(chan error, 1)
	go func() {
		_, err := l.s.GetNamespaceTimeline(WithProgressReads(wideCaller("f@example.com")), "", 24, 500, "")
		ch <- err
	}()
	if !eventually(t, 10*time.Second, func() bool { return l.clock.parked(keptFirstWait) >= 1 }) {
		t.Fatal("not waited for")
	}
	if !eventually(t, 10*time.Second, func() bool { // the first page is counted
		f := followerOf(l.s)
		f.mu.Lock()
		defer f.mu.Unlock()
		w := f.kinds[followEventsKind]
		return w != nil && w.progress.Load() != nil && w.progress.Load().read.Load() > 0
	}) {
		t.Fatal("no page read")
	}
	l.clock.advance(keptFirstWait)
	var reading *StillReading
	if err := <-ch; !errors.As(err, &reading) || reading.EventsOf == nil || *reading.EventsOf != 3200 || *reading.EventsRead != 500 {
		t.Errorf("%v %s", err, readingJSON(t, reading))
	}
}

func TestNoTableIsStartedWhileMemoryIsShort(t *testing.T) {
	l := following(t, 900)
	short := true
	SetFollowMemoryCheck(func() bool { return short })
	t.Cleanup(func() { SetFollowMemoryCheck(func() bool { return false }) })
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); res.Live {
		t.Error("followed while memory is short")
	}
	if _, watches := l.api.counts(); watches != 0 {
		t.Errorf("%d watches", watches)
	}
	short = false // the next asking looks again
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); !res.Live {
		t.Error("not followed once there is room")
	}
}

func TestATablePastWhatTheProcessMayHoldIsReadAsBefore(t *testing.T) {
	l := following(t, 900)
	setLimit(l.s, &followMostAll, followHeld.Load()+1000)
	for range 2 {
		if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); res.Live {
			t.Error("followed past the room")
		}
	}
}

func TestAFollowAsksTheReviewsAReadFromTheStartAsks(t *testing.T) {
	l := following(t, 900)
	asked := func(s *Service) []string {
		l.api.mu.Lock()
		l.api.reviews = nil
		l.api.mu.Unlock()
		for _, namespace := range []string{"", "a"} {
			l.read(t, s, wideCaller("same@example.com"), namespace, 24)
		}
		l.read(t, s, grantCaller("same@example.com", "a", "c"), "", 24)
		l.api.mu.Lock()
		defer l.api.mu.Unlock()
		out := slices.Clone(l.api.reviews)
		slices.Sort(out)
		return out
	}
	off := asked(l.plain())
	on := asked(l.s)
	if len(off) == 0 || !slices.Equal(on, off) {
		t.Errorf("followed asks\n%q\nread from the start asks\n%q", on, off)
	}
}

func TestAFollowedTableIsRefusedOnceTheRightIsGone(t *testing.T) {
	l := following(t, 900)
	ctx := wideCaller("was@example.com")
	l.same(t)
	l.read(t, l.s, ctx, "", 24)
	l.api.mu.Lock()
	l.api.may = func(string, string) bool { return false }
	l.api.mu.Unlock()
	l.s.accessAnswers.clear() // as a minute on
	for _, namespace := range []string{"", "a"} {
		if _, err := l.s.GetNamespaceTimeline(ctx, namespace, 24, 500, ""); !apierrors.IsForbidden(err) {
			t.Errorf("namespace %q: %v", namespace, err)
		}
	}
}

func TestAFollowedAnswerWithARefusedRolloutSaysSo(t *testing.T) {
	l := following(t, 900)
	l.api.noApps = true
	res := l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	plain := l.read(t, l.plain(), wideCaller("p@example.com"), "", 24)
	if !res.Live || len(res.Events) == 0 || res.Summary["rollouts_error"] == nil || res.Summary["rollouts_error"] != plain.Summary["rollouts_error"] {
		t.Errorf("live %v, %d rows, rollouts_error %v, read from the start %v", res.Live, len(res.Events), res.Summary["rollouts_error"], plain.Summary["rollouts_error"])
	}
}

// A table is read only behind a review: one caller of followedEventWindow, after the second mayList, and follows.ask
// in one place for the events and one for the rollouts (rolloutWindow, after mayListAsked).
func TestTheFollowedTableHasOneCallerBehindTheReview(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	calls := map[string]int{}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		for _, call := range []string{".followedEventWindow(", ".follows.ask(", ".follows.eventsNow("} {
			calls[call] += strings.Count(string(src), call)
		}
	}
	if calls[".followedEventWindow("] != 1 || calls[".follows.ask("] != 2 || calls[".follows.eventsNow("] != 1 {
		t.Errorf("calls %v, want 1 of followedEventWindow, 2 of follows.ask and 1 of follows.eventsNow: a new one needs its review", calls)
	}
	// by name as well: follows taken into a variable or handed on matches none of the texts above
	want := map[string]int{"type clientBundle": 1, "buildClientBundle": 1, "clientBundle.Close": 1, "clientBundle.keepPagesWhileFollowing": 1,
		"asOf": 3, "awaitReading": 1, "eventWindowFor": 1, "followedEventWindow": 1, "heldFor": 1, "heldRows": 1, "listObjectEvents": 1, "rolloutWindow": 1, "sayWhen": 4}
	if got := identUses(t, ".", "follows")["follows"]; !maps.Equal(got, want) {
		t.Errorf("follows is used in %v, want %v: a new use needs its review", got, want)
	}
}

func TestARemovedNewestRowLetsTheNextOneIn(t *testing.T) {
	l := following(t, 1800)
	l.same(t)
	before := l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	if len(before.Events) != 500 {
		t.Fatalf("%d rows, want a full page", len(before.Events))
	}
	l.api.mu.Lock()
	var newest string
	for k, e := range l.api.now {
		if newest == "" || e.LastTimestamp.After(l.api.now[newest].LastTimestamp.Time) {
			newest = k
		}
	}
	l.api.mu.Unlock()
	l.api.remove(newest)
	l.same(t)
	after := l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	if len(after.Events) != 500 || after.Summary["total_events"] != before.Summary["total_events"].(int)-1 {
		t.Errorf("%d rows of %v, was %v", len(after.Events), after.Summary["total_events"], before.Summary["total_events"])
	}
}

// refuseWatches answers every watch with code from now and ends the open ones; it waits for the follower to note it.
func (l *followSetup) refuseWatches(t *testing.T, code int) {
	t.Helper()
	l.api.mu.Lock()
	l.api.watchCode = code
	l.api.mu.Unlock()
	l.api.closeWatches("")
	f := &l.s.defaultBundle.Load().follows
	if !eventually(t, 10*time.Second, func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		w := f.kinds[followEventsKind]
		return w != nil && !w.broken.IsZero()
	}) {
		t.Fatal("not noted")
	}
}

func TestAFollowOffPastThirtySecondsAndTwoMinutes(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	at := l.clock.read()
	l.refuseWatches(t, http.StatusServiceUnavailable)
	l.clock.advance(31 * time.Second)
	ctx, cancel := context.WithTimeout(wideCaller("f@example.com"), 300*time.Millisecond)
	defer cancel()
	if _, err := l.s.GetNamespaceTimeline(ctx, "", 24, 500, ""); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("one who does not take an older list waits, got %v", err)
	}
	res := l.read(t, l.s, lateCaller("f@example.com"), "", 24)
	if res.Summary["read_at"] != at.UTC().Format(time.RFC3339) || res.Summary["newer_not_ready"] != true {
		t.Errorf("late after 31 s: %v, want read_at %v", res.Summary, at)
	}
	l.clock.advance(followGone)
	res = l.read(t, l.s, lateCaller("f@example.com"), "", 24)
	if res.Live || res.Summary["newer_not_ready"] == true {
		t.Errorf("past two minutes: live %v, %v", res.Live, res.Summary)
	}
}

func TestAFollowThatCannotWatchAgainTriesAFewTimes(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	_, before := l.api.counts()
	l.refuseWatches(t, http.StatusServiceUnavailable)
	for range 150 {
		l.clock.advance(time.Second)
		time.Sleep(20 * time.Millisecond)
	}
	if _, watches := l.api.counts(); watches-before > 10 {
		t.Errorf("%d watches in two minutes off, want 10 at most", watches-before)
	}
	f := &l.s.defaultBundle.Load().follows
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.kinds[followEventsKind] != nil {
		t.Error("still followed past two minutes off")
	}
}

func TestATableThatGrowsPastItsRoomIsDropped(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	setLimit(l.s, &followMost, followHeld.Load()+1000)
	for i := range 1100 {
		l.api.set(randomEvent(50000 + i))
	}
	f := &l.s.defaultBundle.Load().follows
	if !eventually(t, 10*time.Second, func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.kinds[followEventsKind] == nil
	}) {
		t.Fatal("still followed")
	}
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); res.Live {
		t.Error("followed again at once")
	}
}

func TestATableNoOneAskedForOfLateGivesItsRoom(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	setLimit(l.s, &followMostAll, followHeld.Load()*3/2) // one such table, not two
	other := l.fresh(true)
	on := func(s *Service) bool {
		f := &s.defaultBundle.Load().follows
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.kinds[followEventsKind] != nil
	}
	if res := l.read(t, other, wideCaller("f@example.com"), "", 24); res.Live || !on(l.s) {
		t.Errorf("a table asked for just now gave its room: live %v", res.Live)
	}
	l.clock.advance(followKeepAsked + time.Second)
	third := l.fresh(true)
	if res := l.read(t, third, wideCaller("f@example.com"), "", 24); !res.Live || on(l.s) {
		t.Errorf("not followed in the room of one unasked: live %v, old still on %v", res.Live, on(l.s))
	}
}

func TestAOnePageMarkGoesOnceAReadTakesMore(t *testing.T) {
	l := following(t, 300)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	for i := range 600 {
		l.api.set(randomEvent(1000 + i))
	}
	l.clock.advance(time.Minute) // past the kept read
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); res.Live {
		t.Fatal("followed while marked one page")
	}
	if res := l.read(t, l.s, wideCaller("f@example.com"), "", 24); !res.Live {
		t.Error("not followed once a read took more than a page")
	}
	f := &followers{on: true, not: map[string]time.Time{followEventsKind: keptNow().Add(time.Minute)}, small: map[string]bool{}}
	f.grown(followEventsKind)
	if len(f.not) != 1 {
		t.Error("a refusal forgotten with the one-page mark")
	}
}

func TestWhatIsFollowedIsCounted(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	reg := prometheus.NewRegistry()
	reg.MustRegister(followGauges{})
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, family := range families {
		for _, m := range family.GetMetric() {
			got[family.GetName()] += m.GetGauge().GetValue()
		}
	}
	if got["kubeast_k8s_timeline_follow_state"] != 2 || got["kubeast_k8s_timeline_follow_rows"] != 900 || got["kubeast_k8s_timeline_follow_bytes"] < 900*followedRowBytes {
		t.Errorf("counted %v", got)
	}
}

func TestATableOfAHundredThousandEventsHoldsFiftyMiBAtMost(t *testing.T) {
	const n = 137_000
	heap := func() int64 {
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return int64(m.HeapAlloc)
	}
	followRand = rand.New(rand.NewPCG(1, 0))
	before := heap()
	table := newEventTable()
	for i := range n {
		e := randomEvent(i)
		e.ResourceVersion = strconv.Itoa(i + 1)
		e.Namespace = "ns-" + strconv.Itoa(i%300)
		e.InvolvedObject.Namespace = e.Namespace
		e.InvolvedObject.UID = types.UID(fmt.Sprintf("%08d-aaaa-bbbb-cccc-dddddddddddd", i))
		e.Message = strconv.Itoa(i) + strings.Repeat("m", 100)
		table.put(&e)
	}
	table.whole()
	held := heap() - before
	rows, counted := table.size()
	t.Logf("%d rows: heap %d, counted %d", rows, held, counted)
	if rows != n || held > 50<<20 || counted > 50<<20 {
		t.Errorf("%d rows hold %d of the heap and count %d, want 50 MiB at most", rows, held, counted)
	}
	runtime.KeepAlive(table)
}

func TestAThousandAskingAtOnceAreGivenOneWindow(t *testing.T) {
	keptSettings(t, 32, 1<<30, 30*time.Second)
	wasMade := eventMadeFor
	eventMadeFor = time.Second
	t.Cleanup(func() { eventMadeFor = wasMade })
	newKeptClock()
	followRand = rand.New(rand.NewPCG(1, 0))
	table := newEventTable().(*eventTable)
	for i := range 2000 {
		e := randomEvent(i)
		e.ResourceVersion = strconv.Itoa(i + 1)
		table.put(&e)
	}
	got := make([]*eventWindow, 1000)
	var wg sync.WaitGroup
	for i := range got {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i] = table.window("")
		}()
	}
	wg.Wait()
	for _, w := range got {
		if w != got[0] {
			t.Fatal("made more than once in a second")
		}
	}
}

func followerOf(s *Service) *followers { return &s.defaultBundle.Load().follows }

// setLimit changes a memory limit while s's follower runs, under the lock it reads it with.
func setLimit(s *Service, limit *int64, to int64) {
	f := followerOf(s)
	f.mu.Lock()
	defer f.mu.Unlock()
	*limit = to
}

// kindNow is what f holds of the events, under its lock.
func kindNow(f *followers) (w *follower, table bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w = f.kinds[followEventsKind]
	return w, w != nil && w.table != nil
}

// holdFirstRead starts a read of the whole cluster by one who may, held at its second page.
func (l *followSetup) holdFirstRead(t *testing.T) (release func()) {
	t.Helper()
	held, done := make(chan struct{}), make(chan struct{})
	l.api.mu.Lock()
	l.api.holdSecond = held
	l.api.mu.Unlock()
	go func() {
		defer close(done)
		if _, err := l.s.GetNamespaceTimeline(wideCaller("all@example.com"), "", 24, 500, ""); err != nil {
			t.Error(err)
		}
	}()
	if !eventually(t, 10*time.Second, func() bool {
		l.api.mu.Lock()
		defer l.api.mu.Unlock()
		return l.api.pagesHeld == 1
	}) {
		t.Fatal("no second page")
	}
	var once sync.Once
	release = func() {
		once.Do(func() {
			l.api.mu.Lock()
			l.api.holdSecond = nil
			l.api.mu.Unlock()
			close(held)
			<-done
		})
	}
	t.Cleanup(release)
	return release
}

func TestOneNamespaceIsToldNothingOfTheClustersFirstRead(t *testing.T) {
	l := following(t, 1400)
	l.holdFirstRead(t)
	for name, c := range map[string]struct {
		ctx       context.Context
		namespace string
	}{
		"a namespace":      {grantCaller("a@example.com", "a"), "a"},
		"a grant of one":   {grantCaller("a@example.com", "a"), ""},
		"a grant of two":   {grantCaller("two@example.com", "a", "c"), ""},
		"one of the whole": {wideCaller("w@example.com"), "c"},
	} {
		ctx, cancel := context.WithTimeout(WithProgressReads(c.ctx), 5*time.Second)
		res, err := l.s.GetNamespaceTimeline(ctx, c.namespace, 24, 500, "")
		cancel()
		if err != nil || len(res.Events) == 0 || res.Live {
			t.Errorf("%s: %v, want its own read while the cluster's goes on", name, err)
		}
	}
}

func TestOneNamespaceWaitingForAFollowOffIsToldNoCounts(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	l.refuseWatches(t, http.StatusServiceUnavailable)
	l.clock.advance(31 * time.Second)
	got := make(chan error, 1)
	go func() {
		_, err := l.s.GetNamespaceTimeline(WithProgressReads(grantCaller("a@example.com", "a")), "a", 24, 500, "")
		got <- err
	}()
	if !eventually(t, 10*time.Second, func() bool { return l.clock.parked(keptFirstWait) >= 1 }) {
		t.Fatal("not waited for")
	}
	l.clock.advance(keptFirstWait)
	var reading *StillReading
	if err := <-got; !errors.As(err, &reading) || reading.EventsRead != nil || reading.EventsOf != nil {
		t.Errorf("%v %+v, want reading with no counts", err, reading)
	}
}

func TestTheOldTableIsNotNowWhileAllIsReadAgain(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	at := l.clock.read()
	held := make(chan struct{})
	l.api.mu.Lock()
	l.api.holdSecond = held
	l.api.mu.Unlock()
	defer close(held)
	l.api.closeWatches("410")
	if !eventually(t, 10*time.Second, func() bool {
		l.clock.advance(500 * time.Millisecond)
		l.api.mu.Lock()
		defer l.api.mu.Unlock()
		return l.api.pagesHeld == 1 && l.api.watches == 2
	}) {
		t.Fatal("not read again")
	}
	time.Sleep(100 * time.Millisecond) // the new watch is open
	l.clock.advance(3 * followSettle)
	res := l.read(t, l.s, lateCaller("f@example.com"), "", 24)
	if res.Summary["newer_not_ready"] != true || res.Summary["read_at"] == nil {
		t.Errorf("the old table as now: %v (off at %v)", res.Summary, at)
	}
}

func TestAVersionTooOldAgainAndAgainEndsTheFollow(t *testing.T) {
	l := following(t, 900)
	l.api.watchCode = http.StatusGone
	f := followerOf(l.s)
	got := make(chan int, 1)
	go func() {
		res, err := l.s.GetNamespaceTimeline(wideCaller("f@example.com"), "", 24, 500, "")
		if err != nil {
			t.Error(err)
			got <- 0
			return
		}
		got <- len(res.Events)
	}()
	rows := -1
	if !eventually(t, 10*time.Second, func() bool {
		l.clock.advance(time.Second) // the pause before everything is read again, which the first one may wait through
		if rows < 0 {
			select {
			case rows = <-got:
			default:
				return false
			}
		}
		w, _ := kindNow(f)
		return w == nil
	}) {
		t.Fatalf("still reading again (the first one got %d rows)", rows)
	}
	if rows == 0 {
		t.Error("the first one is not given the list")
	}
	first, _ := l.api.counts()
	ctx, cancel := context.WithTimeout(wideCaller("f@example.com"), 10*time.Second)
	defer cancel()
	res, err := l.s.GetNamespaceTimeline(ctx, "", 24, 500, "")
	if err != nil || res.Live || first > 3 {
		t.Errorf("after %d reads of everything: %v", first, err)
	}
}

func TestAFollowOffAgainAtOnceIsOffSinceTheFirstTime(t *testing.T) {
	keptSettings(t, 32, 1<<30, 30*time.Second)
	clock := newKeptClock()
	w := &follower{}
	first := clock.read()
	w.lostLocked(first)
	clock.advance(100 * time.Second)
	w.healLocked()
	w.lostLocked(clock.read())
	if !w.broken.Equal(first) || !w.healed.IsZero() {
		t.Errorf("off since %v, want %v", w.broken, first)
	}
	w.healLocked()
	clock.advance(followSettle)
	w.lostLocked(clock.read())
	if !w.broken.Equal(clock.read()) {
		t.Error("on again for a while, then off: a new time")
	}
}

func TestTheOldTableGoesFirstWhenBothDoNotFit(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	setLimit(l.s, &followMost, followHeld.Load()*6/5)
	held := make(chan struct{})
	l.api.mu.Lock()
	l.api.holdSecond = held
	l.api.mu.Unlock()
	l.api.closeWatches("410")
	f := followerOf(l.s)
	if !eventually(t, 10*time.Second, func() bool {
		l.clock.advance(500 * time.Millisecond)
		w, table := kindNow(f)
		return w != nil && !table
	}) {
		t.Fatal("both held")
	}
	if got := followHeld.Load(); got > followMost {
		t.Errorf("%d held, %d at most", got, followMost)
	}
	l.api.mu.Lock()
	l.api.holdSecond = nil
	l.api.mu.Unlock()
	close(held)
	if !eventually(t, 10*time.Second, func() bool { _, table := kindNow(f); return table }) {
		t.Fatal("the new table not installed")
	}
}

func TestAVersionThatIsNoNumberEndsTheFollow(t *testing.T) {
	l := following(t, 900)
	l.read(t, l.s, wideCaller("f@example.com"), "", 24)
	f := followerOf(l.s)
	w, _ := kindNow(f)
	table := w.table
	e := randomEvent(1)
	e.ResourceVersion = "x"
	table.put(&e)
	if f.size(followEventsKind, w, table) {
		t.Error("fits")
	}
	if w, _ := kindNow(f); w != nil {
		t.Error("still followed")
	}
}

func TestAFirstReadWaitedForGoesOnPastAMinute(t *testing.T) {
	l := following(t, 900)
	l.holdFirstRead(t)
	l.clock.advance(keptIdleLimit)
	l.clock.advance(followCheck)
	if w, _ := kindNow(followerOf(l.s)); w == nil {
		t.Fatal("ended while waited for")
	}
}

func TestATableWithNoWatchOpenIsNotNow(t *testing.T) {
	l := following(t, 900)
	l.api.hangWatch = true
	before := l.read(t, l.s, wideCaller("f@example.com"), "", 48)
	for _, k := range l.api.keys()[:300] {
		l.api.remove(k)
	}
	l.clock.advance(10 * time.Second)
	res := l.read(t, l.s, lateCaller("f@example.com"), "", 48)
	if res.Summary["total_events"] == before.Summary["total_events"] && res.Summary["read_at"] == nil {
		t.Errorf("the count before as now: %v", res.Summary)
	}
	l.clock.advance(5 * time.Minute)
	res = l.read(t, l.s, lateCaller("f@example.com"), "", 48)
	if res.Live || shown(t, res) != shown(t, l.read(t, l.plain(), wideCaller("p@example.com"), "", 48)) && res.Summary["read_at"] == nil {
		t.Errorf("five minutes without a watch: live %v, %v", res.Live, res.Summary)
	}
}

// Both namespaces of a grant pass the first review; the right to the second is gone while the first is read. The review
// asked again before each namespace's read (eventWindowFor) is what keeps its rows and count out of the answer.
func TestARightLostWhileAnEarlierNamespaceIsReadIsNotReadAfter(t *testing.T) {
	// hold arms what stops the read of namespace a, and returns once it is called
	for name, way := range map[string]struct {
		followed bool
		hold     func(t *testing.T, l *followSetup, s *Service, stop func())
	}{
		"read as before": {false, func(_ *testing.T, l *followSetup, _ *Service, stop func()) {
			l.api.mu.Lock()
			defer l.api.mu.Unlock()
			l.api.onList = func(_, namespace string) {
				if namespace == "a" {
					stop()
				}
			}
		}},
		"followed": {true, func(t *testing.T, l *followSetup, s *Service, stop func()) {
			// the table of a is asked for under followers.mu, which reads the clock: the first such reading is a's
			f, was := followerOf(s), keptNow
			keptNow = func() time.Time {
				if f.mu.TryLock() {
					f.mu.Unlock()
				} else {
					stop()
				}
				return was()
			}
			t.Cleanup(func() { keptNow = was })
		}},
	} {
		t.Run(name, func(t *testing.T) {
			l := following(t, 900)
			s := l.s
			if way.followed {
				l.read(t, s, wideCaller("first@example.com"), "", 48)
			} else {
				s = l.plain()
			}
			ctx := grantCaller("grant@example.com", "a", "c")
			reached, gone := make(chan struct{}), make(chan struct{})
			var once sync.Once
			way.hold(t, l, s, func() {
				once.Do(func() {
					close(reached)
					<-gone
				})
			})
			got := make(chan *TimelineResult, 1)
			go func() {
				res, err := s.GetNamespaceTimeline(ctx, "", 48, 500, "")
				if err != nil {
					t.Error(err)
				}
				got <- res
			}()
			select {
			case <-reached:
			case <-time.After(10 * time.Second):
				close(gone)
				t.Fatal("the read of a was not reached")
			}
			l.api.mu.Lock()
			l.api.may = func(_, namespace string) bool { return namespace != "c" }
			l.api.mu.Unlock()
			s.accessAnswers.clear() // as a minute on
			close(gone)
			res := <-got
			if res == nil {
				return
			}
			for _, row := range res.Events {
				if row["resource"].(map[string]interface{})["namespace"] == "c" {
					t.Errorf("a row of c after the right was gone: %v", row)
					break
				}
			}
			if res.Summary["total_events"] != 300 {
				t.Errorf("counted %v, want the 300 of a alone", res.Summary["total_events"])
			}
			partly, _ := res.Summary["not_read_in"].(map[string]string)
			if !strings.Contains(partly["events"], "c") {
				t.Errorf("c not said to be refused: %v", res.Summary["not_read_in"])
			}
			if res.Live != way.followed {
				t.Errorf("live %v: not the way this case is of", res.Live)
			}
		})
	}
}
