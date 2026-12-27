package main

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// A cut answer keeps what owns and selects, then the first pod's mounts and policy lines, the service accounts, the rest.
func TestResourceGraphCutOrder(t *testing.T) {
	var edges []interface{}
	add := func(kind, source, target string) {
		edges = append(edges, map[string]interface{}{"type": kind, "source": source, "target": target})
	}
	add("owns", "rs", "p1")
	add("owns", "rs", "p2")
	add("mounts", "p2", "cm")
	add("mounts", "p1", "cm")
	add("sa_used_by", "sa", "p1")
	add("network_policy", "np", "p2")
	add("network_policy", "np", "p1")
	add("selects", "svc", "p1")
	add("tls", "ing", "crt")
	reply := map[string]interface{}{"edges": edges}
	keptFirst(reply)
	var got []string
	for _, e := range reply["edges"].([]interface{}) {
		m := e.(map[string]interface{})
		got = append(got, fmt.Sprintf("%s %s>%s", m["type"], m["source"], m["target"]))
	}
	want := []string{"owns rs>p1", "owns rs>p2", "selects svc>p1", "mounts p1>cm", "network_policy np>p1", "sa_used_by sa>p1",
		"mounts p2>cm", "network_policy np>p2", "tls ing>crt"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("kept %q, want %q", got, want)
	}
}

// What 0.9.0 could tie together stays tied after the cut: each app's ConfigMap, its Service, a policy that selects it,
// and the mounts or policy lines that let a Service selecting nothing be said to select nothing.
func TestResourceGraphCutKeepsConnections(t *testing.T) {
	for _, c := range []struct{ apps, pods, policies int }{{8, 5, 1}, {12, 5, 1}, {15, 5, 1}, {15, 5, 3}, {10, 10, 1}, {10, 10, 3}, {20, 3, 2}} {
		var volumes, selects, policies, accounts []interface{}
		edge := func(kind, source, target string) interface{} {
			return map[string]interface{}{"type": kind, "source": source, "target": target}
		}
		for a := 0; a < c.apps; a++ {
			app := fmt.Sprint(a)
			volumes = append(volumes, edge("owns", "Deployment/"+app, "ReplicaSet/"+app))
			for i := 0; i < c.pods; i++ {
				pod := fmt.Sprintf("Pod/%d-%d", a, i)
				volumes = append(volumes, edge("owns", "ReplicaSet/"+app, pod), edge("mounts", pod, "ConfigMap/"+app), edge("mounts", pod, "Secret/pull"))
				if a < c.apps-1 { // the last app's Service selects nothing
					selects = append(selects, edge("selects", "Service/"+app, pod))
				}
				for n := 0; n < c.policies; n++ {
					policies = append(policies, edge("network_policy", fmt.Sprintf("NetworkPolicy/%d", n), pod))
				}
				accounts = append(accounts, edge("sa_used_by", "ServiceAccount/app", pod))
			}
		}
		reply := map[string]interface{}{"edges": append(append(append(volumes, selects...), policies...), accounts...)}
		keptFirst(reply)
		capList(reply, "edges", graphEdgesCap)
		config, selected, policed := map[string]bool{}, 0, map[string]bool{}
		for _, e := range reply["edges"].([]interface{}) {
			m := e.(map[string]interface{})
			source, target := m["source"].(string), m["target"].(string)
			var a, i int
			switch m["type"] {
			case "mounts":
				if _, err := fmt.Sscanf(source, "Pod/%d-%d", &a, &i); err == nil && target == fmt.Sprintf("ConfigMap/%d", a) {
					config[target] = true
				}
			case "selects":
				selected++
			case "network_policy":
				if _, err := fmt.Sscanf(target, "Pod/%d-%d", &a, &i); err == nil {
					policed[fmt.Sprint(a)] = true
				}
			}
		}
		if len(config) != c.apps || selected != (c.apps-1)*c.pods || len(policed) != c.apps {
			t.Errorf("%+v: ConfigMap %d/%d apps, selects %d/%d, policy %d/%d apps", c, len(config), c.apps, selected, (c.apps-1)*c.pods, len(policed), c.apps)
		}
	}
}

