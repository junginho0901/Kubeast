package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// passiveAPI is a stand-in API server for the pods: reviews, and lists cut by limit and continue as the server cuts them.
type passiveAPI struct {
	pods []corev1.Pod // in the API's order
	// may says whether user lists pods in namespace ("" = every namespace); nil lets everyone
	may func(user, namespace string) bool
	// hang holds a list of namespace until its request ends; hangReviews does the same for every review
	hang        func(namespace string) bool
	hangReviews bool
	// release, when set, ends the hanging of lists for those waiting on it
	release    chan struct{}
	noRemainer bool // leaves remainingItemCount out
	refused    bool // answers a list 401: it no longer takes the credentials
	delay      time.Duration

	mu    sync.Mutex
	lists []string // the namespace of each list of pods
}

func (a *passiveAPI) listed() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.lists)
}

func (a *passiveAPI) serve(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	allowed := func(ns string) bool { return a.may == nil || a.may(user, ns) }
	if r.Method == http.MethodPost {
		body := json.NewDecoder(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if err := body.Decode(review); err != nil || review.Spec.ResourceAttributes == nil {
			// client-go may send the review as protobuf
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		if a.hangReviews {
			<-r.Context().Done()
			return
		}
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		review.Status.Allowed = allowed(review.Spec.ResourceAttributes.Namespace)
		writeJSON(w, review)
		return
	}
	namespace := ""
	if parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/"); len(parts) == 5 && parts[2] == "namespaces" {
		namespace = parts[3]
	} else if r.URL.Path != "/api/v1/pods" {
		http.NotFound(w, r)
		return
	}
	a.mu.Lock()
	a.lists = append(a.lists, namespace)
	a.mu.Unlock()
	if a.hang != nil && a.hang(namespace) {
		select {
		case <-r.Context().Done():
			return
		case <-a.release:
		}
	}
	time.Sleep(a.delay)
	if a.refused {
		writeStatus(w, http.StatusUnauthorized, "Unauthorized", "Unauthorized")
		return
	}
	if !allowed(namespace) {
		writeStatus(w, http.StatusForbidden, "Forbidden", "pods is forbidden: User cannot list resource \"pods\"")
		return
	}
	var in []corev1.Pod
	for _, p := range a.pods {
		if namespace == "" || p.Namespace == namespace {
			in = append(in, p)
		}
	}
	from, _ := strconv.Atoi(r.URL.Query().Get("continue"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	to := len(in)
	if limit > 0 {
		to = min(to, from+limit)
	}
	list := &corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: in[from:to]}
	if to < len(in) {
		list.Continue = strconv.Itoa(to)
		if !a.noRemainer {
			list.RemainingItemCount = ptrTo(int64(len(in) - to))
		}
	}
	writeJSON(w, list)
}

// passiveService is a Service of one cluster, id, served by api, with no informers running.
func passiveService(t *testing.T, api *passiveAPI, id cluster.ID, wrap ...func(http.RoundTripper) http.RoundTripper) (*Service, *clientBundle) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(api.serve))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL, QPS: -1, ContentConfig: rest.ContentConfig{ContentType: "application/json"}}
	for _, w := range wrap {
		cfg.Wrap(w)
	}
	wrapPerson(cfg, string(id))
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	b := &clientBundle{clientset: cs, authz: cs.AuthorizationV1(), id: id, noInformers: true}
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(b)
	s.podClock = func() time.Time { return shareNow }
	return s, b
}

// passiveCaller is a caller on cluster id, limited to namespaces when any are given.
func passiveCaller(id cluster.ID, user string, namespaces ...string) context.Context {
	p := auth.TokenPayload{UserID: user, Email: user, Roles: map[string]string{string(id): "Read"}}
	if len(namespaces) > 0 {
		p.Namespaces = map[string][]string{string(id): namespaces}
	}
	return auth.WithPayload(context.Background(), p)
}

// passiveLimits sets the passive read's waits and cap and gives it places of its own for one test.
func passiveLimits(t *testing.T, place, read time.Duration, cap int) {
	t.Helper()
	oldPlace, oldRead, oldCap, oldLists := passivePodPlaceWait, passivePodReadWait, passivePodCap, passivePodLists
	passivePodPlaceWait, passivePodReadWait, passivePodCap = place, read, cap
	passivePodLists = newPodListPlacesOf("passive pod list", passivePodListsAtOnce, passivePodListsPerCluster)
	t.Cleanup(func() {
		passivePodPlaceWait, passivePodReadWait, passivePodCap, passivePodLists = oldPlace, oldRead, oldCap, oldLists
	})
}

