package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// fakeKubectl scripts kubectlExec for one test and records every argv, run as no one (kubectlAsNoOne).
func fakeKubectl(t *testing.T, respond func(args []string) (string, error)) *[][]string {
	t.Helper()
	kubectlAsNoOne(t)
	orig := kubectlExec
	var calls [][]string
	kubectlExec = func(_ context.Context, args []string, _ *string) ([]byte, error) {
		calls = append(calls, args)
		out, err := respond(args)
		return []byte(out), err
	}
	t.Cleanup(func() { kubectlExec = orig })
	return &calls
}

// verb strips the kubeconfig/impersonation prefix kubectlArgs may add.
func verb(args []string) []string {
	for i, a := range args {
		switch a {
		case "get", "describe", "logs", "explain", "top", "api-resources", "config", "version":
			return args[i:]
		}
	}
	return args
}

func has(args []string, want string) bool {
	for _, a := range args {
		if a == want {
			return true
		}
	}
	return false
}

func kubectlErr(text string) (string, error) { return text, errors.New("exit status 1") }

func decode(t *testing.T, s string) map[string]interface{} {
	t.Helper()
	var m map[string]interface{}
	if err := json.Unmarshal([]byte(s), &m); err != nil {
		t.Fatalf("not JSON: %v\n%s", err, s)
	}
	return m
}

func TestClassifyKubectlFailure(t *testing.T) {
	cases := []struct {
		text   string
		status string
		kind   string
		name   string
	}{
		{`kubectl failed: Error from server (NotFound): pods "web" not found`, "not_found", "pods", "web"},
		{`kubectl failed: Error from server (NotFound): deployments.apps "web" not found`, "not_found", "deployments.apps", "web"},
		// kubectl logs words it differently from get/describe.
		{`kubectl failed: error: error from server (NotFound): pods "web" not found in namespace "shop"`, "not_found", "pods", "web"},
		{`kubectl failed: error: the server doesn't have a resource type "deploymnet"`, "unknown_kind", "deploymnet", ""},
		{`kubectl failed: Error from server (BadRequest): previous terminated container "app" in pod "web-1" not found`, "no_previous", "pods", "web-1"},
		{`kubectl failed: error: a container name must be specified for pod web-1, choose one of: [app sidecar]`, "container_required", "pods", "web-1"},
		{`kubectl failed: error: Metrics API not available`, "unavailable", "metrics-server", ""},
	}
	for _, c := range cases {
		f, ok := classifyKubectlFailure(errors.New(c.text))
		if !ok || f.Status != c.status || f.Kind != c.kind || f.Name != c.name {
			t.Errorf("%s → %+v (ok=%v), want %s/%s/%s", c.text, f, ok, c.status, c.kind, c.name)
		}
	}
	if _, ok := classifyKubectlFailure(errors.New("kubectl failed: Unable to connect to the server: dial tcp: i/o timeout")); ok {
		t.Fatal("a connection error is not a failure the model can act on")
	}
	if f, _ := classifyKubectlFailure(errors.New(`kubectl failed: error: a container name must be specified for pod web-1, choose one of: [app sidecar]`)); strings.Join(f.Containers, ",") != "app,sidecar" {
		t.Fatalf("containers: %v", f.Containers)
	}
}

