package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func TestHygiene_FilterCapAndRefusals(t *testing.T) {
	findings := []string{}
	for i := 0; i < hygieneFindCap+5; i++ {
		sev := "warning"
		if i%3 == 0 {
			sev = "critical"
		}
		findings = append(findings, `{"check":"pss-level","severity":"`+sev+`","kind":"Namespace","name":"ns`+strconv.Itoa(i)+`","message":"m"}`)
	}
	body := `{"cluster":"c1","interval_days":90,"due":true,"report":{"generated_at":"t","counts":{"critical":1},"checks":[{"id":"pss-level"}],"findings":[` + strings.Join(findings, ",") + `]}}`
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
	out, err := handleHygiene(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if (*seen)[0].URL.Path != "/api/v1/hygiene" || (*seen)[0].URL.Query().Get("cluster") != "c1" || (*seen)[0].Header.Get("Authorization") != "Bearer user-token" {
		t.Fatalf("request: %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	report := decode(t, out)["report"].(map[string]interface{})
	if len(report["findings"].([]interface{})) != hygieneFindCap || report["findings_total"] != float64(hygieneFindCap+5) || report["truncated"] != true {
		t.Fatalf("cap: %v %v", report["findings_total"], report["truncated"])
	}

	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
	out, _ = handleHygiene(ctxFor("c1"), map[string]interface{}{"severity": "Critical"}, bearer())
	report = decode(t, out)["report"].(map[string]interface{})
	for _, f := range report["findings"].([]interface{}) {
		if f.(map[string]interface{})["severity"] != "critical" {
			t.Fatalf("severity filter leaked: %v", f)
		}
	}
	if report["findings_total"] != float64(69) {
		t.Fatalf("critical count: %v", report["findings_total"])
	}

	fakeK8sService(t, func(r *http.Request) (int, string) { return 404, `{"detail":"cluster hygiene report is disabled"}` })
	out, err = handleHygiene(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil || decode(t, out)["status"] != "unavailable" {
		t.Fatalf("disabled → unavailable: %v %s", err, out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 403, `{"detail":"Permission denied"}` })
	out, err = handleHygiene(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil || decode(t, out)["status"] != "forbidden" {
		t.Fatalf("forbidden: %v %s", err, out)
	}
}

func TestPolicyReports_SummaryResultsAndNotServed(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"generated_at":"t","reports":3,"totals":{"pass":10,"fail":2},"policies":[{"policy":"p"}],"namespaces":[{"namespace":"shop"}]}`
	})
	out, err := handlePolicyReports(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if (*seen)[0].URL.Path != "/api/v1/policyreports/summary" || (*seen)[0].URL.Query().Get("namespace") != "shop" {
		t.Fatalf("summary request: %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	if m := decode(t, out); m["view"] != "summary" || m["policies_total"] != float64(1) {
		t.Fatalf("summary: %s", out)
	}

	seen = fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"generated_at":"t","total":0,"rows":[]}`
	})
	out, err = handlePolicyReports(ctxFor("c1"), map[string]interface{}{"view": "results", "results": "fail,warn", "severities": "high", "policy": "require-labels", "kind": "Pod", "search": "web", "limit": 999}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/policyreports/results" || q.Get("result") != "fail,warn" || q.Get("severity") != "high" || q.Get("policy") != "require-labels" || q.Get("kind") != "Pod" || q.Get("search") != "web" || q.Get("limit") != strconv.Itoa(policyRowsCap) {
		t.Fatalf("results request: %s", (*seen)[0].URL.RawQuery)
	}
	if m := decode(t, out); !strings.Contains(m["hint"].(string), "Widen the filter") {
		t.Fatalf("empty hint: %s", out)
	}

	// ListIfServed answers [] when the CRD is not served.
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `[]` })
	out, err = handlePolicyReports(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if m := decode(t, out); m["status"] != "unavailable" || m["feature"] != "policyReports" {
		t.Fatalf("not served: %s", out)
	}
}

func TestHelmRead_ActionsAndShaping(t *testing.T) {
	var lastBody string
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		b, _ := io.ReadAll(r.Body)
		lastBody = string(b)
		switch {
		case strings.HasSuffix(r.URL.Path, "/helm/releases"):
			return 200, `{"items":[{"name":"kubeast","namespace":"kubeast","revision":107,"status":"deployed","chart":"kubeast","chartVersion":"0.2.0"}]}`
		case strings.HasSuffix(r.URL.Path, "/kubeast/kubeast"):
			return 200, `{"name":"kubeast","namespace":"kubeast","revision":107,"values":{"a":1},"notes":"n","manifest":"` + strings.Repeat("m", 100) + `"}`
		case strings.HasSuffix(r.URL.Path, "/values"):
			return 200, `{"section":"values","content":"` + strings.Repeat("v", helmTextCap+100) + `"}`
		case strings.HasSuffix(r.URL.Path, "/history"):
			return 200, `{"items":[{"revision":1},{"revision":2}]}`
		case strings.Contains(r.URL.Path, "/revisions/5/manifest"):
			return 200, `{"revision":5,"section":"manifest","content":"kind: Deployment"}`
		case strings.HasSuffix(r.URL.Path, "/diff"):
			return 200, `{"from":1,"to":2,"section":"manifest","diff":"-a\n+b"}`
		case strings.HasSuffix(r.URL.Path, "/nope/nope"):
			return 404, `{"detail":"release nope not found"}`
		}
		return 500, `{"detail":"unexpected ` + r.URL.Path + `"}`
	})
	ctx := ctxFor("c1")
	out, err := handleHelmRead(ctx, map[string]interface{}{"what": "list", "namespace": "kubeast", "status": "deployed"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[0].URL.Query(); q.Get("namespace") != "kubeast" || q.Get("status") != "deployed" || (*seen)[0].Method != http.MethodGet {
		t.Fatalf("list request: %s", (*seen)[0].URL.RawQuery)
	}
	if m := decode(t, out); m["items_total"] != float64(1) || m["namespace"] != "kubeast" {
		t.Fatalf("list: %s", out)
	}

	out, err = handleHelmRead(ctx, map[string]interface{}{"what": "get", "namespace": "kubeast", "release": "kubeast"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if _, has := m["manifest"]; has || m["manifest_note"] == nil || m["values"] == nil || m["release"] != "kubeast" {
		t.Fatalf("get drops the manifest, keeps values: %s", out)
	}

	out, err = handleHelmRead(ctx, map[string]interface{}{"what": "values", "namespace": "kubeast", "release": "kubeast"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m = decode(t, out)
	if m["truncated"] != true || !strings.Contains(m["content"].(string), "truncated by tool-server") {
		t.Fatalf("values text capped: %v", m["truncated"])
	}

	out, err = handleHelmRead(ctx, map[string]interface{}{"what": "history", "namespace": "kubeast", "release": "kubeast"}, bearer())
	if err != nil || decode(t, out)["items_total"] != float64(2) {
		t.Fatalf("history: %v %s", err, out)
	}

	out, err = handleHelmRead(ctx, map[string]interface{}{"what": "revision", "namespace": "kubeast", "release": "kubeast", "revision": 5, "section": "manifest"}, bearer())
	if err != nil || decode(t, out)["content"] != "kind: Deployment" {
		t.Fatalf("revision: %v %s", err, out)
	}

	out, err = handleHelmRead(ctx, map[string]interface{}{"what": "diff", "namespace": "kubeast", "release": "kubeast", "from": 1, "to": 2}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	last := (*seen)[len(*seen)-1]
	if last.Method != http.MethodPost || last.Header.Get("Content-Type") != "application/json" || lastBody != `{"from":1,"section":"manifest","to":2}` {
		t.Fatalf("diff request: %s %s body=%s", last.Method, last.URL.Path, lastBody)
	}
	if decode(t, out)["diff"] != "-a\n+b" {
		t.Fatalf("diff: %s", out)
	}

	out, err = handleHelmRead(ctx, map[string]interface{}{"what": "get", "namespace": "nope", "release": "nope"}, bearer())
	if err != nil || decode(t, out)["status"] != "not_found" {
		t.Fatalf("missing release → not_found: %v %s", err, out)
	}

	for _, args := range []map[string]interface{}{
		{"what": "get"}, {"what": "diff", "namespace": "a", "release": "b", "from": 1}, {"what": "revision", "namespace": "a", "release": "b"}, {"what": "install"},
	} {
		if _, err := handleHelmRead(ctx, args, bearer()); !errors.Is(err, errBadRequest) {
			t.Fatalf("%v should be a bad request: %v", args, err)
		}
	}
}

func TestCost_ScopeFilterAndUnavailable(t *testing.T) {
	body := `{"window":"24h","rows":[{"name":"shop","namespace":"shop","total_cost":3.5},{"name":"db","namespace":"db","total_cost":1},{"name":"kube-system","namespace":"kube-system","total_cost":2}]}`
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
	out, err := handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[0].URL.Query(); q.Get("window") != costDefaultWin || q.Get("aggregate") != "namespace" || (*seen)[0].URL.Path != "/api/v1/cost" {
		t.Fatalf("defaults: %s", (*seen)[0].URL.RawQuery)
	}
	if m := decode(t, out); m["rows_total"] != float64(3) || m["namespace"] != "all namespaces" {
		t.Fatalf("all rows: %s", out)
	}

	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
	out, _ = handleCost(ctxFor("c1"), map[string]interface{}{"namespace": "db", "window": "7d", "aggregate": "controller"}, bearer())
	if m := decode(t, out); m["rows_total"] != float64(1) || m["window"] != "7d" || m["aggregate"] != "controller" {
		t.Fatalf("namespace filter: %s", out)
	}

	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
	out, _ = handleCost(ctxFor("c1", "shop", "db"), map[string]interface{}{}, bearer())
	m := decode(t, out)
	ns, _ := json.Marshal(m["namespace"])
	if m["rows_total"] != float64(2) || string(ns) != `["shop","db"]` {
		t.Fatalf("scoped grant: %s", out)
	}

	fakeK8sService(t, func(r *http.Request) (int, string) { return 404, `{"detail":"OpenCost not found in this cluster"}` })
	out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil || decode(t, out)["status"] != "unavailable" {
		t.Fatalf("no OpenCost → unavailable: %v %s", err, out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 404, `{"detail":"cost is off (features.cost.enabled)"}` })
	out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil || decode(t, out)["status"] != "unavailable" {
		t.Fatalf("cost off → unavailable: %v %s", err, out)
	}
	// what k8s-service answers when the search could not look: 502 (a failed list), 504 (the list ran out of its time),
	// 503 (the API server has no endpoint for the Service)
	for code, detail := range map[int]string{
		502: "cost store error: could not check for OpenCost: namespace opencost: list Services: the server rejected our request",
		503: "cost store error: could not check for OpenCost: namespace opencost: Service opencost/opencost:9003 did not answer /healthz: no endpoints available",
		504: "cost store error: could not check for OpenCost: namespace opencost: list Services: context deadline exceeded",
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return code, `{"detail":"` + detail + `"}` })
		out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
		if got := decode(t, out); err != nil || got["status"] != "check_failed" || !strings.Contains(fmt.Sprint(got["reason"]), "could not check") {
			t.Fatalf("%d: check failed is not unavailable: %v %s", code, err, out)
		}
	}
	// the words decide, not the code: a check that could not look is check_failed also under 404, 401 and 400
	for _, code := range []int{404, 401, 400} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			return code, `{"detail":"cost store error: could not check for OpenCost: namespace opencost: Service opencost/opencost:9003 did not answer /healthz: x"}`
		})
		out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
		if got := decode(t, out); err != nil || got["status"] != "check_failed" {
			t.Fatalf("%d: check failed under another code: %v %s", code, err, out)
		}
	}
	// no bundle: nothing was looked for, so neither check_failed nor read_failed (the reason alone, as an error)
	fakeK8sService(t, func(r *http.Request) (int, string) { return 503, `{"detail":"kubeconfig not loaded"}` })
	if out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer()); err == nil || strings.Contains(out, "read_failed") || !strings.Contains(err.Error(), "kubeconfig not loaded") {
		t.Fatalf("a cluster not loaded is not read_failed: %v %s", err, out)
	}
	// OpenCost found, its allocation not read: not a failed check
	// (a 404 too: OpenCost was deleted while it was remembered, which is no "List first" for a named object)
	for _, code := range []int{502, 503, 504, 404} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			return code, `{"detail":"cost store error: opencost allocation request failed (status 500), answered by the OpenCost Service opencost/opencost:9003 itself: boom"}`
		})
		out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
		if got := decode(t, out); err != nil || got["status"] != "read_failed" {
			t.Fatalf("%d: a failed allocation read is read_failed: %v %s", code, err, out)
		}
	}
	// the search refused for the console's read account: not the person's grant
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 403, `{"detail":"could not check for OpenCost: namespace opencost: list Services: services is forbidden: User \"system:serviceaccount:kubeast:kubeast:cache\" cannot list"}`
	})
	out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
	if got := decode(t, out); err != nil || got["status"] != "check_failed" || !strings.Contains(fmt.Sprint(got["hint"]), "console's own read account") {
		t.Fatalf("a refused search is check_failed, not the person's forbidden: %v %s", err, out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 403, `{"detail":"services is forbidden"}` })
	out, err = handleCost(ctxFor("c1"), map[string]interface{}{}, bearer())
	if err != nil || decode(t, out)["status"] != "forbidden" {
		t.Fatalf("refused search → forbidden: %v %s", err, out)
	}
}

