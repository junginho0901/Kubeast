package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var auditor = auth.TokenPayload{UserID: "u-audit", Email: "audit@example.com", Perms: auth.PermissionMatrix{"*": {"admin.audit.read"}}}

func TestTheMarksSummaryIsForWhoReadsTheAIUsageScreen(t *testing.T) {
	hs, mem := feedbackHarnessWith(t)
	for _, who := range []auth.TokenPayload{assister, writer} {
		if rec := hs.do(who, http.MethodGet, "/ai-feedback/summary", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%s = %d %s", who.UserID, rec.Code, rec.Body.String())
		}
	}
	if rec := hs.do(auditor, http.MethodGet, "/ai-feedback/summary?since=yesterday", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("a bad since = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(auditor, http.MethodGet, "/ai-feedback/summary?until=2026-12-02T00:00:00Z&since=2026-12-01T00:00:00Z", nil); rec.Code != http.StatusOK ||
		mem.asked[0].Day() != 1 || mem.asked[1].Day() != 2 {
		t.Fatalf("period = %v", mem.asked)
	}
	hs.api.AIFeedback = nil
	if rec := hs.do(auditor, http.MethodGet, "/ai-feedback/summary", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("the module's marks off = %d", rec.Code)
	}
}

func TestTheMarksSummaryIsRefusedToAGrantOnOneClusterAlone(t *testing.T) {
	hs, _ := feedbackHarnessWith(t)
	oneCluster := auth.TokenPayload{UserID: "u-audit-c1", Email: "audit-c1@example.com", Perms: auth.PermissionMatrix{"c1": {"admin.audit.read"}}}
	if rec := hs.do(oneCluster, http.MethodGet, "/ai-feedback/summary", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("admin.audit.read on c1 alone = %d %s", rec.Code, rec.Body.String())
	}
	if rows := hs.rows.take(); len(rows) != 0 {
		t.Fatalf("a refusal left %d audit rows", len(rows))
	}
}

func TestTheMarksSummaryCountsFixedValuesAndLeavesNoRow(t *testing.T) {
	hs, _ := feedbackHarnessWith(t)
	marks := []map[string]any{
		{"answer_id": "00000000-0000-4000-8000-0000000000c1", "value": "up", "model": "m-1"},
		{"answer_id": "00000000-0000-4000-8000-0000000000c2", "value": "down", "reason": "wrong", "model": "m-1"},
		{"answer_id": "00000000-0000-4000-8000-0000000000c3", "value": "down", "reason": "wrong", "model": "m-1"},
	}
	for _, m := range marks {
		if rec := hs.do(assister, http.MethodPost, "/ai-feedback", feedbackBody(m)); rec.Code != http.StatusOK {
			t.Fatalf("mark = %d %s", rec.Code, rec.Body.String())
		}
	}
	hs.rows.take()
	rec := hs.do(auditor, http.MethodGet, "/ai-feedback/summary", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("summary = %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Rows []struct {
			Task, Model string
			Up, Down    int
		}
		Reasons []struct {
			Task, Reason string
			Count        int
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Rows) != 1 || got.Rows[0].Up != 1 || got.Rows[0].Down != 2 || got.Rows[0].Task != "explain_panel" || len(got.Reasons) != 1 || got.Reasons[0].Count != 2 {
		t.Fatalf("summary = %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "answer_id") || strings.Contains(rec.Body.String(), "u-assist") {
		t.Fatalf("the summary names an answer or a person: %s", rec.Body.String())
	}
	if rows := hs.rows.take(); len(rows) != 0 {
		t.Fatalf("a read left %d audit rows", len(rows))
	}
}
