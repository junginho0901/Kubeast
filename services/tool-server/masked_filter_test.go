package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// The tests here run each filter twice, over objects that differ only in their secret values: the two answers must be
// the same bytes. A filter that takes a value apart, or asks a yes/no question about it, would make them differ.

func secretsMasked(t *testing.T) {
	t.Helper()
	prev := redactOpts
	redactOpts = redact.Options{Enabled: true, Disabled: map[string]bool{}}
	t.Cleanup(func() { redactOpts = prev })
}

func secretAlert(c string) string {
	return "global:\n  url_api_token: " + strings.Repeat(c, 24) + "\nreceivers:\n- name: a\n  webhook_configs:\n  - url_password: " +
		strings.Repeat(c, 16) + "\nroute:\n  receiver: a\n"
}

func secretPEM(c string) string {
	return "-----BEGIN RSA PRIVATE KEY-----\n" + strings.Repeat(c, 64) + "\n" + strings.Repeat(c, 64) + "\n-----END RSA PRIVATE KEY-----\n"
}

// secretList is what kubectl get -o json prints of a mixed list holding secrets made of the letter c.
func secretList(c string) string {
	word := strings.Repeat(c, 12)
	list := map[string]any{"apiVersion": "v1", "kind": "List", "items": []any{
		map[string]any{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]any{"name": "am", "namespace": "shop"}, "data": map[string]any{
			"alertmanager.yml": secretAlert(c), "tls.key": secretPEM(c), "app.yaml": "database:\n  host: db\n  password: " + word + "\n",
			"api_token": word, "mode": "plain"}},
		map[string]any{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": map[string]any{"name": "web", "namespace": "shop"},
			"spec": map[string]any{"template": map[string]any{"spec": map[string]any{"containers": []any{map[string]any{"name": "web", "image": "nginx",
				"env": []any{map[string]any{"name": "DB_PASSWORD", "value": word}, map[string]any{"name": "MODE", "value": "plain"}}}}}}}},
		map[string]any{"apiVersion": "v1", "kind": "Secret", "metadata": map[string]any{"name": "db", "namespace": "shop"},
			"data": map[string]any{"password": base64.StdEncoding.EncodeToString([]byte(word))}},
	}}
	raw, _ := json.MarshalIndent(list, "", "  ")
	return string(raw)
}

// sent is what the model reads of one call: the handler's answer through handleCall's masking.
func sent(t *testing.T, out string, err error) string {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	masked, _ := redactToolOutput(out)
	return masked
}

func TestAJQProgramReadsMaskedObjects(t *testing.T) {
	secretsMasked(t)
	const am = `.items[] | select(.kind=="ConfigMap") | .data["alertmanager.yml"]`
	const app = `.items[] | select(.kind=="ConfigMap") | .data["app.yaml"]`
	const key = `.items[] | select(.kind=="ConfigMap") | .data["tls.key"]`
	const env = `.items[].spec.template.spec.containers[]?.env[]? | .value`
	for _, program := range []string{
		am + ` | split("\n") | map(select(test("url")))`,
		am + ` | explode`,
		am + ` | gsub("\n"; " ") | .[20:]`,
		am + ` | split("/")`,
		key + ` | split("\n")[1]`,
		key + ` | ascii_upcase | split("\n")`,
		app + ` | .[-13:]`,
		app + ` | test("password: aaaa")`,
		app + ` | split(": ")`,
		env + ` | explode`,
		env + ` | .[0:4]`,
		env + ` | . == "aaaaaaaaaaaa"`,
		`.items[] | select(.kind=="Secret") | .data.password | @base64d`,
		`.items[] | select(.kind=="Secret") | .data.password | .[0:8]`,
		`.items[] | .data? // {} | to_entries[] | select(.value | contains("aaaa")) | .key`,
		`[.items[] | tostring | explode] | add`,
	} {
		t.Run(program, func(t *testing.T) {
			answers := map[string]string{}
			for _, c := range []string{"a", "z"} {
				fakeKubectl(t, func([]string) (string, error) { return secretList(c), nil })
				out, err := handleJQQuery(ctxFor("c1"), map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "jq": program}, bearer())
				if err != nil { // a program's error holds what it was applied to
					out, err = err.Error(), nil
				}
				answers[c] = sent(t, out, err)
			}
			if answers["a"] != answers["z"] {
				t.Errorf("the answer depends on the secret values:\n%.600s\n%.600s", answers["a"], answers["z"])
			}
		})
	}
}

func TestAnOrdinaryJQProgramAnswersAsBefore(t *testing.T) {
	secretsMasked(t)
	fakeKubectl(t, func([]string) (string, error) { return secretList("a"), nil })
	out, err := handleJQQuery(ctxFor("c1"), map[string]interface{}{"resource_type": "configmaps", "namespace": "shop",
		"jq": `.items[] | {kind, name: .metadata.name, mode: .data.mode, image: .spec.template.spec.containers[0].image, keys: (.data // {} | keys)}`}, bearer())
	got := sent(t, out, err)
	for _, want := range []string{`"name":"am"`, `"mode":"plain"`, `"image":"nginx"`, `"keys":["alertmanager.yml","api_token","app.yaml","mode","tls.key"]`, `"keys":["password"]`} {
		if !strings.Contains(got, want) {
			t.Errorf("no %s in %s", want, got)
		}
	}
}

