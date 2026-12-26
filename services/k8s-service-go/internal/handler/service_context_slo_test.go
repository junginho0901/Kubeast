package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

const (
	slothList = "/apis/sloth.slok.dev/v1/namespaces/shop/prometheusservicelevels"
	pyrraList = "/apis/pyrra.dev/v1alpha1/namespaces/shop/servicelevelobjectives"
)

// serveSLOs makes the fake cluster serve one SLO group with its list in namespace shop.
func (a *knowledgeAPI) serveSLOs(group, version, resource string, namespaced bool, items ...map[string]any) {
	gv := group + "/" + version
	groups, _ := a.objects["/apis"]["groups"].([]any)
	entry := map[string]any{"groupVersion": gv, "version": version}
	a.objects["/api"] = map[string]any{"kind": "APIVersions", "versions": []any{}}
	a.objects["/apis"] = map[string]any{"kind": "APIGroupList", "apiVersion": "v1",
		"groups": append(groups, map[string]any{"name": group, "versions": []any{entry}, "preferredVersion": entry})}
	a.objects["/apis/"+gv] = map[string]any{"kind": "APIResourceList", "apiVersion": "v1", "groupVersion": gv,
		"resources": []any{map[string]any{"name": resource, "kind": "X", "namespaced": namespaced, "verbs": []any{"get", "list"}}}}
	if items == nil {
		items = []map[string]any{}
	}
	a.objects["/apis/"+gv+"/namespaces/shop/"+resource] = map[string]any{"apiVersion": gv, "kind": "XList", "metadata": map[string]any{}, "items": items}
}

func (a *knowledgeAPI) sloth(items ...map[string]any) {
	a.serveSLOs("sloth.slok.dev", "v1", "prometheusservicelevels", true, items...)
}

func (a *knowledgeAPI) pyrra(items ...map[string]any) {
	a.serveSLOs("pyrra.dev", "v1alpha1", "servicelevelobjectives", true, items...)
}

func slothCR(service string, slos ...map[string]any) map[string]any {
	return map[string]any{"apiVersion": "sloth.slok.dev/v1", "kind": "PrometheusServiceLevel",
		"metadata": map[string]any{"name": "cr", "namespace": "shop"}, "spec": map[string]any{"service": service, "slos": slos}}
}

func objective(name string, v any) map[string]any {
	return map[string]any{"name": name, "objective": v}
}

func pyrraCR(name, app string, target, window any) map[string]any {
	meta := map[string]any{"name": name, "namespace": "shop"}
	if app != "" {
		meta["labels"] = map[string]any{"app.kubernetes.io/name": app}
	}
	return map[string]any{"apiVersion": "pyrra.dev/v1alpha1", "kind": "ServiceLevelObjective",
		"metadata": meta, "spec": map[string]any{"target": target, "window": window}}
}

func sloLines(out k8s.ServiceContext) []string {
	lines := []string{}
	for _, s := range out.SLO {
		lines = append(lines, fmt.Sprintf("%s %s %s %s", s.Source, s.Name, s.Target, s.Window))
	}
	return lines
}

func TestServiceSLO_BothResourcesBesideTheAnnotation(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("slo", "99.90/30d"), nil)
	api.sloth(slothCR("web", objective("availability", 99.9), objective("latency", 99)))
	api.pyrra(pyrraCR("web-errors", "web", "99.5", "4w"), pyrraCR("web-long", "web", "95", "1d12h"))
	out, body := serviceContextOf(t, h, "deployments", "web")
	want := []string{"annotation  99.90 30d", "sloth availability 99.9 ", "sloth latency 99 ", "pyrra web-errors 99.5 4w", "pyrra web-long 95 "}
	if !slices.Equal(sloLines(out), want) || out.SLOMismatch || out.SLOTruncated || len(out.SLOUnread) != 0 {
		t.Fatalf("%s", body)
	}
}

func TestServiceSLO_MismatchIsOfNumbers(t *testing.T) {
	for annotation, mismatch := range map[string]bool{"99.90/30d": false, "99/30d": true, "": false, "nonsense": false} {
		h, api := newKnowledgeRig(t)
		set := map[string]string{}
		if annotation != "" {
			set = annotated("slo", annotation)
		}
		api.put("deployments", "web", "", set, nil)
		api.pyrra(pyrraCR("a", "web", "99.9", "4w"))
		if out, body := serviceContextOf(t, h, "deployments", "web"); out.SLOMismatch != mismatch {
			t.Errorf("%q: %s", annotation, body)
		}
	}
}

