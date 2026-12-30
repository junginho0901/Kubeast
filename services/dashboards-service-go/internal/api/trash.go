package api

// The trash: a dashboard that is deleted stays in its row for modules.dashboards.trash.keepDays (30 days by default),
// and a person who may change it brings it back. The routes are under /api/v1/dashboards: GET /trash lists the deleted
// dashboards the caller could bring back, POST /{id}/undelete brings one back as the version it was deleted at, with its
// links to library panels. Both ask what a change of a dashboard asks (resource.dashboard.write on its cluster, no
// grant limited to namespaces, a shared dashboard or the caller's own), so the trash shows nobody a dashboard they
// could not change. An undelete leaves a dashboard.dashboard.undelete audit row, on success and on failure, that holds
// the dashboard's counts and names, never its panels' text; a dashboard past its days is gone for good, and the removal
// of such rows (dashboard.dashboard.purge, one row with the count) rides on a delete and an undelete, the routes the audit
// store must be writable for, and never on a read, so no timer runs.

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the trash (docs/audit-log-plan.md §5-2).
const (
	ActionUndelete = "dashboard.dashboard.undelete"
	ActionPurge    = "dashboard.dashboard.purge"
)

// purgeBatch is the most deleted dashboards one undelete removes for good.
const purgeBatch = 50

func (a *API) trashRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/trash", a.trashList)
	r.With(writable).Post("/{id}/undelete", a.undelete)
}

func (a *API) trashOff(w http.ResponseWriter) bool {
	if a.Trash == nil {
		writeError(w, http.StatusNotFound, "The trash is not served here")
		return true
	}
	return false
}

// trashEntry is a deleted dashboard as the trash answers it.
type trashEntry struct {
	summary
	DeletedAt time.Time `json:"deleted_at"`
	// PurgeAt is when the service removes it for good; named apart from a temporary dashboard's own `expires_at`.
	PurgeAt time.Time `json:"purge_at"`
}

// writableClusters is the clusters whose dashboards p may change, as refusalOf decides it for one: write there, by an
// entry of that cluster or of every cluster ("*"), and no grant there limited to namespaces. A dashboard's cluster ""
// is read as "*", so the lists name both.
func writableClusters(p auth.TokenPayload) store.Clusters { return clustersHolding(p, PermWrite) }

// clustersHolding is the clusters where p holds perm by no grant limited to namespaces.
func clustersHolding(p auth.TokenPayload, perm string) store.Clusters {
	var c store.Clusters
	add := func(list *[]string, key string) {
		*list = append(*list, key)
		if key == "*" {
			*list = append(*list, "")
		}
	}
	if auth.MatchAny(p.Perms["*"], perm) {
		c.Every = true
		for key := range p.Namespaces {
			if key != "" {
				add(&c.Except, key)
			}
		}
	} else {
		for key, perms := range p.Perms {
			if key != "*" && key != "" && auth.MatchAny(perms, perm) {
				if _, limited := p.Namespaces[key]; !limited {
					add(&c.Only, key)
				}
			}
		}
	}
	slices.Sort(c.Except)
	slices.Sort(c.Only)
	return c
}

func (a *API) trashDays() int {
	if a.TrashKeepDays < 1 {
		return store.DefaultTrashKeepDays
	}
	return a.TrashKeepDays
}

func (a *API) trashList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.trashOff(w) {
		return
	}
	if !holdsAnywhere(p, PermWrite) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermWrite+" on any cluster")
		return
	}
	days := a.trashDays()
	// the trash lists what a person could bring back: of a folder's list only edit counts
	hidden, open, err := a.folderTexts(r.Context(), p, levelEdit, true)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	found, more, err := a.Trash.TrashList(r.Context(), store.TrashQuery{Viewer: p.UserID, Clusters: writableClusters(p), KeepDays: days,
		Limit: store.MaxTrashRead, ByTeam: a.Teams != nil, Manage: clustersHolding(p, PermManage), FolderHidden: hidden, FolderOpen: open})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := []trashEntry{}
	for _, d := range found {
		c := d.Scope.Cluster
		f := summaryFacts(d.Summary)
		// the trash lists what the person could bring back: whoever edits it, its team's people and those given it too
		if a.levelOf(r.Context(), p, f) < levelEdit || refusalOf(p, PermWrite, c) != nil {
			continue // the store's filter is the rule's; this is the rule itself
		}
		teams := d.Teams
		if d.Provision == nil {
			teams = nil // a person's line shows no teams
		}
		tags := d.Tags
		if tags == nil {
			tags = []string{}
		}
		items = append(items, trashEntry{summary: summary{ID: d.ID, Name: d.Name, Title: d.Title, Folder: d.Folder, Tags: tags, Scope: d.Scope,
			Visibility: d.Visibility, Teams: teams, Owner: d.Owner, EditAccess: d.EditAccess, CanEdit: a.canEdit(r.Context(), p, f),
			Version: d.Version, UpdatedAt: d.UpdatedAt, Provisioned: a.provisionedOf(d.Provision)},
			DeletedAt: d.DeletedAt, PurgeAt: d.DeletedAt.AddDate(0, 0, days)})
	}
	answer := map[string]any{"items": items, "total": len(items), "more": more, "keep_days": days}
	if teamsUnread(r.Context()) {
		answer["teams_unread"] = true
	}
	writeJSON(w, http.StatusOK, answer)
}

