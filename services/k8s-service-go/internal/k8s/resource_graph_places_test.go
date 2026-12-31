package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

type placeServer struct {
	s     *Service
	mu    sync.Mutex
	asked []string
}

func (p *placeServer) requests() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.asked)
}

// newPlaceServer: the pods of a namespace named big-… take two pages, those of any other one; broken is the path, with
// its continue token, that answers 500.
func newPlaceServer(t *testing.T, broken string) *placeServer {
	t.Helper()
	p := &placeServer{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		at := r.URL.Path
		if c := r.URL.Query().Get("continue"); c != "" {
			at += "?continue=" + c
		}
		p.mu.Lock()
		p.asked = append(p.asked, at)
		p.mu.Unlock()
		if broken != "" && strings.HasSuffix(at, broken) {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"InternalError","code":500}`))
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/pods") {
			_, _ = w.Write([]byte(`{"items":[]}`))
			return
		}
		list := corev1.PodList{Items: []corev1.Pod{{ObjectMeta: metav1.ObjectMeta{Name: "p"}}}}
		if strings.Contains(r.URL.Path, "/namespaces/big-") && r.URL.Query().Get("continue") == "" {
			list.Continue = "2"
		}
		_ = json.NewEncoder(w).Encode(list)
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	p.s = &Service{cache: cache.New("", 0, 0, "")}
	p.s.defaultBundle.Store(&clientBundle{clientset: cs})
	return p
}

func (p *placeServer) graph(ctx context.Context, namespaces ...string) <-chan error {
	done := make(chan error, 1)
	go func() {
		_, err := p.s.GetResourceGraph(ctx, namespaces, ResourceGraphOptions{})
		done <- err
	}()
	return done
}

func graphEnded(t *testing.T, done <-chan error) error {
	t.Helper()
	select {
	case err := <-done:
		return err
	case <-time.After(20 * time.Second):
		t.Fatal("the graph did not end")
		return nil
	}
}

// fillPlaces takes every place of share until the returned function, or the test's end, gives them back.
func fillPlaces(t *testing.T, share *clusterShare) func() {
	t.Helper()
	var held []func()
	for range share.all.Cap() {
		release, ok := share.all.TryTake()
		if !ok {
			t.Fatal("a place was left taken")
		}
		held = append(held, release)
	}
	give := sync.OnceFunc(func() {
		for _, release := range held {
			release()
		}
	})
	t.Cleanup(give)
	return give
}

func graphReaches(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never: " + what)
		}
	}
}

func noPlaceTaken(t *testing.T) {
	t.Helper()
	if g, b := graphReadShare.all.InUse(), bigReadSlots.InUse(); g != 0 || b != 0 {
		t.Fatalf("places still taken: graph %d, big read %d", g, b)
	}
}

func TestResourceGraphOfOnePageWaitsForNoPlace(t *testing.T) {
	fillPlaces(t, graphReadShare)
	if err := graphEnded(t, newPlaceServer(t, "").graph(context.Background(), "small")); err != nil {
		t.Fatal(err)
	}
}

// A large graph that waits has asked its first page of pods only, so it holds no other kind.
func TestResourceGraphWaitsBeforeItReadsTheOtherKinds(t *testing.T) {
	give := fillPlaces(t, graphReadShare)
	p := newPlaceServer(t, "")
	done := p.graph(context.Background(), "big-a")
	graphReaches(t, "the first page of pods", func() bool { return len(p.requests()) > 0 })
	time.Sleep(300 * time.Millisecond)
	if got := p.requests(); len(got) != 1 || !strings.HasSuffix(got[0], "/namespaces/big-a/pods") {
		t.Fatalf("asked while waiting: %v", got)
	}
	select {
	case err := <-done:
		t.Fatalf("answered without a place: %v", err)
	default:
	}
	give()
	if err := graphEnded(t, done); err != nil {
		t.Fatal(err)
	}
	noPlaceTaken(t)
}

// More graphs than places, each large in two namespaces: a graph takes one place for both, so they all end.
func TestResourceGraphsOfTwoLargeNamespacesAllEnd(t *testing.T) {
	var all []<-chan error
	for range 5 {
		all = append(all, newPlaceServer(t, "").graph(context.Background(), "big-a", "big-b"))
	}
	for _, done := range all {
		if err := graphEnded(t, done); err != nil {
			t.Fatal(err)
		}
	}
	noPlaceTaken(t)
}

// A person who leaves, or whose time runs out, while waiting for a graph place leaves the line at once.
func TestResourceGraphLeftWhileWaitingForItsPlace(t *testing.T) {
	give := fillPlaces(t, graphReadShare)
	gone, leave := context.WithCancel(context.Background())
	short, stop := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer stop()
	a, b := newPlaceServer(t, ""), newPlaceServer(t, "")
	left, late := a.graph(gone, "big-a"), b.graph(short, "big-a")
	graphReaches(t, "the first page of pods", func() bool { return len(a.requests()) > 0 })
	leave()
	for _, done := range []<-chan error{left, late} {
		if err := graphEnded(t, done); err == nil {
			t.Fatal("a graph that never had a place answered")
		}
	}
	give()
	noPlaceTaken(t)
}

// A graph that holds its place and waits among bigReadSlots gives the place back when its person leaves, and a large
// list that is not a graph's waits for no graph place.
func TestResourceGraphHoldingAPlaceAndBigReads(t *testing.T) {
	give := fillPlaces(t, bigReadShare)
	gone, leave := context.WithCancel(context.Background())
	done := newPlaceServer(t, "").graph(gone, "big-a")
	graphReaches(t, "the graph's place", func() bool { return graphReadShare.all.InUse() == 1 })
	leave()
	if err := graphEnded(t, done); err == nil {
		t.Fatal("answered without its second page")
	}
	graphReaches(t, "the graph place given back", func() bool { return graphReadShare.all.InUse() == 0 })
	give()

	fillPlaces(t, graphReadShare)
	other := make(chan error, 1)
	p := newPlaceServer(t, "")
	go func() {
		other <- eachPod(context.Background(), p.s.clientsetCtx(context.Background()).CoreV1(), "big-a", metav1.ListOptions{}, func(*corev1.Pod) {})
	}()
	if err := graphEnded(t, other); err != nil {
		t.Fatal(err)
	}
}

func TestResourceGraphGivesItsPlaceBackAfterAnError(t *testing.T) {
	for _, broken := range []string{"/pods?continue=2", "/replicasets", "/big-b/pods"} {
		if err := graphEnded(t, newPlaceServer(t, broken).graph(context.Background(), "big-a", "big-b")); err == nil {
			t.Fatalf("%s: no error", broken)
		}
		noPlaceTaken(t)
	}
}

// A graph that waits for its place has let go of the page of pods it read.
func TestResourceGraphWaitingForItsPlaceHoldsNoPage(t *testing.T) {
	const waiting = 2
	api := &heavyFirstPage{perPage: 256, noteBytes: 64 << 10, next: make(chan struct{})}
	k := api.client(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	give := fillPlaces(t, graphReadShare)

	before := liveHeap()
	done := make(chan error, waiting)
	for range waiting {
		go func() {
			s := &Service{}
			s.defaultBundle.Store(&clientBundle{clientset: k})
			_, err := s.fetchResourceGraphData(ctx, nil)
			done <- err
		}()
	}
	graphReaches(t, "the first pages", func() bool { return api.firstPages.Load() == waiting })
	// the line for a place has no count to wait on: what was read is given time to be cut and let go
	var per uint64
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		per = 0
		if after := liveHeap(); after > before {
			per = (after - before) / waiting
		}
		if per <= api.pageBytes()/2 || time.Now().After(end) {
			break
		}
	}
	t.Logf("each waiting graph holds %.1f MiB, a page is %.1f MiB", float64(per)/(1<<20), float64(api.pageBytes())/(1<<20))
	if per > api.pageBytes()/2 {
		t.Errorf("a graph waiting for its place holds %.2f of its first page", float64(per)/float64(api.pageBytes()))
	}
	give()
	close(api.next)
	for range waiting {
		if err := graphEnded(t, done); err != nil {
			t.Error(err)
		}
	}
	noPlaceTaken(t)
}
