package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerting"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func ruleObjectOf(name, version string, labels map[string]any, alert string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{"apiVersion": "monitoring.coreos.com/v1", "kind": "PrometheusRule",
		"metadata": map[string]any{"namespace": "shop", "name": name, "uid": "u-1", "resourceVersion": version, "labels": labels,
			"annotations": map[string]any{"team": "kept", "kubeast.io/template-rule-keys": "old"}},
		"spec": map[string]any{"groups": []any{map[string]any{"name": name, "rules": []any{map[string]any{"alert": alert, "expr": "up == 0"}}}}}}}
}

// edited is ruleObjectOf after someone changed its spec by hand: change gets the group and its one rule.
func edited(change func(spec, group, rule map[string]any)) *unstructured.Unstructured {
	o := ruleObjectOf("r", "7", map[string]any{"app.kubernetes.io/managed-by": "kubeast"}, "A")
	spec := o.Object["spec"].(map[string]any)
	group := spec["groups"].([]any)[0].(map[string]any)
	change(spec, group, group["rules"].([]any)[0].(map[string]any))
	return o
}

// writeRule sends one PUT or DELETE of shop/r in cluster, through a router so the path's names are read.
func writeRule(h *Handler, who auth.TokenPayload, in cluster.ID, method, target, body string) *httptest.ResponseRecorder {
	router := chi.NewRouter()
	router.Put("/api/v1/alerting/rules/{namespace}/{name}", h.PutClusterAlertRule)
	router.Delete("/api/v1/alerting/rules/{namespace}/{name}", h.DeleteClusterAlertRule)
	router.Get("/api/v1/alerting/rules/{namespace}/{name}", h.GetClusterAlertRule)
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	r = r.WithContext(cluster.WithID(auth.WithPayload(r.Context(), who), in))
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	return w
}

