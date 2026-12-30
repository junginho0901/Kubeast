package api

// Who sees a dashboard and who changes it, decided here alone: the reads, the check before a write and the check of the
// row the write holds ask the same function. The cluster's keys (resource.dashboard.read and write, a grant limited to
// namespaces) are the caller's other question (may, limitedTo, refusalOf).

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// PermManage is the key of a cluster's dashboard administrators: they change its view-only dashboards, and see the
// view-only ones of teams they are not in. The built-in Admin holds it by "*"; Write does not.
const PermManage = "resource.dashboard.manage"

const (
	errViewOnly = "dashboard_view_only"
	// libraryViewOnlyDetail is the same refusal of a library panel or variable.
	libraryViewOnlyDetail = "It is view only for others: only its owner or an administrator changes or deletes it. Ask one of them"
	viewOnlyDetail        = "The dashboard is view only for others: only its owner or an administrator changes it. Ask one of them, or save a copy of your own"
)

// level is what the row's own rule gives a person.
type level int

const (
	levelNone level = iota // the dashboard is not there for them
	levelView
	levelEdit
)

// why is what gave a person their level: the reason an audit row names (via).
const (
	viaOwner       = "owner"
	viaGrant       = "grant"
	viaTeam        = "team"
	viaFolder      = "folder"
	viaEveryone    = "everyone"
	viaAdmin       = "admin"
	viaAdminAccess = "admin-access"
)

// rowFacts is what the rule reads of a row. A nil Teams, an EditAccess of "" and a nil Folder are facts that were not
// read, and a row with one is nobody's. Grants only add, so none read gives nothing.
type rowFacts struct {
	Owner, Visibility, EditAccess, Cluster string
	Teams                                  []store.TeamRef
	Folder                                 *string
	Grants                                 []store.Grant
	// InDBFolder says the row is stored as "folder": it opens to others only while a narrowed list governs it.
	InDBFolder bool
	// Lists are the folder lists as a write holds them; nil reads the request's own.
	Lists []store.Folder
}

// newRowFacts is the facts as the store gave them: a row not of visibility team has no teams, which is read, not unread.
func newRowFacts(owner, visibility, editAccess, cluster string, folder *string, teams []store.TeamRef, grants []store.Grant) rowFacts {
	if visibility != store.Team {
		teams = []store.TeamRef{}
	}
	return rowFacts{Owner: owner, Visibility: visibility, EditAccess: editAccess, Cluster: cluster, Folder: folder, Teams: teams, Grants: grants}
}

func dashboardFacts(d store.Dashboard) rowFacts {
	m := d.Doc.Metadata
	f := newRowFacts(d.Owner, d.Visibility, d.EditAccess, m.Scope.Cluster, &m.Folder, d.Teams, d.Grants)
	f.InDBFolder = d.InFolder
	return f
}

func summaryFacts(d store.Summary) rowFacts {
	f := newRowFacts(d.Owner, d.Visibility, d.EditAccess, d.Scope.Cluster, &d.Folder, d.Teams, d.Grants)
	f.InDBFolder = d.InFolder
	return f
}

func heldFacts(h store.Held) rowFacts {
	f := newRowFacts(h.Owner, h.Visibility, h.EditAccess, h.Cluster, &h.Folder, h.Teams, h.Grants)
	f.InDBFolder, f.Lists = h.InFolder, h.Lists
	return f
}

// libraryRowFacts is the facts of a library panel or variable, which is private or shared and has no teams; inFolder is
// a Dashboard's InFolder.
func libraryRowFacts(owner, visibility, editAccess, cluster, folder string, inFolder bool) rowFacts {
	f := newRowFacts(owner, visibility, editAccess, cluster, &folder, nil, nil)
	f.InDBFolder = inFolder
	return f
}

func panelRowFacts(l store.LibraryPanel) rowFacts {
	return libraryRowFacts(l.Owner, l.Visibility, l.EditAccess, l.Cluster, l.Folder, l.InFolder)
}

func summaryRowFacts(l store.LibrarySummary) rowFacts {
	return libraryRowFacts(l.Owner, l.Visibility, l.EditAccess, l.Cluster, l.Folder, l.InFolder)
}

func variableRowFacts(l store.LibraryVariable) rowFacts {
	return libraryRowFacts(l.Owner, l.Visibility, l.EditAccess, l.Cluster, l.Folder, l.InFolder)
}

// findsLibrary says whether p finds a library item: lists and reads it, links it anew, changes it. It is one a read
// fills in (mayReadLibrary) whose folder list opens it to p. Filling what a dashboard links already asks mayReadLibrary
// (and fillable) alone, so a narrowed list empties no dashboard.
func (a *API) findsLibrary(ctx context.Context, p auth.TokenPayload, f rowFacts) bool {
	return mayReadLibrary(p, f.Visibility, f.Owner, f.Cluster) && a.seen(ctx, p, f)
}

