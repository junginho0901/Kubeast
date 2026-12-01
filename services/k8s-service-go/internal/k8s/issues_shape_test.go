package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// shapeAPI answers the issue check's lists: the pods, Services, Warning events and Deployments given, every other list empty.
func shapeAPI(t *testing.T, pods []corev1.Pod, services []corev1.Service, events []corev1.Event, deployments []appsv1.Deployment) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: pods})
		case strings.HasSuffix(r.URL.Path, "/services"):
			_ = json.NewEncoder(w).Encode(corev1.ServiceList{TypeMeta: metav1.TypeMeta{Kind: "ServiceList", APIVersion: "v1"}, Items: services})
		case strings.HasSuffix(r.URL.Path, "/events"):
			_ = json.NewEncoder(w).Encode(corev1.EventList{TypeMeta: metav1.TypeMeta{Kind: "EventList", APIVersion: "v1"}, Items: events})
		case strings.HasSuffix(r.URL.Path, "/deployments"):
			_ = json.NewEncoder(w).Encode(appsv1.DeploymentList{TypeMeta: metav1.TypeMeta{Kind: "DeploymentList", APIVersion: "apps/v1"}, Items: deployments})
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
	return s
}

func shapeEvent(kind, name, reason, message string, at time.Time) corev1.Event {
	return corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: name + "." + reason, Namespace: "shop"}, Type: corev1.EventTypeWarning, Reason: reason, Message: message,
		Count: 3, FirstTimestamp: metav1.Time{Time: at.Add(-time.Minute)}, LastTimestamp: metav1.Time{Time: at},
		InvolvedObject: corev1.ObjectReference{Kind: kind, Namespace: "shop", Name: name, APIVersion: "v1"}}
}

// shapeFixture: api sends to 8080 which its ready pods do not declare and nothing else says is wrong; remit the same with a
// probe failing on 8080; basket the same with another pod's event naming basket.shop with a refused connection; db to a named
// port its only ready pod does not declare; ghost selects no pod; web's pod crashes, made by Deployment web.
func shapeFixture(now time.Time) ([]corev1.Pod, []corev1.Service, []corev1.Event, []appsv1.Deployment) {
	declares9090 := corev1.ContainerPort{Name: "http", ContainerPort: 9090}
	at := func(p corev1.Pod, minutes int) corev1.Pod {
		p.CreationTimestamp = metav1.Time{Time: now.Add(-time.Duration(minutes) * time.Minute)}
		return p
	}
	web := wiringPod("web-1", "web", "shop/web:1", "/web", map[string]string{"app": "web"}, declares9090)
	web.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "main", State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}}, RestartCount: 4}}
	pods := []corev1.Pod{
		at(wiringPod("api-1", "api", "shop/api:1", "/api", map[string]string{"app": "api"}, declares9090), 30),
		at(wiringPod("api-2", "api", "shop/api:1", "/api", map[string]string{"app": "api"}, declares9090), 30),
		at(wiringPod("remit-1", "remit", "shop/remit:1", "/remit", map[string]string{"app": "remit"}, declares9090), 12),
		at(wiringPod("basket-1", "basket", "shop/basket:1", "/basket", map[string]string{"app": "basket"}, declares9090), 12),
		at(wiringPod("db-1", "db", "shop/db:1", "/db", map[string]string{"app": "db"}, corev1.ContainerPort{Name: "postgres", ContainerPort: 5432}), 12),
		at(web, 12),
	}
	to8080 := corev1.ServicePort{Name: "web", Port: 80, TargetPort: intstr.FromInt32(8080)}
	services := []corev1.Service{
		wiringService("api", map[string]string{"app": "api"}, to8080),
		wiringService("remit", map[string]string{"app": "remit"}, to8080),
		wiringService("basket", map[string]string{"app": "basket"}, to8080),
		wiringService("db", map[string]string{"app": "db"}, corev1.ServicePort{Name: "sql", Port: 5432, TargetPort: intstr.FromString("pg")}),
		wiringService("ghost", map[string]string{"app": "ghosts"}, to8080),
	}
	events := []corev1.Event{
		shapeEvent("Pod", "remit-1", "Unhealthy", `Readiness probe failed: Get "http://10.0.0.7:8080/health": dial tcp 10.0.0.7:8080: connect: connection refused`, now.Add(-time.Minute)),
		shapeEvent("Pod", "web-1", "BackOff", `Back-off restarting failed container main; last log: Get "http://basket.shop.svc:80/items": dial tcp 10.1.2.3:80: connect: connection refused`, now.Add(-time.Minute)),
	}
	deployments := []appsv1.Deployment{{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "shop", CreationTimestamp: metav1.Time{Time: now.Add(-45 * time.Minute)}}}}
	return pods, services, events, deployments
}

