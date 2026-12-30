package store

// Folder permission lists (migration 00077, dash_folders and dash_folder_grants) and the database value "folder" of a
// shared dashboard or library item under a narrowed one. A dashboard's folder text stays the truth: a list holds where its path matches.
// The rules of a path are here alone, in Go; no SQL does them again.

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Whom a folder's line names besides GrantUser and GrantTeam, and what a list's line may give besides view and edit.
const (
	GrantEveryone = "everyone"
	LevelManage   = "manage"
)

// The most folders that hold a list, and the most lines of one.
const (
	MaxFolders      = 200
	MaxFolderGrants = 50
)

var (
	ErrFolderExists     = errors.New("the folder has a permission list already")
	ErrFolderLimit      = errors.New("as many folders have a permission list as may")
	ErrFolderGrantLimit = errors.New("the list has as many lines as it may")
)

// dbFolder is the value of visibility a shared row under a narrowed list is stored with: a release that knows no lists
// does not know it, and shows such a row to its owner alone. The API never answers it.
const dbFolder = "folder"

// Folder is one permission list. Path is canonical (CanonicalFolder).
type Folder struct {
	ID, Path  string
	Grants    []FolderGrant
	CreatedBy string
	CreatedAt time.Time
}

// FolderGrant is one line. Principal is "" for everyone. Name and Email are filled by Folder alone.
type FolderGrant struct {
	Kind, Principal, Level string
	CreatedBy              string
	CreatedAt              time.Time
	Name, Email            string
	// Was, on a line to write, is Grant.Was.
	Was *string
}

// Narrowed says whether the list shows its folder to fewer than everyone: it has no "Everyone: Edit" line. A nil one
// narrows nothing.
func (f *Folder) Narrowed() bool {
	return f != nil && !slices.ContainsFunc(f.Grants, func(g FolderGrant) bool { return g.Kind == GrantEveryone && g.Level == LevelEdit })
}

// CanonicalFolder is a folder's path as lists compare it: the parts between slashes, the empty ones left out.
func CanonicalFolder(folder string) string {
	return strings.Join(slices.DeleteFunc(strings.Split(folder, "/"), func(s string) bool { return s == "" }), "/")
}

// folderPaths is the paths whose list may govern folder, the nearest first: the folder itself and each above it.
func folderPaths(folder string) []string {
	var out []string
	for p := CanonicalFolder(folder); p != ""; {
		out = append(out, p)
		i := strings.LastIndex(p, "/")
		if i < 0 {
			break
		}
		p = p[:i]
	}
	return out
}

// Governing is the list that holds for folder, the nearest one up its path, nil for none.
func Governing(lists []Folder, folder string) *Folder {
	for _, p := range folderPaths(folder) {
		for i := range lists {
			if lists[i].Path == p {
				return &lists[i]
			}
		}
	}
	return nil
}

// ParentList is the list above path, nil for none.
func ParentList(lists []Folder, path string) *Folder {
	paths := folderPaths(path)
	if len(paths) < 2 {
		return nil
	}
	return Governing(lists, paths[1])
}

// InFolder says whether a save of visibility into folder is stored with the database value "folder": a shared one under
// a narrowed list; and one that had the value and leaves every narrowed list, unless its owner confirmed showing it to
// more people (release).
func InFolder(lists []Folder, folder, visibility string, was, release bool) bool {
	return visibility == Shared && (Governing(lists, folder).Narrowed() || was && !release)
}

// storedVisibility is the value a row is written with.
func storedVisibility(visibility string, inFolder bool) string {
	if inFolder && visibility == Shared {
		return dbFolder
	}
	return visibility
}

// visibilityColumns reads a row's visibility as the API knows it, and whether it is stored as "folder". prefix is the
// table's alias with its dot, or "".
func visibilityColumns(prefix string) string {
	v := prefix + "visibility"
	return `CASE ` + v + ` WHEN '` + dbFolder + `' THEN '` + Shared + `' ELSE ` + v + ` END, ` + v + ` = '` + dbFolder + `'`
}

