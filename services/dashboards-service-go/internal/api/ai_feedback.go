package api

// The marks on the screen AI's answers: a person's good or bad mark, and for a bad one a reason from a fixed list, on
// one answer of the panel editor's, the view's or Explore's AI help. POST /api/v1/dashboards/ai-feedback is asked what
// the help itself is asked on the cluster (ai.tool.dashboards_assist and resource.dashboard.read) and stores values from
// fixed lists only: no text of a question, an answer or a query. A mark on an answer the person marked before is the
// same row set again. Each mark leaves a dashboard.ai_feedback.create audit row, on success and on failure. Rows older
// than modules.dashboards.aiFeedback.keepDays are dropped by this service, at most once an hour, when a mark arrives.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ActionAIFeedbackCreate is the audit action of a mark (docs/audit-log-plan.md §5-2).
const ActionAIFeedbackCreate = "dashboard.ai_feedback.create"

// PermAssist is what the screen AI's help asks beside the read of the dashboards (ai-service screen_assist.PERMISSION).
const PermAssist = "ai.tool.dashboards_assist"

// DefaultAIFeedbackKeepDays is how long a mark is kept when the chart sets none.
const DefaultAIFeedbackKeepDays = 90

const (
	errAIFeedbackLimit = "ai_feedback_limit"
	maxAIFeedbackName  = 100
	pruneEvery         = time.Hour
)

