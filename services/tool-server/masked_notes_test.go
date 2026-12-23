package main

import (
	"context"
	"strings"
	"testing"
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
