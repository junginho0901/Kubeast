package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// fakeAPI is a cluster that counts every request it gets.
type fakeAPI struct {
	mu        sync.Mutex
	requests  []string
	denyAll   bool // every SubjectAccessReview is refused with 403
	refuseSAR bool
	roleBody  string // the Role kubeast:viewer-proxy as JSON, "" for none
	stores    bool   // Prometheus and OpenCost Services are there and answer through the proxy
	users     []string
}

func (f *fakeAPI) count() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.requests) }

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.requests = append(f.requests, r.Method+" "+r.URL.Path)
	f.users = append(f.users, r.Header.Get(auth.HeaderImpersonateUser))
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	const services = `{"kind":"ServiceList","apiVersion":"v1","items":[` +
		`{"metadata":{"name":"prometheus-server","namespace":"monitoring"},"spec":{"ports":[{"port":9090}]}},` +
		`{"metadata":{"name":"opencost","namespace":"monitoring"},"spec":{"ports":[{"port":9003}]}}]}`
	switch {
	case f.stores && r.Method == http.MethodGet && (r.URL.Path == "/api/v1/services" || r.URL.Path == "/api/v1/namespaces/monitoring/services"):
		_, _ = io.WriteString(w, services)
	case f.stores && strings.HasSuffix(r.URL.Path, "/proxy/-/healthy"), f.stores && strings.HasSuffix(r.URL.Path, "/proxy/healthz"):
		_, _ = io.WriteString(w, "ok")
	case f.stores && strings.HasSuffix(r.URL.Path, "/proxy/api/v1/query"):
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"m":"cadvisor","instance":"10.0.0.1:9100"},"value":[1,"1"]}]}}`)
	case f.stores && r.URL.Path == "/api/v1/nodes":
		_, _ = io.WriteString(w, `{"kind":"NodeList","apiVersion":"v1","items":[]}`)
	case r.URL.Path == "/version":
		_, _ = io.WriteString(w, `{"major":"1","minor":"35","gitVersion":"v1.35.0"}`)
	case r.URL.Path == "/api/v1/namespaces/kube-system":
		_, _ = io.WriteString(w, `{"kind":"Namespace","apiVersion":"v1","metadata":{"name":"kube-system","uid":"uid-1"}}`)
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/selfsubjectreviews"):
		_, _ = io.WriteString(w, `{"kind":"SelfSubjectReview","apiVersion":"authentication.k8s.io/v1","status":{"userInfo":{"username":"kubeast-sa","groups":["system:authenticated"]}}}`)
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/subjectaccessreviews"):
		if f.refuseSAR {
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"subjectaccessreviews is forbidden"}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		ra := review.Spec.ResourceAttributes
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SubjectAccessReview"
		review.Status.Allowed = !f.denyAll && ra.Resource != "secrets" && ra.Subresource != "proxy"
		_ = json.NewEncoder(w).Encode(review)
	case strings.HasSuffix(r.URL.Path, "/roles/kubeast:viewer-proxy") && f.roleBody != "":
		_, _ = io.WriteString(w, f.roleBody)
	case strings.HasSuffix(r.URL.Path, "/flowschemas"):
		_, _ = io.WriteString(w, `{"kind":"FlowSchemaList","apiVersion":"flowcontrol.apiserver.k8s.io/v1","items":[]}`)
	default:
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"not found"}`)
	}
}

// connectionCheckHandler is an install with auth.impersonation on in its configuration (the RBAC rows are asked) and a
// cluster client that sends no person headers; connectionCheckHandlerWith sets both.
func connectionCheckHandler(t *testing.T, api *fakeAPI) (*Handler, *httptest.Server) {
	return connectionCheckHandlerWith(t, api, true, false)
}

func connectionCheckHandlerWith(t *testing.T, api *fakeAPI, impersonation, clientImpersonates bool) (*Handler, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, nil, k8s.ServiceOptions{Impersonation: clientImpersonates})
	if err != nil {
		t.Fatal(err)
	}
	forgetConnectionChecks()
	t.Cleanup(forgetConnectionChecks)
	h := &Handler{svc: svc}
	h.cfg.AIEnabled, h.cfg.AlertInvestigationEnabled, h.cfg.ImpersonationEnabled = true, true, impersonation
	// the searches for Prometheus and OpenCost are the screens' own and remembered (10 and 1 minutes): a press asks for
	// none while they stand, so the count below is the press's own
	ctx := cluster.WithID(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u0", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}), "c")
	h.svc.PrometheusStatus(ctx)
	h.svc.CostStatus(ctx)
	api.mu.Lock()
	api.requests, api.users = nil, nil
	api.mu.Unlock()
	return h, srv
}

