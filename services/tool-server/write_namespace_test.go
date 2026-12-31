package main

import (
	"context"
	"encoding/json"
	"errors"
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

// writeNamespaceCasesFile is read by ai-service's test_write_namespace.py too: the chat stops before the approval card
// what is refused here.
const writeNamespaceCasesFile = "../ai-service/tests/fixtures/write_namespace_cases.json"

type writeNamespaceCase struct {
	Name    string                 `json:"name"`
	Outcome string                 `json:"outcome"` // refused, server-refused (the chat still shows its card), run, probe (a kind of unknown scope), discovered (the cluster says)
	Tool    string                 `json:"tool"`
	Args    map[string]interface{} `json:"args"`
	Server  string                 `json:"server"` // tool-server's refusal, where it is not the namespace
}

func writeNamespaceCases(t *testing.T) []writeNamespaceCase {
	t.Helper()
	raw, err := os.ReadFile(writeNamespaceCasesFile)
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []writeNamespaceCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 60 {
		t.Fatalf("only %d cases", len(file.Cases))
	}
	return file.Cases
}

// listKinds makes the cluster list every word of resourceType as one kind of the group it names, to the discovery a custom word asks; the
// calls of that read are not among the rig's.
func listKinds(t *testing.T, resourceType interface{}) {
	t.Helper()
	apiResourcesCache = map[string]apiResourcesEntry{}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	table := "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n"
	said, _ := resourceType.(string)
	for _, word := range strings.Split(strings.ToLower(said), ",") {
		word, group, _ := strings.Cut(word, ".")
		if group == "" {
			group = "example.com"
		}
		table += word + " " + group + "/v1 false " + word + "\n"
	}
	run := kubectlExec
	kubectlExec = func(ctx context.Context, args []string, stdin *string) ([]byte, error) {
		if slices.Contains(args, "api-resources") {
			return []byte(table), nil
		}
		return run(ctx, args, stdin)
	}
}

// maskedWriteRig leaves the approval gate off (ai.writeApproval: false).
func TestAWriteWithoutANamespace(t *testing.T) {
	for _, c := range writeNamespaceCases(t) {
		if c.Outcome == "discovered" {
			continue // TestAManifestOfAClusterWideCustomKindBesideANamespace
		}
		t.Run(c.Name, func(t *testing.T) {
			calls := maskedWriteRig(t)
			listKinds(t, c.Args["resource_type"])
			rec := callMaskedWrite(t, c.Tool, c.Args)
			switch c.Outcome {
			case "refused", "server-refused":
				said := c.Server // tool-server's own words, where it refuses for another reason first
				if said == "" {
					said = "no namespace was given"
				}
				if len(*calls) != 0 || rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), said) {
					t.Fatalf("status %d, kubectl %+v: %s", rec.Code, *calls, rec.Body)
				}
			case "run", "probe":
				if rec.Code != http.StatusOK || len(*calls) != 1 {
					t.Fatalf("status %d, kubectl %+v: %s", rec.Code, *calls, rec.Body)
				}
				argv := (*calls)[0].args
				if got := slices.Contains(argv, noNamespace); got != (c.Outcome == "probe") {
					t.Fatalf("kubectl %v", argv)
				}
				if ns, _ := c.Args["namespace"].(string); ns != "" && !slices.Contains(argv, ns) {
					t.Fatalf("kubectl %v without -n %s", argv, ns)
				}
			default:
				t.Fatalf("outcome %q", c.Outcome)
			}
		})
	}
}

// The MCP and approved-card paths carry a signed approval: the gate passes and the namespace is still asked for.
func TestASignedWriteWithoutANamespaceIsRefused(t *testing.T) {
	calls := maskedWriteRig(t)
	prevSecret := approvalSecret
	t.Cleanup(func() { approvalSecret = prevSecret })
	writeApprovalRequired, approvalSecret = true, "s3cret"
	args := map[string]interface{}{"resource_type": "deployment", "resource_name": "web"}
	token := signApproval("s3cret", "mcp-1", "u1", "prod", "k8s_delete_resource", args, time.Now().Unix()+60)
	raw, _ := json.Marshal(ToolCallRequest{Name: "k8s_delete_resource", Arguments: map[string]interface{}{"cluster": "prod", "resource_type": "deployment", "resource_name": "web"}})
	req := httptest.NewRequest(http.MethodPost, "/tools/call", strings.NewReader(string(raw)))
	req.Header.Set("Authorization", "Bearer t")
	req.Header.Set(approvalHeader, "mcp-1")
	req.Header.Set(approvalTokenHeader, token)
	rec := httptest.NewRecorder()
	handleCall(rec, req, buildToolRegistry())
	if len(*calls) != 0 || rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "no namespace was given") {
		t.Fatalf("status %d, kubectl %+v: %s", rec.Code, *calls, rec.Body)
	}
}

