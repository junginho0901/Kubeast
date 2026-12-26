package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type alertingRows struct {
	audit.Store
	rows []audit.Record
}

func (s *alertingRows) Write(_ context.Context, r audit.Record) (int64, error) {
	s.rows = append(s.rows, r)
	return int64(len(s.rows)), nil
}

type alertingFake struct{ stored cluster.Alerting }

func (f *alertingFake) GetAlerting(context.Context, cluster.ID) (cluster.Alerting, error) {
	return f.stored, nil
}

func (f *alertingFake) PutAlerting(_ context.Context, a cluster.Alerting) (cluster.Alerting, error) {
	if a.Version != f.stored.Version {
		return cluster.Alerting{}, cluster.ErrAlertingChanged
	}
	a.Version++
	f.stored = a
	return a, nil
}

func (f *alertingFake) GetStore(context.Context, cluster.ID, cluster.Signal, string) (*cluster.Store, error) {
	return nil, cluster.ErrStoreNotFound
}

// A write, a write over an old version and the refusals that name a value, with what each leaves in the audit row.
func TestClusterAlertingAPI(t *testing.T) {
	admin := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}}}
	rows := &alertingRows{}
	h := &ClustersHandler{auditStore: rows, cfg: config.Config{AlertingMode: "b"}, alerting: &alertingFake{stored: cluster.DefaultAlerting("c")},
		getMeta: func(context.Context, cluster.ID) (*cluster.Meta, error) { return &cluster.Meta{}, nil }}
	put := func(body string) (int, audit.Record) {
		route := chi.NewRouteContext()
		route.URLParams.Add("id", "c")
		r := httptest.NewRequest(http.MethodPut, "/api/v1/clusters/c/alerting", strings.NewReader(body))
		r = r.WithContext(context.WithValue(auth.WithPayload(r.Context(), admin), chi.RouteCtxKey, route))
		w := httptest.NewRecorder()
		h.PutClusterAlerting(w, r)
		return w.Code, rows.rows[len(rows.rows)-1]
	}

	status, row := put(`{"write_target":"direct","am_target":"none","version":0}`)
	if status != 200 || !strings.Contains(string(row.Before), `"export"`) || !strings.Contains(string(row.After), `"direct"`) {
		t.Errorf("write: %d before %s after %s", status, row.Before, row.After)
	}
	if status, row = put(`{"write_target":"export","am_target":"none","version":0}`); status != 409 || row.Result != audit.ResultFailure {
		t.Errorf("old version: %d %+v", status, row)
	}
	for body, after := range map[string]string{
		`{"write_target":"export","am_target":"none","rule_label_key":"a","rule_label_value":"pasted token!"}`: `{"rule_label_value":"refused"}`,
		`{"write_target":"export","am_target":"none","rule_label_key":"pasted"}`:                               `{"rule_label_value":"refused"}`,
		`{"write_target":"export","am_target":"none","rule_label_value":"pasted"}`:                             `{"rule_label_key":"refused"}`,
		`{"write_target":"export","am_target":"none","ruler_store":"pasted-token"}`:                            `{"ruler_store":"refused"}`,
	} {
		status, row = put(body)
		if status != 400 || string(row.After) != after || strings.Contains(string(row.Before)+row.Error, "pasted") {
			t.Errorf("refused value: %d after %s error %q", status, row.After, row.Error)
		}
	}
}

// The paths that end before the database: the mode, the permission, the body, the cluster and the form of the values.
func TestClusterAlertingRefusals(t *testing.T) {
	admin := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"*": {auth.PermClustersList, auth.PermClustersUpdate}}}
	good := `{"write_target":"export","am_target":"none","version":0}`
	for _, c := range []struct {
		name, mode, method, body, cluster string
		who                               auth.TokenPayload
		status                            int
		rows                              []string
	}{
		{"get in mode a", "a", http.MethodGet, "", "c", admin, 404, nil},
		{"put in mode c", "c", http.MethodPut, good, "c", admin, 404, nil},
		{"get without the permission", "b", http.MethodGet, "", "c", auth.TokenPayload{UserID: "u"}, 403, []string{"admin.access.denied"}},
		{"put without the permission", "b", http.MethodPut, good, "c", auth.TokenPayload{UserID: "u"}, 403, []string{"admin.access.denied"}},
		{"a secret name", "b", http.MethodPut, `{"write_auth_secret":"x"}`, "c", admin, 400, nil},
		{"git fields", "b", http.MethodPut, `{"git_repo":"a/b"}`, "c", admin, 400, nil},
		{"pull requests", "b", http.MethodPut, `{"write_target":"pr","am_target":"none"}`, "c", admin, 400, []string{auditAlertTargetUpdate}},
		{"no such cluster", "b", http.MethodPut, good, "gone", admin, 404, []string{auditAlertTargetUpdate}},
	} {
		store := &alertingRows{}
		h := &ClustersHandler{auditStore: store, cfg: config.Config{AlertingMode: c.mode},
			getMeta: func(_ context.Context, id cluster.ID) (*cluster.Meta, error) {
				if id == "gone" {
					return nil, cluster.ErrNotFound
				}
				return &cluster.Meta{}, nil
			}}
		route := chi.NewRouteContext()
		route.URLParams.Add("id", c.cluster)
		r := httptest.NewRequest(c.method, "/api/v1/clusters/"+c.cluster+"/alerting", strings.NewReader(c.body))
		r = r.WithContext(context.WithValue(auth.WithPayload(r.Context(), c.who), chi.RouteCtxKey, route))
		w := httptest.NewRecorder()
		if c.method == http.MethodGet {
			h.GetClusterAlerting(w, r)
		} else {
			h.PutClusterAlerting(w, r)
		}
		if w.Code != c.status {
			t.Errorf("%s: status %d, want %d (%s)", c.name, w.Code, c.status, w.Body)
		}
		var actions []string
		for _, row := range store.rows {
			actions = append(actions, row.Action)
		}
		if strings.Join(actions, ",") != strings.Join(c.rows, ",") {
			t.Errorf("%s: rows %v, want %v", c.name, actions, c.rows)
		}
	}
}
