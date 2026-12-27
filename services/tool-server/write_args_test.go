package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
)

type writeArgsFixture struct {
	Tools map[string]map[string]string `json:"tools"`
	Cases []struct {
		Name, Tool, Refused string
		Args                map[string]interface{}
	} `json:"cases"`
	ClusterWide map[string]string `json:"cluster_wide"`
}

func writeArgsCases(t *testing.T) writeArgsFixture {
	t.Helper()
	raw, err := os.ReadFile("../ai-service/tests/fixtures/write_args_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var out writeArgsFixture
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// writeRig is maskedWriteRig that also keeps what a screen button's route was sent.
func writeRig(t *testing.T) (ran func() string) {
	t.Helper()
	calls := maskedWriteRig(t, "resource.node.cordon", "resource.cronjob.suspend", "resource.cronjob.trigger", "resource.workload.rollback")
	var routes []string
	_, restore := mockK8sService(t, func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, "kubeconfig") {
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			sent, _ := json.Marshal(body)
			routes = append(routes, r.URL.Path+" "+string(sent))
		}
		_, _ = w.Write([]byte(`{"kubeconfig":"","in_cluster":true}`))
	})
	t.Cleanup(restore)
	return func() string {
		var out []string
		for _, c := range *calls {
			out = append(out, strings.Join(c.args, " ")+" "+c.stdin)
		}
		return strings.Join(append(out, routes...), " ; ")
	}
}

// The Go table, the fixture ai-service holds its tool definitions to and the list of write tools are one list.
func TestEveryWriteToolHasItsArguments(t *testing.T) {
	fixture := writeArgsCases(t)
	got := map[string]map[string]string{}
	for tool, args := range writeArgs {
		got[tool] = map[string]string{}
		for name, kind := range args {
			got[tool][name] = string(kind)
		}
	}
	if !reflect.DeepEqual(got, fixture.Tools) {
		t.Errorf("writeArgs differs from the fixture:\n%v\n%v", got, fixture.Tools)
	}
	for tool := range writeTools {
		if _, ok := writeArgs[tool]; !ok {
			t.Errorf("%s writes and has no entry in writeArgs", tool)
		}
	}
	if len(writeArgs) != len(writeTools) {
		t.Errorf("%d entries for %d write tools", len(writeArgs), len(writeTools))
	}
}

func TestTheClusterWideKindsAreTheFixtures(t *testing.T) {
	got := map[string]string{}
	for word, kind := range builtinKinds {
		if kind.scope == scopeCluster {
			got[word] = kind.group
		}
	}
	if want := writeArgsCases(t).ClusterWide; !reflect.DeepEqual(got, want) {
		t.Errorf("builtinKinds differs from the fixture:\n%v\n%v", got, want)
	}
}

// A namespace beside a custom type the cluster serves cluster-wide is refused too.
func TestEveryObjectOfAClusterWideCustomTypeIsNotDeletedForOneNamespace(t *testing.T) {
	const served = "NAME SHORTNAMES APIVERSION NAMESPACED KIND\nclusterissuers ci cert-manager.io/v1 false ClusterIssuer\nwidgets example.com/v1 true Widget\n"
	for resourceType, runs := range map[string]bool{"clusterissuers": false, "ClusterIssuer": false, "ci": false,
		"pods,clusterissuers.cert-manager.io": false, "widgets": true, "widgets.example.com": true} {
		t.Run(resourceType, func(t *testing.T) {
			calls := maskedWriteRig(t)
			forget := func() {
				apiResourcesMu.Lock()
				defer apiResourcesMu.Unlock()
				clear(apiResourcesCache)
			}
			forget()
			t.Cleanup(forget)
			mocked := kubectlExec
			kubectlExec = func(ctx context.Context, args []string, stdin *string) ([]byte, error) {
				if slices.Contains(args, "api-resources") {
					return []byte(served), nil
				}
				return mocked(ctx, args, stdin)
			}
			rec := callMaskedWrite(t, "k8s_delete_resource", map[string]interface{}{"resource_type": resourceType, "namespace": "shop", "all": true})
			if ran := len(*calls) > 0; ran != runs || !runs && !strings.Contains(rec.Body.String(), "cluster-wide") {
				t.Errorf("status %d, ran %v: %s", rec.Code, *calls, rec.Body)
			}
		})
	}
}