// Only the app's own name joins an SLO: the workload's label, else its name, matched whole.
func TestServiceSLO_OnlyTheAppsOwn(t *testing.T) {
	for _, tc := range []struct {
		label string // app.kubernetes.io/name of the workload
		app   string
	}{{"", "web"}, {"api", "api"}} {
		h, api := newKnowledgeRig(t)
		labels := map[string]string{}
		if tc.label != "" {
			labels["app.kubernetes.io/name"] = tc.label
		}
		api.put("deployments", "web", "", nil, labels)
		api.sloth(slothCR("web", objective("s-web", 99)), slothCR("api", objective("s-api", 99)), slothCR("web-2", objective("s-other", 99)),
			slothCR("WEB", objective("s-case", 99)))
		byName := pyrraCR("api", "", "99", "4w")
		byName["spec"].(map[string]any)["service"] = tc.app
		api.pyrra(pyrraCR("p-web", "web", "99", "4w"), pyrraCR("p-api", "api", "99", "4w"), pyrraCR("p-other", "web-2", "99", "4w"), byName)
		out, body := serviceContextOf(t, h, "deployments", "web")
		want := []string{"sloth s-" + tc.app + " 99 ", "pyrra p-" + tc.app + " 99 4w"}
		if !slices.Equal(sloLines(out), want) {
			t.Errorf("label %q: %s", tc.label, body)
		}
	}
}

// The lists are of the workload's namespace alone, one page each, as gets of the pod's way up are.
func TestServiceSLO_CallsOfOneAnswer(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("pods", "p", "apps/v1/ReplicaSet/rs", nil, nil)
	api.put("replicasets", "rs", "apps/v1/Deployment/web", nil, nil)
	api.put("deployments", "web", "", nil, nil)
	api.sloth()
	api.pyrra()
	serviceContextOf(t, h, "pods", "p")
	want := []string{"GET /api/v1/namespaces/shop/pods/p", "GET /apis/apps/v1/namespaces/shop/replicasets/rs",
		"GET /apis/apps/v1/namespaces/shop/deployments/web", "GET " + slothList, "GET " + pyrraList}
	if !slices.Equal(api.calls, want) {
		t.Fatalf("calls %q", api.calls)
	}
	if !slices.Equal(api.limits, []string{"500", "500"}) {
		t.Fatalf("limits %q", api.limits)
	}
	first := len(api.discovery)
	api.calls = nil
	serviceContextOf(t, h, "pods", "p")
	if len(api.calls) != 5 || len(api.discovery) != first {
		t.Fatalf("again: calls %q, discovery %q", api.calls, api.discovery[first:])
	}
	t.Logf("discovery of the first answer: %q", api.discovery)
}

// A cluster without the resources: two gets of nothing but the object, and no word about SLOs.
func TestServiceSLO_NotServed(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("slo", "99/30d"), nil)
	out, body := serviceContextOf(t, h, "deployments", "web")
	if len(api.calls) != 1 || len(out.SLO) != 1 || len(out.SLOUnread) != 0 || out.SLOMismatch {
		t.Fatalf("calls %q: %s", api.calls, body)
	}
	first := len(api.discovery)
	serviceContextOf(t, h, "deployments", "web")
	if len(api.discovery) != first {
		t.Fatalf("asked again within a minute: %q", api.discovery[first:])
	}
	t.Logf("discovery of a cluster without them: %q", api.discovery)
}

func TestServiceSLO_AClusterScopedResourceOfTheNameIsNotRead(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", nil, nil)
	api.serveSLOs("pyrra.dev", "v1alpha1", "servicelevelobjectives", false, pyrraCR("a", "web", "99", "4w"))
	out, body := serviceContextOf(t, h, "deployments", "web")
	if len(api.calls) != 1 || out.SLO != nil || len(out.SLOUnread) != 0 {
		t.Fatalf("calls %q: %s", api.calls, body)
	}
}