func TestAWriteSaysItsNamespace(t *testing.T) {
	fakeKubectl(t, func([]string) (string, error) { return "deployment.apps/web restarted\n", nil })
	for tool, args := range map[string]map[string]interface{}{
		"k8s_rollout":        {"action": "restart", "resource_type": "deployment", "resource_name": "web"},
		"k8s_scale":          {"resource_type": "deployment", "resource_name": "web", "replicas": 2},
		"k8s_patch_resource": {"resource_type": "deployment", "resource_name": "web", "patch": "{}"},
		"k8s_label_resource": {"resource_type": "deployment", "resource_name": "web", "labels": map[string]interface{}{"a": "b"}},
	} {
		args["namespace"] = "shop"
		out, err := buildToolRegistry()[tool].Handler(context.Background(), args, http.Header{})
		if err != nil || !strings.HasSuffix(out, "(namespace: shop)") {
			t.Errorf("%s: %q, %v", tool, out, err)
		}
	}
}

// A custom kind that turns out to live in a namespace: kubectl finds nothing under noNamespace and the answer asks.
func TestACustomKindOfANamespaceAsks(t *testing.T) {
	for _, answer := range []string{"No resources found\n", ""} {
		fakeKubectl(t, func([]string) (string, error) { return answer, nil })
		listKinds(t, "widgets")
		_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "widgets", "all": true}, http.Header{})
		if err == nil || !strings.Contains(err.Error(), "no namespace was given") {
			t.Errorf("%q: %v", answer, err)
		}
	}
}

// A cluster-wide custom object beside a document that names a namespace ran in 0.9.0 and still does; a custom kind of a
// namespace, or one the cluster does not list, is asked about.
func TestAManifestOfAClusterWideCustomKindBesideANamespace(t *testing.T) {
	apiResourcesCache = map[string]apiResourcesEntry{}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	calls := fakeKubectl(t, func(args []string) (string, error) {
		if slices.Contains(args, "api-resources") {
			return "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n" +
				"gatewayclasses gc gateway.networking.k8s.io/v1 false GatewayClass\n" +
				"widgets example.com/v1 true Widget\n", nil
		}
		return "gatewayclass.gateway.networking.k8s.io/eg created", nil
	})
	const gateway = "apiVersion: gateway.networking.k8s.io/v1\nkind: Gateway\nmetadata: {name: gw, namespace: shop}\n---\n"
	for kind, runs := range map[string]bool{
		"apiVersion: gateway.networking.k8s.io/v1\nkind: GatewayClass\nmetadata: {name: eg}\n": true,
		"apiVersion: example.com/v1\nkind: Widget\nmetadata: {name: w}\n":                      false,
		"apiVersion: example.com/v1\nkind: Unlisted\nmetadata: {name: u}\n":                    false,
		"apiVersion: other.io/v1\nkind: GatewayClass\nmetadata: {name: eg}\n":                  false,
	} {
		for tool, verb := range map[string]string{"k8s_apply_manifest": "apply", "k8s_create_resource": "create"} {
			*calls = nil
			_, err := buildToolRegistry()[tool].Handler(context.Background(), map[string]interface{}{"yaml_content": gateway + kind}, http.Header{})
			var wrote []string
			for _, argv := range *calls {
				if slices.Contains(argv, verb) {
					wrote = argv
				}
			}
			switch {
			case runs && (err != nil || wrote == nil || slices.Contains(wrote, "-n")):
				t.Errorf("%s %q: %v, %v", tool, kind, wrote, err)
			case !runs && (wrote != nil || err == nil || !strings.Contains(err.Error(), "no namespace was given") ||
				!strings.Contains(err.Error(), "can be applied in a call of its own")):
				t.Errorf("%s %q: %v, %v", tool, kind, wrote, err)
			}
		}
	}
}

