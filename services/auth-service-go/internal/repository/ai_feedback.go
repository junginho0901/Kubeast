package repository

import (
	"context"
	"fmt"
	"time"
)

// AIFeedbackRow counts the good and bad marks people gave to the answers of one model (ai_answer_feedback, written by
// ai-service). A mark is counted in the period of its last change.
type AIFeedbackRow struct {
	Model string `json:"model"`
	Up    int64  `json:"up"`
	Down  int64  `json:"down"`
}

// AIFeedbackByModel lists the marks of the period by the model that gave the answer, the most marked first, at most
// limit models. An empty answer means no mark was given.
func (r *Repository) AIFeedbackByModel(ctx context.Context, since, until time.Time, limit int) ([]AIFeedbackRow, error) {
	rows, err := r.pool.Query(ctx, `
        SELECT model,
               COUNT(*) FILTER (WHERE value = 'up'),
               COUNT(*) FILTER (WHERE value = 'down')
          FROM ai_answer_feedback
         WHERE updated_at >= $1 AND updated_at < $2
         GROUP BY model
         ORDER BY COUNT(*) DESC, model
         LIMIT $3`, since.UTC(), until.UTC(), limit)
	if err != nil {
		return nil, fmt.Errorf("ai feedback: %w", err)
	}
	defer rows.Close()
	out := []AIFeedbackRow{}
	for rows.Next() {
		var row AIFeedbackRow
		if err := rows.Scan(&row.Model, &row.Up, &row.Down); err != nil {
			return nil, fmt.Errorf("ai feedback scan: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("ai feedback: %w", err)
	}
	return out, nil
}