func typedPods(objs ...*corev1.Pod) []corev1.Pod {
	out := make([]corev1.Pod, 0, len(objs))
	for _, p := range objs {
		c := *p
		c.TypeMeta = metav1.TypeMeta{Kind: "Pod", APIVersion: "v1"}
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b corev1.Pod) int {
		return strings.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name)
	})
	return out
}

func runningPods(namespace string, n int) []corev1.Pod {
	out := make([]corev1.Pod, 0, n)
	for i := range n {
		out = append(out, typedPods(overviewPod(namespace, fmt.Sprintf("p-%05d", i), corev1.PodRunning))...)
	}
	return out
}

func passivePage(t *testing.T, s *Service, ctx context.Context, q PodPageQuery) *PodPage {
	t.Helper()
	q.Passive = true
	p, err := answerOf[PodPage](s.GetPodPageJSON(ctx, q))
	if err != nil {
		t.Fatal(err)
	}
	if !p.Passive {
		t.Errorf("a passive answer does not say so: %+v", p)
	}
	return p
}

// A passive page starts no informers, nor asks anything as kubeast:cache, on a cluster that has none running, and reads
// as the caller beside a set that has not synced without putting off its stop.
func TestPassivePageStartsNoInformers(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 100)
	s, b := passiveService(t, &passiveAPI{pods: runningPods("a", 3)}, "default")
	cacheClient := fake.NewSimpleClientset(pagePods()...)
	b.cacheClient, b.noInformers = cacheClient, false
	t.Cleanup(func() { _ = b.Close() })
	p := passivePage(t, s, passiveCaller("default", "u"), PodPageQuery{Limit: 50})
	if p.Source != "list" || p.Total != 3 {
		t.Fatalf("%+v", p)
	}
	b.infMu.Lock()
	started := b.inf != nil
	b.infMu.Unlock()
	if started || len(cacheClient.Actions()) != 0 {
		t.Errorf("informers started: %v, %d requests as kubeast:cache", started, len(cacheClient.Actions()))
	}

	unsynced := &clusterInformers{stop: make(chan struct{}), synced: make(chan struct{})}
	unsynced.lastUse.Store(1)
	b.inf = unsynced
	t.Cleanup(func() { b.inf = nil })
	if p := passivePage(t, s, passiveCaller("default", "u"), PodPageQuery{Limit: 50}); p.Source != "list" {
		t.Errorf("a set that has not synced answered: %+v", p)
	}
	if got := unsynced.lastUse.Load(); got != 1 {
		t.Errorf("lastUse moved to %d", got)
	}
}

// A passive page answered by running informers leaves their lastUse as it was, so they stop when they would have.
func TestPassivePageLeavesTheInformersLastUse(t *testing.T) {
	grants := map[string][]string{"w@example.com": {""}, "g@example.com": {"a", "b"}}
	s, ci := shareCluster(t, pagePods(), grants)
	for name, c := range map[string]struct {
		ctx context.Context
		q   PodPageQuery
	}{
		"every namespace": {wideCaller("w@example.com"), PodPageQuery{Limit: 50}},
		"one":             {wideCaller("w@example.com"), PodPageQuery{Namespace: "a", Limit: 50}},
		"two":             {wideCaller("w@example.com"), PodPageQuery{Namespaces: []string{"a", "b"}, Limit: 50}},
		"a grant":         {grantCaller("g@example.com", "a", "b"), PodPageQuery{Limit: 50}},
	} {
		ci.lastUse.Store(1)
		if p := passivePage(t, s, c.ctx, c.q); p.Source != "index" || p.Total == 0 {
			t.Errorf("%s: %+v", name, p)
		}
		if got := ci.lastUse.Load(); got != 1 {
			t.Errorf("%s: lastUse moved to %d", name, got)
		}
		// the same read without passive does put the stop off
		if _, err := s.GetPodPageJSON(c.ctx, c.q); err != nil {
			t.Fatal(err)
		}
		if ci.lastUse.Load() == 1 {
			t.Errorf("%s: a page without passive left lastUse as it was", name)
		}
	}
}