// FolderStore is what the folder routes read and write. A nil one in the API serves no lists.
type FolderStore interface {
	// FolderRules is every list in path order, as far as it decides what userID ("" for nobody) is given: its ID, its
	// Path and the lines that name everyone, userID or a team of userID. A list's other lines, its maker and time are
	// not read, so Narrowed and what the list gives userID are as of the whole list.
	FolderRules(ctx context.Context, userID string) ([]Folder, error)
	// Folder is one list, its lines with the names of whom they name; ErrNotFound.
	Folder(ctx context.Context, id string) (Folder, error)
	// SharedFolders is the folder texts of the shared dashboards and how many are in each: of owner ("" for anyone's),
	// with the trashed ones too when trashed.
	SharedFolders(ctx context.Context, owner string, trashed bool) (map[string]int, error)
	// LibraryFolders is SharedFolders of the shared library panels and variables, together.
	LibraryFolders(ctx context.Context, owner string) (map[string]int, error)
	// LibraryLinks is each live dashboard that links a shared library item, once for each folder text of its items.
	LibraryLinks(ctx context.Context) ([]LibraryLink, error)
	// CreateFolder makes the list of path: the lines of the list above it, or "Everyone: Edit". ErrFolderExists,
	// ErrFolderLimit.
	CreateFolder(ctx context.Context, path, by string) (Folder, error)
	// PutFolderGrant writes one line if check passes on the list as it holds it, and says the line it replaced (nil for
	// none). ErrNotFound, check's error, ErrFolderGrantLimit.
	PutFolderGrant(ctx context.Context, id string, g FolderGrant, check func(Folder) error) (*FolderGrant, error)
	// RemoveFolderGrant takes one line away. ErrNotFound (no list or no such line), check's error.
	RemoveFolderGrant(ctx context.Context, id, kind, principal string, check func(Folder) error) (FolderGrant, error)
	// DeleteFolder removes the list, not a dashboard, and says what it was. ErrNotFound.
	DeleteFolder(ctx context.Context, id string) (Folder, error)
}

var _ FolderStore = PG{}

// LibraryLink is a dashboard that links a library item of folder ItemFolder.
type LibraryLink struct {
	ItemFolder, DashboardID, DashboardFolder string
}

// foldersWhere reads the lists a condition on dash_folders picks, with their lines. suffix may lock the rows.
func foldersWhere(ctx context.Context, q queryer, where, suffix string, args ...any) ([]Folder, error) {
	rows, err := q.Query(ctx, `SELECT id::text, path, created_by, created_at FROM dash_folders `+where+` ORDER BY path COLLATE "C" `+suffix, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Folder, error) {
		var f Folder
		err := row.Scan(&f.ID, &f.Path, &f.CreatedBy, &f.CreatedAt)
		return f, err
	})
	if err != nil || len(out) == 0 {
		return []Folder{}, err
	}
	at := map[string]int{}
	ids := make([]string, len(out))
	for i, f := range out {
		at[f.ID], ids[i] = i, f.ID
	}
	// a second statement: it reads the lines as they are after a wait for the lock
	lines, err := q.Query(ctx, `SELECT folder_id::text, kind, principal, level, created_by, created_at FROM dash_folder_grants
		WHERE folder_id = ANY($1::uuid[]) ORDER BY kind, principal`, ids)
	if err != nil {
		return nil, err
	}
	defer lines.Close()
	for lines.Next() {
		var id string
		var g FolderGrant
		if err := lines.Scan(&id, &g.Kind, &g.Principal, &g.Level, &g.CreatedBy, &g.CreatedAt); err != nil {
			return nil, err
		}
		out[at[id]].Grants = append(out[at[id]].Grants, g)
	}
	return out, lines.Err()
}