func TestACommandsWordsRunAsTheCardShowsThem(t *testing.T) {
	calls := maskedWriteRig(t)
	callMaskedWrite(t, "k8s_execute_command", map[string]interface{}{"pod_name": "db-0", "namespace": "shop",
		"command": []interface{}{"rm", "-f", "/data/old ", 7}})
	if got := (*calls)[0].args; !slices.Equal(got[len(got)-4:], []string{"rm", "-f", "/data/old ", "7"}) {
		t.Errorf("ran %q", got)
	}
}

func TestAWriteWithAnArgumentItDoesNotHaveRunsNothing(t *testing.T) {
	for tool := range writeTools {
		t.Run(tool, func(t *testing.T) {
			ran := writeRig(t)
			rec := callMaskedWrite(t, tool, map[string]interface{}{"not_an_argument": "x"})
			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "not_an_argument") || ran() != "" {
				t.Errorf("status %d, ran %q: %s", rec.Code, ran(), rec.Body)
			}
		})
	}
}

func TestWriteArgumentCases(t *testing.T) {
	for _, c := range writeArgsCases(t).Cases {
		t.Run(c.Name, func(t *testing.T) {
			ran := writeRig(t)
			rec := callMaskedWrite(t, c.Tool, c.Args)
			if c.Refused != "" {
				if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), c.Refused) || ran() != "" {
					t.Errorf("status %d, ran %q: %s", rec.Code, ran(), rec.Body)
				}
			} else if rec.Code != http.StatusOK || ran() == "" {
				t.Errorf("status %d, ran %q: %s", rec.Code, ran(), rec.Body)
			}
		})
	}
}

