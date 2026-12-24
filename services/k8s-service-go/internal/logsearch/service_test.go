package logsearch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const streamsAnswer = `{"status":"success","data":{"resultType":"streams","result":[{"stream":{"k8s_namespace_name":"apps","k8s_pod_name":"web-0","k8s_container_name":"app"},"values":[["1760443200000000000","hello"]]}],"stats":{"summary":{"totalBytesProcessed":5}}}}`

// apiStandIn answers as a cluster's API server in front of a Loki Service: it keeps each request and how many were
// in it at once, and answers with answer (a 200 of one stream unless set).
type apiStandIn struct {
	srv              *httptest.Server
	mu               sync.Mutex
	seen             []*http.Request
	running, most    atomic.Int32
	answer           func(w http.ResponseWriter, r *http.Request)
	serverPath       string
	allowed          atomic.Bool
	checks, clients  atomic.Int32
	checkedName      atomic.Value
	personsOfClients atomic.Value
}

type personKey struct{}

func newAPIStandIn(t *testing.T, serverPath string) *apiStandIn {
	t.Helper()
	a := &apiStandIn{serverPath: serverPath}
	a.allowed.Store(true)
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := a.running.Add(1)
		defer a.running.Add(-1)
		for {
			m := a.most.Load()
			if n <= m || a.most.CompareAndSwap(m, n) {
				break
			}
		}
		a.mu.Lock()
		a.seen = append(a.seen, r.Clone(context.Background()))
		answer := a.answer
		a.mu.Unlock()
		if answer != nil {
			answer(w, r)
			return
		}
		_, _ = w.Write([]byte(streamsAnswer))
	}))
	t.Cleanup(a.srv.Close)
	return a
}

func (a *apiStandIn) setAnswer(f func(w http.ResponseWriter, r *http.Request)) {
	a.mu.Lock()
	a.answer = f
	a.mu.Unlock()
}

func (a *apiStandIn) requests() []*http.Request {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]*http.Request(nil), a.seen...)
}

// personTransport names the person its client was made for on each request, as the cluster's transport sends a
// request as its person.
type personTransport struct{ person string }

const personHeader = "X-Test-Person"

func (p personTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set(personHeader, p.person)
	return http.DefaultTransport.RoundTrip(r)
}

