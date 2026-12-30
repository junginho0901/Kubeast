package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// The limits of a playlist (migration 00053): the API checks them on the way in, and the table's checks hold them again.
const (
	MaxPlaylistItems = 50
	// MinPlaylistInterval is the shortest time a dashboard stays on the screen of a playlist, in seconds.
	MinPlaylistInterval = 30
	MaxPlaylistInterval = 86400
	// DefaultPlaylistListLimit is how many playlists the list holds at most.
	DefaultPlaylistListLimit = 1000
)

var (
	// ErrPlaylistNameTaken: another playlist of the same owner has the name.
	ErrPlaylistNameTaken = errors.New("another playlist of its owner has the name")
	// ErrPlaylistItemGone: a dashboard the playlist names is not there (deleted since it was checked).
	ErrPlaylistItemGone = errors.New("a dashboard the playlist names is not there")
)

// PlaylistItem is one dashboard of a playlist as a read shows it: what the reader's permission to read it is decided
// on (cluster, visibility, owner, the teams of a team one) and its name.
type PlaylistItem struct {
	DashboardID, Title, Cluster, Owner, Visibility string
	EditAccess                                     string
	InFolder                                       bool
	Teams                                          []TeamRef
	Grants                                         []Grant
	// Folder is nil while it was not read, which is not the folder of no name
	Folder *string
}

// Playlist is a stored playlist: the dashboards in their order. A dashboard deleted since is not in Items and is
// counted in Gone.
type Playlist struct {
	ID, Name, Cluster, Owner, Visibility string
	IntervalSeconds, Version             int
	// EditAccess is a dashboard's; a write with none keeps what is stored.
	EditAccess string
	Items      []PlaylistItem
	// ItemIDs is the order a write stores (a read fills Items instead).
	ItemIDs              []string
	Gone                 int
	CreatedAt, UpdatedAt time.Time
}

// PlaylistSummary is a playlist as the list shows it, with its dashboards counted and not named.
type PlaylistSummary struct {
	ID, Name, Cluster, Owner, Visibility string
	IntervalSeconds, Version, Items      int
	EditAccess                           string
	UpdatedAt                            time.Time
}

// PlaylistListQuery is what the list of playlists asks: those Viewer may see by visibility of the clusters Clusters
// holds, whose name holds Text, the newest change first.
type PlaylistListQuery struct {
	Viewer   string
	Clusters Clusters
	Text     string
	Limit    int
}

// PlaylistStore is what the playlist routes read and write.
type PlaylistStore interface {
	// PlaylistList is the playlists that q asks for, and whether more were left out by the limit.
	PlaylistList(ctx context.Context, q PlaylistListQuery) ([]PlaylistSummary, bool, error)
	// PlaylistGet is a playlist with its dashboards named in order (those not deleted, all in one read), or ErrNotFound.
	PlaylistGet(ctx context.Context, id string) (Playlist, error)
	// PlaylistHeads is the dashboards of ids that are not deleted, by id, read from their metadata alone.
	PlaylistHeads(ctx context.Context, ids []string) (map[string]PlaylistItem, error)
	// PlaylistCreate stores p (its ID and ItemIDs set) as version 1; ErrPlaylistNameTaken, ErrPlaylistItemGone.
	PlaylistCreate(ctx context.Context, p Playlist) (Playlist, error)
	// PlaylistUpdate stores p's name, cluster, visibility, interval and ItemIDs as the next version of playlist id if
	// check (when not nil) passes on the row as it holds it and it is at version asked; *VersionConflict otherwise.
	PlaylistUpdate(ctx context.Context, id string, asked int, p Playlist, check Check) (Playlist, error)
	// PlaylistDelete removes playlist id if check (when not nil) passes on the row as it holds it, and says what it removed.
	PlaylistDelete(ctx context.Context, id string, check Check) (Playlist, error)
}

var _ PlaylistStore = PG{}

const playlistColumns = `p.id::text, p.name, p.scope_cluster, p.owner_user_id, p.visibility, p.interval_seconds, p.version, p.created_at, p.updated_at, p.edit_access`

func scanPlaylist(row scanner) (Playlist, error) {
	var p Playlist
	err := row.Scan(&p.ID, &p.Name, &p.Cluster, &p.Owner, &p.Visibility, &p.IntervalSeconds, &p.Version, &p.CreatedAt, &p.UpdatedAt, &p.EditAccess)
	return p, err
}

func playlistConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrPlaylistNameTaken
	}
	return err
}

