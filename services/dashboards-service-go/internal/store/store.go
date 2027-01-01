// Package store keeps the dashboards in the module's tables, dash_dashboards and dash_versions
// (services/pkg/dbmigrate/migrations/00044_dash_tables.sql): a row per dashboard with its document, and a row per save
// of it. Every save writes its version row and drops the versions past the retention in one transaction.
package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// Visibility of a dashboard: its owner's alone, or everyone's who may read its cluster, or its owner's and the people's
// of the teams it names (team.go).
const (
	Private = "private"
	Shared  = "shared"
	Team    = "team"
)

// Who besides its owner changes a dashboard (edit_access): whoever writes dashboards of its cluster, or only its owner
// and the cluster's dashboard administrators.
const (
	EditInherit = "inherit"
	EditOwner   = "owner"
)

var (
	// ErrNotFound: no dashboard of that id that is not deleted, or no kept version of that number.
	ErrNotFound = errors.New("not found")
	// ErrNameTaken: another dashboard not deleted of the same owner has the folder and the name (metadata.name).
	ErrNameTaken = errors.New("another dashboard of its owner in the folder has the name")
	// ErrBadCursor: a list's After that is not a cursor a list gave.
	ErrBadCursor = errors.New("not a cursor of the list")
)

// Clusters is the scope clusters whose dashboards a person may read: every cluster but those of Except (Every), or
// those of Only. A dashboard of every cluster has the cluster "*" ("" reads as it).
type Clusters struct {
	Every  bool
	Only   []string
	Except []string
}

// Has says whether a dashboard of cluster is among them.
func (c Clusters) Has(cluster string) bool {
	if c.Every {
		return !slices.Contains(c.Except, cluster)
	}
	return slices.Contains(c.Only, cluster)
}

// ListQuery is what a list asks: the dashboards Viewer may see by visibility (shared ones and their own) of the
// clusters Clusters holds that Search finds, the newest change first, at most Limit of them after the cursor After
// ("" from the start).
type ListQuery struct {
	Viewer   string
	Clusters Clusters
	Search   search.Query
	Limit    int
	After    string
	// Author keeps the dashboards of that owner ("" keeps all). Starred keeps the ones Viewer starred; StarsFirst puts
	// them before the others (each group newest change first). They look at the marks of Viewer alone.
	Author     string
	Starred    bool
	StarsFirst bool
	// UID keeps the dashboards imported from a Grafana dashboard of that uid (source.uid; "" keeps all). The list's
	// visibility and cluster rules apply to it as to any other question, so a dashboard the viewer may not see is
	// not found; it is read by List alone, not by the stars-first list.
	UID string
	// Manage is the clusters whose view-only team dashboards Viewer sees without being of their teams (ByTeam only).
	Manage Clusters
	// FolderHidden are the folder texts whose list does not show Viewer a shared dashboard, FolderOpen those under a
	// narrowed list that does (the API decides both, on the paths); a manager of the cluster (Manage) sees either.
	FolderHidden, FolderOpen []string
	// ByTeam adds the dashboards of visibility team that name one of Viewer's teams (auth_users.team and, with the
	// login-group sync on, auth_user_teams), read in the same query. False leaves a team dashboard to its owner, as the
	// list was before team sharing.
	ByTeam bool
	// noFolders answers no row once a folder list exists (ListWithoutFolders).
	noFolders bool
}

// Held is a dashboard's row as a write holds it, locked until the write ends: what its check reads.
type Held struct {
	Owner, Visibility, Cluster, Folder, Name string
	Version                                  int
	// InFolder says the row is stored with the database value "folder" (Visibility reads "shared").
	InFolder bool
	// Lists are the folder lists that may govern the row, read with their rows held; nil when the write read none. The
	// check sets *Release when its owner confirmed showing the dashboard to more people (InFolder).
	Lists   []Folder
	Release *bool
	// UID is a library panel's or variable's uid, empty for a row of another table.
	UID string
	// Teams are the teams the row is shared with: read for a row of visibility team alone, nil for any other.
	Teams []TeamRef
	// Grants are the live rows that give the dashboard to people and teams (dash_dashboard_grants), nil for none.
	Grants []Grant
	// EditAccess is the row's edit_access, "" when it was not read.
	EditAccess string
	// Locked says the row's document holds editable: false (model.Dashboard.Locked), read with the row held; Current is
	// that document then (nil for a row that is not locked), so a check can tell a save that only unlocks from others.
	Locked  bool
	Current *model.Dashboard
	// Provision is set for a dashboard kept from files, nil for any other (read for a write of a live row alone).
	Provision *Provision
}

// Provision is what a row kept from files says of itself: the source it is from, and whether its file was last found
// missing.
type Provision struct {
	Source  string
	Missing bool
}

// provisionOf is the row's provision columns read: nil for a row no source made.
func provisionOf(source *string, missing bool) *Provision {
	if source == nil {
		return nil
	}
	return &Provision{Source: *source, Missing: missing}
}

// Check is a write's check of the row it holds: an error leaves the dashboard as it was and is the write's answer, so
// whom a write lets through is decided on the row it changes, not on one read before it.
type Check func(Held) error