// serviceSearcher reads clusters "own" and "other" from svc through a, as the person in each read's context.
func serviceSearcher(t *testing.T, a *apiStandIn, svc ServiceRef, edit func(*Config)) *Searcher {
	t.Helper()
	cfg := testConfig("http://loki.invalid:3100")
	if edit != nil {
		edit(&cfg)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStore = func(_ context.Context, id string) *Store {
		if id == "own" || id == "other" {
			return &Store{Service: &svc, Tenant: "team-a", AuthHeader: "Bearer never-sent"}
		}
		return nil
	}
	s.ProxyClient = func(ctx context.Context) (string, *http.Client, error) {
		a.clients.Add(1)
		person, _ := ctx.Value(personKey{}).(string)
		a.personsOfClients.Store(person)
		return a.srv.URL + a.serverPath, &http.Client{Transport: personTransport{person}}, nil
	}
	s.ProxyAllowed = func(_ context.Context, namespace, name string) (bool, error) {
		a.checks.Add(1)
		a.checkedName.Store(namespace + " " + name)
		return a.allowed.Load(), nil
	}
	return s
}

func asPerson() context.Context {
	return context.WithValue(context.Background(), personKey{}, "dev@example.com")
}

func searchOn(cluster string) Request {
	at := time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	return Request{Cluster: cluster, Namespace: "apps", Start: at.Add(-time.Hour), End: at, Limit: 10}
}

// A Service store is read at the Service's proxy path on the API server (under the path its URL has), as the person,
// with the tenant and without the store credential, which the API server would not pass on.
func TestServiceStoreIsReadThroughTheAPIServerAsThePerson(t *testing.T) {
	for _, c := range []struct {
		name, serverPath string
		svc              ServiceRef
		want             string
	}{
		{"plain", "", ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, "/api/v1/namespaces/loki/services/loki:3100/proxy/loki/api/v1/query_range"},
		{"https, a path and a server path", "/k8s/clusters/c-1", ServiceRef{Namespace: "logs", Name: "loki-gateway", Port: 443, HTTPS: true, Path: "/tenant-a"},
			"/k8s/clusters/c-1/api/v1/namespaces/logs/services/https:loki-gateway:443/proxy/tenant-a/loki/api/v1/query_range"},
	} {
		t.Run(c.name, func(t *testing.T) {
			a := newAPIStandIn(t, c.serverPath)
			s := serviceSearcher(t, a, c.svc, nil)
			res, err := s.Search(asPerson(), searchOn("own"))
			if err != nil || len(res.Lines) != 1 || res.Lines[0].Line != "hello" {
				t.Fatalf("search: %+v, %v", res, err)
			}
			seen := a.requests()
			if len(seen) != 1 {
				t.Fatalf("%d requests reached the API server, want 1", len(seen))
			}
			r := seen[0]
			if r.URL.Path != c.want || r.Method != http.MethodGet {
				t.Errorf("%s %s, want GET %s", r.Method, r.URL.Path, c.want)
			}
			if got := r.URL.Query().Get("query"); got != `{k8s_namespace_name="apps"}` {
				t.Errorf("query %q: a Service store holds its cluster alone, so no cluster matcher", got)
			}
			if r.Header.Get("Authorization") != "" {
				t.Error("the store credential went to the API server")
			}
			if r.Header.Get("X-Scope-OrgID") != "team-a" {
				t.Errorf("tenant %q", r.Header.Get("X-Scope-OrgID"))
			}
			if r.Header.Get(personHeader) != "dev@example.com" || a.personsOfClients.Load() != "dev@example.com" {
				t.Errorf("sent as %q on a client made for %q, want the person searching", r.Header.Get(personHeader), a.personsOfClients.Load())
			}
			if got := a.checkedName.Load(); got != c.svc.Namespace+" "+c.svc.ProxyName() {
				t.Errorf("access check on %q, want the Service's proxy name in its namespace", got)
			}
			if n := s.placesOf("own").InUse(); n != 0 {
				t.Errorf("%d places taken after the read", n)
			}
		})
	}
}

// No more of one cluster's reads than its places go through its API server at once: one past them waits its turn, and
// another cluster's reads take places of their own.
func TestServiceStoreReadsOfAClusterTakeItsPlaces(t *testing.T) {
	a := newAPIStandIn(t, "")
	gate, open := newGate(t)
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) {
		<-gate
		_, _ = w.Write([]byte(streamsAnswer))
	})
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 2, 5*time.Second, 5*time.Second
	})
	errs := make(chan error, 3)
	for i := 0; i < 3; i++ {
		go func() { _, err := s.Search(asPerson(), searchOn("own")); errs <- err }()
	}
	waitFor(t, func() bool { return a.running.Load() == 2 }, "two reads at the API server")
	time.Sleep(50 * time.Millisecond)
	if n := a.running.Load(); n != 2 {
		t.Fatalf("%d reads at the API server with 2 places", n)
	}
	// another cluster is not held back by this one's places
	other := make(chan error, 1)
	go func() { _, err := s.Search(asPerson(), searchOn("other")); other <- err }()
	waitFor(t, func() bool { return a.running.Load() == 3 }, "the other cluster's read at the API server")
	open()
	for i := 0; i < 3; i++ {
		if err := <-errs; err != nil {
			t.Errorf("read %d: %v", i, err)
		}
	}
	if err := <-other; err != nil {
		t.Errorf("other cluster: %v", err)
	}
	if most := a.most.Load(); most != 3 {
		t.Errorf("at most %d at once, want 2 of one cluster and 1 of the other", most)
	}
	if n := s.placesOf("own").InUse() + s.placesOf("other").InUse(); n != 0 {
		t.Errorf("%d places taken after the reads", n)
	}
}

