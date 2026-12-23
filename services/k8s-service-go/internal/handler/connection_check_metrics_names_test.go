package handler

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A check of a cluster whose saved metrics label name is the label the namespace scope is written with says, on the
// metric_presence row, that the name is not used; a name that is used leaves the row as it was.
func TestConnectionCheck_MetricPresenceSaysWhenTheSavedMetricsNameIsNotUsed(t *testing.T) {
	press := func(names string) connectioncheck.Row {
		api := &fakeAPI{stores: true}
		srv := httptest.NewServer(api)
		t.Cleanup(srv.Close)
		blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", srv.URL, 1)
		reg := &versionedRegistry{canIRegistry: canIRegistry{blob: blob}}
		reg.set(names)
		svc, err := k8s.NewService(context.Background(), reg, false, nil, k8s.ServiceOptions{})
		if err != nil {
			t.Fatal(err)
		}
		forgetConnectionChecks()
		t.Cleanup(forgetConnectionChecks)
		h := &Handler{svc: svc}
		h.cfg.AIEnabled, h.cfg.AlertInvestigationEnabled, h.cfg.ImpersonationEnabled = true, true, true
		ctx := cluster.WithID(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u0", Perms: auth.PermissionMatrix{"*": {auth.PermClustersCreate}}}), "c")
		h.svc.PrometheusStatus(ctx)
		return checkRow(decodeCheck(t, askConnectionCheck(h, auth.PermClustersUpdate)), "metric_presence")
	}
	const note = "saved label names are not used"
	ignored := press(`{"metrics":{"cluster":"` + k8s.PrometheusNamespaceLabelName() + `"}}`)
	if ignored.ID != "metric_presence" || ignored.State != connectioncheck.Warn || !strings.Contains(ignored.Detail, note) {
		t.Fatalf("a name the scope is written with: %+v", ignored)
	}
	used := press(`{"metrics":{"cluster":"k8s_cluster_name"}}`)
	if used.ID != "metric_presence" || strings.Contains(used.Detail, note) {
		t.Fatalf("a name that is used: %+v", used)
	}
}
