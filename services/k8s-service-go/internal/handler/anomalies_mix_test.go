package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

// The narrowing's log checks take the branch of the cluster's store kind, not the deployment's.
func TestAnomalyLogChecksFollowTheClustersKind(t *testing.T) {
	for _, c := range []struct {
		def, otherKind         string
		lokiCluster, vlCluster string
	}{
		{"loki", "victorialogs", "self", "other"},
		{"victorialogs", "loki", "other", "self"},
	} {
		f, loki, vl := mixedHandler(t, c.def, c.otherKind, 0)
		f.h.cfg = config.Config{AnomalyRankEnabled: true}
		f.h.anomalySrc = &fakeAnomalies{}
		f.h.anomalyNow = func() time.Time { return anomalyNow }
		run := func(id string) {
			w := httptest.NewRecorder()
			f.h.GetNamespaceAnomalies(w, logSearchRequestAs("/api/v1/namespaces/shop/anomalies", id, "shop", podReader))
			if w.Code != http.StatusOK {
				t.Fatalf("%s: %d %s", id, w.Code, w.Body)
			}
		}
		run(c.lokiCluster)
		if l, v := len(loki.taken()), len(vl.taken()); l == 0 || v != 0 {
			t.Errorf("default %s, Loki cluster %s: %d Loki reads, %d VictoriaLogs reads", c.def, c.lokiCluster, l, v)
		}
		run(c.vlCluster)
		if l, v := len(loki.taken()), len(vl.taken()); l != 0 || v == 0 {
			t.Errorf("default %s, VictoriaLogs cluster %s: %d Loki reads, %d VictoriaLogs reads", c.def, c.vlCluster, l, v)
		}
	}
}