// keyOfPassive is the key a passive page of the whole set is built under.
func keyOfPassive(t *testing.T, s *Service, ctx context.Context, q PodPageQuery) string {
	t.Helper()
	q.Passive = true
	_, all, namespaces, rev, err := decided(s, ctx, q.Namespace)
	if err != nil {
		t.Fatal(err)
	}
	set := &podRowSet{revision: rev, all: all, namespaces: namespaces}
	if scope := scopeFromCtx(ctx); len(scope) > 0 && q.Namespace == "" {
		set.refused = namesNotIn(scope, namespaces)
	}
	key, ok := podPageShareKey(set, q).text()
	if !ok {
		t.Fatal("not shared")
	}
	return key
}

// Someone asking without passive while someone asks the same with it gets the bytes they got before passive existed.
func TestPassiveAskerNeverChangesAnotherCallersAnswer(t *testing.T) {
	grants := map[string][]string{"a@example.com": {""}, "p@example.com": {""}, "b@example.com": {""}}
	s, ci := shareCluster(t, pagePods(), grants)
	q := PodPageQuery{Limit: 50}
	sc := podScreens[0]
	key := keyOf(t, s, sc, wideCaller("a@example.com"), q)
	g := watchBuilds(t, s, &buildGate{step: "place", hold: func(nth, _ int) bool { return nth == 1 }})
	lead := askNow(func() string { return sc.ask(s, wideCaller("a@example.com"), q) })
	waitFor(t, "the first build is held", func() bool { return g.held() == 1 })
	passive := q
	passive.Passive = true
	asked := askNow(func() string { return sc.ask(s, wideCaller("p@example.com"), passive) })
	waitFor(t, "the passive asker is answered or waits", func() bool { return asked.finished() || ci.answers.page.Waiting(key) == 1 })
	before := ci.answers.page.Waiting(key)
	after := askNow(func() string { return sc.ask(s, wideCaller("b@example.com"), q) })
	waitFor(t, "the last asker waits", func() bool { return ci.answers.page.Waiting(key) == before+1 })
	g.open()
	want := ownPodPage(s, wideCaller("a@example.com"), q)
	for name, a := range map[string]*asking{"the first": lead, "the last": after} {
		if got := a.wait(t); got != want {
			t.Errorf("%s:\n got %.400s\nwant %.400s", name, got, want)
		}
	}
	if got := asked.wait(t); !strings.Contains(got, `"passive":true`) {
		t.Errorf("the passive asker: %.400s", got)
	}
}

// Two grants that may read the same namespaces, one of them also given a namespace the cluster refuses: the refused
// name is in that one's answer only, also while both are being built.
func TestPassiveRefusedNamesStayWithTheirGrant(t *testing.T) {
	grants := map[string][]string{"gap1@example.com": {"a", "b"}, "gap2@example.com": {"a", "b"}, "two@example.com": {"a", "b"}}
	s, ci := shareCluster(t, pagePods(), grants)
	gap1 := grantCaller("gap1@example.com", "a", "b", "c")
	gap2 := grantCaller("gap2@example.com", "a", "b", "c")
	two := grantCaller("two@example.com", "a", "b")
	q := PodPageQuery{Limit: 50, Passive: true}
	sc := podScreens[0]
	key := keyOfPassive(t, s, gap1, q)
	g := watchBuilds(t, s, &buildGate{step: "place", hold: func(nth, _ int) bool { return nth == 1 }})
	lead := askNow(func() string { return sc.ask(s, gap1, q) })
	waitFor(t, "the first build is held", func() bool { return g.held() == 1 })
	next := askNow(func() string { return sc.ask(s, gap2, q) })
	waitFor(t, "the second grant with the gap waits", func() bool { return ci.answers.page.Waiting(key) == 1 })
	other := askNow(func() string { return sc.ask(s, two, q) })
	waitFor(t, "the other grant is answered or waits", func() bool { return other.finished() || ci.answers.page.Waiting(key) == 2 })
	g.open()
	for name, a := range map[string]*asking{"first": lead, "second": next} {
		if got := a.wait(t); !strings.Contains(got, `"namespaces_read":2,"namespaces_refused":["c"]`) {
			t.Errorf("the %s grant with the gap: %s", name, got)
		}
	}
	got := other.wait(t)
	if !strings.Contains(got, `"namespaces_read":2`) || strings.Contains(got, `namespaces_refused`) || strings.Contains(got, `"c"`) {
		t.Errorf("the grant without c: %s", got)
	}
}