const (
	errLibraryMissing = "library_missing"
	trashGoneDetail   = "No deleted dashboard has this id"
)

func (a *API) undelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionUndelete)
	if a.trashOff(w) {
		return
	}
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, badIDDetail, nil)
		return
	}
	row.target(id, "")
	// An undelete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	days := a.trashDays()
	// the check below judges on the rows' team lines while it holds a connection, with or without a folder list
	a.viewerTeams(r.Context(), p)
	restored, err := a.Trash.Undelete(r.Context(), id, days, checked(func(h store.Held) *refusal {
		row.target(id, h.Cluster)
		if e := a.stillWritable(r.Context(), p, h); e != nil {
			// one the person may not know of is answered in the words of an id that no deleted dashboard has
			if e.status == http.StatusNotFound {
				e.detail, e.after = trashGoneDetail, nil
			}
			return e
		}
		// the answer is the document, which is what reading is (readsToWrite)
		if !readsVersionOf(p, h.Cluster) {
			return &refusal{http.StatusForbidden, errPermission, "You may write dashboards of this cluster but not read them, so an undelete answers nothing of it",
				map[string]any{"permission": PermRead}}
		}
		return nil
	}))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, trashGoneDetail, nil)
	case errors.Is(err, store.ErrNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, "Another dashboard of its owner in the same folder has this dashboard's name now: rename or delete it first", nil)
	case errors.Is(err, store.ErrLibraryMissing):
		row.fail(w, http.StatusConflict, errLibraryMissing, libraryGoneDetail, nil)
	case errors.Is(err, store.ErrLibraryVariableMissing):
		row.fail(w, http.StatusConflict, errLibraryMissing, variableGoneDetail, nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.target(id, restored.Doc.Metadata.Scope.Cluster)
		row.store(nil, facts(restored.Doc, restored.Visibility, restored.EditAccess), "")
		a.libraryLinkRows(r, p, id, restored.Doc.Metadata.Scope.Cluster, nil, linkMap(&restored.Doc))
		a.variableLinkRows(r, p, id, restored.Doc.Metadata.Scope.Cluster, nil, variableLinkMap(&restored.Doc))
		a.purgeTrash(r, p, days)
		// the linked panels filled in as a read fills them, unless that read fails: the undelete has happened
		if doc, err := a.resolveLibrary(r.Context(), p, restored.Doc, nil); err != nil {
			slog.WarnContext(r.Context(), "dashboards: library panels of an undeleted dashboard not read", "error", err)
		} else {
			restored.Doc = doc
		}
		writeJSON(w, http.StatusOK, a.envelopeOf(r.Context(), p, restored))
	}
}

// purgeTrash removes the dashboards deleted more than days ago, up to purgeBatch of them (their notes and versions with
// them), and leaves one row with the count when it removed any. It rides on a delete and an undelete that succeeded
// (never on the GET of the trash: a read is not stopped while the audit store is down, and a removal that leaves a row must be), so no timer runs; a failure is logged and changes no answer: the next one tries again.
func (a *API) purgeTrash(r *http.Request, p auth.TokenPayload, days int) {
	if a.Trash == nil {
		return
	}
	n, err := a.Trash.TrashPurge(r.Context(), days, purgeBatch)
	if err != nil {
		slog.WarnContext(r.Context(), "dashboards: trash purge failed", "error", err)
		return
	}
	if n > 0 {
		a.begin(r, p, ActionPurge).store(nil, map[string]any{"removed": n, "keep_days": days}, "")
	}
}
