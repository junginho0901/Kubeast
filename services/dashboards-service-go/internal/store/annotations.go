package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// The limits of a dashboard's hand-written annotations (migration 00048): the API checks them on the way in, and the
// table's checks hold the text and the tags again.
const (
	MaxAnnotationsPerDashboard = 1000
	MaxAnnotationText          = 500
	MaxAnnotationTags          = 5
	MaxAnnotationTag           = 30
	// MaxAnnotationRead is the most one read of the notes of a dashboard answers.
	MaxAnnotationRead = 500
)

// ErrAnnotationLimit: the dashboard already holds MaxAnnotationsPerDashboard notes.
var ErrAnnotationLimit = errors.New("the dashboard holds the most annotations it may")

// Annotation is a note on a dashboard's time axis: At, or the range from At to End when End is not nil. Panel is the
// name of a panel of the dashboard the note is for, empty for the whole dashboard.
type Annotation struct {
	ID, DashboardID, Panel, Text, Author string
	At                                   time.Time
	End                                  *time.Time
	Tags                                 []string
	CreatedAt                            time.Time
	// UpdatedBy and UpdatedAt are who changed the note last and when: "" and nil for one nobody changed.
	UpdatedBy string
	UpdatedAt *time.Time
}

// AnnotationQuery asks the notes of a dashboard that overlap the range From to To (a zero bound is open), the oldest
// first, at most Limit of them.
type AnnotationQuery struct {
	DashboardID string
	From, To    time.Time
	Limit       int
}

// AnnotationStore is what the annotation routes read and write.
type AnnotationStore interface {
	// AnnotationList is the notes of a dashboard not deleted that q asks for, and whether more were left out by the limit.
	AnnotationList(ctx context.Context, q AnnotationQuery) ([]Annotation, bool, error)
	// AnnotationCreate stores a under a.ID if the dashboard is not deleted, check (when not nil) passes on its row as it
	// holds it, and it holds fewer than MaxAnnotationsPerDashboard notes (ErrAnnotationLimit otherwise).
	AnnotationCreate(ctx context.Context, a Annotation, check Check) (Annotation, error)
	// AnnotationUpdate rewrites note id of the dashboard with what change makes of the stored one (its panel, times, text,
	// tags and UpdatedBy), if check (when not nil) passes on the dashboard's row, and says the note before and after;
	// change's error leaves it as it was, ErrNotFound for a dashboard or a note that is not there.
	AnnotationUpdate(ctx context.Context, dashboardID, id string, check Check, change func(Annotation) (Annotation, error)) (before, after Annotation, err error)
	// AnnotationDelete removes note id of the dashboard if check (when not nil) passes on the dashboard's row, and says
	// what it removed; ErrNotFound for a dashboard or a note that is not there.
	AnnotationDelete(ctx context.Context, dashboardID, id string, check Check) (Annotation, error)
}

var _ AnnotationStore = PG{}

const annotationColumns = `id::text, dashboard_id::text, panel_key, at_time, end_time, text, tags, author_user_id, created_at, coalesce(updated_by, ''), updated_at`

func scanAnnotation(row scanner) (Annotation, error) {
	var a Annotation
	err := row.Scan(&a.ID, &a.DashboardID, &a.Panel, &a.At, &a.End, &a.Text, &a.Tags, &a.Author, &a.CreatedAt, &a.UpdatedBy, &a.UpdatedAt)
	if a.Tags == nil {
		a.Tags = []string{}
	}
	return a, err
}

