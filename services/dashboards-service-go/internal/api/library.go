package api

// The library panels: a panel kept once that several dashboards use (Grafana's library panels). The routes are under
// /api/v1/dashboards/library-panels, so the gateway's location for the module takes them; they ask the dashboards'
// permissions, read on a library panel's cluster to see and use it and write there to change it, and a private one is
// its owner's alone. A dashboard stores only the link (panel.libraryPanel.id) and the panel's kind, and every read of
// the dashboard fills the content in from the library, all its linked panels in one read of the store.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the library panels (docs/audit-log-plan.md §5-2). connect and disconnect are written by the
// save of the dashboard that gains or loses the link, one row for each panel, with the library panel as the target.
const (
	ActionLibraryCreate     = "dashboard.library_panel.create"
	ActionLibraryUpdate     = "dashboard.library_panel.update"
	ActionLibraryDelete     = "dashboard.library_panel.delete"
	ActionLibraryConnect    = "dashboard.library_panel.connect"
	ActionLibraryDisconnect = "dashboard.library_panel.disconnect"
)

const (
	errInUse = "in_use"
	// libraryGoneDetail answers a save that names a library panel deleted since it was checked.
	libraryGoneDetail = "A library panel the dashboard uses is no longer there"
	noLibraryPanelID  = "No library panel has this id"
	// maxLibraryBytes is the most a library panel's content may hold as JSON.
	maxLibraryBytes = 512 << 10
	// DefaultLibraryListLimit is how many library panels the list holds at most.
	DefaultLibraryListLimit = 1000
)

var uidShape = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func (a *API) libraryRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/library-panels", a.libraryList)
	r.Get("/library-panels/{id}", a.libraryGet)
	r.Get("/library-panels/{id}/uses", a.libraryUses)
	r.With(writable).Post("/library-panels", a.libraryCreate)
	r.With(writable).Put("/library-panels/{id}", a.libraryUpdate)
	r.With(writable).Delete("/library-panels/{id}", a.libraryDelete)
}

// libraryEnvelope is a library panel as the API answers it.
type libraryEnvelope struct {
	ID         string `json:"id"`
	UID        string `json:"uid,omitempty"`
	Name       string `json:"name"`
	Folder     string `json:"folder"`
	Cluster    string `json:"cluster"`
	Visibility string `json:"visibility"`
	Owner      string `json:"owner_user_id"`
	// EditAccess and CanEdit are a dashboard's (envelope).
	EditAccess string `json:"edit_access"`
	CanEdit    bool   `json:"can_edit"`
	// CanTransfer is whether the caller may give it another owner.
	CanTransfer bool        `json:"can_transfer"`
	Panel       model.Panel `json:"panel"`
	Version     int         `json:"version"`
	Uses        int         `json:"uses"`
	CreatedAt   time.Time   `json:"created_at"`
	UpdatedAt   time.Time   `json:"updated_at"`
}

func (a *API) libraryEnvelopeOf(ctx context.Context, p auth.TokenPayload, l store.LibraryPanel) libraryEnvelope {
	return libraryEnvelope{ID: l.ID, UID: l.UID, Name: l.Name, Folder: l.Folder, Cluster: l.Cluster, Visibility: l.Visibility,
		Owner: l.Owner, EditAccess: l.EditAccess, CanEdit: a.canEdit(ctx, p, panelRowFacts(l)), CanTransfer: a.mayTransferItem(p, l.Owner, l.Visibility, l.Cluster), Panel: l.Panel, Version: l.Version, Uses: l.Uses, CreatedAt: l.CreatedAt, UpdatedAt: l.UpdatedAt}
}

