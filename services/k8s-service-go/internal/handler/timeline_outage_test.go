package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/prometheus/client_golang/prometheus"
	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// outageCluster is a Handler on a cluster whose events take two pages, so they are followed, behind the middleware a
// request of it goes through; requests counts what the cluster was asked.
type outageCluster struct {
	h        *Handler
	router   http.Handler
	requests atomic.Int32
	down     atomic.Bool // every new request's connection is dropped; the watches open stay
}

func newOutageCluster(t *testing.T, opts k8s.ServiceOptions) *outageCluster {
	t.Helper()
	c := &outageCluster{}
	over := make(chan struct{})
	event := func(ns string) string {
		return `{"metadata":{"name":"e-` + ns + `","namespace":"` + ns + `"},"type":"Normal","lastTimestamp":"` +
			time.Now().UTC().Format(time.RFC3339) + `","involvedObject":{"kind":"Pod","name":"p","namespace":"` + ns + `"}}`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.requests.Add(1)
		if c.down.Load() {
			panic(http.ErrAbortHandler)
		}
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
			body, _ := io.ReadAll(r.Body)
			review := &authorizationv1.SelfSubjectAccessReview{}
			if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil {
				http.Error(w, "unreadable review", http.StatusBadRequest)
				return
			}
			review.APIVersion, review.Kind, review.Status.Allowed = "authorization.k8s.io/v1", "SelfSubjectAccessReview", true
			_ = json.NewEncoder(w).Encode(review)
			return
		}
		if r.URL.Query().Get("watch") == "true" {
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-over:
			}
			return
		}
		resource := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		if resource != "events" {
			_, _ = io.WriteString(w, `{"apiVersion":"apps/v1","kind":"`+listKinds[resource]+`","metadata":{},"items":[]}`)
			return
		}
		next, ns := `,"continue":"2"`, "a"
		if r.URL.Query().Get("continue") != "" {
			next, ns = "", "b"
		}
		_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"EventList","metadata":{"resourceVersion":"1"`+next+`},"items":[`+event(ns)+`]}`)
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(over) })
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	opts.Impersonation = true
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, cache.New("", 0, 0, ""), opts)
	if err != nil {
		t.Fatal(err)
	}
	c.h = &Handler{svc: svc, auditStore: &memAudit{}}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(c.h.ClusterMiddleware)
		r.Use(c.h.ReadGateMiddleware)
		r.Use(c.h.NamespaceScopeMiddleware)
		r.Get("/api/v1/timeline", c.h.GetClusterTimeline)
		r.Get("/api/v1/namespaces/{namespace}/timeline", c.h.GetNamespaceTimeline)
		r.Get("/api/v1/namespaces/{namespace}/timeline/{kind}/{name}", c.h.GetResourceTimeline)
		r.Get("/api/v1/timeline/changes", c.h.GetClusterTimeline)
		r.Get("/api/v1/pods", c.h.GetClusterTimeline)
	})
	c.router = r
	return c
}

func (c *outageCluster) ask(p auth.TokenPayload, path string) (int, string) {
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	req := httptest.NewRequest(http.MethodGet, path+sep+"cluster=c", nil)
	rec := httptest.NewRecorder()
	c.router.ServeHTTP(rec, req.WithContext(auth.WithPayload(req.Context(), p)))
	return rec.Code, rec.Body.String()
}

func reader(n string, namespaces ...string) auth.TokenPayload {
	p := person(n, namespaces...)
	p.Perms = auth.PermissionMatrix{"c": {"*"}}
	return p
}

func TestTheTimelineOfAClusterMarkedUnreachableIsAnsweredFromMemory(t *testing.T) {
	c := newOutageCluster(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Hour})
	all, two := reader("all"), reader("two", "a", "b")
	paths := []string{"/api/v1/timeline", "/api/v1/namespaces/a/timeline"}
	for _, path := range paths {
		if code, body := c.ask(all, path); code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, code, body)
		}
	}
	if code, body := c.ask(two, "/api/v1/timeline"); code != http.StatusOK {
		t.Fatalf("two namespaces: %d %s", code, body)
	}
	// with the breaker closed, what is held is not what is answered
	if code, body := c.ask(all, paths[0]); code != http.StatusOK || strings.Contains(body, `"cluster_unreachable"`) { // read_at: a stored answer says when it was read
		t.Errorf("breaker closed: %d %s", code, body)
	}
	c.h.svc.MarkClusterDown("c")
	if !c.h.svc.ClusterDown("c") {
		t.Fatal("the breaker did not open")
	}
	was := c.requests.Load()
	for _, path := range paths {
		for range 50 {
			code, body := c.ask(all, path+"?late_ok=true&with_ended=true")
			if code != http.StatusOK || !strings.Contains(body, `"cluster_unreachable":true`) || !strings.Contains(body, `"read_at"`) || !strings.Contains(body, `"namespace":"a"`) {
				t.Fatalf("%s: %d %s", path, code, body)
			}
		}
	}
	if code, body := c.ask(two, "/api/v1/timeline"); code != http.StatusOK || !strings.Contains(body, `"cluster_unreachable":true`) {
		t.Errorf("two namespaces: %d %s", code, body)
	}
	if n := c.requests.Load() - was; n != 0 {
		t.Errorf("%d requests of the cluster", n)
	}
	// everyone else, and every other request, gets what every screen gets
	for _, ask := range []struct {
		p    auth.TokenPayload
		path string
	}{
		{reader("never"), "/api/v1/timeline"},
		{reader("two", "a", "b", "z"), "/api/v1/timeline"},
		{all, "/api/v1/timeline?shared=true"},
		{all, "/api/v1/namespaces/a/timeline/Deployment/d"},
		{all, "/api/v1/timeline/changes"},
		{all, "/api/v1/pods"},
	} {
		if code, body := c.ask(ask.p, ask.path); code != http.StatusServiceUnavailable || strings.Contains(body, `"namespace":"a"`) {
			t.Errorf("%s %v: %d %s", ask.path, ask.p.Namespaces, code, body)
		}
	}
	if code, body := c.ask(two, "/api/v1/namespaces/z/timeline"); strings.Contains(body, `"namespace":"a"`) || code == http.StatusOK {
		t.Errorf("outside the grant: %d %s", code, body)
	}
}

func refusals(t *testing.T, svc *k8s.Service) float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(k8s.BreakerCollectors(svc)...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range families {
		if f.GetName() == "kubeast_k8s_cluster_breaker_refusals_total" {
			return f.GetMetric()[0].GetCounter().GetValue()
		}
	}
	t.Fatal("no refusals counter")
	return 0
}

// The breaker opened by the cluster's own failures: the Timeline is the last list with when it was read, not a 503, and
// only the askers answered 503 are counted as refused.
func TestATimelineOfAClusterThatStoppedAnsweringIsNotA503(t *testing.T) {
	c := newOutageCluster(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Hour})
	all := reader("all")
	if code, body := c.ask(all, "/api/v1/timeline"); code != http.StatusOK {
		t.Fatalf("%d %s", code, body)
	}
	c.down.Store(true)
	for i := 0; i < 5 && !c.h.svc.ClusterDown("c"); i++ {
		c.ask(reader("new"), "/api/v1/timeline")
	}
	if !c.h.svc.ClusterDown("c") {
		t.Fatal("the failures did not open the breaker")
	}
	was := refusals(t, c.h.svc)
	for range 10 {
		code, body := c.ask(all, "/api/v1/timeline?late_ok=true")
		if code != http.StatusOK || !strings.Contains(body, `"cluster_unreachable":true`) || !strings.Contains(body, `"read_at"`) || !strings.Contains(body, `"namespace":"a"`) {
			t.Fatalf("%d %s", code, body)
		}
	}
	if n := refusals(t, c.h.svc) - was; n != 0 {
		t.Errorf("%v refusals counted for answers from memory", n)
	}
	if code, body := c.ask(reader("new"), "/api/v1/timeline"); code != http.StatusServiceUnavailable {
		t.Fatalf("%d %s", code, body)
	}
	if n := refusals(t, c.h.svc) - was; n != 1 {
		t.Errorf("%v refusals counted for one 503", n)
	}
}

// With the follow off nothing is answered from memory.
func TestNoTimelineFromMemoryWithTheFollowOff(t *testing.T) {
	c := newOutageCluster(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Hour, NoTimelineFollow: true})
	if code, body := c.ask(reader("all"), "/api/v1/timeline"); code != http.StatusOK {
		t.Fatalf("%d %s", code, body)
	}
	c.h.svc.MarkClusterDown("c")
	if code, body := c.ask(reader("all"), "/api/v1/timeline"); code != http.StatusServiceUnavailable {
		t.Errorf("%d %s", code, body)
	}
}

// Who is not answered from memory still tries the cluster once the breaker's time is over, and its success closes it.
func TestAnUnrememberedAskerStillTriesAnOpenBreaker(t *testing.T) {
	c := newOutageCluster(t, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: 50 * time.Millisecond})
	if code, body := c.ask(reader("all"), "/api/v1/timeline"); code != http.StatusOK {
		t.Fatalf("%d %s", code, body)
	}
	c.h.svc.MarkClusterDown("c")
	time.Sleep(80 * time.Millisecond)
	was := c.requests.Load()
	if code, body := c.ask(reader("new"), "/api/v1/timeline"); code != http.StatusOK || c.requests.Load() == was || c.h.svc.ClusterDown("c") {
		t.Errorf("%d %s, open %v", code, body, c.h.svc.ClusterDown("c"))
	}
}