func TestOptimization_OrderCapAndRequired(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"namespace":"shop","window_hours":24,"rows":[{"name":"a","cpu_request_m":100},{"name":"b","cpu_request_m":500,"cpu_recommend_m":200},{"name":"c","cpu_request_m":900}],"totals":{"pods":3}}`
	})
	out, err := handleOptimization(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "window_hours": 48}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[0].URL.Query(); q.Get("namespace") != "shop" || q.Get("window") != "48" {
		t.Fatalf("request: %s", (*seen)[0].URL.RawQuery)
	}
	rows := decode(t, out)["rows"].([]interface{})
	order := []string{}
	for _, r := range rows {
		order = append(order, r.(map[string]interface{})["name"].(string))
	}
	if strings.Join(order, ",") != "b,c,a" {
		t.Fatalf("recommended first, then largest requests: %v", order)
	}
	if _, err := handleOptimization(ctxFor("c1"), map[string]interface{}{}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("namespace required: %v", err)
	}
}

func TestCanI_And_ResourceGraph(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"allowed":false}` })
	out, err := handleCanI(ctxFor("c1"), map[string]interface{}{"verb": "delete", "resource": "deployments", "group": "apps", "namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[0].URL.Query(); (*seen)[0].URL.Path != "/api/v1/can-i" || q.Get("verb") != "delete" || q.Get("resource") != "deployments" || q.Get("group") != "apps" || q.Get("namespace") != "shop" {
		t.Fatalf("request: %s", (*seen)[0].URL.RawQuery)
	}
	if m := decode(t, out); m["allowed"] != false || m["namespace"] != "shop" || !strings.Contains(m["note"].(string), "signed-in user") {
		t.Fatalf("can-i: %s", out)
	}
	if _, err := handleCanI(ctxFor("c1"), map[string]interface{}{"verb": "get"}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("resource required: %v", err)
	}

	var nodes, edges []string
	for i := 0; i < graphNodesCap+10; i++ {
		kind := "Pod"
		if i%10 == 0 {
			kind = "Service"
		}
		nodes = append(nodes, `{"id":"n`+strconv.Itoa(i)+`","kind":"`+kind+`","name":"x"}`)
	}
	for i := 0; i < graphEdgesCap+10; i++ {
		edges = append(edges, `{"from":"n0","to":"n1"}`)
	}
	seen = fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[` + strings.Join(nodes, ",") + `],"edges":[` + strings.Join(edges, ",") + `]}`
	})
	out, err = handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if (*seen)[0].URL.Path != "/api/v1/namespaces/shop/resource-graph" {
		t.Fatalf("path: %s", (*seen)[0].URL.Path)
	}
	m := decode(t, out)
	counts := m["counts_by_kind"].(map[string]interface{})
	if len(m["nodes"].([]interface{})) != graphNodesCap || len(m["edges"].([]interface{})) != graphEdgesCap || m["truncated"] != true || counts["Service"] != float64(21) || counts["Pod"] != float64(189) {
		t.Fatalf("graph caps/counts: nodes=%d edges=%d counts=%v", len(m["nodes"].([]interface{})), len(m["edges"].([]interface{})), counts)
	}
	// the model gets the reply cut at its tool result length (6 000 characters unless the model says otherwise):
	// the summary and the start of the objects come before the edges
	at := func(key string) int { return strings.Index(out, `"`+key+`":`) }
	if !(at("namespace") == 1 && at("namespace") < at("counts_by_kind") && at("counts_by_kind") < at("truncated") &&
		at("truncated") < at("nodes") && at("nodes") < at("edges")) || at("nodes") > 6000 {
		t.Fatalf("order: namespace %d counts %d truncated %d nodes %d edges %d", at("namespace"), at("counts_by_kind"), at("truncated"), at("nodes"), at("edges"))
	}
	if plain, _ := marshalJSON(m); plain == out {
		t.Fatal("the reply is in name order, edges before nodes")
	}
	if _, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("namespace required: %v", err)
	}
	if (*seen)[0].URL.Query().Get("group_pods") != "1" {
		t.Fatalf("the tool asks for the grouped graph: %s", (*seen)[0].URL.RawQuery)
	}

	// a group stands for its count in the counts by kind, and names only its first members
	members := make([]string, 300)
	for i := range members {
		members[i] = `"web-` + strconv.Itoa(i) + `"`
	}
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[{"id":"g1","kind":"Pod","group":true,"count":300,"members":[` + strings.Join(members, ",") + `]},` +
			`{"id":"p1","kind":"Pod","name":"web-x"},{"id":"d1","kind":"Deployment","name":"web"}],"edges":[]}`
	})
	out, err = handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m = decode(t, out)
	counts = m["counts_by_kind"].(map[string]interface{})
	group := m["nodes"].([]interface{})[0].(map[string]interface{})
	if counts["Pod"] != float64(301) || counts["Deployment"] != float64(1) || len(group["members"].([]interface{})) != graphGroupMembers || m["groups"] == nil {
		t.Fatalf("groups: counts=%v members=%d", counts, len(group["members"].([]interface{})))
	}
}

