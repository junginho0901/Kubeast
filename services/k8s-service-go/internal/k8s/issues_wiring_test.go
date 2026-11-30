package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// wiringPod is a running, ready pod of namespace shop made by Deployment workload (through a ReplicaSet), running image
// with command, declaring ports.
func wiringPod(name, workload, image, command string, labels map[string]string, ports ...corev1.ContainerPort) corev1.Pod {
	p := endpointPod(name, true, labels)
	p.Labels = map[string]string{"pod-template-hash": "h1"}
	for k, v := range labels {
		p.Labels[k] = v
	}
	ctrl := true
	p.OwnerReferences = []metav1.OwnerReference{{Kind: "ReplicaSet", Name: workload + "-h1", Controller: &ctrl}}
	p.Spec.Containers = []corev1.Container{{Name: "main", Image: image, Command: []string{command}, Ports: ports}}
	return p
}

func wiringService(name string, selector map[string]string, ports ...corev1.ServicePort) corev1.Service {
	svc := endpointService(name, selector)
	svc.Spec.Ports = ports
	return svc
}

// wiringAPI answers the issue check's lists: the pods and Services given, every other list empty.
func wiringAPI(t *testing.T, pods []corev1.Pod, services []corev1.Service, refuseServices bool) (*Service, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/services") && refuseServices:
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"services is forbidden"}`))
		case strings.HasSuffix(r.URL.Path, "/services"):
			_ = json.NewEncoder(w).Encode(corev1.ServiceList{TypeMeta: metav1.TypeMeta{Kind: "ServiceList", APIVersion: "v1"}, Items: services})
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: pods})
		default:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	return s, func() []string {
		mu.Lock()
		defer mu.Unlock()
		out := append([]string{}, asked...)
		asked = nil
		return out
	}
}

// wiringFixture is a namespace where frontend's selector was widened to a label search's pods carry too, a canary of web
// shares web's Service, payments' Service sends to a named port one of its pods does not declare, and cart's Service was
// patched to a selector that is not the one kubectl applied.
func wiringFixture() ([]corev1.Pod, []corev1.Service) {
	http8080 := corev1.ContainerPort{Name: "http", ContainerPort: 8080}
	pods := []corev1.Pod{
		wiringPod("frontend-1", "frontend", "shop/frontend:1", "/frontend", map[string]string{"app": "frontend", "route": "front"}, http8080),
		wiringPod("search-1", "search", "shop/search:1", "/search", map[string]string{"app": "search", "route": "front"}, http8080),
		wiringPod("web-1", "web", "shop/web:1.0", "/web", map[string]string{"app": "web"}, http8080),
		wiringPod("web-canary-1", "web-canary", "shop/web:1.1", "/web", map[string]string{"app": "web", "track": "canary"}, http8080),
		wiringPod("payments-1", "payments", "shop/pay:1", "/pay", map[string]string{"app": "payments"}, http8080),
		wiringPod("payments-2", "payments", "shop/pay:1", "/pay", map[string]string{"app": "payments"}, corev1.ContainerPort{Name: "web", ContainerPort: 8080}),
		wiringPod("cart-1", "cart", "shop/cart:1", "/cart", map[string]string{"app": "cart", "tier": "x"}, http8080),
		wiringPod("cart-old-1", "cart-old", "shop/cart-old:1", "/cart", map[string]string{"app": "cart-old", "tier": "x"}, http8080),
	}
	named := corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromString("http")}
	cart := wiringService("cart", map[string]string{"tier": "x"}, named)
	cart.Annotations = map[string]string{lastAppliedAnnotation: `{"apiVersion":"v1","kind":"Service","spec":{"selector":{"app":"cart"}}}`}
	services := []corev1.Service{
		wiringService("frontend", map[string]string{"route": "front"}, named),
		wiringService("web", map[string]string{"app": "web"}, named),
		wiringService("payments", map[string]string{"app": "payments"}, named),
		cart,
		wiringService("none", map[string]string{"app": "gone"}, named),
	}
	return pods, services
}

func wiringRows(issues []Issue) []string {
	var out []string
	for _, i := range issues {
		if i.Kind == "Service" || i.Name == "service_wiring" {
			out = append(out, i.ID+" "+i.Severity+": "+i.Message)
		}
	}
	return out
}

func collectWiring(t *testing.T, s *Service, on bool) []Issue {
	t.Helper()
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, Namespace: "shop", ServiceWiring: on})
	if err != nil {
		t.Fatal(err)
	}
	return issues
}

// Asked for, a Service whose selector matches the pods of two apps, one some of whose pods do not declare its named
// target port and one patched away from what kubectl applied are warnings; a canary that runs the app's image at another
// tag, and a Service with no pod, are not. Not asked for, no Service is listed and the answer is as before.
func TestServiceWiring_RowsWhenAskedAndNothingListedWhenNot(t *testing.T) {
	pods, services := wiringFixture()
	s, asked := wiringAPI(t, pods, services, false)
	off := collectWiring(t, s, false)
	if listedServices(asked()) {
		t.Fatal("not asked for, the check listed Services")
	}
	on := collectWiring(t, s, true)
	if !listedServices(asked()) {
		t.Fatal("asked for, the check did not list the Services")
	}
	want := []string{
		"Service/shop/cart/MixedBackends warning: its selector tier=x matches the pods of 2 apps: Deployment/cart (1 pods, 1 ready), Deployment/cart-old (1 pods, 1 ready). " +
			"Requests to it go to all of them; a canary or blue-green of one app runs the same image and is not counted apart",
		"Service/shop/cart/SelectorNotAsApplied warning: its selector tier=x differs from the one last applied with kubectl (app=cart): it matches 2 pods of " +
			"Deployment/cart, Deployment/cart-old now, the applied one 1 pods of Deployment/cart",
		"Service/shop/frontend/MixedBackends warning: its selector route=front matches the pods of 2 apps: Deployment/frontend (1 pods, 1 ready), Deployment/search (1 pods, 1 ready). " +
			"Requests to it go to all of them; a canary or blue-green of one app runs the same image and is not counted apart",
		"Service/shop/payments/TargetPortNotExposed/80 warning: port 80 (http) sends to the container port named http, which 1 of the 2 pods its selector matches do not " +
			"declare (payments-2): they are left out of its endpoints for that port",
	}
	if got := wiringRows(on); !reflect.DeepEqual(got, want) {
		t.Fatalf("rows\n%q\nwant\n%q", got, want)
	}
	if len(wiringRows(off)) != 0 || len(on)-len(off) != len(want) {
		t.Fatalf("off has %d issues and on %d: only the Services' rows differ", len(off), len(on))
	}
	for _, is := range on {
		if is.Kind == "Service" && (is.Reason == "" || is.Since != "" || is.Namespace != "shop") {
			t.Fatalf("row %+v", is)
		}
	}
}

// A Services list the cluster refuses is a Collector row service_wiring saying so; the rest of the check stands.
func TestServiceWiring_ARefusedListIsSaid(t *testing.T) {
	pods, services := wiringFixture()
	s, _ := wiringAPI(t, pods, services, true)
	on := collectWiring(t, s, true)
	row := findIssue(t, on, "Collector/service_wiring")
	if row.Reason != "NotChecked" || row.Severity != severityInfo || !strings.Contains(row.Message, "could not be listed") {
		t.Fatalf("row %+v", row)
	}
	if off := collectWiring(t, s, false); len(off) != len(on)-1 {
		t.Fatalf("off %d, on %d: only the Collector row differs", len(off), len(on))
	}
}

// A Service whose namespace's pods were not read is not judged, and a pod that ended selects nothing.
func TestServiceWiring_UnreadNamespacesAndEndedPods(t *testing.T) {
	pods, services := wiringFixture()
	var kept []*wiredService
	for i := range services {
		if w := wiredServiceOf(&services[i]); w != nil {
			kept = append(kept, w)
		}
	}
	w := newWiringCheck(kept)
	for i := range pods {
		w.pod(&pods[i])
	}
	if got := w.issues([]string{"shop"}); len(got) != 0 {
		t.Fatalf("issues %v in a namespace whose pods were not read", got)
	}
	ended := wiringPod("x-1", "x", "a", "b", map[string]string{"route": "front"})
	ended.Status.Phase = corev1.PodSucceeded
	before := len(w.byNamespace["shop"][0].pods)
	w.pod(&ended)
	if len(w.byNamespace["shop"][0].pods) != before {
		t.Fatal("an ended pod was kept")
	}
	if (*wiringCheck)(nil).issues(nil) != nil {
		t.Fatal("no check")
	}
	external := endpointService("mail", nil)
	external.Spec.Type = corev1.ServiceTypeExternalName
	if wiredServiceOf(&external) != nil {
		t.Fatal("an ExternalName Service was kept")
	}
	numbered := wiringService("n", map[string]string{"a": "b"}, corev1.ServicePort{Port: 80}, corev1.ServicePort{Port: 81, TargetPort: intstr.FromInt32(9000)})
	if got := wiredServiceOf(&numbered).ports; got[0].TargetNumber != 80 || got[1].TargetNumber != 9000 {
		t.Fatalf("ports %+v", got)
	}
	if appliedSelector("{not json") != nil || appliedSelector("") != nil {
		t.Fatal("an unreadable annotation gives a selector")
	}
}