// A read that finds no free place for the whole wait is answered busy with the places and when to ask again, and the
// API server is not asked for it.
func TestServiceStoreIsBusyAfterTheWait(t *testing.T) {
	a := newAPIStandIn(t, "")
	gate, open := newGate(t)
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) {
		<-gate
		_, _ = w.Write([]byte(streamsAnswer))
	})
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 1, 80*time.Millisecond, 5*time.Second
	})
	first := make(chan error, 1)
	go func() { _, err := s.Search(asPerson(), searchOn("own")); first <- err }()
	waitFor(t, func() bool { return a.running.Load() == 1 }, "the first read at the API server")

	start := time.Now()
	_, err := s.Query(asPerson(), QueryRequest{Cluster: "own", Query: `{app="web"}`, Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 10})
	waited := time.Since(start)
	var busy *BusyError
	if !errors.Is(err, ErrBusy) || !errors.As(err, &busy) || busy.Places != 1 || busy.RetryAfter != 80*time.Millisecond {
		t.Fatalf("second read: %v, want busy with 1 place and 80ms", err)
	}
	if !strings.Contains(err.Error(), "busy: 1 reads are running through its API server") {
		t.Errorf("busy text %q", err)
	}
	if waited < 70*time.Millisecond {
		t.Errorf("answered busy after %v, before the wait", waited)
	}
	if n := len(a.requests()); n != 1 {
		t.Errorf("%d requests at the API server, want the first only", n)
	}
	open()
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	if n := s.placesOf("own").InUse(); n != 0 {
		t.Errorf("%d places taken after the reads", n)
	}
}

// A read's time counts from the place it took, not from its wait: a read that waited most of its time for a place
// still has all of it.
func TestServiceStoreReadTimeStartsAtThePlace(t *testing.T) {
	a := newAPIStandIn(t, "")
	var n atomic.Int32
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) {
		hold := 600 * time.Millisecond
		if n.Add(1) == 1 {
			hold = 700 * time.Millisecond
		}
		select {
		case <-time.After(hold):
		case <-r.Context().Done():
			return
		}
		_, _ = w.Write([]byte(streamsAnswer))
	})
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 1, 5*time.Second, time.Second
	})
	first := make(chan error, 1)
	go func() { _, err := s.Search(asPerson(), searchOn("own")); first <- err }()
	waitFor(t, func() bool { return a.running.Load() == 1 }, "the first read at the API server")
	if _, err := s.Search(asPerson(), searchOn("own")); err != nil {
		t.Errorf("a read that waited 0.7s for its place and read for 0.6s of its 1s: %v", err)
	}
	if err := <-first; err != nil {
		t.Fatal(err)
	}
}