// include calls asks k8s-service for who calls whom over since; the calls come before the objects, their paths and
// suspects before their edges, cut at graphCallsCap with k8s-service's total kept.
func TestResourceGraphCalls(t *testing.T) {
	var callEdges []string
	for i := 0; i < 100; i++ {
		callEdges = append(callEdges, `{"from":{"id":"Deployment/shop/web"},"to":{"service":"svc-`+strconv.Itoa(i)+`"},"sources":["traces"],"requests":`+strconv.Itoa(1000-i)+`}`)
	}
	var nodes []string
	for i := 0; i < 50; i++ {
		nodes = append(nodes, `{"id":"Pod/shop/p`+strconv.Itoa(i)+`","kind":"Pod","name":"p`+strconv.Itoa(i)+`"}`)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[` + strings.Join(nodes, ",") + `],"edges":[],"calls":{"available":true,"range":"30m0s",` +
			`"edges":[` + strings.Join(callEdges, ",") + `],"edges_total":130,"truncated":true,` +
			`"sources":[{"source":"traces","read":true},{"source":"network","read":false,"reason":"permission"}],` +
			`"suspects":[{"id":"Deployment/shop/api","signals":["calls_fail"],"failing_outside":["service postgresql"]}],"suspects_total":12,` +
			`"no_start":"cycle","paths":[["Deployment/shop/api","Deployment/shop/web"]]}}`
	})
	out, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "include": []interface{}{"calls"}, "since": "30m"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[0].URL.Query(); q.Get("include") != "calls" || q.Get("range") != "30m" || q.Get("group_pods") != "1" {
		t.Fatalf("request: %s", (*seen)[0].URL.RawQuery)
	}
	at := func(key string) int { return strings.Index(out, `"`+key+`":`) }
	inCalls := func(key string) int { return at("calls") + strings.Index(out[at("calls"):], `"`+key+`":`) }
	if !(at("calls_note") < at("calls") && at("calls") < at("nodes") && inCalls("paths") < inCalls("no_start") && inCalls("no_start") < inCalls("suspects") &&
		inCalls("suspects") < inCalls("suspects_total") && inCalls("suspects_total") < inCalls("edges_total") && inCalls("edges_total") < inCalls("edges")) {
		t.Fatalf("order: %s", out[:400])
	}
	// the note reads the fields the answer has
	for _, words := range []string{"_unscoped", "error_ratio null", "not known and not 0", "truncated true", "4xx", "5xx before naming a cause", "p90_ms is shown only", "failing_outside", "suspects_total", "no_start cycle", "drop_reasons", "POLICY_DENIED"} {
		if !strings.Contains(graphCallsNote, words) {
			t.Errorf("calls_note says nothing of %q", words)
		}
	}
	if at("paths") > 6000 || at("suspects") > 6000 {
		t.Fatalf("the paths and suspects fall past the model's cut: %d %d", at("paths"), at("suspects"))
	}
	calls := decode(t, out)["calls"].(map[string]interface{})
	if len(calls["edges"].([]interface{})) != graphCallsCap || calls["edges_total"] != float64(130) || calls["truncated"] != true {
		t.Fatalf("calls cap: %d %v %v", len(calls["edges"].([]interface{})), calls["edges_total"], calls["truncated"])
	}
	// without include the request and the answer are as before
	_, _ = handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "since": "30m"}, bearer())
	if q := (*seen)[1].URL.Query(); q.Has("include") || q.Has("range") {
		t.Fatalf("no include: %s", (*seen)[1].URL.RawQuery)
	}
	if _, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "include": "everything"}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("include: %v", err)
	}
}

// Where k8s-service asked for the callers' p90 (features.callGraph.clientLatency: the traces source has client_p90, read
// or not) calls_note says how to read it and the calls with time outside their callee come before the edges; an answer
// without it has the note and the bytes of before.
func TestResourceGraphCallsClientLatency(t *testing.T) {
	answer := func(client, outside string) string {
		var edges []string
		for i := 0; i < graphCallsCap; i++ {
			edges = append(edges, `{"from":{"id":"Deployment/otel-demo/frontend","namespace":"otel-demo","kind":"Deployment","name":"frontend","matched_by":"workload_name"},`+
				`"to":{"id":"Deployment/otel-demo/svc-`+strconv.Itoa(i)+`","namespace":"otel-demo","kind":"Deployment","name":"svc-`+strconv.Itoa(i)+`","matched_by":"workload_name"},`+
				`"sources":["traces"],"requests":`+strconv.Itoa(1000-i)+`,"p90_ms":3.2`+client+`}`)
		}
		return `{"nodes":[{"id":"Pod/otel-demo/p","kind":"Pod","name":"p"}],"edges":[],"calls":{"available":true,"range":"1h0m0s",` +
			`"sources":[{"source":"traces","read":true,"series":40` + outside + `},{"source":"network","read":false,"reason":"no_metrics"}],` +
			`"paths":[],"suspects":[],"edges_total":40,"edges":[` + strings.Join(edges, ",") + `]`
	}
	get := func(body string) (string, map[string]interface{}) {
		fakeK8sService(t, func(*http.Request) (int, string) { return 200, body })
		out, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "otel-demo", "include": []interface{}{"calls"}}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return out, decode(t, out)
	}
	before, m := get(answer("", "") + `}}`)
	if m["calls_note"] != graphCallsNote || strings.Contains(before, "client_p90") || strings.Contains(before, "time_outside_callee") {
		t.Fatalf("off: %s", before[:400])
	}
	if sum := fmt.Sprintf("%x", sha256.Sum256([]byte(before))); sum != callsAnswerBefore {
		t.Errorf("the answer without client_p90 is not the one before: %s", sum)
	}

	var outside []string
	for i := 0; i < 5; i++ {
		outside = append(outside, `{"from":"Deployment/otel-demo/frontend","to":"Deployment/otel-demo/product-catalog-`+strconv.Itoa(i)+`","client_p90_ms":1302.5,"p90_ms":3.2,"outside_ms":1299.3}`)
	}
	out, m := get(answer(`,"client_p90_ms":1302.5`, `,"client_p90":{"read":true,"series":40}`) + `,"time_outside_callee":[` + strings.Join(outside, ",") + `]}}`)
	if m["calls_note"] != graphCallsNote+graphClientLatencyNote {
		t.Fatalf("on: %v", m["calls_note"])
	}
	// before the edges, and with them whole inside the model's cut (ai-service keeps the first 6000 characters)
	at, edges := strings.Index(out, `"time_outside_callee":[`), strings.Index(out, `"edges":[{"client_p90_ms"`)
	if at < 0 || edges < 0 || at > edges || edges > 6000 {
		t.Fatalf("time_outside_callee at %d, the edges at %d: %s", at, edges, out[:600])
	}
	calls := m["calls"].(map[string]interface{})
	first := calls["edges"].([]interface{})[0].(map[string]interface{})
	if first["client_p90_ms"] != 1302.5 || first["p90_ms"] != 3.2 || len(calls["time_outside_callee"].([]interface{})) != 5 {
		t.Fatalf("calls: %v", calls)
	}

	// asked and not available: the note still says how to read that
	_, m = get(answer("", `,"client_p90":{"read":false,"reason":"no_metrics","detail":"not available: no such metric"}`) + `}}`)
	source := m["calls"].(map[string]interface{})["sources"].([]interface{})[0].(map[string]interface{})
	if m["calls_note"] != graphCallsNote+graphClientLatencyNote || source["client_p90"].(map[string]interface{})["detail"] != "not available: no such metric" {
		t.Fatalf("not available: %v", m)
	}
	for _, words := range []string{"client_p90_ms", "p90_ms", "time_outside_callee", "at most 5", "three times", "50 ms", "name both ends as candidates, not as causes", "to tell them apart", "a timeout", "a tenth of its calls", "connection_type", "database",
		"virtual_node", "messaging_system", "client_p90 with read false", "no_metrics: not available", "truncated true"} {
		if !strings.Contains(graphClientLatencyNote, words) {
			t.Errorf("the note says nothing of %q", words)
		}
	}
}

// sha256 of the answer of TestResourceGraphCallsClientLatency without client_p90, as main 981d53f65 gives it.
const callsAnswerBefore = "35b43500ff0646a5aafa339fc0c9b36248e233ff07d4c9ab4adb2cd834c6c6cb"

// since_time and until_time give a fixed window, parsed as anomaly_rank parses them; without them since stays the range.
func TestResourceGraphCallsWindow(t *testing.T) {
	now := time.Date(2026, 11, 15, 1, 30, 0, 0, time.UTC)
	for _, c := range []struct {
		args            map[string]interface{}
		start, end, rng string
	}{
		{map[string]interface{}{"since": "30m"}, "", "", "30m"},
		{map[string]interface{}{"since_time": "2026-11-15T00:45:00Z", "until_time": "2026-11-15T01:15:00Z"}, "2026-11-15T00:45:00Z", "2026-11-15T01:15:00Z", ""},
		// a relative start counts back from until_time, or from now; since_time wins over since
		{map[string]interface{}{"since_time": "30m", "until_time": "2026-11-15T01:00:00Z", "since": "6h"}, "2026-11-15T00:30:00Z", "2026-11-15T01:00:00Z", ""},
		{map[string]interface{}{"since_time": "45m"}, "2026-11-15T00:45:00Z", "", ""},
		// an end with since: the range back from that end
		{map[string]interface{}{"until_time": "2026-11-15T01:00:00Z", "since": "15m"}, "", "2026-11-15T01:00:00Z", "15m"},
	} {
		q := url.Values{}
		if err := setCallsWindow(q, c.args, now); err != nil || q.Get("start") != c.start || q.Get("end") != c.end || q.Get("range") != c.rng {
			t.Fatalf("%v: %s %v", c.args, q.Encode(), err)
		}
	}
	for _, args := range []map[string]interface{}{{"until_time": "soon"}, {"since_time": "yesterday"}} {
		if err := setCallsWindow(url.Values{}, args, now); !errors.Is(err, errBadRequest) {
			t.Fatalf("%v: %v", args, err)
		}
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"nodes":[],"edges":[],"calls":{"available":true,"range":"30m0s","window":{"start":"2026-11-15T00:45:00Z","end":"2026-11-15T01:15:00Z"},"sources":[],"paths":[],"suspects":[],"edges_total":0,"edges":[]}}`
	})
	out, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "include": []interface{}{"calls"},
		"since_time": "2026-11-15T00:45:00Z", "until_time": "2026-11-15T01:15:00Z"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if q := (*seen)[0].URL.Query(); q.Get("start") != "2026-11-15T00:45:00Z" || q.Get("end") != "2026-11-15T01:15:00Z" || q.Has("range") {
		t.Fatalf("request: %s", (*seen)[0].URL.RawQuery)
	}
	if i, j := strings.Index(out, `"window":`), strings.Index(out, `"sources":`); i < 0 || i > j {
		t.Fatalf("window before sources: %s", out)
	}
	// without include the window is not sent
	_, _ = handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "since_time": "45m"}, bearer())
	if q := (*seen)[1].URL.Query(); q.Has("start") || q.Has("end") {
		t.Fatalf("no include: %s", (*seen)[1].URL.RawQuery)
	}
}

