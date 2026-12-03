package handler

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// breakerHandler is a Handler on the cluster c1, whose API server answers /version, 503 for downAPIPath, 504 for
// timeoutAPIPath, nothing until the client goes for slowAPIPath, and ends the connection of dropPath with no response;
// a proxy in front of it answers frontDownPath and frontRefusedPath itself. The API server's answers carry an Audit-ID.
func breakerHandler(t *testing.T, opts k8s.ServiceOptions) *Handler {
	t.Helper()
	h, _ := countedBreakerHandler(t, opts)
	return h
}

const (
	// downAPIPath is an aggregated API whose server is down: the API server answers it 503.
	downAPIPath = "/apis/metrics.k8s.io/v1beta1/nodes"
	// timeoutAPIPath is a read past the API server's own time limit: it answers 504.
	timeoutAPIPath = "/apis/apps/v1/replicasets"
	// slowAPIPath is a list the API server is still reading when the screen's deadline passes.
	slowAPIPath = "/api/v1/events"
	// dropPath is an access check (a POST) whose connection ends with no response, as one to an API server going away.
	dropPath = "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews"
	// frontDownPath is answered 502 by a proxy in front of the API server, with no Audit-ID: the API server is down.
	frontDownPath = "/apis/batch/v1/jobs"
	// frontRefusedPath is answered 404 by that proxy, with no Audit-ID.
	frontRefusedPath = "/apis/batch/v1/cronjobs"
	// goneAPIPath is an object the API server answers 404 for.
	goneAPIPath = "/api/v1/namespaces/a/pods/gone"
)