// The access check on the Service and the wait for a place share one bound, the queue (the dashboard's worst case for a
// read, api.ts STORE_SERVER_WORST_MS, counts it so): a check that goes on past it is answered busy, with no read sent, no
// place held and the person still there; a check holds no place while it runs.
func TestServiceStoreAccessCheckIsBoundedByTheQueue(t *testing.T) {
	a := newAPIStandIn(t, "")
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 1, 500*time.Millisecond, 5*time.Second
	})
	var heldDuringCheck atomic.Int32
	heldDuringCheck.Store(-1)
	s.ProxyAllowed = func(ctx context.Context, namespace, name string) (bool, error) {
		heldDuringCheck.Store(int32(s.placesOf("own").InUse()))
		select {
		case <-time.After(3 * time.Second):
			return true, nil
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
	person := asPerson()
	start := time.Now()
	_, err := s.Search(person, searchOn("own"))
	var busy *BusyError
	if !errors.Is(err, ErrBusy) || !errors.As(err, &busy) || busy.RetryAfter != 500*time.Millisecond {
		t.Fatalf("a check of 3s with a queue of 0.5s: %v, want busy with 500ms", err)
	}
	// the words say the check, not a run of reads, which none was
	if !busy.Check || !strings.Contains(err.Error(), "access check") || strings.Contains(err.Error(), "reads are running") {
		t.Errorf("busy text %q, want the access check's words", err)
	}
	if took := time.Since(start); took < 450*time.Millisecond || took > 1500*time.Millisecond {
		t.Errorf("answered after %v, want about the queue's 0.5s and not the check's 3s", took)
	}
	if person.Err() != nil {
		t.Error("the person's own context ended")
	}
	if n := len(a.requests()); n != 0 {
		t.Errorf("%d requests at the API server after a check that did not end in time", n)
	}
	if n := heldDuringCheck.Load(); n != 0 {
		t.Errorf("%d places held while the access check ran, want none", n)
	}
	if n := s.placesOf("own").InUse(); n != 0 {
		t.Errorf("%d places taken", n)
	}
}

// What the check took counts against the wait for a place: with a queue of 1.5s, a check of 1s leaves 0.5s for the place,
// which stays taken for 4s, so the read is answered busy at about 1.5s, by the wait for the place and not by the check. Two
// bounds of 1.5s each (the wait measured apart) would answer at about 2.5s.
func TestServiceStoreCheckAndPlaceShareTheQueue(t *testing.T) {
	a := newAPIStandIn(t, "")
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(4 * time.Second):
		case <-r.Context().Done():
			return
		}
		_, _ = w.Write([]byte(streamsAnswer))
	})
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 1, 1500*time.Millisecond, 10*time.Second
	})
	check := s.ProxyAllowed
	var calls atomic.Int32
	s.ProxyAllowed = func(ctx context.Context, namespace, name string) (bool, error) {
		if calls.Add(1) > 1 {
			select {
			case <-time.After(time.Second):
			case <-ctx.Done():
				return false, ctx.Err()
			}
		}
		return check(ctx, namespace, name)
	}
	first := make(chan error, 1)
	go func() { _, err := s.Search(asPerson(), searchOn("own")); first <- err }()
	waitFor(t, func() bool { return a.running.Load() == 1 }, "the first read at the API server")
	start := time.Now()
	_, err := s.Search(asPerson(), searchOn("own"))
	took := time.Since(start)
	var busy *BusyError
	if !errors.Is(err, ErrBusy) || !errors.As(err, &busy) || busy.Check {
		t.Errorf("a check of 1s then a wait for a place, with a queue of 1.5s: %v, want busy from the wait for the place", err)
	}
	if took < 1400*time.Millisecond || took > 2100*time.Millisecond {
		t.Errorf("answered busy after %v, want about the queue's 1.5s (the check and the wait together), not 2.5s", took)
	}
	if err := <-first; err != nil {
		t.Fatal(err)
	}
}

func TestServiceStoreAccessCheckEndsWithThePersonWhoLeft(t *testing.T) {
	a := newAPIStandIn(t, "")
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 1, 5*time.Second, time.Second
	})
	s.ProxyAllowed = func(ctx context.Context, namespace, name string) (bool, error) {
		<-ctx.Done()
		return false, ctx.Err()
	}
	// a person whose own time ran out, and one who cancelled: neither is a busy store, and each error says which it was;
	// each person's context is made as their read starts, so the check is under way when they leave
	for name, c := range map[string]struct {
		leave func() (context.Context, func())
		want  error
	}{
		"own time ran out": {func() (context.Context, func()) { return context.WithTimeout(asPerson(), 100*time.Millisecond) }, ErrTimeout},
		"cancelled": {func() (context.Context, func()) {
			ctx, cancel := context.WithCancel(asPerson())
			time.AfterFunc(100*time.Millisecond, cancel)
			return ctx, cancel
		}, context.Canceled},
	} {
		ctx, stop := c.leave()
		_, err := s.Search(ctx, searchOn("own"))
		stop()
		if err == nil || errors.Is(err, ErrBusy) || !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want an error that is %v and not busy", name, err, c.want)
		}
	}
	if n := len(a.requests()); n != 0 {
		t.Errorf("%d requests at the API server after a check that never answered", n)
	}
	if n := s.placesOf("own").InUse(); n != 0 {
		t.Errorf("%d places taken", n)
	}
}

// A check the cluster's own read wait ended (ErrClusterNoAnswer, which is also a deadline) is the store not answering in
// time, as before the bound, and not a busy log store whose reads would be narrowed.
func TestServiceStoreClusterThatDoesNotAnswerTheCheckIsNotBusy(t *testing.T) {
	errNoAnswer := errors.New("the cluster's API server did not answer")
	a := newAPIStandIn(t, "")
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) {
		c.ProxyConcurrency, c.ProxyQueue, c.Timeout = 1, 5*time.Second, time.Second
	})
	s.ProxyAllowed = func(ctx context.Context, namespace, name string) (bool, error) {
		return false, errors.Join(errNoAnswer, context.DeadlineExceeded)
	}
	_, err := s.Search(asPerson(), searchOn("own"))
	if err == nil || errors.Is(err, ErrBusy) || !errors.Is(err, ErrTimeout) {
		t.Errorf("a check ended by the cluster's read wait: %v, want the timeout answer and not busy", err)
	}
	if n := len(a.requests()); n != 0 {
		t.Errorf("%d requests at the API server", n)
	}
}