func TestACountGroupedByAValueGroupsTheMaskedOne(t *testing.T) {
	secretsMasked(t)
	fakeKubectl(t, func([]string) (string, error) { return secretList("a"), nil })
	out, err := handleCount(ctxFor("c1"), map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "group_by": ".data.api_token"}, bearer())
	if got := sent(t, out, err); strings.Contains(got, "aaaa") {
		t.Errorf("the value left as a group key: %s", got)
	}
}

func TestAGrepOfALogReadsMaskedLines(t *testing.T) {
	secretsMasked(t)
	logOf := func(c string) string {
		return "start\npassword=" + strings.Repeat(c, 12) + "\n" + secretPEM(c) + "done\n"
	}
	for _, grep := range []string{"aaaa", "password", "KEY", "="} {
		answers := map[string]string{}
		for _, c := range []string{"a", "z"} {
			fakeKubectl(t, func(args []string) (string, error) {
				if has(args, "logs") {
					return logOf(c), nil
				}
				return "web", nil
			})
			out, err := handleGetPodLogs(ctxFor("c1"), map[string]interface{}{"pod_name": "web", "namespace": "shop", "grep": grep}, bearer())
			answers[c] = sent(t, out, err)
		}
		if answers["a"] != answers["z"] {
			t.Errorf("grep %q depends on the secret values:\n%s\n%s", grep, answers["a"], answers["z"])
		}
	}
}

func TestADiffComparesMaskedTexts(t *testing.T) {
	secretsMasked(t)
	object := func(c, mode string) string {
		raw, _ := json.MarshalIndent(map[string]any{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]any{"name": "am", "namespace": "shop"},
			"data": map[string]any{"alertmanager.yml": secretAlert(c), "tls.key": secretPEM(c), "mode": mode}}, "", "  ")
		return string(raw)
	}
	answers := map[string]string{}
	for _, c := range []string{"a", "z"} {
		fakeKubectl(t, func(args []string) (string, error) {
			if has(args, "apply") {
				return object(c, "new"), nil
			}
			return object(c, "old"), nil
		})
		out, err := handleDiff(ctxFor("c1"), map[string]interface{}{"manifest": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: am\n  namespace: shop\ndata:\n  mode: new\n"}, bearer())
		answers[c] = sent(t, out, err)
	}
	if answers["a"] != answers["z"] || !strings.Contains(answers["a"], `"status":"changed"`) || !strings.Contains(answers["a"], "new") {
		t.Errorf("diff:\n%s\n%s", answers["a"], answers["z"])
	}
}

// am is a ConfigMap holding secrets made of the letter c.
func am(c string) map[string]any {
	word := strings.Repeat(c, 12)
	return map[string]any{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]any{"name": "am", "namespace": "shop"}, "data": map[string]any{
		"alertmanager.yml": secretAlert(c), "api_token": word, "app.yaml": "database:\n  password: " + word + "\n", "mode": "plain"}}
}