// timeline's view words pass the argument check only in a timeline call while k8s-service serves the changes view;
// otherwise, and in any other tool's call, a view other than summary or results is refused with the words of before.
func TestViewWordsFollowTheChangesViewSwitches(t *testing.T) {
	for _, c := range []struct {
		chat, investigations, stepZero, causeMode string
		passes                                    bool
	}{
		{"", "", "", "", false}, {"true", "", "", "", true}, {"", "", "true", "", false}, {"", "true", "true", "", true}, {"", " TRUE ", "on", "", true},
		{"", "1", "true", "", false}, {"", "yes", "true", "", false}, // ALERT_INVESTIGATION_ENABLED as ai-service reads it
		{"", "", "", "true", true}, {"", "", "", "On", true}, {"false", "", "", "false", false}, // the incident brief's
	} {
		t.Setenv("AI_TIMELINE_CHANGES", c.chat)
		t.Setenv("ALERT_INVESTIGATION_ENABLED", c.investigations)
		t.Setenv("ALERT_INVESTIGATION_CHANGES_FIRST", c.stepZero)
		t.Setenv("AI_CAUSE_MODE", c.causeMode)
		for _, tool := range []string{"timeline", "policy_reports"} {
			for _, view := range []string{"events", "changes"} {
				err := validateCallArgs(tool, map[string]interface{}{"view": view, "namespace": "shop"})
				if (err == nil) != (c.passes && tool == "timeline") {
					t.Errorf("%s view %s with %+v: %v", tool, view, c, err)
				}
				if err != nil && !strings.Contains(err.Error(), "one of summary, results") {
					t.Errorf("%s view %s refused with other words: %v", tool, view, err)
				}
			}
			if err := validateCallArgs(tool, map[string]interface{}{"view": "results"}); err != nil {
				t.Errorf("%s results with %+v: %v", tool, c, err)
			}
		}
		// the other arguments of a timeline call naming the view are still checked
		if err := validateCallArgs("timeline", map[string]interface{}{"view": "changes", "namespace": "--all"}); err == nil {
			t.Errorf("a bad namespace beside view changes passed with %+v", c)
		}
	}
}

