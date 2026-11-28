package main

import (
	"context"
	"strings"
	"testing"
)

const (
	pathService = `{"spec":{"type":"ClusterIP","selector":{"route":"front"},"ports":[{"name":"http","port":80,"protocol":"TCP","targetPort":"http"}]}}`
	pathSlices  = `{"items":[{"endpoints":[{"addresses":["10.0.0.1"],"conditions":{"ready":true}},{"addresses":["10.0.0.2"],"conditions":{"ready":true}}]}]}`
	// two apps: frontend and search, both ready and both declaring http
	pathPodsMixed = `{"items":[` +
		`{"metadata":{"name":"frontend-1","labels":{"pod-template-hash":"h1"},"ownerReferences":[{"kind":"ReplicaSet","name":"frontend-h1","controller":true}]},` +
		`"spec":{"containers":[{"image":"shop/frontend:1","command":["/frontend"],"ports":[{"name":"http","containerPort":8080}]}]},"status":{"phase":"Running","conditions":[{"type":"Ready","status":"True"}]}},` +
		`{"metadata":{"name":"search-1","labels":{"pod-template-hash":"h2"},"ownerReferences":[{"kind":"ReplicaSet","name":"search-h2","controller":true}]},` +
		`"spec":{"containers":[{"image":"shop/search:1","command":["/search"],"ports":[{"name":"http","containerPort":8080}]}]},"status":{"phase":"Running","conditions":[{"type":"Ready","status":"True"}]}}]}`
	// one app whose pod declares no port named http
	pathPodsNoPort = `{"items":[` +
		`{"metadata":{"name":"web-1","labels":{"pod-template-hash":"h1"},"ownerReferences":[{"kind":"ReplicaSet","name":"web-h1","controller":true}]},` +
		`"spec":{"containers":[{"image":"shop/web:1","ports":[{"name":"web","containerPort":8080}]}]},"status":{"phase":"Running","conditions":[{"type":"Ready","status":"True"}]}}]}`
)

func pathKubectl(pods string) func([]string) (string, error) {
	return func(a []string) (string, error) {
		switch {
		case has(a, "endpointslices"):
			return pathSlices, nil
		case has(a, "pods"):
			return pods, nil
		}
		return pathService, nil
	}
}

// Off, the answer and the reads are as before; on, path groups the selected pods by app, and the first hop that breaks
// is said: two apps here, a port no pod declares there.
func TestServiceConnectivity_PathWithTheSwitchOnly(t *testing.T) {
	args := map[string]interface{}{"service_name": "frontend", "namespace": "shop"}
	t.Setenv("AI_CAUSE_DISCOVERY", "")
	calls := fakeKubectl(t, pathKubectl(pathPodsMixed))
	off, err := handleCheckServiceConnectivity(context.Background(), args, nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(off, `"path"`) || len(*calls) != 2 {
		t.Fatalf("off: %d reads, %s", len(*calls), off)
	}

	t.Setenv("AI_CAUSE_DISCOVERY", "true")
	calls = fakeKubectl(t, pathKubectl(pathPodsMixed))
	on, err := handleCheckServiceConnectivity(context.Background(), args, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(*calls) != 3 || strings.Join(verb((*calls)[2])[:6], " ") != "get pods -n shop -l route=front" {
		t.Fatalf("on reads %v", *calls)
	}
	m := decode(t, on)
	path := m["path"].(map[string]interface{})
	if path["broken_at"] != hopOneApp || len(path["apps"].([]interface{})) != 2 || path["selector"] != "route=front" {
		t.Fatalf("mixed path %v", path)
	}
	delete(m, "path")
	if offM := decode(t, off); len(offM) != len(m) {
		t.Fatalf("on changes more than path: %v vs %v", m, offM)
	}

	fakeKubectl(t, pathKubectl(pathPodsNoPort))
	on, _ = handleCheckServiceConnectivity(context.Background(), args, nil)
	path = decode(t, on)["path"].(map[string]interface{})
	gaps := path["ports_not_declared"].([]interface{})
	if path["broken_at"] != hopTargetPort || len(gaps) != 1 || gaps[0].(map[string]interface{})["target"] != "http" {
		t.Fatalf("no port path %v", path)
	}

	// pods that could not be read are said, and nothing is judged
	fakeKubectl(t, func(a []string) (string, error) {
		if has(a, "pods") {
			return kubectlErr(`Error from server (Forbidden): pods is forbidden`)
		}
		return pathKubectl(pathPodsMixed)(a)
	})
	on, _ = handleCheckServiceConnectivity(context.Background(), args, nil)
	path = decode(t, on)["path"].(map[string]interface{})
	if !strings.Contains(path["not_read"].(string), "forbidden") || path["broken_at"] != nil {
		t.Fatalf("refused %v", path)
	}
}

// A Service with no selector has no pods to read; ports are read as named or numbered, the one asked for only.
func TestServicePath_NoSelectorAndPorts(t *testing.T) {
	t.Setenv("AI_CAUSE_DISCOVERY", "true")
	calls := fakeKubectl(t, func(a []string) (string, error) {
		if has(a, "endpointslices") {
			return `{"items":[]}`, nil
		}
		return `{"spec":{"type":"ClusterIP","ports":[{"port":80}]}}`, nil
	})
	out, err := handleCheckServiceConnectivity(context.Background(), map[string]interface{}{"service_name": "byhand", "namespace": "shop"}, nil)
	if err != nil || len(*calls) != 2 || decode(t, out)["path"].(map[string]interface{})["broken_at"] != "" {
		t.Fatalf("%v %d %s", err, len(*calls), out)
	}
	sel, ports, selects := pathPorts(`{"spec":{"selector":{"a":"b"},"ports":[{"name":"http","port":80,"targetPort":8080},{"name":"m","port":9090},{"port":81,"targetPort":"web"}]}}`, "")
	if sel["a"] != "b" || !selects || len(ports) != 3 || ports[0].TargetNumber != 8080 || ports[1].TargetNumber != 9090 || ports[2].TargetName != "web" {
		t.Fatalf("ports %+v", ports)
	}
	if _, only, _ := pathPorts(`{"spec":{"ports":[{"name":"http","port":80},{"name":"m","port":9090}]}}`, "9090"); len(only) != 1 || only[0].Name != "m" {
		t.Fatalf("asked %+v", only)
	}
	pods, err := pathPods(`{"items":[{"metadata":{"name":"done"},"status":{"phase":"Succeeded"}},{"metadata":{"name":"going","deletionTimestamp":"2026-01-01T00:00:00Z"},"status":{"phase":"Running","conditions":[{"type":"Ready","status":"True"}]}}]}`)
	if err != nil || len(pods) != 1 || pods[0].Ready {
		t.Fatalf("pods %+v %v", pods, err)
	}
}
