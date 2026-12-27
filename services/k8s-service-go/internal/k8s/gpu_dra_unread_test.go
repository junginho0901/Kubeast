package k8s

import (
	"context"
	"errors"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
	fakediscovery "k8s.io/client-go/discovery/fake"
	k8stesting "k8s.io/client-go/testing"
)

// A list asked while API discovery fails answers an error, not an empty list, and asks discovery again soon.
func TestADRAListWhoseDiscoveryFailedIsAnError(t *testing.T) {
	s := newDiscoveryService(t)
	disc := s.defaultBundle.Load().discovery.(*fakediscovery.FakeDiscovery)
	broken := true
	disc.PrependReactor("get", "group", func(k8stesting.Action) (bool, runtime.Object, error) {
		if broken {
			return true, nil, errors.New("the API server is away")
		}
		return false, nil, nil
	})
	ctx := context.Background()
	for name, list := range map[string]func() (int, error){
		"classes": func() (int, error) { v, err := s.GetDeviceClasses(ctx); return len(v), err },
		"claims":  func() (int, error) { v, err := s.GetAllResourceClaims(ctx); return len(v), err },
		"templates": func() (int, error) {
			v, err := s.GetResourceClaimTemplates(ctx, "a")
			return len(v), err
		},
		"slices": func() (int, error) { v, err := s.GetResourceSlices(ctx); return len(v), err },
	} {
		if n, err := list(); err == nil {
			t.Errorf("%s: %d rows and no error", name, n)
		}
	}
	broken = false
	for k, e := range s.resolveCache {
		e.at = e.at.Add(-failedResolveTTL)
		s.resolveCache[k] = e
	}
	if v := s.resolveDRAAPIVersion(ctx); v != "v1" {
		t.Errorf("after discovery answers again: %s, want v1", v)
	}
}

// A kind asked for the first time while discovery fails answers an error, though the API's version is already known.
func TestADRAKindNotYetFoundWhoseDiscoveryFailedIsAnError(t *testing.T) {
	s := newDiscoveryService(t)
	disc := s.defaultBundle.Load().discovery.(*fakediscovery.FakeDiscovery)
	broken := false
	disc.PrependReactor("get", "group", func(k8stesting.Action) (bool, runtime.Object, error) {
		if broken {
			return true, nil, errors.New("the API server is away")
		}
		return false, nil, nil
	})
	ctx := context.Background()
	if v := s.resolveDRAAPIVersion(ctx); v != "v1" {
		t.Fatalf("version %s", v)
	}
	broken = true
	for name, list := range map[string]func() error{
		"claims":    func() error { _, err := s.GetResourceClaims(ctx, "a"); return err },
		"templates": func() error { _, err := s.GetAllResourceClaimTemplates(ctx); return err },
		"slices":    func() error { _, err := s.GetResourceSlices(ctx); return err },
	} {
		if err := list(); err == nil || !strings.Contains(err.Error(), "discovery did not answer") {
			t.Errorf("%s: %v", name, err)
		}
	}
}
