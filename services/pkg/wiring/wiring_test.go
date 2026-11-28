package wiring

import (
	"reflect"
	"strings"
	"testing"
)

func pod(name, workload, program string, ready bool, ports ...ContainerPort) Pod {
	return Pod{Name: name, Workload: workload, Program: program, Ready: ready, Ports: ports}
}

// A selector that matches the pods of two workloads running other programs selects two apps, the larger first.
func TestApps_TwoWorkloadsOfOtherProgramsAreTwoApps(t *testing.T) {
	front := ProgramOf("shop/frontend:1.2", nil, nil)
	search := ProgramOf("shop/search:3", []string{"/search"}, nil)
	apps := Apps([]Pod{
		pod("frontend-a", "Deployment/frontend", front, true),
		pod("search-a", "Deployment/search", search, true),
		pod("frontend-b", "Deployment/frontend", front, false),
	})
	want := []App{
		{Name: "Deployment/frontend", Workloads: []string{"Deployment/frontend"}, Pods: 2, Ready: 1},
		{Name: "Deployment/search", Workloads: []string{"Deployment/search"}, Pods: 1, Ready: 1},
	}
	if !reflect.DeepEqual(apps, want) {
		t.Fatalf("apps %+v\nwant %+v", apps, want)
	}
	if !(Result{Apps: apps}).Mixed() {
		t.Fatal("two apps are mixed")
	}
}

// One image run by two workloads with other commands, as one image of several programs is, is two apps.
func TestApps_OneImageWithOtherCommandsIsTwoApps(t *testing.T) {
	apps := Apps([]Pod{
		pod("geo-a", "Deployment/geo", ProgramOf("demo/app:latest", []string{"geo"}, nil), true),
		pod("rate-a", "Deployment/rate", ProgramOf("demo/app:latest", []string{"rate"}, nil), true),
	})
	if len(apps) != 2 {
		t.Fatalf("apps %+v, want 2", apps)
	}
}

// The stable and canary Deployments of one app, or its blue and green ones, run one image at two tags (or digests):
// one app. So are two workloads that carry one app.kubernetes.io/name or instance.
func TestApps_CanaryBlueGreenAndOneAppLabelAreOneApp(t *testing.T) {
	cases := map[string][]Pod{
		"canary": {
			pod("web-1", "Deployment/web", ProgramOf("reg.example.com:5000/web:1.0", []string{"serve"}, nil), true),
			pod("web-canary-1", "Deployment/web-canary", ProgramOf("reg.example.com:5000/web:1.1", []string{"serve"}, nil), true),
		},
		"blue-green by digest": {
			pod("web-blue-1", "Deployment/web-blue", ProgramOf("web@sha256:aaa", nil, nil), true),
			pod("web-green-1", "Deployment/web-green", ProgramOf("web:2@sha256:bbb", nil, nil), true),
		},
		"one name label": {
			{Name: "api-1", Workload: "Deployment/api", AppName: "api", Program: "a"},
			{Name: "api-v2-1", Workload: "Deployment/api-v2", AppName: "api", Program: "b"},
		},
		"one instance label": {
			{Name: "db-0", Workload: "StatefulSet/db", Instance: "orders", Program: "a"},
			{Name: "db-proxy-1", Workload: "Deployment/db-proxy", Instance: "orders", Program: "b"},
		},
		"a rollout's two ReplicaSets are one Deployment": {
			pod("web-6d-1", "Deployment/web", "old", true),
			pod("web-7f-1", "Deployment/web", "new", false),
		},
	}
	for name, pods := range cases {
		if apps := Apps(pods); len(apps) != 1 {
			t.Errorf("%s: apps %+v, want one", name, apps)
		}
	}
}

