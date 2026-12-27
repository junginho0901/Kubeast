package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

const compareKubeconfig = `apiVersion: v1
kind: Config
current-context: c
clusters:
- name: c
  cluster: {server: "https://10.0.0.2:6443"}
users:
- name: u
  user: {token: kubeconfig-secret-value}
contexts:
- name: c
  context: {cluster: c, user: u}
`

// uidProbe stands for k8s-service: what each of the two kubeconfigs reads as the kube-system UID. "fail" answers an
// error, "" a probe that read no UID. registeredAsked counts the reads made with the stored kubeconfig.
type uidProbe struct {
	registered, next string
	registeredAsked  atomic.Int32
}

func (p *uidProbe) serve(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid := p.next
		switch {
		case strings.HasSuffix(r.URL.Path, "/invalidate"):
			w.WriteHeader(http.StatusNoContent)
			return
		case r.URL.Path != "/internal/clusters/validate":
			p.registeredAsked.Add(1)
			uid = p.registered
		}
		if uid == "fail" {
			http.Error(w, `{"detail":"no answer"}`, http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(`{"server_version":"v1.35.0","server":"https://10.0.0.2:6443","uid":` + strconv.Quote(uid) + `}`))
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func compareBody(accept bool) string {
	body := map[string]any{"kubeconfig": compareKubeconfig}
	if accept {
		body["accept_uncompared_kubeconfig"] = true
	}
	b, _ := json.Marshal(body)
	return string(b)
}

func compareHandler(t *testing.T, stored string, storedErr error, p *uidProbe) (*ClustersHandler, *memAuditStore) {
	store := &memAuditStore{}
	return &ClustersHandler{
		auditStore: store, cfg: config.Config{K8sServiceURL: p.serve(t)},
		getMeta: func(context.Context, cluster.ID) (*cluster.Meta, error) {
			return &cluster.Meta{Mode: cluster.ModeExternal, APIServerURL: "https://10.0.0.1:6443"}, nil
		},
		clusterUID: func(context.Context, cluster.ID) (string, error) { return stored, storedErr },
		clusterIDByUID: func(_ context.Context, uid string) (cluster.ID, error) {
			if uid == "u-other" {
				return "other", nil
			}
			return "", cluster.ErrNotFound
		},
	}, store
}

func TestUpdateCluster_KubeconfigNotComparedAsks(t *testing.T) {
	for _, c := range []struct {
		name                     string
		stored, registered, next string
		unread                   []string
		as                       string
		probes                   int32
	}{
		{"registered unknown", "", "", "u-new", []string{"registered"}, "", 1},
		{"stored kubeconfig does not answer", "", "fail", "u-other", []string{"registered"}, "other", 1},
		{"new unreadable", "u-1", "", "", []string{"new"}, "", 0},
		{"neither", "", "", "", []string{"registered", "new"}, "", 1},
	} {
		p := &uidProbe{registered: c.registered, next: c.next}
		h, store := compareHandler(t, c.stored, nil, p)
		w := patchClusterAs(h, "c1", compareBody(false))
		var got struct {
			Code             string   `json:"code"`
			Detail           string   `json:"detail"`
			Unread           []string `json:"unread"`
			RegisteredServer string   `json:"registered_server"`
			NewServer        string   `json:"new_server"`
			RegisteredAs     string   `json:"registered_as"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &got)
		if w.Code != http.StatusConflict || got.Code != "cluster_not_compared" || !strings.Contains(got.Detail, "accept_uncompared_kubeconfig: true") ||
			strings.Join(got.Unread, ",") != strings.Join(c.unread, ",") || got.RegisteredServer != "https://10.0.0.1:6443" ||
			got.NewServer != "https://10.0.0.2:6443" || got.RegisteredAs != c.as {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body)
		}
		if p.registeredAsked.Load() != c.probes {
			t.Errorf("%s: the stored kubeconfig was read %d times", c.name, p.registeredAsked.Load())
		}
		if len(store.written) != 1 || store.written[0].Result != audit.ResultFailure {
			t.Errorf("%s: rows %+v", c.name, store.written)
		}
		if len(store.written) == 1 && strings.Contains(string(store.written[0].After), `"registered_as":"other"`) != (c.as != "") {
			t.Errorf("%s: row %s", c.name, store.written[0].After)
		}
		for _, row := range store.written {
			if strings.Contains(w.Body.String()+string(row.After)+row.Error, "kubeconfig-secret-value") {
				t.Errorf("%s: kubeconfig content shown", c.name)
			}
		}
	}
}

func TestUpdateCluster_KubeconfigOfAnotherClusterIsRefused(t *testing.T) {
	for name, stored := range map[string]string{"stored UID": "u-1", "read with the stored kubeconfig": ""} {
		p := &uidProbe{registered: "u-1", next: "u-2"}
		h, _ := compareHandler(t, stored, nil, p)
		for _, accept := range []bool{false, true} {
			w := patchClusterAs(h, "c1", compareBody(accept))
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "different cluster") {
				t.Errorf("%s accept=%v: %d %s", name, accept, w.Code, w.Body)
			}
		}
	}
}

func TestUpdateCluster_KubeconfigNeedsTheStoredUIDRead(t *testing.T) {
	p := &uidProbe{next: "u-1"}
	h, store := compareHandler(t, "", errors.New("database is down"), p)
	if w := patchClusterAs(h, "c1", compareBody(true)); w.Code != http.StatusInternalServerError {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if len(store.written) != 1 || store.written[0].Result != audit.ResultFailure {
		t.Fatalf("rows %+v", store.written)
	}
}
