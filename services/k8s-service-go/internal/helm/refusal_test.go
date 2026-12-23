package helm

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/kube"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/cli-runtime/pkg/genericclioptions"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

// What Helm says of a person Kubeast may not impersonate is the API server's own words, as other screens say them.
func TestARefusedReachabilityCheckSaysWhy(t *testing.T) {
	const why = `groups "kubeast:role:sre" is forbidden: User "system:serviceaccount:kubeast:k8s-service" cannot impersonate resource "groups" in API group "" at the cluster scope`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":` + strconv.Quote(why) + `}`))
	}))
	defer srv.Close()
	g := &restConfigGetter{cfg: sayVersionRefusal(&rest.Config{Host: srv.URL}), namespace: "apps"}
	err := kube.New(g).IsReachable()
	if err == nil || !strings.HasPrefix(err.Error(), "Kubernetes cluster unreachable: "+why) || !apierrors.IsForbidden(err) {
		t.Fatalf("got %v", err)
	}
	if said := Refusal(err); !strings.HasPrefix(said.Error(), why) || !apierrors.IsForbidden(said) {
		t.Fatalf("a screen says %v", said)
	}
	if said := Refusal(fmt.Errorf("from revision 1: %w", err)); !strings.HasPrefix(said.Error(), "from revision 1: "+why) {
		t.Fatalf("a diff says %v", said)
	}

	// the hygiene check's read of the manifests, by both of its ways
	s := NewService(nil, cache.New("", 0, 0, ""), 1)
	s.getterFactory = func(context.Context, string) (genericclioptions.RESTClientGetter, error) { return g, nil }
	cfg, err := s.actionConfig(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	_, byClient := s.ListManifests(context.Background())
	_, bySDK := listedManifests(action.NewList(cfg))
	for _, err := range []error{byClient, bySDK} {
		if err == nil || !strings.HasPrefix(err.Error(), "list releases: "+why) || !apierrors.IsForbidden(err) {
			t.Fatalf("the manifests say %v", err)
		}
	}
}
