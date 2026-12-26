package k8s

import (
	"context"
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
