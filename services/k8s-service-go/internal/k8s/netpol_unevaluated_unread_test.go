package k8s

import (
	"context"
	"errors"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
	fakediscovery "k8s.io/client-go/discovery/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// Which other policy kinds are served is unknown when discovery fails: the check says it was not read.
func TestOtherPolicyKindsAreUnreadWhenDiscoveryFails(t *testing.T) {
	disc := fake.NewSimpleClientset().Discovery().(*fakediscovery.FakeDiscovery)
	disc.PrependReactor("get", "group", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("the API server is away")
	})
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{discovery: disc})
	got := s.netpolUnevaluated(context.Background(), "a")
	if len(got) != 1 || got[0].Count != -1 {
		t.Fatalf("unevaluated = %+v, want one unread entry", got)
	}
}