func TestFeatureArgs2AndGate(t *testing.T) {
	for _, args := range []map[string]interface{}{
		{"what": "diff", "section": "values"}, {"view": "results"}, {"aggregate": "controller", "window": "7d"}, {"release": "kubeast"},
		{"status": "deployed"}, {"policy": "require-labels"}, {"results": "fail,warn"}, {"severities": "high,critical"}, {"check": "pss-level"},
		{"verb": "delete", "group": "networking.k8s.io", "resource": "ingresses"}, {"group": ""},
	} {
		if err := validateToolArgs(args); err != nil {
			t.Errorf("%v should pass: %v", args, err)
		}
	}
	for _, args := range []map[string]interface{}{
		{"what": "install"}, {"view": "all"}, {"aggregate": "pod"}, {"window": "2d"}, {"release": "--all"}, {"status": "Deployed"},
		{"policy": "a b"}, {"results": "fail;warn"}, {"severities": "High"}, {"verb": "Delete"}, {"group": "Apps"},
	} {
		if err := validateToolArgs(args); !errors.Is(err, errBadRequest) {
			t.Errorf("%v should be refused: %v", args, err)
		}
	}
	scoped := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": {"ai.tool.*"}}, Namespaces: map[string][]string{"c": {"shop"}}}
	if err := namespaceGate(scoped, "c", "hygiene", map[string]interface{}{}); !errors.Is(err, errNamespaceScope) {
		t.Fatalf("hygiene spans the cluster: %v", err)
	}
	if err := namespaceGate(scoped, "c", "cost", map[string]interface{}{}); err != nil {
		t.Fatalf("cost scopes itself: %v", err)
	}
	if err := namespaceGate(scoped, "c", "helm_read", map[string]interface{}{"what": "list"}); !errors.Is(err, errNamespaceScope) {
		t.Fatalf("a scoped grant lists releases per namespace: %v", err)
	}
	if err := namespaceGate(scoped, "c", "resource_graph", map[string]interface{}{"namespace": "shop"}); err != nil {
		t.Fatalf("own namespace: %v", err)
	}
	_ = context.Background()
}

