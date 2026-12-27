package main

import (
	"fmt"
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
	want := []string{"owns rs>p1", "owns rs>p2", "selects svc>p1", "mounts p1>cm", "network_policy np>p1", "sa_used_by sa>p1", "tls ing>crt",
		"mounts p2>cm", "network_policy np>p2"}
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

// The Ingress TLS lines, which no brief reads, take no place from an app's ConfigMap or policy line.
func TestResourceGraphCutTLSTakesNoPlace(t *testing.T) {
	edge := func(kind, source, target string) interface{} {
		return map[string]interface{}{"type": kind, "source": source, "target": target}
	}
	tied := func(apps, pods int, withTLS bool) (int, int) {
		var edges []interface{}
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
		}
		reply := map[string]interface{}{"edges": edges}
		keptFirst(reply)
		capList(reply, "edges", graphEdgesCap)
		config, policy := 0, 0
		for _, e := range reply["edges"].([]interface{}) {
			m := e.(map[string]interface{})
			switch {
			case m["type"] == "mounts" && m["target"] != "Secret/pull":
				config++
			case m["type"] == "network_policy":
				policy++
			}
		}
		return config, policy
	}
	for _, c := range []struct{ apps, pods int }{{40, 2}, {40, 3}, {45, 2}, {50, 2}, {60, 1}} {
		config, policy := tied(c.apps, c.pods, false)
		configTLS, policyTLS := tied(c.apps, c.pods, true)
		if configTLS != config || policyTLS != policy {
			t.Errorf("%+v: ConfigMap %d, policy %d; with TLS lines %d, %d", c, config, policy, configTLS, policyTLS)
		}
	}
}