func TestClusterAlertRuleWrites(t *testing.T) {
	const path = "/api/v1/alerting/rules/shop/r"
	writer := auth.TokenPayload{UserID: "u9", Perms: auth.PermissionMatrix{"c": {permAlertRuleWrite, permAlertEngineRead}}}
	body := func(version, more string) string {
		return `{"namespace":"shop","name":"r","rules":[{"alert":"A","expr":"up == 0","severity":"info","summary":"words_of_the_rule"}],"source":"panel","resourceVersion":"` + version + `"` + more + `}`
	}
	mine := map[string]any{"app.kubernetes.io/managed-by": "kubeast", "team": "a"}
	gone := schema.GroupResource{Resource: "prometheusrules"}

	for name, c := range map[string]struct {
		fake    *ruleTargetFake
		method  string
		target  string // the write target of the cluster; "" is direct
		path    string
		body    string
		status  int
		reason  string // in the answer
		row     string // in the row's after or error
		written int    // saves and deletes
	}{
		"create":                     {fake: &ruleTargetFake{}, method: "PUT", body: body("", ""), status: 201, row: `"op":"create"`, written: 1},
		"create, the name is taken":  {fake: &ruleTargetFake{saveErr: apierrors.NewAlreadyExists(gone, "r")}, method: "PUT", body: body("", ""), status: 409, reason: "exists"},
		"update":                     {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A")}, method: "PUT", body: body("7", ""), status: 200, row: `"op":"update"`, written: 1},
		"update, changed since read": {fake: &ruleTargetFake{existing: ruleObjectOf("r", "9", mine, "A")}, method: "PUT", body: body("7", ""), status: 409, reason: "conflict"},
		"update, changed in between": {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A"), saveErr: apierrors.NewConflict(gone, "r", errors.New("x"))}, method: "PUT", body: body("7", ""), status: 409, reason: "conflict"},
		"update, deleted since read": {fake: &ruleTargetFake{}, method: "PUT", body: body("7", ""), status: 409, reason: "conflict"},
		"update, a chart's object":   {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", map[string]any{"app.kubernetes.io/managed-by": "Helm"}, "A")}, method: "PUT", body: body("7", ""), status: 409, reason: "not_managed"},
		"update, Flux applies it": {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", map[string]any{"app.kubernetes.io/managed-by": "kubeast",
			"kustomize.toolkit.fluxcd.io/name": "apps"}, "A")}, method: "PUT", body: body("7", ""), status: 409, reason: "gitops_managed"},
		"duplicate name":            {fake: &ruleTargetFake{objects: []unstructured.Unstructured{*ruleObjectOf("other", "1", nil, "A")}}, method: "PUT", body: body("", ""), status: 409, reason: "duplicate_alertname"},
		"duplicate name, confirmed": {fake: &ruleTargetFake{objects: []unstructured.Unstructured{*ruleObjectOf("other", "1", nil, "A")}}, method: "PUT", body: body("", `,"confirmDuplicate":true`), status: 201, written: 1},
		"the cluster refuses":       {fake: &ruleTargetFake{saveErr: apierrors.NewForbidden(gone, "r", errors.New("words_of_the_cluster"))}, method: "PUT", body: body("", `,"confirmDuplicate":true`), status: 403, reason: "forbidden"},
		"export target":             {fake: &ruleTargetFake{}, method: "PUT", target: "export", body: body("", ""), status: 409, reason: "write_target"},
		// what the body may not carry
		"a YAML":            {fake: &ruleTargetFake{}, method: "PUT", body: `{"yaml":"a\n---\nb"}`, status: 400, row: `{"body":"refused"}`},
		"another kind":      {fake: &ruleTargetFake{}, method: "PUT", body: body("", `,"kind":"Secret"`), status: 400, row: `{"body":"refused"}`},
		"a recording rule":  {fake: &ruleTargetFake{}, method: "PUT", body: `{"namespace":"shop","name":"r","rules":[{"record":"x","expr":"up"}]}`, status: 400, row: `{"body":"refused"}`},
		"another namespace": {fake: &ruleTargetFake{}, method: "PUT", body: strings.Replace(body("", ""), `"shop"`, `"kube-system"`, 1), status: 400, row: `{"namespace":"refused"}`},
		"another name":      {fake: &ruleTargetFake{}, method: "PUT", body: strings.Replace(body("", ""), `"name":"r"`, `"name":"../x"`, 1), status: 400, row: `{"name":"refused"}`},
		"a bad expression":  {fake: &ruleTargetFake{}, method: "PUT", body: strings.Replace(body("", ""), "up == 0", "secret_typo ==", 1), status: 400, row: `{"rules[0].expr":"refused"}`},

		// an answer that never came may have been stored
		"create, no answer":      {fake: &ruleTargetFake{saveErr: context.DeadlineExceeded}, method: "PUT", body: body("", ""), status: 504, reason: "unanswered"},
		"create, no CRD":         {fake: &ruleTargetFake{listErr: apierrors.NewNotFound(gone, "")}, method: "PUT", body: body("", ""), status: 400, reason: "no_prometheusrule_crd"},
		"delete, no answer":      {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A"), saveErr: errors.New("connection reset")}, method: "DELETE", path: path + "?resourceVersion=7", status: 504, reason: "unanswered"},
		"create, a server error": {fake: &ruleTargetFake{saveErr: apierrors.NewInternalError(errors.New("etcdserver: request timed out"))}, method: "PUT", body: body("", ""), status: 504, reason: "unanswered"},
		"update, unavailable":    {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A"), saveErr: apierrors.NewServiceUnavailable("x")}, method: "PUT", body: body("7", ""), status: 504, reason: "unanswered"},
		"delete, a server error": {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A"), saveErr: apierrors.NewInternalError(errors.New("x"))}, method: "DELETE", path: path + "?resourceVersion=7", status: 504, reason: "unanswered"},
		"delete, gone since":     {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A"), saveErr: apierrors.NewNotFound(gone, "r")}, method: "DELETE", path: path + "?resourceVersion=7", status: 404, reason: "not_found"},

		"delete":                  {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "Gone")}, method: "DELETE", path: path + "?resourceVersion=7", status: 200, row: `"alerts":["Gone"]`, written: 1},
		"delete, no version":      {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", mine, "A")}, method: "DELETE", status: 400, row: `{"resourceVersion":"refused"}`},
		"delete, another version": {fake: &ruleTargetFake{existing: ruleObjectOf("r", "9", mine, "A")}, method: "DELETE", path: path + "?resourceVersion=7", status: 409, reason: "conflict"},
		"delete, not there":       {fake: &ruleTargetFake{}, method: "DELETE", path: path + "?resourceVersion=7", status: 404, reason: "not_found"},
		"delete, made by hand":    {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", nil, "A")}, method: "DELETE", path: path + "?resourceVersion=7", status: 409, reason: "not_managed"},
		"delete, Flux applies it": {fake: &ruleTargetFake{existing: ruleObjectOf("r", "7", map[string]any{"app.kubernetes.io/managed-by": "kubeast", "helm.toolkit.fluxcd.io/name": "x"}, "A")}, method: "DELETE", path: path + "?resourceVersion=7", status: 409, reason: "gitops_managed"},
		"delete, pr target":       {fake: &ruleTargetFake{}, method: "DELETE", target: "pr", path: path + "?resourceVersion=7", status: 409, reason: "write_target"},
	} {
		t.Run(name, func(t *testing.T) {
			if c.target == "" {
				c.target = "direct"
			}
			if c.path == "" {
				c.path = path
			}
			store := &ruleAudit{}
			h := &Handler{auditStore: store, alertingSettings: ruleSettings(c.target), alertingTarget: c.fake}
			w := writeRule(h, writer, "c", c.method, c.path, c.body)
			if w.Code != c.status || (c.reason != "" && !strings.Contains(w.Body.String(), `"reason":"`+c.reason+`"`)) {
				t.Fatalf("%d %s", w.Code, w.Body)
			}
			if got := len(c.fake.saved) + len(c.fake.deleted); got != c.written {
				t.Errorf("%d writes, want %d", got, c.written)
			}
			action := "alert.rule.apply"
			if c.method == "DELETE" {
				action = "alert.rule.delete"
			}
			if len(store.rows) != 1 || store.rows[0].Action != action || store.rows[0].TargetType != "prometheusrule" || store.rows[0].TargetID != "shop/r" {
				t.Fatalf("rows %+v", store.rows)
			}
			row := string(store.rows[0].After) + " " + store.rows[0].Error
			if !strings.Contains(row, c.row) || (c.status >= 400) != (store.rows[0].Error != "") {
				t.Errorf("row %s", row)
			}
			for _, secret := range []string{"words_of", "secret_typo", "up == 0", "kube-system", "../x", "Secret"} {
				if strings.Contains(row, secret) {
					t.Errorf("the row holds %q: %s", secret, row)
				}
			}
		})
	}

	// what a person added by hand is neither replaced nor deleted
	for name, change := range map[string]func(spec, group, rule map[string]any){
		"a rule label":     func(_, _, r map[string]any) { r["labels"] = map[string]any{"team": "payments"} },
		"keep_firing_for":  func(_, _, r map[string]any) { r["keep_firing_for"] = "10m" },
		"an annotation":    func(_, _, r map[string]any) { r["annotations"] = map[string]any{"dashboard": "x"} },
		"a recording rule": func(_, g, r map[string]any) { g["rules"] = []any{r, map[string]any{"record": "a:b", "expr": "up"}} },
		"a second group": func(s, g, _ map[string]any) {
			s["groups"] = []any{g, map[string]any{"name": "more", "rules": []any{}}}
		},
		"a group limit":    func(_, g, _ map[string]any) { g["limit"] = int64(5) },
		"an interval":      func(_, g, _ map[string]any) { g["interval"] = "1m" },
		"a group renamed":  func(_, g, _ map[string]any) { g["name"] = "other" },
		"a number as expr": func(_, _, r map[string]any) { r["expr"] = int64(1) },
	} {
		for method, target := range map[string]string{"PUT": path, "DELETE": path + "?resourceVersion=7"} {
			fake := &ruleTargetFake{existing: edited(change)}
			h := &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings("direct"), alertingTarget: fake}
			w := writeRule(h, writer, "c", method, target, body("7", ""))
			if w.Code != 409 || !strings.Contains(w.Body.String(), `"reason":"unsupported_fields"`) || len(fake.saved)+len(fake.deleted) != 0 {
				t.Errorf("%s, %s: %d %s", name, method, w.Code, w.Body)
			}
		}
		if ok, field := alerting.Editable(edited(change), false, "direct", "c"); ok || field == "" {
			t.Errorf("%s: the list calls it editable", name)
		}
	}

	// more object labels than an input takes: a save would answer 400, so it is not called editable
	crowded := edited(func(_, _, _ map[string]any) {})
	labels := crowded.GetLabels()
	for i := range alerting.MaxLabels + 1 {
		labels[fmt.Sprintf("l%d", i)] = "x"
	}
	crowded.SetLabels(labels)
	if ok, field := alerting.Editable(crowded, false, "direct", "c"); ok || field != "metadata.labels" {
		t.Errorf("crowded labels: %v %q", ok, field)
	}

	// the object Kubeast renders is read back as the input that made it
	full := alerting.Input{Namespace: "shop", Name: "r", Source: "panel", RuleKeys: []string{"k1"}, Labels: map[string]string{"release": "x"},
		Rules: []alerting.Rule{{Alert: "A", Expr: "up == 0", For: "10m", Severity: "info", Summary: "s", Description: "d", Runbook: "https://example.com/r"}}}
	object, err := alerting.Object(full, "c")
	if err != nil {
		t.Fatal(err)
	}
	made := &unstructured.Unstructured{Object: object}
	if back, field := alerting.Read(made, ""); field != "" || !reflect.DeepEqual(back, full) {
		t.Errorf("read back %q %+v", field, back)
	}
	one := &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings("direct"), alertingTarget: &ruleTargetFake{existing: made}}
	router := chi.NewRouter()
	router.Get("/api/v1/alerting/rules/{namespace}/{name}", one.GetClusterAlertRule)
	for in, want := range map[cluster.ID]int{"c": 200, "d": 403} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r = r.WithContext(cluster.WithID(auth.WithPayload(r.Context(), writer), in))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want || (want == 200 && (!strings.Contains(w.Body.String(), `"runbook":"https://example.com/r"`) || !strings.Contains(w.Body.String(), `"editable":true`))) {
			t.Errorf("get in %s: %d %s", in, w.Code, w.Body)
		}
	}

	// a list that fails, is cut or takes its whole time does not stop the save, and says the names were not checked
	defer func(d time.Duration) { duplicateListTimeout = d }(duplicateListTimeout)
	duplicateListTimeout = 20 * time.Millisecond
	for name, fake := range map[string]*ruleTargetFake{
		"refused": {listErr: apierrors.NewForbidden(gone, "", errors.New("x"))},
		"cut":     {truncated: true},
		"slow":    {slowList: true},
	} {
		h := &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings("direct"), alertingTarget: fake}
		if w := writeRule(h, writer, "c", "PUT", path, body("", "")); w.Code != 201 || !strings.Contains(w.Body.String(), "duplicates_unchecked") {
			t.Errorf("list %s: %d %s", name, w.Code, w.Body)
		}
	}

	// a label that would hand the object to Flux is refused
	if _, problems := alerting.Normalize(alerting.Input{Namespace: "shop", Name: "r", Labels: map[string]string{"kustomize.toolkit.fluxcd.io/name": "x"},
		Rules: full.Rules}, ""); len(problems) != 1 || problems[0].Code != "reserved" {
		t.Errorf("a Flux label: %+v", problems)
	}

	// what a create and an update send
	fake := &ruleTargetFake{}
	h := &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings("direct"), alertingTarget: fake}
	if w := writeRule(h, writer, "c", "PUT", path, body("", "")); !strings.Contains(w.Body.String(), `"loaded":"pending"`) || !strings.Contains(w.Body.String(), `"resourceVersion":"8"`) {
		t.Errorf("create: %s", w.Body)
	}
	if got := fake.saved[0].GetAnnotations(); got["kubeast.io/last-editor"] != "u9" || got["kubeast.io/cluster"] != "c" || fake.saved[0].GetResourceVersion() != "" {
		t.Errorf("create sends %v", fake.saved[0].Object)
	}
	fake.existing = ruleObjectOf("r", "7", mine, "Old")
	writeRule(h, writer, "c", "PUT", path, body("7", ""))
	sent := fake.saved[1]
	if notes := sent.GetAnnotations(); sent.GetUID() != "u-1" || sent.GetResourceVersion() != "7" || sent.GetLabels()["team"] != "a" ||
		notes["team"] != "kept" || notes["kubeast.io/template-rule-keys"] != "" {
		t.Errorf("update sends %v", sent.Object)
	}
	if rules, _, _ := unstructured.NestedSlice(sent.Object, "spec", "groups"); len(rules) != 1 || strings.Contains(strings.Join(sent.GetFinalizers(), ""), "x") {
		t.Errorf("spec %v", rules)
	}
}

