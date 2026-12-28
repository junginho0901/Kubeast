package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/session-service-go/internal/model"
)

// Repository handles all database operations for sessions.
type Repository struct {
	pool *pgxpool.Pool
}

// New creates a new Repository.
func New(pool *pgxpool.Pool) *Repository {
	return &Repository{pool: pool}
}

// The sessions/messages/session_contexts schema is defined by the versioned
// migrations in services/pkg/dbmigrate (owned by auth-service).

// CreateSession creates a new session and its context. clusterID scopes the
// session to a cluster (step 13); empty is allowed (cluster-agnostic).
func (r *Repository) CreateSession(ctx context.Context, id, userID, clusterID, title string) (*model.Session, error) {
	now := time.Now().UTC()

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	_, err = tx.Exec(ctx,
		`INSERT INTO sessions (id, user_id, cluster_id, title, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		id, userID, clusterID, title, now, now,
	)
	if err != nil {
		return nil, err
	}

	_, err = tx.Exec(ctx,
		`INSERT INTO session_contexts (session_id, state, cache, updated_at) VALUES ($1, '{}', '{}', $2)`,
		id, now,
	)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &model.Session{
		ID:        id,
		UserID:    userID,
		ClusterID: clusterID,
		Title:     title,
		CreatedAt: now,
		UpdatedAt: now,
	}, nil
}

// GetSession retrieves a session by ID.
func (r *Repository) GetSession(ctx context.Context, id string) (*model.Session, error) {
	var s model.Session
	err := r.pool.QueryRow(ctx,
		`SELECT id, user_id, COALESCE(cluster_id, ''), title, created_at, updated_at FROM sessions WHERE id = $1`, id,
	).Scan(&s.ID, &s.UserID, &s.ClusterID, &s.Title, &s.CreatedAt, &s.UpdatedAt)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}

// ListSessionsWithMessageCounts returns sessions with message counts for a user.
func (r *Repository) ListSessionsWithMessageCounts(
	ctx context.Context,
	userID string,
	clusterID string,
	limit, offset int,
	beforeUpdatedAt *time.Time,
	beforeID *string,
) ([]model.Session, error) {
	var args []interface{}
	argIdx := 1

	query := `SELECT s.id, s.user_id, COALESCE(s.cluster_id, '') AS cluster_id, s.title, s.created_at, s.updated_at, COUNT(m.id) as message_count
		FROM sessions s
		LEFT JOIN messages m ON m.session_id = s.id
		WHERE s.user_id = $1`
	args = append(args, userID)
	argIdx++

	// Cluster scope (step 13): list only this cluster's sessions. An empty
	// clusterID (no ?cluster=) lists across clusters — legacy/agnostic callers.
	if clusterID != "" {
		query += fmt.Sprintf(` AND s.cluster_id = $%d`, argIdx)
		args = append(args, clusterID)
		argIdx++
	}

	if beforeUpdatedAt != nil {
		if beforeID != nil {
			query += fmt.Sprintf(` AND (s.updated_at < $%d OR (s.updated_at = $%d AND s.id < $%d))`,
				argIdx, argIdx, argIdx+1)
			args = append(args, *beforeUpdatedAt, *beforeID)
			argIdx += 2
		} else {
			query += fmt.Sprintf(` AND s.updated_at < $%d`, argIdx)
			args = append(args, *beforeUpdatedAt)
			argIdx++
		}
	}

	query += ` GROUP BY s.id ORDER BY s.updated_at DESC, s.id DESC`
	query += fmt.Sprintf(` LIMIT $%d`, argIdx)
	args = append(args, limit)
	argIdx++

	if beforeUpdatedAt == nil {
		query += fmt.Sprintf(` OFFSET $%d`, argIdx)
		args = append(args, offset)
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var sessions []model.Session
	for rows.Next() {
		var s model.Session
		if err := rows.Scan(&s.ID, &s.UserID, &s.ClusterID, &s.Title, &s.CreatedAt, &s.UpdatedAt, &s.MessageCount); err != nil {
			return nil, err
		}
		sessions = append(sessions, s)
	}

	if sessions == nil {
		sessions = []model.Session{}
	}
	return sessions, rows.Err()
}

// UpdateSessionTitle updates the title and updated_at of a session.
func (r *Repository) UpdateSessionTitle(ctx context.Context, id, title string) error {
	_, err := r.pool.Exec(ctx,
		`UPDATE sessions SET title = $1, updated_at = $2 WHERE id = $3`,
		title, time.Now().UTC(), id,
	)
	return err
}

// deleteSessionStatements delete a conversation, the rows that name it first: tool_approvals reference sessions
// without ON DELETE CASCADE (the chat retention purge, internal/retention, deletes them first too), and tables the
// SQLAlchemy ORM created before the migrations may lack it on messages and session_contexts.
var deleteSessionStatements = []string{
	deleteSessionApprovals,
	`DELETE FROM session_contexts WHERE session_id = $1`,
	`DELETE FROM messages WHERE session_id = $1`,
	`DELETE FROM sessions WHERE id = $1`,
}

// lockSession holds the conversation's row, so no row naming it is added before it goes, and its rows are taken in the
// order the retention purge in auth-service takes them: the conversation first.
const lockSession = `SELECT id FROM sessions WHERE id = $1 FOR UPDATE`

// deleteSessionApprovals returns each approval as it was deleted, after any write to it that committed first.
const deleteSessionApprovals = `DELETE FROM tool_approvals WHERE session_id = $1 RETURNING id, tool, cluster, status, decided_at`

// DeleteSession deletes a session with its context, messages and write tool approvals, in one transaction, and
// returns the approvals it deleted while still approved: their calls had no outcome written yet.
func (r *Repository) DeleteSession(ctx context.Context, id string) ([]model.OpenApproval, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, lockSession, id); err != nil {
		return nil, err
	}
	var open []model.OpenApproval
	for _, stmt := range deleteSessionStatements {
		if stmt == deleteSessionApprovals {
			if open, err = deleteOpenApprovals(ctx, tx, id); err != nil {
				return nil, err
			}
			continue
		}
		if _, err := tx.Exec(ctx, stmt, id); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return open, nil
}

func deleteOpenApprovals(ctx context.Context, tx pgx.Tx, sessionID string) ([]model.OpenApproval, error) {
	rows, err := tx.Query(ctx, deleteSessionApprovals, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var open []model.OpenApproval
	for rows.Next() {
		var a model.OpenApproval
		var status string
		if err := rows.Scan(&a.ID, &a.Tool, &a.Cluster, &status, &a.ApprovedAt); err != nil {
			return nil, err
		}
		if status == "approved" {
			open = append(open, a)
		}
	}
	return open, rows.Err()
}

// GetMessagesBefore returns the limit messages that come right before beforeID in the conversation, oldest first; a
// message that is not the conversation's has none before it.
func (r *Repository) GetMessagesBefore(ctx context.Context, sessionID string, beforeID, limit int) ([]model.Message, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, session_id, role, content, tool_calls, usage, created_at
		FROM messages
		WHERE session_id = $1
		  AND (created_at, id) < (SELECT created_at, id FROM messages WHERE id = $2 AND session_id = $1)
		ORDER BY created_at DESC, id DESC
		LIMIT $3`, sessionID, beforeID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var messages []model.Message
	for rows.Next() {
		var m model.Message
		if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.ToolCalls, &m.Usage, &m.CreatedAt); err != nil {
			return nil, err
		}
		messages = append(messages, m)
	}
	for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
		messages[i], messages[j] = messages[j], messages[i]
	}
	if messages == nil {
		messages = []model.Message{}
	}
	return messages, rows.Err()
}