// secretCluster is an API server with one namespace of ConfigMaps holding secrets made of the letter c.
func secretCluster(t *testing.T, c string) *httptest.Server {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var body any
		switch r.URL.Path {
		case "/api":
			body = map[string]any{"kind": "APIVersions", "versions": []string{"v1"}}
		case "/apis":
			body = map[string]any{"kind": "APIGroupList", "apiVersion": "v1", "groups": []any{}}
		case "/api/v1":
			body = map[string]any{"kind": "APIResourceList", "groupVersion": "v1", "resources": []any{
				map[string]any{"name": "configmaps", "singularName": "configmap", "namespaced": true, "kind": "ConfigMap", "verbs": []string{"get", "list"}}}}
		case "/api/v1/namespaces/shop/configmaps":
			body = map[string]any{"apiVersion": "v1", "kind": "ConfigMapList", "metadata": map[string]any{}, "items": []any{am(c)}}
		case "/api/v1/namespaces/shop/configmaps/am":
			body = am(c)
		case "/api/v1/namespaces/shop/events":
			body = map[string]any{"apiVersion": "v1", "kind": "EventList", "metadata": map[string]any{}, "items": []any{}}
		default:
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

// throughKubectl runs the real kubectl through the proxy, against a stand-in API server.
func throughKubectl(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("kubectl"); err != nil {
		t.Skip("kubectl is not installed")
	}
	t.Setenv("KUBECACHEDIR", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	p, err := startKubeProxy()
	if err != nil {
		t.Fatal(err)
	}
	prevProxy, prevExec, prevImp := kubectlProxy, kubectlExec, impersonationEnabled
	kubectlProxy, impersonationEnabled = p, false
	kubectlExec = func(ctx context.Context, args []string, _ *string) ([]byte, error) {
		return exec.CommandContext(ctx, "kubectl", args...).CombinedOutput()
	}
	t.Cleanup(func() { kubectlProxy, kubectlExec, impersonationEnabled = prevProxy, prevExec, prevImp })
}

func TestAnExpressionKubectlComputesReadsMaskedObjects(t *testing.T) {
	secretsMasked(t)
	throughKubectl(t)
	get := func(output string) func(context.Context) (string, error) {
		return func(ctx context.Context) (string, error) {
			return handleGetResources(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "output": output}, bearer())
		}
	}
	calls := map[string]func(context.Context) (string, error){
		"jsonpath":       get(`jsonpath={.items[*].data.api_token}`),
		"jsonpath yaml":  get(`jsonpath={.items[*].data.alertmanager\.yml}`),
		"go-template":    get(`go-template={{range .items}}{{slice (index .data "app.yaml") 20}}{{end}}`),
		"custom-columns": get(`custom-columns=V:.data.api_token,M:.data.mode`),
		"tabular": func(ctx context.Context) (string, error) {
			return handleTabularQuery(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "columns": "V:.data.api_token,M:.data.mode"}, bearer())
		},
	}
	clusters := map[string]*httptest.Server{"a": secretCluster(t, "a"), "z": secretCluster(t, "z")}
	for name, call := range calls {
		answers := map[string]string{}
		for c, srv := range clusters {
			ctx, cancel := context.WithTimeout(ctxFor("c1"), 30*time.Second)
			ctx = withKubeconfigPath(ctx, clusterKubeconfig(t, srv.URL))
			ctx = auth.WithPayload(ctx, auth.TokenPayload{Email: "a@example.com"})
			out, err := call(ctx)
			answers[c] = sent(t, out, err)
			cancel()
		}
		if answers["a"] != answers["z"] {
			t.Errorf("%s depends on the secret values:\n%.600s\n%.600s", name, answers["a"], answers["z"])
		}
		if (name == "custom-columns" || name == "tabular") && !strings.Contains(answers["a"], "plain") {
			t.Errorf("%s: an ordinary value is gone: %s", name, answers["a"])
		}
	}
}

// The whole read takes a log line by line, where the rules that see a line alone know a key's first line only.
func TestALogReadWholeKeepsAKeyBlockAndASearchedValueMasked(t *testing.T) {
	secretsMasked(t)
	wholeOn(t)
	// the answer says when the log was read, to the second
	was := wholeLogNow
	wholeLogNow = func() time.Time { return logDay.Add(3 * time.Hour) }
	t.Cleanup(func() { wholeLogNow = was })
	for _, search := range []string{"", "aaaa", "zzzz", "password: aaaa", "KEY"} {
		read := func(c string) string {
			texts := append([]string{"INFO start"}, strings.Split(strings.TrimRight(secretPEM(c), "\n"), "\n")...)
			texts = append(texts, "password: "+strings.Repeat(c, 12), "INFO done")
			lines := background(len(texts), logDay, time.Second, func(i int) string { return texts[i] })
			onePod(lines).serve(t)
			a := args{"pod_name": "web-1", "namespace": "shop", "container": "app"}
			if search != "" {
				a["grep"] = search
			}
			out, err := handleGetPodLogs(context.Background(), a, http.Header{})
			return sent(t, out, err)
		}
		a, z := read("a"), read("z")
		if a != z {
			t.Errorf("grep %q: the answer tells the values apart:\n%s\n---\n%s", search, a, z)
		}
		if strings.Contains(a, "aaaaaaaa") {
			t.Errorf("grep %q: a secret value is in the answer:\n%s", search, a)
		}
	}
}

// bigList is a list of n times the objects of secretList.
func bigList(n int) string {
	var list struct {
		APIVersion string `json:"apiVersion"`
		Kind       string `json:"kind"`
		Items      []any  `json:"items"`
	}
	if err := json.Unmarshal([]byte(secretList("a")), &list); err != nil {
		panic(err)
	}
	items := list.Items
	for i := 1; i < n; i++ {
		list.Items = append(list.Items, items...)
	}
	raw, _ := json.MarshalIndent(list, "", "    ")
	return string(raw)
}

// The cost of a list's read with and without the masking before the filter, about 1 MiB and 8 MiB.
func BenchmarkAListReadForAFilter(b *testing.B) {
	prev := redactOpts
	redactOpts = redact.Options{Enabled: true, Disabled: map[string]bool{}}
	defer func() { redactOpts = prev }()
	for _, n := range []int{370, 2900} {
		text := bigList(n)
		for _, mask := range []bool{false, true} {
			b.Run(fmt.Sprintf("objects=%d/bytes=%d/masked=%v", 3*n, len(text), mask), func(b *testing.B) {
				b.ReportAllocs()
				for b.Loop() {
					read := text
					if mask {
						var ok bool
						if read, ok = maskRead(context.Background(), text); !ok {
							b.Fatal("not masked")
						}
					}
					var list map[string]any
					if err := json.Unmarshal([]byte(read), &list); err != nil {
						b.Fatal(err)
					}
					redact.StripSecrets(list)
				}
			})
		}
	}
}
