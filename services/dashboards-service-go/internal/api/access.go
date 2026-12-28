package api

// Who sees a dashboard and who changes it, decided here alone: the reads, the check before a write and the check of the
// row the write holds ask the same function. The cluster's keys (resource.dashboard.read and write, a grant limited to
// namespaces) are the caller's other question (may, limitedTo, refusalOf).

import (
	"context"
	"net/http"
	"slices"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// PermManage is the key of a cluster's dashboard administrators: they change its view-only dashboards, and see the
// view-only ones of teams they are not in. The built-in Admin holds it by "*"; Write does not.
const PermManage = "resource.dashboard.manage"

const (
	errViewOnly    = "dashboard_view_only"
	viewOnlyDetail = "The dashboard is view only for others: only its owner or an administrator changes it. Ask one of them, or save a copy of your own"
)

// level is what the row's own rule gives a person.
type level int

const (
	levelNone level = iota // the dashboard is not there for them
	levelView
	levelEdit
)

// rowFacts is what the rule reads of a row. A nil Teams, an EditAccess of "" and a nil Folder are facts that were not
// read, and a row with one is nobody's.
type rowFacts struct {
	Owner, Visibility, EditAccess, Cluster string
	Teams                                  []store.TeamRef
	Folder                                 *string
}

// newRowFacts is the facts as the store gave them: a row not of visibility team has no teams, which is read, not unread.
func newRowFacts(owner, visibility, editAccess, cluster string, folder *string, teams []store.TeamRef) rowFacts {
	if visibility != store.Team {
		teams = []store.TeamRef{}
	}
	return rowFacts{Owner: owner, Visibility: visibility, EditAccess: editAccess, Cluster: cluster, Folder: folder, Teams: teams}
}

func dashboardFacts(d store.Dashboard) rowFacts {
	m := d.Doc.Metadata
	return newRowFacts(d.Owner, d.Visibility, d.EditAccess, m.Scope.Cluster, &m.Folder, d.Teams)
}

func summaryFacts(d store.Summary) rowFacts {
	return newRowFacts(d.Owner, d.Visibility, d.EditAccess, d.Scope.Cluster, &d.Folder, d.Teams)
}

func heldFacts(h store.Held) rowFacts {
	return newRowFacts(h.Owner, h.Visibility, h.EditAccess, h.Cluster, &h.Folder, h.Teams)
}

func itemFacts(it store.PlaylistItem) rowFacts {
	return newRowFacts(it.Owner, it.Visibility, it.EditAccess, it.Cluster, it.Folder, it.Teams)
}

// manages says whether p holds PermManage on cluster by a grant not limited to namespaces.
func manages(p auth.TokenPayload, cluster string) bool {
	return may(p, PermManage, cluster) && !limitedTo(p, cluster)
}

// levelOf is the rule. Its owner edits; a shared dashboard is edited by everyone when its edit_access is "inherit" and
// by the cluster's administrators otherwise; a team one the same for the people of its teams, and an administrator of
// its cluster who is in none sees it only while it is "owner". Any other value of edit_access or visibility closes.
func (a *API) levelOf(ctx context.Context, p auth.TokenPayload, f rowFacts) level {
	if f.Teams == nil || f.EditAccess == "" || f.Folder == nil {
		return levelNone
	}
	others := levelView
	if f.EditAccess == store.EditInherit {
		others = levelEdit
	}
	switch {
	case f.Owner == p.UserID:
		return levelEdit
	case f.Visibility == store.Shared:
		if manages(p, f.Cluster) {
			return levelEdit
		}
		return others
	case f.Visibility == store.Team && a.Teams != nil:
		if f.EditAccess == store.EditOwner && manages(p, f.Cluster) {
			return levelEdit
		}
		mine := a.viewerTeams(ctx, p)
		if slices.ContainsFunc(f.Teams, func(t store.TeamRef) bool { return slices.Contains(mine, t.ID) }) {
			return others
		}
	}
	return levelNone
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
