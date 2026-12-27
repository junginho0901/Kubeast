package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type ruleAudit struct{ rows []audit.Record }

func (a *ruleAudit) Write(_ context.Context, r audit.Record) (int64, error) {
	a.rows = append(a.rows, r)
	return 1, nil
}

type ruleSettings string

func (s ruleSettings) GetAlerting(_ context.Context, id cluster.ID) (cluster.Alerting, error) {
	out := cluster.DefaultAlerting(id)
	out.WriteTarget = string(s)
	return out, nil
}

type ruleTargetFake struct {
	listErr, dryErr error
	dry             int
	states          *k8s.PromRuleList
	objects         []unstructured.Unstructured
	existing        *unstructured.Unstructured
	saveErr         error
	saved, deleted  []*unstructured.Unstructured
	calls           int // every call of the cluster
	truncated       bool
	slowList        bool // the list answers only when its time is over
	proms           []unstructured.Unstructured
	labelsErr       error
}

func (f *ruleTargetFake) RuleObjects(ctx context.Context) ([]unstructured.Unstructured, bool, error) {
	f.calls++
	if f.slowList {
		<-ctx.Done()
		return nil, false, ctx.Err()
	}
	return f.objects, f.truncated, f.listErr
}
func (f *ruleTargetFake) RuleObject(context.Context, string, string) (*unstructured.Unstructured, error) {
	f.calls++
	if f.existing != nil {
		return f.existing.DeepCopy(), nil
	}
	return nil, apierrors.NewNotFound(schema.GroupResource{}, "r")
}
func (f *ruleTargetFake) Prometheuses(context.Context) ([]unstructured.Unstructured, error) {
	return f.proms, nil
}
func (f *ruleTargetFake) NamespaceLabels(context.Context, string) (map[string]string, error) {
	return nil, f.labelsErr
}
func (f *ruleTargetFake) DryRun(context.Context, *unstructured.Unstructured) error {
	f.dry++
	return f.dryErr
}
func (f *ruleTargetFake) Save(ctx context.Context, obj *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	f.calls++
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if f.saveErr != nil {
		return nil, f.saveErr
	}
	f.saved = append(f.saved, obj)
	out := obj.DeepCopy()
	out.SetResourceVersion("8")
	return out, nil
}
func (f *ruleTargetFake) Delete(_ context.Context, obj *unstructured.Unstructured) error {
	f.calls++
	if f.saveErr != nil {
		return f.saveErr
	}
	f.deleted = append(f.deleted, obj)
	return nil
}
func (f *ruleTargetFake) MayWrite(context.Context, string, string, string) (bool, error) {
	return false, nil
}
func (f *ruleTargetFake) States(context.Context) (k8s.PromRuleList, error) {
	if f.states != nil {
		return *f.states, nil
	}
	return k8s.PromRuleList{}, errors.New("store says secret_rule_of_another")
}

const ruleBody = `{"namespace":"shop","name":"r","rules":[{"alert":"A","expr":"up == 0","severity":"info"}]}`

