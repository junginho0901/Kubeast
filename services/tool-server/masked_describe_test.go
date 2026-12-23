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

// A describe lists an object's pods beside it: pages small enough to mask.
func TestADescribeReadsSmallPages(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "Name: data\n", nil })
	if _, err := handleDescribeResource(ctxFor("c1"), map[string]interface{}{"resource_type": "pvc", "resource_name": "data", "namespace": "shop"}, bearer()); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(*calls); !strings.Contains(got, computedChunk) {
		t.Errorf("describe asks no page size: %s", got)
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

// The note goes by what an operator is given, not by the word alone.
func TestTheMaskedPlacesAnOperatorIsGiven(t *testing.T) {
	var p maskedPlaces
	p.add(`{"items":[{"metadata":{"name":"a"},"data":{"api_token":"<REDACTED:api_token>"},"spec":{"replicas":1,"containers":[{"name":"c","env":[{"name":"PASSWORD","value":"<REDACTED:PASSWORD>"}]}]}}]}`)
	for _, expression := range []string{
		`.items[] | select(.metadata.name|contains("web"))`,
		`.items[] | select(.metadata.name|ascii_downcase|contains("web"))`,
		`.items[] | (.spec.replicas//0|tostring)`,
		`.items[] | [.metadata.name, .spec.replicas] | @tsv`,
		`[.items[]|.metadata.name] | contains(["a"])`,
		`.items[] | .metadata.name | @base64`,
		`.items[] | .spec.paths`,
	} {
		if p.readsMasked(expression) {
			t.Errorf("%s reads nothing masked", expression)
		}
	}
	for _, expression := range []string{
		`.items[] | select(.data|any(.=="x"))`,
		`.items[] | select(.data == {"api_token":"x"})`,
		`.items[] | select(.spec.containers == [{}])`,
		`.items[] | select(.data|all(. != "x"))`,
		`.items[] | select(.data.api_token|ascii_downcase|contains("x"))`,
		`.items[] | select(.data|tostring|contains("x"))`,
		`.items[] | .spec|tostring`,
		`.items[] | [.data] | @json`,
		`.items[] | [.metadata.name, .data.api_token] | @tsv`,
		`.items[] | select(tojson|test("x"))`,
		`[.items[] | .. | strings]`,
		`.items[] | @json`,
	} {
		if !p.readsMasked(expression) {
			t.Errorf("%s reads a masked value", expression)
		}
	}
}