func TestServiceSLO_AResourceThatCannotBeReadIsNamed(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("owner", "payments"), nil)
	api.sloth(slothCR("web", objective("a", 99)))
	api.pyrra(pyrraCR("b", "web", "99", "4w"))
	api.forbidden[slothList] = true
	out, body := serviceContextOf(t, h, "deployments", "web")
	if !slices.Equal(out.SLOUnread, []string{"sloth"}) || !slices.Equal(sloLines(out), []string{"pyrra b 99 4w"}) || out.Owner == nil {
		t.Fatalf("%s", body)
	}
	api.failing = pyrraList
	out, body = serviceContextOf(t, h, "deployments", "web")
	if !slices.Equal(out.SLOUnread, []string{"sloth", "pyrra"}) || out.SLO != nil || out.Owner == nil {
		t.Fatalf("%s", body)
	}
	// the definition is gone though its version is still known
	delete(api.objects, pyrraList)
	api.failing = ""
	out, body = serviceContextOf(t, h, "deployments", "web")
	if !slices.Equal(out.SLOUnread, []string{"sloth"}) || out.SLO != nil {
		t.Fatalf("%s", body)
	}
}

// A resource of another shape or with text a person cannot see adds no line, and its text is nowhere in the answer.
func TestServiceSLO_OtherShapesAndTextAreLeftOut(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", nil, nil)
	hidden := "evil\u202ename"
	long := strings.Repeat("n", 129)
	key := "AKIAIOSFODNN7EXAMPLE"
	noSpec := slothCR("web")
	delete(noSpec, "spec")
	textSpec := slothCR("web")
	textSpec["spec"] = "web"
	mapSLOs := slothCR("web")
	mapSLOs["spec"].(map[string]any)["slos"] = map[string]any{"name": "a"}
	textSLOs := slothCR("web")
	textSLOs["spec"].(map[string]any)["slos"] = []any{"a", nil, 5}
	listService := slothCR("web", objective("a", 99))
	listService["spec"].(map[string]any)["service"] = []any{"web"}
	api.sloth(noSpec, textSpec, mapSLOs, textSLOs, listService, slothCR("web",
		objective(hidden, 99), objective(long, 99), objective(key, 99), objective("", 99), objective(" padded", 99),
		map[string]any{"name": 7, "objective": 99}, map[string]any{"name": "no-objective"}, objective("text", "99.9"),
		objective("zero", 0), objective("over", 100.1), objective("negative", -1), objective("tiny", 1e-300),
		objective(strings.Repeat("n", 128), 100)))
	api.pyrra(pyrraCR(hidden, "web", "99", "4w"), pyrraCR(long, "web", "99", "4w"), pyrraCR("number", "web", 99, "4w"),
		pyrraCR("word", "web", "high", "4w"), pyrraCR("nan", "web", "NaN", "4w"), pyrraCR("inf", "web", "Inf", "4w"),
		pyrraCR("big", "web", "101", "4w"), pyrraCR("odd-window", "web", "99", "<b>"), pyrraCR("number-window", "web", "99", 4),
		pyrraCR("years", "web", "99", "1y"), pyrraCR("rewritten", "web", "+99.50", "4w"))
	out, body := serviceContextOf(t, h, "deployments", "web")
	want := []string{"sloth " + strings.Repeat("n", 128) + " 100 ", "pyrra odd-window 99 ", "pyrra number-window 99 ",
		"pyrra years 99 ", "pyrra rewritten 99.5 4w"}
	if !slices.Equal(sloLines(out), want) || len(out.SLOUnread) != 0 {
		t.Fatalf("%s", body)
	}
	for _, text := range []string{"evil", long, key, "padded", "<b>"} {
		if strings.Contains(body, text) {
			t.Errorf("%q is in the answer", text)
		}
	}
}