func TestStripHash(t *testing.T) {
	cases := map[string]string{
		"web-7d9f8c6b5-x2k9p":                  "web",
		"kubeast-auth-service-6c8f9d7b4-x2k9p": "kubeast-auth-service",
		"redis-cache":                          "redis-cache",
		"web-1":                                "web-1",
		"api-5bkd8":                            "api",
		"web":                                  "web",
	}
	for in, want := range cases {
		if got := stripHash(in); got != want {
			t.Errorf("stripHash(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSimilarNames_RanksAndCaps(t *testing.T) {
	cands := []namedObject{
		{"db", "redis-cache"},
		{"shop", "wep"},
		{"shop", "webhook-receiver"},
		{"shop", "web-7d9f8c6b5-x2k9p"},
		{"ops", "frontend-web-proxy"},
	}
	got := similarNames("web", cands)
	names := make([]string, 0, len(got))
	for _, m := range got {
		names = append(names, m["namespace"]+"/"+m["name"])
	}
	want := "shop/web-7d9f8c6b5-x2k9p shop/webhook-receiver ops/frontend-web-proxy shop/wep"
	if strings.Join(names, " ") != want {
		t.Fatalf("ranking:\n got %v\nwant %s", names, want)
	}

	var many []namedObject
	for i := 0; i < 15; i++ {
		many = append(many, namedObject{"ns", "web-" + strings.Repeat("x", i+1)})
	}
	if n := len(similarNames("web", many)); n != 10 {
		t.Fatalf("cap at ten, got %d", n)
	}
	if n := len(similarNames("web", []namedObject{{"ns", "postgres"}})); n != 0 {
		t.Fatalf("unrelated names are not suggested: %d", n)
	}
}

func TestDescribe_NotFoundBecomesStructuredResult(t *testing.T) {
	calls := fakeKubectl(t, func(args []string) (string, error) {
		v := verb(args)
		switch {
		case v[0] == "describe":
			return kubectlErr(`Error from server (NotFound): pods "web" not found`)
		case v[0] == "get" && v[1] == "namespace":
			return "namespace/shop\n", nil
		case v[0] == "get" && v[1] == "pods" && has(v, "--all-namespaces"):
			return "shop   web-7d9f8c6b5-x2k9p\nshop   api-5bkd8-7p2kq\nkube-system   coredns-xk2lp\n", nil
		}
		t.Fatalf("unexpected kubectl %v", v)
		return "", nil
	})
	out, err := handleDescribeResource(context.Background(), map[string]interface{}{"resource_type": "pods", "resource_name": "web", "namespace": "shop"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["status"] != "not_found" || m["namespace_exists"] != true || m["searched"] != "all namespaces" {
		t.Fatalf("result: %s", out)
	}
	similar := m["similar"].([]interface{})
	if len(similar) != 1 || similar[0].(map[string]interface{})["name"] != "web-7d9f8c6b5-x2k9p" {
		t.Fatalf("similar: %v", similar)
	}
	if !strings.Contains(m["hint"].(string), "hash suffix") {
		t.Fatalf("hint: %v", m["hint"])
	}
	if len(*calls) != 3 {
		t.Fatalf("one describe + two follow-ups, got %d calls", len(*calls))
	}
}

func TestNotFound_ScopedGrantSearchesOnlyItsNamespaces(t *testing.T) {
	calls := fakeKubectl(t, func(args []string) (string, error) {
		v := verb(args)
		if v[0] == "get" && v[1] == "pods" && v[2] == "web" {
			return kubectlErr(`Error from server (NotFound): pods "web" not found`)
		}
		if v[0] == "get" && v[1] == "namespace" {
			return "namespace/shop\n", nil
		}
		return "", nil
	})
	payload := auth.TokenPayload{Namespaces: map[string][]string{"c": {"shop", "web"}}}
	ctx := auth.WithPayload(withClusterID(context.Background(), "c"), payload)
	out, err := handleGetResources(ctx, map[string]interface{}{"resource_type": "pods", "resource_name": "web", "namespace": "shop"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if s, _ := json.Marshal(m["searched"]); string(s) != `["shop","web"]` {
		t.Fatalf("searched: %s", s)
	}
	for _, c := range *calls {
		if has(c, "--all-namespaces") {
			t.Fatalf("a scoped grant must not list the whole cluster: %v", c)
		}
	}
}

func TestGetResources_UnknownKind(t *testing.T) {
	fakeKubectl(t, func(args []string) (string, error) {
		v := verb(args)
		if v[0] == "api-resources" {
			return "deployments.apps\npods\nservices\n", nil
		}
		return kubectlErr(`error: the server doesn't have a resource type "deploymnet"`)
	})
	out, err := handleGetResources(context.Background(), map[string]interface{}{"resource_type": "deploymnet"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	kinds, _ := json.Marshal(m["similar_kinds"])
	if m["status"] != "unknown_kind" || m["kind"] != "deploymnet" || !strings.Contains(string(kinds), "deployments.apps") {
		t.Fatalf("result: %s", out)
	}
}

func TestNodeMetrics_Unavailable(t *testing.T) {
	fakeKubectl(t, func(args []string) (string, error) { return kubectlErr("error: Metrics API not available") })
	out, err := handleGetNodeMetrics(context.Background(), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["status"] != "unavailable" || m["feature"] != "metrics-server" || !strings.Contains(m["alternative"].(string), "k8s_describe_resource") {
		t.Fatalf("result: %s", out)
	}
}

func TestPodLogs_FlagsAndGrep(t *testing.T) {
	calls := fakeKubectl(t, func(args []string) (string, error) {
		return "a\nERROR one\nb\nerror two\nerror three\n", nil
	})
	out, err := handleGetPodLogs(context.Background(), map[string]interface{}{
		"pod_name": "web-1", "namespace": "shop", "previous": true, "since": "10m", "all_containers": true, "grep": "error", "tail_lines": 2,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	v := verb((*calls)[0])
	for _, want := range []string{"--previous", "--since=10m", "--all-containers=true", "--prefix", "2000"} {
		if !has(v, want) {
			t.Fatalf("argv missing %s: %v", want, v)
		}
	}
	if has(v, "-c") {
		t.Fatalf("all_containers replaces -c: %v", v)
	}
	want := "# grep \"error\": 3 of 5 lines matched, showing the last 2\nerror two\nerror three"
	if out != want {
		t.Fatalf("grep output:\n%s\nwant:\n%s", out, want)
	}

	calls = fakeKubectl(t, func(args []string) (string, error) { return "x\n", nil })
	if _, err := handleGetPodLogs(context.Background(), map[string]interface{}{"pod_name": "web-1", "namespace": "shop", "container": "app"}, nil); err != nil {
		t.Fatal(err)
	}
	v = verb((*calls)[0])
	if !has(v, "-c") || has(v, "--previous") || has(v, "--prefix") || !has(v, "50") {
		t.Fatalf("plain call unchanged: %v", v)
	}
}

func TestPodLogs_NoPreviousAndContainerRequired(t *testing.T) {
	fakeKubectl(t, func(args []string) (string, error) {
		return kubectlErr(`Error from server (BadRequest): previous terminated container "app" in pod "web-1" not found`)
	})
	out, err := handleGetPodLogs(context.Background(), map[string]interface{}{"pod_name": "web-1", "namespace": "shop", "previous": true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if m := decode(t, out); m["status"] != "no_previous" || m["container"] != "app" {
		t.Fatalf("result: %s", out)
	}

	fakeKubectl(t, func(args []string) (string, error) {
		return kubectlErr(`error: a container name must be specified for pod web-1, choose one of: [app sidecar]`)
	})
	out, err = handleGetPodLogs(context.Background(), map[string]interface{}{"pod_name": "web-1", "namespace": "shop"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	containers, _ := json.Marshal(m["containers"])
	if m["status"] != "container_required" || string(containers) != `["app","sidecar"]` {
		t.Fatalf("result: %s", out)
	}
}

func TestGetEvents_SelectorsAndScope(t *testing.T) {
	seen := fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"items":[],"total":0}` })
	if _, err := handleGetEvents(context.Background(), map[string]interface{}{
		"namespace": "shop", "field_selector": "type=Warning", "kind": "pods", "name": "web-1",
	}, nil); err != nil {
		t.Fatal(err)
	}
	q := (*seen)[0].URL.Query()
	if (*seen)[0].URL.Path != "/api/v1/events" || q.Get("field_selector") != "type=Warning,involvedObject.kind=Pod,involvedObject.name=web-1" ||
		q.Get("namespace") != "shop" || q.Get("with_total") != "1" || q.Get("limit") != "200" {
		t.Fatalf("asked %s", (*seen)[0].URL)
	}

	*seen = nil
	if _, err := handleGetEvents(context.Background(), map[string]interface{}{"namespace": "shop", "all_namespaces": true}, nil); err != nil {
		t.Fatal(err)
	}
	q = (*seen)[0].URL.Query()
	if q.Has("namespace") || q.Has("field_selector") {
		t.Fatalf("all_namespaces wins, no selector when none asked: %s", (*seen)[0].URL)
	}
}

func TestEventKindName(t *testing.T) {
	cases := map[string]string{"pods": "Pod", "Pod": "Pod", "deployment": "Deployment", "ingresses": "Ingress", "hpa": "HorizontalPodAutoscaler", "statefulsets": "StatefulSet", "Rollout": "Rollout"}
	for in, want := range cases {
		if got := eventKindName(in); got != want {
			t.Errorf("eventKindName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestServiceConnectivity_NotFoundSuggests(t *testing.T) {
	fakeKubectl(t, func(args []string) (string, error) {
		v := verb(args)
		switch {
		case v[0] == "get" && v[1] == "svc":
			return kubectlErr(`Error from server (NotFound): services "api" not found`)
		case v[0] == "get" && v[1] == "namespace":
			return kubectlErr(`Error from server (NotFound): namespaces "shp" not found`)
		case v[0] == "get" && v[1] == "services":
			return "shop   api-gateway\nshop   web\n", nil
		}
		return "", nil
	})
	out, err := handleCheckServiceConnectivity(context.Background(), map[string]interface{}{"service_name": "api", "namespace": "shp"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	similar, _ := json.Marshal(m["similar"])
	if m["status"] != "NotFound" || m["namespace_exists"] != false || !strings.Contains(string(similar), "api-gateway") {
		t.Fatalf("result: %s", out)
	}
}

// A Service that could not be read is NotFound only when the cluster says it is not there; what was not read is null.
func TestServiceConnectivity_AServiceThatCouldNotBeReadSaysWhy(t *testing.T) {
	const notRead = `{"endpoints":{"not_ready":null,"ready":null,"total":null},"error":"kubectl failed: %s","namespace":"shop","port_check":{},"ports":null,"service":"web","status":"%s","type":""}`
	for _, c := range []struct{ name, text, want string }{
		{"refused", `Error from server (Forbidden): services is forbidden`, fmt.Sprintf(notRead, `Error from server (Forbidden): services is forbidden`, "Forbidden")},
		{"not answered", `Unable to connect to the server: i/o timeout`, fmt.Sprintf(notRead, `Unable to connect to the server: i/o timeout`, "Unknown")},
		{"another refusal", `error: You must be logged in to the server (Unauthorized)`, fmt.Sprintf(notRead, `error: You must be logged in to the server (Unauthorized)`, "Unknown")},
		{"not there", `Error from server (NotFound): services "web" not found`,
			`{"endpoints":{"not_ready":0,"ready":0,"total":0},"error":"kubectl failed: Error from server (NotFound): services \"web\" not found","namespace":"shop","namespace_exists":true,` +
				`"port_check":{},"ports":[],"searched":"all namespaces","service":"web","similar":[],"status":"NotFound","type":""}`},
	} {
		var asked []string
		fakeKubectl(t, func(a []string) (string, error) {
			v := verb(a)
			asked = append(asked, v[1])
			if v[1] == "svc" {
				return kubectlErr(c.text)
			}
			return "", nil
		})
		out, err := handleCheckServiceConnectivity(context.Background(), map[string]interface{}{"service_name": "web", "namespace": "shop"}, nil)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if out != c.want {
			t.Errorf("%s:\n%s\nwant\n%s", c.name, out, c.want)
		}
		// names that may be meant are looked for only when the Service is not there
		if looked := len(asked) > 1; looked != (c.name == "not there") {
			t.Errorf("%s: reads %v", c.name, asked)
		}
	}

	// the port asked for is kept
	fakeKubectl(t, func([]string) (string, error) {
		return kubectlErr(`Error from server (Forbidden): services is forbidden`)
	})
	out, _ := handleCheckServiceConnectivity(context.Background(), map[string]interface{}{"service_name": "web", "namespace": "shop", "port": "http"}, nil)
	if m := decode(t, out); m["status"] != "Forbidden" || fmt.Sprint(m["port_check"]) != "map[requested:http]" {
		t.Errorf("a port: %s", out)
	}
}

// EndpointSlices that could not be read are not counted: the Service is neither ready nor not ready by them.
func TestServiceConnectivity_EndpointsThatCouldNotBeReadAreNotCounted(t *testing.T) {
	a := map[string]interface{}{"service_name": "web", "namespace": "shop", "port": "http"}
	for _, details := range []string{"", "true"} {
		t.Setenv("AI_TOOL_RESULT_DETAILS", details)
		fakeKubectl(t, serviceWith(func() (string, error) {
			return kubectlErr(`Error from server (Forbidden): endpointslices.discovery.k8s.io is forbidden`)
		}))
		out, err := handleCheckServiceConnectivity(context.Background(), a, nil)
		if err != nil {
			t.Fatal(err)
		}
		const want = `{"endpoints":{"not_ready":null,"ready":null,"total":null},"endpoints_error":"Error from server (Forbidden): endpointslices.discovery.k8s.io is forbidden",` +
			`"namespace":"shop","port_check":{"matched":{"name":"http","port":80,"protocol":"TCP"},"requested":"http"},` +
			`"ports":[{"name":"http","port":80,"protocol":"TCP"}],"service":"web","status":"Unknown","type":"ClusterIP"}`
		if out != want {
			t.Errorf("%q:\n%s\nwant\n%s", details, out, want)
		}
	}
	// slices that are no JSON were not read either
	fakeKubectl(t, serviceWith(func() (string, error) { return "Warning: x", nil }))
	out, _ := handleCheckServiceConnectivity(context.Background(), a, nil)
	m := decode(t, out)
	if text, _ := m["endpoints_error"].(string); m["status"] != "Unknown" || text == "" || fmt.Sprint(m["endpoints"]) != "map[not_ready:<nil> ready:<nil> total:<nil>]" {
		t.Errorf("no JSON: %s", out)
	}
}

// Read, the answer is the bytes it was.
func TestServiceConnectivity_EndpointsThatWereReadAnswerTheBytesTheyDid(t *testing.T) {
	t.Setenv("AI_TOOL_RESULT_DETAILS", "")
	for _, c := range []struct{ name, slices, want string }{
		{"none", `{"items":[]}`, noEndpoint},
		{"one ready", `{"items":[{"endpoints":[{"addresses":["10.0.0.1"]}]}]}`, strings.NewReplacer(`"ready":0,"total":0`, `"ready":1,"total":1`, "NotReady", "Ready").Replace(noEndpoint)},
		{"one not ready", `{"items":[{"endpoints":[{"addresses":["10.0.0.1"],"conditions":{"ready":false}}]}]}`, strings.NewReplacer(`"not_ready":0`, `"not_ready":1`, `"total":0`, `"total":1`).Replace(noEndpoint)},
	} {
		fakeKubectl(t, serviceWith(func() (string, error) { return c.slices, nil }))
		out, err := handleCheckServiceConnectivity(context.Background(), map[string]interface{}{"service_name": "web", "namespace": "shop"}, nil)
		if err != nil || out != c.want {
			t.Errorf("%s: %v %s\nwant %s", c.name, err, out, c.want)
		}
	}
}

// kubectl takes the revision to go back to as --to-revision; status and history take --revision.
func TestRollout_RevisionFlag(t *testing.T) {
	for action, flag := range map[string]string{"undo": "--to-revision", "status": "--revision", "history": "--revision"} {
		calls := fakeKubectl(t, func([]string) (string, error) { return "{}", nil })
		if _, err := handleRollout(ctxFor("c1"), map[string]interface{}{"action": action, "resource_type": "deployment", "resource_name": "web", "namespace": "shop", "revision": 3}, bearer()); err != nil {
			t.Fatal(action, err)
		}
		if got := strings.Join((*calls)[len(*calls)-1], " "); !strings.Contains(got, " "+flag+" 3") {
			t.Errorf("%s: %s", action, got)
		}
	}
}

// An undo to a numbered revision runs only in a named namespace, and names both to kubectl.
func TestRollout_UndoNeedsItsNamespace(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "{}", nil })
	args := map[string]interface{}{"action": "undo", "resource_type": "deployment", "resource_name": "web", "revision": 3}
	if _, err := handleRollout(ctxFor("c1"), args, bearer()); err == nil || !strings.Contains(err.Error(), "no namespace was given") {
		t.Fatalf("without a namespace: %v", err)
	}
	for _, c := range *calls {
		if strings.Contains(strings.Join(c, " "), "rollout undo") {
			t.Fatalf("ran without a namespace: %v", c)
		}
	}
	args["namespace"] = "shop"
	if _, err := handleRollout(ctxFor("c1"), args, bearer()); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join((*calls)[len(*calls)-1], " "); got != "rollout undo deployment/web -n shop --to-revision 3" {
		t.Fatalf("ran %q", got)
	}
}

// A list cut at the output limit is not "nothing matched".
func TestFindResource_ACutListSaysSo(t *testing.T) {
	saved := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = saved })
	outputMaxBytes = 30
	fakeKubectl(t, func([]string) (string, error) { return "shop   cart   <none>\nshop   checkout   <none>\n", nil })
	out, err := handleFindResource(ctxFor("c1"), map[string]interface{}{"query": "checkout", "kinds": []interface{}{"deployments"}}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["truncated"] != true || m["hint"] != findListCutHint || len(m["matches"].([]interface{})) != 0 || !strings.Contains(out, "was cut") {
		t.Fatalf("result: %s", out)
	}
}

// A revision that cannot be read runs nothing: without the number kubectl would undo to the previous one.
func TestRollout_UnreadableRevisionRunsNothing(t *testing.T) {
	undo := func(revision interface{}) (*[][]string, error) {
		calls := fakeKubectl(t, func([]string) (string, error) { return "{}", nil })
		_, err := handleRollout(ctxFor("c1"), map[string]interface{}{"action": "undo", "resource_type": "deployment", "resource_name": "web", "namespace": "shop", "revision": revision}, bearer())
		return calls, err
	}
	for _, bad := range []interface{}{json.Number("3.0"), json.Number("3e0"), "3.0", " 3", "v3", -2, json.Number("-2"), 2.7, 1e30, json.Number("9223372036854775808"), true, []interface{}{3}} {
		if calls, err := undo(bad); !errors.Is(err, errBadRequest) || len(*calls) != 0 || !strings.Contains(err.Error(), "whole number") {
			t.Errorf("%v: %v, ran %v", bad, err, *calls)
		}
	}
	for _, good := range []interface{}{json.Number("3"), "3", 3, float64(3)} {
		calls, err := undo(good)
		if err != nil || !strings.Contains(strings.Join((*calls)[len(*calls)-1], " "), "--to-revision 3") {
			t.Errorf("%v: %v, ran %v", good, err, *calls)
		}
	}
	for _, previous := range []interface{}{nil, 0} {
		calls, err := undo(previous)
		if err != nil || strings.Contains(strings.Join((*calls)[len(*calls)-1], " "), "revision") {
			t.Errorf("%v: %v, ran %v", previous, err, *calls)
		}
	}
}

// A cut list does not stop a namespace of that name from being found.
func TestFindResource_ACutListStillFindsTheNamespace(t *testing.T) {
	saved := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = saved })
	outputMaxBytes = 30
	t.Setenv("AI_FIND_NAMESPACES", "true")
	fakeKubectl(t, func(args []string) (string, error) {
		if slices.Contains(args, "deployments") {
			return "shop   cart   <none>\nshop   checkout   <none>\n", nil
		}
		return "payments\n", nil
	})
	out, err := handleFindResource(ctxFor("c1"), map[string]interface{}{"query": "payments", "kinds": []interface{}{"deployments"}}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if len(m["matches"].([]interface{})) != 1 || m["truncated"] != true || m["hint"] != findNamespaceOnlyHint {
		t.Fatalf("result: %s", out)
	}
}

// Inside one namespace there is nothing narrower to search.
func TestFindResource_ACutListOfOneNamespaceDoesNotSayToNarrow(t *testing.T) {
	saved := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = saved })
	outputMaxBytes = 30
	fakeKubectl(t, func([]string) (string, error) { return "shop   cart   <none>\nshop   checkout   <none>\n", nil })
	out, err := handleFindResource(ctxFor("c1"), map[string]interface{}{"query": "checkout", "namespace": "shop", "kinds": []interface{}{"deployments"}}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if hint := decode(t, out)["hint"].(string); strings.Contains(hint, "search one namespace") || !strings.Contains(hint, "exact name") {
		t.Fatalf("result: %s", out)
	}
}

// The line the cut fell in is half a name and is not read.
func TestFindResource_ACutLineIsNotAName(t *testing.T) {
	saved := outputMaxBytes
	t.Cleanup(func() { outputMaxBytes = saved })
	outputMaxBytes = 33
	fakeKubectl(t, func([]string) (string, error) { return "shop   cart   <none>\nshop   checkout   <none>\n", nil })
	out, err := handleFindResource(ctxFor("c1"), map[string]interface{}{"query": "che", "kinds": []interface{}{"deployments"}}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if len(decode(t, out)["matches"].([]interface{})) != 0 {
		t.Fatalf("result: %s", out)
	}
}
