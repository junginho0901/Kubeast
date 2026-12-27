package handler

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// These run against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset).

// A save with a new kubeconfig that is refused: what the request alone shows is refused before the kubeconfig is
// replaced; what only the row change finds is answered and recorded as refused with the kubeconfig replaced.
func TestPostgresRefusedSaveWithANewKubeconfig(t *testing.T) {
	h, rows, _, id := labelNamesHandler(t)
	h.cfg.K8sServiceURL = acceptingProbe(t, "https://10.0.0.1:6443")
	wantStatus(t, "set", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090","prometheus_auth":{"type":"bearer","token":"t"}}`), 200)
	held := func() string {
		v, err := h.secrets.(*cluster.FilesystemSecretStore).ReadKubeconfig(context.Background(), cluster.KubeconfigName(h.secrets, id))
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	stale := func(m cluster.Meta) func(context.Context, cluster.ID) (*cluster.Meta, error) {
		return func(context.Context, cluster.ID) (*cluster.Meta, error) { c := m; return &c, nil }
	}
	old := cluster.Meta{PrometheusURL: "http://old.example.com:9090", PrometheusAuth: true}
	for _, c := range []struct {
		name, rest string
		read       func(context.Context, cluster.ID) (*cluster.Meta, error)
		status     int
		replaced   bool
	}{
		{"saved", `"display_name":"x"`, nil, 200, true},
		{"moved", `"prometheus_url":"http://other.example.com:9090"`, nil, 400, false},
		{"bad-url", `"prometheus_url":"not a url"`, nil, 400, false},
		{"bad-label", `"prometheus_cluster_label":"a b"`, nil, 400, false},
		{"bad-auth", `"prometheus_auth":{"type":"nope"}`, nil, 400, false},
		{"bad-log-auth", `"log_search_auth":{"type":"nope"}`, nil, 400, false},
		{"bad-trace-auth", `"trace_store_auth":{"type":"nope"}`, nil, 400, false},
		{"moved-race", `"prometheus_url":"http://other.example.com:9090"`, stale(cluster.Meta{}), 400, true},
		{"auth-alone-race", `"prometheus_auth":{"type":"bearer","token":"u"}`, stale(old), 409, true},
		{"seen-race", `"prometheus_url_seen":"http://old.example.com:9090","prometheus_auth":{"type":"bearer","token":"u"}`, stale(old), 409, true},
	} {
		h.getMeta = c.read
		rows.written = nil
		kubeconfig, _ := json.Marshal("apiVersion: v1\nkind: Config\nclusters: []\nusers: []\n# " + c.name + "\n")
		w := patchClusterAs(h, id, `{"kubeconfig":`+string(kubeconfig)+`,`+c.rest+`}`)
		wantStatus(t, c.name, w, c.status)
		if got := strings.Contains(held(), "# "+c.name+"\n"); got != c.replaced {
			t.Errorf("%s: kubeconfig replaced = %v, want %v", c.name, got, c.replaced)
		}
		var body map[string]string
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		said := body["kubeconfig_replaced"] == "true" && strings.Contains(body["detail"], "new kubeconfig was saved")
		if said != (c.replaced && c.status != 200) {
			t.Errorf("%s: the answer %s, want it to say replaced = %v", c.name, w.Body, c.replaced)
		}
		want := 0
		if c.replaced {
			want = 1
		}
		if got := replacementRows(rows); got != want {
			t.Errorf("%s: %d rows of the replacement, want %d: %+v", c.name, got, want, rows.written)
		}
	}
}

func replacementRows(store *memAuditStore) (n int) {
	for _, r := range store.written {
		if r.Result == audit.ResultSuccess && strings.Contains(string(r.After), `"kubeconfig":"replace"`) {
			n++
		}
	}
	return n
}

// A replacement accepted without a comparison and then refused by the row change has its one row.
func TestPostgresUncomparedKubeconfigOfARefusedSaveHasItsRow(t *testing.T) {
	h, rows, _, id := labelNamesHandler(t)
	p := &uidProbe{registered: "u-1", next: ""}
	h.cfg.K8sServiceURL = p.serve(t)
	wantStatus(t, "set", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090"}`), 200)
	h.getMeta = func(context.Context, cluster.ID) (*cluster.Meta, error) {
		return &cluster.Meta{PrometheusURL: "http://old.example.com:9090"}, nil
	}
	rows.written = nil
	body := strings.Replace(compareBody(true), `{`, `{"prometheus_auth":{"type":"bearer","token":"u"},`, 1)
	wantStatus(t, "refused by the row change", patchClusterAs(h, id, body), 409)
	if replacementRows(rows) != 1 || notComparedRows(rows) != 1 {
		t.Fatalf("rows %+v", rows.written)
	}
}
