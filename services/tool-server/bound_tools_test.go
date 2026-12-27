package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
)

// volumeGraph is shop's resource graph as k8s-service draws it: a bound claim, one waiting that names a volume, and the
// cluster's volumes and classes.
const volumeGraph = `{"nodes":[
{"id":"PersistentVolumeClaim/shop/own-claim","kind":"PersistentVolumeClaim","name":"own-claim","namespace":"shop","status":"Bound"},
{"id":"PersistentVolumeClaim/shop/waiting","kind":"PersistentVolumeClaim","name":"waiting","namespace":"shop","status":"Pending"},
{"id":"PersistentVolume//pv-own","kind":"PersistentVolume","name":"pv-own","namespace":"","status":"Bound"},
{"id":"PersistentVolume//pv-of-finance","kind":"PersistentVolume","name":"pv-of-finance","namespace":"","status":"Bound"},
{"id":"StorageClass//fast","kind":"StorageClass","name":"fast","namespace":"","status":"p"},
{"id":"StorageClass//class-of-others","kind":"StorageClass","name":"class-of-others","namespace":"","status":"p"}],
"edges":[
{"source":"PersistentVolumeClaim/shop/own-claim","target":"PersistentVolume//pv-own","type":"bound_to"},
{"source":"PersistentVolumeClaim/shop/waiting","target":"PersistentVolume//pv-of-finance","type":"bound_to"},
{"source":"StorageClass//fast","target":"PersistentVolume//pv-own","type":"provisions"},
{"source":"StorageClass//class-of-others","target":"PersistentVolume//pv-of-finance","type":"provisions"}]}`

// gpuAnswer is k8s-service's GPU dashboard, or with podsOnly the one it keeps to the caller's pods.
func gpuAnswer(podsOnly bool) string {
	const pod = `{"name":"own-train","namespace":"shop","phase":"Running","status":"Running","gpu_requested":1,"gpu_vendors":[{"vendor":"NVIDIA","requested":1}]}`
	if podsOnly {
		return `{"total_gpu_capacity":0,"total_gpu_allocatable":0,"total_gpu_used":1,"total_gpu_waiting":0,"vendors":[{"vendor":"NVIDIA","used":1}],"gpu_nodes":[],"gpu_pods":[` + pod + `],"device_plugins":[],"mig_enabled":false,"time_slicing_enabled":false,"time_slicing_config":null,"dra_pods":[]}`
	}
	return `{"total_gpu_capacity":8,"total_gpu_allocatable":8,"total_gpu_used":1,"total_gpu_waiting":0,"vendors":[{"vendor":"NVIDIA","capacity":8,"allocatable":8,"used":1}],"gpu_nodes":[{"name":"gpu-node-of-others","status":"Ready","gpu_capacity":8,"gpu_allocatable":8,"gpu_used":1,"gpu_vendors":[{"vendor":"NVIDIA","model":"some-model","capacity":8,"allocatable":8,"used":1}]}],"gpu_pods":[` + pod + `],"device_plugins":[],"mig_enabled":false,"time_slicing_enabled":false,"time_slicing_config":null,"dra_pods":[]}`
}

func TestALimitedGrantsResourceGraphHoldsItsClaimsVolumes(t *testing.T) {
	call := boundCluster(t)
	limited, _ := scopeCallers()
	for who, payload := range limited {
		status, text, _ := call(payload, "resource_graph", `"namespace":"shop",`)
		if !strings.Contains(text, "volumes_note") || !strings.Contains(text, "cannot be seen in this scope") {
			t.Errorf("%s: the graph does not say what it leaves out: %.900s", who, text)
		}
		compact := strings.NewReplacer(" ", "", "\n", "").Replace(text)
		for _, want := range []string{"PersistentVolume//pv-own", "StorageClass//fast", `"waiting"`, `"PersistentVolume":1`, `"StorageClass":1`, `"nodes_total":4`, `"edges_total":2`} {
			if !strings.Contains(compact, want) {
				t.Errorf("%s: %d, no %s in %.900s", who, status, want, text)
			}
		}
		for _, word := range []string{"pv-of-finance", "class-of-others"} {
			if strings.Contains(text, word) {
				t.Errorf("%s: the graph holds %s", who, word)
			}
		}
	}
}

func TestALimitedGrantsGPUAnswerIsOfItsPods(t *testing.T) {
	call := boundCluster(t)
	limited, _ := scopeCallers()
	for who, payload := range limited {
		status, text, _ := call(payload, "gpu", ``)
		var got map[string]interface{}
		if err := json.Unmarshal([]byte(text), &got); err != nil {
			t.Fatalf("%s: %d %.300s", who, status, text)
		}
		for _, key := range []string{"total_gpu_capacity", "total_gpu_allocatable", "total_gpu_free", "allocation_rate", "vendors", "node_counts", "models", "gpu_nodes"} {
			if v, has := got[key]; !has || v != nil {
				t.Errorf("%s: %s = %v, want null", who, key, v)
			}
		}
		if got["total_gpu_used"] != 1.0 || !strings.Contains(text, "own-train") || got["hint"] != nil {
			t.Errorf("%s: %.900s", who, text)
		}
		if refused, _ := got["refused"].(map[string]interface{}); !strings.Contains(fmt.Sprint(refused["nodes"]), "DRA devices") {
			t.Errorf("%s: refused = %v", who, got["refused"])
		}
		if refused, _ := got["refused"].(map[string]interface{}); !strings.Contains(fmt.Sprint(refused["nodes"]), "cannot be seen in this scope") {
			t.Errorf("%s: refused = %v", who, got["refused"])
		}
		if strings.Contains(text, "gpu-node-of-others") || strings.Contains(text, "some-model") {
			t.Errorf("%s: the answer holds a node", who)
		}
	}
}