// Every way a read ends gives its place back: the store's error, the API server's own answers, a read past its time,
// a refusal before it is sent (which takes no place) and the person's own leaving.
func TestServiceStorePlaceComesBackHoweverTheReadEnds(t *testing.T) {
	status := func(code int, reason, message string) func(w http.ResponseWriter, r *http.Request) {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(code)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"` + message + `","reason":"` + reason + `","code":` + strconv.Itoa(code) + `}`))
		}
	}
	svc := ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}
	for _, c := range []struct {
		name    string
		answer  func(w http.ResponseWriter, r *http.Request)
		refused bool
		check   func(t *testing.T, err error)
	}{
		{name: "the store's 500", answer: func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte("too many outstanding requests"))
		}, check: func(t *testing.T, err error) {
			var se *StoreError
			if !errors.As(err, &se) || se.Status != 500 || !strings.Contains(se.Body, "too many outstanding") {
				t.Errorf("%v, want the store's 500 with its words", err)
			}
		}},
		{name: "no endpoints", answer: status(503, "ServiceUnavailable", `no endpoints available for service \"loki\"`), check: func(t *testing.T, err error) {
			var se *ServiceError
			if !errors.As(err, &se) || se.Status != 503 || errors.Is(err, ErrServiceRefused) || !strings.Contains(err.Error(), "no endpoints available") {
				t.Errorf("%v, want the API server's 503 naming no endpoints", err)
			}
		}},
		{name: "the API server refuses the proxy", answer: status(403, "Forbidden", `services \"loki:3100\" is forbidden`), check: func(t *testing.T, err error) {
			if !errors.Is(err, ErrServiceRefused) || !strings.Contains(err.Error(), "get on services/proxy loki:3100 in loki") || !strings.Contains(err.Error(), "is forbidden") {
				t.Errorf("%v, want a refusal naming the Service and the cluster's words", err)
			}
		}},
		{name: "past its time", answer: func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
		}, check: func(t *testing.T, err error) {
			if !errors.Is(err, ErrTimeout) {
				t.Errorf("%v, want ErrTimeout", err)
			}
		}},
		{name: "refused before it is sent", refused: true, check: func(t *testing.T, err error) {
			if !errors.Is(err, ErrServiceRefused) || !strings.HasPrefix(err.Error(), "forbidden: the cluster does not let you read the log store's Service (get on services/proxy loki:3100 in loki)") {
				t.Errorf("%v, want the refusal", err)
			}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			a := newAPIStandIn(t, "")
			a.setAnswer(c.answer)
			a.allowed.Store(!c.refused)
			s := serviceSearcher(t, a, svc, func(cfg *Config) { cfg.ProxyConcurrency, cfg.Timeout = 1, 150*time.Millisecond })
			_, err := s.Search(asPerson(), searchOn("own"))
			c.check(t, err)
			if c.refused && len(a.requests()) != 0 {
				t.Error("a refused read reached the API server")
			}
			if n := s.placesOf("own").InUse(); n != 0 {
				t.Errorf("%d places taken after the read", n)
			}
		})
	}

	t.Run("the person leaves while the read waits", func(t *testing.T) {
		a := newAPIStandIn(t, "")
		gate, open := newGate(t)
		a.setAnswer(func(w http.ResponseWriter, r *http.Request) { <-gate; _, _ = w.Write([]byte(streamsAnswer)) })
		s := serviceSearcher(t, a, svc, func(cfg *Config) { cfg.ProxyConcurrency, cfg.ProxyQueue = 1, 5*time.Second })
		first := make(chan error, 1)
		go func() { _, err := s.Search(asPerson(), searchOn("own")); first <- err }()
		waitFor(t, func() bool { return a.running.Load() == 1 }, "the first read at the API server")
		ctx, cancel := context.WithCancel(asPerson())
		go func() { time.Sleep(50 * time.Millisecond); cancel() }()
		if _, err := s.Search(ctx, searchOn("own")); errors.Is(err, ErrBusy) || !errors.Is(err, context.Canceled) {
			t.Errorf("%v, want the person's leaving, not busy", err)
		}
		open()
		<-first
		if n := s.placesOf("own").InUse(); n != 0 {
			t.Errorf("%d places taken", n)
		}
	})

	t.Run("the person's own time runs out while the read waits", func(t *testing.T) {
		a := newAPIStandIn(t, "")
		gate, open := newGate(t)
		a.setAnswer(func(w http.ResponseWriter, r *http.Request) { <-gate; _, _ = w.Write([]byte(streamsAnswer)) })
		s := serviceSearcher(t, a, svc, func(cfg *Config) { cfg.ProxyConcurrency, cfg.ProxyQueue = 1, 5*time.Second })
		first := make(chan error, 1)
		go func() { _, err := s.Search(asPerson(), searchOn("own")); first <- err }()
		waitFor(t, func() bool { return a.running.Load() == 1 }, "the first read at the API server")
		ctx, stop := context.WithTimeout(asPerson(), 100*time.Millisecond)
		defer stop()
		if _, err := s.Search(ctx, searchOn("own")); errors.Is(err, ErrBusy) || !errors.Is(err, ErrTimeout) {
			t.Errorf("%v, want the person's own time running out (a timeout), not busy", err)
		}
		open()
		<-first
		if n := s.placesOf("own").InUse(); n != 0 {
			t.Errorf("%d places taken", n)
		}
	})
}

