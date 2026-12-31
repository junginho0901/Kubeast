package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The console reads a 401 as the person's sign-in being over, so only the console's own refusals are one: what a
// cluster or a connected store refuses is a 502.
func TestOnlyTheConsolesOwnRefusalIsA401(t *testing.T) {
	h := &Handler{}
	noSignIn := httptest.NewRequest(http.MethodGet, "/", nil)
	for _, tc := range []struct {
		name string
		err  error
		want int
	}{
		{"no sign-in on a permission check", h.requirePermission(noSignIn, "admin.clusters.update"), http.StatusUnauthorized},
		{"no sign-in on a cluster permission check", h.requirePermissionForCluster(noSignIn, "resource.pod.read"), http.StatusUnauthorized},
		{"no sign-in on a restart", h.requireRestartPermission(noSignIn, "deployments"), http.StatusUnauthorized},
		{"no person to act as", k8s.ErrNoUser, http.StatusUnauthorized},
		{"cluster refuses the credentials", apierrors.NewUnauthorized("token expired"), http.StatusBadGateway},
		{"cluster refuses them, wrapped", fmt.Errorf("list pods: %w", apierrors.NewUnauthorized("Unauthorized")), http.StatusBadGateway},
		{"an error with no status that only says unauthorized", errors.New("request failed: unauthorized"), http.StatusBadGateway},
	} {
		if got := statusForError(tc.err); got != tc.want {
			t.Errorf("%s: statusForError(%v) = %d, want %d", tc.name, tc.err, got, tc.want)
		}
	}
	for name, got := range map[string]int{
		"logs":            logReadStatus(&logsearch.StoreError{Status: http.StatusUnauthorized}),
		"traces":          traceReadStatus(&traces.StoreError{Status: http.StatusUnauthorized}),
		"profiles":        profileReadStatus(&profiles.StoreError{Status: http.StatusUnauthorized}),
		"network monitor": nfmStatus(errors.New("UnrecognizedClientException: the security token is expired")),
	} {
		if got != http.StatusBadGateway {
			t.Errorf("%s store refusing: %d, want 502", name, got)
		}
	}
	w := httptest.NewRecorder()
	alertStoreError(w, &alerts.StoreError{Status: http.StatusUnauthorized})
	if w.Code != http.StatusBadGateway {
		t.Errorf("alert store refusing: %d, want 502", w.Code)
	}
}

// A registered cluster whose API server refuses the credentials Kubeast holds (an expired token): the reads say which
// cluster and carry a code the console puts in the person's language, and nothing of the server's address or words.
func TestAClusterRefusingItsCredentialsIsNamedNotASignOut(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","message":"Unauthorized","reason":"Unauthorized","code":401}`))
	}))
	defer api.Close()
	h := metricsHandler(t, api.URL)
	t.Setenv("COST_ENABLED", "true")
	everything := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}
	for target, read := range map[string]http.HandlerFunc{
		"/api/v1/cluster/overview": h.GetOverview,
		"/api/v1/cluster-counts":   h.GetClusterCounts,
		"/api/v1/namespaces":       h.GetNamespaces,
		// the metrics APIs' failures are said inside a 200, but not a refused credential: the dashboard stops asking again
		"/api/v1/cluster/metrics/top-resources": h.GetTopResources,
		"/api/v1/cost":                          h.GetCost,
		"/api/v1/cost/status":                   h.GetCostStatus,
		"/api/v1/gpu/dashboard":                 h.GetGPUDashboard,
		// one kind of custom resource: discovery is read first, to name the kind
		"/api/v1/custom-resources/example.com/v1/widgets":                  h.GetCustomResourceInstances,
		"/api/v1/custom-resources/example.com/v1/widgets/ns1/one/describe": h.DescribeCustomResourceInstance,
	} {
		req := httptest.NewRequest(http.MethodGet, target+"?cluster=c1", nil)
		route := chi.NewRouteContext()
		for key, value := range map[string]string{"group": "example.com", "version": "v1", "plural": "widgets", "namespace": "ns1", "name": "one"} {
			route.URLParams.Add(key, value)
		}
		req = req.WithContext(context.WithValue(auth.WithPayload(req.Context(), everything), chi.RouteCtxKey, route))
		w := httptest.NewRecorder()
		h.ClusterMiddleware(read).ServeHTTP(w, req)
		var body map[string]string
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		want := map[string]string{
			"code":    "cluster_credentials_refused",
			"cluster": "c1",
			"detail":  "cluster c1 refused Kubeast's credentials: an administrator has to replace its kubeconfig or token (Admin → Clusters)",
		}
		if w.Code != http.StatusBadGateway || fmt.Sprint(body) != fmt.Sprint(want) {
			t.Errorf("%s: %d %s", target, w.Code, w.Body)
		}
	}
}

