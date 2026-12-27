package main

import (
	"net/http"
	"strings"
	"testing"
)

// The two rows of one write reach the AI with their phase and the request id they share.
func TestAuditEntryOfAPhasedRowKeepsPhaseAndRequestID(t *testing.T) {
	for _, phase := range []string{"started", "finished"} {
		e := condenseAuditEntry(map[string]interface{}{"ID": float64(1), "Action": "helm.release.rollback", "RequestID": "abc123",
			"After": map[string]interface{}{"phase": phase, "toRevision": float64(2)}}, nil)
		if e["phase"] != phase || e["request_id"] != "abc123" {
			t.Errorf("%s: %v", phase, e)
		}
	}
	// an AI row's phase means something else and pairs nothing
	ai := condenseAuditEntry(map[string]interface{}{"ID": float64(3), "Action": "ai.chat.complete", "RequestID": "abc123", "After": map[string]interface{}{"phase": "chat"}}, nil)
	if _, ok := ai["request_id"]; ok || ai["phase"] != nil {
		t.Errorf("an AI row: %v", ai)
	}
	e := condenseAuditEntry(map[string]interface{}{"ID": float64(2), "Action": "k8s.pod.delete", "RequestID": "abc123"}, nil)
	if _, ok := e["request_id"]; ok || e["phase"] != nil {
		t.Errorf("a row with no phase: %v", e)
	}
}

// A search filtered by result does not hold the finished entries of the writes whose started entries it holds, and says
// to look again without the filter.
func TestAuditSearchHintsAtAStartedEntryUnderAResultFilter(t *testing.T) {
	const started = `{"total":1,"items":[{"ID":1,"Action":"helm.release.rollback","Result":"unknown","RequestID":"abc","After":{"phase":"started"}}]}`
	fakeAuthService(t, func(*http.Request) (int, string) { return 200, started })
	hint := func(args map[string]interface{}) string {
		out, err := handleAuditSearch(ctxFor("c1"), args, bearer())
		if err != nil {
			t.Fatal(err)
		}
		h, _ := decode(t, out)["hint"].(string)
		return h
	}
	if h := hint(map[string]interface{}{"result": "unknown"}); !strings.Contains(h, "without the result filter") {
		t.Errorf("filtered: %q", h)
	}
	if h := hint(map[string]interface{}{}); h != "" {
		t.Errorf("unfiltered: %q", h)
	}
	fakeAuthService(t, func(*http.Request) (int, string) {
		return 200, `{"total":9,"items":[{"ID":1,"Action":"helm.release.rollback","Result":"unknown","After":{"phase":"started"}}]}`
	})
	if h := hint(map[string]interface{}{"result": "unknown"}); !strings.Contains(h, "more entries match") || !strings.Contains(h, "without the result filter") {
		t.Errorf("both: %q", h)
	}
	fakeAuthService(t, func(*http.Request) (int, string) {
		return 200, `{"total":1,"items":[{"ID":1,"Action":"admin.cluster.register","Result":"unknown"}]}`
	})
	if h := hint(map[string]interface{}{"result": "unknown"}); h != "" {
		t.Errorf("no started entry: %q", h)
	}
}