func askConnectionCheck(h *Handler, perms ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/connection-check", nil)
	p := auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": perms}}
	req = req.WithContext(cluster.WithID(auth.WithPayload(req.Context(), p), "c"))
	rec := httptest.NewRecorder()
	h.ConnectionCheck(rec, req)
	return rec
}

func decodeCheck(t *testing.T, rec *httptest.ResponseRecorder) connectioncheck.Response {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var out connectioncheck.Response
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func checkRow(resp connectioncheck.Response, id string) connectioncheck.Row {
	for _, s := range resp.Sections {
		for _, r := range s.Rows {
			if r.ID == id {
				return r
			}
		}
	}
	return connectioncheck.Row{}
}

func TestConnectionCheck_RefusedWithoutClusterRegistration(t *testing.T) {
	api := &fakeAPI{}
	h, _ := connectionCheckHandler(t, api)
	for _, perms := range [][]string{nil, {"resource.objects.read"}, {auth.PermClustersCreate + "x"}} {
		rec := askConnectionCheck(h, perms...)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), auth.PermClustersCreate) {
			t.Errorf("%v: status %d body %s", perms, rec.Code, rec.Body.String())
		}
	}
	if n := api.count(); n != 0 {
		t.Errorf("a refused caller made %d requests to the cluster", n)
	}
	for _, perm := range []string{auth.PermClustersCreate, auth.PermClustersUpdate} {
		if rec := askConnectionCheck(h, perm); rec.Code != http.StatusOK {
			t.Errorf("%s: status %d", perm, rec.Code)
		}
		forgetConnectionChecks()
	}
}

// One press asks the API server about 27 requests, and a request per custom role past that, never more: the identity,
// the RBAC questions, the proxy grants and the stores' own reads.
func TestConnectionCheck_AsksTheClusterAtMost(t *testing.T) {
	t.Setenv("IMPERSONATION_CUSTOM_ROLES", "Ops Team,ADMIN,Auditors")
	api := &fakeAPI{}
	h, _ := connectionCheckHandler(t, api)
	resp := decodeCheck(t, askConnectionCheck(h, auth.PermClustersUpdate))
	const baseline, perRole = 27, 2 // "ADMIN" makes a built-in's slug: acts as no group, asked of nothing
	if n := api.count(); n > baseline+perRole {
		t.Errorf("a check made %d requests, want at most %d: %v", n, baseline+perRole, api.requests)
	}
	for _, id := range []string{"api_server", "kube_system_uid", "credential_identity", "viewer_reads", "viewer_no_secrets", "operator_writes", "admin_all", "cache_rbac_watch", "investigator", "custom_role_groups", "flowschemas"} {
		if r := checkRow(resp, id); r.ID == "" || (r.State != connectioncheck.Ok && r.State != connectioncheck.Off) {
			t.Errorf("row %s: %+v", id, r)
		}
	}
	if r := checkRow(resp, "custom_role_groups"); !strings.Contains(r.Detail, "2 custom role groups") {
		t.Errorf("custom roles: %+v", r)
	}
}

func TestConnectionCheck_SecondAskWithin30sIsCached(t *testing.T) {
	api := &fakeAPI{}
	h, _ := connectionCheckHandler(t, api)
	first := decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	n := api.count()
	second := decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	if first.Cached || !second.Cached || api.count() != n || second.CheckedAt != first.CheckedAt {
		t.Errorf("first cached %v, second cached %v, requests %d then %d", first.Cached, second.Cached, n, api.count())
	}
}

// Many presses at once are one run.
func TestConnectionCheck_PressesAtOnceAreOneRun(t *testing.T) {
	api := &fakeAPI{}
	h, _ := connectionCheckHandler(t, api)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); askConnectionCheck(h, auth.PermClustersCreate) }()
	}
	wg.Wait()
	if n := api.count(); n > 27 {
		t.Errorf("eight presses made %d requests", n)
	}
}