func itemFacts(it store.PlaylistItem) rowFacts {
	f := newRowFacts(it.Owner, it.Visibility, it.EditAccess, it.Cluster, it.Folder, it.Teams, it.Grants)
	f.InDBFolder = it.InFolder
	return f
}

// manages says whether p holds PermManage on cluster by a grant not limited to namespaces.
func manages(p auth.TokenPayload, cluster string) bool {
	return may(p, PermManage, cluster) && !limitedTo(p, cluster)
}

// judge is the rule: the higher of what the row's visibility and folder give p (visibleLevel) and what p or a team of
// theirs is given of it (givenLevel), and why. A row whose facts were not read is nobody's, whatever it gives.
func (a *API) judge(ctx context.Context, p auth.TokenPayload, f rowFacts) (level, string) {
	if f.Teams == nil || f.EditAccess == "" || f.Folder == nil {
		return levelNone, ""
	}
	l, via := a.visibleLevel(ctx, p, f)
	if l < levelEdit {
		if given, how := a.givenLevel(ctx, p, f); given > l {
			return given, how
		}
	}
	return l, via
}

// levelOf is judge's level alone.
func (a *API) levelOf(ctx context.Context, p auth.TokenPayload, f rowFacts) level {
	l, _ := a.judge(ctx, p, f)
	return l
}

// namesPerson says whether a line of kind and principal names p: themselves, or a team of theirs.
func (a *API) namesPerson(ctx context.Context, p auth.TokenPayload, kind, principal string) bool {
	switch kind {
	case store.GrantUser:
		return principal == p.UserID && p.UserID != ""
	case store.GrantTeam:
		return a.Teams != nil && slices.ContainsFunc(a.viewerTeams(ctx, p), func(id int) bool { return strconv.Itoa(id) == principal })
	}
	return false
}

// givenLevel is the highest level of the live rows that name p or a team of theirs. A given "edit" is above the
// dashboard's edit_access, which speaks of those nobody named. An administrator's own access opens only while p still
// holds PermManage on the cluster. A kind, origin or level unknown here gives nothing.
func (a *API) givenLevel(ctx context.Context, p auth.TokenPayload, f rowFacts) (level, string) {
	out, via, now := levelNone, "", time.Now()
	for _, g := range f.Grants {
		if !g.Live(now) || g.Origin != store.OriginShare && g.Origin != store.OriginTransfer && !(g.Origin == store.OriginAdmin && manages(p, f.Cluster)) {
			continue
		}
		var l level
		switch g.Level {
		case store.LevelView:
			l = levelView
		case store.LevelEdit:
			l = levelEdit
		}
		if l > out && a.namesPerson(ctx, p, g.Kind, g.Principal) {
			out, via = l, viaGrant
			if g.Origin == store.OriginAdmin {
				via = viaAdminAccess
			}
		}
	}
	return out, via
}

// givenTo says whether a live row someone wrote for p or a team of theirs gives them the dashboard. An
// administrator's own access is not one. It tells the caller of themselves alone.
func (a *API) givenTo(ctx context.Context, p auth.TokenPayload, f rowFacts) bool {
	now := time.Now()
	return slices.ContainsFunc(f.Grants, func(g store.Grant) bool {
		return (g.Origin == store.OriginShare || g.Origin == store.OriginTransfer) && g.Live(now) && a.namesPerson(ctx, p, g.Kind, g.Principal)
	})
}

// listLevel is what a folder's list gives p: "edit" and "manage" edit its dashboards. A level unknown here gives nothing.
func (a *API) listLevel(ctx context.Context, p auth.TokenPayload, list *store.Folder) level {
	out := levelNone
	for _, g := range list.Grants {
		var l level
		switch g.Level {
		case store.LevelView:
			l = levelView
		case store.LevelEdit, store.LevelManage:
			l = levelEdit
		}
		if l > out && (g.Kind == store.GrantEveryone || a.namesPerson(ctx, p, g.Kind, g.Principal)) {
			out = l
		}
	}
	return out
}

// mayGive says whether p is one who gives others a dashboard and takes it back: its owner, or an administrator of its
// cluster on one they manage (a shared one, or a view-only team one). The cluster's write key is the caller's other
// question.
func (a *API) mayGive(ctx context.Context, p auth.TokenPayload, f rowFacts) bool {
	if a.levelOf(ctx, p, f) == levelNone {
		return false
	}
	return f.Owner == p.UserID || manages(p, f.Cluster) &&
		(f.Visibility == store.Shared || f.Visibility == store.Team && a.Teams != nil && f.EditAccess == store.EditOwner)
}