func TestNetworkPolicyCheck(t *testing.T) {
	var checks []string
	for i := 0; i < netpolChecksCap+5; i++ {
		checks = append(checks, `{"port":`+strconv.Itoa(8000+i)+`,"protocol":"TCP","result":"denied"}`)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"result":"denied","checks":[` + strings.Join(checks, ",") + `],"unevaluated":[]}`
	})
	out, err := handleNetworkPolicyCheck(ctxFor("c1"), map[string]interface{}{"src": "deployment/shop/client", "dst": "service/shop/web", "port": float64(80), "protocol": "tcp"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/networkpolicies/check" || q.Get("src") != "deployment/shop/client" || q.Get("dst") != "service/shop/web" || q.Get("port") != "80" || q.Get("protocol") != "TCP" || q.Get("cluster") != "c1" {
		t.Fatalf("request: %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	m := decode(t, out)
	if len(m["checks"].([]interface{})) != netpolChecksCap || m["truncated"] != true || !strings.Contains(m["note"].(string), "signed-in user") {
		t.Fatalf("reply: %s", out)
	}
	if _, err := handleNetworkPolicyCheck(ctxFor("c1"), map[string]interface{}{"src": "pod/shop/a"}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("dst required: %v", err)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 403, `{"detail":"forbidden: namespace db is outside your grant"}`
	})
	out, err = handleNetworkPolicyCheck(ctxFor("c1"), map[string]interface{}{"src": "pod/shop/a", "dst": "pod/db/b", "port": "5432"}, bearer())
	if err != nil || decode(t, out)["status"] != "forbidden" {
		t.Fatalf("forbidden: %s %v", out, err)
	}
}

func TestNetworkFlows(t *testing.T) {
	var groups []string
	for i := 0; i < netflowsGroupsCap+3; i++ {
		groups = append(groups, `{"verdict":"FORWARDED","count":1}`)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"cluster":"c1","mode":"proxy","groups":[` + strings.Join(groups, ",") + `],"flows":[],"truncated":false}`
	})
	out, err := handleNetworkFlows(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "workload_kind": "Deployment", "workload_name": "web", "verdict": "dropped", "since": "30m", "limit": float64(50)}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/namespaces/shop/networkflows" || q.Get("kind") != "Deployment" || q.Get("name") != "web" || q.Get("verdict") != "DROPPED" ||
		q.Get("since") != "30m" || q.Get("limit") != "50" || q.Get("cluster") != "c1" {
		t.Fatalf("request %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	m := decode(t, out)
	if len(m["groups"].([]interface{})) != netflowsGroupsCap || m["truncated"] != true || !strings.Contains(m["note"].(string), "network_policy_check") {
		t.Fatalf("reply: %s", out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"groups":[],"flows":[]}` })
	if _, err := handleNetworkFlows(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "pod": "web-1"}, bearer()); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []map[string]interface{}{
		{},
		{"namespace": "shop", "pod": "a", "workload_kind": "Deployment", "workload_name": "web"},
		{"namespace": "shop", "workload_kind": "Deployment"},
	} {
		if _, err := handleNetworkFlows(ctxFor("c1"), bad, bearer()); !errors.Is(err, errBadRequest) {
			t.Errorf("%v: %v", bad, err)
		}
	}
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 404, `{"detail":"network flows are not configured for this cluster"}`
	})
	out, err = handleNetworkFlows(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || decode(t, out)["status"] != "unavailable" {
		t.Fatalf("not configured: %s %v", out, err)
	}
}

func TestNetworkDrops(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"available":true,"source":"hubble","style":"labels","incoming":{"total":40,"reasons":[{"reason":"POLICY_DENIED","count":40}],"peers":[{"namespace":"shop","workload":"stranger","reason":"POLICY_DENIED","count":40}]},"outgoing":{"total":0,"reasons":[],"peers":[]}}`
	})
	out, err := handleNetworkDrops(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "workload_kind": "Deployment", "workload_name": "web", "since": "6h"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/namespaces/shop/networkdrops" || q.Get("kind") != "Deployment" || q.Get("name") != "web" || q.Get("range") != "6h" || q.Get("cluster") != "c1" {
		t.Fatalf("request %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	m := decode(t, out)
	if m["incoming"].(map[string]interface{})["total"] != float64(40) || !strings.Contains(m["note"].(string), "network_policy_check") {
		t.Fatalf("reply: %s", out)
	}
	if _, err := handleNetworkDrops(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "pod": "a", "workload_kind": "Deployment", "workload_name": "web"}, bearer()); !errors.Is(err, errBadRequest) {
		t.Fatalf("pod and workload: %v", err)
	}
	// nothing to read: the reason, and where to go instead
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":false,"reason":"no_metrics"}` })
	out, err = handleNetworkDrops(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if m := decode(t, out); err != nil || m["status"] != "unavailable" || !strings.Contains(m["note"].(string), "hubble_drop_total") {
		t.Fatalf("no metrics: %s %v", out, err)
	}
	// the cluster refuses the Prometheus read for this user
	fakeK8sService(t, func(r *http.Request) (int, string) { return 403, `{"detail":"forbidden: services/proxy"}` })
	out, err = handleNetworkDrops(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || decode(t, out)["status"] != "forbidden" {
		t.Fatalf("forbidden: %s %v", out, err)
	}
}

func TestNetworkTopFlows(t *testing.T) {
	rows := make([]string, 60)
	for i := range rows {
		rows[i] = `{"local":{"namespace":"shop","pod":"web-1"},"remote":{"namespace":"shop","pod":"api-1"},"port":8080,"value":` + strconv.Itoa(1000-i) + `,"category":"INTRA_AZ"}`
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"cluster":"c1","monitor":"shop-monitor","metric":"RETRANSMISSIONS","unit":"Count","view":"cluster","rows":[` + strings.Join(rows, ",") + `],"truncated":false}`
	})
	args := map[string]interface{}{"namespace": "shop", "workload_kind": "Deployment", "workload_name": "web", "metric": "retransmissions", "destination": "cluster", "since": "2h"}
	if err := validateToolArgs(args); err != nil {
		t.Fatal(err)
	}
	out, err := handleNetworkTopFlows(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/namespaces/shop/networktopflows" || q.Get("kind") != "Deployment" || q.Get("name") != "web" || q.Get("metric") != "RETRANSMISSIONS" ||
		q.Get("view") != "cluster" || q.Get("range") != "2h" || q.Get("cluster") != "c1" {
		t.Fatalf("request %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	m := decode(t, out)
	if len(m["rows"].([]interface{})) != nfmRowsCap || m["rows_total"] != float64(60) || m["truncated"] != true || !strings.Contains(m["note"].(string), "listed once") {
		t.Fatalf("reply: rows %d total %v truncated %v", len(m["rows"].([]interface{})), m["rows_total"], m["truncated"])
	}
	for _, bad := range []map[string]interface{}{{"namespace": "shop", "metric": "ROUND_TRIP_TIME"}, {"namespace": "shop", "destination": "INTER_VPC"}} {
		if err := validateToolArgs(bad); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
	// no monitor for this cluster: unavailable, with where to go instead
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 404, `{"detail":"network flow monitor is not configured for this cluster"}`
	})
	out, err = handleNetworkTopFlows(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if m := decode(t, out); err != nil || m["status"] != "unavailable" || !strings.Contains(m["alternative"].(string), "network_flows") {
		t.Fatalf("not configured: %s %v", out, err)
	}
	// the cluster does not let the user list the namespace's pods
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 403, `{"detail":"forbidden: the cluster does not let you list pods in shop"}`
	})
	out, err = handleNetworkTopFlows(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || decode(t, out)["status"] != "forbidden" {
		t.Fatalf("forbidden: %s %v", out, err)
	}
}

// The "no release" hint is for an empty list only.
func TestHelmList_HintOnlyWhenEmpty(t *testing.T) {
	for body, empty := range map[string]bool{`{"items":[{"name":"web"}]}`: false, `{"items":[]}`: true, `{"items":null}`: true} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
		out, err := handleHelmRead(ctxFor("c1"), map[string]interface{}{}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if _, hinted := decode(t, out)["hint"]; hinted != empty {
			t.Fatalf("%s: %s", body, out)
		}
	}
}

// The "no container" hint is for an empty answer only.
func TestOptimization_HintOnlyWhenEmpty(t *testing.T) {
	for body, empty := range map[string]bool{`{"rows":[{"name":"a","cpu_request_m":100}]}`: false, `{"rows":[]}`: true, `{"rows":null}`: true} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
		out, err := handleOptimization(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if _, hinted := decode(t, out)["hint"]; hinted != empty {
			t.Fatalf("%s: %s", body, out)
		}
	}
}

// Many peers on both sides are past what the model is given: the store's warning is read before the rows.
func TestNetworkDropsKeepsTheStoreWarningAheadOfTheCut(t *testing.T) {
	peers := make([]string, 20)
	for i := range peers {
		peers[i] = fmt.Sprintf(`{"namespace":"shop","workload":"a-workload-with-a-rather-long-name-as-releases-give-them-%02d","kind":"Deployment","reason":"POLICY_DENIED","count":40}`, i)
	}
	side := `{"total":800,"reasons":[],"peers":[` + strings.Join(peers, ",") + `]}`
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"available":true,"incoming":` + side + `,"outgoing":` + side + `,"warnings":["this store holds several clusters"]}`
	})
	out, err := handleNetworkDrops(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if at := strings.Index(out, "this store holds several clusters"); at < 0 || at > 1000 || len(out) < 6000 {
		t.Fatalf("warning at %d of %d", at, len(out))
	}
}
