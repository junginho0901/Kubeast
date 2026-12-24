package store

import (
	"context"
	"errors"
	"time"
)

// The lists a mark's fields come from (migrations 00055 and 00056 hold them in CHECKs): no free text is stored.
var (
	AIFeedbackSurfaces = []string{"view", "editor", "explore"}
	AIFeedbackTasks    = []string{"explain_panel", "fix_query", "write_query", "adjust", "write_transform", "explain_transform"}
	AIFeedbackValues   = []string{"up", "down"}
	AIFeedbackReasons  = []string{"wrong", "unclear", "not_useful", "slow", "other"}
)

// MaxAIFeedbackPerDay is the most rows one person may add in 24 hours (a changed mind adds none).
const MaxAIFeedbackPerDay = 500

// ErrAIFeedbackLimit: the person already added MaxAIFeedbackPerDay marks in the last 24 hours.
var ErrAIFeedbackLimit = errors.New("the person added the most marks a day")

// AIFeedback is one person's mark on one answer of the screen AI.
type AIFeedback struct {
	ID, UserID, Cluster, DashboardID, Surface, Task, AnswerID, Value, Reason, Model string
	CreatedAt                                                                       time.Time
}

// AIFeedbackStore is what the mark route writes.
type AIFeedbackStore interface {
	// AIFeedbackPut stores f, or, when the person marked this answer before, sets that row's value and reason (the
	// same row, and its model, task and surface stay); changed says it was an earlier mark that was set again.
	// ErrAIFeedbackLimit when a new row would be past MaxAIFeedbackPerDay for the person.
	AIFeedbackPut(ctx context.Context, f AIFeedback) (changed bool, err error)
	// AIFeedbackPrune removes the rows older than before and says how many.
	AIFeedbackPrune(ctx context.Context, before time.Time) (int64, error)
	// AIFeedbackSummary counts the marks made in [since, until): per screen, task and model the good and the bad, and
	// per task and reason the bad ones. Values from the fixed lists and model names only. At most AIFeedbackSummaryLimit
	// rows of each; Truncated says some were left out.
	AIFeedbackSummary(ctx context.Context, since, until time.Time) (AIFeedbackSummary, error)
}

// AIFeedbackSummaryLimit is the most count rows of each kind a summary lists.
const AIFeedbackSummaryLimit = 200

// AIFeedbackModelCount is the marks of one screen, task and model.
type AIFeedbackModelCount struct {
	Surface string `json:"surface"`
	Task    string `json:"task"`
	Model   string `json:"model"`
	Up      int    `json:"up"`
	Down    int    `json:"down"`
}

// AIFeedbackReasonCount is the bad marks of one task with one reason.
type AIFeedbackReasonCount struct {
	Task   string `json:"task"`
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

// AIFeedbackSummary is what the admin screen of the AI's use shows of the marks.
type AIFeedbackSummary struct {
	Rows      []AIFeedbackModelCount  `json:"rows"`
	Reasons   []AIFeedbackReasonCount `json:"reasons"`
	Truncated bool                    `json:"truncated"`
}

var _ AIFeedbackStore = PG{}

func (s PG) AIFeedbackPut(ctx context.Context, f AIFeedback) (bool, error) {
	if !validID(f.AnswerID) || (f.DashboardID != "" && !validID(f.DashboardID)) {
		return false, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// one person's adds are counted one after the other
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "dash_ai_feedback:"+f.UserID); err != nil {
		return false, err
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM dash_ai_feedback WHERE user_id = $1 AND answer_id = $2)`, f.UserID, f.AnswerID).Scan(&exists); err != nil {
		return false, err
	}
	if !exists {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM dash_ai_feedback WHERE user_id = $1 AND created_at > now() - interval '24 hours'`, f.UserID).Scan(&n); err != nil {
			return false, err
		}
		if n >= MaxAIFeedbackPerDay {
			return false, ErrAIFeedbackLimit
		}
	}
	var dashboard any
	if f.DashboardID != "" {
		dashboard = f.DashboardID
	}
	if _, err := tx.Exec(ctx, `INSERT INTO dash_ai_feedback (id, user_id, cluster_id, dashboard_id, surface, task, answer_id, value, reason, model)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (user_id, answer_id) DO UPDATE SET value = EXCLUDED.value, reason = EXCLUDED.reason`,
		f.ID, f.UserID, f.Cluster, dashboard, f.Surface, f.Task, f.AnswerID, f.Value, f.Reason, f.Model); err != nil {
		return false, err
	}
	return exists, tx.Commit(ctx)
}

func (s PG) AIFeedbackPrune(ctx context.Context, before time.Time) (int64, error) {
	tag, err := s.Pool.Exec(ctx, `DELETE FROM dash_ai_feedback WHERE created_at < $1`, before)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (s PG) AIFeedbackSummary(ctx context.Context, since, until time.Time) (AIFeedbackSummary, error) {
	out := AIFeedbackSummary{Rows: []AIFeedbackModelCount{}, Reasons: []AIFeedbackReasonCount{}}
	rows, err := s.Pool.Query(ctx, `SELECT surface, task, model,
			count(*) FILTER (WHERE value = 'up'), count(*) FILTER (WHERE value = 'down')
		FROM dash_ai_feedback WHERE created_at >= $1 AND created_at < $2
		GROUP BY surface, task, model ORDER BY count(*) DESC, surface, task, model LIMIT $3`, since, until, AIFeedbackSummaryLimit+1)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var c AIFeedbackModelCount
		if err := rows.Scan(&c.Surface, &c.Task, &c.Model, &c.Up, &c.Down); err != nil {
			rows.Close()
			return out, err
		}
		out.Rows = append(out.Rows, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	if len(out.Rows) > AIFeedbackSummaryLimit {
		out.Rows, out.Truncated = out.Rows[:AIFeedbackSummaryLimit], true
	}
	reasons, err := s.Pool.Query(ctx, `SELECT task, reason, count(*) FROM dash_ai_feedback
		WHERE value = 'down' AND reason <> '' AND created_at >= $1 AND created_at < $2
		GROUP BY task, reason ORDER BY count(*) DESC, task, reason LIMIT $3`, since, until, AIFeedbackSummaryLimit)
	if err != nil {
		return out, err
	}
	defer reasons.Close()
	for reasons.Next() {
		var c AIFeedbackReasonCount
		if err := reasons.Scan(&c.Task, &c.Reason, &c.Count); err != nil {
			return out, err
		}
		out.Reasons = append(out.Reasons, c)
	}
	return out, reasons.Err()
}
