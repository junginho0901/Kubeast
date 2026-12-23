package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// The limits of the saved views (migration 00050): the API checks them on the way in, and the table's checks hold the
// title and the shape of the state again.
const (
	MaxSavedViewsPerOwner = 200
	MaxSavedViewTitle     = 100
	// MaxSavedViewStateBytes is the most a view's state holds as JSON.
	MaxSavedViewStateBytes = 16 << 10
	// MaxSavedViewRead is the most one list of the views answers; MaxSavedViewHits the most the dashboard search adds.
	MaxSavedViewRead = 200
	MaxSavedViewHits = 20
)

// The signals a view opens on.
var SavedViewSignals = []string{"metrics", "logs", "traces", "profiles"}

var (
	// ErrSavedViewLimit: the owner already keeps MaxSavedViewsPerOwner views.
	ErrSavedViewLimit = errors.New("the owner keeps the most saved views they may")
	// ErrSavedViewNameTaken: another view of its owner on the cluster and signal has the title.
	ErrSavedViewNameTaken = errors.New("another saved view of its owner on the cluster and signal has the title")
)

// SavedView is a search kept from an Explore screen: Signal names the screen, State what it needs (a JSON object).
type SavedView struct {
	ID, Owner, Cluster, Signal, Title, Visibility string
	State                                         []byte
	CreatedAt, UpdatedAt                          time.Time
}

// SavedViewSummary is a view as a list answers it: no state.
type SavedViewSummary struct {
	ID, Owner, Cluster, Signal, Title, Visibility string
	UpdatedAt                                     time.Time
	// State is the view's state, read by a list of the log pins alone (SavedViewQuery Pins); nil in any other.
	State []byte
}

// SavedViewQuery asks the views Viewer may see by visibility (shared ones and their own) of the clusters Clusters holds,
// of Signal and of the cluster Cluster when they are not empty, whose title holds Text, the newest change first, at
// most Limit of them after the cursor After ("" from the start).
type SavedViewQuery struct {
	Viewer          string
	Clusters        Clusters
	Cluster, Signal string
	Text            string
	Limit           int
	After           string
	// Pins asks the log pins alone (a view whose state holds "pins"), with their state, the viewer's own first; every
	// other question leaves them out, so a pin is no saved view of a list or of the dashboard search.
	Pins bool
}

// SavedViewPatch is what a change sets; a nil field is left as it is.
type SavedViewPatch struct {
	Title      *string
	Visibility *string
	State      []byte
}

// SavedViewCheck is a change's or a removal's check of the row it holds, locked until the write ends: a non-nil error
// refuses the write and is the store's answer.
type SavedViewCheck func(SavedViewSummary) error

// SavedViewStore is what the saved view routes read and write.
type SavedViewStore interface {
	SavedViewList(ctx context.Context, q SavedViewQuery) ([]SavedViewSummary, string, error)
	// SavedViewGet is the view of id, with its state; ErrNotFound for none.
	SavedViewGet(ctx context.Context, id string) (SavedView, error)
	// SavedViewCreate stores v under v.ID unless its owner keeps MaxSavedViewsPerOwner (ErrSavedViewLimit) or the
	// title is taken (ErrSavedViewNameTaken).
	SavedViewCreate(ctx context.Context, v SavedView) (SavedView, error)
	// SavedViewUpdate sets what p holds on view id if check (when not nil) passes on its row, and answers the view
	// before and after.
	SavedViewUpdate(ctx context.Context, id string, p SavedViewPatch, check SavedViewCheck) (before, after SavedView, err error)
	// SavedViewDelete removes view id if check (when not nil) passes, and says what it removed.
	SavedViewDelete(ctx context.Context, id string, check SavedViewCheck) (SavedView, error)
}

var _ SavedViewStore = PG{}

const savedViewColumns = `id::text, owner_user_id, scope_cluster, signal, title, visibility, state, created_at, updated_at`

func scanSavedView(row scanner) (SavedView, error) {
	var v SavedView
	err := row.Scan(&v.ID, &v.Owner, &v.Cluster, &v.Signal, &v.Title, &v.Visibility, &v.State, &v.CreatedAt, &v.UpdatedAt)
	return v, err
}

// SummaryOf is v without its state.
func (v SavedView) SummaryOf() SavedViewSummary {
	return SavedViewSummary{ID: v.ID, Owner: v.Owner, Cluster: v.Cluster, Signal: v.Signal, Title: v.Title, Visibility: v.Visibility, UpdatedAt: v.UpdatedAt}
}

// IsPins says the view is a set of log pins: its state holds "pins".
func (v SavedView) IsPins() bool { return StateHoldsPins(v.State) }

// StateHoldsPins says a state is one of log pins, as the table's state ? 'pins' does.
func StateHoldsPins(state []byte) bool {
	var o map[string]json.RawMessage
	if json.Unmarshal(state, &o) != nil {
		return false
	}
	_, ok := o["pins"]
	return ok
}