func TestALimitedGrantsFindSaysWhatItCouldNotSearch(t *testing.T) {
	call := boundCluster(t)
	limited, _ := scopeCallers()
	runs := map[string]int{}
	prev := kubectlExec
	kubectlExec = func(ctx context.Context, args []string, in *string) ([]byte, error) {
		runs[strings.Join(args[:min(len(args), 3)], " ")]++
		return prev(ctx, args, in)
	}
	t.Cleanup(func() { kubectlExec = prev })
	for who, payload := range limited {
		payload.Namespaces = map[string][]string{"prod": {"shop", "web"}}
		clear(runs)
		status, text, _ := call(payload, "k8s_find_resource", `"query":"node-a","kinds":["pods","nodes","storageclasses"],`)
		var got struct {
			Hint        string                 `json:"hint"`
			Searched    map[string]interface{} `json:"searched"`
			NotSearched []string               `json:"not_searched"`
		}
		if err := json.Unmarshal([]byte(text), &got); err != nil {
			t.Fatalf("%s: %d %.300s", who, status, text)
		}
		if fmt.Sprint(got.NotSearched) != "[nodes storageclasses]" || fmt.Sprint(got.Searched["kinds"]) != "[pods]" || !strings.Contains(got.Hint, "cannot be seen in this scope") {
			t.Errorf("%s: %.900s", who, text)
		}
		for run, n := range runs {
			if (strings.Contains(run, "get nodes") || strings.Contains(run, "get storageclasses")) && n != 1 {
				t.Errorf("%s: %q ran %d times", who, run, n)
			}
		}
		if _, text, _ := call(payload, "k8s_find_resource", `"query":"sho","kinds":["namespaces"],`); !strings.Contains(strings.ReplaceAll(text, " ", ""), `"name":"shop"`) {
			t.Errorf("%s: its own namespace by name: %.900s", who, text)
		}
	}
}

func TestALimitedGrantsUnchangedTimelineSpeaksOfTheNodesNow(t *testing.T) {
	t.Setenv("AI_TIMELINE_CHANGES", "true")
	call := boundCluster(t)
	limited, _ := scopeCallers()
	for who, payload := range limited {
		status, text, _ := call(payload, "timeline", `"view":"changes","namespace":"shop",`)
		for _, want := range []string{"Nothing changed", "nodes pods are on now", "a pod has left"} {
			if !strings.Contains(text, want) {
				t.Errorf("%s: %d, no %q in %.900s", who, status, want, text)
			}
		}
	}
}

func TestALimitedGrantsNamespaceSearchSaysWhereItLooked(t *testing.T) {
	call := boundCluster(t)
	limited, _ := scopeCallers()
	for who, payload := range limited {
		status, text, _ := call(payload, "k8s_find_resource", `"query":"finance","kinds":["namespaces"],`)
		if !strings.Contains(text, "Only the namespaces of your grant were searched") {
			t.Errorf("%s: %d %.900s", who, status, text)
		}
	}
}

// A grant of the whole cluster gets these answers byte for byte.
func TestAWholeClusterGrantsAnswers(t *testing.T) {
	call := boundCluster(t)
	_, whole := scopeCallers()
	var got strings.Builder
	for _, c := range []struct{ tool, args string }{
		{"resource_graph", `"namespace":"shop",`},
		{"gpu", ``},
		{"storage_summary", ``},
		{"k8s_find_resource", `"query":"node-a","kinds":["pods","nodes","persistentvolumes","storageclasses"],`},
		{"k8s_find_resource", `"query":"sho","kinds":["namespaces"],`},
		{"k8s_describe_resource", `"resource_type":"node","resource_name":"node-a","namespace":"shop",`},
		{"k8s_get_resources", `"resource_type":"namespaces","namespace":"shop",`},
	} {
		status, text, _ := call(whole, c.tool, c.args)
		if status != http.StatusOK {
			t.Fatalf("%s: %d %.300s", c.tool, status, text)
		}
		fmt.Fprintf(&got, "== %s %s\n%s\n", c.tool, c.args, text)
	}
	const file = "testdata/whole_cluster_answers.golden"
	if to := os.Getenv("WRITE_ANSWERS"); to != "" {
		if err := os.WriteFile(to, []byte(got.String()), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if got.String() != string(want) {
		t.Errorf("answers differ from %s:\n%s", file, got.String())
	}
}
