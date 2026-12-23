package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

func TestAnEmptyOrCountedAnswerOverMaskedValuesSaysSo(t *testing.T) {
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
		`.items[] | select(.data.api_token == "aaaaaaaaaaaa") | .metadata.name`,
		`[.items[] | select(.data.api_token == "aaaaaaaaaaaa")] | length`,
		`.items | any(.data.api_token == "aaaaaaaaaaaa")`,
	} {
		if got := jq(program); !strings.Contains(got, maskedValuesNote) {
			t.Errorf("%s says nothing of the masking: %s", program, got)
		}
	}
	if got := jq(`.items[] | .metadata.name`); strings.Contains(got, "masked_values") {
		t.Errorf("an answer with names carries the note: %s", got)
	}
	if got := run(func(ctx context.Context) (string, error) {
		return handleCount(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "group_by": ".data.api_token"}, bearer())
	}); !strings.Contains(got, maskedValuesNote) {
		t.Errorf("count says nothing of the masking: %s", got)
	}
	if got := run(func(ctx context.Context) (string, error) {
		return handleGetPodLogs(ctx, map[string]interface{}{"pod_name": "web", "namespace": "shop", "grep": "aaaa"}, bearer())
	}); strings.Contains(got, maskedValuesNote) {
		t.Errorf("a log with no line carries the note: %s", got)
	}

	// nothing masked: the answers are as they were
	fakeKubectl(t, func([]string) (string, error) { return `{"kind":"List","items":[{"metadata":{"name":"web"}}]}`, nil })
	for _, program := range []string{`.items[] | select(.metadata.name == "none")`, `.items | length`} {
		if got := jq(program); strings.Contains(got, "masked") {
			t.Errorf("%s: a note with nothing masked: %s", program, got)
		}
	}
}

// A store lists the lines of a key printed over several of them one by one, newest first.
func TestALogStoresKeyBlockIsMasked(t *testing.T) {
	secretsMasked(t)
	var lines []any
	key := strings.Split(strings.TrimSpace(secretPEM("q")), "\n")
	for i := len(key) - 1; i >= 0; i-- {
		lines = append(lines, map[string]any{"ts": "2026-12-22T00:00:0" + string(rune('0'+i)) + "Z", "namespace": "shop", "pod": "p", "container": "c", "line": key[i]})
	}
	body, _ := json.Marshal(map[string]any{"resultType": "streams", "effectiveQuery": "{}", "lines": lines, "total": len(lines)})
	fakeK8sService(t, func(*http.Request) (int, string) { return http.StatusOK, string(body) })
	for name, call := range map[string]func() (string, error){
		"loki_query": func() (string, error) {
			return handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{a="b"}`, "namespace": "shop"}, bearer())
		},
		"log search": func() (string, error) {
			return handleLogSearch(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		},
	} {
		out, err := call()
		if got := sent(t, out, err); strings.Contains(got, "qqqq") {
			t.Errorf("%s: the key's body left: %s", name, got)
		}
	}
}

// A text cut short is masked before the cut.
func TestACutTextIsMaskedFirst(t *testing.T) {
	secretsMasked(t)
	long := strings.Repeat("x", shapeQuoteChars-20) + " password=" + strings.Repeat("q", 40)
	if got := quoteText(long); strings.Contains(got, "qqq") {
		t.Errorf("quote: %s", got)
	}
	out := map[string]interface{}{"message": strings.Repeat("x", shapeQuoteChars/2-20) + " password=" + strings.Repeat("q", 40)}
	compactView(out)
	if got := out["message"].(string); strings.Contains(got, "qqq") {
		t.Errorf("compact message: %s", got)
	}
}

// The checks of the parts of the masking that no other test holds.
func TestTheOtherReadsStayMasked(t *testing.T) {
	secretsMasked(t)
	b := &beforeRun{shapes: map[string]*wholeLogShape{}, keys: logKeys{}}
	r := &wholeLogRead{creds: redactOpts}
	for _, l := range strings.Split(strings.TrimSpace(secretPEM("q")), "\n") {
		b.take(r, []byte("2026-12-22T00:00:00Z "+l))
	}
	if kept := fmt.Sprintf("%+v", b.records); len(b.records) == 0 || strings.Contains(kept, "qqqq") {
		t.Errorf("the run before kept a key's line: %s", kept)
	}

	prev := redactOpts
	redactOpts = redact.Options{Enabled: true, PII: true, Numbered: true, Disabled: map[string]bool{}}
	numbers := &redact.Numbers{Key: "k", Reveal: true}
	if _, ok := maskRead(withNumbers(context.Background(), numbers), `{"a":"bob@example.com"}`); !ok {
		t.Fatal("not read")
	}
	if _, stats := maskToolOutput(`{"a":"<EMAIL_1>"}`, numbers); stats != nil || len(numbers.Held()) != 0 {
		t.Errorf("a value the read masked counts as held: %v", numbers.Held())
	}
	redactOpts = prev

	old := kubectlProxyOff
	kubectlProxyOff = true
	defer func() { kubectlProxyOff = old }()
	calls := fakeKubectl(t, func([]string) (string, error) { return "aaaaaaaaaaaa", nil })
	ctx := ctxFor("c1")
	if _, err := handleGetResources(ctx, map[string]interface{}{"resource_type": "configmaps", "namespace": "shop", "output": "jsonpath={.items[*].data}"}, bearer()); err == nil || !strings.Contains(err.Error(), "proxy is turned off") {
		t.Errorf("an expression ran with the proxy off: %v %v", err, *calls)
	}
}
