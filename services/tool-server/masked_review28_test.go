package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func storeLines(t *testing.T, lines []string) {
	t.Helper()
	var rows []any
	for i, l := range lines {
		rows = append(rows, map[string]any{"ts": fmt.Sprintf("2026-12-23T00:00:00.%09dZ", i), "namespace": "shop", "pod": "p", "container": "c", "line": l})
	}
	body, _ := json.Marshal(map[string]any{"resultType": "streams", "effectiveQuery": "{}", "lines": rows, "total": len(rows)})
	fakeK8sService(t, func(*http.Request) (int, string) { return http.StatusOK, string(body) })
}

func storeReads(t *testing.T) map[string]string {
	t.Helper()
	got := map[string]string{}
	for name, call := range map[string]func() (string, error){
		"loki_query": func() (string, error) {
			return handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{a="b"}`, "namespace": "shop"}, bearer())
		},
		"log search": func() (string, error) {
			return handleLogSearch(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		},
	} {
		out, err := call()
		got[name] = sent(t, out, err)
	}
	return got
}

// A line that only names a key's mark hides no line after it.
func TestAMentionOfAKeyMarkHidesNoLaterLine(t *testing.T) {
	secretsMasked(t)
	lines := []string{"signing key must start with -----BEGIN PRIVATE KEY----- (got a path)"}
	for i := 0; i < 90; i++ {
		lines = append(lines, fmt.Sprintf("ERROR payment refused %d", i))
	}
	storeLines(t, lines)
	for name, got := range storeReads(t) {
		if n := strings.Count(got, "payment refused"); n < 90 {
			t.Errorf("%s: %d of 90 lines", name, n)
		}
	}
}

// A body folded short is masked to the END line, whatever stands before the BEGIN line or around its mark.
func TestAShortFoldedKeyBodyIsMasked(t *testing.T) {
	secretsMasked(t)
	for _, begin := range []string{"-----BEGIN PRIVATE KEY-----", `{"m":"-----BEGIN PRIVATE KEY-----","level":"info"}`} {
		storeLines(t, []string{begin, "Ab3dAb3dAb3d", "Cd4eCd4e", "-----END PRIVATE KEY-----", "after the key"})
		for read, got := range storeReads(t) {
			if strings.Contains(got, "Ab3d") || strings.Contains(got, "Cd4e") || !strings.Contains(got, "after the key") {
				t.Errorf("%s, %s: %s", begin, read, got)
			}
		}
	}
}

// A BEGIN mark that is the value of a field in the middle of a logfmt line is no sentence about the mark: the field
// that follows it must not count as more words.
func TestAShortFoldedKeyBodyBetweenLogfmtFieldsIsMasked(t *testing.T) {
	secretsMasked(t)
	line := func(s string) string { return `level=info msg="` + s + `" app=x` }
	storeLines(t, []string{line("-----BEGIN PRIVATE KEY-----"), line("Ab3dAb3dAb3d"), line("Cd4eCd4e"), line("-----END PRIVATE KEY-----"), "after the key"})
	for read, got := range storeReads(t) {
		if strings.Contains(got, "Ab3d") || strings.Contains(got, "Cd4e") || !strings.Contains(got, "after the key") {
			t.Errorf("%s: %s", read, got)
		}
	}
}

// A key printed a line at a time, each behind a time or inside a JSON record, loses its body.
func TestAKeyBodyBehindAPrefixIsMasked(t *testing.T) {
	secretsMasked(t)
	body := []string{strings.Repeat("Ab3d", 16), strings.Repeat("Cd4e", 16), "Zm9vQmFyUXV4cw=="}
	for name, wrap := range map[string]func(int, string) string{
		"bare": func(_ int, s string) string { return s },
		"time and level": func(i int, s string) string {
			return fmt.Sprintf("2026-12-23T00:00:%02d.%dZ INFO [main] %s", i, i*977, s)
		},
		"json": func(i int, s string) string {
			return fmt.Sprintf(`{"ts":"2026-12-23T00:00:%02dZ","seq":%d,"msg":"%s"}`, i, i*13, s)
		},
		"kubectl prefix": func(_ int, s string) string { return "[pod/web-0/app] " + s },
	} {
		all := append(append([]string{"-----BEGIN PRIVATE KEY-----"}, body...), "-----END PRIVATE KEY-----", "after the key")
		var lines []string
		for i, l := range all {
			lines = append(lines, wrap(i, l))
		}
		storeLines(t, lines)
		for tool, got := range storeReads(t) {
			for _, part := range []string{"Ab3dAb3d", "Cd4eCd4e", "Zm9vQmFy"} {
				if strings.Contains(got, part) {
					t.Errorf("%s, %s: %s of the key left", name, tool, part)
				}
			}
			if !strings.Contains(got, "after the key") {
				t.Errorf("%s, %s: the line after the key is gone", name, tool)
			}
		}
	}
}

// The note goes with a filter whose expression reads a masked key, and with no other.
func TestTheMaskedNoteFollowsWhatTheExpressionReads(t *testing.T) {
	secretsMasked(t)
	fakeKubectl(t, func(args []string) (string, error) {
		if has(args, "logs") {
			return "password=aaaaaaaaaaaa\ndone\n", nil
		}
		return secretList("a"), nil
	})
	run := func(call func(context.Context) (string, error)) string {
		ctx, _ := withReadMasks(ctxFor("c1"))
		out, err := call(ctx)
		return sent(t, out, err)
	}
	jq := func(program string) string {
		return run(func(ctx context.Context) (string, error) {
			return handleJQQuery(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "jq": program}, bearer())
		})
	}
	for _, program := range []string{
		`.items | length`,
		`[.items[] | select(.status.phase == "Running")] | length`,
		`.items[] | select(.status.phase == "Failed") | .metadata.name`,
		`[.items[].spec.template.spec.containers[]? | .image] | length`,
		`[.items[] | .spec.replicas // 0] | add`,
	} {
		if got := jq(program); strings.Contains(got, "masked_values") {
			t.Errorf("%s reads nothing masked and says it does: %s", program, got)
		}
	}
	for _, program := range []string{
		`.items[] | select(.data.api_token == "aaaaaaaaaaaa") | .metadata.name`,
		`.items[] | if .data.api_token == "x" then "yes" else "no" end`,
		`[.items[].data[]? | select(. == "aaaaaaaaaaaa")] | length`,
		`[.items[] | (.data // {}) | to_entries[] | select(.value == "x")] | length`,
		`[.items[] | tostring | select(test("aaaa"))] | length`,
		`[.. | strings | select(. == "aaaaaaaaaaaa")] | length`,
		`[.items[].spec.template.spec.containers[]?.env[]? | select(.value == "aaaaaaaaaaaa")] | length`,
		`[.items[] | select(.data["alertmanager.yml"] // "" | test("aaaa"))] | length`,
	} {
		if got := jq(program); !strings.Contains(got, "masked_values") {
			t.Errorf("%s says nothing of the masking: %s", program, got)
		}
	}
	count := func(by string) string {
		return run(func(ctx context.Context) (string, error) {
			return handleCount(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "group_by": by}, bearer())
		})
	}
	if got := count(".metadata.name"); strings.Contains(got, "masked_values") {
		t.Errorf("grouping by name carries the note: %s", got)
	}
	for _, by := range []string{".data.api_token", ".data"} {
		if got := count(by); !strings.Contains(got, "masked_values") {
			t.Errorf("grouping by %s says nothing: %s", by, got)
		}
	}
	for _, grep := range []string{"timeout", "aaaa"} {
		if got := run(func(ctx context.Context) (string, error) {
			return handleGetPodLogs(ctx, map[string]interface{}{"pod_name": "web", "namespace": "shop", "grep": grep}, bearer())
		}); strings.Contains(got, maskedValuesNote) {
			t.Errorf("a log with no line of %q carries the note: %s", grep, got)
		}
	}
}

// Secrets named beside another kind are described as the other kind is: from masked objects, or not at all.
func TestADescribeOfSecretsAndAnotherKindShowsNoValue(t *testing.T) {
	secretsMasked(t)
	throughKubectl(t)
	answers := map[string]string{}
	for _, c := range []string{"a", "z"} {
		srv := secretCluster(t, c)
		inner := srv.Config.Handler
		srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body any
			switch r.URL.Path {
			case "/api/v1":
				body = map[string]any{"kind": "APIResourceList", "groupVersion": "v1", "resources": []any{
					map[string]any{"name": "configmaps", "singularName": "configmap", "namespaced": true, "kind": "ConfigMap", "verbs": []string{"get", "list"}},
					map[string]any{"name": "secrets", "singularName": "secret", "namespaced": true, "kind": "Secret", "verbs": []string{"get", "list"}}}}
			case "/api/v1/namespaces/shop/secrets/am":
				body = map[string]any{"apiVersion": "v1", "kind": "Secret", "metadata": map[string]any{"name": "am", "namespace": "shop"}, "type": "Opaque",
					"data": map[string]any{"password": base64.StdEncoding.EncodeToString([]byte(strings.Repeat(c, 12)))}}
			default:
				inner.ServeHTTP(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(body)
		})
		ctx, cancel := callOn(t, srv.URL)
		out, err := handleDescribeResource(ctx, map[string]interface{}{"resource_type": "configmaps,secrets", "resource_name": "am", "namespace": "shop"}, bearer())
		answers[c] = sent(t, out, err)
		cancel()
	}
	if !strings.Contains(answers["a"], "plain") || !strings.Contains(answers["a"], "Opaque") || strings.Contains(answers["a"], "aaaa") || answers["a"] != answers["z"] {
		t.Errorf("describe shows a value:\n%.900s\n%.900s", answers["a"], answers["z"])
	}
}

// binaryData stays base64 when it is masked, so kubectl can still read the object.
func TestADescribeWithAMaskedBinaryKeyStillDescribes(t *testing.T) {
	secretsMasked(t)
	throughKubectl(t)
	srv := secretCluster(t, "a")
	inner := srv.Config.Handler
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/shop/configmaps/am" {
			inner.ServeHTTP(w, r)
			return
		}
		cm := am("a")
		cm["binaryData"] = map[string]any{"token": base64.StdEncoding.EncodeToString([]byte("qqqqqqqqqqqq"))}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(cm)
	})
	ctx, cancel := callOn(t, srv.URL)
	defer cancel()
	out, err := handleDescribeResource(ctx, map[string]interface{}{"resource_type": "configmaps", "resource_name": "am", "namespace": "shop"}, bearer())
	got := sent(t, out, err)
	if !strings.Contains(got, "token") || !strings.Contains(got, "plain") || strings.Contains(got, "illegal base64") || strings.Contains(got, "qqqq") {
		t.Errorf("describe: %.900s", got)
	}
}

