package store

// The rows of the dashboards kept from files. Their writes take no turn: each locks the row it writes and looks again,
// so of the pods that read the same file one writes.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// ProvisionOwner owns the dashboards of the source: no person's id, which is a UUID.
func ProvisionOwner(source string) string { return "provisioner:" + source }

// What a write of a file came to.
const (
	ProvisionUnchanged = "unchanged"
	ProvisionCreated   = "created"
	ProvisionUpdated   = "updated"
	ProvisionRestored  = "restored"
	// ProvisionFound is a missing file back as it was: nothing is written but the mark.
	ProvisionFound = "found"
)

// ProvisionRow is a row of a source as a scan starts from it.
type ProvisionRow struct {
	ID, Folder, Name string
	Version          int
	Hash             string
	Trashed, Missing bool
}

// Same says whether the row holds the file of this content hash: the hash is kept with the version it wrote, so a
// change of the row by other means (an earlier release knows no sources) is a difference.
func (r ProvisionRow) Same(content string) bool { return r.Hash == provisionHash(content, r.Version) }

func provisionHash(content string, version int) string { return content + ":" + strconv.Itoa(version) }

// ProvisionFile is what a file asks to have stored. Doc is as a save stores it, its links as links.
type ProvisionFile struct {
	Source     string
	NewID      string // of the dashboard, if it has to be made
	Doc        model.Dashboard
	Visibility string
	Teams      []int
	Content    string // the content hash
	Message    string // of the version row
}

// ProvisionResult is what ProvisionWrite did: the dashboard, and the document it held before (nil for one made or
// brought back from the trash).
type ProvisionResult struct {
	Outcome   string
	Dashboard Dashboard
	Before    *model.Dashboard
}

// ProvisionGone is a dashboard newly found without its file.
type ProvisionGone struct{ ID, Folder, Name, Cluster string }

// ProvisionStore is the SQL of the scans.
type ProvisionStore interface {
	ProvisionRows(ctx context.Context, source string) ([]ProvisionRow, error)
	ProvisionWrite(ctx context.Context, f ProvisionFile, keep Retention) (ProvisionResult, error)
	// ProvisionMissing marks the source's dashboards that none of the (folder, name) pairs names.
	ProvisionMissing(ctx context.Context, source string, folders, names []string) ([]ProvisionGone, error)
	LibraryVariableByUID(ctx context.Context, uids []string) (map[string]LibraryVariable, error)
}