func (s PG) FolderRules(ctx context.Context, userID string) ([]Folder, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id::text, path FROM dash_folders ORDER BY path COLLATE "C"`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Folder, error) {
		var f Folder
		err := row.Scan(&f.ID, &f.Path)
		return f, err
	})
	if err != nil || len(out) == 0 {
		return []Folder{}, err
	}
	at := make(map[string]int, len(out))
	for i, f := range out {
		at[f.ID] = i
	}
	lines, err := s.Pool.Query(ctx, `SELECT folder_id::text, kind, principal, level FROM dash_folder_grants
		WHERE kind = '`+GrantEveryone+`' OR (kind = '`+GrantUser+`' AND principal = $1)
			OR (kind = '`+GrantTeam+`' AND principal IN (SELECT mine.id::text FROM (`+viewerTeamIDs(s.TeamSync, "$1")+`) AS mine))
		ORDER BY kind, principal`, userID)
	if err != nil {
		return nil, err
	}
	defer lines.Close()
	for lines.Next() {
		var id string
		var g FolderGrant
		if err := lines.Scan(&id, &g.Kind, &g.Principal, &g.Level); err != nil {
			return nil, err
		}
		// a list made between the two statements is not in out
		if i, ok := at[id]; ok {
			out[i].Grants = append(out[i].Grants, g)
		}
	}
	return out, lines.Err()
}

// lockFolders reads the lists that may govern any of the folder texts, their rows held FOR SHARE for the rest of tx: a
// write decides on these, not on what the request read before. Folder rows are locked before any dashboard row.
func lockFolders(ctx context.Context, tx pgx.Tx, folders ...string) ([]Folder, error) {
	var paths []string
	for _, f := range folders {
		paths = append(paths, folderPaths(f)...)
	}
	if len(paths) == 0 {
		return []Folder{}, nil
	}
	slices.Sort(paths)
	return foldersWhere(ctx, tx, `WHERE path = ANY($1::text[])`, `FOR SHARE`, slices.Compact(paths))
}

func (s PG) Folders(ctx context.Context) ([]Folder, error) {
	return foldersWhere(ctx, s.Pool, "", "")
}

func (s PG) Folder(ctx context.Context, id string) (Folder, error) {
	if !validID(id) {
		return Folder{}, ErrNotFound
	}
	found, err := foldersWhere(ctx, s.Pool, `WHERE id = $1`, "", id)
	if err != nil {
		return Folder{}, err
	}
	if len(found) == 0 {
		return Folder{}, ErrNotFound
	}
	f := found[0]
	rows, err := s.Pool.Query(ctx, `SELECT g.kind, g.principal, coalesce(u.name, o.name, ''), coalesce(u.email, '')
		FROM dash_folder_grants g
		LEFT JOIN auth_users u ON g.kind = 'user' AND u.id = g.principal
		LEFT JOIN organizations o ON g.kind = 'team' AND o.id::text = g.principal AND o.type IN ('team', 'oidc_team')
		WHERE g.folder_id = $1`, id)
	if err != nil {
		return Folder{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var kind, principal, name, email string
		if err := rows.Scan(&kind, &principal, &name, &email); err != nil {
			return Folder{}, err
		}
		for i := range f.Grants {
			if f.Grants[i].Kind == kind && f.Grants[i].Principal == principal {
				f.Grants[i].Name, f.Grants[i].Email = name, email
			}
		}
	}
	return f, rows.Err()
}

func (s PG) SharedFolders(ctx context.Context, owner string, trashed bool) (map[string]int, error) {
	return sharedFolders(ctx, s.Pool, owner, trashed)
}

func sharedFolders(ctx context.Context, q queryer, owner string, trashed bool) (map[string]int, error) {
	where := `visibility IN ('shared', '` + dbFolder + `') AND ($1 = '' OR owner_user_id = $1)`
	if !trashed {
		where += ` AND ` + live
	}
	rows, err := q.Query(ctx, `SELECT folder, count(*) FROM dash_dashboards WHERE `+where+` GROUP BY folder`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var folder string
		var n int
		if err := rows.Scan(&folder, &n); err != nil {
			return nil, err
		}
		out[folder] = n
	}
	return out, rows.Err()
}

func (s PG) LibraryFolders(ctx context.Context, owner string) (map[string]int, error) {
	item := `SELECT folder FROM %s WHERE visibility IN ('shared', '` + dbFolder + `') AND ($1 = '' OR owner_user_id = $1) AND deleted_at IS NULL`
	rows, err := s.Pool.Query(ctx, `SELECT folder, count(*) FROM (`+fmt.Sprintf(item, "dash_library_panels")+` UNION ALL `+
		fmt.Sprintf(item, "dash_library_variables")+`) AS items GROUP BY folder`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var folder string
		var n int
		if err := rows.Scan(&folder, &n); err != nil {
			return nil, err
		}
		out[folder] = n
	}
	return out, rows.Err()
}

func (s PG) LibraryLinks(ctx context.Context) ([]LibraryLink, error) {
	link := `SELECT i.folder AS item_folder, d.id::text AS dashboard_id, d.folder AS dashboard_folder FROM %[1]s_uses u
		JOIN (SELECT id, folder FROM %[1]ss WHERE deleted_at IS NULL AND visibility IN ('shared', '` + dbFolder + `')) AS i ON i.id = u.%[2]s
		JOIN dash_dashboards d ON d.id = u.dashboard_id AND ` + live
	rows, err := s.Pool.Query(ctx, fmt.Sprintf(link, "dash_library_panel", "library_panel_id")+` UNION `+
		fmt.Sprintf(link, "dash_library_variable", "library_variable_id"))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[LibraryLink])
}

// revalue writes the database value of the shared dashboards and library items, the trashed ones too, whose folder texts
// governs picks: a narrowed list stores them "folder", and they are stored "shared" again only with release, which says
// the list was a narrowed one before the change (a row hidden under no narrowed list is its owner's to share again).
// Their version and updated_at stay (the hash of a dashboard kept from files holds them).
func revalue(ctx context.Context, tx pgx.Tx, lists []Folder, release bool, governs func(folder string) bool) error {
	for _, table := range []string{"dash_dashboards", "dash_library_panels", "dash_library_variables"} {
		rows, err := tx.Query(ctx, `SELECT DISTINCT folder FROM `+table+` WHERE visibility IN ('shared', '`+dbFolder+`')`)
		if err != nil {
			return err
		}
		texts, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		var narrowed, open []string
		for _, folder := range texts {
			switch {
			case !governs(folder):
			case Governing(lists, folder).Narrowed():
				narrowed = append(narrowed, folder)
			case release:
				open = append(open, folder)
			}
		}
		for value, folders := range map[string][]string{dbFolder: narrowed, Shared: open} {
			if len(folders) == 0 {
				continue
			}
			slices.Sort(folders)
			if _, err := tx.Exec(ctx, `UPDATE `+table+` SET visibility = $1 WHERE visibility IN ('shared', '`+dbFolder+`')
				AND visibility <> $1 AND folder = ANY($2::text[])`, value, folders); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s PG) CreateFolder(ctx context.Context, path, by string) (Folder, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Folder{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// one creation at a time, so that the count holds
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('dash_folders'))`); err != nil {
		return Folder{}, err
	}
	above, err := lockFolders(ctx, tx, path)
	if err != nil {
		return Folder{}, err
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM dash_folders`).Scan(&n); err != nil {
		return Folder{}, err
	}
	if slices.ContainsFunc(above, func(f Folder) bool { return f.Path == path }) {
		return Folder{}, ErrFolderExists
	}
	if n >= MaxFolders {
		return Folder{}, ErrFolderLimit
	}
	f := Folder{ID: uuid.NewString(), Path: path, CreatedBy: by}
	if err := tx.QueryRow(ctx, `INSERT INTO dash_folders (id, path, created_by) VALUES ($1, $2, $3) RETURNING created_at`,
		f.ID, path, by).Scan(&f.CreatedAt); err != nil {
		if nameTaken(err) {
			return Folder{}, ErrFolderExists
		}
		return Folder{}, err
	}
	lines := []FolderGrant{{Kind: GrantEveryone, Level: LevelEdit}}
	if parent := Governing(above, path); parent != nil {
		lines = parent.Grants
	}
	for _, g := range lines {
		if _, err := tx.Exec(ctx, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) VALUES ($1, $2, $3, $4, $5)`,
			f.ID, g.Kind, g.Principal, g.Level, by); err != nil {
			return Folder{}, err
		}
		f.Grants = append(f.Grants, FolderGrant{Kind: g.Kind, Principal: g.Principal, Level: g.Level, CreatedBy: by, CreatedAt: f.CreatedAt})
	}
	return f, tx.Commit(ctx)
}