func TestClusterAlertRuleRoutes(t *testing.T) {
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": {permAlertRuleWrite, permAlertEngineRead}}}
	reader := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": {permAlertEngineRead}}}
	limited := writer
	limited.Namespaces = map[string][]string{"c": {"shop"}}
	elsewhere := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"d": {permAlertRuleWrite, permAlertEngineRead}}}
	forbidden := apierrors.NewForbidden(schema.GroupResource{Resource: "prometheusrules"}, "hidden-rule", errors.New("kube-system/hidden-rule"))

	ask := func(h *Handler, serve http.HandlerFunc, who auth.TokenPayload, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/alerting/rules/check", strings.NewReader(body))
		r = r.WithContext(cluster.WithID(auth.WithPayload(r.Context(), who), "c"))
		w := httptest.NewRecorder()
		serve(w, r)
		return w
	}
	newHandler := func(target string, fake *ruleTargetFake) *Handler {
		return &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings(target), alertingTarget: fake}
	}

	for name, c := range map[string]struct {
		route  func(*Handler) http.HandlerFunc
		who    auth.TokenPayload
		status int
	}{
		"list, the objects key alone": {func(h *Handler) http.HandlerFunc { return h.ListClusterAlertRules },
			auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": {auth.PermObjectsRead}}}, 403},
		"list, limited to namespaces":   {func(h *Handler) http.HandlerFunc { return h.ListClusterAlertRules }, limited, 403},
		"list, another cluster's grant": {func(h *Handler) http.HandlerFunc { return h.ListClusterAlertRules }, elsewhere, 403},
		"check, a reader":               {func(h *Handler) http.HandlerFunc { return h.CheckClusterAlertRule }, reader, 403},
		"check, limited":                {func(h *Handler) http.HandlerFunc { return h.CheckClusterAlertRule }, limited, 403},
		"export, a reader":              {func(h *Handler) http.HandlerFunc { return h.ExportClusterAlertRule }, reader, 403},
		"export, limited":               {func(h *Handler) http.HandlerFunc { return h.ExportClusterAlertRule }, limited, 403},
		"export":                        {func(h *Handler) http.HandlerFunc { return h.ExportClusterAlertRule }, writer, 200},
	} {
		if w := ask(newHandler("export", &ruleTargetFake{}), c.route(newHandler("export", &ruleTargetFake{})), c.who, ruleBody); w.Code != c.status {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}

	// list: the person's refusal and the store's failure carry no words of theirs
	h := newHandler("export", &ruleTargetFake{listErr: forbidden})
	if w := ask(h, h.ListClusterAlertRules, reader, ""); w.Code != 403 || strings.Contains(w.Body.String(), "hidden-rule") {
		t.Errorf("list refused: %d %s", w.Code, w.Body)
	}
	h = newHandler("export", &ruleTargetFake{})
	if w := ask(h, h.ListClusterAlertRules, reader, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "state_unknown") || strings.Contains(w.Body.String(), "secret_rule") {
		t.Errorf("list, store down: %d %s", w.Code, w.Body)
	}

	fake := &ruleTargetFake{}
	h = newHandler("export", fake)
	w := ask(h, h.CheckClusterAlertRule, writer, ruleBody)
	var answer struct {
		OK       bool          `json:"ok"`
		YAML     string        `json:"yaml"`
		Warnings []ruleWarning `json:"warnings"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil || w.Code != 200 || !answer.OK || !strings.Contains(answer.YAML, "kind: PrometheusRule") || fake.dry != 0 {
		t.Fatalf("check, export target: %d %s", w.Code, w.Body)
	}
	if len(answer.Warnings) != 1 || answer.Warnings[0].Code != "rbac_denied" {
		t.Errorf("warnings %+v", answer.Warnings)
	}

	// a dry run's words are passed on only to someone who listed the whole cluster's objects
	for _, c := range []struct {
		listErr error
		shown   bool
	}{{nil, true}, {forbidden, false}} {
		fake = &ruleTargetFake{listErr: c.listErr, dryErr: forbidden}
		h = newHandler("direct", fake)
		w = ask(h, h.CheckClusterAlertRule, writer, ruleBody)
		if w.Code != 403 || fake.dry != 1 || strings.Contains(w.Body.String(), "hidden-rule") != c.shown {
			t.Errorf("dry run refused (listed %v): %d %s", c.shown, w.Code, w.Body)
		}
	}

	// a cluster with no store is told apart from a store with no rules, and one without the CRD is said so
	h = newHandler("export", &ruleTargetFake{states: &k8s.PromRuleList{}})
	if w := ask(h, h.ListClusterAlertRules, reader, ""); !strings.Contains(w.Body.String(), "no_metrics_store") {
		t.Errorf("no store: %d %s", w.Code, w.Body)
	}
	h = newHandler("export", &ruleTargetFake{states: &k8s.PromRuleList{Read: true}})
	if w := ask(h, h.ListClusterAlertRules, reader, ""); strings.Contains(w.Body.String(), "no_metrics_store") {
		t.Errorf("an empty store: %d %s", w.Code, w.Body)
	}
	h = newHandler("export", &ruleTargetFake{listErr: apierrors.NewNotFound(schema.GroupResource{}, "")})
	if w := ask(h, h.CheckClusterAlertRule, writer, ruleBody); !strings.Contains(w.Body.String(), "no_prometheusrule_crd") {
		t.Errorf("no CRD: %d %s", w.Code, w.Body)
	}
	// the direct target asks no dry run of a kind the cluster has not
	direct := &ruleTargetFake{listErr: apierrors.NewNotFound(schema.GroupResource{}, ""), dryErr: apierrors.NewNotFound(schema.GroupResource{}, "")}
	h = newHandler("direct", direct)
	if w := ask(h, h.CheckClusterAlertRule, writer, ruleBody); w.Code != 200 || direct.dry != 0 || !strings.Contains(w.Body.String(), "no_prometheusrule_crd") {
		t.Errorf("no CRD, direct: %d %s", w.Code, w.Body)
	}
	// a store that could not be read, or found no room, keeps the rows and calls their state unknown
	object := unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{"groups": []any{map[string]any{"name": "g",
		"rules": []any{map[string]any{"alert": "Kept", "expr": "up == 0"}}}}}}}
	h = newHandler("export", &ruleTargetFake{objects: []unstructured.Unstructured{object}})
	if w := ask(h, h.ListClusterAlertRules, reader, ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"alert":"Kept"`) ||
		!strings.Contains(w.Body.String(), `"loaded":"unknown"`) || !strings.Contains(w.Body.String(), "state_unknown") {
		t.Errorf("list, store refused: %d %s", w.Code, w.Body)
	}

	// one cluster holds at most its share of the places, and another still gets one
	var releases []func()
	for range alertingClusterPlaces {
		release, ok := alertingSlot(httptest.NewRecorder(), "c")
		if !ok {
			t.Fatal("no place")
		}
		releases = append(releases, release)
	}
	if w := ask(h, h.ListClusterAlertRules, reader, ""); w.Code != 429 {
		t.Errorf("past the cluster's share: %d", w.Code)
	}
	if release, ok := alertingSlot(httptest.NewRecorder(), "d"); !ok {
		t.Error("another cluster got no place")
	} else {
		release()
	}
	for _, release := range releases {
		release()
	}

	h = newHandler("export", &ruleTargetFake{})
	if w := ask(h, h.ExportClusterAlertRule, writer, `{"namespace":"shop","bogus":1}`); w.Code != 400 {
		t.Errorf("unknown field: %d", w.Code)
	}
	if w := ask(h, h.ExportClusterAlertRule, writer, `{"name":"`+strings.Repeat("a", alertingBodyMost)+`"}`); w.Code != 413 {
		t.Errorf("too large: %d %s", w.Code, w.Body)
	}
}