func collectShape(t *testing.T, s *Service, now time.Time, shape *IssuesShape) []Issue {
	t.Helper()
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: now, Window: time.Hour, Namespace: "shop", ServiceWiring: true, Shape: shape})
	if err != nil {
		t.Fatal(err)
	}
	return issues
}

// Asked for, a TargetPortNotExposed row says what supports it — a probe failing on that port, an event naming the
// Service with a refused connection, no ready endpoint for a named port — and one nothing supports is info, after the
// warnings, saying so; a Service selecting no pod is a NoReadyEndpoints row; a pod row names its workload; Created is the
// oldest creation of the namespace's pods and workloads. Not asked for, the rows are as before.
func TestIssuesShape_SupportOwnerAndCreated(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	pods, services, events, deployments := shapeFixture(now)
	s := shapeAPI(t, pods, services, events, deployments)
	shape := &IssuesShape{}
	on := collectShape(t, s, now, shape)
	off := collectShape(t, s, now, nil)

	api := findIssue(t, on, "Service/shop/api/TargetPortNotExposed/80")
	if api.Severity != severityInfo || len(api.Support) != 0 || !strings.Contains(api.Message, "nothing else read supports it") {
		t.Fatalf("api %+v", api)
	}
	remit := findIssue(t, on, "Service/shop/remit/TargetPortNotExposed/80")
	if remit.Severity != severityWarning || len(remit.Support) != 1 || !strings.HasPrefix(remit.Support[0], "a probe fails on port 8080: pod remit-1: Readiness probe failed") {
		t.Fatalf("remit %+v", remit)
	}
	basket := findIssue(t, on, "Service/shop/basket/TargetPortNotExposed/80")
	if basket.Severity != severityWarning || len(basket.Support) != 1 || !strings.HasPrefix(basket.Support[0], "a Warning event names it with a connection failure: Back-off") {
		t.Fatalf("basket %+v", basket)
	}
	db := findIssue(t, on, "Service/shop/db/TargetPortNotExposed/5432")
	if db.Severity != severityWarning || !reflect.DeepEqual(db.Support, []string{"no ready endpoint for port 5432: none of its ready pods declares the port named pg"}) {
		t.Fatalf("db %+v", db)
	}
	ghost := findIssue(t, on, "Service/shop/ghost")
	if ghost.Reason != "NoReadyEndpoints" || ghost.Severity != severityWarning || ghost.Message != "its selector matches no pod, so requests to it find no endpoint" {
		t.Fatalf("ghost %+v", ghost)
	}
	if web := findIssue(t, on, "Pod/shop/web-1"); web.Owner != "Deployment/shop/web" {
		t.Fatalf("web %+v", web)
	}
	if want := map[string]string{"shop": now.Add(-45 * time.Minute).UTC().Format(time.RFC3339)}; !reflect.DeepEqual(shape.Created, want) {
		t.Fatalf("created %v, want %v", shape.Created, want)
	}
	last := on[len(on)-1]
	if last.Severity != severityInfo {
		t.Fatalf("the info row is not after the warnings: %+v", on)
	}

	for _, is := range off {
		if is.Owner != "" || is.Support != nil || (is.Reason == ReasonTargetPortNotExposed && is.Severity != severityWarning) || is.Reason == "NoReadyEndpoints" {
			t.Fatalf("not asked for, row %+v", is)
		}
	}
	if len(on) != len(off)+1 {
		t.Fatalf("on %d rows, off %d: only ghost's row is more", len(on), len(off))
	}
}

