package k8s

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// A Service that answers is taken over one the API server only refused to reach, within a namespace and across the searches.
func TestPrometheusDiscovery_AnAnsweringServiceBeforeARefusedOne(t *testing.T) {
	promDiscoveryEnv(t)
	cs, srv := newPromServer(t, true, true)
	srv.mu.Lock()
	srv.second = 200
	srv.mu.Unlock()
	if st := newPromService(cs, nil).PrometheusStatus(context.Background()); st["endpoint"] != "monitoring/prometheus-nodeport:9090 (via K8s API proxy)" {
		t.Errorf("same namespace: %v", st)
	}
	cs, srv = newPromServer(t, true, false)
	srv.mu.Lock()
	srv.labelled, srv.labelledRefused = true, true
	srv.mu.Unlock()
	if st := newPromService(cs, nil).PrometheusStatus(context.Background()); st["endpoint"] != "monitoring/prometheus:9090 (via K8s API proxy)" {
		t.Errorf("label before name: %v", st)
	}
}

func TestCostDiscovery_AnAnsweringServiceBeforeARefusedOne(t *testing.T) {
	s, srv := newCostServer(t, true)
	srv.healthz403, srv.kubecost = true, true
	st := s.CostStatus(context.Background())
	if st["endpoint"] != "kubecost/kubecost-opencost:9003 (via K8s API proxy)" {
		t.Errorf("status = %v", st)
	}
}

// The Service marked for Kubeast is the one the operator chose: while it does not answer, no other is read in its place,
// and the reads say why. One that was answering and stops is kept the same way.
func TestPrometheusDiscovery_TheMarkedServiceIsNotReplacedWhenItDoesNotAnswer(t *testing.T) {
	for name, first := range map[string]int{"down when found": http.StatusServiceUnavailable, "goes down": http.StatusOK} {
		promDiscoveryEnv(t)
		cs, srv := newPromServer(t, false, false)
		srv.mu.Lock()
		srv.marked, srv.labelled = first, true
		srv.mu.Unlock()
		s := newPromService(cs, nil)
		s.PrometheusStatus(context.Background())
		srv.mu.Lock()
		srv.marked = http.StatusServiceUnavailable
		srv.mu.Unlock()
		passPromTime(s, promCacheTTL)
		st := s.PrometheusStatus(context.Background())
		if st["endpoint"] != "o11y/mine:9090 (via K8s API proxy)" || st["unanswered"] != true {
			t.Errorf("%s: status = %v", name, st)
		}
		if _, err := s.PrometheusQueryRaw(context.Background(), "up"); err == nil || !strings.Contains(err.Error(), "503") {
			t.Errorf("%s: query err = %v", name, err)
		}
	}
}