// Summary is a dashboard as a list shows it: its metadata, never its spec or source.
type Summary struct {
	ID, Name, Title, Folder string
	Tags                    []string
	Scope                   model.Scope
	Owner, Visibility       string
	InFolder                bool
	Version                 int
	UpdatedAt               time.Time
	EditAccess              string
	// NoFolderLists, on a row Head or RecentList read, says that no folder had a list then; false says nothing.
	NoFolderLists bool
	// Starred is set by a list that asked for the marks of its viewer (ListQuery Starred or StarsFirst).
	Starred bool
	// Teams are the teams a row of visibility team is shared with, nil for any other.
	Teams []TeamRef
	// Grants are the live rows that give the dashboard to people and teams, nil for none; a row of List has those of
	// teams and of its viewer alone, what a list's rules ask.
	Grants []Grant
	// ExpiresAt is when a temporary dashboard ends; nil for any other.
	ExpiresAt *time.Time
	// Description is the first SummaryDescriptionMax characters of the dashboard's description (a list shows one line, never the whole text).
	Description string
	// Provision is set for a dashboard kept from files, nil for any other.
	Provision *Provision
}

// SummaryDescriptionMax is how much of a dashboard's description a list row holds.
const SummaryDescriptionMax = 200

// VersionConflict is a save asked at a version that is no longer the dashboard's.
type VersionConflict struct{ Asked, Current int }

func (e *VersionConflict) Error() string {
	return fmt.Sprintf("the dashboard is at version %d, not %d", e.Current, e.Asked)
}

// Retention is what a dashboard keeps of its versions: the newest Keep, and the others younger than MaxAge. A version
// either keeps is kept; MaxAge 0 keeps no other.
type Retention struct {
	Keep   int
	MaxAge time.Duration
}

// Dashboard is a stored dashboard: its document, with metadata.id and metadata.version set, and what the document does
// not hold.
type Dashboard struct {
	Doc        model.Dashboard
	Owner      string
	Visibility string
	// InFolder says the row is stored with the database value "folder" (Visibility reads "shared").
	InFolder bool
	// CheckPlace, on a create of a shared dashboard, judges the folder on the lists as the write holds them.
	CheckPlace func(lists []Folder) error
	// EditAccess is EditInherit or EditOwner; a create with "" stores EditInherit.
	EditAccess string
	CreatedAt  time.Time
	UpdatedAt  time.Time
	// Teams are the teams a dashboard of visibility team is shared with, nil for any other. Create stores them with
	// the dashboard (by ID alone: the names are read back); Update leaves them to SetTeams.
	Teams []TeamRef
	// Grants are the live rows that give the dashboard to people and teams; no create or save writes them.
	Grants []Grant
	// Recent are the administrators' accesses and the transfers of the last RecentDays days, the ended ones too: what
	// the owner is told.
	Recent []Grant
	// NoFolderLists, on a dashboard Get read, says that no folder had a list then; false says nothing.
	NoFolderLists bool
	// ExpiresAt is when a temporary dashboard ends; nil for any other. A create sets it, a save leaves it as it is.
	ExpiresAt *time.Time
	// Provision is set for a dashboard kept from files, nil for any other; no create or save of a person writes it.
	Provision *Provision
}

// Version is one kept save of a dashboard. Cluster is the scope cluster of the document it saved, by which the API
// decides who reads it; the versions list names it only when asked (with_cluster=1), and only for the versions the
// reader may read: for a way in that holds its readers to more clusters than this permission does (ai-service's MCP
// server).
type Version struct {
	Version   int       `json:"version"`
	Author    string    `json:"author_user_id"`
	Message   string    `json:"message"`
	CreatedAt time.Time `json:"created_at"`
	Cluster   string    `json:"cluster,omitempty"`
}

// AccessUpdater is a store that writes a dashboard's edit_access with a save: UpdateWithAccess is Update, or with
// withTeams the save that writes the team names too, and sets edit_access to editAccess.
type AccessUpdater interface {
	UpdateWithAccess(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, editAccess, author, message string, keep Retention, check Check, teams []int, withTeams bool) (Dashboard, error)
}

// Store is what the API reads and writes.
type Store interface {
	// List is the dashboards not deleted that q asks for, read from their metadata alone, and the cursor of the next
	// page ("" when there is none); ErrBadCursor for an After no list gave.
	List(ctx context.Context, q ListQuery) ([]Summary, string, error)
	// Get is a dashboard not deleted, or ErrNotFound.
	Get(ctx context.Context, id string) (Dashboard, error)
	// Head is a dashboard not deleted as the list shows it, read from its metadata alone (no spec or source), or
	// ErrNotFound.
	Head(ctx context.Context, id string) (Summary, error)
	// Create stores d as version 1 under d.Doc.Metadata.ID, with its first version row.
	Create(ctx context.Context, d Dashboard, message string, keep Retention) (Dashboard, error)
	// Update stores doc as the next version of dashboard id if check (when not nil) passes on the row as it holds it
	// and it is at version asked, with visibility and its version row by author; check's error, or *VersionConflict.
	Update(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, author, message string, keep Retention, check Check) (Dashboard, error)
	// Delete marks dashboard id deleted if check (when not nil) passes on the row as it holds it; check's error otherwise.
	Delete(ctx context.Context, id string, check Check) error
	// Versions is the kept versions of dashboard id, the newest first.
	Versions(ctx context.Context, id string) ([]Version, error)
	// VersionDocument is the document a kept version of dashboard id saved.
	VersionDocument(ctx context.Context, id string, version int) (model.Dashboard, error)
}