// The Ingress TLS lines, which no brief reads, take no place from any other line: what is left of a cut graph without
// them is what a graph without them keeps.
func TestResourceGraphCutTLSTakesNoPlace(t *testing.T) {
	edge := func(kind, source, target string) interface{} {
		return map[string]interface{}{"type": kind, "source": source, "target": target}
	}
	kept := func(apps, pods int, accounts, withTLS bool) []string {
		var edges, used []interface{}
		for a := 0; a < apps; a++ {
			app := fmt.Sprint(a)
			edges = append(edges, edge("owns", "Deployment/"+app, "ReplicaSet/"+app), edge("routes", "Ingress/"+app, "Service/"+app),
				edge("endpoint_of", "EndpointSlice/"+app, "Service/"+app))
			if withTLS {
				edges = append(edges, edge("tls", "Ingress/"+app, "Secret/tls-"+app))
			}
			for i := 0; i < pods; i++ {
				pod := fmt.Sprintf("Pod/%d-%d", a, i)
				edges = append(edges, edge("owns", "ReplicaSet/"+app, pod), edge("selects", "Service/"+app, pod), edge("mounts", pod, "ConfigMap/"+app),
					edge("mounts", pod, "Secret/pull"), edge("network_policy", "NetworkPolicy/all", pod))
			}
			if accounts {
				used = append(used, edge("sa_used_by", "ServiceAccount/"+app, "Deployment/"+app))
			}
		}
		reply := map[string]interface{}{"edges": append(edges, used...)}
		keptFirst(reply)
		capList(reply, "edges", graphEdgesCap)
		var out []string
		for _, e := range reply["edges"].([]interface{}) {
			if m := e.(map[string]interface{}); m["type"] != "tls" {
				out = append(out, fmt.Sprintf("%s %s>%s", m["type"], m["source"], m["target"]))
			}
		}
		return out
	}
	for _, c := range []struct{ apps, pods int }{{25, 3}, {30, 2}, {30, 3}, {35, 2}, {40, 2}, {40, 3}, {45, 2}, {50, 2}, {60, 1}} {
		for _, accounts := range []bool{false, true} {
			without, with := kept(c.apps, c.pods, accounts, false), kept(c.apps, c.pods, accounts, true)
			if !slices.Equal(with, without) {
				t.Errorf("%+v accounts %t: %d other lines kept with TLS lines, %d without", c, accounts, len(with), len(without))
			}
		}
	}
}

// A cut graph says how many lines of each type it left out; a whole one says nothing of it.
func TestResourceGraphSaysWhichLinesTheCutLeftOut(t *testing.T) {
	answer := func(apps int) string {
		var edges []string
		add := func(kind, source, target string) {
			edges = append(edges, fmt.Sprintf(`{"type":%q,"source":%q,"target":%q}`, kind, source, target))
		}
		for a := 0; a < apps; a++ {
			app := fmt.Sprint(a)
			add("owns", "Deployment/"+app, "ReplicaSet/"+app)
			add("routes", "Ingress/"+app, "Service/"+app)
			add("tls", "Ingress/"+app, "Secret/tls-"+app)
			for i := 0; i < 2; i++ {
				pod := fmt.Sprintf("Pod/%d-%d", a, i)
				add("owns", "ReplicaSet/"+app, pod)
				add("selects", "Service/"+app, pod)
				add("mounts", pod, "ConfigMap/"+app)
				add("mounts", pod, "Secret/pull")
			}
		}
		fakeK8sService(t, func(*http.Request) (int, string) {
			return 200, `{"nodes":[],"edges":[` + strings.Join(edges, ",") + `]}`
		})
		out, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	out := answer(35) // 385 lines: whole
	if strings.Contains(out, "edges_cut") {
		t.Errorf("a whole graph names cut lines: %.300s", out)
	}
	out = answer(45) // 495 lines: 95 cut, the 45 TLS lines and 50 second-pod mounts
	m := decode(t, out)
	cut, _ := m["edges_cut"].(map[string]interface{})
	if len(cut) != 2 || cut["tls"] != float64(45) || cut["mounts"] != float64(50) {
		t.Errorf("edges_cut = %v", m["edges_cut"])
	}
	if at := strings.Index(out, `"edges_cut":`); at < 0 || at > strings.Index(out, `"nodes":`) {
		t.Errorf("edges_cut is not before the objects: %d", at)
	}
}
