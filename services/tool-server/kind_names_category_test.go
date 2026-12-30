package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// kubectl takes a word for a category before it takes it for a type, so every write names each type whole.
func TestAWriteNamesEveryTypeWhole(t *testing.T) {
	for _, c := range []struct {
		tool, resourceType, namespace, want string
		more                                map[string]interface{}
	}{
		{"k8s_delete_resource", "pods", "shop", "pods.v1.", nil},
		{"k8s_delete_resource", "Po", "shop", "pods.v1.", nil},
		{"k8s_delete_resource", "deploy", "shop", "deployments.apps", nil},
		{"k8s_delete_resource", "namespace", "", "namespaces.v1.", nil},
		{"k8s_delete_resource", "deployments, svc,widget", "shop", "deployments.apps,services.v1.,widgets.v1.example.com", nil},
		{"k8s_patch_resource", "cm", "shop", "configmaps.v1.", map[string]interface{}{"patch": map[string]interface{}{"data": map[string]interface{}{"a": "b"}}}},
		{"k8s_scale", "sts", "shop", "statefulsets.apps", map[string]interface{}{"replicas": float64(1)}},
		{"k8s_label_resource", "secret", "shop", "secrets.v1.", map[string]interface{}{"labels": map[string]interface{}{"a": "b"}}},
		{"k8s_rollout", "deployment", "shop", "deployments.apps/x", map[string]interface{}{"action": "restart"}},
	} {
		calls := kindRig(t)
		args := map[string]interface{}{"resource_type": c.resourceType, "resource_name": "x", "namespace": c.namespace}
		for k, v := range c.more {
			args[k] = v
		}
		if _, err := buildToolRegistry()[c.tool].Handler(context.Background(), args, http.Header{}); err != nil {
			t.Errorf("%s %s: %v", c.tool, c.resourceType, err)
			continue
		}
		if last := (*calls)[len(*calls)-1]; !slices.Contains(last, c.want) {
			t.Errorf("%s %s: kubectl %v", c.tool, c.resourceType, last)
		}
		reads := 0
		for _, call := range *calls {
			if slices.Contains(call, "api-resources") {
				reads++
			}
		}
		if custom := strings.Contains(c.resourceType, "widget"); custom != (reads == 1) || reads > 1 {
			t.Errorf("%s %s: the list of kinds was read %d times", c.tool, c.resourceType, reads)
		}
	}
}

// A word the cluster lists as no type, or a list that holds one, writes nothing in a namespace either.
func TestAWordThatIsNoOneKindWritesNothingInANamespace(t *testing.T) {
	for _, resourceType := range []string{"karpenter", "pods,karpenter", "deployments,gateways", ","} {
		calls := kindRig(t)
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": resourceType, "all": true, "namespace": "shop"}, http.Header{})
		if err == nil || !strings.Contains(err.Error(), "nothing was changed") || wrote(*calls) {
			t.Errorf("%s: %v, kubectl %v", resourceType, err, *calls)
		}
	}
}

// With this machine's kubectl against a stand-in API server whose custom types take built-in words as categories: the
// names a write gives reach the type meant.
func TestKubectlTakesNoCategoryForAWholeName(t *testing.T) {
	bin, err := exec.LookPath("kubectl")
	if err != nil {
		skipNoKubectl(t)
	}
	var mu sync.Mutex
	var deleted []string
	said := func() []string { // what the stand-in was asked to delete, read under its lock
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(deleted)
	}
	list := func(gv string, resources ...string) string {
		return `{"kind":"APIResourceList","groupVersion":"` + gv + `","resources":[` + strings.Join(resources, ",") + `]}`
	}
	resource := func(name, kind, more string) string {
		return `{"name":"` + name + `","singularName":"` + strings.ToLower(kind) + `","namespaced":true,"kind":"` + kind + `","verbs":["get","delete","list"]` + more + `}`
	}
	group := func(name string) string {
		return `{"name":"` + name + `","versions":[{"groupVersion":"` + name + `/v1","version":"v1"}],"preferredVersion":{"groupVersion":"` + name + `/v1","version":"v1"}}`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodDelete {
			mu.Lock()
			deleted = append(deleted, r.URL.Path)
			mu.Unlock()
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Success"}`))
			return
		}
		switch p := r.URL.Path; p {
		case "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":["v1"]}`))
		case "/apis":
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","groups":[` + group("apps") + "," + group("example.com") + `]}`))
		case "/api/v1":
			_, _ = w.Write([]byte(list("v1", resource("pods", "Pod", `,"shortNames":["po"]`))))
		case "/apis/apps/v1":
			_, _ = w.Write([]byte(list("apps/v1", resource("deployments", "Deployment", `,"shortNames":["deploy"]`))))
		case "/apis/example.com/v1":
			_, _ = w.Write([]byte(list("example.com/v1", resource("widgets", "Widget", `,"categories":["pods","deployments"]`))))
		case "/apis/example.com/v1/namespaces/shop/widgets/x":
			_, _ = w.Write([]byte(`{"apiVersion":"example.com/v1","kind":"Widget","metadata":{"name":"x","namespace":"shop"}}`))
		case "/api/v1/namespaces/shop/pods/x":
			_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"Pod","metadata":{"name":"x","namespace":"shop"}}`))
		case "/apis/apps/v1/namespaces/shop/deployments/x":
			_, _ = w.Write([]byte(`{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"x","namespace":"shop"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	config := filepath.Join(dir, "kubeconfig")
	if err := os.WriteFile(config, []byte("apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: "+srv.URL+"}}]\ncontexts: [{name: c, context: {cluster: c}}]\ncurrent-context: c\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var want []string
	for word, path := range map[string]string{"pods": "/api/v1/namespaces/shop/pods/x", "po": "/api/v1/namespaces/shop/pods/x",
		"deployments": "/apis/apps/v1/namespaces/shop/deployments/x", "deploy": "/apis/apps/v1/namespaces/shop/deployments/x"} {
		name, _, err := writeTypes(context.Background(), http.Header{}, word, false)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		out, err := exec.CommandContext(ctx, bin, "--kubeconfig", config, "--cache-dir", dir, "delete", name, "x", "-n", "shop", "--wait=false").CombinedOutput()
		cancel()
		if err != nil {
			t.Fatalf("%s: %v: %s", name, err, out)
		}
		want = append(want, path)
		if !slices.Equal(said(), want) {
			t.Fatalf("%s deleted %v", name, said())
		}
	}
	// the control: the bare word is the category's type to this kubectl and server, so the stand-in tells them apart
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "--kubeconfig", config, "--cache-dir", dir, "delete", "pods", "x", "-n", "shop", "--wait=false").CombinedOutput()
	if err != nil || said()[len(said())-1] != "/apis/example.com/v1/namespaces/shop/widgets/x" {
		t.Fatalf("the bare word: %v %s, deleted %v", err, out, said())
	}
}