func TestConnectionCheck_SARRefusedRowsAreUnchecked(t *testing.T) {
	api := &fakeAPI{refuseSAR: true}
	h, _ := connectionCheckHandler(t, api)
	resp := decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	for _, id := range []string{"viewer_reads", "operator_writes", "admin_all", "cache_rbac_watch"} {
		r := checkRow(resp, id)
		if r.State != connectioncheck.Unchecked || !strings.Contains(r.Verify, "kubectl --context <cluster> auth can-i") {
			t.Errorf("%s: %+v", id, r)
		}
	}
}

func TestConnectionCheck_RefusedRbacRowsSayWhatToApply(t *testing.T) {
	api := &fakeAPI{denyAll: true}
	h, _ := connectionCheckHandler(t, api)
	resp := decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	if r := checkRow(resp, "viewer_reads"); r.State != connectioncheck.Missing || r.Fix == nil || !strings.Contains(r.Fix.Text, "render-target-rbac.sh") {
		t.Errorf("viewer_reads: %+v", r)
	}
}

// A press writes nothing in the cluster and no row anywhere: the only POSTs are reviews, and the health is not touched.
func TestConnectionCheck_WritesNoHealth(t *testing.T) {
	api := &fakeAPI{}
	h, _ := connectionCheckHandler(t, api)
	store := &memAudit{}
	h.auditStore = store
	decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	for _, req := range api.requests {
		if strings.HasPrefix(req, "POST ") && !strings.HasSuffix(req, "/selfsubjectreviews") && !strings.HasSuffix(req, "/subjectaccessreviews") {
			t.Errorf("a press made %s", req)
		}
		if strings.HasPrefix(req, "PUT ") || strings.HasPrefix(req, "PATCH ") || strings.HasPrefix(req, "DELETE ") {
			t.Errorf("a press made %s", req)
		}
	}
	if len(store.rows) != 0 {
		t.Errorf("a press left audit rows: %+v", store.rows)
	}
}

// The proxy grant a Service lacks is the union of the Role the cluster has and the Service, never the Service alone.
func TestConnectionCheck_ViewerProxyFixKeepsTheOtherServices(t *testing.T) {
	api := &fakeAPI{roleBody: `{"kind":"Role","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{"name":"kubeast:viewer-proxy","namespace":"monitoring"},"rules":[{"apiGroups":[""],"resources":["services/proxy"],"verbs":["get"],"resourceNames":["other:8080"]}]}`}
	h, _ := connectionCheckHandler(t, api)
	ctx := cluster.WithID(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}), "c")
	cs, err := h.svc.ClientsetFor(ctx)
	if err != nil {
		t.Fatal(err)
	}
	c := &connCheck{h: h, ctx: ctx, id: "c", cs: cs, stores: []k8s.StoreService{{Store: "prometheus", Namespace: "monitoring", Name: "prom", Port: 9090}}}
	rows := c.viewerProxyRows()
	if len(rows) != 1 || rows[0].State != connectioncheck.Missing || rows[0].Fix == nil {
		t.Fatalf("rows %+v", rows)
	}
	for _, want := range []string{`"other:8080"`, `"prom:9090"`, "kubeast:viewer", "kubeast:investigator"} {
		if !strings.Contains(rows[0].Fix.Text, want) {
			t.Errorf("fix lacks %s:\n%s", want, rows[0].Fix.Text)
		}
	}
}

func TestStoreServices_InternalNeedsRegistration(t *testing.T) {
	api := &fakeAPI{}
	h, _ := connectionCheckHandler(t, api)
	for perms, want := range map[string]int{"": http.StatusForbidden, auth.PermClustersCreate: http.StatusOK} {
		req := httptest.NewRequest(http.MethodGet, "/internal/clusters/c/store-services", nil)
		p := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {perms}}}
		req = req.WithContext(auth.WithPayload(req.Context(), p))
		rc := chi.NewRouteContext()
		rc.URLParams.Add("id", "c")
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		rec := httptest.NewRecorder()
		h.StoreServices(rec, req)
		if rec.Code != want {
			t.Errorf("%q: status %d (%s), want %d", perms, rec.Code, rec.Body.String(), want)
		}
	}
}