// A computed read is asked for in small pages, and once more in smaller ones when a page was too large to mask.
func TestAComputedReadTooLargeToMaskIsReadInSmallerPages(t *testing.T) {
	secretsMasked(t)
	calls := fakeKubectl(t, func(args []string) (string, error) {
		if has(args, computedChunk) {
			return "", fmt.Errorf("error: kubeast proxy: the answer is too large to mask")
		}
		if has(args, "describe") {
			return "Name: am\n", nil
		}
		return "am", nil
	})
	for name, call := range map[string]func() (string, error){
		"describe": func() (string, error) {
			return handleDescribeResource(ctxFor("c1"), map[string]interface{}{"resource_type": "pvc", "resource_name": "d", "namespace": "shop"}, bearer())
		},
		"table": func() (string, error) {
			return handleTabularQuery(ctxFor("c1"), map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "columns": "NAME:.metadata.name"}, bearer())
		},
		"jsonpath": func() (string, error) {
			return handleGetResources(ctxFor("c1"), map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "output": "jsonpath={.items[*].metadata.name}"}, bearer())
		},
	} {
		*calls = nil
		out, err := call()
		if got := sent(t, out, err); !strings.Contains(got, "am") || len(*calls) < 2 || !has((*calls)[len(*calls)-1], smallerChunk) {
			t.Errorf("%s: %q after %v", name, got, *calls)
		}
	}
}