// countedBreakerHandler is breakerHandler with the number of requests its API server got.
func countedBreakerHandler(t *testing.T, opts k8s.ServiceOptions) (*Handler, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case frontDownPath:
			w.WriteHeader(http.StatusBadGateway)
			return
		case frontRefusedPath:
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set(accesstrail.HeaderAuditID, "stand-in") // as kube-apiserver's WithAuditInit
		switch r.URL.Path {
		case downAPIPath:
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"ServiceUnavailable","code":503}`))
			return
		case timeoutAPIPath:
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusGatewayTimeout)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","message":"Timeout: request did not complete within the allotted timeout","reason":"Timeout","code":504}`))
			return
		case slowAPIPath:
			select {
			case <-r.Context().Done():
			case <-time.After(10 * time.Second):
			}
			return
		case dropPath:
			if conn, _, err := w.(http.Hijacker).Hijack(); err == nil {
				_ = conn.Close()
			}
			return
		}
		if r.URL.Path != "/version" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"major":"1","minor":"35","gitVersion":"v1.35.0"}`))
	}))
	t.Cleanup(api.Close)
	return handlerOn(t, api.URL, opts), &hits
}

// refusedAddress is a cluster address that refuses the connection. The port of a server the test has closed does not
// stay refused: the next listener on port 0, a stand-in API server the test starts after it, can get it and answer.
const refusedAddress = "http://127.0.0.1:1"

// handlerOn is a Handler on the cluster c1 whose API server is at url.
func handlerOn(t *testing.T, url string, opts k8s.ServiceOptions) *Handler {
	t.Helper()
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", url, 1)
	svc, err := k8s.NewService(context.Background(), metricsRegistry{blob: blob}, false, nil, opts)
	if err != nil {
		t.Fatal(err)
	}
	return &Handler{svc: svc, auditStore: &memAudit{}}
}

// askC1 sends one request for the cluster c1 through ClusterMiddleware to next.
func askC1(h *Handler, next http.HandlerFunc) *httptest.ResponseRecorder {
	return askC1As(h, auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}, next)
}

// askC1As is askC1 for the person p.
func askC1As(h *Handler, p auth.TokenPayload, next http.HandlerFunc) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/cluster/overview?cluster=c1", nil)
	req = req.WithContext(auth.WithPayload(req.Context(), p))
	rec := httptest.NewRecorder()
	h.ClusterMiddleware(next).ServeHTTP(rec, req)
	return rec
}

// breakerAnswers are the handlers these tests put behind ClusterMiddleware; reached counts the requests they got.
type breakerAnswers struct {
	h       *Handler
	reached int
}

// failAsTheCluster makes a call whose connection ends with no response (a POST, which client-go does not send again) and
// answers 503, as a screen of a cluster it cannot reach.
func (a *breakerAnswers) failAsTheCluster(w http.ResponseWriter, r *http.Request) {
	a.reached++
	_, _, err := a.h.svc.RawRequest(r.Context(), http.MethodPost, dropPath)
	if err == nil {
		err = errors.New("the dropped connection was answered")
	}
	response.Error(w, http.StatusServiceUnavailable, err.Error())
}

func (a *breakerAnswers) askTheCluster(w http.ResponseWriter, r *http.Request) {
	a.reached++
	if _, _, err := a.h.svc.RawRequest(r.Context(), http.MethodGet, "/version"); err != nil {
		a.h.handleError(w, err)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (a *breakerAnswers) answerFromACache(w http.ResponseWriter, r *http.Request) {
	a.reached++
	accesstrail.Cached(r.Context(), "a cache of the test")
	w.WriteHeader(http.StatusOK)
}

// openC1 opens the breaker of c1 with a failed call and checks that the next request fails fast.
func openC1(t *testing.T, a *breakerAnswers) {
	t.Helper()
	if code := askC1(a.h, a.failAsTheCluster).Code; code != http.StatusServiceUnavailable || !a.h.svc.ClusterDown("c1") {
		t.Fatalf("a failed call to the cluster: %d, open %v", code, a.h.svc.ClusterDown("c1"))
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("right after it opened: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
}

// An open cluster fails fast for MC_BREAKER_OPEN_SEC; then one request goes to the cluster while the others still fail
// fast. Its success closes the breaker, so a screen's own request brings the cluster back; its failure opens it again.
func TestAnOpenClusterIsTriedByOneRequestAfterItsPeriod(t *testing.T) {
	const period = time.Second
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}

	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	release := make(chan struct{})
	var entered atomic.Int32
	waitThenAsk := func(w http.ResponseWriter, r *http.Request) {
		entered.Add(1)
		<-release
		if _, _, err := a.h.svc.RawRequest(r.Context(), http.MethodGet, "/version"); err != nil {
			a.h.handleError(w, err)
			return
		}
		w.WriteHeader(http.StatusOK)
	}
	codes := make(chan int, 8)
	for range 8 {
		go func() { codes <- askC1(a.h, waitThenAsk).Code }()
	}
	for i := range 7 {
		select {
		case code := <-codes:
			if code != http.StatusServiceUnavailable {
				t.Errorf("a request beside the one trying the cluster: %d, want a fast 503", code)
			}
		case <-time.After(5 * time.Second):
			close(release)
			t.Fatalf("%d of 8 answered while %d requests waited at the cluster, want 7 and one", i, entered.Load())
		}
	}
	for deadline := time.Now().Add(5 * time.Second); entered.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
	}
	if n := entered.Load(); n != 1 {
		t.Errorf("%d requests reached the cluster once the period ended, want one", n)
	}
	close(release)
	if code := <-codes; code != http.StatusOK {
		t.Errorf("the request trying the cluster: %d, want its own answer", code)
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 || a.h.svc.ClusterDown("c1") {
		t.Fatalf("after the try succeeded: %d with the handler run %d times, want the breaker closed", code, a.reached)
	}

	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	a.reached = 0
	if code := askC1(a.h, a.failAsTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != 1 {
		t.Fatalf("once the period ended: %d with the handler run %d times, want the request let through", code, a.reached)
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("after the try failed: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
}

// A trial answered from a cache did not reach the cluster: the breaker stays open and the next request tries it. Only an
// answer of the API server closes it.
func TestATrialAnsweredFromACacheLeavesTheBreakerOpen(t *testing.T) {
	const period = time.Second
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	for try := 1; try <= 2; try++ {
		a.reached = 0
		rec := askC1(a.h, a.answerFromACache)
		if rec.Code != http.StatusOK || a.reached != 1 {
			t.Fatalf("try %d: %d with the handler run %d times, want the request let through", try, rec.Code, a.reached)
		}
		if !a.h.svc.ClusterDown("c1") {
			t.Fatalf("try %d: an answer from a cache closed the breaker", try)
		}
		if got := rec.Header().Get(accesstrail.HeaderRequests); got != "" {
			t.Errorf("try %d: the trial's own record went out in %s: %q", try, accesstrail.HeaderRequests, got)
		}
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 || a.h.svc.ClusterDown("c1") {
		t.Fatalf("a trial the cluster answered: %d with the handler run %d times, open %v: want it closed", code, a.reached, a.h.svc.ClusterDown("c1"))
	}
}

// MC_BREAKER_CONSECUTIVE_FAILS 0 is the breaker off: every request goes to the cluster, however many have failed.
func TestAClusterWithTheBreakerOffIsAlwaysAsked(t *testing.T) {
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{})}
	for i := range 5 {
		if code := askC1(a.h, a.failAsTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != i+1 {
			t.Fatalf("request %d: %d with the handler run %d times, want every request sent", i+1, code, a.reached)
		}
	}
	if a.h.svc.ClusterDown("c1") {
		t.Error("the breaker opened while off")
	}
}

// A trial the namespace guard refused never reached the API server: the guard's 403 is no answer of the cluster.
func TestATrialRefusedByTheNamespaceGuardLeavesTheBreakerOpen(t *testing.T) {
	const period = 500 * time.Millisecond
	h, hits := countedBreakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period, NodeShellNamespace: "kubeast-node-shell"})
	a := &breakerAnswers{h: h}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	reader := auth.TokenPayload{UserID: "u2", Email: "r@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.objects.read"}}, Roles: map[string]string{"c1": "Read"}}
	before := hits.Load()
	rec := askC1As(h, reader, func(w http.ResponseWriter, r *http.Request) {
		if _, _, err := h.svc.RawRequest(r.Context(), http.MethodGet, "/api/v1/namespaces/kubeast-node-shell/pods/p/log"); err != nil {
			h.handleError(w, err)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	if rec.Code != http.StatusForbidden || hits.Load() != before {
		t.Fatalf("the guarded read: %d with %d requests at the API server, want the guard's 403 and none", rec.Code, hits.Load()-before)
	}
	if !h.svc.ClusterDown("c1") {
		t.Fatal("the guard's refusal closed the breaker")
	}
	if code := askC1(h, a.askTheCluster).Code; code != http.StatusOK || h.svc.ClusterDown("c1") {
		t.Fatalf("the next request: %d, open %v: want it to try the cluster and close the breaker", code, h.svc.ClusterDown("c1"))
	}
}

// Open, only the trial closes the breaker: a request let in before it opened and answered after does not, whether a
// cache or the API server answered it.
func TestOnlyTheTrialClosesAnOpenBreaker(t *testing.T) {
	for name, answerLate := range map[string]func(a *breakerAnswers) http.HandlerFunc{
		"from a cache":      func(a *breakerAnswers) http.HandlerFunc { return a.answerFromACache },
		"by the API server": func(a *breakerAnswers) http.HandlerFunc { return a.askTheCluster },
	} {
		t.Run(name, func(t *testing.T) {
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Minute})}
			late := answerLate(&breakerAnswers{h: a.h})
			admitted, release, done := make(chan struct{}), make(chan struct{}), make(chan int, 1)
			go func() {
				done <- askC1(a.h, func(w http.ResponseWriter, r *http.Request) {
					close(admitted)
					<-release
					late(w, r)
				}).Code
			}()
			select {
			case <-admitted:
			case code := <-done:
				t.Fatalf("the request was not let in: %d", code)
			}
			if code := askC1(a.h, a.failAsTheCluster).Code; code != http.StatusServiceUnavailable || !a.h.svc.ClusterDown("c1") {
				t.Fatalf("the breaker did not open: %d", code)
			}
			close(release)
			if code := <-done; code != http.StatusOK {
				t.Fatalf("the request let in before: %d", code)
			}
			if !a.h.svc.ClusterDown("c1") {
				t.Error("a request that was no trial closed the open breaker")
			}
		})
	}
}

// Closed, an answer of the API server clears the failures counted, a 503 or 404 of its own too; an answer that is not
// one does not: a socket that ends without a status written (as a hijacked connection's), or an error status a proxy in
// front of the API server answered itself.
func TestAnAnswerOfTheAPIServerClearsTheCountOfAClosedBreaker(t *testing.T) {
	silent := func(*testing.T, *breakerAnswers) http.HandlerFunc { return func(http.ResponseWriter, *http.Request) {} }
	reading := func(path string, status int) func(*testing.T, *breakerAnswers) http.HandlerFunc {
		return func(t *testing.T, a *breakerAnswers) http.HandlerFunc { return a.readThenOK(t, path, status) }
	}
	for name, c := range map[string]struct {
		between  func(*testing.T, *breakerAnswers) http.HandlerFunc
		wantOpen bool
	}{
		"the API server answered":       {nil, false},
		"the API server answered 503":   {reading(downAPIPath, http.StatusServiceUnavailable), false},
		"the API server answered 404":   {reading(goneAPIPath, http.StatusNotFound), false},
		"nothing was asked":             {silent, true},
		"a proxy in front answered 502": {reading(frontDownPath, http.StatusBadGateway), true},
		"a proxy in front answered 404": {reading(frontRefusedPath, http.StatusNotFound), true},
	} {
		t.Run(name, func(t *testing.T) {
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 2, BreakerOpen: time.Minute})}
			between := a.askTheCluster
			if c.between != nil {
				between = c.between(t, a)
			}
			askC1(a.h, a.failAsTheCluster)
			if code := askC1(a.h, between).Code; code != http.StatusOK {
				t.Fatalf("the request between: %d", code)
			}
			askC1(a.h, a.failAsTheCluster)
			if a.h.svc.ClusterDown("c1") != c.wantOpen {
				t.Errorf("open %v after a failure, the request between and a failure, want %v", a.h.svc.ClusterDown("c1"), c.wantOpen)
			}
		})
	}
}

// A terminal or a followed log trying the cluster closes the breaker at the API server's first answer, not when it ends.
func TestAStreamTryingTheClusterClosesTheBreakerAtItsFirstAnswer(t *testing.T) {
	const period = 500 * time.Millisecond
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	streaming, release, done := make(chan struct{}), make(chan struct{}), make(chan int, 1)
	go func() {
		done <- askC1(a.h, func(w http.ResponseWriter, r *http.Request) {
			if _, _, err := a.h.svc.RawRequest(r.Context(), http.MethodGet, "/version"); err != nil {
				a.h.handleError(w, err)
				close(streaming)
				return
			}
			close(streaming)
			<-release
		}).Code
	}()
	select {
	case <-streaming:
	case code := <-done:
		t.Fatalf("the stream was not let through: %d", code)
	case <-time.After(5 * time.Second):
		t.Fatal("the stream did not start")
	}
	if a.h.svc.ClusterDown("c1") {
		close(release)
		t.Fatal("the breaker stayed open while the stream that the API server answered went on")
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 {
		t.Errorf("a request beside the stream: %d with the handler run %d times, want it sent", code, a.reached)
	}
	close(release)
	<-done
}

// A trial whose call to the cluster failed before an answer (no status) closes nothing, though its handler answered 200.
func TestATrialWhoseCallGotNoAnswerLeavesTheBreakerOpen(t *testing.T) {
	const period = 500 * time.Millisecond
	dead := httptest.NewServer(http.NotFoundHandler())
	url := dead.URL
	dead.Close()
	a := &breakerAnswers{h: handlerOn(t, url, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	swallowed := func(w http.ResponseWriter, r *http.Request) {
		a.reached++
		_, _, err := a.h.svc.RawRequest(r.Context(), http.MethodGet, "/version")
		if err == nil {
			t.Error("a request to a closed address was answered")
		}
		w.WriteHeader(http.StatusOK)
	}
	if code := askC1(a.h, swallowed).Code; code != http.StatusOK || a.reached != 1 {
		t.Fatalf("the trial: %d with the handler run %d times", code, a.reached)
	}
	if !a.h.svc.ClusterDown("c1") {
		t.Error("a call that got no answer closed the breaker")
	}
}

// A trial refused by the cluster's rate limit, or one whose handler panicked, gives its try back to the next request.
func TestATrialThatDidNotRunGivesItsTryBack(t *testing.T) {
	t.Run("rate limited", func(t *testing.T) {
		const period = 2 * time.Second
		a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period, RateLimitQPS: 1, RateLimitBurst: 1})}
		if code := askC1(a.h, a.failAsTheCluster).Code; code != http.StatusServiceUnavailable || !a.h.svc.ClusterDown("c1") {
			t.Fatalf("the breaker did not open: %d", code)
		}
		time.Sleep(period + 100*time.Millisecond)
		_ = a.h.svc.AllowRequest("c1") // another request took the token
		if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusTooManyRequests {
			t.Fatalf("the trial: %d, want 429", code)
		}
		time.Sleep(1100 * time.Millisecond) // the token is back, the period booked is not over
		a.reached = 0
		if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 || a.h.svc.ClusterDown("c1") {
			t.Fatalf("the next request: %d with the handler run %d times, open %v: want it to try and close", code, a.reached, a.h.svc.ClusterDown("c1"))
		}
	})
	t.Run("panicked", func(t *testing.T) {
		const period = 500 * time.Millisecond
		a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
		openC1(t, a)
		time.Sleep(period + 50*time.Millisecond)
		func() {
			defer func() { _ = recover() }()
			askC1(a.h, func(http.ResponseWriter, *http.Request) { panic("handler") })
		}()
		a.reached = 0
		if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 || a.h.svc.ClusterDown("c1") {
			t.Fatalf("the next request: %d with the handler run %d times, open %v: want it to try and close", code, a.reached, a.h.svc.ClusterDown("c1"))
		}
	})
}

// readThenOK is a screen that GETs path from the cluster, holds the status it got to want, and answers 200 whatever the
// cluster said.
func (a *breakerAnswers) readThenOK(t *testing.T, path string, want int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a.reached++
		if _, code, err := a.h.svc.RawRequest(r.Context(), http.MethodGet, path); err == nil || code != want {
			t.Errorf("%s: %d %v, want %d", path, code, err, want)
		}
		w.WriteHeader(http.StatusOK)
	}
}

// An error status the API server answered itself, with its Audit-ID (an aggregated API whose server is down, its own
// timeout, an object it does not have), says it is up: a trial it answered closes the breaker, and the next request
// is let through.
func TestAnErrorStatusOfTheAPIServerClosesATrial(t *testing.T) {
	for name, c := range map[string]struct {
		path   string
		status int
	}{
		"an aggregated API's 503": {downAPIPath, http.StatusServiceUnavailable},
		"the API server's 504":    {timeoutAPIPath, http.StatusGatewayTimeout},
		"the API server's 404":    {goneAPIPath, http.StatusNotFound},
	} {
		t.Run(name, func(t *testing.T) {
			const period = 500 * time.Millisecond
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
			openC1(t, a)
			time.Sleep(period + 50*time.Millisecond)
			a.reached = 0
			if code := askC1(a.h, a.readThenOK(t, c.path, c.status)).Code; code != http.StatusOK || a.reached != 1 {
				t.Fatalf("the trial: %d with the handler run %d times", code, a.reached)
			}
			if a.h.svc.ClusterDown("c1") {
				t.Errorf("the API server's own %d left the breaker open", c.status)
			}
			a.reached = 0
			if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 {
				t.Errorf("the next request: %d with the handler run %d times, want it let through", code, a.reached)
			}
		})
	}
}

// An error status a proxy in front of the API server answered itself counts no failure, however many come: requests
// leave it to the sweep, whose /version read so answered opens the breaker.
func TestAnErrorStatusFromInFrontOfTheAPIServerCountsNoFailure(t *testing.T) {
	for name, c := range map[string]struct {
		path   string
		status int
	}{
		"a proxy's 502": {frontDownPath, http.StatusBadGateway},
		"a proxy's 404": {frontRefusedPath, http.StatusNotFound},
	} {
		t.Run(name, func(t *testing.T) {
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 2, BreakerOpen: time.Minute})}
			for range 3 {
				askC1(a.h, a.readThenOK(t, c.path, c.status))
			}
			if a.reached != 3 || a.h.svc.ClusterDown("c1") {
				t.Errorf("three reads a proxy answered %d: the handler run %d times, open %v; want 3 and closed",
					c.status, a.reached, a.h.svc.ClusterDown("c1"))
			}
		})
	}
}

// A cluster whose API server answers is not cut off by one group or one slow screen: an aggregated API whose server is
// down (503), the API server's own timeout (504) and a screen's deadline that passed once its request was sent count no
// failure, though each screen answers 503.
func TestAClusterWhoseAPIServerAnswersIsNotCutOffByOneGroupOrOneSlowScreen(t *testing.T) {
	for name, c := range map[string]struct {
		path     string
		deadline time.Duration
	}{
		"an aggregated API answering 503":           {downAPIPath, 0},
		"the API server's 504":                      {timeoutAPIPath, 0},
		"a screen's deadline once its request went": {slowAPIPath, 200 * time.Millisecond},
	} {
		t.Run(name, func(t *testing.T) {
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 2, BreakerOpen: time.Minute})}
			for i := range 3 {
				if rec := askC1(a.h, a.read(c.path, c.deadline)); rec.Code != http.StatusServiceUnavailable {
					t.Fatalf("read %d: %d %s, want the screen's 503", i+1, rec.Code, rec.Body.String())
				}
			}
			if a.h.svc.ClusterDown("c1") {
				t.Error("the breaker of a cluster whose API server answers opened")
			}
		})
	}
}

// read is a screen that GETs path from the cluster, within deadline when one is given, and answers what handleError
// makes of a failure.
func (a *breakerAnswers) read(path string, deadline time.Duration) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a.reached++
		ctx := r.Context()
		if deadline > 0 {
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(ctx, deadline)
			defer cancel()
		}
		if _, _, err := a.h.svc.RawRequest(ctx, http.MethodGet, path); err != nil {
			a.h.handleError(w, err)
			return
		}
		w.WriteHeader(http.StatusOK)
	}
}

// A trial the cluster took and the API server answered none of holds the breaker another period, as when a proxy in
// front of an API server that is down answers an error status itself, 4xx or 5xx: the next request still fails fast.
// A trial that made no call gives its try back.
func TestATrialTheClusterTookAndDidNotAnswerHoldsThePeriod(t *testing.T) {
	for name, c := range map[string]struct {
		path     string
		deadline time.Duration
	}{
		"a proxy's 502":                    {frontDownPath, 0},
		"a proxy's 404":                    {frontRefusedPath, 0},
		"a deadline once its request went": {slowAPIPath, 200 * time.Millisecond},
	} {
		t.Run(name, func(t *testing.T) {
			const period = 500 * time.Millisecond
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
			openC1(t, a)
			time.Sleep(period + 50*time.Millisecond)
			a.reached = 0
			if code := askC1(a.h, a.read(c.path, c.deadline)).Code; code < http.StatusBadRequest || a.reached != 1 {
				t.Fatalf("the trial: %d with the handler run %d times", code, a.reached)
			}
			a.reached = 0
			if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
				t.Fatalf("right after the trial: %d with the handler run %d times, want a fast 503", code, a.reached)
			}
			time.Sleep(period + 50*time.Millisecond)
			if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 || a.h.svc.ClusterDown("c1") {
				t.Fatalf("a period after the trial: %d with the handler run %d times, open %v: want it tried and closed", code, a.reached, a.h.svc.ClusterDown("c1"))
			}
		})
	}
}

// A trial that outlasts its own booking (a proxy that answers after the open period) holds a whole period from its end:
// the very next request fails fast.
func TestATrialPastItsBookingHoldsAPeriodFromItsEnd(t *testing.T) {
	const period = 200 * time.Millisecond
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	a.reached = 0
	if code := askC1(a.h, a.read(slowAPIPath, 2*period)).Code; code != http.StatusServiceUnavailable || a.reached != 1 {
		t.Fatalf("the trial: %d with the handler run %d times", code, a.reached)
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("right after the trial: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
}

// A trial whose caller left once its headers went out (the console gives up on a request after 10 s, and the gateway
// passes that on) was a call the cluster took and did not answer: it holds the period too.
func TestATrialWhoseCallerLeftAfterItsHeadersWentHoldsThePeriod(t *testing.T) {
	const period = 500 * time.Millisecond
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	ctx, cancel := context.WithCancel(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}))
	defer cancel()
	time.AfterFunc(200*time.Millisecond, cancel) // the browser gives up
	req := httptest.NewRequest(http.MethodGet, "/api/v1/cluster/overview?cluster=c1", nil).WithContext(ctx)
	a.reached = 0
	a.h.ClusterMiddleware(a.read(slowAPIPath, 0)).ServeHTTP(httptest.NewRecorder(), req)
	if a.reached != 1 {
		t.Fatalf("the trial ran %d times", a.reached)
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("right after a trial whose caller left once the cluster had its call: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
}

// silentAddress is an https address that takes TCP connections and never answers on them: a TLS handshake to it never
// ends, as with a cluster cut off behind a load balancer that still accepts.
func silentAddress(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var held []net.Conn
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			held = append(held, c)
			mu.Unlock()
		}
	}()
	t.Cleanup(func() {
		_ = ln.Close()
		mu.Lock()
		defer mu.Unlock()
		for _, c := range held {
			_ = c.Close()
		}
	})
	return "https://" + ln.Addr().String()
}

// askC1LeavingAfter is askC1 from a caller who gives up after d, as a browser does.
func askC1LeavingAfter(h *Handler, d time.Duration, next http.HandlerFunc) {
	ctx, cancel := context.WithCancel(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}))
	defer cancel()
	time.AfterFunc(d, cancel)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/cluster/overview?cluster=c1", nil).WithContext(ctx)
	h.ClusterMiddleware(next).ServeHTTP(httptest.NewRecorder(), req)
}

// A trial whose call began and was still connecting when its caller left (a TLS handshake that does not end, a caller
// who gives up before a dial would) keeps the period booked from its start: the next request fails fast, and one
// request tries the cluster once that period ends.
func TestATrialWhoseCallerLeftBeforeItsCallWentOutKeepsItsBooking(t *testing.T) {
	const period = time.Second
	a := &breakerAnswers{h: handlerOn(t, silentAddress(t), k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	out := logTo(t, slog.LevelInfo)
	a.h.svc.MarkClusterDown("c1")
	time.Sleep(period + 50*time.Millisecond)
	start := time.Now()
	askC1LeavingAfter(a.h, 600*time.Millisecond, a.read("/api/v1/pods", 0))
	ended := time.Now()
	if a.reached != 1 {
		t.Fatalf("the trial ran %d times", a.reached)
	}
	if got := trialEnds(t, out.String()); got != "INFO began" {
		t.Errorf("the trial's log lines: %q, want one Info line that it began", got)
	}
	a.reached = 0
	if code := askC1(a.h, a.read("/api/v1/pods", 100*time.Millisecond)).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("right after a trial whose call began: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
	time.Sleep(time.Until(start.Add(period + 250*time.Millisecond)))
	if !time.Now().Before(ended.Add(period)) {
		t.Fatalf("the check came a period after the trial's end, so it cannot tell its start from its end")
	}
	if code := askC1(a.h, a.read("/api/v1/pods", 100*time.Millisecond)).Code; code != http.StatusServiceUnavailable || a.reached != 1 {
		t.Fatalf("a period after the trial's start: %d with the handler run %d times, want one request let through", code, a.reached)
	}
}

// A trial whose caller left before it began any call to the cluster gives its try back, as before: the next request
// tries the cluster at once.
func TestATrialWhoseCallerLeftBeforeAnyCallGivesItsTryBack(t *testing.T) {
	const period = 500 * time.Millisecond
	a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
	openC1(t, a)
	time.Sleep(period + 50*time.Millisecond)
	a.reached = 0
	askC1LeavingAfter(a.h, 100*time.Millisecond, func(w http.ResponseWriter, r *http.Request) {
		a.reached++
		<-r.Context().Done() // the caller left before the screen asked the cluster anything
		_, _, _ = a.h.svc.RawRequest(r.Context(), http.MethodGet, "/version")
	})
	if a.reached != 1 {
		t.Fatalf("the trial ran %d times", a.reached)
	}
	a.reached = 0
	if code := askC1(a.h, a.askTheCluster).Code; code != http.StatusOK || a.reached != 1 || a.h.svc.ClusterDown("c1") {
		t.Fatalf("the next request: %d with the handler run %d times, open %v: want it to try the cluster at once and close", code, a.reached, a.h.svc.ClusterDown("c1"))
	}
}

// Closed, a request whose caller left while its call was still connecting counts nothing, however many there are.
func TestACallerLeavingBeforeItsHeadersCountsNothingOnAClosedBreaker(t *testing.T) {
	a := &breakerAnswers{h: handlerOn(t, silentAddress(t), k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Minute})}
	for i := range 2 {
		askC1LeavingAfter(a.h, 100*time.Millisecond, a.read("/api/v1/pods", 0))
		if a.reached != i+1 || a.h.svc.ClusterDown("c1") {
			t.Fatalf("request %d: the handler ran %d times, open %v; want it run and the breaker closed", i+1, a.reached, a.h.svc.ClusterDown("c1"))
		}
	}
}

// A trial stuck before its headers went out (a TLS handshake that does not end) ends at MC_CLUSTER_HEADER_WAIT_SEC,
// before its screen's own limit, as a request that could not reach the cluster: the breaker opens again for a period
// from its end, so the next request fails fast and one tries once that period ends.
func TestATrialStuckBeforeItsHeadersEndsAtTheWaitAndHoldsThePeriod(t *testing.T) {
	const period, wait = 500 * time.Millisecond, 200 * time.Millisecond
	a := &breakerAnswers{h: handlerOn(t, silentAddress(t), k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period, ClusterHeaderWait: wait})}
	a.h.svc.MarkClusterDown("c1")
	time.Sleep(period + 50*time.Millisecond)
	start := time.Now()
	if code := askC1(a.h, a.read("/api/v1/pods", 5*time.Second)).Code; code != http.StatusServiceUnavailable || a.reached != 1 {
		t.Fatalf("the trial: %d with the handler run %d times, want the wait's 503", code, a.reached)
	}
	if took := time.Since(start); took > wait+time.Second {
		t.Fatalf("the trial took %s, want it ended at the wait of %s", took, wait)
	}
	a.reached = 0
	if code := askC1(a.h, a.read("/api/v1/pods", 5*time.Second)).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("right after the trial: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
	time.Sleep(period + 50*time.Millisecond)
	if code := askC1(a.h, a.read("/api/v1/pods", 5*time.Second)).Code; code != http.StatusServiceUnavailable || a.reached != 1 {
		t.Fatalf("a period after the trial's end: %d with the handler run %d times, want one request let through", code, a.reached)
	}
}

// Closed, requests whose calls the wait ended before their headers went out count as requests that could not reach the
// cluster, though each screen would have waited longer: MC_BREAKER_CONSECUTIVE_FAILS of them open the breaker.
func TestCallsEndedByTheWaitBeforeTheirHeadersOpenTheBreaker(t *testing.T) {
	const wait = 100 * time.Millisecond
	a := &breakerAnswers{h: handlerOn(t, silentAddress(t), k8s.ServiceOptions{BreakerFails: 3, BreakerOpen: time.Minute, ClusterHeaderWait: wait})}
	for i := range 3 {
		if a.h.svc.ClusterDown("c1") {
			t.Fatalf("open after %d requests, want three", i)
		}
		start := time.Now()
		askC1(a.h, a.read("/api/v1/pods", 5*time.Second))
		if took := time.Since(start); took > wait+time.Second {
			t.Fatalf("request %d took %s, want it ended at the wait of %s", i+1, took, wait)
		}
	}
	if !a.h.svc.ClusterDown("c1") {
		t.Error("three requests the wait ended while connecting did not open the breaker")
	}
}

// A trial that waited on an access check another caller asked, until that check's wait for the cluster ran out, began
// no call of its own and keeps the period booked from its start: the next request fails fast.
func TestATrialThatWaitedOutAnothersCheckKeepsItsBooking(t *testing.T) {
	const period, wait = 2500 * time.Millisecond, 700 * time.Millisecond
	var checks atomic.Int32
	silent := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
			checks.Add(1)
		}
		_, _ = io.Copy(io.Discard, r.Body) // the server sees the client go once the body is read
		select {
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
		}
	}))
	t.Cleanup(silent.Close)
	a := &breakerAnswers{h: handlerOn(t, silent.URL, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period, ClusterHeaderWait: wait})}
	out := logTo(t, slog.LevelInfo)
	a.h.svc.MarkClusterDown("c1")
	time.Sleep(period + 50*time.Millisecond)

	// two callers the breaker does not hold (a socket opened before): one check under way, one that asks after it
	person := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}})
	asking, stop := context.WithCancel(cluster.WithID(person, "c1"))
	var others sync.WaitGroup
	defer others.Wait()
	defer stop()
	ask := func() {
		others.Add(1)
		go func() {
			defer others.Done()
			_, _, _ = a.h.svc.GetEvents(asking, "a", "", "", 10)
		}()
	}
	ask()
	for deadline := time.Now().Add(5 * time.Second); checks.Load() != 1; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the first check never went out")
		}
	}
	ask()
	waitsForAnothersRead(t, 1)

	start := time.Now()
	code := askC1(a.h, func(w http.ResponseWriter, r *http.Request) {
		a.reached++
		if _, _, err := a.h.svc.GetEvents(r.Context(), "a", "", "", 10); err != nil {
			a.h.handleError(w, err)
		}
	}).Code
	if code != http.StatusServiceUnavailable || a.reached != 1 {
		t.Fatalf("the trial: %d with the handler run %d times, want the wait's 503", code, a.reached)
	}
	if took := time.Since(start); took > period-300*time.Millisecond {
		t.Fatalf("the trial took %s: its booking of %s ends too soon to tell", took, period)
	}
	if n := checks.Load(); n != 2 {
		t.Fatalf("%d checks asked, want the two of the others: the trial waited on the second", n)
	}
	if got := trialEnds(t, out.String()); got != "INFO began" {
		t.Errorf("the trial's log lines: %q, want one Info line that it kept its period", got)
	}
	a.reached = 0
	if code := askC1(a.h, a.read("/api/v1/pods", 100*time.Millisecond)).Code; code != http.StatusServiceUnavailable || a.reached != 0 {
		t.Fatalf("right after a trial that waited another's check out: %d with the handler run %d times, want a fast 503", code, a.reached)
	}
}

// A trial that waited on an access check which was not sent, as the request it would go for had waited an earlier read
// out, has its own read sent: the cluster that answers it closes the breaker.
func TestATrialThatWaitedOnACheckNotSentTriesTheCluster(t *testing.T) {
	const period, wait = time.Second, 1500 * time.Millisecond
	var checks atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		check := strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews")
		if r.URL.Path == slowAPIPath || (check && checks.Add(1) == 1) {
			select {
			case <-r.Context().Done():
			case <-time.After(10 * time.Second):
			}
			return
		}
		w.Header().Set(accesstrail.HeaderAuditID, "stand-in")
		w.Header().Set("Content-Type", "application/json")
		if check {
			_, _ = w.Write([]byte(`{"kind":"SelfSubjectAccessReview","apiVersion":"authorization.k8s.io/v1","status":{"allowed":false}}`))
			return
		}
		_, _ = w.Write([]byte(`{"kind":"EventList","apiVersion":"v1","items":[]}`))
	}))
	t.Cleanup(api.Close)
	a := &breakerAnswers{h: handlerOn(t, api.URL, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period, ClusterHeaderWait: wait})}
	events := func(w http.ResponseWriter, r *http.Request) {
		a.reached++
		if _, _, err := a.h.svc.GetEvents(r.Context(), "a", "", "", 10); err != nil {
			a.h.handleError(w, err)
			return
		}
		w.WriteHeader(http.StatusOK)
	}
	// a request of before whose first read ran out its wait, and which asks again once told
	waitedOut, again := make(chan struct{}), make(chan struct{})
	var others sync.WaitGroup
	defer others.Wait()
	others.Add(1)
	go func() {
		defer others.Done()
		askC1(a.h, func(_ http.ResponseWriter, r *http.Request) {
			_, _, _ = a.h.svc.RawRequest(r.Context(), http.MethodGet, slowAPIPath)
			close(waitedOut)
			<-again
			_, _, _ = a.h.svc.GetEvents(r.Context(), "a", "", "", 10)
		})
	}()
	<-waitedOut
	a.h.svc.MarkClusterDown("c1")
	time.Sleep(period + 50*time.Millisecond)

	// the check under way, whose caller leaves; the one after it is the held request's, and the trial waits on that
	person := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}})
	first, leave := context.WithCancel(cluster.WithID(person, "c1"))
	defer leave()
	others.Add(1)
	go func() {
		defer others.Done()
		_, _, _ = a.h.svc.GetEvents(first, "a", "", "", 10)
	}()
	for deadline := time.Now().Add(5 * time.Second); checks.Load() != 1; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the first check never went out")
		}
	}
	close(again)
	waitsForAnothersRead(t, 1) // the held request
	trial := make(chan int, 1)
	go func() { trial <- askC1(a.h, events).Code }()
	waitsForAnothersRead(t, 2) // and the trial
	leave()
	if code := <-trial; code != http.StatusOK || a.reached != 1 {
		t.Fatalf("the trial: %d with the handler run %d times, want its own read answered", code, a.reached)
	}
	if n := checks.Load(); n != 1 {
		t.Errorf("%d checks went out, want the first only: the trial waited on one not sent", n)
	}
	if a.h.svc.ClusterDown("c1") {
		t.Error("the breaker is open after the cluster answered its trial")
	}
}

// waitsForAnothersRead waits until n callers wait on a read another caller started (flight.Group), the innermost call of
// their goroutines.
func waitsForAnothersRead(t *testing.T, n int) {
	t.Helper()
	waiting := func() int {
		buf := make([]byte, 1<<20)
		for size := runtime.Stack(buf, true); ; size = runtime.Stack(buf, true) {
			if size < len(buf) {
				buf = buf[:size]
				break
			}
			buf = make([]byte, 2*len(buf))
		}
		count := 0
		for _, g := range strings.Split(string(buf), "\n\n") {
			if _, calls, ok := strings.Cut(g, "\n"); ok && strings.HasPrefix(calls, flightCall) {
				count++
			}
		}
		return count
	}
	for deadline := time.Now().Add(5 * time.Second); waiting() != n; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("%d callers wait on another's read, want %d", waiting(), n)
		}
	}
}

// flightCall is how a goroutine waiting in flight.Group's DoOr begins in a stack dump.
const flightCall = "github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight.(*Group[...]).DoOr("

// lockedLog is a log destination that the service's goroutines and the test can use at once.
type lockedLog struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedLog) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// logTo sends the default logger to a lockedLog at level until t ends.
func logTo(t *testing.T, level slog.Level) *lockedLog {
	t.Helper()
	out := &lockedLog{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: level})))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return out
}

// trialLine is a trial's log line with no keys but time, level, msg, cluster, end and took.
var trialLine = regexp.MustCompile(`^time=\S+ level=(INFO|DEBUG) msg="cluster breaker: trial ended" cluster=c1 end=(\w+) took=\S+$`)

// trialEnds gives the level and end of each trial line in out, in order, and fails t on a trial line with other keys.
func trialEnds(t *testing.T, out string) string {
	t.Helper()
	var ends []string
	for _, line := range strings.Split(out, "\n") {
		if !strings.Contains(line, "trial ended") {
			continue
		}
		m := trialLine.FindStringSubmatch(line)
		if m == nil {
			t.Fatalf("a trial line with other keys than time, level, msg, cluster=c1, end and took: %s", line)
		}
		ends = append(ends, m[1]+" "+m[2])
	}
	return strings.Join(ends, ", ")
}

// Each trial of an open breaker writes one line saying how it ended, with its cluster and how long it took and nothing
// of its caller; a trial that gave its try back within giveBackInfoAfter (a cached answer) writes it at Debug, and a
// request that is no trial writes none.
func TestEachTrialLogsHowItEnded(t *testing.T) {
	for _, c := range []struct {
		name      string
		level     slog.Level
		infoAfter time.Duration
		want      string
	}{
		{"at Info", slog.LevelInfo, time.Second, "INFO answered"},
		{"at Debug", slog.LevelDebug, time.Second, "DEBUG gave_back, INFO answered"},
		{"a try given back after giveBackInfoAfter", slog.LevelInfo, 0, "INFO gave_back, INFO answered"},
	} {
		t.Run(c.name, func(t *testing.T) {
			out := logTo(t, c.level)
			prevAfter := giveBackInfoAfter
			giveBackInfoAfter = c.infoAfter
			t.Cleanup(func() { giveBackInfoAfter = prevAfter })
			const period = 500 * time.Millisecond
			a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
			openC1(t, a)
			time.Sleep(period + 50*time.Millisecond)
			askC1(a.h, a.answerFromACache)
			askC1(a.h, a.askTheCluster)
			askC1(a.h, a.askTheCluster)
			if got := trialEnds(t, out.String()); got != c.want {
				t.Fatalf("trial lines %q, want %q (the cached answer, the trial the cluster answered, then no trial):\n%s", got, c.want, out.String())
			}
		})
	}
}

// A request's record is of its own cluster: calls to another (a live list socket opened on c1 subscribing to c2) neither
// mark c1 down nor answer its trial.
func TestACallToAnotherClusterCountsForNeither(t *testing.T) {
	askC2 := func(a *breakerAnswers) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			a.reached++
			_, _, _ = a.h.svc.RawRequest(cluster.WithID(r.Context(), "c2"), http.MethodGet, "/version")
			w.WriteHeader(http.StatusOK)
		}
	}
	t.Run("refused", func(t *testing.T) {
		a := &breakerAnswers{h: handlerOn(t, refusedAddress, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Minute})}
		if code := askC1(a.h, askC2(a)).Code; code != http.StatusOK || a.reached != 1 {
			t.Fatalf("the request: %d with the handler run %d times", code, a.reached)
		}
		if a.h.svc.ClusterDown("c1") {
			t.Error("a refused call to c2 marked c1 down")
		}
	})
	t.Run("answered", func(t *testing.T) {
		const period = 500 * time.Millisecond
		a := &breakerAnswers{h: breakerHandler(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: period})}
		openC1(t, a)
		time.Sleep(period + 50*time.Millisecond)
		askC1(a.h, askC2(a))
		if !a.h.svc.ClusterDown("c1") {
			t.Error("c2's answer closed c1's breaker")
		}
	})
}

// A read several requests share counts once for each run: the request that found none under way reads for itself, and
// those that came meanwhile wait on one more read, which counts for the first of them. Three such requests to a cluster
// that refuses count two failures, where each waiting request counted one before.
func TestASharedReadOfAClusterItCannotReachCountsOncePerRun(t *testing.T) {
	for name, c := range map[string]struct {
		fails    int
		wantOpen bool
	}{
		"two failures do not reach three": {3, false},
		"two failures reach two":          {2, true},
	} {
		t.Run(name, func(t *testing.T) {
			h := handlerOn(t, refusedAddress, k8s.ServiceOptions{BreakerFails: c.fails, BreakerOpen: time.Minute})
			release := make(chan struct{})
			var runs atomic.Int32
			read := h.Shared(func(w http.ResponseWriter, r *http.Request) {
				if runs.Add(1) == 1 {
					<-release
				}
				if _, _, err := h.svc.RawRequest(r.Context(), http.MethodGet, "/version"); err != nil {
					h.handleError(w, err)
					return
				}
				w.WriteHeader(http.StatusOK)
			})
			var wg sync.WaitGroup
			ask := func() {
				wg.Add(1)
				go func() {
					defer wg.Done()
					askC1(h, read)
				}()
			}
			ask()
			for deadline := time.Now().Add(5 * time.Second); runs.Load() == 0 && time.Now().Before(deadline); {
				time.Sleep(5 * time.Millisecond)
			}
			ask()
			ask()
			time.Sleep(300 * time.Millisecond) // the two wait on the read under way
			close(release)
			wg.Wait()
			if n := runs.Load(); n != 2 {
				t.Fatalf("%d runs of the read, want the first request's own and one for the two after it", n)
			}
			if h.svc.ClusterDown("c1") != c.wantOpen {
				t.Errorf("open %v after three requests sharing two reads, want %v", h.svc.ClusterDown("c1"), c.wantOpen)
			}
		})
	}
}