// app.kubernetes.io/part-of names a whole of several programs: it does not make them one app. The app is named by its
// pods' name or instance label before its workload.
func TestApps_PartOfDoesNotLinkAndLabelsName(t *testing.T) {
	apps := Apps([]Pod{
		{Name: "cart-1", Workload: "Deployment/cart", AppName: "cart", Program: "c"},
		{Name: "pay-1", Workload: "Deployment/payments", Instance: "payments-prod", Program: "p"},
	})
	if len(apps) != 2 || apps[0].Name != "cart" || apps[1].Name != "payments-prod" {
		t.Fatalf("apps %+v", apps)
	}
	if bare := Apps([]Pod{{Name: "x"}}); len(bare) != 1 || bare[0].Name != "pod x" {
		t.Fatalf("a bare pod: %+v", bare)
	}
}

// A named target port that a pod does not declare leaves it out; a numbered one is missing only on a pod that declares
// ports and not that one.
func TestGaps_NamedAndNumberedTargetPorts(t *testing.T) {
	pods := []Pod{
		pod("a", "", "", true, ContainerPort{Name: "http", Port: 8080}),
		pod("b", "", "", true, ContainerPort{Name: "web", Port: 9090}),
		pod("c", "", "", true),
	}
	gaps := Gaps(pods, []ServicePort{
		{Name: "http", Port: 80, TargetName: "http"},
		{Name: "metrics", Port: 9090, TargetNumber: 9090},
		{Port: 8080, TargetNumber: 8080},
	})
	if len(gaps) != 3 {
		t.Fatalf("gaps %+v", gaps)
	}
	if g := gaps[0]; !g.Named || g.MissingCount != 2 || !reflect.DeepEqual(g.Missing, []string{"b", "c"}) {
		t.Errorf("named %+v", g)
	}
	if g := gaps[1]; g.Named || g.MissingCount != 1 || !reflect.DeepEqual(g.Missing, []string{"a"}) {
		t.Errorf("9090 %+v", g)
	}
	if g := gaps[2]; g.MissingCount != 1 || g.Missing[0] != "b" {
		t.Errorf("8080 %+v", g)
	}
	if got := Gaps(pods[:1], []ServicePort{{Port: 80, TargetName: "http"}}); got != nil {
		t.Errorf("no gap: %+v", got)
	}
	many := make([]Pod, 8)
	for i := range many {
		many[i] = pod(string(rune('a'+i)), "", "", true, ContainerPort{Port: 1})
	}
	g := Gaps(many, []ServicePort{{Port: 2, TargetNumber: 2}})[0]
	if g.MissingCount != 8 || len(g.Missing) != MaxNamed || !strings.Contains(GapMessage(g, 8), "and 3 more") {
		t.Errorf("many %+v %s", g, GapMessage(g, 8))
	}
}

func TestMessages(t *testing.T) {
	apps := []App{{Name: "frontend", Workloads: []string{"Deployment/frontend"}, Pods: 2, Ready: 2}, {Name: "search", Pods: 1, Ready: 0}}
	got := MixedMessage(map[string]string{"route": "frontend", "a": "b"}, apps)
	want := "its selector a=b,route=frontend matches the pods of 2 apps: frontend (Deployment/frontend: 2 pods, 2 ready), search (1 pods, 0 ready). " +
		"Requests to it go to all of them; a canary or blue-green of one app runs the same image and is not counted apart"
	if got != want {
		t.Errorf("mixed\n%s\nwant\n%s", got, want)
	}
	changed := ChangedMessage(map[string]string{"route": "frontend"}, map[string]string{"app": "frontend"}, apps, apps[:1])
	if changed != "its selector route=frontend differs from the one last applied with kubectl (app=frontend): it matches 3 pods of frontend, search now, the applied one 2 pods of frontend" {
		t.Errorf("changed %s", changed)
	}
	if !strings.Contains(ChangedMessage(nil, map[string]string{"a": "b"}, nil, nil), "it matches no pod now, the applied one no pod") {
		t.Error("no pod")
	}
	if Selects(nil, map[string]string{"a": "b"}) || !Selects(map[string]string{"a": "b"}, map[string]string{"a": "b", "c": "d"}) {
		t.Error("selects")
	}
	if ProgramOf("", nil, nil) != "" || ProgramOf("a/b:1", nil, nil) != ProgramOf("a/b:2", nil, nil) || ProgramOf("h:5000/b", nil, nil) == ProgramOf("h:5000/c", nil, nil) {
		t.Error("program")
	}
}