// A list as the caller says which of a grant's namespaces the cluster refused, and refuses a chosen one it may not read.
func TestPassiveListNamesWhatItLeftOut(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 100)
	s, _ := passiveService(t, &passiveAPI{pods: append(runningPods("a", 2), runningPods("b", 1)...), may: func(_, ns string) bool { return ns != "c" }}, "default")
	ctx := passiveCaller("default", "u", "a", "b", "c")
	p := passivePage(t, s, ctx, PodPageQuery{Limit: 50})
	if p.Total != 3 || p.NamespacesRead != 2 || !slices.Equal(p.NamespacesRefused, []string{"c"}) {
		t.Errorf("read %d, refused %v, %d pods", p.NamespacesRead, p.NamespacesRefused, p.Total)
	}
	if _, err := s.GetPodPageJSON(ctx, PodPageQuery{Namespaces: []string{"a", "c"}, Limit: 50, Passive: true}); !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "namespaces c") {
		t.Errorf("two chosen, one refused: %v", err)
	}
}

// One namespace chosen is one decision for a grant of the cluster and a grant limited to it, and neither's answer says
// how many namespaces were read.
func TestPassiveOneNamespaceHasOneShapeForEveryGrant(t *testing.T) {
	grants := map[string][]string{"w@example.com": {""}, "g@example.com": {"a"}}
	for _, informers := range []bool{true, false} {
		var s *Service
		if informers {
			s, _ = shareCluster(t, pagePods(), grants)
		} else {
			passiveLimits(t, time.Second, 5*time.Second, 100)
			s, _ = passiveService(t, &passiveAPI{pods: typedPods(overviewPod("a", "p1", corev1.PodRunning)), may: func(user, ns string) bool {
				return slices.Contains(grants[user], "") || slices.Contains(grants[user], ns)
			}}, "default")
		}
		q := PodPageQuery{Namespace: "a", Limit: 50, Passive: true}
		wide := askNow(func() string { return said(s.GetPodPageJSON(wideCaller("w@example.com"), q)) })
		limited := askNow(func() string { return said(s.GetPodPageJSON(grantCaller("g@example.com", "a"), q)) })
		w, l := wide.wait(t), limited.wait(t)
		if w != l || strings.Contains(w, "namespaces_") || !strings.Contains(w, `"p1"`) {
			t.Errorf("informers %v:\n wide %s\nlimited %s", informers, w, l)
		}
	}
}

// Two clusters whose API servers do not answer, opened by three people at once, leave places for a third.
func TestPassiveSilentClustersLeaveAnotherReadable(t *testing.T) {
	passiveLimits(t, 500*time.Millisecond, 3*time.Second, 100)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	silent := func() *passiveAPI { return &passiveAPI{hang: func(string) bool { return true }, release: release} }
	apiX, apiY := silent(), silent()
	x, _ := passiveService(t, apiX, "x")
	y, _ := passiveService(t, apiY, "y")
	z, _ := passiveService(t, &passiveAPI{pods: runningPods("a", 2)}, "z")
	people := []string{"u1", "u2", "u3"}
	var stuck []*asking
	for _, person := range people {
		for _, c := range []struct {
			s  *Service
			id cluster.ID
		}{{x, "x"}, {y, "y"}} {
			stuck = append(stuck, askNow(func() string {
				return said(c.s.GetPodPageJSON(passiveCaller(c.id, person), PodPageQuery{Limit: 50, Passive: true}))
			}))
		}
	}
	waitFor(t, "two lists of each silent cluster are under way", func() bool { return len(apiX.listed()) == 2 && len(apiY.listed()) == 2 })
	var read []*asking
	for _, person := range people[:2] {
		read = append(read, askNow(func() string {
			return said(z.GetPodPageJSON(passiveCaller("z", person), PodPageQuery{Limit: 50, Passive: true}))
		}))
	}
	for _, a := range read {
		if got := a.wait(t); !strings.Contains(got, `"total":2`) {
			t.Errorf("the cluster that answers: %s", got)
		}
	}
	for _, a := range stuck {
		if got := a.wait(t); got != "error: "+ErrPodsBusy.Error() && got != "error: "+ErrPodsSlow.Error() {
			t.Errorf("a silent cluster: %s", got)
		}
	}
}