const proxyRoleOther = `{"kind":"Role","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{"name":"kubeast:viewer-proxy","namespace":"monitoring"},"rules":[{"apiGroups":[""],"resources":["services/proxy"],"verbs":["get"],"resourceNames":["other:8080"]}]}`

// With the stores there the press asks the proxy grants, the stores' own reads and the node labels as well: about 17 to
// 20 requests besides the 27 the design counts for a full install; the cap is the design's (27 + a request a custom
// role), and a press with every store present stays under it.
func TestConnectionCheck_WithEveryStoreAsksNoMoreThanTheCap(t *testing.T) {
	t.Setenv("IMPERSONATION_CUSTOM_ROLES", "Ops Team,Auditors")
	api := &fakeAPI{stores: true, roleBody: proxyRoleOther}
	h, _ := connectionCheckHandler(t, api)
	resp := decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	const baseline, perRole = 27, 2
	n := api.count()
	if n > baseline+perRole {
		t.Errorf("a check made %d requests, want at most %d: %v", n, baseline+perRole, api.requests)
	}
	proxyAsks, queries := 0, 0
	for _, req := range api.requests {
		if strings.Contains(req, "/proxy/api/v1/query") {
			queries++
		}
		if strings.HasPrefix(req, "POST ") && strings.HasSuffix(req, "/subjectaccessreviews") {
			proxyAsks++
		}
	}
	if queries < 2 || n < 15 {
		t.Errorf("the stores were not read: %d requests, %d queries: %v", n, queries, api.requests)
	}
	for _, id := range []string{"viewer_proxy_prometheus", "viewer_proxy_opencost"} {
		r := checkRow(resp, id)
		if r.State != connectioncheck.Missing || r.Store == "" || r.Fix == nil || r.Fix.DocKo == "" || !strings.Contains(r.Verify, "--subresource=proxy") {
			t.Errorf("%s: %+v", id, r)
		}
		// the two Services share a namespace: either fix holds both names and the one the cluster's Role has
		for _, want := range []string{`"prometheus-server:9090"`, `"opencost:9003"`, `"other:8080"`} {
			if r.Fix != nil && !strings.Contains(r.Fix.Text, want) {
				t.Errorf("%s fix lacks %s:\n%s", id, want, r.Fix.Text)
			}
		}
	}
	if resp.FreshUntil == "" || resp.FreshUntil <= resp.CheckedAt {
		t.Errorf("fresh_until %q, checked_at %q", resp.FreshUntil, resp.CheckedAt)
	}
}