// A Service that publishes not-ready addresses has its pods as endpoints, ready or not; an endpoint row already there is
// not given twice; a namespace whose pods were not read is not judged; nil asks for nothing.
func TestIssuesShape_NotReadyAddressesAndUnread(t *testing.T) {
	notReady := endpointPod("peer-1", false, map[string]string{"app": "peer"})
	notReady.Spec.Containers[0].Ports = []corev1.ContainerPort{{ContainerPort: 9090}}
	peers := wiringService("peers", map[string]string{"app": "peer"}, corev1.ServicePort{Port: 80, TargetPort: intstr.FromInt32(8080)})
	peers.Spec.PublishNotReadyAddresses = true
	w := newWiringCheck([]*wiredService{wiredServiceOf(&peers)})
	w.pod(&notReady)
	issues := w.issues(nil)
	sh := &IssuesShape{}
	out := sh.judgePorts(issues, w, nil, nil)
	if len(out) != 1 || out[0].Reason != ReasonTargetPortNotExposed || out[0].Severity != severityInfo {
		t.Fatalf("rows %+v", out)
	}
	if got := sh.judgePorts(nil, w, nil, []string{"shop"}); len(got) != 0 {
		t.Fatalf("an unread namespace was judged: %+v", got)
	}
	ghost := []Issue{{ID: "Service/shop/ghost", Kind: "Service", Namespace: "shop", Name: "ghost", Reason: "NoReadyEndpoints", Severity: severityWarning, Message: "from the endpoint check"}}
	none := wiringService("ghost", map[string]string{"app": "nobody"}, corev1.ServicePort{Port: 80})
	if got := sh.judgePorts(ghost, newWiringCheck([]*wiredService{wiredServiceOf(&none)}), nil, nil); len(got) != 1 || got[0].Message != "from the endpoint check" {
		t.Fatalf("rows %+v", got)
	}
	var nothing *IssuesShape
	if got := nothing.judgePorts(issues, w, nil, nil); !reflect.DeepEqual(got, issues) {
		t.Fatal("a nil shape changed the rows")
	}
	nothing.finish(issues)
	nothing.workloads([]map[string]interface{}{{"namespace": "shop", "created_at": "2026-11-30T00:00:00Z"}})
}

func TestIssuesShape_PortAndHostNaming(t *testing.T) {
	for _, c := range []struct {
		message string
		port    int32
		want    bool
	}{
		{"dial tcp 10.0.0.7:8080: connect: connection refused", 8080, true},
		{"Liveness probe failed: Get http://x:80801/: refused", 8080, false},
		{"Startup probe failed: port 8080 is closed", 8080, true},
		{"Readiness probe failed: :18080 refused", 8080, false},
		{"", 8080, false},
	} {
		if got := namesPort(c.message, c.port); got != c.want {
			t.Errorf("namesPort(%q, %d) = %v", c.message, c.port, got)
		}
	}
	for _, c := range []struct {
		message, eventNS string
		want             bool
	}{
		{`Get "http://basket.shop.svc:80/": refused`, "other", true},
		{`Get "http://basket:80/": refused`, "shop", true},
		{`Get "http://basket:80/": refused`, "other", false},
		{`Get "http://basketographer:80/": refused`, "shop", false},
	} {
		if got := namesHost(c.message, "basket", "shop", c.eventNS); got != c.want {
			t.Errorf("namesHost(%q, %s) = %v", c.message, c.eventNS, got)
		}
	}
}