func TestServiceSLO_TwentyLinesAndOnePage(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("slo", "99/30d"), nil)
	var many []map[string]any
	for i := range 19 {
		many = append(many, objective(fmt.Sprintf("s%02d", i), 98))
	}
	api.sloth(slothCR("web", many...))
	out, body := serviceContextOf(t, h, "deployments", "web")
	if len(out.SLO) != 20 || out.SLOTruncated {
		t.Fatalf("%s", body)
	}
	// the one that agrees with the annotation is past the twentieth line
	api.sloth(slothCR("web", append(many, objective("agrees", 99))...))
	out, body = serviceContextOf(t, h, "deployments", "web")
	if len(out.SLO) != 20 || !out.SLOTruncated || out.SLOMismatch || out.SLO[0].Source != "annotation" {
		t.Fatalf("%s", body)
	}
	api.sloth()
	api.objects[slothList]["metadata"] = map[string]any{"continue": "more"}
	out, body = serviceContextOf(t, h, "deployments", "web")
	if !out.SLOTruncated {
		t.Fatalf("a page left unread: %s", body)
	}
}

func labelled(cr map[string]any, labels map[string]any) map[string]any {
	cr["metadata"].(map[string]any)["labels"] = labels
	return cr
}

func sloResources(out k8s.ServiceContext) []string {
	names := []string{}
	for _, s := range out.SLO {
		names = append(names, s.Source+" "+s.Resource)
	}
	return names
}

// Two installs of one chart share the app's name; the instance label keeps each one's SLOs its own.
func TestServiceSLO_AnotherInstanceOfTheApp(t *testing.T) {
	h, api := newKnowledgeRig(t)
	redis := func(instance string) map[string]string {
		labels := map[string]string{"app.kubernetes.io/name": "redis"}
		if instance != "" {
			labels["app.kubernetes.io/instance"] = instance
		}
		return labels
	}
	api.put("statefulsets", "session-redis", "", nil, redis("session"))
	api.put("statefulsets", "lone-redis", "", nil, redis(""))
	of := func(name, instance string) map[string]any {
		cr := slothCR("redis", objective("a", 99))
		meta := cr["metadata"].(map[string]any)
		meta["name"] = name
		if instance != "" {
			meta["labels"] = map[string]any{"app.kubernetes.io/instance": instance}
		}
		return cr
	}
	api.sloth(of("cart", "cart"), of("session", "session"), of("either", ""))
	both := func(name, instance string) map[string]any {
		return labelled(pyrraCR(name, "redis", "99", "4w"), map[string]any{"app.kubernetes.io/name": "redis", "app.kubernetes.io/instance": instance})
	}
	api.pyrra(both("cart-redis", "cart"), both("session-redis", "session"), pyrraCR("either-redis", "redis", "99", "4w"))
	out, body := serviceContextOf(t, h, "statefulsets", "session-redis")
	want := []string{"sloth session", "sloth either", "pyrra session-redis", "pyrra either-redis"}
	if !slices.Equal(sloResources(out), want) {
		t.Errorf("session: %s", body)
	}
	// a workload that names no instance is joined to all of them, each told apart by its resource
	out, body = serviceContextOf(t, h, "statefulsets", "lone-redis")
	want = []string{"sloth cart", "sloth session", "sloth either", "pyrra cart-redis", "pyrra session-redis", "pyrra either-redis"}
	if !slices.Equal(sloResources(out), want) {
		t.Errorf("lone: %s", body)
	}
}

// A line says which resource declares it, under the same rule of text.
func TestServiceSLO_TheResourceOfALine(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("slo", "99/30d"), nil)
	named := func(name string) map[string]any {
		cr := slothCR("web", objective("a", 99))
		cr["metadata"].(map[string]any)["name"] = name
		return cr
	}
	api.sloth(named("web-slo"), named("hid\u202eden"), named(strings.Repeat("n", 129)))
	out, body := serviceContextOf(t, h, "deployments", "web")
	if !slices.Equal(sloResources(out), []string{"annotation ", "sloth web-slo"}) || strings.Contains(body, `"resource":""`) || strings.Contains(body, "hid") {
		t.Fatalf("%s", body)
	}
}

// What was not read may agree with the annotation, so no difference is claimed.
func TestServiceSLO_NoMismatchOfAPartialRead(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("slo", "99.9/30d"), nil)
	api.sloth(slothCR("web", objective("a", 99.9)))
	api.pyrra(pyrraCR("b", "web", "95", "4w"))
	api.forbidden[slothList] = true
	if out, body := serviceContextOf(t, h, "deployments", "web"); out.SLOMismatch || len(out.SLO) != 2 {
		t.Errorf("unread: %s", body)
	}
	api.forbidden[slothList] = false
	api.sloth(slothCR("web", objective("a", 95)))
	api.objects[slothList]["metadata"] = map[string]any{"continue": "more"}
	if out, body := serviceContextOf(t, h, "deployments", "web"); out.SLOMismatch || !out.SLOTruncated {
		t.Errorf("first page: %s", body)
	}
	api.objects[slothList]["metadata"] = map[string]any{}
	if out, body := serviceContextOf(t, h, "deployments", "web"); !out.SLOMismatch {
		t.Errorf("all read: %s", body)
	}
}