// canManage is mayGive as an answer tells it (can_manage): with read and write on the cluster.
func (a *API) canManage(ctx context.Context, p auth.TokenPayload, f rowFacts) bool {
	return a.mayGive(ctx, p, f) && may(p, PermRead, f.Cluster) && !limitedToNone(p, f.Cluster) && refusalOf(p, PermWrite, f.Cluster) == nil
}

// visibleLevel is what the visibility gives. Its owner edits. A shared dashboard is edited by the cluster's
// administrators, and by everyone else as the list of its folder says when it has one (never above edit_access), else by
// everyone when its edit_access is "inherit". A team one is edited by the people of its teams when "inherit", and an
// administrator of its cluster who is in none sees it only while it is "owner". A row stored as "folder" that no narrowed
// list governs opens to none of these. Any other value of edit_access or visibility closes.
func (a *API) visibleLevel(ctx context.Context, p auth.TokenPayload, f rowFacts) (level, string) {
	others := levelView
	if f.EditAccess == store.EditInherit {
		others = levelEdit
	}
	switch {
	case f.Owner == p.UserID:
		return levelEdit, viaOwner
	case f.Visibility == store.Shared:
		if manages(p, f.Cluster) {
			return levelEdit, viaAdmin
		}
		lists := f.Lists
		if lists == nil {
			read, ok := a.folderLists(ctx, p)
			if !ok {
				return levelNone, ""
			}
			lists = read
		}
		list := store.Governing(lists, *f.Folder)
		switch {
		case f.InDBFolder && !list.Narrowed():
		case list == nil:
			return others, viaEveryone
		default:
			if l := min(a.listLevel(ctx, p, list), others); l != levelNone {
				return l, viaFolder
			}
		}
	case f.Visibility == store.Team && a.Teams != nil:
		if f.EditAccess == store.EditOwner && manages(p, f.Cluster) {
			return levelEdit, viaAdmin
		}
		mine := a.viewerTeams(ctx, p)
		if slices.ContainsFunc(f.Teams, func(t store.TeamRef) bool { return slices.Contains(mine, t.ID) }) {
			return others, viaTeam
		}
	}
	return levelNone, ""
}

// seen says whether the dashboard is there for p.
func (a *API) seen(ctx context.Context, p auth.TokenPayload, f rowFacts) bool {
	return a.levelOf(ctx, p, f) != levelNone
}

// canEdit is the permission a save asks, as an answer tells it (can_edit): the row's rule, read and write on its
// cluster. The lock and a dashboard kept from files are not permissions and are not in it.
func (a *API) canEdit(ctx context.Context, p auth.TokenPayload, f rowFacts) bool {
	return a.levelOf(ctx, p, f) >= levelEdit && may(p, PermRead, f.Cluster) && !limitedToNone(p, f.Cluster) &&
		refusalOf(p, PermWrite, f.Cluster) == nil
}

// viewOnlyRefusal is the refusal of a write by one who sees the dashboard but may not edit it.
func viewOnlyRefusal(editAccess, cluster string) *refusal {
	return &refusal{http.StatusForbidden, errViewOnly, viewOnlyDetail, map[string]any{"edit_access": editAccess, "cluster": cluster}}
}

// editAccessRefusal is the refusal of a change of edit_access by another than the owner or an administrator.
func editAccessRefusal(p auth.TokenPayload, owner, cluster, from, to string) *refusal {
	if to == from || owner == p.UserID || manages(p, cluster) {
		return nil
	}
	return &refusal{http.StatusForbidden, errPermission, "Only its owner or an administrator of its cluster changes whether others may edit a dashboard",
		map[string]any{"permission": "owner", "cluster": cluster}}
}

// editAccessChange is editAccessRefusal of the row f, and refuses another than the owner who has a private dashboard,
// or one that only an administrator's own access opens: what they were given is reading and editing it.
func (a *API) editAccessChange(ctx context.Context, p auth.TokenPayload, f rowFacts, to string) *refusal {
	if e := editAccessRefusal(p, f.Owner, f.Cluster, f.EditAccess, to); e != nil {
		return e
	}
	if to == f.EditAccess || f.Owner == p.UserID {
		return nil
	}
	if f.Visibility == store.Private || a.levelOf(ctx, p, withoutAdmin(f)) == levelNone {
		return &refusal{http.StatusForbidden, errPermission, "Only its owner changes whether others may edit a dashboard you do not see",
			map[string]any{"permission": "owner", "cluster": f.Cluster}}
	}
	return nil
}
