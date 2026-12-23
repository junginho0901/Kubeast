package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// forAllAPI is an API server that answers every access review by allow and every list with nothing, and counts the lists
// by the person they were asked as.
type forAllAPI struct {
	allow func(user string, ra authorizationv1.ResourceAttributes) bool

	mu    sync.Mutex
	lists []string // "<user> <path>"
}

func (a *forAllAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		review.Status.Allowed = user == "" || user == "kubeast:cache" || a.allow(user, *review.Spec.ResourceAttributes)
		_ = json.NewEncoder(w).Encode(review)
		return
	}
	a.mu.Lock()
	a.lists = append(a.lists, user+" "+r.URL.Path)
	a.mu.Unlock()
	resource := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	group := ""
	if rest, ok := strings.CutPrefix(r.URL.Path, "/apis/"); ok {
		parts := strings.SplitN(rest, "/", 3)
		group = parts[0] + "/" + parts[1]
	} else {
		group = "v1"
	}
	_, _ = io.WriteString(w, `{"apiVersion":"`+group+`","kind":"`+listKinds[resource]+`","metadata":{"resourceVersion":"1"},"items":[]}`)
}

var listKinds = map[string]string{
	"pods": "PodList", "events": "EventList", "nodes": "NodeList", "persistentvolumeclaims": "PersistentVolumeClaimList",
	"deployments": "DeploymentList", "replicasets": "ReplicaSetList", "statefulsets": "StatefulSetList", "daemonsets": "DaemonSetList",
	"controllerrevisions": "ControllerRevisionList", "jobs": "JobList", "cronjobs": "CronJobList", "horizontalpodautoscalers": "HorizontalPodAutoscalerList",
}

func (a *forAllAPI) read() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.lists)
}

func forAllHandler(t *testing.T, api *forAllAPI) *Handler {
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

func askAs(serve http.HandlerFunc, path string, person auth.TokenPayload) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req = req.WithContext(cluster.WithID(auth.WithPayload(req.Context(), person), "c"))
	rec := httptest.NewRecorder()
	serve(rec, req)
	return rec
}

func person(n string, namespaces ...string) auth.TokenPayload {
	p := auth.TokenPayload{UserID: "u-" + n, Email: n + "@example.com"}
	if len(namespaces) > 0 {
		p.Namespaces = map[string][]string{"c": namespaces}
	}
	return p
}

func fiftyPeople() []auth.TokenPayload {
	out := make([]auth.TokenPayload, 50)
	for i := range out {
		out[i] = person("p" + string(rune('a'+i/26)) + string(rune('a'+i%26)))
	}
	return out
}

var sharedRoutes = []struct {
	name, path string
	serve      func(*Handler) http.HandlerFunc
}{
	{"the issues panel", "/api/v1/issues?shared=true", func(h *Handler) http.HandlerFunc { return h.GetClusterIssues }},
	{"the annotations' timeline", "/api/v1/timeline?hours=2&limit=500&shared=true", func(h *Handler) http.HandlerFunc { return h.GetClusterTimeline }},
}

func TestAPlainSharedReadListsTheClusterOnceForOneAndForFiftyViewers(t *testing.T) {
	for _, route := range sharedRoutes {
		t.Run(route.name, func(t *testing.T) {
			counts := map[int]int{}
			for _, viewers := range []int{1, 50} {
				api := &forAllAPI{allow: func(string, authorizationv1.ResourceAttributes) bool { return true }}
				h := forAllHandler(t, api)
				for _, p := range fiftyPeople()[:viewers] {
					if rec := askAs(route.serve(h), route.path, p); rec.Code != http.StatusOK {
						t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
					}
				}
				counts[viewers] = len(api.read())
				t.Logf("%s: %d viewers, %d LISTs", route.name, viewers, counts[viewers])
			}
			if counts[1] == 0 || counts[50] != counts[1] {
				t.Fatalf("LISTs for 1 and 50 viewers: %v", counts)
			}
		})
	}
}

func TestASharedReadIsNeverGivenAcrossNamespaceLimitsOrToOneWhoMayNotList(t *testing.T) {
	for _, route := range sharedRoutes {
		t.Run(route.name, func(t *testing.T) {
			api := &forAllAPI{allow: func(user string, ra authorizationv1.ResourceAttributes) bool {
				return user != "norights@example.com" || ra.Resource != "events"
			}}
			h := forAllHandler(t, api)
			askAs(route.serve(h), route.path, person("full"))
			for _, p := range []auth.TokenPayload{person("shop", "shop"), person("blue", "blue"), person("norights")} {
				before := len(api.read())
				askAs(route.serve(h), route.path, p)
				own := api.read()[before:]
				if len(own) == 0 {
					t.Fatalf("%s was answered without a read of their own", p.Email)
				}
				for _, l := range own {
					// kubeast:cache: the event and rollout reads already shared after each person's own list check
					if !strings.HasPrefix(l, p.Email+" ") && !strings.HasPrefix(l, "kubeast:cache ") {
						t.Fatalf("%s's answer was read as %q", p.Email, l)
					}
					for _, other := range []string{"shop", "blue"} {
						if len(p.Namespaces) > 0 && p.Namespaces["c"][0] != other && strings.Contains(l, "/namespaces/"+other+"/") {
							t.Fatalf("%s's read reached %q", p.Email, l)
						}
					}
				}
			}
		})
	}
}

// With the wider check the panel's read is each person's own: nobody is given rows made from lists they were not asked
// about, and the panel shows what the Overview shows.
func TestTheWiderIssuesPanelReadIsEachPersonsOwn(t *testing.T) {
	t.Setenv("ISSUES_WIDER", "true")
	api := &forAllAPI{allow: func(user string, ra authorizationv1.ResourceAttributes) bool {
		return user != "b@example.com" || ra.Resource != "secrets"
	}}
	h := forAllHandler(t, api)
	askAs(h.GetClusterIssues, sharedRoutes[0].path, person("a"))
	before := len(api.read())
	askAs(h.GetClusterIssues, sharedRoutes[0].path, person("b"))
	own := api.read()[before:]
	if len(own) == 0 {
		t.Fatal("the second person was answered without a read of their own")
	}
	for _, l := range own {
		if !strings.HasPrefix(l, "b@example.com ") && !strings.HasPrefix(l, "kubeast:cache ") {
			t.Fatalf("read as %q", l)
		}
		if strings.HasPrefix(l, "kubeast:cache ") && (strings.Contains(l, "/secrets") || strings.Contains(l, "/configmaps")) {
			t.Fatalf("a further list was read for everyone: %q", l)
		}
	}
}

func TestAReadThatIsNotPlainIsEachPersonsOwn(t *testing.T) {
	api := &forAllAPI{allow: func(string, authorizationv1.ResourceAttributes) bool { return true }}
	h := forAllHandler(t, api)
	askAs(h.GetClusterIssues, "/api/v1/issues?shared=true&with_since=true", person("a"))
	before := len(api.read())
	askAs(h.GetClusterIssues, "/api/v1/issues?shared=true&with_since=true", person("b"))
	if own := api.read()[before:]; len(own) == 0 || !strings.HasPrefix(own[0], "b@example.com ") {
		t.Fatalf("the second read: %v", own)
	}
}