func (s PG) SavedViewList(ctx context.Context, q SavedViewQuery) ([]SavedViewSummary, string, error) {
	after, err := cursorOf(q.After)
	if err != nil {
		return nil, "", err
	}
	limit := q.Limit
	if limit < 1 || limit > MaxSavedViewRead {
		limit = MaxSavedViewRead
	}
	text := search.Patterns(q.Text)
	rows, err := s.Pool.Query(ctx, `SELECT id::text, owner_user_id, scope_cluster, signal, title, visibility, updated_at,
		CASE WHEN $12 THEN state END FROM dash_saved_views
		WHERE (visibility = 'shared' OR owner_user_id = $1) AND (state ? 'pins') = $12
		AND (($2 AND scope_cluster <> ALL($3)) OR (NOT $2 AND scope_cluster = ANY($4)))
		AND ($5 = '' OR scope_cluster = $5) AND ($6 = '' OR signal = $6)
		AND `+search.TitleSQL("search_title", "$7")+`
		AND (NOT $8 OR updated_at < $9 OR (updated_at = $9 AND id > $10::uuid))
		ORDER BY ($12 AND owner_user_id = $1) DESC, updated_at DESC, id LIMIT $11`,
		q.Viewer, q.Clusters.Every, textArray(q.Clusters.Except), textArray(q.Clusters.Only), q.Cluster, q.Signal, text,
		after.set, after.at, after.id, limit+1, q.Pins)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	out := []SavedViewSummary{}
	for rows.Next() {
		var v SavedViewSummary
		if err := rows.Scan(&v.ID, &v.Owner, &v.Cluster, &v.Signal, &v.Title, &v.Visibility, &v.UpdatedAt, &v.State); err != nil {
			return nil, "", err
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	if len(out) <= limit {
		return out, "", nil
	}
	out = out[:limit]
	last := out[len(out)-1]
	return out, cursor{set: true, at: last.UpdatedAt, id: last.ID}.String(), nil
}

func (s PG) SavedViewGet(ctx context.Context, id string) (SavedView, error) {
	if !validID(id) {
		return SavedView{}, ErrNotFound
	}
	v, err := scanSavedView(s.Pool.QueryRow(ctx, `SELECT `+savedViewColumns+` FROM dash_saved_views WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return SavedView{}, ErrNotFound
	}
	return v, err
}

func (s PG) SavedViewCreate(ctx context.Context, v SavedView) (SavedView, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return SavedView{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// one owner's adds count one after the other
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "dash_saved_views:"+v.Owner); err != nil {
		return SavedView{}, err
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM dash_saved_views WHERE owner_user_id = $1`, v.Owner).Scan(&n); err != nil {
		return SavedView{}, err
	}
	if n >= MaxSavedViewsPerOwner {
		return SavedView{}, ErrSavedViewLimit
	}
	stored, err := scanSavedView(tx.QueryRow(ctx, `INSERT INTO dash_saved_views (id, owner_user_id, scope_cluster, signal, title, search_title, visibility, state)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING `+savedViewColumns,
		v.ID, v.Owner, v.Cluster, v.Signal, v.Title, strings.ToLower(v.Title), v.Visibility, v.State))
	if nameTaken(err) {
		return SavedView{}, ErrSavedViewNameTaken
	}
	if err != nil {
		return SavedView{}, err
	}
	return stored, tx.Commit(ctx)
}

// heldView locks the row of view id and checks it.
func heldView(ctx context.Context, tx pgx.Tx, id string, check SavedViewCheck) (SavedView, error) {
	if !validID(id) {
		return SavedView{}, ErrNotFound
	}
	v, err := scanSavedView(tx.QueryRow(ctx, `SELECT `+savedViewColumns+` FROM dash_saved_views WHERE id = $1 FOR UPDATE`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return SavedView{}, ErrNotFound
	}
	if err != nil {
		return SavedView{}, err
	}
	if check != nil {
		if err := check(v.SummaryOf()); err != nil {
			return SavedView{}, err
		}
	}
	return v, nil
}

func (s PG) SavedViewUpdate(ctx context.Context, id string, p SavedViewPatch, check SavedViewCheck) (SavedView, SavedView, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return SavedView{}, SavedView{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	before, err := heldView(ctx, tx, id, check)
	if err != nil {
		return SavedView{}, SavedView{}, err
	}
	title, visibility, state := before.Title, before.Visibility, before.State
	if p.Title != nil {
		title = *p.Title
	}
	if p.Visibility != nil {
		visibility = *p.Visibility
	}
	if p.State != nil {
		state = p.State
	}
	after, err := scanSavedView(tx.QueryRow(ctx, `UPDATE dash_saved_views SET title = $2, search_title = $3, visibility = $4, state = $5, updated_at = now()
		WHERE id = $1 RETURNING `+savedViewColumns, id, title, strings.ToLower(title), visibility, state))
	if nameTaken(err) {
		return SavedView{}, SavedView{}, ErrSavedViewNameTaken
	}
	if err != nil {
		return SavedView{}, SavedView{}, err
	}
	return before, after, tx.Commit(ctx)
}

func (s PG) SavedViewDelete(ctx context.Context, id string, check SavedViewCheck) (SavedView, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return SavedView{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	gone, err := heldView(ctx, tx, id, check)
	if err != nil {
		return SavedView{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_saved_views WHERE id = $1`, id); err != nil {
		return SavedView{}, err
	}
	return gone, tx.Commit(ctx)
}