// No write reaches a cluster without the permission on the whole of that cluster.
func TestClusterAlertRuleWritesAskTheCluster(t *testing.T) {
	both := []string{permAlertRuleWrite, permAlertEngineRead}
	limited := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": both}, Namespaces: map[string][]string{"c": {"shop"}}}
	for name, c := range map[string]struct {
		who auth.TokenPayload
		in  cluster.ID
	}{
		"a reader":                   {auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": {permAlertEngineRead}}}, "c"},
		"limited to the namespace":   {limited, "c"},
		"a grant of another cluster": {auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": both}}, "d"},
	} {
		targets := map[string]string{"PUT": "/api/v1/alerting/rules/shop/r", "DELETE": "/api/v1/alerting/rules/shop/r?resourceVersion=1"}
		if name != "a reader" {
			targets["GET"] = "/api/v1/alerting/rules/shop/r"
		}
		for method, target := range targets {
			fake := &ruleTargetFake{}
			h := &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings("direct"), alertingTarget: fake}
			w := writeRule(h, c.who, c.in, method, target, `{"namespace":"shop","name":"r","rules":[{"alert":"A","expr":"up == 0","severity":"info"}]}`)
			if w.Code != http.StatusForbidden || fake.calls != 0 {
				t.Errorf("%s, %s: %d with %d calls", name, method, w.Code, fake.calls)
			}
		}
	}
}