func (s PG) PlaylistList(ctx context.Context, q PlaylistListQuery) ([]PlaylistSummary, bool, error) {
	text := search.Patterns(q.Text)
	limit := q.Limit
	if limit < 1 || limit > DefaultPlaylistListLimit {
		limit = DefaultPlaylistListLimit
	}
	rows, err := s.Pool.Query(ctx, `SELECT p.id::text, p.name, p.scope_cluster, p.owner_user_id, p.visibility, p.interval_seconds, p.version,
		p.updated_at, (SELECT count(*) FROM dash_playlist_items i WHERE i.playlist_id = p.id), p.edit_access FROM dash_playlists p
		WHERE (p.visibility = 'shared' OR p.owner_user_id = $1)
		AND (($2 AND p.scope_cluster <> ALL($3)) OR (NOT $2 AND p.scope_cluster = ANY($4)))
		AND `+search.TitleSQL("p.search_name", "$5")+`
		ORDER BY p.updated_at DESC, p.id LIMIT $6`,
		q.Viewer, q.Clusters.Every, textArray(q.Clusters.Except), textArray(q.Clusters.Only), text, limit+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	var out []PlaylistSummary
	for rows.Next() {
		var d PlaylistSummary
		if err := rows.Scan(&d.ID, &d.Name, &d.Cluster, &d.Owner, &d.Visibility, &d.IntervalSeconds, &d.Version, &d.UpdatedAt, &d.Items, &d.EditAccess); err != nil {
			return nil, false, err
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(out) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}

// playlistItems reads the dashboards of playlist id in their order, those not deleted or ended, and how many were gone.
func playlistItems(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, id string) ([]PlaylistItem, int, error) {
	rows, err := q.Query(ctx, `SELECT i.position, d.id::text, d.title, d.folder, d.scope_cluster, d.owner_user_id, `+visibilityColumns("d.")+`,
		d.deleted_at IS NOT NULL OR (d.expires_at IS NOT NULL AND d.expires_at <= now()), d.edit_access, `+teamsColumn("d")+`, `+grantsColumn("d")+`
		FROM dash_playlist_items i JOIN dash_dashboards d ON d.id = i.dashboard_id
		WHERE i.playlist_id = $1 ORDER BY i.position`, id)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items, gone := []PlaylistItem{}, 0
	for rows.Next() {
		var pos int
		var it PlaylistItem
		var deleted bool
		var teams, grants []byte
		if err := rows.Scan(&pos, &it.DashboardID, &it.Title, &it.Folder, &it.Cluster, &it.Owner, &it.Visibility, &it.InFolder, &deleted, &it.EditAccess, &teams, &grants); err != nil {
			return nil, 0, err
		}
		if it.Teams, err = teamsRead(teams); err != nil {
			return nil, 0, err
		}
		if it.Grants, err = grantsRead(grants); err != nil {
			return nil, 0, err
		}
		if deleted {
			gone++
			continue
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return items, gone, nil
}

func (s PG) PlaylistGet(ctx context.Context, id string) (Playlist, error) {
	if !validID(id) {
		return Playlist{}, ErrNotFound
	}
	p, err := scanPlaylist(s.Pool.QueryRow(ctx, `SELECT `+playlistColumns+` FROM dash_playlists p WHERE p.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Playlist{}, ErrNotFound
	}
	if err != nil {
		return Playlist{}, err
	}
	if p.Items, p.Gone, err = playlistItems(ctx, s.Pool, id); err != nil {
		return Playlist{}, err
	}
	return p, nil
}

func (s PG) PlaylistHeads(ctx context.Context, ids []string) (map[string]PlaylistItem, error) {
	out := map[string]PlaylistItem{}
	valid := make([]string, 0, len(ids))
	for _, id := range ids {
		if validID(id) {
			valid = append(valid, id)
		}
	}
	if len(valid) == 0 {
		return out, nil
	}
	rows, err := s.Pool.Query(ctx, `SELECT d.id::text, d.title, d.folder, d.scope_cluster, d.owner_user_id, `+visibilityColumns("d.")+`, d.edit_access, `+teamsColumn("d")+`, `+grantsColumn("d")+` FROM dash_dashboards d
		WHERE d.id = ANY($1::uuid[]) AND d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now())`, valid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []PlaylistItem
	for rows.Next() {
		var it PlaylistItem
		var teams, grants []byte
		if err := rows.Scan(&it.DashboardID, &it.Title, &it.Folder, &it.Cluster, &it.Owner, &it.Visibility, &it.InFolder, &it.EditAccess, &teams, &grants); err != nil {
			return nil, err
		}
		if it.Teams, err = teamsRead(teams); err != nil {
			return nil, err
		}
		if it.Grants, err = grantsRead(grants); err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, it := range items {
		out[it.DashboardID] = it
	}
	return out, nil
}

// putItems replaces the dashboards of playlist id by ids, in order, in tx. The dashboards are locked while they are
// read (FOR SHARE), so one being deleted in another transaction is waited for and then not found.
func putItems(ctx context.Context, tx pgx.Tx, id string, ids []string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM dash_playlist_items WHERE playlist_id = $1`, id); err != nil {
		return err
	}
	if len(ids) == 0 {
		return nil
	}
	pos := make([]int32, len(ids))
	for i := range ids {
		pos[i] = int32(i)
	}
	tag, err := tx.Exec(ctx, `INSERT INTO dash_playlist_items (playlist_id, position, dashboard_id)
		SELECT $1, u.p, d.id FROM unnest($2::int[], $3::uuid[]) AS u(p, i)
		JOIN dash_dashboards d ON d.id = u.i AND d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now()) FOR SHARE OF d`, id, pos, ids)
	if err != nil {
		return err
	}
	if int(tag.RowsAffected()) != len(ids) {
		return ErrPlaylistItemGone
	}
	return nil
}

func checkItemIDs(ids []string) error {
	if len(ids) > MaxPlaylistItems {
		return fmt.Errorf("a playlist holds at most %d dashboards", MaxPlaylistItems)
	}
	for _, id := range ids {
		if !validID(id) {
			return ErrPlaylistItemGone
		}
	}
	return nil
}

func (s PG) PlaylistCreate(ctx context.Context, p Playlist) (Playlist, error) {
	if err := checkItemIDs(p.ItemIDs); err != nil {
		return Playlist{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Playlist{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO dash_playlists (id, name, scope_cluster, owner_user_id, visibility, interval_seconds, search_name, edit_access)
		VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE(NULLIF($8, ''), 'inherit'))`, p.ID, p.Name, p.Cluster, p.Owner, p.Visibility, p.IntervalSeconds, search.TitleKey(p.Name), p.EditAccess); err != nil {
		return Playlist{}, playlistConflict(err)
	}
	if err := putItems(ctx, tx, p.ID, p.ItemIDs); err != nil {
		return Playlist{}, err
	}
	stored, err := scanPlaylist(tx.QueryRow(ctx, `SELECT `+playlistColumns+` FROM dash_playlists p WHERE p.id = $1`, p.ID))
	if err != nil {
		return Playlist{}, err
	}
	if stored.Items, stored.Gone, err = playlistItems(ctx, tx, p.ID); err != nil {
		return Playlist{}, err
	}
	return stored, tx.Commit(ctx)
}

// holdPlaylist locks playlist id's row for the rest of tx and runs check on it.
func holdPlaylist(ctx context.Context, tx pgx.Tx, id string, check Check) (Held, error) {
	var h Held
	err := tx.QueryRow(ctx, `SELECT owner_user_id, visibility, scope_cluster, '', name, version, edit_access FROM dash_playlists
		WHERE id = $1 FOR UPDATE`, id).Scan(&h.Owner, &h.Visibility, &h.Cluster, &h.Folder, &h.Name, &h.Version, &h.EditAccess)
	if errors.Is(err, pgx.ErrNoRows) {
		return Held{}, ErrNotFound
	}
	if err != nil {
		return Held{}, err
	}
	// a playlist has no teams or folder
	h.Teams = []TeamRef{}
	if check != nil {
		if err := check(h); err != nil {
			return Held{}, err
		}
	}
	return h, nil
}

func (s PG) PlaylistUpdate(ctx context.Context, id string, asked int, p Playlist, check Check) (Playlist, error) {
	if !validID(id) {
		return Playlist{}, ErrNotFound
	}
	if err := checkItemIDs(p.ItemIDs); err != nil {
		return Playlist{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Playlist{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	held, err := holdPlaylist(ctx, tx, id, check)
	if err != nil {
		return Playlist{}, err
	}
	if held.Version != asked {
		return Playlist{}, &VersionConflict{Asked: asked, Current: held.Version}
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_playlists SET name = $2, scope_cluster = $3, visibility = $4, interval_seconds = $5,
		version = version + 1, updated_at = now(), search_name = $6, edit_access = COALESCE(NULLIF($7, ''), edit_access) WHERE id = $1`,
		id, p.Name, p.Cluster, p.Visibility, p.IntervalSeconds, search.TitleKey(p.Name), p.EditAccess); err != nil {
		return Playlist{}, playlistConflict(err)
	}
	if err := putItems(ctx, tx, id, p.ItemIDs); err != nil {
		return Playlist{}, err
	}
	stored, err := scanPlaylist(tx.QueryRow(ctx, `SELECT `+playlistColumns+` FROM dash_playlists p WHERE p.id = $1`, id))
	if err != nil {
		return Playlist{}, err
	}
	if stored.Items, stored.Gone, err = playlistItems(ctx, tx, id); err != nil {
		return Playlist{}, err
	}
	return stored, tx.Commit(ctx)
}

func (s PG) PlaylistDelete(ctx context.Context, id string, check Check) (Playlist, error) {
	if !validID(id) {
		return Playlist{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Playlist{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := holdPlaylist(ctx, tx, id, check); err != nil {
		return Playlist{}, err
	}
	gone, err := scanPlaylist(tx.QueryRow(ctx, `SELECT `+playlistColumns+` FROM dash_playlists p WHERE p.id = $1`, id))
	if err != nil {
		return Playlist{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_playlists WHERE id = $1`, id); err != nil {
		return Playlist{}, err
	}
	return gone, tx.Commit(ctx)
}