// Requests that wait for one read of a refusing cluster all get its code and name, and each keeps the access line of its
// own request: the run's is not copied to those who waited.
func TestASharedReadOfARefusingClusterNamesItForEveryoneWaiting(t *testing.T) {
	h := &Handler{}
	release := make(chan struct{})
	var runs atomic.Int32
	read := h.Shared(func(w http.ResponseWriter, _ *http.Request) {
		if runs.Add(1) == 1 {
			<-release
		}
		h.handleError(w, apierrors.NewUnauthorized("Unauthorized"))
	})
	perms := auth.PermissionMatrix{"c1": {"resource.*.read"}}
	var wg sync.WaitGroup
	ask := func(user, mark string) (*httptest.ResponseRecorder, string) {
		payload := auth.TokenPayload{UserID: user, Perms: perms}
		ctx := cluster.WithID(auth.WithPayload(t.Context(), payload), "c1")
		req := httptest.NewRequest(http.MethodGet, "/api/v1/cluster/overview", nil).WithContext(ctx)
		w := httptest.NewRecorder()
		w.Header().Set(auth.HeaderAccess, auth.Access{Cluster: "c1", User: mark}.Header())
		wg.Add(1)
		go func() {
			defer wg.Done()
			read(w, req)
		}()
		return w, auth.Access{Cluster: "c1", User: mark}.Header()
	}
	until := func(cond func() bool) {
		for deadline := time.Now().Add(5 * time.Second); !cond(); time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("never happened")
			}
		}
	}
	type asked struct {
		w      *httptest.ResponseRecorder
		access string
	}
	var all []asked
	add := func(user, mark string) {
		w, access := ask(user, mark)
		all = append(all, asked{w, access})
	}
	add("u1", "first")
	until(func() bool { return runs.Load() == 1 })
	key := "c1|" + auth.TokenPayload{UserID: "u1", Perms: perms}.ClaimsKey() + "|/api/v1/cluster/overview"
	for i, mark := range []string{"second", "third", "fourth"} {
		add("u1", mark)
		until(func() bool { return h.sharedReads.Waiting(key) == i+1 })
	}
	add("u2", "other person")
	until(func() bool { return runs.Load() == 2 })
	close(release)
	wg.Wait()
	if n := runs.Load(); n != 3 {
		t.Errorf("runs = %d, want the first, one for the three who waited, and the other person's own", n)
	}
	for i, a := range all {
		var body map[string]string
		_ = json.Unmarshal(a.w.Body.Bytes(), &body)
		if a.w.Code != http.StatusBadGateway || body["code"] != "cluster_credentials_refused" || body["cluster"] != "c1" {
			t.Errorf("request %d: %d %s", i, a.w.Code, a.w.Body)
		}
		if got := a.w.Header().Get(auth.HeaderAccess); got != a.access {
			t.Errorf("request %d carries another request's access line", i)
		}
	}
}

// An exec the cluster refuses the credentials of names the cluster and what to do, as the other reads do.
func TestALogFileReadWithRefusedCredentialsNamesTheCluster(t *testing.T) {
	for name, err := range map[string]error{
		"a status":   apierrors.NewUnauthorized("Unauthorized"),
		"words only": errors.New("unable to upgrade streaming request: Unauthorized"),
	} {
		w := httptest.NewRecorder()
		w.Header().Set(auth.HeaderAccess, auth.Access{Cluster: "c1"}.Header())
		writeLogFileError(w, classifyCommandError(err, ""))
		var body map[string]string
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		if w.Code != http.StatusBadGateway || body["code"] != codeClusterCredentials || body["cluster"] != "c1" || body["detail"] != credentialsDetail("c1") {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	kubelet := errors.New("Internal error occurred: unable to upgrade connection: Unauthorized")
	if got := classifyCommandError(kubelet, ""); got.reason == "credentials" {
		t.Errorf("a kubelet's refusal of the API server: %+v", got)
	}
}

// The screen translates these two sentences, which its test reads from the same file.
func TestCredentialsSentencesTheScreenTranslates(t *testing.T) {
	raw, err := os.ReadFile("../../../../frontend/src/utils/clusterRefused.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases map[string]string
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if got := credentialsDetail("c1"); got != cases["credentialsDetail"] {
		t.Errorf("credentialsDetail: %q", got)
	}
	if got := classifyCommandError(apierrors.NewUnauthorized("no"), ""); got.detail != cases["classifyCommandError"] {
		t.Errorf("classifyCommandError: %q", got.detail)
	}
}
