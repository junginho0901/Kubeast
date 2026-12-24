package k8s

import (
	"context"
	"sync"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	fakediscovery "k8s.io/client-go/discovery/fake"
	fakedynamic "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"
)

type rcm = map[string]interface{}
type rcl = []interface{}

// routeCheckService is a cluster with Gateway API and one workload "api" in "web" whose route has no hostnames and hangs on a
// Gateway that is not programmed; every read the service makes is recorded.
func routeCheckService(t *testing.T, withGatewayAPI bool) (*Service, *[]string) {
	t.Helper()
	fakeCS := fake.NewSimpleClientset()
	disc := fakeCS.Discovery().(*fakediscovery.FakeDiscovery)
	if withGatewayAPI {
		disc.Resources = []*metav1.APIResourceList{{GroupVersion: "gateway.networking.k8s.io/v1", APIResources: []metav1.APIResource{
			{Name: "gatewayclasses", Kind: "GatewayClass", Namespaced: false},
			{Name: "gateways", Kind: "Gateway", Namespaced: true},
			{Name: "httproutes", Kind: "HTTPRoute", Namespaced: true},
		}}}
	}
	deploy := obj("apps/v1", "Deployment", "web", "api", rcm{"template": rcm{"metadata": rcm{"labels": rcm{"app": "api"}}}}, nil)
	svc := obj("v1", "Service", "web", "api", rcm{"selector": rcm{"app": "api"}}, nil)
	ing := obj("networking.k8s.io/v1", "Ingress", "web", "front", rcm{"ingressClassName": "gone", "rules": rcl{rcm{"http": rcm{"paths": rcl{rcm{"backend": rcm{"service": rcm{"name": "api"}}}}}}}}, nil)
	hr := obj("gateway.networking.k8s.io/v1", "HTTPRoute", "web", "shop", rcm{
		"parentRefs": rcl{rcm{"name": "edge"}, rcm{"name": "elsewhere", "namespace": "infra"}},
		"rules":      rcl{rcm{"backendRefs": rcl{rcm{"name": "api", "port": int64(80)}}}},
	}, rcm{"parents": rcl{rcm{"parentRef": rcm{"name": "edge"}, "conditions": rcl{gwCond("Accepted", "True"), gwCond("ResolvedRefs", "True")}}}})
	gw := obj("gateway.networking.k8s.io/v1", "Gateway", "web", "edge", rcm{"gatewayClassName": "envoy", "listeners": rcl{rcm{"name": "http"}}},
		rcm{"conditions": rcl{gwCond("Accepted", "True"), gwCond("Programmed", "False")}, "listeners": rcl{rcm{"name": "http", "attachedRoutes": int64(1)}}})
	gc := obj("gateway.networking.k8s.io/v1", "GatewayClass", "", "envoy", rcm{"controllerName": "x"}, rcm{"conditions": rcl{gwCond("Accepted", "True")}})

	dyn := fakedynamic.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		{Version: "v1", Resource: "services"}:                                   "ServiceList",
		{Group: "apps", Version: "v1", Resource: "deployments"}:                 "DeploymentList",
		{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"}:      "IngressList",
		{Group: "networking.k8s.io", Version: "v1", Resource: "ingressclasses"}: "IngressClassList",
		{Group: gatewayAPIGroup, Version: "v1", Resource: "gatewayclasses"}:     "GatewayClassList",
		{Group: gatewayAPIGroup, Version: "v1", Resource: "gateways"}:           "GatewayList",
		{Group: gatewayAPIGroup, Version: "v1", Resource: "httproutes"}:         "HTTPRouteList",
	}, deploy, svc, ing, hr, gc)
	if err := dyn.Tracker().Create(schema.GroupVersionResource{Group: gatewayAPIGroup, Version: "v1", Resource: "gateways"}, gw, "web"); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var seen []string
	dyn.PrependReactor("*", "*", func(a clienttesting.Action) (bool, runtime.Object, error) {
		mu.Lock()
		seen = append(seen, a.GetVerb()+" "+a.GetResource().Resource)
		mu.Unlock()
		return false, nil, nil
	})
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{dynamic: dyn, discovery: disc})
	return s, &seen
}

func TestRouteCheck_ReadsTheChainOnceAndSaysWhatIsWrong(t *testing.T) {
	s, seen := routeCheckService(t, true)
	res, err := s.RouteCheck(context.Background(), "web", "api")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, f := range res.Findings {
		got[f.Code+"|"+f.Name+"|"+f.Detail] = true
	}
	for _, want := range []string{
		"httproute.no-hostnames|shop|", "gateway.not-programmed|edge|Programmed", "gateway.other-namespace|elsewhere|infra",
		"ingress.class-missing|front|gone",
	} {
		if !got[want] {
			t.Errorf("no %s in %+v", want, res.Findings)
		}
	}
	// services, deployment, httproutes, ingresses, ingressclasses, the one Gateway of this namespace and its class; the
	// Gateway of the other namespace is not read, and every read is a get or a list
	wantReads := []string{"list services", "get deployments", "list httproutes", "list ingresses", "list ingressclasses", "get gateways", "get gatewayclasses"}
	if len(*seen) != len(wantReads) || res.Reads != len(wantReads) {
		t.Fatalf("reads = %v (%d), want %v", *seen, res.Reads, wantReads)
	}
	for i, r := range wantReads {
		if (*seen)[i] != r {
			t.Errorf("read %d = %s, want %s", i, (*seen)[i], r)
		}
	}
}

func TestRouteCheck_WithoutGatewayAPIItSaysSoAndReadsNoRoute(t *testing.T) {
	s, seen := routeCheckService(t, false)
	res, err := s.RouteCheck(context.Background(), "web", "api")
	if err != nil {
		t.Fatal(err)
	}
	var said bool
	for _, f := range res.Findings {
		if f.Code == "gateway-api.absent" {
			said = true
		}
	}
	if !said {
		t.Errorf("findings = %+v", res.Findings)
	}
	for _, r := range *seen {
		if r == "list httproutes" || r == "get gateways" {
			t.Errorf("read %s without Gateway API", r)
		}
	}
}

func TestRouteCheck_AKindThePersonMayNotReadIsANoteAndTheRestAnswers(t *testing.T) {
	s, _ := routeCheckService(t, true)
	dyn := s.defaultBundle.Load().dynamic.(*fakedynamic.FakeDynamicClient)
	dyn.PrependReactor("list", "ingresses", func(clienttesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Group: "networking.k8s.io", Resource: "ingresses"}, "", nil)
	})
	res, err := s.RouteCheck(context.Background(), "web", "api")
	if err != nil {
		t.Fatal(err)
	}
	var forbidden, route bool
	for _, f := range res.Findings {
		forbidden = forbidden || (f.Code == "read.forbidden" && f.Kind == "Ingress")
		route = route || f.Code == "httproute.no-hostnames"
	}
	if !forbidden || !route {
		t.Errorf("findings = %+v", res.Findings)
	}
	_ = unstructured.Unstructured{}
}