// modelName is what an answer's model setting is called: a name, never a sentence.
var modelName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$`)

func (a *API) aiFeedbackRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.With(writable).Post("/ai-feedback", a.aiFeedbackCreate)
	r.Get("/ai-feedback/summary", a.aiFeedbackSummary)
}

// PermAuditRead is what Admin > AI usage asks (auth-service GET /auth/admin/ai-usage); the marks beside its rows ask the same.
const PermAuditRead = "admin.audit.read"

// aiFeedbackSummary is GET /ai-feedback/summary?since&until (RFC3339, [since, until), by default the 30 days before now,
// as the AI usage screen asks): the marks per screen, task and model and the reasons of the bad ones, as counts of fixed
// values. It reads no audit record and no text, so it leaves no row of its own; the AI usage read beside it does.
func (a *API) aiFeedbackSummary(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.AIFeedback == nil {
		writeError(w, http.StatusNotFound, "Marks on the AI's answers are not served here")
		return
	}
	if !p.HasPermission(PermAuditRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermAuditRead)
		return
	}
	now := time.Now().UTC()
	since, until := now.Add(-30*24*time.Hour), now
	for name, dst := range map[string]*time.Time{"since": &since, "until": &until} {
		if s := r.URL.Query().Get(name); s != "" {
			t, err := time.Parse(time.RFC3339, s)
			if err != nil {
				writeError(w, http.StatusBadRequest, name+" must be RFC3339")
				return
			}
			*dst = t
		}
	}
	sum, err := a.AIFeedback.AIFeedbackSummary(r.Context(), since, until)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"since": since.Format(time.RFC3339), "until": until.Format(time.RFC3339),
		"rows": sum.Rows, "reasons": sum.Reasons, "truncated": sum.Truncated})
}

// aiFeedbackBody is what a mark sends; the cluster is the screen's, which the person holds the help's grants on.
type aiFeedbackBody struct {
	Cluster     string `json:"cluster"`
	DashboardID string `json:"dashboard_id,omitempty"`
	Surface     string `json:"surface"`
	Task        string `json:"task"`
	AnswerID    string `json:"answer_id"`
	Value       string `json:"value"`
	Reason      string `json:"reason,omitempty"`
	Model       string `json:"model,omitempty"`
}

func aiFeedbackProblems(b aiFeedbackBody) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	oneOf := func(path, v string, list []string) {
		if !slices.Contains(list, v) {
			add(path, fmt.Sprintf("must be one of %v", list))
		}
	}
	if b.Cluster == "" || b.Cluster == "*" || len(b.Cluster) > maxAIFeedbackName {
		add("cluster", "is the cluster of the screen")
	}
	oneOf("surface", b.Surface, store.AIFeedbackSurfaces)
	oneOf("task", b.Task, store.AIFeedbackTasks)
	oneOf("value", b.Value, store.AIFeedbackValues)
	if !idShape.MatchString(b.AnswerID) {
		add("answer_id", "is a UUID")
	}
	if b.DashboardID != "" && !idShape.MatchString(b.DashboardID) {
		add("dashboard_id", "is a dashboard's id: a UUID")
	}
	switch {
	case b.Reason == "":
	case b.Value != "down":
		add("reason", "is for a bad mark only")
	default:
		oneOf("reason", b.Reason, store.AIFeedbackReasons)
	}
	if b.Model != "" && !modelName.MatchString(b.Model) {
		add("model", "is a model's name")
	}
	return problems
}

func (a *API) aiFeedbackCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.AIFeedback == nil {
		writeError(w, http.StatusNotFound, "Marks on the AI's answers are not served here")
		return
	}
	row := a.begin(r, p, ActionAIFeedbackCreate)
	var body aiFeedbackBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if problems := aiFeedbackProblems(body); len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	row.target(body.DashboardID, body.Cluster)
	// the help's own checks, before anything is read or stored
	for _, perm := range []string{PermAssist, PermRead} {
		if !may(p, perm, body.Cluster) {
			row.fail(w, http.StatusForbidden, errPermission, fmt.Sprintf("You do not hold %s on cluster %s", perm, body.Cluster),
				map[string]any{"permission": perm, "cluster": body.Cluster})
			return
		}
	}
	if limitedToNone(p, body.Cluster) {
		row.fail(w, http.StatusForbidden, errNamespaceLimited, noNamespaceDetail(body.Cluster), nil)
		return
	}
	if body.DashboardID != "" {
		d, err := a.Store.Get(r.Context(), body.DashboardID)
		switch {
		case errors.Is(err, store.ErrNotFound):
			row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", nil)
			return
		case err != nil:
			row.store(nil, nil, err.Error())
			response.InternalError(w, r, err)
			return
		}
		// the dashboard is one the person reads, and of this cluster (or of the one the viewer picks)
		if c := d.Doc.Metadata.Scope.Cluster; !a.seen(r.Context(), p, d.Owner, d.Visibility, d.Teams) || !may(p, PermRead, c) || (c != "" && c != body.Cluster) {
			row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", nil)
			return
		}
	}
	changed, err := a.AIFeedback.AIFeedbackPut(r.Context(), store.AIFeedback{ID: a.NewID(), UserID: p.UserID, Cluster: body.Cluster,
		DashboardID: body.DashboardID, Surface: body.Surface, Task: body.Task, AnswerID: body.AnswerID, Value: body.Value, Reason: body.Reason, Model: body.Model})
	switch {
	case errors.Is(err, store.ErrAIFeedbackLimit):
		row.fail(w, http.StatusTooManyRequests, errAIFeedbackLimit,
			fmt.Sprintf("You marked %d answers in a day, the most there is room for", store.MaxAIFeedbackPerDay), nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(nil, map[string]any{"surface": body.Surface, "task": body.Task, "answer_id": body.AnswerID, "value": body.Value,
			"reason": body.Reason, "changed": changed}, "")
		writeJSON(w, http.StatusOK, map[string]any{"saved": true, "changed": changed})
		a.pruneAIFeedback(r.Context())
	}
}

// pruneAIFeedback drops the marks past their keep, at most once an hour in this process.
func (a *API) pruneAIFeedback(ctx context.Context) {
	now := time.Now()
	last := a.aiFeedbackPruned.Load()
	if (last != 0 && now.Sub(time.Unix(last, 0)) < pruneEvery) || !a.aiFeedbackPruned.CompareAndSwap(last, now.Unix()) {
		return
	}
	a.dropOldAIFeedback(ctx, now)
}

// PruneAIFeedbackAtStart drops the marks past their keep once when the service starts, so rows do not stay past
// keepDays while no mark comes in. Several pods may do it at once: the delete is by age alone and each row goes once.
func (a *API) PruneAIFeedbackAtStart(ctx context.Context) {
	if a.AIFeedback == nil {
		return
	}
	now := time.Now()
	a.aiFeedbackPruned.Store(now.Unix())
	a.dropOldAIFeedback(ctx, now)
}

func (a *API) dropOldAIFeedback(ctx context.Context, now time.Time) {
	days := a.AIFeedbackKeepDays
	if days < 1 {
		days = DefaultAIFeedbackKeepDays
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	n, err := a.AIFeedback.AIFeedbackPrune(ctx, now.AddDate(0, 0, -days))
	if err != nil {
		slog.ErrorContext(ctx, "dashboards: AI marks not pruned", "error", err)
		return
	}
	if n > 0 {
		slog.InfoContext(ctx, "dashboards: AI marks pruned", "rows", n, "keep_days", days)
	}
}