// The API server's 404 for a Service that is not there is not a store that does not serve the API asked for.
func TestServiceStoreMissingIsNotAnAPINotServed(t *testing.T) {
	a := newAPIStandIn(t, "")
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"services \"loki\" not found","reason":"NotFound","code":404}`))
	})
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, nil)
	_, err := s.Patterns(asPerson(), QueryRequest{Cluster: "own", Query: `{app="web"}`, Start: time.Now().Add(-time.Hour), End: time.Now()})
	var se *ServiceError
	if errors.Is(err, ErrNotServed) || !errors.As(err, &se) || se.Status != 404 || !strings.Contains(err.Error(), `services "loki" not found`) {
		t.Fatalf("%v, want the API server's 404 naming the Service", err)
	}
	// Loki's own 404 (no pattern ingester) stays ErrNotServed
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) })
	if _, err := s.Patterns(asPerson(), QueryRequest{Cluster: "own", Query: `{app="web"}`, Start: time.Now().Add(-time.Hour), End: time.Now()}); !errors.Is(err, ErrNotServed) {
		t.Fatalf("the store's 404: %v, want ErrNotServed", err)
	}
}

// A redirect is followed only on the same API server within the Service's proxy path: the client carries the
// cluster's credentials, and the API server passes on a Location naming another host as the store wrote it.
func TestServiceStoreRedirectsStayInTheProxyPath(t *testing.T) {
	elsewhere := newAPIStandIn(t, "")
	a := newAPIStandIn(t, "")
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, nil)
	const inside = "/api/v1/namespaces/loki/services/loki:3100/proxy/loki/api/v1/query_range"
	for _, c := range []struct {
		name, location string
		follows        bool
	}{
		{"within the proxy path", inside + "?again=1", true},
		{"another host", elsewhere.srv.URL + inside, false},
		{"out of the proxy path", "/api/v1/namespaces/kube-system/secrets", false},
		{"back out with dot segments", inside + "/../../../../../../../secrets", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			a.setAnswer(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Query().Get("again") == "" && r.URL.Path == inside {
					http.Redirect(w, r, c.location, http.StatusFound)
					return
				}
				if r.URL.Path != inside {
					w.WriteHeader(http.StatusTeapot)
					return
				}
				_, _ = w.Write([]byte(streamsAnswer))
			})
			_, err := s.Search(asPerson(), searchOn("own"))
			if c.follows && err != nil {
				t.Errorf("%v, want the redirect followed", err)
			}
			if !c.follows && !errors.Is(err, errLeftProxy) {
				t.Errorf("%v, want the redirect refused", err)
			}
			if n := len(elsewhere.requests()); n != 0 {
				t.Errorf("%d requests reached another host", n)
			}
			if n := s.placesOf("own").InUse(); n != 0 {
				t.Errorf("%d places taken", n)
			}
		})
	}
}

// The status of a cluster whose places are all reading asks the store nothing and says busy; otherwise it names the
// Service it reads.
func TestStatusOfAServiceStore(t *testing.T) {
	a := newAPIStandIn(t, "")
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, func(c *Config) { c.ProxyConcurrency = 1 })
	st := s.Status(asPerson(), "own")
	if st["available"] != true || st["via"] != "service" || st["endpoint"] != "loki/loki:3100" || st["auth"] != false || st["source"] != "cluster" {
		t.Fatalf("status %v", st)
	}
	if p := a.requests()[0].URL.Path; p != "/api/v1/namespaces/loki/services/loki:3100/proxy/loki/api/v1/labels" {
		t.Fatalf("status asked %s", p)
	}

	gate, open := newGate(t)
	a.setAnswer(func(w http.ResponseWriter, r *http.Request) { <-gate; _, _ = w.Write([]byte(streamsAnswer)) })
	first := make(chan error, 1)
	go func() { _, err := s.Search(asPerson(), searchOn("own")); first <- err }()
	waitFor(t, func() bool { return a.running.Load() == 1 }, "a read at the API server")
	before := len(a.requests())
	start := time.Now()
	st = s.Status(asPerson(), "own")
	if st["available"] != false || st["busy"] != true || !strings.Contains(st["message"].(string), "busy") {
		t.Errorf("status while every place reads: %v", st)
	}
	if waited := time.Since(start); waited > time.Second {
		t.Errorf("status waited %v for a place", waited)
	}
	if n := len(a.requests()); n != before {
		t.Errorf("status asked the store while busy (%d requests, was %d)", n, before)
	}
	open()
	if err := <-first; err != nil {
		t.Fatal(err)
	}
}

// A Service store with no way to read it set up is refused, not read with another identity.
func TestServiceStoreWithoutTheHooksIsNotRead(t *testing.T) {
	a := newAPIStandIn(t, "")
	s := serviceSearcher(t, a, ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}, nil)
	s.ProxyClient = nil
	if _, err := s.Search(asPerson(), searchOn("own")); !errors.Is(err, errServiceReadsOff) {
		t.Fatalf("%v, want errServiceReadsOff", err)
	}
	if n := len(a.requests()); n != 0 {
		t.Fatalf("%d requests reached the API server", n)
	}
}

func TestLoadConfigReadsTheProxyPlacesAndWait(t *testing.T) {
	c := LoadConfig()
	if c.ProxyConcurrency != 8 || c.ProxyQueue != 10*time.Second {
		t.Fatalf("defaults %d %v, want 8 and 10s", c.ProxyConcurrency, c.ProxyQueue)
	}
	t.Setenv("LOG_SEARCH_PROXY_CONCURRENCY", "4")
	t.Setenv("LOG_SEARCH_PROXY_QUEUE_SECONDS", "3")
	if c := LoadConfig(); c.ProxyConcurrency != 4 || c.ProxyQueue != 3*time.Second {
		t.Fatalf("set %d %v, want 4 and 3s", c.ProxyConcurrency, c.ProxyQueue)
	}
	bad := testConfig("http://loki:3100")
	bad.ProxyConcurrency = -1
	if bad.Validate() == nil {
		t.Fatal("a negative place count was taken")
	}
	if zero := testConfig("http://loki:3100"); zero.proxyPlaces() != 8 || zero.proxyQueue() != 10*time.Second {
		t.Fatal("0 does not read as the defaults")
	}
}

// newGate holds the stand-in's answers until open is called, which the test's end calls too (before the stand-in
// closes), so a failing test does not leave its server waiting.
func newGate(t *testing.T) (<-chan struct{}, func()) {
	gate := make(chan struct{})
	open := sync.OnceFunc(func() { close(gate) })
	t.Cleanup(open)
	return gate, open
}

func waitFor(t *testing.T, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("waited 5s for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}
