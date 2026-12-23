package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// rbacAPI holds both the reviews and the lists of a person to may, and marks each event it gives with mark.
type rbacAPI struct {
	may         func(user, resource string) bool
	fail        func(resource string) bool // a list nobody can read
	gate        func(user, resource string)
	reviewDelay time.Duration
	lists       atomic.Int32
	asking      atomic.Int32
	askingMost  atomic.Int32
	mark        atomic.Value
}

func (a *rbacAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
		now := a.asking.Add(1)
		for most := a.askingMost.Load(); now > most && !a.askingMost.CompareAndSwap(most, now); most = a.askingMost.Load() {
		}
		time.Sleep(a.reviewDelay)
		defer a.asking.Add(-1)
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		review.Status.Allowed = user == "" || user == "kubeast:cache" || a.may(user, review.Spec.ResourceAttributes.Resource)
		_ = json.NewEncoder(w).Encode(review)
		return
	}
	a.lists.Add(1)
	resource := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	if a.gate != nil {
		a.gate(user, resource)
	}
	if (user != "" && user != "kubeast:cache" && !a.may(user, resource)) || (a.fail != nil && a.fail(resource)) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"no"}`)
		return
	}
	group := "v1"
	if rest, ok := strings.CutPrefix(r.URL.Path, "/apis/"); ok {
		p := strings.SplitN(rest, "/", 3)
		group = p[0] + "/" + p[1]
	}
	items := ""
	mark, _ := a.mark.Load().(string)
	if resource == "events" {
		now := time.Now().UTC().Format(time.RFC3339)
		items = `{"metadata":{"name":"e","namespace":"x"},"type":"Warning","reason":"Seen","message":"EVENT-` + mark + `","involvedObject":{"kind":"Pod","namespace":"x","name":"p"},"firstTimestamp":"` + now + `","lastTimestamp":"` + now + `","count":1}`
	}
	_, _ = io.WriteString(w, `{"apiVersion":"`+group+`","kind":"`+listKinds[resource]+`","metadata":{"resourceVersion":"1"},"items":[`+items+`]}`)
}

func rbacHandler(t *testing.T, api *rbacAPI) *Handler {
	t.Helper()
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	h.cfg.IssuesEventWindowMinutes = 60
	return h
}

var kindsOf = map[string][]string{
	"the issues panel":          {"nodes", "pods", "events", "persistentvolumeclaims", "deployments", "statefulsets", "daemonsets", "jobs", "cronjobs", "horizontalpodautoscalers"},
	"the annotations' timeline": {"events", "deployments", "replicasets", "controllerrevisions", "statefulsets", "daemonsets"},
}

// Each kind the answer is made from, refused in turn: the one refused it is never given the answer another read.
func TestEveryKindOfASharedReadIsAskedAsThePerson(t *testing.T) {
	for _, route := range sharedRoutes {
		for _, kind := range kindsOf[route.name] {
			t.Run(route.name+"/"+kind, func(t *testing.T) {
				api := &rbacAPI{may: func(user, resource string) bool { return user != "b@example.com" || resource != kind }}
				h := rbacHandler(t, api)
				api.mark.Store("A")
				askAs(route.serve(h), route.path, person("a"))
				before := api.lists.Load()
				api.mark.Store("B")
				rec := askAs(route.serve(h), route.path, person("b"))
				if strings.Contains(rec.Body.String(), "EVENT-A") || api.lists.Load() == before {
					t.Fatalf("b, refused %s, was given a's answer: %s", kind, rec.Body)
				}
			})
		}
	}
}

// A's read is under way when B, who may not read events, and C, who may, ask; also when A leaves before it ends.
func TestPeopleOfDifferentRightsAskingAtTheSameMoment(t *testing.T) {
	for _, route := range sharedRoutes {
		for _, leaves := range []bool{false, true} {
			t.Run(route.name, func(t *testing.T) {
				release, started := make(chan struct{}), make(chan struct{})
				var held atomic.Bool
				api := &rbacAPI{may: func(user, resource string) bool { return user != "b@example.com" || resource != "events" }}
				api.gate = func(user, resource string) {
					if resource == "events" && (user == "a@example.com" || user == "kubeast:cache") && held.CompareAndSwap(false, true) {
						close(started)
						<-release
					}
				}
				api.mark.Store("A")
				h := rbacHandler(t, api)
				actx, cancel := context.WithCancel(context.Background())
				defer cancel()
				type got struct{ who, body string }
				out := make(chan got, 3)
				var wg sync.WaitGroup
				ask := func(who string, ctx context.Context) {
					wg.Add(1)
					go func() {
						defer wg.Done()
						req := httptest.NewRequest(http.MethodGet, route.path, nil)
						req = req.WithContext(cluster.WithID(auth.WithPayload(ctx, person(who)), "c"))
						rec := httptest.NewRecorder()
						route.serve(h)(rec, req)
						out <- got{who, rec.Body.String()}
					}()
				}
				ask("a", actx)
				<-started
				ask("b", context.Background())
				ask("c", context.Background())
				time.Sleep(200 * time.Millisecond)
				if leaves {
					cancel()
					time.Sleep(50 * time.Millisecond)
				}
				close(release)
				wg.Wait()
				for range 3 {
					g := <-out
					has := strings.Contains(g.body, "EVENT-A")
					if g.who == "b" && has {
						t.Errorf("b was given the events: %s", g.body)
					}
					if g.who == "c" && !has {
						t.Errorf("c was not answered: %s", g.body)
					}
				}
			})
		}
	}
}

// A list nobody could read: the answer is not whole, so it is neither kept nor given on.
func TestAPartialAnswerIsNotKept(t *testing.T) {
	for _, c := range []struct {
		route int
		kind  string
	}{{0, "persistentvolumeclaims"}, {0, "nodes"}, {1, "replicasets"}} {
		route := sharedRoutes[c.route]
		t.Run(route.name+"/"+c.kind, func(t *testing.T) {
			var bad atomic.Bool
			bad.Store(true)
			api := &rbacAPI{may: func(string, string) bool { return true }, fail: func(r string) bool { return bad.Load() && r == c.kind }}
			h := rbacHandler(t, api)
			first := askAs(route.serve(h), route.path, person("a")).Body.String()
			bad.Store(false)
			second := askAs(route.serve(h), route.path, person("b")).Body.String()
			if !strings.Contains(first, "Collector") && !strings.Contains(first, "rollouts_error") {
				t.Fatalf("the first answer does not say what it could not read: %s", first)
			}
			if strings.Contains(second, "Collector") || strings.Contains(second, "rollouts_error") {
				t.Fatalf("the partial answer was given to the next person: %s", second)
			}
		})
	}
}

func TestTwoClustersNeverTradeASharedAnswer(t *testing.T) {
	for _, route := range sharedRoutes {
		api := &rbacAPI{may: func(string, string) bool { return true }}
		h := rbacHandler(t, api)
		ask := func(id string) string {
			req := httptest.NewRequest(http.MethodGet, route.path, nil)
			req = req.WithContext(cluster.WithID(auth.WithPayload(req.Context(), person("a")), cluster.ID(id)))
			rec := httptest.NewRecorder()
			route.serve(h)(rec, req)
			return rec.Body.String()
		}
		api.mark.Store("C1")
		ask("c1")
		api.mark.Store("C2")
		if got := ask("c2"); strings.Contains(got, "EVENT-C1") || !strings.Contains(got, "EVENT-C2") {
			t.Fatalf("%s: c2 was answered %s", route.name, got)
		}
	}
}

func TestTheAccessReviewsOfASharedReadGoSideBySide(t *testing.T) {
	api := &rbacAPI{may: func(string, string) bool { return true }, reviewDelay: 50 * time.Millisecond}
	h := rbacHandler(t, api)
	askAs(h.GetClusterIssues, sharedRoutes[0].path, person("a"))
	if most := api.askingMost.Load(); most < 2 || most > accessAtOnce {
		t.Fatalf("at most %d reviews at once, want 2 to %d", most, accessAtOnce)
	}
}

// Two reads that differ in one thing they ask never trade an answer: each part of the key is needed.
func TestSharedReadsThatAskDifferentThingsNeverTradeAnAnswer(t *testing.T) {
	const issues, timeline = "/api/v1/issues?shared=true", "/api/v1/timeline?shared=true&hours=2&limit=500"
	for _, c := range []struct{ name, first, second, firstNS, secondNS string }{
		{name: "the issues' namespace", first: issues + "&namespace=pay", second: issues + "&namespace=web"},
		{name: "the timeline's namespace", first: timeline, second: timeline, firstNS: "pay", secondNS: "web"},
		{name: "the timeline's hours", first: "/api/v1/timeline?shared=true&hours=48&limit=500", second: timeline},
		{name: "the timeline's limit", first: timeline, second: "/api/v1/timeline?shared=true&hours=2&limit=5"},
		{name: "the timeline's type", first: timeline, second: timeline + "&type=Warning"},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := &rbacAPI{may: func(string, string) bool { return true }}
			h := rbacHandler(t, api)
			ask := func(path, namespace string) string {
				serve := h.GetClusterTimeline
				if strings.HasPrefix(path, "/api/v1/issues") {
					serve = h.GetClusterIssues
				} else if namespace != "" {
					serve = func(w http.ResponseWriter, r *http.Request) { h.serveNamespaceTimeline(w, r, namespace) }
				}
				return askAs(serve, path, person("a")).Body.String()
			}
			api.mark.Store("FIRST")
			if got := ask(c.first, c.firstNS); !strings.Contains(got, "EVENT-FIRST") {
				t.Fatalf("the first: %s", got)
			}
			api.mark.Store("SECOND")
			if got := ask(c.second, c.secondNS); !strings.Contains(got, "EVENT-SECOND") {
				t.Fatalf("the second was given another answer: %s", got)
			}
		})
	}
}

func TestAnAnswerMadeFromNoListHasNoSharedKey(t *testing.T) {
	h := rbacHandler(t, &rbacAPI{may: func(string, string) bool { return true }})
	if key := h.forAllKey(context.Background(), "k", nil); key != "" {
		t.Fatalf("key %q for an answer nobody was asked about", key)
	}
}
