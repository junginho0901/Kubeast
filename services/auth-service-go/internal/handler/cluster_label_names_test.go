package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func patchCluster(h *ClustersHandler, body string, perms ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/b", strings.NewReader(body))
	r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
		UserID: "a1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": perms},
	}))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", "b")
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
	w := httptest.NewRecorder()
	h.UpdateCluster(w, r)
	return w
}

// A refused name never reaches the registry: 400 with the path, and a failure row of the update action that names the
// field and not the value.
func TestUpdateCluster_LabelNamesRefusedIs400WithAFailureRow(t *testing.T) {
	for _, body := range []string{
		`{"label_names":{"logs":{"kind":"loki","namespace":"ns\"}"}}}`,
		`{"label_names":{"traces":{"namespace":"a,b"}}}`,
		`{"label_names":{"metrics":{"cluster":"__name__"}}}`,
		`{"label_names":{"logs":{"namespace":"namespace"}}}`,
		`{"label_names":{"nodes":{"cluster":"x"}}}`,
		`{"label_names":{"profiles":{"cluster":"x","nope":1}}}`,
	} {
		store := &memAuditStore{}
		h := &ClustersHandler{auditStore: store}
		var w *httptest.ResponseRecorder
		if reachedTheRegistry(func() { w = patchCluster(h, body, auth.PermClustersUpdate) }) {
			t.Fatalf("%s went on to the registry", body)
		}
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "label_names") {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
		if len(store.written) != 1 || store.written[0].Action != "admin.cluster.update" || store.written[0].Result != audit.ResultFailure ||
			!strings.Contains(string(store.written[0].After), `"label_names":"refused"`) {
			t.Fatalf("%s: rows %+v", body, store.written)
		}
		// the answer names the path and the value; the row names the field only
		if row := string(store.written[0].After) + store.written[0].Error; strings.Contains(row, "k-8") || strings.Contains(row, `ns\"}`) || strings.Contains(row, "a,b") || strings.Contains(row, "__name__") {
			t.Fatalf("%s: the row repeats the refused value: %s %s", body, store.written[0].After, store.written[0].Error)
		}
	}
}

// Names are a change of the cluster: whoever may only create clusters is refused.
func TestUpdateCluster_LabelNamesNeedUpdatePermission(t *testing.T) {
	h := &ClustersHandler{auditStore: &memAuditStore{}}
	w := patchCluster(h, `{"label_names":{"logs":{"kind":"loki","namespace":"namespace"}}}`, auth.PermClustersCreate)
	if w.Code != http.StatusForbidden {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// Good names go on to the registry, and a patch with none of them is read as before.
func TestUpdateCluster_LabelNamesGoOnToTheStore(t *testing.T) {
	for _, body := range []string{
		`{"label_names":{"logs":{"kind":"loki","namespace":"namespace","pod":"pod","container":"container"}}}`,
		`{"label_names":{"logs":null}}`,
		`{"label_names":{"traces":{"namespace":"namespace"},"metrics":{"cluster":"k8s_cluster_name"},"profiles":{"service":"app"}}}`,
		`{"display_name":"Prod"}`,
	} {
		h := &ClustersHandler{auditStore: &memAuditStore{}}
		var w *httptest.ResponseRecorder
		if !reachedTheRegistry(func() { w = patchCluster(h, body, auth.PermClustersUpdate) }) {
			t.Errorf("%s was refused: %d %s", body, w.Code, w.Body.String())
		}
	}
}

// A mark a person could not read (a colour with no label, a long label) never reaches the registry: 400 naming the field,
// and a failure row that names the field and not the value.
func TestUpdateCluster_DisplayMarkRefusedIs400WithAFailureRow(t *testing.T) {
	for _, body := range []string{
		`{"display_mark":{"color":"red"}}`,
		`{"display_mark":{"color":"red","label":" "}}`,
		`{"display_mark":{"color":"red","label":"12345678901234567"}}`,
		`{"display_mark":{"color":"blue","label":"prod-secret-name"}}`,
		`{"display_mark":{"color":"red","label":"a\nb"}}`,
		`{"display_mark":{"color":"red","label":"x","size":3}}`,
	} {
		store := &memAuditStore{}
		h := &ClustersHandler{auditStore: store}
		var w *httptest.ResponseRecorder
		if reachedTheRegistry(func() { w = patchCluster(h, body, auth.PermClustersUpdate) }) {
			t.Fatalf("%s went on to the registry", body)
		}
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "display_mark") {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
		if len(store.written) != 1 || store.written[0].Action != "admin.cluster.update" || store.written[0].Result != audit.ResultFailure ||
			!strings.Contains(string(store.written[0].After), `"display_mark":"refused"`) {
			t.Fatalf("%s: rows %+v", body, store.written)
		}
		if row := string(store.written[0].After) + store.written[0].Error; strings.Contains(row, "prod-secret-name") {
			t.Fatalf("%s: the row repeats the label: %s", body, row)
		}
	}
}

// Setting or clearing a mark is a change of the cluster: whoever may only create clusters is refused.
func TestUpdateCluster_DisplayMarkNeedsUpdatePermission(t *testing.T) {
	h := &ClustersHandler{auditStore: &memAuditStore{}}
	for _, body := range []string{`{"display_mark":{"color":"red","label":"PROD"}}`, `{"display_mark":null}`} {
		if w := patchCluster(h, body, auth.PermClustersCreate); w.Code != http.StatusForbidden {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
}

// A good mark, and null to clear it, go on to the registry.
func TestUpdateCluster_DisplayMarkGoesOnToTheStore(t *testing.T) {
	for _, body := range []string{
		`{"display_mark":{"color":"red","label":"PROD"}}`,
		`{"display_mark":{"color":"gray","label":" 한글 "}}`,
		`{"display_mark":null}`,
	} {
		h := &ClustersHandler{auditStore: &memAuditStore{}}
		var w *httptest.ResponseRecorder
		if !reachedTheRegistry(func() { w = patchCluster(h, body, auth.PermClustersUpdate) }) {
			t.Errorf("%s was refused: %d %s", body, w.Code, w.Body.String())
		}
	}
}