// A discovery that cannot be read (an error, a refusal, one group not answering) calls no kind cluster-wide, whatever
// kubectl printed before it failed: nothing is written.
func TestADiscoveryThatFailsWritesNothing(t *testing.T) {
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	const manifest = "apiVersion: gateway.networking.k8s.io/v1\nkind: Gateway\nmetadata: {name: gw, namespace: shop}\n---\n" +
		"apiVersion: gateway.networking.k8s.io/v1\nkind: GatewayClass\nmetadata: {name: eg}\n"
	const listed = "NAME SHORTNAMES APIVERSION NAMESPACED KIND\ngatewayclasses gc gateway.networking.k8s.io/v1 false GatewayClass\n"
	for _, said := range []string{
		"Error from server (Forbidden): forbidden",
		listed + "error: unable to retrieve the complete list of server APIs: metrics.k8s.io/v1beta1",
	} {
		apiResourcesCache = map[string]apiResourcesEntry{}
		calls := fakeKubectl(t, func(args []string) (string, error) {
			if slices.Contains(args, "api-resources") {
				return said, errors.New("exit status 1")
			}
			return "created", nil
		})
		_, err := buildToolRegistry()["k8s_apply_manifest"].Handler(context.Background(), map[string]interface{}{"yaml_content": manifest}, http.Header{})
		if err == nil || !strings.Contains(err.Error(), "no namespace was given") || len(*calls) != 1 {
			t.Errorf("%q: %v, kubectl %v", said, err, *calls)
		}
	}
}

// Under noNamespace kubectl may change one object and fail on the next: the answer keeps its words and claims no more.
func TestAFailedRunOfACustomKindDoesNotSayNothingChanged(t *testing.T) {
	const said = "gadget.example.com/new created\nError from server (NotFound): namespaces \"x\" not found"
	fakeKubectl(t, func([]string) (string, error) { return said, errors.New("exit status 1") })
	listKinds(t, "gadgets")
	manifest := "apiVersion: example.com/v1\nkind: Gadget\nmetadata: {name: new}\n---\napiVersion: example.com/v1\nkind: Widget\nmetadata: {name: w}\n"
	for tool, args := range map[string]map[string]interface{}{
		"k8s_create_resource": {"yaml_content": manifest},
		"k8s_delete_resource": {"resource_type": "gadgets", "all": true},
	} {
		_, err := buildToolRegistry()[tool].Handler(context.Background(), args, http.Header{})
		if err == nil || !strings.Contains(err.Error(), "gadget.example.com/new created") ||
			!strings.Contains(err.Error(), "may have been") || strings.Contains(err.Error(), "nothing was changed") {
			t.Errorf("%s: %v", tool, err)
		}
	}
}

// What the -n of a custom kind rests on, with the kubectl of this machine against a stand-in API server: it asks for a
// cluster-wide kind outside any namespace whatever -n says, and for a namespaced one only inside noNamespace.
func TestKubectlWithNoNamespace(t *testing.T) {
	bin, err := exec.LookPath("kubectl")
	if err != nil {
		t.Skip("no kubectl")
	}
	var mu sync.Mutex
	var deleted []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodDelete {
			mu.Lock()
			deleted = append(deleted, r.URL.Path)
			mu.Unlock()
		}
		switch p := r.URL.Path; {
		case r.Method == http.MethodDelete && p == "/apis/example.com/v1/gadgets/one":
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Success"}`))
		case p == "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":[]}`))
		case p == "/apis":
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","groups":[{"name":"example.com","versions":[{"groupVersion":"example.com/v1","version":"v1"}],"preferredVersion":{"groupVersion":"example.com/v1","version":"v1"}}]}`))
		case p == "/apis/example.com/v1":
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"example.com/v1","resources":[
				{"name":"gadgets","singularName":"gadget","namespaced":false,"kind":"Gadget","verbs":["get","delete","list"]},
				{"name":"widgets","singularName":"widget","namespaced":true,"kind":"Widget","verbs":["get","delete","list"]}]}`))
		case p == "/apis/example.com/v1/gadgets/one":
			_, _ = w.Write([]byte(`{"apiVersion":"example.com/v1","kind":"Gadget","metadata":{"name":"one"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	config := filepath.Join(dir, "kubeconfig")
	if err := os.WriteFile(config, []byte("apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: "+srv.URL+"}}]\ncontexts: [{name: c, context: {cluster: c, namespace: default}}]\ncurrent-context: c\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, bin, append([]string{"--kubeconfig", config, "--cache-dir", dir}, args...)...).CombinedOutput()
		return string(out), err
	}
	if out, err := run("delete", "widgets", "one", "-n", noNamespace, "--wait=false"); err == nil {
		t.Fatalf("a namespaced object was found: %s", out)
	}
	if out, err := run("delete", "gadgets", "one", "-n", noNamespace, "--wait=false"); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if want := []string{"/apis/example.com/v1/namespaces/" + noNamespace + "/widgets/one", "/apis/example.com/v1/gadgets/one"}; !slices.Equal(deleted, want) {
		t.Fatalf("deleted %v", deleted)
	}
}