// A list past the cap stops there: what the server says is left ends it at the first page, and without that it is
// counted page by page. At the cap it is answered, and the informers' answer has no cap.
func TestPassiveListStopsAtTheCap(t *testing.T) {
	for _, c := range []struct {
		name       string
		pods       int
		noRemainer bool
		cap        int
		about      int // -1: answered
		lists      int
	}{
		{name: "at the cap", pods: 1200, cap: 1200, about: -1, lists: 3},
		{name: "past it, said by the first page", pods: 1201, cap: 1200, about: 1201, lists: 1},
		{name: "past it, counted", pods: 2000, noRemainer: true, cap: 1200, about: 0, lists: 3},
		{name: "past it, counted to the last page", pods: 1201, noRemainer: true, cap: 1200, about: 1201, lists: 3},
	} {
		t.Run(c.name, func(t *testing.T) {
			passiveLimits(t, time.Second, 5*time.Second, c.cap)
			api := &passiveAPI{pods: runningPods("a", c.pods), noRemainer: c.noRemainer}
			s, _ := passiveService(t, api, "default")
			for _, q := range []PodPageQuery{{Limit: 1, Passive: true}, {Namespace: "a", Limit: 1, Passive: true}} {
				before := len(api.listed())
				_, err := s.GetPodPageJSON(passiveCaller("default", "u"), q)
				var over *TooManyPodsError
				switch {
				case c.about < 0 && err != nil:
					t.Fatal(err)
				case c.about >= 0 && !errors.As(err, &over):
					t.Fatalf("%v, want too many", err)
				case c.about >= 0 && over.About != c.about:
					t.Errorf("about %d, want %d", over.About, c.about)
				}
				if n := len(api.listed()) - before; n != c.lists {
					t.Errorf("%d lists, want %d", n, c.lists)
				}
			}
		})
	}
	passiveLimits(t, time.Second, 5*time.Second, 1)
	s, _ := shareCluster(t, pagePods(), map[string][]string{"w@example.com": {""}})
	if p := passivePage(t, s, wideCaller("w@example.com"), PodPageQuery{Limit: 50}); p.Total != 4 {
		t.Errorf("the informers' answer was capped: %+v", p)
	}
}

// Past the cap over a grant's namespaces, the namespaces left are not read, the answer is the cap's though an earlier
// namespace's read ended for it too, and it says no count.
func TestPassiveCapStopsTheOtherNamespaces(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 5)
	var names []string
	var pods []corev1.Pod
	for i := range 20 {
		names = append(names, fmt.Sprintf("ns-%02d", i))
		pods = append(pods, runningPods(names[i], 3)...)
	}
	api := &passiveAPI{pods: pods, hang: func(ns string) bool { return ns != "ns-01" && ns != "ns-02" }}
	s, _ := passiveService(t, api, "default")
	start := time.Now()
	_, err := s.GetPodPageJSON(passiveCaller("default", "u", names...), PodPageQuery{Limit: 50, Passive: true})
	var over *TooManyPodsError
	if !errors.As(err, &over) || over.About != 0 {
		t.Fatalf("%v (%+v), want too many with no count", err, over)
	}
	if n := len(api.listed()); n > 10 {
		t.Errorf("%d of 20 namespaces were listed", n)
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Errorf("took %s: the reads under way were not ended", took)
	}
}

// The failure is why the read's context ended, whatever error the reads gave back: a namespace not yet asked says only
// that the context was cancelled. net/http gives a cancelled request the cause itself, so the test above cannot tell.
func TestPassiveFailureIsTheCauseNotTheError(t *testing.T) {
	over := &TooManyPodsError{Max: 5}
	for _, cause := range []error{over, ErrPodsSlow} {
		ctx, end := context.WithCancelCause(context.Background())
		end(cause)
		if got := passiveFailure(ctx, fmt.Errorf("list pods: %w", context.Canceled)); got != cause {
			t.Errorf("%v, want %v", got, cause)
		}
	}
	other := errors.New("some other failure")
	if got := passiveFailure(context.Background(), other); got != other {
		t.Errorf("%v, want the error itself", got)
	}
}

