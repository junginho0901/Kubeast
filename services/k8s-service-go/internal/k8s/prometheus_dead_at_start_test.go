package k8s

import (
	"context"
	"testing"
)

// A Kubeast that starts while the cluster's Prometheus is down says it does not answer, not that there is none.
func TestPrometheusDiscovery_AServiceThatDoesNotAnswerIsNotNone(t *testing.T) {
	promDiscoveryEnv(t)
	cs, srv := newPromServer(t, true, false)
	srv.mu.Lock()
	srv.down = true
	srv.mu.Unlock()
	s := newPromService(cs, nil)
	if !promAvailable(s) {
		t.Fatal("a Prometheus that is down reads as none")
	}
	if st := s.PrometheusStatus(context.Background()); st["unanswered"] != true {
		t.Errorf("status of the Service that is down: %v", st)
	}
}

// A Service found on the API server's refusal alone is not said to answer.
func TestPrometheusStatus_ARefusedServiceIsNotVerified(t *testing.T) {
	promDiscoveryEnv(t)
	cs, _ := newPromServer(t, true, true)
	s := newPromService(cs, nil)
	if st := s.PrometheusStatus(context.Background()); st["unverified"] != true {
		t.Errorf("status of a refused Service: %v", st)
	}
}

// With more than one Service that looks like a Prometheus, the status says how many others there are.
func TestPrometheusStatus_SaysHowManyOtherServicesThereAre(t *testing.T) {
	promDiscoveryEnv(t)
	cs, srv := newPromServer(t, true, false)
	srv.mu.Lock()
	srv.second = 200
	srv.mu.Unlock()
	s := newPromService(cs, nil)
	if st := s.PrometheusStatus(context.Background()); st["others"] != 1 {
		t.Errorf("status with two candidates: %v", st)
	}
}