// Every argument a tool takes shows in what runs. A new argument or tool without a line here fails.
func TestEveryArgumentOfAWriteReachesTheRun(t *testing.T) {
	cm := func(name string) string {
		return "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: " + name + "\n  namespace: shop\n"
	}
	type m = map[string]interface{}
	object := m{"apiVersion": "v1", "kind": "ConfigMap", "metadata": m{"name": "seen-object", "namespace": "shop"}}
	work := m{"resource_type": "deployment", "resource_name": "web", "namespace": "shop"}
	with := func(base m, more m) m {
		out := m{}
		for k, v := range base {
			out[k] = v
		}
		for k, v := range more {
			out[k] = v
		}
		return out
	}
	type sample struct {
		args m
		ran  string
	}
	target := func(extra m) map[string]sample {
		base := with(work, extra)
		return map[string]sample{
			"resource_type": {base, "deployment"},
			"resource_name": {base, "web"},
			"namespace":     {base, "-n shop"},
		}
	}
	add := func(into map[string]sample, more map[string]sample) map[string]sample {
		for k, v := range more {
			into[k] = v
		}
		return into
	}
	manifests := map[string]sample{
		"yaml_content":      {m{"yaml_content": cm("seen-yaml")}, "seen-yaml"},
		"manifest":          {m{"manifest": cm("seen-manifest")}, "seen-manifest"},
		"resource_manifest": {m{"resource_manifest": object}, "seen-object"},
	}
	patch := m{"patch": m{"a": "seen"}}
	del := m{"resource_type": "pods", "namespace": "shop", "all": true}
	undo := with(work, m{"action": "undo"})
	exec := m{"pod_name": "db-0", "namespace": "shop", "command": []string{"seen-command"}}
	job := m{"resource_name": "nightly", "namespace": "shop"}
	samples := map[string]map[string]sample{
		"k8s_apply_manifest":  manifests,
		"k8s_create_resource": manifests,
		"k8s_delete_resource": add(target(nil), map[string]sample{
			"all":              {del, "--all"},
			"force":            {with(del, m{"force": true}), "--force"},
			"grace_period":     {with(del, m{"grace_period": 7}), "--grace-period 7"},
			"wait":             {with(del, m{"wait": false}), "--wait=false"},
			"ignore_not_found": {with(del, m{"ignore_not_found": false}), "--ignore-not-found=false"},
		}),
		"k8s_patch_resource": add(target(patch), map[string]sample{
			"patch":         {with(work, patch), `{"a":"seen"}`},
			"patch_content": {with(work, m{"patch_content": `{"b":"seen"}`}), `{"b":"seen"}`},
			"patch_body":    {with(work, m{"patch_body": `{"c":"seen"}`}), `{"c":"seen"}`},
			"patch_type":    {with(work, with(patch, m{"patch_type": "merge"})), "--type merge"},
		}),
		"k8s_annotate_resource": add(target(m{"annotations": m{"k": "v"}}), map[string]sample{
			"annotations": {with(work, m{"annotations": m{"seen": "v"}}), "seen=v"},
			"overwrite":   {with(work, m{"annotations": m{"k": "v"}, "overwrite": true}), "--overwrite"},
		}),
		"k8s_remove_annotation": add(target(m{"keys": []string{"k"}}), map[string]sample{
			"keys":      {with(work, m{"keys": []string{"seen"}}), "seen-"},
			"overwrite": {with(work, m{"keys": []string{"k"}, "overwrite": true}), "--overwrite"},
		}),
		"k8s_label_resource": add(target(m{"labels": m{"k": "v"}}), map[string]sample{
			"labels":    {with(work, m{"labels": m{"seen": "v"}}), "seen=v"},
			"overwrite": {with(work, m{"labels": m{"k": "v"}, "overwrite": true}), "--overwrite"},
		}),
		"k8s_remove_label": add(target(m{"keys": []string{"k"}}), map[string]sample{
			"keys":      {with(work, m{"keys": []string{"seen"}}), "seen-"},
			"overwrite": {with(work, m{"keys": []string{"k"}, "overwrite": true}), "--overwrite"},
		}),
		"k8s_scale": add(target(m{"replicas": 2}), map[string]sample{
			"replicas": {with(work, m{"replicas": 7}), "--replicas 7"},
		}),
		"k8s_rollout": add(target(m{"action": "restart"}), map[string]sample{
			"action":   {with(work, m{"action": "restart"}), "rollout restart"},
			"revision": {with(undo, m{"revision": 4}), "--to-revision 4"},
			"timeout":  {with(work, m{"action": "status", "timeout": "61s"}), "--timeout 61s"},
		}),
		"k8s_execute_command": {
			"pod_name":  {exec, "exec db-0"},
			"namespace": {exec, "-n shop"},
			"container": {with(exec, m{"container": "side"}), "-c side"},
			"command":   {exec, "-- seen-command"},
			"cmd":       {m{"pod_name": "db-0", "namespace": "shop", "cmd": []string{"seen-cmd"}}, "-- seen-cmd"},
		},
		"k8s_cordon_node": {
			"resource_name": {m{"resource_name": "node-1"}, "/nodes/node-1/cordon"},
			"uncordon":      {m{"resource_name": "node-1", "uncordon": true}, "/uncordon"},
		},
		"k8s_cronjob_suspend": {
			"resource_name": {with(job, m{"suspend": true}), "nightly"},
			"namespace":     {with(job, m{"suspend": true}), "/namespaces/shop/"},
			"suspend":       {with(job, m{"suspend": false}), `{"suspend":false}`},
		},
		"k8s_cronjob_trigger": {
			"resource_name": {job, "nightly/trigger"},
			"namespace":     {job, "/namespaces/shop/"},
		},
	}
	var tools []string
	for tool := range writeTools {
		tools = append(tools, tool)
	}
	sort.Strings(tools)
	for _, tool := range tools {
		for name := range writeArgs[tool] {
			if _, ok := samples[tool][name]; !ok {
				t.Errorf("%s %s: no sample shows that it reaches the run", tool, name)
			}
		}
		for name, s := range samples[tool] {
			t.Run(tool+"/"+name, func(t *testing.T) {
				ran := writeRig(t)
				rec := callMaskedWrite(t, tool, s.args)
				if rec.Code != http.StatusOK || !strings.Contains(ran(), s.ran) {
					t.Errorf("status %d, %q is not in %q: %s", rec.Code, s.ran, ran(), rec.Body)
				}
			})
		}
	}
}