// ProvisionRows is the rows of the source, the live ones first: the first of a (folder, name) is the one a file writes.
func (s PG) ProvisionRows(ctx context.Context, source string) ([]ProvisionRow, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id::text, folder, slug, version, COALESCE(provision_hash, ''), deleted_at IS NOT NULL,
		provision_missing_since IS NOT NULL FROM dash_dashboards WHERE provision_source = $1
		ORDER BY (deleted_at IS NULL) DESC, deleted_at DESC`, source)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ProvisionRow, error) {
		var r ProvisionRow
		err := row.Scan(&r.ID, &r.Folder, &r.Name, &r.Version, &r.Hash, &r.Trashed, &r.Missing)
		return r, err
	})
}

// ProvisionWrite makes, changes or brings back the dashboard of one file. A library panel or variable that went since
// the file was checked is ErrLibraryMissing or ErrLibraryVariableMissing.
func (s PG) ProvisionWrite(ctx context.Context, f ProvisionFile, keep Retention) (ProvisionResult, error) {
	res, err := s.provisionOnce(ctx, f, keep)
	if errors.Is(err, ErrNameTaken) || brokeARule(err) {
		// another writer got there between the look and the write: look again, so that it does not count against the file
		res, err = s.provisionOnce(ctx, f, keep)
	}
	return res, err
}

// brokeARule says the database refused a unique, foreign key or check rule (SQLSTATE class 23).
func brokeARule(err error) bool {
	var refused *pgconn.PgError
	return errors.As(err, &refused) && strings.HasPrefix(refused.Code, "23")
}

func (s PG) provisionOnce(ctx context.Context, f ProvisionFile, keep Retention) (ProvisionResult, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return ProvisionResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	m := f.Doc.Metadata
	// the folder's lists are locked before the row, as every write of a dashboard does
	lists, err := lockFolders(ctx, tx, m.Folder)
	if err != nil {
		return ProvisionResult{}, err
	}
	inFolder := InFolder(lists, m.Folder, f.Visibility, false, false)
	var row ProvisionRow
	err = tx.QueryRow(ctx, `SELECT id::text, version, COALESCE(provision_hash, ''), deleted_at IS NOT NULL,
		provision_missing_since IS NOT NULL FROM dash_dashboards
		WHERE provision_source = $1 AND owner_user_id = $2 AND folder = $3 AND slug = $4
		ORDER BY (deleted_at IS NULL) DESC, deleted_at DESC LIMIT 1 FOR UPDATE`,
		f.Source, ProvisionOwner(f.Source), m.Folder, m.Name).Scan(&row.ID, &row.Version, &row.Hash, &row.Trashed, &row.Missing)
	made := errors.Is(err, pgx.ErrNoRows)
	if err != nil && !made {
		return ProvisionResult{}, err
	}
	res := ProvisionResult{Outcome: ProvisionCreated}
	var stored Dashboard
	write := true
	switch {
	case made:
		d := Dashboard{Doc: f.Doc, Owner: ProvisionOwner(f.Source), Visibility: f.Visibility, InFolder: inFolder}
		d.Doc.Metadata.ID = f.NewID
		if stored, err = insertDashboard(ctx, tx, d); err != nil {
			return ProvisionResult{}, err
		}
	case row.Same(f.Content):
		if !row.Trashed && !row.Missing {
			return ProvisionResult{Outcome: ProvisionUnchanged}, nil
		}
		if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET provision_missing_since = NULL, deleted_at = NULL WHERE id = $1`, row.ID); err != nil {
			return ProvisionResult{}, nameOr(err)
		}
		res.Outcome, write = ProvisionRestored, false
		if stored, err = scanDashboard(tx.QueryRow(ctx, `SELECT `+columns+` FROM dash_dashboards WHERE id = $1`, row.ID)); err != nil {
			return ProvisionResult{}, err
		}
		if !row.Trashed {
			// Before is the dashboard itself: it gained and lost no link.
			return ProvisionResult{Outcome: ProvisionFound, Dashboard: stored, Before: &stored.Doc}, commit(ctx, tx)
		}
	default:
		res.Outcome = ProvisionUpdated
		if row.Trashed {
			res.Outcome = ProvisionRestored
			if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET deleted_at = NULL WHERE id = $1`, row.ID); err != nil {
				return ProvisionResult{}, nameOr(err)
			}
		} else {
			var spec []byte
			if err := tx.QueryRow(ctx, `SELECT spec FROM dash_dashboards WHERE id = $1`, row.ID).Scan(&spec); err != nil {
				return ProvisionResult{}, err
			}
			res.Before = new(model.Dashboard)
			if err := json.Unmarshal(spec, &res.Before.Spec); err != nil {
				return ProvisionResult{}, fmt.Errorf("dashboard %s: spec: %w", row.ID, err)
			}
		}
		doc := f.Doc
		doc.Metadata.ID = row.ID
		if stored, err = updateDashboard(ctx, tx, row.ID, doc, storedVisibility(f.Visibility, inFolder), ""); err != nil {
			return ProvisionResult{}, err
		}
	}
	id := stored.Doc.Metadata.ID
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET provision_source = $2, provision_hash = $3, provision_missing_since = NULL
		WHERE id = $1`, id, f.Source, provisionHash(f.Content, stored.Doc.Metadata.Version)); err != nil {
		return ProvisionResult{}, err
	}
	stored.Provision = &Provision{Source: f.Source}
	if write {
		if err := addVersion(ctx, tx, stored, ProvisionOwner(f.Source), f.Message, keep); err != nil {
			return ProvisionResult{}, err
		}
		teams := f.Teams
		if f.Visibility != Team {
			teams = nil
		}
		if err := writeTeams(ctx, tx, id, teams); err != nil {
			return ProvisionResult{}, err
		}
	}
	if err := syncUses(ctx, tx, id, stored.Doc); err != nil {
		return ProvisionResult{}, err
	}
	if err := syncVariableUses(ctx, tx, stored); err != nil {
		return ProvisionResult{}, err
	}
	res.Dashboard = stored
	return res, commit(ctx, tx)
}

// commitWait is how long a commit that was sent is waited for.
const commitWait = 5 * time.Second

// commit is not cut by the caller's deadline or cancel: a commit cut part way may have written the row, and its audit
// rows would then never be written.
func commit(ctx context.Context, tx pgx.Tx) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitWait)
	defer cancel()
	return tx.Commit(ctx)
}

func nameOr(err error) error {
	if nameTaken(err) {
		return ErrNameTaken
	}
	return err
}

func (s PG) ProvisionMissing(ctx context.Context, source string, folders, names []string) ([]ProvisionGone, error) {
	rows, err := s.Pool.Query(ctx, `UPDATE dash_dashboards SET provision_missing_since = now()
		WHERE provision_source = $1 AND deleted_at IS NULL AND provision_missing_since IS NULL
			AND (folder, slug) NOT IN (SELECT * FROM unnest($2::text[], $3::text[]))
		RETURNING id::text, folder, slug, scope_cluster`, source, textArray(folders), textArray(names))
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ProvisionGone])
}

// LibraryVariableByUID is the shared library variables that have one of the uids, by uid.
func (s PG) LibraryVariableByUID(ctx context.Context, uids []string) (map[string]LibraryVariable, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+libraryVariableColumns+`, 0 FROM dash_library_variables v
		WHERE v.uid = ANY($1::text[]) AND v.visibility IN ('shared', 'folder') AND v.deleted_at IS NULL`, textArray(uids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]LibraryVariable{}
	for rows.Next() {
		v, err := scanLibraryVariable(rows)
		if err != nil {
			return nil, err
		}
		out[v.UID] = v
	}
	return out, rows.Err()
}
