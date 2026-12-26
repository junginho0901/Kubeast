package handler

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// AdminAIUsage handles GET /auth/admin/ai-usage?since&until&group=user|model|cluster.
// It aggregates the ai.chat.complete audit records (one per chat turn or
// Optimization explanation: token usage, tool calls, duration) and, as rows of
// their own, the ai.investigation.run records of the alert investigator, so an
// operator can see who used the AI how much. There is no quota; this is the
// visibility half of OWASP LLM10. Each source lists at most
// repository.AIUsageLimit groups; totals counts every group and truncated
// says when some are not listed.
//
// Defaults: since = now-30d, until = now, group = user. Requires
// admin.audit.read and, like the audit-log list, records the read itself.
func (h *AuthHandler) AdminAIUsage(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, "admin.audit.read")
	if !ok || refuseIfUnaudited(h.auditStore, w, r) {
		return
	}

	q := r.URL.Query()
	now := time.Now().UTC()
	since, until := now.Add(-30*24*time.Hour), now
	if s := q.Get("since"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			response.Error(w, http.StatusBadRequest, "since must be RFC3339")
			return
		}
		since = t
	}
	if s := q.Get("until"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			response.Error(w, http.StatusBadRequest, "until must be RFC3339")
			return
		}
		until = t
	}
	group := q.Get("group")
	if group == "" {
		group = "user"
	}

	report, err := h.repo.AIUsage(r.Context(), since, until, group, repository.AIUsageLimit)
	if err != nil {
		if group != "user" && group != "model" && group != "cluster" {
			response.Error(w, http.StatusBadRequest, "group must be user, model or cluster")
			return
		}
		response.InternalError(w, r, err)
		return
	}

	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceAdmin
	rec.Action = "admin.audit.read"
	rec.ActorUserID = payload.UserID
	rec.ActorEmail = payload.Email
	rec.TargetType = "ai-usage"
	rec.After = aiUsageReadAfter(since, until, group, len(report.Rows), report.Truncated)
	_, _ = h.auditStore.Write(r.Context(), rec)

	answer := map[string]interface{}{
		"since":     since.Format(time.RFC3339),
		"until":     until.Format(time.RFC3339),
		"group":     group,
		"rows":      report.Rows,
		"limit":     report.Limit,
		"truncated": report.Truncated,
		"totals":    report.Totals,
	}
	// The marks people gave to answers, by model: only when grouped by model, so the answer of an install nobody
	// marked on is what it was. A failed read says feedback_failed; the usage stands.
	if group == "model" {
		marks, err := h.repo.AIFeedbackByModel(r.Context(), since, until, repository.AIUsageLimit)
		addAIFeedback(answer, marks, err)
	}
	response.JSON(w, http.StatusOK, answer)
}

// addAIFeedback puts the marks on the answer, or says they could not be read (the log has why).
func addAIFeedback(answer map[string]interface{}, marks []repository.AIFeedbackRow, err error) {
	if err != nil {
		slog.Warn("ai usage: the marks on answers could not be read", "err", err)
		answer["feedback_failed"] = true
		return
	}
	if len(marks) > 0 {
		answer["feedback"] = marks
	}
}

// aiUsageReadAfter is the after of an AI Usage admin.audit.read row: the
// period in UTC, the instant that was asked, as the audit list's filter shows it.
func aiUsageReadAfter(since, until time.Time, group string, rows int, truncated bool) json.RawMessage {
	return audit.MustJSON(map[string]interface{}{
		"since": since.UTC(), "until": until.UTC(), "group": group, "rows": rows, "truncated": truncated,
	})
}