func TestServiceSLO_ASlowListLeavesTheRestInTime(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", annotated("owner", "payments"), nil)
	api.sloth()
	api.pyrra()
	api.slow = slothList
	began := time.Now()
	out, body := serviceContextOf(t, h, "deployments", "web")
	if took := time.Since(began); took > 5*time.Second || out.Owner == nil || !slices.Equal(out.SLOUnread, []string{"sloth", "pyrra"}) {
		t.Fatalf("after %s: %s", took, body)
	}
}

// A definition that moved to another version is found again at the answer after the one that missed it.
func TestServiceSLO_ANewVersionOfTheDefinition(t *testing.T) {
	h, api := newKnowledgeRig(t)
	api.put("deployments", "web", "", nil, nil)
	api.pyrra(pyrraCR("old", "web", "99", "4w"))
	if out, body := serviceContextOf(t, h, "deployments", "web"); len(out.SLO) != 1 {
		t.Fatalf("%s", body)
	}
	delete(api.objects, pyrraList)
	delete(api.objects, "/apis")
	delete(api.objects, "/apis/pyrra.dev/v1alpha1")
	api.serveSLOs("pyrra.dev", "v1", "servicelevelobjectives", true, pyrraCR("new", "web", "99", "4w"))
	if out, body := serviceContextOf(t, h, "deployments", "web"); out.SLO != nil || len(out.SLOUnread) != 0 {
		t.Fatalf("the miss: %s", body)
	}
	if out, body := serviceContextOf(t, h, "deployments", "web"); !slices.Equal(sloResources(out), []string{"pyrra new"}) {
		t.Fatalf("after it: %s", body)
	}
}

// Each list is sent as the signed-in person.
func TestServiceSLO_ReadsAsThePerson(t *testing.T) {
	h, api := newKnowledgeRig(t, k8s.ServiceOptions{Impersonation: true})
	api.put("deployments", "web", "", nil, nil)
	api.sloth()
	api.pyrra()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/service-context?resource_type=deployments&resource_name=web&namespace=shop", nil)
	viewer := auth.TokenPayload{UserID: "u1", Email: "dev@example.com", Perms: auth.PermissionMatrix{"c": {"resource.*.read"}}, Roles: map[string]string{"c": "Read"}}
	req = req.WithContext(auth.WithPayload(cluster.WithID(req.Context(), "c"), viewer))
	rec := httptest.NewRecorder()
	h.GetServiceContext(rec, req)
	var out k8s.ServiceContext
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK || len(out.SLOUnread) != 0 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	if len(api.users) != 3 || slices.Contains(api.users, "") {
		t.Fatalf("impersonated %q of %q", api.users, api.calls)
	}
}

// slo=false is for a caller that keeps no SLO: no list and no discovery before one, where the resources are served or not.
func TestServiceSLO_NotAskedFor(t *testing.T) {
	for _, served := range []bool{true, false} {
		h, api := newKnowledgeRig(t)
		api.put("deployments", "web", "", annotated("slo", "99/30d"), nil)
		if served {
			api.sloth()
			api.pyrra()
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/service-context?resource_type=deployments&resource_name=web&namespace=shop&slo=false", nil)
		rec := httptest.NewRecorder()
		h.GetServiceContext(rec, req.WithContext(cluster.WithID(req.Context(), "c")))
		var out k8s.ServiceContext
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("served %v: status %d, %v: %s", served, rec.Code, err, rec.Body.String())
		}
		// the annotation's SLO is part of the workload, which was read anyway
		if len(api.calls) != 1 || len(api.discovery) != 0 || len(out.SLO) != 1 || len(out.SLOUnread) != 0 {
			t.Fatalf("served %v: calls %q, discovery %q: %s", served, api.calls, api.discovery, rec.Body.String())
		}
	}
}
