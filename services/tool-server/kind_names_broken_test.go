package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// What kubectl prints, and ends with 1 on, while one API group does not answer: the rest of the list, then why.
const brokenKindList = kindList + "error: unable to retrieve the complete list of server APIs: metrics.k8s.io/v1beta1: the server is currently unable to handle the request\n"

func brokenRig(t *testing.T, printed string) *[][]string {
	t.Helper()
	apiResourcesCache = map[string]apiResourcesEntry{}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	return fakeKubectl(t, func(args []string) (string, error) {
		if slices.Contains(args, "api-resources") {
			return printed, errors.New("exit status 1")
		}
		return "done\n", nil
	})
}

func TestABrokenAPIGroupDoesNotStopAWriteOfATypeListedOnce(t *testing.T) {
	for _, namespace := range []string{"shop", ""} {
		calls := brokenRig(t, brokenKindList)
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "widget", "resource_name": "w1", "namespace": namespace}, http.Header{})
		if err != nil {
			t.Fatalf("in %q: %v", namespace, err)
		}
		if last := (*calls)[len(*calls)-1]; !slices.Contains(last, "widgets.v1.example.com") {
			t.Fatalf("kubectl %v", last)
		}
		if len(apiResourcesCache) != 0 {
			t.Error("a list that lacks a group was kept")
		}
	}
}

func TestWithABrokenAPIGroupAWordNotListedOnceWritesNothing(t *testing.T) {
	for _, c := range []struct{ word, printed, said string }{
		{"karpenter", brokenKindList, "could not be read"},
		{"gateways", brokenKindList, "gateways.networking.istio.io"},
		// a list kubectl could not make, or was stopped in the middle of, names nothing
		{"widget", kindList, "could not be read"},
		{"widget", "error: the server doesn't have a resource type\n", "could not be read"},
		// a line that is no row of the table names no type
		{"retrieve", brokenKindList, "could not be read"},
	} {
		calls := brokenRig(t, c.printed)
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": c.word, "resource_name": "x", "namespace": "shop"}, http.Header{})
		if err == nil || !strings.Contains(err.Error(), c.said) || wrote(*calls) {
			t.Errorf("%s: %v, kubectl %v", c.word, err, *calls)
		}
	}
}

// With this machine's kubectl against a stand-in API server one of whose groups answers 503.
func TestKubectlWithABrokenGroupStillNamesTheType(t *testing.T) {
	bin, err := exec.LookPath("kubectl")
	if err != nil {
		skipNoKubectl(t)
	}
	group := func(name string) string {
		return `{"name":"` + name + `","versions":[{"groupVersion":"` + name + `/v1","version":"v1"}],"preferredVersion":{"groupVersion":"` + name + `/v1","version":"v1"}}`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":["v1"]}`))
		case "/apis":
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","groups":[` + group("example.com") + "," + group("broken.example.com") + `]}`))
		case "/api/v1":
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"v1","resources":[]}`))
		case "/apis/example.com/v1":
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"example.com/v1","resources":[{"name":"widgets","singularName":"widget","namespaced":true,"kind":"Widget","verbs":["get","delete","list"]}]}`))
		default:
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	config := filepath.Join(dir, "kubeconfig")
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
		at := slices.Index(args, "api-resources")
		return exec.CommandContext(ctx, bin, append([]string{"--kubeconfig", config, "--cache-dir", dir}, args[at:]...)...).CombinedOutput()
	}
	got, _, err := writeTypes(context.Background(), http.Header{}, "widget", false)
	if err != nil || got != "widgets.v1.example.com" {
		t.Fatalf("%q %v", got, err)
	}
}

// Said on stderr as well: a run without -v shows no reason of a skip.
func skipNoKubectl(t *testing.T) {
	t.Helper()
	fmt.Fprintf(os.Stderr, "SKIPPED %s: no kubectl on PATH\n", t.Name())
	t.Skip("no kubectl on PATH")
}