func (s PG) AnnotationList(ctx context.Context, q AnnotationQuery) ([]Annotation, bool, error) {
	if !validID(q.DashboardID) {
		return nil, false, ErrNotFound
	}
	limit := q.Limit
	if limit < 1 || limit > MaxAnnotationRead {
		limit = MaxAnnotationRead
	}
	var from, to any
	if !q.From.IsZero() {
		from = q.From
	}
	if !q.To.IsZero() {
		to = q.To
	}
	rows, err := s.Pool.Query(ctx, `SELECT `+annotationColumns+` FROM dash_annotations a
		WHERE a.dashboard_id = $1
		AND EXISTS (SELECT 1 FROM dash_dashboards d WHERE d.id = a.dashboard_id AND d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now()))
		AND ($2::timestamptz IS NULL OR COALESCE(a.end_time, a.at_time) >= $2)
		AND ($3::timestamptz IS NULL OR a.at_time <= $3)
		ORDER BY a.at_time, a.id LIMIT $4`, q.DashboardID, from, to, limit+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	out := []Annotation{}
	for rows.Next() {
		a, err := scanAnnotation(rows)
		if err != nil {
			return nil, false, err
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(out) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}

func (s PG) AnnotationCreate(ctx context.Context, a Annotation, check Check) (Annotation, error) {
	if !validID(a.DashboardID) {
		return Annotation{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Annotation{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// the dashboard's row is locked, so two adds count the notes one after the other
	if _, err := hold(ctx, tx, a.DashboardID, check); err != nil {
		return Annotation{}, err
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM dash_annotations WHERE dashboard_id = $1`, a.DashboardID).Scan(&n); err != nil {
		return Annotation{}, err
	}
	if n >= MaxAnnotationsPerDashboard {
		return Annotation{}, ErrAnnotationLimit
	}
	stored, err := scanAnnotation(tx.QueryRow(ctx, `INSERT INTO dash_annotations (id, dashboard_id, panel_key, at_time, end_time, text, tags, author_user_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING `+annotationColumns,
		a.ID, a.DashboardID, a.Panel, a.At, a.End, a.Text, textArray(a.Tags), a.Author))
	if err != nil {
		return Annotation{}, err
	}
	return stored, tx.Commit(ctx)
}

func (s PG) AnnotationUpdate(ctx context.Context, dashboardID, id string, check Check, change func(Annotation) (Annotation, error)) (Annotation, Annotation, error) {
	var none Annotation
	if !validID(dashboardID) || !validID(id) {
		return none, none, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return none, none, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// every write of a note holds the dashboard's row, so the note read here is the one rewritten
	if _, err := hold(ctx, tx, dashboardID, check); err != nil {
		return none, none, err
	}
	before, err := scanAnnotation(tx.QueryRow(ctx, `SELECT `+annotationColumns+` FROM dash_annotations WHERE id = $1 AND dashboard_id = $2`, id, dashboardID))
	if errors.Is(err, pgx.ErrNoRows) {
		return none, none, ErrNotFound
	}
	if err != nil {
		return none, none, err
	}
	next, err := change(before)
	if err != nil {
		return none, none, err
	}
	after, err := scanAnnotation(tx.QueryRow(ctx, `UPDATE dash_annotations SET panel_key = $3, at_time = $4, end_time = $5, text = $6, tags = $7,
		updated_by = $8, updated_at = now() WHERE id = $1 AND dashboard_id = $2 RETURNING `+annotationColumns,
		id, dashboardID, next.Panel, next.At, next.End, next.Text, textArray(next.Tags), next.UpdatedBy))
	if err != nil {
		return none, none, err
	}
	return before, after, tx.Commit(ctx)
}

func (s PG) AnnotationDelete(ctx context.Context, dashboardID, id string, check Check) (Annotation, error) {
	if !validID(dashboardID) || !validID(id) {
		return Annotation{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Annotation{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := hold(ctx, tx, dashboardID, check); err != nil {
		return Annotation{}, err
	}
	gone, err := scanAnnotation(tx.QueryRow(ctx, `DELETE FROM dash_annotations WHERE id = $1 AND dashboard_id = $2 RETURNING `+annotationColumns, id, dashboardID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Annotation{}, ErrNotFound
	}
	if err != nil {
		return Annotation{}, err
	}
	return gone, tx.Commit(ctx)
}