// GetMessages retrieves messages for a session, ordered chronologically.
func (r *Repository) GetMessages(ctx context.Context, sessionID string, limit int) ([]model.Message, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, session_id, role, content, tool_calls, usage, created_at
		FROM messages
		WHERE session_id = $1
		ORDER BY created_at DESC, id DESC
		LIMIT $2`, sessionID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var messages []model.Message
	for rows.Next() {
		var m model.Message
		if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.ToolCalls, &m.Usage, &m.CreatedAt); err != nil {
			return nil, err
		}
		messages = append(messages, m)
	}

	// Reverse to get chronological order (matching Python behavior)
	for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
		messages[i], messages[j] = messages[j], messages[i]
	}

	if messages == nil {
		messages = []model.Message{}
	}
	return messages, rows.Err()
}

// AddMessage adds a message and updates the session's updated_at.
func (r *Repository) AddMessage(ctx context.Context, sessionID, role, content string, toolCalls, usage *json.RawMessage) (*model.Message, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	now := time.Now().UTC()

	var m model.Message
	err = tx.QueryRow(ctx,
		`INSERT INTO messages (session_id, role, content, tool_calls, usage, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, session_id, role, content, tool_calls, usage, created_at`,
		sessionID, role, content, toolCalls, usage, now,
	).Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.ToolCalls, &m.Usage, &m.CreatedAt)
	if err != nil {
		return nil, err
	}

	_, err = tx.Exec(ctx, `UPDATE sessions SET updated_at = $1 WHERE id = $2`, now, sessionID)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &m, nil
}

// AddAnswer adds an answer to question only while that question is the conversation's newest message, a card's run report
// or rejection (usage ran, rejected) apart, and says whether it did: a stream that lost only its end had its answer saved
// by ai-service already. A card decided while its answer was still being written has that report saved first, so the
// answer is dated just before it, as ai-service's _reports_after orders them. The session's row is locked for the
// look and the insert, as ai-service's add_answer locks it, so the two cannot both save. NO KEY: an insert of another
// message is not held up by its foreign key's lock.
func (r *Repository) AddAnswer(ctx context.Context, sessionID, question, role, content string, toolCalls, usage *json.RawMessage) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `SELECT 1 FROM sessions WHERE id = $1 FOR NO KEY UPDATE`, sessionID); err != nil {
		return false, err
	}
	var newestRole, newest string
	err = tx.QueryRow(ctx,
		// COALESCE: a row with no usage would otherwise be passed over and its answer saved a second time
		`SELECT role, content FROM messages WHERE session_id = $1
		 AND NOT (role = 'assistant' AND COALESCE(usage ?| array['ran','rejected'], false))
		 ORDER BY created_at DESC, id DESC LIMIT 1`, sessionID,
	).Scan(&newestRole, &newest)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil || newestRole != "user" || newest != question {
		return false, err
	}

	now := time.Now().UTC()
	at := now
	if asked := askedApprovals(toolCalls); len(asked) > 0 {
		var reported *time.Time
		if err := tx.QueryRow(ctx,
			`SELECT MIN(created_at) FROM messages WHERE session_id = $1 AND role = 'assistant'
			 AND (usage->>'ran' = ANY($2) OR usage->>'rejected' = ANY($2))`, sessionID, asked,
		).Scan(&reported); err != nil {
			return false, err
		}
		if reported != nil {
			at = reported.Add(-time.Microsecond)
		}
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO messages (session_id, role, content, tool_calls, usage, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		sessionID, role, content, toolCalls, usage, at,
	); err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE sessions SET updated_at = $1 WHERE id = $2`, now, sessionID); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// askedApprovals is the ids of the cards an answer's calls ask for. Their status is not read: the page saves a stopped
// answer with the card as it last drew it (pending, expired), and a run's report does not come through here.
func askedApprovals(toolCalls *json.RawMessage) []string {
	if toolCalls == nil {
		return nil
	}
	var calls []struct {
		ID string `json:"approval_id"`
	}
	if json.Unmarshal(*toolCalls, &calls) != nil {
		return nil
	}
	var asked []string
	for _, c := range calls {
		if c.ID != "" {
			asked = append(asked, c.ID)
		}
	}
	return asked
}

// GetMessageCount returns the number of messages in a session.
func (r *Repository) GetMessageCount(ctx context.Context, sessionID string) (int, error) {
	var count int
	err := r.pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM messages WHERE session_id = $1`, sessionID,
	).Scan(&count)
	return count, err
}