type librarySummary struct {
	CanTransfer bool      `json:"can_transfer"`
	ID          string    `json:"id"`
	UID         string    `json:"uid,omitempty"`
	Name        string    `json:"name"`
	Folder      string    `json:"folder"`
	Cluster     string    `json:"cluster"`
	Kind        string    `json:"kind"`
	Visibility  string    `json:"visibility"`
	Owner       string    `json:"owner_user_id"`
	EditAccess  string    `json:"edit_access"`
	CanEdit     bool      `json:"can_edit"`
	Version     int       `json:"version"`
	Uses        int       `json:"uses"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// librarySummaryOf is a row of a library list as p is answered it.
func (a *API) librarySummaryOf(ctx context.Context, p auth.TokenPayload, l store.LibrarySummary) librarySummary {
	return librarySummary{CanTransfer: a.mayTransferItem(p, l.Owner, l.Visibility, l.Cluster), ID: l.ID, UID: l.UID, Name: l.Name, Folder: l.Folder, Cluster: l.Cluster, Kind: l.Kind,
		Visibility: l.Visibility, Owner: l.Owner, EditAccess: l.EditAccess, CanEdit: a.canEdit(ctx, p, summaryRowFacts(l)),
		Version: l.Version, Uses: l.Uses, UpdatedAt: l.UpdatedAt}
}

// libraryFacts is what an audit row holds of a library panel: no text of its queries.
func libraryFacts(l store.LibraryPanel) map[string]any {
	return map[string]any{"name": l.Name, "folder": l.Folder, "cluster": l.Cluster, "visibility": l.Visibility, "version": l.Version,
		"kind": l.Panel.Kind, "uid": l.UID, "queries": len(l.Panel.Queries), "edit_access": l.EditAccess}
}

// mayReadLibrary: a shared library panel or the caller's own, read on its cluster, by a grant not limited to no namespace.
func mayReadLibrary(p auth.TokenPayload, visibility, owner, cluster string) bool {
	return (visibility == store.Shared || owner == p.UserID) && may(p, PermRead, cluster) && !limitedToNone(p, cluster)
}

func libraryNotFound(w http.ResponseWriter) {
	writeError(w, http.StatusNotFound, noLibraryPanelID)
}

func (a *API) libraryOff(w http.ResponseWriter) bool {
	if a.Library == nil {
		writeError(w, http.StatusNotFound, "Library panels are not served here")
		return true
	}
	return false
}

func (a *API) libraryList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) {
		return
	}
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	limit, ok := a.libraryLimit(w, r)
	if !ok {
		return
	}
	qv := r.URL.Query()
	lq, err := a.libraryQuery(r.Context(), p, qv.Get("q"), qv.Get("kind"), limit)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	rows, more, err := a.Library.LibraryList(r.Context(), lq)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := []librarySummary{}
	for _, l := range rows {
		if !a.findsLibrary(r.Context(), p, summaryRowFacts(l)) {
			continue // the store's filter is the rule's; this is the rule itself
		}
		items = append(items, a.librarySummaryOf(r.Context(), p, l))
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items), "more": more})
}

// libraryLimit is the limit a library list is read with: the list's own, or the smaller one asked.
func (a *API) libraryLimit(w http.ResponseWriter, r *http.Request) (int, bool) {
	limit := a.ListLimit
	if limit <= 0 || limit > DefaultLibraryListLimit {
		limit = DefaultLibraryListLimit
	}
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "limit is not a number of 1 or more")
			return 0, false
		}
		limit = min(limit, n)
	}
	return limit, true
}

// maxLibraryHits is how many library panels the dashboard search lists at most when it is asked for them (?library=true).
const maxLibraryHits = 20

// libraryHits are the library panels whose name holds the search text, for the dashboard search that asks for them
// (the AI's dashboards_search finds a panel kept in the library, which a dashboard holds only as a link). Read as the
// library list reads them: shared or the caller's own, on a cluster the caller reads. A search by tag, folder or metric
// names dashboards alone and lists none, as it lists no saved view.
func (a *API) libraryHits(r *http.Request, p auth.TokenPayload, q search.Query) ([]librarySummary, error) {
	hits := []librarySummary{}
	if a.Library == nil || len(q.Tags) > 0 || len(q.Folders) > 0 || len(q.Metrics) > 0 {
		return hits, nil
	}
	lq, err := a.libraryQuery(r.Context(), p, q.Text, "", maxLibraryHits)
	if err != nil {
		return nil, err
	}
	rows, _, err := a.Library.LibraryList(r.Context(), lq)
	if err != nil {
		return nil, err
	}
	for _, l := range rows {
		if a.findsLibrary(r.Context(), p, summaryRowFacts(l)) {
			hits = append(hits, a.librarySummaryOf(r.Context(), p, l))
		}
	}
	return hits, nil
}

// readLibrary is the library panel of the route's id for a read: 400 for an id that is no UUID, 404 for none, another's
// private one or without read on its cluster, 403 for a grant there limited to no namespace.
func (a *API) readLibrary(w http.ResponseWriter, r *http.Request, p auth.TokenPayload) (store.LibraryPanel, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, "The id is not a library panel's id: a UUID")
		return store.LibraryPanel{}, false
	}
	l, err := a.Library.LibraryGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		libraryNotFound(w)
		return store.LibraryPanel{}, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return store.LibraryPanel{}, false
	}
	switch {
	case !a.seen(r.Context(), p, panelRowFacts(l)), !may(p, PermRead, l.Cluster):
		libraryNotFound(w)
	case limitedToNone(p, l.Cluster):
		writeError(w, http.StatusForbidden, noNamespaceDetail(l.Cluster))
	default:
		return l, true
	}
	return store.LibraryPanel{}, false
}

func (a *API) libraryGet(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) {
		return
	}
	if l, ok := a.readLibrary(w, r, p); ok {
		writeJSON(w, http.StatusOK, a.libraryEnvelopeOf(r.Context(), p, l))
	}
}

// libraryUses lists the dashboards that use the library panel: those the caller may read by name, and how many others
// there are, which the caller does not see (another's private dashboards, other clusters).
func (a *API) libraryUses(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) {
		return
	}
	l, ok := a.readLibrary(w, r, p)
	if !ok {
		return
	}
	uses, err := a.Library.LibraryUses(r.Context(), l.ID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	type item struct {
		DashboardID string `json:"dashboard_id"`
		Title       string `json:"title"`
		Folder      string `json:"folder"`
		Panel       string `json:"panel"`
	}
	items, hidden := []item{}, 0
	for _, u := range uses {
		// a dashboard of its team is read by its team, as in a playlist
		if !a.mayPlay(r.Context(), p, store.PlaylistItem{Owner: u.Owner, Visibility: u.Visibility, Cluster: u.Cluster, Folder: &u.Folder, InFolder: u.InFolder, Teams: u.Teams, Grants: u.Grants, EditAccess: u.EditAccess}) {
			hidden++
			continue
		}
		items = append(items, item{DashboardID: u.DashboardID, Title: u.Title, Folder: u.Folder, Panel: u.PanelKey})
	}
	writeJSON(w, http.StatusOK, map[string]any{"uses": l.Uses, "items": items, "hidden": hidden})
}

// libraryBody is what a create or an update sends.
type libraryBody struct {
	Name       string      `json:"name"`
	Folder     string      `json:"folder,omitempty"`
	UID        string      `json:"uid,omitempty"`
	Cluster    string      `json:"cluster"`
	Visibility string      `json:"visibility,omitempty"`
	Panel      model.Panel `json:"panel"`
	// EditAccess is a dashboard's; an update that leaves it out keeps it.
	EditAccess *string `json:"edit_access,omitempty"`
	// Version is the version an update was read at.
	Version int `json:"version,omitempty"`
	// ConfirmWiden is a dashboard's: the owner's update that moves the item out of a narrowed folder.
	ConfirmWiden bool `json:"confirm_widen,omitempty"`
}

// libraryProblems checks a body as a save would: the panel as a dashboard's panel is checked, and the lengths of what a
// person types. A library panel holds no link, repeat or show rule: those are the dashboard's, and are dropped.
func libraryProblems(b *libraryBody) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	if strings.TrimSpace(b.Name) == "" {
		add("name", "is required")
	}
	if utf8.RuneCountInString(b.Name) > maxTitle {
		add("name", fmt.Sprintf("must be at most %d characters", maxTitle))
	}
	problems = append(problems, libraryHeadProblems(libraryHead{name: b.Name, folder: b.Folder, uid: b.UID, cluster: b.Cluster, visibility: b.Visibility})...)
	if b.Panel.Library != nil {
		add("panel.libraryPanel", "a library panel is not a link to another")
	}
	b.Panel.Library, b.Panel.Repeat, b.Panel.Show = nil, nil, nil
	if n := panelBytes(b.Panel); n > maxLibraryBytes {
		add("panel", fmt.Sprintf("is %d bytes as JSON, past the %d bytes a library panel may hold", n, maxLibraryBytes))
	}
	// the panel is checked as the one panel of a dashboard
	const key = "panel"
	doc := model.Dashboard{APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{Name: "library-panel", Title: "library panel", Scope: model.Scope{Cluster: "*"}},
		Spec: model.Spec{Time: model.TimeRange{From: "now-1h", To: "now"}, Panels: map[string]model.Panel{key: b.Panel},
			Layout: model.Layout{Items: []model.LayoutItem{{Panel: key, W: 12, H: 8}}}}}
	return append(problems, documentProblems(&doc, "spec.panels."+key, "panel")...)
}

// documentProblems is the problems of the one item of doc at path, under the name as.
func documentProblems(doc *model.Dashboard, path, as string) []model.Problem {
	var problems []model.Problem
	for _, pr := range model.Validate(doc) {
		if rest, ok := strings.CutPrefix(pr.Path, path); ok {
			problems = append(problems, model.Problem{Path: as + rest, Message: pr.Message})
		} else if pr.Path == "document" {
			// the depth of the whole document, which here is the item's: a NUL deeper than it is not looked for
			problems = append(problems, model.Problem{Path: as, Message: pr.Message})
		} else if pr.Path == "" {
			problems = append(problems, pr) // how many more there are
		}
	}
	return problems
}

// libraryHead is what a person types of a library panel or variable besides its content.
type libraryHead struct{ name, folder, uid, cluster, visibility string }

// libraryHeadProblems checks the head, the name's own rule aside.
func libraryHeadProblems(h libraryHead) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	if utf8.RuneCountInString(h.folder) > maxFolder {
		add("folder", fmt.Sprintf("must be at most %d characters", maxFolder))
	}
	if strings.ContainsRune(h.name, 0) || strings.ContainsRune(h.folder, 0) || strings.ContainsRune(h.uid, 0) {
		add("name", model.NulMessage)
	}
	if h.uid != "" && !uidShape.MatchString(h.uid) {
		add("uid", "must be letters, digits, dash or underscore (at most 64)")
	}
	if h.cluster == "" {
		add("cluster", `is required (a cluster ID or "*")`)
	}
	if strings.ContainsRune(h.cluster, 0) {
		add("cluster", model.NulMessage)
	}
	if h.visibility != store.Private && h.visibility != store.Shared {
		add("visibility", `must be "private" or "shared"`)
	}
	return problems
}

func (w *write) libraryInvalid(rw http.ResponseWriter, problems []model.Problem) {
	w.store(nil, map[string]any{"problems": len(problems)}, errInvalid)
	writeJSON(rw, http.StatusBadRequest, map[string]any{"detail": "The library panel is not valid", "problems": problems})
}

func (a *API) beginLibrary(r *http.Request, p auth.TokenPayload, action string) *write {
	row := a.begin(r, p, action)
	row.rec.TargetType = "library_panel"
	return row
}

func (a *API) libraryCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) {
		return
	}
	row := a.beginLibrary(r, p, ActionLibraryCreate)
	if !holdsAnywhere(p, PermWrite) {
		row.fail(w, http.StatusForbidden, errPermission, "You do not hold "+PermWrite+" on any cluster", map[string]any{"permission": PermWrite})
		return
	}
	var body libraryBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	row.target("", body.Cluster)
	if body.Visibility == "" {
		body.Visibility = store.Private
	}
	if problems := append(libraryProblems(&body), editAccessProblems(body.EditAccess)...); len(problems) > 0 {
		row.libraryInvalid(w, problems)
		return
	}
	if row.refuse(w, p, PermWrite, body.Cluster) {
		return
	}
	reach, err := a.libraryReachProblems(r.Context(), p, &body, nil)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(reach) > 0 {
		row.libraryInvalid(w, reach)
		return
	}
	id := a.NewID()
	row.target(id, body.Cluster)
	stored, err := a.Library.LibraryCreate(r.Context(), store.LibraryPanel{ID: id, UID: body.UID, Name: body.Name, Folder: body.Folder,
		Cluster: body.Cluster, Owner: p.UserID, Visibility: body.Visibility, EditAccess: valueOr(body.EditAccess), Panel: body.Panel,
		CheckPlace: a.libraryCheckPlace(r.Context(), p, body.Folder, body.Cluster)})
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrLibraryNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, fmt.Sprintf("Another of your library panels of folder %q is named %q", body.Folder, body.Name), nil)
	case errors.Is(err, store.ErrLibraryUIDTaken):
		row.fail(w, http.StatusConflict, errNameTaken, fmt.Sprintf("Another library panel has the uid %q", body.UID), nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(nil, libraryFacts(stored), "")
		writeJSON(w, http.StatusCreated, a.libraryEnvelopeOf(r.Context(), p, stored))
	}
}

// writeLibrary is the library panel of the route's id for a write: the refusals of writeOne for a dashboard.
func (a *API) writeLibrary(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write) (store.LibraryPanel, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, "The id is not a library panel's id: a UUID", nil)
		return store.LibraryPanel{}, false
	}
	row.target(id, "")
	l, err := a.Library.LibraryGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !a.seen(r.Context(), p, panelRowFacts(l))) {
		row.fail(w, http.StatusNotFound, errNotFound, noLibraryPanelID, nil)
		return store.LibraryPanel{}, false
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return store.LibraryPanel{}, false
	}
	row.target(id, l.Cluster)
	if e := storedRefusalOf(p, l.Cluster); e != nil {
		if e.code == errNotFound {
			e.detail = noLibraryPanelID
		}
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.LibraryPanel{}, false
	}
	// a write's refusals say the panel's use count and whether a name is its own: what reading it says
	if !readsVersionOf(p, l.Cluster) {
		row.fail(w, http.StatusForbidden, errPermission, "You may write library panels of this cluster but not read them, so a change answers nothing of one",
			map[string]any{"permission": PermRead})
		return store.LibraryPanel{}, false
	}
	if a.levelOf(r.Context(), p, panelRowFacts(l)) == levelView {
		e := libraryViewOnly(l.EditAccess, l.Cluster)
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.LibraryPanel{}, false
	}
	return l, true
}

// libraryOwnerOnly: the name, folder, uid, cluster and visibility are changed by the owner alone.
func libraryOwnerOnly(p auth.TokenPayload, owner string, from store.LibraryPanel, to libraryBody) *refusal {
	return libraryItemOwnerOnly(p, owner, "panel",
		libraryHead{name: from.Name, folder: from.Folder, uid: from.UID, cluster: from.Cluster, visibility: from.Visibility},
		libraryHead{name: to.Name, folder: to.Folder, uid: to.UID, cluster: to.Cluster, visibility: to.Visibility})
}

// libraryItemOwnerOnly is that rule for a library item of the kind noun names.
func libraryItemOwnerOnly(p auth.TokenPayload, owner, noun string, from, to libraryHead) *refusal {
	if owner == p.UserID {
		return nil
	}
	after := map[string]any{"permission": "owner", "cluster": from.cluster}
	switch {
	case to.visibility != from.visibility:
		return &refusal{http.StatusForbidden, errPermission, "Only its owner changes a library " + noun + "'s visibility", after}
	case to.name != from.name || to.folder != from.folder || to.uid != from.uid:
		return &refusal{http.StatusForbidden, errPermission, "Only its owner renames a library " + noun + ", moves it to another folder or changes its uid", after}
	case clusterKey(to.cluster) != clusterKey(from.cluster):
		return &refusal{http.StatusForbidden, errPermission, "Only its owner moves a library " + noun + " to another cluster", after}
	}
	return nil
}

func (a *API) libraryUpdate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) {
		return
	}
	row := a.beginLibrary(r, p, ActionLibraryUpdate)
	current, ok := a.writeLibrary(w, r, p, row)
	if !ok {
		return
	}
	var body libraryBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if body.Visibility == "" {
		body.Visibility = current.Visibility
	}
	problems := append(libraryProblems(&body), editAccessProblems(body.EditAccess)...)
	if body.Version < 1 {
		problems = append(problems, model.Problem{Path: "version", Message: "is required: the version the library panel was read at"})
	}
	if len(problems) > 0 {
		row.libraryInvalid(w, problems)
		return
	}
	asked := body.Version
	before := libraryFacts(current)
	if asked == current.Version {
		if clusterKey(body.Cluster) != clusterKey(current.Cluster) && row.refuse(w, p, PermWrite, body.Cluster) {
			return
		}
		if e := libraryOwnerOnly(p, current.Owner, current, body); e != nil {
			row.fail(w, e.status, e.code, e.detail, e.after)
			return
		}
		if e := libraryAccessRefusal(p, current.Owner, current.Cluster, current.EditAccess, body.EditAccess); e != nil {
			row.fail(w, e.status, e.code, e.detail, e.after)
			return
		}
	}
	prev := &current
	if asked != current.Version {
		prev = nil
	}
	reach, err := a.libraryReachProblems(r.Context(), p, &body, prev)
	if err != nil {
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	check := func(h store.Held) error {
		if e := a.libraryStillWritable(r.Context(), p, h, noLibraryPanelID); e != nil {
			return e
		}
		if h.Version != asked {
			return &store.VersionConflict{Asked: asked, Current: h.Version}
		}
		if clusterKey(body.Cluster) != clusterKey(h.Cluster) {
			if e := refusalOf(p, PermWrite, body.Cluster); e != nil {
				return e
			}
		}
		if e := libraryOwnerOnlyHeld(p, h, body); e != nil {
			return e
		}
		if e := libraryAccessRefusal(p, h.Owner, h.Cluster, h.EditAccess, body.EditAccess); e != nil {
			return e
		}
		if e := a.libraryPlaceRefusal(r.Context(), p, h, body.Folder, body.Cluster, body.Visibility, &body.ConfirmWiden); e != nil {
			return e
		}
		if len(reach) > 0 {
			return &unreached{reach}
		}
		return nil
	}
	a.readTeamsAhead(r.Context(), p)
	stored, err := a.Library.LibraryUpdate(r.Context(), current.ID, asked, store.LibraryPanel{UID: body.UID, Name: body.Name, Folder: body.Folder,
		Cluster: body.Cluster, Visibility: body.Visibility, EditAccess: valueOr(body.EditAccess), Panel: body.Panel}, check)
	var conflict *store.VersionConflict
	var refused *refusal
	var out *unreached
	switch {
	case errors.As(err, &out):
		row.libraryInvalid(w, out.problems)
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &conflict):
		row.store(before, map[string]any{"asked": conflict.Asked, "current": conflict.Current}, errVersionConflict)
		writeError(w, http.StatusConflict, fmt.Sprintf("The library panel is at version %d, not %d: read it again", conflict.Current, conflict.Asked))
	case errors.Is(err, store.ErrLibraryNameTaken):
		row.store(before, nil, errNameTaken)
		answerNameTaken(w, fmt.Sprintf("Another of your library panels of folder %q is named %q", body.Folder, body.Name))
	case errors.Is(err, store.ErrLibraryUIDTaken):
		row.store(before, nil, errNameTaken)
		answerNameTaken(w, fmt.Sprintf("Another library panel has the uid %q", body.UID))
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		libraryNotFound(w)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		after := libraryFacts(stored)
		after["uses"] = stored.Uses
		row.store(before, after, "")
		writeJSON(w, http.StatusOK, a.libraryEnvelopeOf(r.Context(), p, stored))
	}
}

// libraryViewOnly is viewOnlyRefusal of a library panel or variable.
func libraryViewOnly(editAccess, cluster string) *refusal {
	e := viewOnlyRefusal(editAccess, cluster)
	e.detail = libraryViewOnlyDetail
	return e
}

// libraryAccessRefusal is editAccessRefusal of a library panel or variable; to is nil for an update that names none.
func libraryAccessRefusal(p auth.TokenPayload, owner, cluster, from string, to *string) *refusal {
	if to == nil {
		return nil
	}
	e := editAccessRefusal(p, owner, cluster, from, *to)
	if e != nil {
		e.detail = "Only its owner or an administrator of its cluster changes whether others may edit it"
	}
	return e
}

// valueOr is *v, "" for none.
func valueOr(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// libraryStillWritable is stillWritable for a library item, a gone one told as gone says.
func (a *API) libraryStillWritable(ctx context.Context, p auth.TokenPayload, h store.Held, gone string) *refusal {
	e := a.stillWritable(ctx, p, h)
	switch {
	case e == nil:
	case e.code == errNotFound:
		e.detail = gone
	case e.code == errViewOnly:
		e.detail = libraryViewOnlyDetail
	}
	return e
}

// libraryOwnerOnlyHeld is libraryOwnerOnly on the row a write holds.
func libraryOwnerOnlyHeld(p auth.TokenPayload, h store.Held, to libraryBody) *refusal {
	if e := libraryOwnerOnly(p, h.Owner, store.LibraryPanel{Name: h.Name, Folder: h.Folder, Cluster: h.Cluster, Visibility: h.Visibility, UID: h.UID}, to); e != nil {
		return e
	}
	return nil
}

func (a *API) libraryDelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.libraryOff(w) {
		return
	}
	row := a.beginLibrary(r, p, ActionLibraryDelete)
	current, ok := a.writeLibrary(w, r, p, row)
	if !ok {
		return
	}
	// A delete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	before := libraryFacts(current)
	a.readTeamsAhead(r.Context(), p)
	err := a.Library.LibraryDelete(r.Context(), current.ID, checked(func(h store.Held) *refusal { return a.libraryStillWritable(r.Context(), p, h, noLibraryPanelID) }))
	var refused *refusal
	var inUse *store.LibraryInUse
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &inUse):
		row.store(before, map[string]any{"uses": inUse.Uses}, errInUse)
		writeJSON(w, http.StatusConflict, map[string]any{"detail": fmt.Sprintf("The library panel is used by %d dashboards: remove or unlink it from them first", inUse.Uses), "code": errInUse,
			"uses": inUse.Uses})
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		libraryNotFound(w)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(before, nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}

// --- the dashboards' side ---

// resolveLibrary is doc with its linked panels filled in from the library: one read of the store for all of them. A
// panel whose library panel is gone keeps what it has and says missing. now, for a kept version, is the dashboard as it
// is: a library panel it no longer links fills the version only for who may find it, so that content changed after an
// unlink is not shown through the past. doc itself is not changed.
func (a *API) resolveLibrary(ctx context.Context, p auth.TokenPayload, doc model.Dashboard, now *model.Dashboard) (model.Dashboard, error) {
	if a.Library == nil {
		return doc, nil
	}
	keys, ids := store.LibraryRefs(doc)
	if len(keys) == 0 {
		return doc, nil
	}
	fills := func(l store.LibraryPanel) bool {
		return mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster)
	}
	if now != nil {
		// read before the panels are: asked for while their rows are read, each takes a second connection of the pool
		a.folderLists(ctx, p)
		a.viewerTeams(ctx, p)
		fills = func(l store.LibraryPanel) bool {
			return mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster) && (panelLinksTo(now, l.ID) || a.findsLibrary(ctx, p, panelRowFacts(l)))
		}
	}
	found, fits, err := a.readLinked(ctx, ids, maxBodyValues-valuesOf(doc), fills)
	if err != nil {
		return doc, err
	}
	panels := make(map[string]model.Panel, len(doc.Spec.Panels))
	for k, v := range doc.Spec.Panels {
		panels[k] = v
	}
	for i, k := range keys {
		own := panels[k]
		l, ok := found[own.Library.ID]
		// A library panel the reader may not read shows as one that is not there, with none of what it holds.
		if !ok || !fills(l) {
			panels[k] = model.Panel{Kind: own.Kind, Repeat: own.Repeat, Show: own.Show, Library: &model.LibraryRef{ID: own.Library.ID, Missing: true}}
			continue
		}
		ref := model.LibraryRef{ID: l.ID, Name: l.Name, Version: l.Version, Uses: l.Uses}
		if clusterKey(l.Cluster) != clusterKey(doc.Metadata.Scope.Cluster) {
			ref.Cluster = l.Cluster
		}
		if !fits[i] {
			ref.TooLarge = true
			panels[k] = model.Panel{Kind: own.Kind, Repeat: own.Repeat, Show: own.Show, Library: &ref}
			continue
		}
		merged := l.Panel
		merged.Library = &ref
		merged.Repeat, merged.Show = own.Repeat, own.Show
		panels[k] = merged
	}
	doc.Spec.Panels = panels
	return doc, nil
}

// readLinked reads the library panels of ids, one for each linked panel in the order of the panels' names, and keeps the
// content of those a read fills in: in that order each link counts its library panel's bytes and values again, up to
// MaxFilledBytes and to room values (maxBodyValues less the dashboard's own). fits[i] is false for a link past either,
// whose values are counted before anything decodes them. One that does not fill is neither decoded nor counted.
func (a *API) readLinked(ctx context.Context, ids []string, room int, fills func(store.LibraryPanel) bool) (map[string]store.LibraryPanel, []bool, error) {
	type cost struct{ bytes, values int }
	costs := map[string]cost{} // of the library panels whose content is kept
	fits := make([]bool, len(ids))
	next, bytesLeft, valuesLeft := 0, MaxFilledBytes, room
	// settle takes the links before the first of id: their library panels have been read, or are not there
	settle := func(id string) {
		for ; next < len(ids) && ids[next] != id; next++ {
			if c, ok := costs[ids[next]]; ok && c.bytes <= bytesLeft && c.values <= valuesLeft {
				fits[next], bytesLeft, valuesLeft = true, bytesLeft-c.bytes, valuesLeft-c.values
			}
		}
	}
	found, err := a.Library.LibraryMany(ctx, ids, func(l *store.LibraryPanel, content []byte) error {
		settle(l.ID)
		if !fills(*l) {
			return nil
		}
		values := jsonValues(content)
		if values > valuesLeft {
			return nil
		}
		kind := l.Panel
		if err := store.DecodePanel(l, content); err != nil {
			return err
		}
		if n := panelBytes(l.Panel); n <= bytesLeft {
			costs[l.ID] = cost{n, values}
		} else {
			l.Panel = kind
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	settle("") // no link has an empty id
	return found, fits, nil
}

// valuesOf is the values of v as JSON; 0 when it cannot be written, which the caller then meets itself.
func valuesOf(v any) int {
	values := 0
	_ = model.Encoded(v, func(data []byte) { values = jsonValues(data) })
	return values
}

// panelLinksTo says whether any panel of doc links the library panel id.
func panelLinksTo(doc *model.Dashboard, id string) bool {
	if doc == nil {
		return false
	}
	for _, p := range doc.Spec.Panels {
		if p.Library != nil && strings.EqualFold(p.Library.ID, id) {
			return true
		}
	}
	return false
}

// resolveLinked fills doc's linked panels and variables; now is the dashboard as it is when doc is a kept version.
func (a *API) resolveLinked(ctx context.Context, p auth.TokenPayload, doc model.Dashboard, now *model.Dashboard) (model.Dashboard, error) {
	out, err := a.resolveLibrary(ctx, p, doc, now)
	if err != nil {
		return doc, err
	}
	return a.resolveVariables(ctx, p, out, now)
}

// resolved answers a dashboard document with its library panels and variables filled in, or 500 and false.
func (a *API) resolved(w http.ResponseWriter, r *http.Request, doc model.Dashboard) (model.Dashboard, bool) {
	return a.resolvedAt(w, r, doc, nil)
}

// resolvedAt is resolved for a kept version of the dashboard now.
func (a *API) resolvedAt(w http.ResponseWriter, r *http.Request, doc model.Dashboard, now *model.Dashboard) (model.Dashboard, bool) {
	p, _ := auth.FromContext(r.Context())
	out, err := a.resolveLinked(r.Context(), p, doc, now)
	if err != nil {
		response.InternalError(w, r, err)
		return doc, false
	}
	return out, true
}

// MaxFilledBytes is the most a read of a dashboard fills in from its library panels in all, counting a library panel
// once for each panel that links it: past it, or past maxBodyValues values with the dashboard's own, a panel is left as
// its link, marked tooLarge. A library panel may hold 512 KiB and a dashboard keeps only links, so without it a body of a
// few KB reads as tens of MB.
const MaxFilledBytes = model.MaxSpecBytes

// filledSlack is room over MaxFilledBytes for what a read adds to each link: its name, version and use count.
const filledSlack = 64 << 10

// linkForm is doc as a save sends it: each linked panel as its link, its kind and the dashboard's own repeat and show
// rule. doc itself is not changed.
func linkForm(doc *model.Dashboard) *model.Dashboard {
	out := *doc
	out.Spec.Panels = make(map[string]model.Panel, len(doc.Spec.Panels))
	for k, p := range doc.Spec.Panels {
		if p.Library != nil {
			p = model.Panel{Kind: p.Kind, Library: &model.LibraryRef{ID: p.Library.ID, Version: p.Library.Version}, Repeat: p.Repeat, Show: p.Show}
		}
		out.Spec.Panels[k] = p
	}
	out.Spec.Variables = slices.Clone(doc.Spec.Variables)
	for i, v := range out.Spec.Variables {
		if v.Library != nil {
			out.Spec.Variables[i] = linkedVariable(v)
			out.Spec.Variables[i].Library.Version = v.Library.Version
		}
	}
	return &out
}

// panelBytes is a panel's length as JSON, its numbers written out.
func panelBytes(p model.Panel) int {
	n, _ := model.ExpandedSize(p)
	return n
}

// panelDiffers says whether own, a linked panel, holds another content than library (contentOf of its library panel, at
// version): a panel of kind and link alone holds none, and one written from another version is the link.
func panelDiffers(own model.Panel, version int, library string) bool {
	if v := own.Library.Version; v != 0 && v != version {
		return false
	}
	c := contentOf(own)
	return c != contentOf(model.Panel{Kind: own.Kind}) && c != library
}

// contentOf is a panel's content as a library panel holds it, as JSON to compare: by what it means, so the order of an
// object's keys (a patch writes them sorted, options are kept as they came) is no difference; numbers keep their text.
func contentOf(p model.Panel) string {
	p.Library, p.Repeat, p.Show = nil, nil, nil
	b, _ := json.Marshal(p)
	return meaningOf(b)
}

// meaningOf is JSON b written one way for one meaning.
func meaningOf(b []byte) string {
	var v any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if dec.Decode(&v) != nil {
		return string(b)
	}
	sorted, err := json.Marshal(sameNumbers(v))
	if err != nil {
		return string(b)
	}
	return string(sorted)
}

// sameNumbers writes each number of v one way, so 1, 1.0 and 1e0 compare as the same, as do 1e100 and the 101 digits
// PostgreSQL gives for it: exactly, as its digits and a power of ten, never written out and never through a float.
func sameNumbers(v any) any {
	switch x := v.(type) {
	case []any:
		for i, e := range x {
			x[i] = sameNumbers(e)
		}
	case map[string]any:
		for k, e := range x {
			x[k] = sameNumbers(e)
		}
	case json.Number:
		return sameNumber(x)
	}
	return v
}

// sameNumber is x as its significant digits and a power of ten ("12e-1" for 1.2); x itself when its exponent is no int.
func sameNumber(x json.Number) json.Number {
	s, neg := strings.CutPrefix(x.String(), "-")
	exp := 0
	if i := strings.IndexAny(s, "eE"); i >= 0 {
		n, err := strconv.Atoi(s[i+1:])
		if err != nil || n > 1<<40 || n < -1<<40 {
			return x
		}
		s, exp = s[:i], n
	}
	whole, frac, _ := strings.Cut(s, ".")
	digits := strings.TrimLeft(whole+frac, "0")
	if digits == "" {
		return "0"
	}
	trimmed := strings.TrimRight(digits, "0")
	exp += len(digits) - len(trimmed) - len(frac)
	if exp != 0 {
		trimmed += "e" + strconv.Itoa(exp)
	}
	if neg {
		trimmed = "-" + trimmed
	}
	return json.Number(trimmed)
}

// lowerLibraryIDs is doc with each library panel's id in lower case, as the store gives it (a UUID of capitals passes the
// model's check and names the same panel). doc itself is not changed.
func lowerLibraryIDs(doc model.Dashboard) model.Dashboard {
	panels := make(map[string]model.Panel, len(doc.Spec.Panels))
	for k, p := range doc.Spec.Panels {
		if p.Library != nil {
			ref := *p.Library
			ref.ID = strings.ToLower(ref.ID)
			p.Library = &ref
		}
		panels[k] = p
	}
	doc.Spec.Panels = panels
	return doc
}

// emptiedUnread refuses a save that unlinks a panel whose library panel the caller may not read, or that is not there,
// into a panel that holds nothing: the read gave none of its content, so there is none to keep, and the save would empty
// the panel for everyone. Both cases are answered alike. So is one the read left out for its size (tooLarge), with its
// own message. The store is read only when such a panel is sent.
func (a *API) emptiedUnread(ctx context.Context, p auth.TokenPayload, doc, current model.Dashboard) ([]model.Problem, error) {
	keys, ids := store.LibraryRefs(current)
	var emptied, links []string
	for i, k := range keys {
		// a panel of another kind that reads no query is a new one at that name: the API, and a screen of an earlier build,
		// give a removed panel's name to the next one. One of a kind that reads queries is empty without them.
		if now, ok := doc.Spec.Panels[k]; ok && now.Library == nil && (now.Kind == current.Spec.Panels[k].Kind || !readsNoQueries[now.Kind]) && holdsNothing(now) {
			emptied, links = append(emptied, k), append(links, ids[i])
		}
	}
	if len(emptied) == 0 {
		return nil, nil
	}
	var found map[string]store.LibraryPanel
	if a.Library != nil {
		var err error
		if found, err = a.Library.LibraryMany(ctx, links, func(*store.LibraryPanel, []byte) error { return nil }); err != nil {
			return nil, err
		}
	}
	var problems []model.Problem
	var readable []string
	for i, k := range emptied {
		if l, ok := found[links[i]]; !ok || !mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster) {
			problems = append(problems, model.Problem{Path: "spec.panels." + k + ".libraryPanel", Message: "you may not read the library panel of this panel, or it is not there, so unlinking it would leave the panel empty: leave the link as it is, give the panel its content or remove the panel"})
		} else {
			readable = append(readable, k)
		}
	}
	if len(readable) == 0 || a.Library == nil {
		return problems, nil
	}
	shown, err := a.resolveLibrary(ctx, p, current, nil)
	if err != nil {
		return nil, err
	}
	for _, k := range readable {
		if was := shown.Spec.Panels[k]; was.Library != nil && was.Library.TooLarge {
			problems = append(problems, model.Problem{Path: "spec.panels." + k + ".libraryPanel", Message: tooLargeUnlinked})
		}
	}
	return problems, nil
}

// tooLargeUnlinked is what a write that would unlink a tooLarge panel into an empty one is told.
const tooLargeUnlinked = "the library panel of this panel was not read (tooLarge), so unlinking it would leave the panel empty: give the panel its content or remove the panel"

// readsNoQueries are the panel kinds that are whole without a query (the screen's readsNoQueries, the AI's
// NO_QUERY_KINDS). A new kind left out of it is refused where it could have been saved, never the other way.
var readsNoQueries = map[string]bool{"text": true, "alertlist": true, "dashlist": true, "annolist": true, "nodeGraph": true, "issues": true}

// holdsNothing says whether a panel has nothing to show: no query, and no option but a text panel's mode and empty text.
func holdsNothing(p model.Panel) bool {
	if len(p.Queries) > 0 {
		return false
	}
	var options map[string]any
	if len(p.Options) > 0 && json.Unmarshal(p.Options, &options) != nil {
		return false
	}
	delete(options, "mode")
	if options["content"] == "" {
		delete(options, "content")
	}
	return len(options) == 0
}

// linkLibrary prepares a document for a save: each linked panel must name a library panel the caller may find (one the
// dashboard links already stays, under this panel's key or another, whoever finds it), and is stored as the link, the library panel's kind
// and the dashboard's own repeat and show rule. A linked panel that carries other content than the library panel's, as
// read at the version it names, is refused: the library panel is changed through its own route, so a save of the
// dashboard cannot change it for the others by the way. A panel that carries none (kind and link alone) is the link.
// For a library panel the caller may not read, only that form is taken and no answer names it: one that compared what
// was sent with what it holds would tell what it holds. A restore brings back a version's links whatever they add up to:
// a read leaves those past the bound as tooLarge.
func (a *API) linkLibrary(ctx context.Context, p auth.TokenPayload, doc model.Dashboard, current *model.Dashboard, restore bool) (model.Dashboard, int, []model.Problem, error) {
	doc = lowerLibraryIDs(doc)
	keys, ids := store.LibraryRefs(doc)
	if len(keys) == 0 {
		return doc, 0, nil, nil
	}
	if a.Library == nil {
		return doc, 0, []model.Problem{{Path: "spec.panels." + keys[0] + ".libraryPanel", Message: "library panels are not served here"}}, nil
	}
	// a library panel's size and content are worked out once however many panels link it (it may hold 512 KiB, and a
	// body of 1 MiB thousands of links), one at a time and then dropped, the content only where a panel sends its own
	type held struct {
		bytes, values int
		content       string
	}
	seen := map[string]held{}
	sent := map[string]bool{}
	for _, k := range keys {
		if own := doc.Spec.Panels[k]; contentOf(own) != contentOf(model.Panel{Kind: own.Kind}) {
			sent[own.Library.ID] = true
		}
	}
	found, err := a.Library.LibraryMany(ctx, ids, func(l *store.LibraryPanel, content []byte) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		kind := l.Panel
		if err := store.DecodePanel(l, content); err != nil {
			return err
		}
		h := held{bytes: panelBytes(l.Panel), values: jsonValues(content)}
		if sent[l.ID] && mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster) {
			h.content = contentOf(l.Panel)
		}
		seen[l.ID], l.Panel = h, kind
		return nil
	})
	if err != nil {
		return doc, 0, nil, err
	}
	panels := make(map[string]model.Panel, len(doc.Spec.Panels))
	for k, v := range doc.Spec.Panels {
		panels[k] = v
	}
	var problems []model.Problem
	// the dashboard's own values as a read counts them: the stored document has its id and version
	stored := linkForm(&doc)
	stored.Metadata.ID, stored.Metadata.Version = "stored", 1
	filled, filledValues, firstAdded := 0, valuesOf(stored), ""
	// a dashboard moved to another cluster keeps no link to a library panel of the cluster it left
	moved := current != nil && clusterKey(current.Metadata.Scope.Cluster) != clusterKey(doc.Metadata.Scope.Cluster)
	for _, k := range keys {
		if err := ctx.Err(); err != nil {
			return doc, 0, nil, err
		}
		own := panels[k]
		path := "spec.panels." + k + ".libraryPanel"
		l, ok := found[own.Library.ID]
		kept := current != nil && current.Spec.Panels[k].Library != nil && strings.EqualFold(current.Spec.Panels[k].Library.ID, own.Library.ID)
		// filling and finding are two questions: what is linked already is judged by the first, a new link by the second
		readable := ok && mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster)
		// a copy of a linked panel, or one under a new key, links nothing the dashboard does not link already
		if !ok || !(kept || panelLinksTo(current, l.ID) || a.findsLibrary(ctx, p, panelRowFacts(l))) {
			problems = append(problems, model.Problem{Path: path + ".id", Message: "no library panel you may use has this id"})
			continue
		}
		if lk, dk := clusterKey(l.Cluster), clusterKey(doc.Metadata.Scope.Cluster); (!kept || moved) && lk != "*" && lk != dk {
			msg := "the library panel is of another cluster: remove the panel, or unlink the panel and give it content of its own"
			if readable {
				msg = fmt.Sprintf("library panel %q is of cluster %q: a dashboard links only library panels of its own cluster or of every cluster", l.Name, l.Cluster)
			}
			problems = append(problems, model.Problem{Path: path + ".id", Message: msg})
			continue
		}
		h := seen[l.ID]
		// one the caller may not read is left out of the sum: a save that is refused or taken by it would tell its size
		if readable {
			filled += h.bytes
			filledValues += h.values
		}
		if !kept && !restore && firstAdded == "" {
			firstAdded = path + ".id"
		}
		bare := contentOf(model.Panel{Kind: own.Kind})
		if !readable {
			if contentOf(own) != bare {
				problems = append(problems, model.Problem{Path: path, Message: "you may not read the library panel of this panel: leave the link as it is, or unlink the panel and give it content of its own"})
				continue
			}
		} else if panelDiffers(own, l.Version, h.content) {
			problems = append(problems, model.Problem{Path: path, Message: fmt.Sprintf(
				"the panel differs from library panel %q, which %d dashboards use: save the change to the library panel, or unlink the panel", l.Name, l.Uses)})
			continue
		}
		panels[k] = model.Panel{Kind: l.Panel.Kind, Library: &model.LibraryRef{ID: l.ID}, Repeat: own.Repeat, Show: own.Show}
	}
	// the links the caller may read are added up first: a save that adds a link is refused when they pass the bound
	// together, whatever the order of the panels' names, so a link the caller reads is never left unread by another one
	// added. A kept link the caller may not read is not in the sum, so a person who reads them all may see one marked
	// tooLarge.
	if firstAdded != "" && filled > MaxFilledBytes {
		problems = append(problems, model.Problem{Path: firstAdded, Message: fmt.Sprintf(
			"the library panels this dashboard links hold %d bytes together, past the %d a read fills in", filled, MaxFilledBytes)})
	} else if firstAdded != "" && filledValues > maxBodyValues {
		problems = append(problems, model.Problem{Path: firstAdded, Message: fmt.Sprintf(
			"the dashboard and the library panels it links hold %d JSON values together, past the %d a read fills in", filledValues, maxBodyValues)})
	}
	if len(problems) > 0 {
		return doc, 0, problems, nil
	}
	doc.Spec.Panels = panels
	return doc, filledValues, nil, nil
}

// linkMap is the library panel of each linked panel of doc, by the panel's name.
func linkMap(doc *model.Dashboard) map[string]string {
	out := map[string]string{}
	if doc == nil {
		return out
	}
	for k, p := range doc.Spec.Panels {
		if p.Library != nil {
			out[k] = p.Library.ID
		}
	}
	return out
}

// libraryLinkRows writes a connect or disconnect row for each link a save of dashboard dash gained or lost, the library
// panel as the target. before and after are the dashboard's links by panel name.
func (a *API) libraryLinkRows(r *http.Request, p auth.TokenPayload, dash, cluster string, before, after map[string]string) {
	keys := make([]string, 0, len(before)+len(after))
	for k := range before {
		keys = append(keys, k)
	}
	for k := range after {
		if _, ok := before[k]; !ok {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	emit := func(action, lib, key string) {
		row := a.beginLibrary(r, p, action)
		row.target(lib, cluster)
		row.store(nil, map[string]any{"dashboard_id": dash, "panel": key}, "")
	}
	for _, k := range keys {
		was, hadWas := before[k]
		now, hasNow := after[k]
		if hadWas && hasNow && was == now {
			continue
		}
		if hadWas {
			emit(ActionLibraryDisconnect, was, k)
		}
		if hasNow {
			emit(ActionLibraryConnect, now, k)
		}
	}
}

// libraryRef reads the library panel a Grafana reference names: its uid and name. The reference is a panel's
// libraryPanelStub (the definition was drawn from the file's __elements) or its libraryPanel (the file holds none).
func libraryRef(p model.Panel) (uid, name string) {
	raw := p.Ext["libraryPanelStub"]
	var stub struct {
		LibraryPanel struct{ UID, Name string } `json:"libraryPanel"`
	}
	if raw != nil && json.Unmarshal(raw, &stub) == nil && stub.LibraryPanel.UID != "" {
		return stub.LibraryPanel.UID, stub.LibraryPanel.Name
	}
	var direct struct{ UID, Name string }
	if raw := p.Ext["libraryPanel"]; raw != nil && json.Unmarshal(raw, &direct) == nil {
		return direct.UID, direct.Name
	}
	return "", ""
}
