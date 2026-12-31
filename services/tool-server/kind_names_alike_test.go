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

// alikeCluster serves groups in the order given, one resource list each, and records what kubectl deletes or patches.
type alikeCluster struct {
	mu      sync.Mutex
	groups  [][2]string // group and version
	rows    map[string]string
	changed []string
}

func (c *alikeCluster) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.mu.Lock()
	defer c.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/api":
		_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":["v1"]}`))
		return
	case "/api/v1":
		_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"configmaps","singularName":"","namespaced":true,"kind":"ConfigMap","verbs":["get"]}]}`))
		return
	case "/apis":
		var said []string
		for _, g := range c.groups {
			one := `{"groupVersion":"` + g[0] + "/" + g[1] + `","version":"` + g[1] + `"}`
			said = append(said, `{"name":"`+g[0]+`","versions":[`+one+`],"preferredVersion":`+one+`}`)
		}
		_, _ = w.Write([]byte(`{"kind":"APIGroupList","groups":[` + strings.Join(said, ",") + `]}`))
		return
	}
	for _, g := range c.groups {
		rest, ok := strings.CutPrefix(r.URL.Path, "/apis/"+g[0]+"/"+g[1])
		if !ok {
			continue
		}
		row := c.rows[g[0]] // name, kind, namespaced
		f := strings.Fields(row)
		if rest == "" {
			short := ""
			if f[0] == "deployments" {
				short = `,"shortNames":["deploy"]`
			}
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"` + g[0] + "/" + g[1] + `","resources":[{"name":"` + f[0] + `"` + short + `,"singularName":"","namespaced":` + f[2] + `,"kind":"` + f[1] + `","verbs":["get","list","delete","patch"]}]}`))
			return
		}
		if r.Method != http.MethodGet {
			c.changed = append(c.changed, r.Method+" "+r.URL.Path)
		}
		object := `{"apiVersion":"` + g[0] + "/" + g[1] + `","kind":"` + f[1] + `","metadata":{"name":"x","namespace":"shop"}}`
		if !strings.HasSuffix(rest, "/x") {
			object = `{"apiVersion":"` + g[0] + "/" + g[1] + `","kind":"` + f[1] + `List","metadata":{},"items":[` + object + `]}`
		}
		_, _ = w.Write([]byte(object))
		return
	}
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
}

// alikeRig runs tool-server's kubectl calls with the real kubectl against c, each with no discovery kept.
func alikeRig(t *testing.T, c *alikeCluster) {
	t.Helper()
	bin, err := exec.LookPath("kubectl")
	if err != nil {
		skipNoKubectl(t)
	}
	srv := httptest.NewServer(c)
	t.Cleanup(srv.Close)
	config := filepath.Join(t.TempDir(), "kubeconfig")
	if err := os.WriteFile(config, []byte("apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: "+srv.URL+"}}]\ncontexts: [{name: c, context: {cluster: c}}]\ncurrent-context: c\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	apiResourcesCache = map[string]apiResourcesEntry{}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	kubectlAsNoOne(t)
	run := kubectlExec
	t.Cleanup(func() { kubectlExec = run })
	kubectlExec = func(ctx context.Context, args []string, _ *string) ([]byte, error) {
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		at := slices.IndexFunc(args, func(a string) bool { return a == "api-resources" || a == "delete" || a == "patch" || a == "get" })
		return exec.CommandContext(ctx, bin, append([]string{"--kubeconfig", config, "--cache-dir", t.TempDir()}, args[at:]...)...).CombinedOutput()
	}
}

func TestAWriteNeverReachesATypeThatOnlyLooksLikeTheOneNamed(t *testing.T) {
	widgets := func(groups ...[2]string) *alikeCluster {
		c := &alikeCluster{groups: groups, rows: map[string]string{}}
		for _, g := range groups {
			c.rows[g[0]] = "widgets Widget true"
		}
		return c
	}
	remove := func(word string, all bool) (string, error) {
		args := map[string]interface{}{"resource_type": word, "namespace": "shop", "wait": false}
		if all {
			args["all"] = true
		} else {
			args["resource_name"] = "x"
		}
		return buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(), args, http.Header{})
	}
	check := func(t *testing.T, c *alikeCluster, out string, err error, word string, want ...string) {
		t.Helper()
		c.mu.Lock()
		defer c.mu.Unlock()
		if !slices.Equal(c.changed, want) {
			t.Errorf("%s changed %v, want %v (%q, %v)", word, c.changed, want, out, err)
		}
	}
	t.Run("a look-alike group listed first", func(t *testing.T) {
		c := widgets([2]string{"corp.example.dev", "v1"}, [2]string{"corp.example", "v1beta1"})
		c.rows["corp.example.dev"] = "widgets Widget false"
		alikeRig(t, c)
		out, err := remove("widgets.corp.example", false)
		check(t, c, out, err, "widgets.corp.example", "DELETE /apis/corp.example/v1beta1/namespaces/shop/widgets/x")
		if !strings.Contains(out, "type: widgets.corp.example, namespace: shop") {
			t.Errorf("%q %v", out, err)
		}
	})
	t.Run("the group gone after the list was kept", func(t *testing.T) {
		c := widgets([2]string{"example.com", "v1"}, [2]string{"example.com.more", "v1"})
		alikeRig(t, c)
		if _, err := apiResources(context.Background(), http.Header{}); err != nil {
			t.Fatal(err)
		}
		c.mu.Lock()
		c.groups = c.groups[1:]
		c.mu.Unlock()
		out, err := remove("widgets.example.com", false)
		check(t, c, out, err, "widgets.example.com")
		if err == nil {
			t.Errorf("%q", out)
		}
	})
	t.Run("a short name in capitals", func(t *testing.T) {
		c := &alikeCluster{groups: [][2]string{{"apps", "v1"}, {"apps.example.io", "v1"}},
			rows: map[string]string{"apps": "deployments Deployment true", "apps.example.io": "deploy Thing true"}}
		alikeRig(t, c)
		for _, all := range []bool{false, true} {
			c.mu.Lock()
			c.changed = nil
			c.mu.Unlock()
			out, err := remove("Deploy.apps", all)
			check(t, c, out, err, "Deploy.apps", "DELETE /apis/apps/v1/namespaces/shop/deployments/x")
		}
	})
}