// A printer column named for a credential keeps its value from a wide table.
func TestAWideTableMasksACredentialColumn(t *testing.T) {
	secretsMasked(t)
	fakeKubectl(t, func([]string) (string, error) {
		return "NAME    API TOKEN      READY   PASSWORD\nfirst   qqqqqqqqqqqq   True    wwwwwwww\nsecond  <none>         True    <none>\n", nil
	})
	out, err := handleGetResources(ctxFor("c1"), map[string]interface{}{"resource_type": "widgets.example.com", "namespace": "shop", "output": "wide"}, bearer())
	got := sent(t, out, err)
	if strings.Contains(got, "qqqq") || strings.Contains(got, "wwww") || !strings.Contains(got, "first") || !strings.Contains(got, "True") || !strings.Contains(got, "<none>") {
		t.Errorf("wide: %s", got)
	}
}

// A diff that changes nothing outside the masked values says so and names the keys to look at.
func TestADiffOfOnlyMaskedValuesNamesTheKeys(t *testing.T) {
	secretsMasked(t)
	object := func(token string) string {
		raw, _ := json.MarshalIndent(map[string]any{"apiVersion": "v1", "kind": "ConfigMap", "metadata": map[string]any{"name": "am", "namespace": "shop"},
			"data": map[string]any{"api_token": token, "mode": "plain"}}, "", "  ")
		return string(raw)
	}
	fakeKubectl(t, func(args []string) (string, error) {
		if has(args, "apply") {
			return object("bbbbbbbbbbbb"), nil
		}
		return object("aaaaaaaaaaaa"), nil
	})
	ctx, _ := withReadMasks(ctxFor("c1"))
	out, err := handleDiff(ctx, map[string]interface{}{"manifest": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: am\n  namespace: shop\ndata:\n  mode: plain\n"}, bearer())
	got := sent(t, out, err)
	if !strings.Contains(got, `"status":"unchanged_outside_masked_values"`) || !strings.Contains(got, `"masked_keys":["api_token"]`) {
		t.Errorf("diff: %s", got)
	}
}