// A read that fails gives its places back: kept, two failures would leave a cluster busy until the server restarts.
func TestPassiveFailedReadsGiveTheirPlacesBack(t *testing.T) {
	forever := func(string) bool { return true }
	for _, c := range []struct {
		name  string
		api   *passiveAPI
		leave time.Duration
	}{
		{name: "too many", api: &passiveAPI{pods: runningPods("a", 9)}},
		{name: "slow", api: &passiveAPI{hang: forever}},
		{name: "refused", api: &passiveAPI{may: func(string, string) bool { return false }}},
		{name: "the caller left", api: &passiveAPI{hang: forever}, leave: 50 * time.Millisecond},
	} {
		t.Run(c.name, func(t *testing.T) {
			passiveLimits(t, time.Second, 400*time.Millisecond, 5)
			s, _ := passiveService(t, c.api, "default")
			ctx := passiveCaller("default", "u")
			if c.leave > 0 {
				var cancel context.CancelFunc
				ctx, cancel = context.WithTimeout(ctx, c.leave)
				defer cancel()
			}
			if _, err := s.GetPodPageJSON(ctx, PodPageQuery{Limit: 50, Passive: true}); err == nil {
				t.Fatal("answered")
			}
			passivePodLists.mu.Lock()
			own := passivePodLists.of["default"]
			passivePodLists.mu.Unlock()
			if all, one := passivePodLists.all.InUse(), own.InUse(); all != 0 || one != 0 {
				t.Errorf("%d places of all and %d of the cluster still taken", all, one)
			}
		})
	}
}

func TestPassiveBusy(t *testing.T) {
	passiveLimits(t, 100*time.Millisecond, 5*time.Second, 100)
	release := make(chan struct{})
	api := &passiveAPI{pods: runningPods("a", 1), hang: func(string) bool { return true }, release: release}
	s, _ := passiveService(t, api, "default")
	q := PodPageQuery{Limit: 50, Passive: true}
	var held []*asking
	for range passivePodListsPerCluster {
		held = append(held, askNow(func() string { return said(s.GetPodPageJSON(passiveCaller("default", "u"), q)) }))
	}
	waitFor(t, "the cluster's places are taken", func() bool { return len(api.listed()) == passivePodListsPerCluster })
	if _, err := s.GetPodPageJSON(passiveCaller("default", "u"), q); !errors.Is(err, ErrPodsBusy) {
		t.Errorf("%v, want busy", err)
	}
	close(release)
	for _, a := range held {
		if got := a.wait(t); !strings.Contains(got, `"total":1`) {
			t.Error(got)
		}
	}
}

// A list's time counts from when it has its place, not from the request.
func TestPassiveReadTimeCountsFromThePlace(t *testing.T) {
	passiveLimits(t, 2*time.Second, 600*time.Millisecond, 100)
	api := &passiveAPI{pods: runningPods("a", 1), delay: 300 * time.Millisecond}
	s, _ := passiveService(t, api, "default")
	var release []func()
	for range passivePodListsPerCluster {
		give, err := passivePodLists.take(context.Background(), "default")
		if err != nil {
			t.Fatal(err)
		}
		release = append(release, give)
	}
	asked := askNow(func() string {
		return said(s.GetPodPageJSON(passiveCaller("default", "u"), PodPageQuery{Limit: 50, Passive: true}))
	})
	time.Sleep(500 * time.Millisecond)
	for _, give := range release {
		give()
	}
	if got := asked.wait(t); !strings.Contains(got, `"total":1`) {
		t.Error(got)
	}
}

func TestPassiveSlow(t *testing.T) {
	forever := func(string) bool { return true }
	q := PodPageQuery{Limit: 50, Passive: true}
	t.Run("a list", func(t *testing.T) {
		passiveLimits(t, time.Second, 200*time.Millisecond, 100)
		s, _ := passiveService(t, &passiveAPI{hang: forever}, "default")
		if _, err := s.GetPodPageJSON(passiveCaller("default", "u"), q); !errors.Is(err, ErrPodsSlow) {
			t.Errorf("%v, want slow", err)
		}
	})
	t.Run("an access check before the informers' answer", func(t *testing.T) {
		passiveLimits(t, time.Second, 200*time.Millisecond, 100)
		s, b := passiveService(t, &passiveAPI{hangReviews: true}, "default")
		b.inf = readyInformers(t, pagePods()...)
		if _, err := s.GetPodPageJSON(passiveCaller("default", "u"), q); !errors.Is(err, ErrPodsSlow) {
			t.Errorf("%v, want slow", err)
		}
	})
	t.Run("no answer within the cluster's header wait", func(t *testing.T) {
		passiveLimits(t, time.Second, 8*time.Second, 100)
		s, _ := passiveService(t, &passiveAPI{hang: forever}, "default", func(rt http.RoundTripper) http.RoundTripper {
			return newReadWait(rt, "default", "", 100*time.Millisecond)
		})
		if _, err := s.GetPodPageJSON(passiveCaller("default", "u"), q); !errors.Is(err, ErrPodsSlow) {
			t.Errorf("%v, want slow", err)
		}
	})
}