func TestStoreServices_ReadProxyYAMLIsOneUnionPerNamespace(t *testing.T) {
	api := &fakeAPI{stores: true, roleBody: proxyRoleOther}
	h, _ := connectionCheckHandler(t, api)
	req := httptest.NewRequest(http.MethodGet, "/internal/clusters/c/store-services", nil)
	req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", "c")
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
	rec := httptest.NewRecorder()
	h.StoreServices(rec, req)
	var out struct {
		Services []struct{ Store, Namespace, ProxyName string } `json:"services"`
		YAML     string                                         `json:"read_proxy_yaml"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	if len(out.Services) != 2 {
		t.Fatalf("services %+v", out.Services)
	}
	if strings.Count(out.YAML, "\nkind: Role\n") != 1 || strings.Count(out.YAML, "kind: RoleBinding") != 1 {
		t.Errorf("one Role and RoleBinding for the one namespace:\n%s", out.YAML)
	}
	for _, want := range []string{`"prometheus-server:9090"`, `"opencost:9003"`, `"other:8080"`, "kubeast:investigator"} {
		if !strings.Contains(out.YAML, want) {
			t.Errorf("yaml lacks %s:\n%s", want, out.YAML)
		}
	}
}

// auth.impersonation off: Kubeast sends nothing as a kubeast:* group, so the RBAC section is one `off` row and no review
// is asked.
func TestConnectionCheck_ImpersonationOffLeavesTheRBACSectionOff(t *testing.T) {
	api := &fakeAPI{stores: true}
	h, _ := connectionCheckHandlerWith(t, api, false, false)
	resp := decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	var rbac []connectioncheck.Row
	for _, s := range resp.Sections {
		if s.ID == connectioncheck.SectionRBAC {
			rbac = s.Rows
		}
	}
	if len(rbac) != 1 || rbac[0].State != connectioncheck.Off {
		t.Errorf("rbac rows %+v", rbac)
	}
	for _, req := range api.requests {
		if strings.HasSuffix(req, "/subjectaccessreviews") || strings.HasSuffix(req, "/flowschemas") || strings.Contains(req, "/roles/") {
			t.Errorf("a press asked %s with impersonation off", req)
		}
	}
}

// auth.impersonation on in the client too: every request but the credential's own three and the discovery Kubeast keeps
// once for everyone carries the person who pressed.
func TestConnectionCheck_ImpersonationOnSendsEveryRequestAsThePerson(t *testing.T) {
	t.Setenv("IMPERSONATION_CUSTOM_ROLES", "Ops Team")
	api := &fakeAPI{}
	h, _ := connectionCheckHandlerWith(t, api, true, true)
	decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate))
	credential := map[string]bool{
		"GET /version": true, "GET /api/v1/namespaces/kube-system": true, "POST /apis/authentication.k8s.io/v1/selfsubjectreviews": true,
		"GET /api": true, "GET /apis": true,
	}
	people := 0
	for i, req := range api.requests {
		if api.users[i] == "admin@example.com" {
			people++
			continue
		}
		if !credential[req] && !(strings.HasPrefix(req, "GET /apis/") && strings.Count(req, "/") == 3) {
			t.Errorf("%s went as %q, not as the person", req, api.users[i])
		}
	}
	if people < 10 {
		t.Errorf("only %d requests went as the person: %v", people, api.requests)
	}
}

func TestConnectionCheck_SharedReadRowFollowsTheExcludeList(t *testing.T) {
	api := &fakeAPI{stores: true}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
	cases := []struct {
		name    string
		on      bool
		exclude []string
		state   connectioncheck.State
		detail  string
	}{
		{"off", false, []string{"c"}, connectioncheck.Off, "auth.impersonation.sharedReadChecks.enabled is off"},
		{"on and excluded", true, []string{"other", "c"}, connectioncheck.Off, "this cluster is in auth.impersonation.sharedReadChecks.excludeClusters"},
		{"on and not excluded", true, []string{"other"}, connectioncheck.Manual, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, nil, k8s.ServiceOptions{SharedReadChecks: c.on, SharedReadChecksExclude: c.exclude})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_, _ = k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, nil, k8s.ServiceOptions{})
			})
			h := &Handler{svc: svc}
			h.cfg.SharedReadChecks = c.on
			row := (&connCheck{h: h, id: "c"}).sharedReadRow()
			if row.State != c.state {
				t.Errorf("state %v, want %v", row.State, c.state)
			}
			if c.detail != "" && row.Detail != c.detail {
				t.Errorf("detail %q, want %q", row.Detail, c.detail)
			}
		})
	}
}

// A search for OpenCost that could not look (here the Service lists answer 404) is not "OpenCost is not there": the
// row is unchecked and has no install step, as the log store and CRD rows are.
func TestConnectionCheckOpenCostRowForASearchThatCouldNotLook(t *testing.T) {
	t.Setenv("COST_ENABLED", "true")
	h, _ := connectionCheckHandler(t, &fakeAPI{})
	ctx := cluster.WithID(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u0", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}), "c")
	rows := (&connCheck{h: h, ctx: ctx}).openCostRow()
	if len(rows) != 1 || rows[0].State != connectioncheck.Unchecked || rows[0].Fix != nil || !strings.Contains(rows[0].Detail, "Could not check for OpenCost") {
		t.Fatalf("rows = %+v", rows)
	}
}

// The alert engine's questions are asked with alerting.mode c alone.
func TestConnectionCheck_AlertEngineRowsInModeCAlone(t *testing.T) {
	for _, mode := range []string{"a", "b", "c"} {
		api := &fakeAPI{}
		h, _ := connectionCheckHandler(t, api)
		h.cfg.AlertingMode = mode
		resp := decodeCheck(t, askConnectionCheck(h, auth.PermClustersUpdate))
		events, group := checkRow(resp, "alert_engine"), checkRow(resp, "alert_engine_group")
		if (mode == "c") != (events.ID != "") || (mode == "c") != (group.ID != "") {
			t.Errorf("mode %s: events %+v, group %+v", mode, events, group)
		}
		if mode == "c" && events.State != connectioncheck.Ok {
			t.Errorf("events: %+v", events)
		}
	}
}