// holdFolder locks the list id for a change: the lists above it FOR SHARE and then itself FOR UPDATE, in path order.
func holdFolder(ctx context.Context, tx pgx.Tx, id string, check func(Folder) error) (Folder, error) {
	var path string
	err := tx.QueryRow(ctx, `SELECT path FROM dash_folders WHERE id = $1`, id).Scan(&path)
	if errors.Is(err, pgx.ErrNoRows) {
		return Folder{}, ErrNotFound
	}
	if err != nil {
		return Folder{}, err
	}
	if paths := folderPaths(path); len(paths) > 1 {
		if _, err := lockFolders(ctx, tx, paths[1]); err != nil {
			return Folder{}, err
		}
	}
	found, err := foldersWhere(ctx, tx, `WHERE id = $1`, `FOR UPDATE`, id)
	if err != nil {
		return Folder{}, err
	}
	if len(found) == 0 {
		return Folder{}, ErrNotFound
	}
	if check != nil {
		if err := check(found[0]); err != nil {
			return Folder{}, err
		}
	}
	return found[0], nil
}

// changeFolder runs a change of the lines of list id and writes the values of the dashboards it governs.
func (s PG) changeFolder(ctx context.Context, id string, check func(Folder) error, change func(pgx.Tx, Folder) error) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	f, err := holdFolder(ctx, tx, id, check)
	if err != nil {
		return err
	}
	if err := change(tx, f); err != nil {
		return err
	}
	lists, err := foldersWhere(ctx, tx, "", "")
	if err != nil {
		return err
	}
	if err := revalue(ctx, tx, lists, f.Narrowed(), func(folder string) bool {
		g := Governing(lists, folder)
		return g != nil && g.ID == id
	}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func lineOf(f Folder, kind, principal string) *FolderGrant {
	for _, g := range f.Grants {
		if g.Kind == kind && g.Principal == principal {
			return &g
		}
	}
	return nil
}

func (s PG) PutFolderGrant(ctx context.Context, id string, g FolderGrant, check func(Folder) error) (was *FolderGrant, err error) {
	err = s.changeFolder(ctx, id, check, func(tx pgx.Tx, f Folder) error {
		was = lineOf(f, g.Kind, g.Principal)
		if g.Was != nil {
			now := ""
			if was != nil {
				now = was.Level
			}
			if *g.Was != now {
				return ErrLineChanged
			}
		}
		if was == nil && len(f.Grants) >= MaxFolderGrants {
			return ErrFolderGrantLimit
		}
		_, err := tx.Exec(ctx, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (folder_id, kind, principal) DO UPDATE SET level = EXCLUDED.level, created_by = EXCLUDED.created_by, created_at = now()`,
			id, g.Kind, g.Principal, g.Level, g.CreatedBy)
		return err
	})
	if err != nil {
		return nil, err
	}
	return was, nil
}

func (s PG) RemoveFolderGrant(ctx context.Context, id, kind, principal string, check func(Folder) error) (FolderGrant, error) {
	var was FolderGrant
	err := s.changeFolder(ctx, id, check, func(tx pgx.Tx, f Folder) error {
		old := lineOf(f, kind, principal)
		if old == nil {
			return ErrNotFound
		}
		was = *old
		_, err := tx.Exec(ctx, `DELETE FROM dash_folder_grants WHERE folder_id = $1 AND kind = $2 AND principal = $3`, id, kind, principal)
		return err
	})
	if err != nil {
		return FolderGrant{}, err
	}
	return was, nil
}

func (s PG) DeleteFolder(ctx context.Context, id string) (Folder, error) {
	if !validID(id) {
		return Folder{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Folder{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	f, err := holdFolder(ctx, tx, id, nil)
	if err != nil {
		return Folder{}, err
	}
	before, err := foldersWhere(ctx, tx, "", "")
	if err != nil {
		return Folder{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_folders WHERE id = $1`, id); err != nil {
		return Folder{}, err
	}
	after := slices.DeleteFunc(slices.Clone(before), func(l Folder) bool { return l.ID == id })
	if err := revalue(ctx, tx, after, f.Narrowed(), func(folder string) bool {
		g := Governing(before, folder)
		return g != nil && g.ID == id
	}); err != nil {
		return Folder{}, err
	}
	return f, tx.Commit(ctx)
}
