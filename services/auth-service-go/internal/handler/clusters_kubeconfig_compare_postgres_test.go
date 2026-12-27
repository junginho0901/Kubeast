package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// These run against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset).

// notComparedRows are the success rows of replacements accepted without a comparison.
func notComparedRows(store *memAuditStore) (n int) {
	for _, r := range store.written {
		if r.Result == audit.ResultSuccess && strings.Contains(string(r.After), `"same_cluster":"not_compared"`) {
			n++
		}
	}
	return n
}

func TestPostgresKubeconfigAcceptedWithoutComparingStoresTheUID(t *testing.T) {
	h, store, _, id := labelNamesHandler(t)
	p := &uidProbe{registered: "fail", next: "u-1"}
	h.cfg.K8sServiceURL = p.serve(t)
	ctx := context.Background()
	uid := func() string {
		got, err := h.registry.ClusterUID(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	wantStatus(t, "asked", patchClusterAs(h, id, compareBody(false)), http.StatusConflict)
	if uid() != "" {
		t.Fatal("a UID was stored before the person accepted")
	}
	wantStatus(t, "accepted", patchClusterAs(h, id, compareBody(true)), http.StatusOK)
	if uid() != "u-1" || notComparedRows(store) != 1 {
		t.Fatalf("uid %q, rows %+v", uid(), store.written)
	}
	// from here it is compared: the same cluster goes through unasked, another is refused
	asked := p.registeredAsked.Load()
	wantStatus(t, "same", patchClusterAs(h, id, compareBody(false)), http.StatusOK)
	wantStatus(t, "rename", patchClusterAs(h, id, `{"display_name":"Renamed"}`), http.StatusOK)
	if p.registeredAsked.Load() != asked || notComparedRows(store) != 1 {
		t.Fatalf("stored kubeconfig read %d times more, rows %d", p.registeredAsked.Load()-asked, notComparedRows(store))
	}
	p.next = "u-2"
	wantStatus(t, "another", patchClusterAs(h, id, compareBody(true)), http.StatusConflict)

	// a new kubeconfig that reads no UID, accepted: the stored one stays. A field that is refused is refused before the
	// person is asked, and nothing is replaced
	p.next = ""
	refused := func(accept bool) string {
		return strings.Replace(compareBody(accept), `{`, `{"prometheus_cluster_label":"a b",`, 1)
	}
	wantStatus(t, "refused, not asked", patchClusterAs(h, id, refused(false)), http.StatusBadRequest)
	wantStatus(t, "accepted then refused", patchClusterAs(h, id, refused(true)), http.StatusBadRequest)
	if uid() != "u-1" || notComparedRows(store) != 1 {
		t.Fatalf("uid %q, rows %+v", uid(), store.written)
	}
}

func TestPostgresKubeconfigOfARowWithoutUIDFillsItWhenTheStoredOneAnswers(t *testing.T) {
	h, store, _, id := labelNamesHandler(t)
	p := &uidProbe{registered: "u-1", next: "u-1"}
	h.cfg.K8sServiceURL = p.serve(t)
	wantStatus(t, "same as the stored kubeconfig reads", patchClusterAs(h, id, compareBody(false)), http.StatusOK)
	got, err := h.registry.ClusterUID(context.Background(), cluster.ID(id))
	if err != nil || got != "u-1" || notComparedRows(store) != 0 {
		t.Fatalf("uid %q %v, rows %+v", got, err, store.written)
	}
}

func TestPostgresKubeconfigAcceptedNamesTheOtherRegistration(t *testing.T) {
	h, store, _, id := labelNamesHandler(t)
	p := &uidProbe{registered: "fail", next: "u-other"}
	h.cfg.K8sServiceURL = p.serve(t)
	h.clusterIDByUID = func(context.Context, string) (cluster.ID, error) { return "other", nil }
	wantStatus(t, "accepted", patchClusterAs(h, id, compareBody(true)), http.StatusOK)
	for _, r := range store.written {
		if r.Result == audit.ResultSuccess && strings.Contains(string(r.After), `"registered_as":"other"`) {
			return
		}
	}
	t.Fatalf("rows %+v", store.written)
}