// A failing pod past the 500th row is found by the state filter: the server filters before it cuts.
func TestPassiveStateFindsARowPastTheFirstPage(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 10_000)
	pods := runningPods("a", 700)
	pods = append(pods, typedPods(overviewPod("z", "broken", corev1.PodFailed))...)
	s, _ := passiveService(t, &passiveAPI{pods: pods}, "default")
	p := passivePage(t, s, passiveCaller("default", "u"), PodPageQuery{State: "error", Limit: PodPageMaxLimit})
	if p.Total != 1 || len(p.Items) != 1 || p.Items[0].Name != "broken" || p.Items[0].Health != "error" {
		t.Errorf("%+v", p.Items)
	}
}

// The informers' passive answer and the list's are the same, but for where it came from and the revision. A revision
// the caller holds changes nothing.
func TestPassiveInformersAndListAnswerAlike(t *testing.T) {
	passiveLimits(t, time.Second, 20*time.Second, 10_000)
	objs := sharePods(rand.New(rand.NewSource(7)), 900)
	typed := make([]*corev1.Pod, len(objs))
	for i, o := range objs {
		typed[i] = o.(*corev1.Pod)
	}
	grants := map[string][]string{"w@example.com": {""}, "g@example.com": {"team", "shop"}}
	may := func(user, ns string) bool {
		return slices.Contains(grants[user], "") || slices.Contains(grants[user], ns)
	}
	listed, _ := passiveService(t, &passiveAPI{pods: typedPods(typed...), may: may}, "default")
	indexed, b := passiveService(t, &passiveAPI{may: may}, "default")
	b.inf = readyInformers(t, objs...)
	wide, limited := wideCaller("w@example.com"), grantCaller("g@example.com", "team", "shop", "kube-system")
	for name, c := range map[string]struct {
		ctx context.Context
		q   PodPageQuery
	}{
		"all":       {wide, PodPageQuery{Limit: 500}},
		"health":    {wide, PodPageQuery{Sort: "health", Desc: true, Limit: 500}},
		"state":     {wide, PodPageQuery{State: "error", Search: "app", Limit: 100}},
		"age":       {wide, PodPageQuery{Sort: "age", Offset: 100, Limit: 100}},
		"one":       {wide, PodPageQuery{Namespace: "team", Limit: 100}},
		"two":       {wide, PodPageQuery{Namespaces: []string{"shop", "team"}, Limit: 100}},
		"a grant":   {limited, PodPageQuery{Sort: "restarts", Limit: 500}},
		"its space": {limited, PodPageQuery{Namespace: "shop", Limit: 100}},
	} {
		read := func(s *Service, revision, source string) map[string]any {
			q := c.q
			q.Passive, q.Revision = true, revision
			raw, err := s.GetPodPageJSON(c.ctx, q)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			var v map[string]any
			if err := json.Unmarshal(raw, &v); err != nil {
				t.Fatal(err)
			}
			if v["source"] != source || v["passive"] != true || v["unchanged"] != nil {
				t.Errorf("%s: %v %v %v", name, v["source"], v["passive"], v["unchanged"])
			}
			delete(v, "source")
			delete(v, "revision")
			return v
		}
		fromIndex := read(indexed, "", "index")
		var current struct {
			Revision string `json:"revision"`
		}
		q := c.q
		q.Passive = true
		raw, err := indexed.GetPodPageJSON(c.ctx, q)
		if err != nil || json.Unmarshal(raw, &current) != nil || current.Revision == "" {
			t.Fatalf("%s: %v %q", name, err, current.Revision)
		}
		if again := read(indexed, current.Revision, "index"); !reflect.DeepEqual(again, fromIndex) {
			t.Errorf("%s: a current revision changed the answer", name)
		}
		fromList := read(listed, "", "list")
		if !reflect.DeepEqual(fromList, fromIndex) {
			a, _ := json.Marshal(fromIndex)
			l, _ := json.Marshal(fromList)
			t.Errorf("%s:\nindex %.600s\n list %.600s", name, a, l)
		}
		if items, _ := fromList["items"].([]any); len(items) == 0 {
			t.Errorf("%s: no rows to compare", name)
		}
	}
}
