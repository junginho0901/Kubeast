package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A change that would leave a metrics Service with a cluster value or tenant is answered 400 before anything is saved.
func TestUpdateClusterRefusesAClusterValueOnAMetricsService(t *testing.T) {
	ch := &ClustersHandler{auditStore: &memAuditStore{}, getMeta: func(context.Context, cluster.ID) (*cluster.Meta, error) {
		return &cluster.Meta{PrometheusService: "monitoring/thanos-query:9090"}, nil
	}}
	for field, body := range map[string]string{
		"prometheus_cluster_label: ": `{"prometheus_cluster_label":"alpha"}`,
		"prometheus_tenant: ":        `{"prometheus_tenant":"team-a"}`,
	} {
		r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/c1", strings.NewReader(body))
		r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
			UserID: "a1", Email: "a1@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}},
		}))
		w := httptest.NewRecorder()
		ch.UpdateCluster(w, r)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), field) {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
	}
}

func TestTheOldPrometheusServiceTakesNoClusterValueOrTenant(t *testing.T) {
	const svc = "monitoring/thanos-query:9090"
	for _, c := range []struct{ url, service, label, tenant, want string }{
		{"", svc, "alpha", "", "prometheus_cluster_label: "},
		{"", svc, "", "team-a", "prometheus_tenant: "},
		{"", svc, "", "", ""},
		{"https://m.example", svc, "alpha", "team-a", ""},
		{"", "", "alpha", "", ""},
		{"", "", "", "team-a", "prometheus_tenant: "},
	} {
		got := metricsServiceValueProblem(c.url, c.service, c.label, c.tenant)
		if (c.want == "") != (got == "") || !strings.HasPrefix(got, c.want) {
			t.Errorf("url %q service %q label %q tenant %q: %q, want %q", c.url, c.service, c.label, c.tenant, got, c.want)
		}
	}
}

// A tenant already saved with no URL and no Service does not stop a change of the other fields; a change that makes
// that state, or sends the tenant, is refused.
func TestATenantSavedAloneDoesNotStopOtherChanges(t *testing.T) {
	str := func(s string) *string { return &s }
	orphan := &cluster.Meta{PrometheusTenant: "team-a"}
	named := &cluster.Meta{PrometheusURL: "https://m.example", PrometheusTenant: "team-a"}
	for i, c := range []struct {
		before                      *cluster.Meta
		url, service, label, tenant *string
		refused                     bool
	}{
		{before: orphan, label: str("alpha")},
		{before: orphan, service: str("")},
		{before: orphan, tenant: str("team-a"), refused: true},
		{before: orphan, service: str("monitoring/p:9090"), refused: true},
		{before: named, url: str(""), refused: true},
		{before: &cluster.Meta{}, tenant: str("team-a"), refused: true},
	} {
		if got := metricsChangeProblem(c.before, c.url, c.service, c.label, c.tenant); (got != "") != c.refused {
			t.Errorf("%d: %q", i, got)
		}
	}
}

// The update handler lets a change of another field past the rule when a tenant was saved alone. With no registry
// behind the handler, the save itself is not reached.
func TestUpdateClusterPassesATenantSavedAlone(t *testing.T) {
	ch := &ClustersHandler{auditStore: &memAuditStore{}, getMeta: func(context.Context, cluster.ID) (*cluster.Meta, error) {
		return &cluster.Meta{PrometheusTenant: "team-a"}, nil
	}}
	r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/c1", strings.NewReader(`{"prometheus_cluster_label":"alpha"}`))
	r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
		UserID: "a1", Email: "a1@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}},
	}))
	w := httptest.NewRecorder()
	func() {
		defer func() { _ = recover() }()
		ch.UpdateCluster(w, r)
	}()
	if strings.Contains(w.Body.String(), "prometheus_tenant: ") {
		t.Errorf("%d %s", w.Code, w.Body)
	}
}
