package k8s

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/discovery"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// onceDiscovery answers its first read with pods and Rollouts and fails every one after.
type onceDiscovery struct {
	discovery.DiscoveryInterface
	reads int
}

func (d *onceDiscovery) ServerGroupsAndResources() ([]*metav1.APIGroup, []*metav1.APIResourceList, error) {
	d.reads++
	if d.reads > 1 {
		return nil, nil, errors.New("the api server did not answer")
	}
	return nil, []*metav1.APIResourceList{
		{GroupVersion: "v1", APIResources: []metav1.APIResource{{Name: "pods", Kind: "Pod", Namespaced: true}}},
		{GroupVersion: "argoproj.io/v1alpha1", APIResources: []metav1.APIResource{{Name: "rollouts", Kind: "Rollout", Namespaced: true}}},
	}, nil
}

func olderDiscovery(s *Service, by time.Duration) {
	s.apiResourcesMu.Lock()
	defer s.apiResourcesMu.Unlock()
	for cid := range s.apiResourcesRead {
		s.apiResourcesRead[cid] = s.apiResourcesRead[cid].Add(-by)
		s.apiResourcesAt[cid] = s.apiResourcesAt[cid].Add(-by)
	}
}

// A read made because a request named a type the lists lack, and that fails, says why in the log and to that request,
// and leaves the lists read before for the rest of their time: other requests do not ask the cluster for them again.
func TestAFailedReadForAMissingTypeKeepsTheListsReadBefore(t *testing.T) {
	var logged bytes.Buffer
	was := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	defer slog.SetDefault(was)

	reg := &mockRegistry{def: "one", clusters: map[cluster.ID]cluster.Info{"one": extCluster("one")}}
	s := newTestService(t, reg)
	d := &onceDiscovery{}
	s.pool().Add("one", &clientBundle{id: "one", discovery: d})
	ctx := cluster.WithID(context.Background(), "one")
	if _, err := s.GetAPIResources(ctx); err != nil {
		t.Fatal(err)
	}
	olderDiscovery(s, 2*apiResourcesMissTTL)

	_, _, err := s.ResolveResource(ctx, "gateways.gateway.networking.k8s.io")
	if err == nil || errors.Is(err, errResourceTypeNotServed) {
		t.Errorf("the type the lists lack, whose read failed: %v, want the read's failure", err)
	}
	if !strings.Contains(logged.String(), "API resources were not read") || !strings.Contains(logged.String(), "did not answer") {
		t.Errorf("the log does not say why: %q", logged.String())
	}
	for range 3 {
		if _, _, err := s.ResolveResource(ctx, "rollouts.argoproj.io"); err != nil {
			t.Errorf("a type of the lists read before: %v", err)
		}
	}
	if d.reads != 2 {
		t.Errorf("%d discovery reads, want 2: the first and the one the miss asked for", d.reads)
	}

	// not past their own time: then each request asks the cluster, as before
	olderDiscovery(s, apiResourcesTTL)
	if _, _, err := s.ResolveResource(ctx, "rollouts.argoproj.io"); err == nil {
		t.Error("lists past their time answered")
	}
}
