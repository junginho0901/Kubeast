package api

// What the administrators of a cluster do with dashboards that are not theirs, and the change of owner. An
// administrator does not read another's private dashboard: they see its name in GET /managed, which leaves an audit row
// each time, and open it for adminAccessFor with POST /{id}/admin-access, which leaves a row before it opens and a mark
// its owner is shown. PUT /{id}/owner makes another the owner; who had it keeps "edit".

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the administrators and of a change of owner (docs/audit-log-plan.md §5-2).
const (
	ActionAdminAccess    = "dashboard.dashboard.admin_access"
	ActionAdminAccessEnd = "dashboard.dashboard.admin_access_end"
	ActionAdminList      = "dashboard.dashboard.admin_list"
	ActionTransfer       = "dashboard.dashboard.transfer"
)

const (
	// adminAccessFor is how long an administrator's own access opens a dashboard.
	adminAccessFor = 24 * time.Hour

	errAccessNotNeeded = "access_not_needed"
	adminChanged       = "The dashboard changed while this was asked: try again"
	takeAccessFirst    = "An administrator takes a dashboard they do not see for themselves only when its owner's account is gone: open it with Get access"
)

func (a *API) adminRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/managed", a.managed)
	r.With(writable).Post("/{id}/admin-access", a.adminAccessOpen)
	r.With(writable).Delete("/{id}/admin-access", a.adminAccessEnd)
	r.With(writable).Put("/{id}/owner", a.transfer)
	r.With(writable).Put("/library-panels/{id}/owner", a.libraryTransfer)
	r.With(writable).Put("/library-variables/{id}/owner", a.variableTransfer)
}

func (a *API) adminOff(w http.ResponseWriter) bool {
	if a.Admin == nil || a.Grants == nil {
		writeError(w, http.StatusNotFound, "The administration of dashboards is not served here")
		return true
	}
	return false
}

// first writes the row of what is about to be done or told, before it is: false, and a 503, when the audit store does
// not take it, whether or not AUDIT_FAIL_CLOSED is set. It is written outside any transaction of the dashboard, so no
// second connection of the pool is waited for while one is held. A failure after it leaves a second row (w.fail,
// w.store) with the same request_id, made here for a request that came with none.
func (w *write) first(rw http.ResponseWriter, before, after any) bool {
	if w.rec.RequestID == "" {
		w.rec.RequestID = uuid.NewString()
	}
	rec := w.rec
	rec.Before, rec.After, rec.Result = payload(before), payload(after), audit.ResultSuccess
	if _, err := w.a.Audit.Write(w.r.Context(), rec); err != nil {
		w.written = true
		writeError(rw, http.StatusServiceUnavailable, audit.ErrUnavailable.Error())
		return false
	}
	return true
}

// adminSees says whether an administrator of the cluster sees the dashboard by its visibility: a shared one, or a
// view-only team one.
func (a *API) adminSees(visibility, editAccess string) bool {
	return visibility == store.Shared || visibility == store.Team && a.Teams != nil && editAccess == store.EditOwner
}

// withoutAdmin is f without the administrators' own accesses: what the rules show without one.
func withoutAdmin(f rowFacts) rowFacts {
	f.Grants = slices.DeleteFunc(slices.Clone(f.Grants), func(g store.Grant) bool { return g.Origin == store.OriginAdmin })
	return f
}

// adminDashboard is the dashboard of the route's id, whether p sees it or not: the caller answers who may not.
func (a *API) adminDashboard(w http.ResponseWriter, r *http.Request, row *write) (store.Dashboard, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, badIDDetail, nil)
		return store.Dashboard{}, false
	}
	row.target(id, "")
	d, err := a.Store.Get(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", nil)
		return store.Dashboard{}, false
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return store.Dashboard{}, false
	}
	row.target(id, d.Doc.Metadata.Scope.Cluster)
	return d, true
}

// notTheirs answers one who is neither what the route asks: 403 when they see the dashboard, else as for no dashboard.
func (a *API) notTheirs(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, d store.Dashboard, detail string) {
	cluster := d.Doc.Metadata.Scope.Cluster
	if !a.seen(r.Context(), p, dashboardFacts(d)) || !may(p, PermRead, cluster) {
		row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", nil)
		return
	}
	row.fail(w, http.StatusForbidden, errPermission, detail, map[string]any{"permission": PermManage, "cluster": cluster})
}

func (a *API) adminAccessOpen(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.adminOff(w) {
		return
	}
	row := a.begin(r, p, ActionAdminAccess)
	d, ok := a.adminDashboard(w, r, row)
	if !ok {
		return
	}
	cluster := d.Doc.Metadata.Scope.Cluster
	if !manages(p, cluster) {
		a.notTheirs(w, r, p, row, d, "Only an administrator of its cluster opens another's dashboard")
		return
	}
	if e := storedRefusalOf(p, cluster); e != nil {
		row.fail(w, e.status, e.code, e.detail, e.after)
		return
	}
	if !readsVersionOf(p, cluster) {
		row.fail(w, http.StatusForbidden, errPermission, "You may not read dashboards of this cluster", map[string]any{"permission": PermRead})
		return
	}
	if !emptyBody(w, r, row) {
		return
	}
	// read before the row is held: inside the transaction no second connection is taken
	a.viewerTeams(r.Context(), p)
	notNeeded := &refusal{http.StatusConflict, errAccessNotNeeded, "You see this dashboard already", nil}
	if a.levelOf(r.Context(), p, withoutAdmin(dashboardFacts(d))) != levelNone {
		row.fail(w, notNeeded.status, notNeeded.code, notNeeded.detail, nil)
		return
	}
	until := time.Now().Add(adminAccessFor).UTC().Truncate(time.Second)
	facts := map[string]any{"owner": d.Owner, "visibility": d.Visibility, "expires_at": until.Format(time.RFC3339)}
	if !row.first(w, nil, facts) {
		return
	}
	err := a.Admin.AdminAccessOpen(r.Context(), d.Doc.Metadata.ID, p.UserID, until, checked(func(h store.Held) *refusal {
		if !manages(p, h.Cluster) || h.Cluster != cluster {
			return &refusal{http.StatusNotFound, errNotFound, "No dashboard has this id", nil}
		}
		// what the row says is what was opened
		if h.Owner != d.Owner || h.Visibility != d.Visibility {
			return &refusal{http.StatusConflict, errVersionConflict, adminChanged, nil}
		}
		if a.levelOf(r.Context(), p, withoutAdmin(heldFacts(h))) != levelNone {
			return notNeeded
		}
		return nil
	}))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, facts)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", facts)
	case err != nil:
		row.store(nil, facts, err.Error())
		response.InternalError(w, r, err)
	default:
		writeJSON(w, http.StatusOK, map[string]any{"expires_at": until})
	}
}

// adminAccessEnd ends the caller's own access. One with none is answered as for no dashboard, so the route tells
// nothing of a dashboard.
func (a *API) adminAccessEnd(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.adminOff(w) {
		return
	}
	row := a.begin(r, p, ActionAdminAccessEnd)
	d, ok := a.adminDashboard(w, r, row)
	if !ok || !emptyBody(w, r, row) {
		return
	}
	err := a.Admin.AdminAccessEnd(r.Context(), d.Doc.Metadata.ID, p.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(nil, map[string]any{"owner": d.Owner, "visibility": d.Visibility, "expires_at": time.Now().UTC().Format(time.RFC3339)}, "")
		w.WriteHeader(http.StatusNoContent)
	}
}

// managedDashboard is a row of the administrators' list: no document, tag or description.
type managedDashboard struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Title        string    `json:"title"`
	Folder       string    `json:"folder"`
	Cluster      string    `json:"cluster"`
	Visibility   string    `json:"visibility"`
	Owner        string    `json:"owner_user_id"`
	OwnerName    string    `json:"owner_name,omitempty"`
	OwnerDeleted bool      `json:"owner_deleted,omitempty"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// managed is GET /managed?owner=&owner_deleted=&limit=&after=: every dashboard of the clusters the caller administers,
// by name. It is told only once its audit row is stored.
func (a *API) managed(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.adminOff(w) {
		return
	}
	row := a.begin(r, p, ActionAdminList)
	clusters := clustersHolding(p, PermManage)
	if !clusters.Every && len(clusters.Only) == 0 {
		row.fail(w, http.StatusForbidden, errPermission, "You do not hold "+PermManage+" on any cluster", map[string]any{"permission": PermManage})
		return
	}
	limit := a.ListLimit
	if limit <= 0 {
		limit = DefaultListLimit
	}
	qv := r.URL.Query()
	if raw := qv.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			row.fail(w, http.StatusBadRequest, errInvalid, "limit must be a whole number above 0", nil)
			return
		}
		limit = min(n, limit)
	}
	q := store.ManagedQuery{Clusters: clusters, Owner: qv.Get("owner"), OwnerDeleted: flag(qv.Get("owner_deleted")), Limit: limit, After: qv.Get("after")}
	if utf8.RuneCountInString(q.Owner) > maxAuthor {
		row.fail(w, http.StatusBadRequest, errInvalid, "owner is longer than a user id", nil)
		return
	}
	found, next, err := a.Admin.Managed(r.Context(), q)
	if errors.Is(err, store.ErrBadCursor) {
		row.fail(w, http.StatusBadRequest, errInvalid, "after is not a cursor a list gave", nil)
		return
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	out := make([]managedDashboard, 0, len(found))
	for _, m := range found {
		out = append(out, managedDashboard{ID: m.ID, Name: m.Name, Title: m.Title, Folder: m.Folder, Cluster: m.Cluster, Visibility: m.Visibility,
			Owner: m.Owner, OwnerName: m.OwnerName, OwnerDeleted: m.OwnerDeleted, UpdatedAt: m.UpdatedAt})
	}
	if !row.first(w, nil, map[string]any{"owner": q.Owner, "owner_deleted": q.OwnerDeleted, "returned": len(out)}) {
		return
	}
	answer := map[string]any{"items": out}
	if next != "" {
		answer["next"] = next
	}
	writeJSON(w, http.StatusOK, answer)
}

type transferBody struct {
	Owner string `json:"owner_user_id"`
}

type transferAnswer struct {
	Owner       personEnvelope `json:"owner"`
	Name        string         `json:"name"`
	RenamedFrom string         `json:"renamed_from,omitempty"`
	// Unlinked is how many links to the old owner's private library items were filled into the document; PrivatePanels
	// the keys of the panels that stay linked to them, which the new owner does not see.
	Unlinked      int      `json:"unlinked,omitempty"`
	PrivatePanels []string `json:"private_panels,omitempty"`
}

// transfer is PUT /{id}/owner: the owner, or an administrator of its cluster, makes another the owner.
func (a *API) transfer(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.adminOff(w) {
		return
	}
	row := a.begin(r, p, ActionTransfer)
	d, ok := a.adminDashboard(w, r, row)
	if !ok {
		return
	}
	cluster := d.Doc.Metadata.Scope.Cluster
	owner := d.Owner == p.UserID
	if !owner && !manages(p, cluster) {
		a.notTheirs(w, r, p, row, d, "Only its owner or an administrator of its cluster gives a dashboard another owner")
		return
	}
	if e := storedRefusalOf(p, cluster); e != nil {
		row.fail(w, e.status, e.code, e.detail, e.after)
		return
	}
	if !readsToWrite(w, p, row, d) || refuseProvisioned(w, p, row, d) {
		return
	}
	var body transferBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	to := body.Owner
	switch {
	case to == "" || utf8.RuneCountInString(to) > maxAuthor || !utf8.ValidString(to) || strings.ContainsRune(to, 0):
		row.fail(w, http.StatusBadRequest, errInvalid, "owner_user_id is a user's id", nil)
		return
	case to == d.Owner:
		row.fail(w, http.StatusBadRequest, errInvalid, "Its owner has it already", nil)
		return
	}
	people, err := a.Grants.People(r.Context(), []string{to, d.Owner})
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if _, ok := people[to]; !ok {
		row.fail(w, http.StatusBadRequest, errInvalid, "No user has this id", nil)
		return
	}
	// a dashboard the administrator does not see: recorded before it moves, and not to themselves while its owner is there
	unseen := !owner && !a.adminSees(d.Visibility, d.EditAccess)
	if _, there := people[d.Owner]; unseen && to == p.UserID && there {
		row.fail(w, http.StatusForbidden, errPermission, takeAccessFirst, map[string]any{"permission": "owner", "cluster": cluster})
		return
	}
	// the new owner reads a private dashboard of its owner's: held to what a shared save is
	if owner && d.Visibility == store.Private && !a.givenReach(w, r, p, row, d) {
		return
	}
	unlink := !store.ReadByOthers(d.Visibility, d.Grants)
	doc, unlinked, private, err := a.ownPrivate(r.Context(), d, unlink)
	var big *fillTooLarge
	if errors.As(err, &big) {
		row.tooLarge(w, big.bytes, model.MaxStoredBytes, fmt.Sprintf("With the content of its old owner's private library panels and variables the dashboard would be past the %d bytes (4 MiB) a dashboard may hold: unlink or shrink them first", model.MaxStoredBytes))
		return
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if unlinked > 0 && !row.storedFits(w, r, &doc) {
		return
	}
	base := d.Doc.Metadata.Name
	names := []string{base}
	for n := 2; n <= nameTries; n++ {
		names = append(names, numbered(base, n))
	}
	name, err := a.Admin.FreeName(r.Context(), to, d.Doc.Metadata.Folder, names)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	taken := "The new owner's dashboards of this folder have the name and its numbered ones"
	if name == "" {
		row.fail(w, http.StatusConflict, errNameTaken, taken, nil)
		return
	}
	t := store.OwnerTransfer{NewOwner: to, By: p.UserID, Name: name, Message: "Transferred to a new owner"}
	if unlinked > 0 {
		t.Doc = &doc
	}
	a.viewerTeams(r.Context(), p)
	before := map[string]any{"owner": d.Owner}
	after := map[string]any{"owner": to, "by_admin": !owner, "unlinked": unlinked}
	if name != base {
		after["name"] = name
	}
	if unseen && !row.first(w, before, after) {
		return
	}
	stored, err := a.Admin.TransferOwner(r.Context(), d.Doc.Metadata.ID, t, a.Keep, checked(func(h store.Held) *refusal {
		if h.Owner != d.Owner || h.Cluster != cluster || h.Visibility != d.Visibility || h.EditAccess != d.EditAccess {
			return &refusal{http.StatusConflict, errVersionConflict, adminChanged, nil}
		}
		if h.Version != d.Doc.Metadata.Version {
			return &refusal{http.StatusConflict, errVersionConflict, adminChanged, nil}
		}
		if h.Provision != nil {
			return provisionedRefusal(p, h.Cluster, h.Provision)
		}
		// given to someone since it was read: what was private is not filled into what others read
		if unlinked > 0 && store.ReadByOthers(h.Visibility, h.Grants) {
			return &refusal{http.StatusConflict, errVersionConflict, adminChanged, nil}
		}
		// a lock holds a transfer that would write a new version
		if h.Locked && (unlinked > 0 || name != base) {
			return &refusal{http.StatusConflict, errLocked, lockedDetail, map[string]any{"locked": true}}
		}
		return nil
	}))
	var refused *refusal
	// a failure's row says whose it was too
	failed := func(status int, code, detail string) {
		row.store(before, after, code)
		row.fail(w, status, code, detail, after)
	}
	switch {
	case errors.As(err, &refused):
		failed(refused.status, refused.code, refused.detail)
	case errors.Is(err, store.ErrNameTaken):
		failed(http.StatusConflict, errNameTaken, taken)
	case errors.Is(err, store.ErrLibraryMissing), errors.Is(err, store.ErrLibraryVariableMissing):
		failed(http.StatusConflict, errLibraryMissing, libraryGoneDetail)
	case errors.Is(err, store.ErrNotFound):
		failed(http.StatusNotFound, errNotFound, "No dashboard has this id")
	case err != nil:
		row.store(before, after, err.Error())
		response.InternalError(w, r, err)
	default:
		if !unseen {
			row.store(before, after, "")
		}
		if unlinked > 0 {
			a.libraryLinkRows(r, p, d.Doc.Metadata.ID, cluster, linkMap(&d.Doc), linkMap(&stored.Doc))
			a.variableLinkRows(r, p, d.Doc.Metadata.ID, cluster, variableLinkMap(&d.Doc), variableLinkMap(&stored.Doc))
		}
		found := people[to]
		found.ID = to
		answer := transferAnswer{Owner: personEnvelope(found), Name: name, Unlinked: unlinked}
		if name != base {
			answer.RenamedFrom = base
		}
		// nothing of the document of one the administrator does not see
		if !unseen {
			answer.PrivatePanels = private
		}
		writeJSON(w, http.StatusOK, answer)
	}
}

// fillTooLarge is what a transfer would fill in past what a dashboard may hold; bytes is at least how much.
type fillTooLarge struct{ bytes int }

func (e *fillTooLarge) Error() string {
	return "the private library content is past what a dashboard may hold"
}

// ownPrivate looks at d's links to its owner's private library panels and variables. With unlink it answers the document
// with their content in place of the links, and how many; without, the document as it is and the keys of the panels so
// linked. It reads them as their owner does: whoever asks is answered none of it. The content is counted once for each
// link before any is filled in, and a *fillTooLarge past model.MaxStoredBytes: a few links of a large panel are a small
// document that filled in would take the service's memory.
func (a *API) ownPrivate(ctx context.Context, d store.Dashboard, unlink bool) (doc model.Dashboard, unlinked int, panels []string, err error) {
	doc = d.Doc
	bytes := 0
	count := func(n int) error {
		if bytes += n; bytes > model.MaxStoredBytes {
			return &fillTooLarge{bytes}
		}
		return nil
	}
	keys, ids := store.LibraryRefs(doc)
	if a.Library != nil && len(keys) > 0 {
		links := map[string]int{}
		for _, id := range ids {
			links[strings.ToLower(id)]++
		}
		// only what is filled in is decoded, one panel at a time
		found, err := a.Library.LibraryMany(ctx, ids, func(l *store.LibraryPanel, content []byte) error {
			if !unlink || l.Visibility == store.Shared || l.Owner != d.Owner {
				return nil
			}
			if err := store.DecodePanel(l, content); err != nil {
				return err
			}
			return count(panelBytes(l.Panel) * links[l.ID])
		})
		if err != nil {
			return doc, 0, nil, err
		}
		filled := map[string]model.Panel{}
		for k, v := range doc.Spec.Panels {
			filled[k] = v
		}
		for _, k := range keys {
			own := filled[k]
			l, ok := found[own.Library.ID]
			if !ok || l.Visibility == store.Shared || l.Owner != d.Owner {
				continue
			}
			if !unlink {
				panels = append(panels, k)
				continue
			}
			merged := l.Panel
			merged.Library, merged.Repeat, merged.Show = nil, own.Repeat, own.Show
			filled[k] = merged
			unlinked++
		}
		doc.Spec.Panels = filled
	}
	_, ids = store.LibraryVariableRefs(doc)
	if unlink && a.LibraryVariables != nil && len(ids) > 0 {
		found, err := a.LibraryVariables.LibraryVariableMany(ctx, ids)
		if err != nil {
			return doc, 0, nil, err
		}
		vars := slices.Clone(doc.Spec.Variables)
		for i, own := range vars {
			if own.Library == nil {
				continue
			}
			l, ok := found[own.Library.ID]
			if !ok || l.Visibility == store.Shared || l.Owner != d.Owner {
				continue
			}
			if err := count(len(definitionOf(l.Variable))); err != nil {
				return doc, 0, nil, err
			}
			vars[i] = filledVariable(own, l)
			vars[i].Library = nil
			unlinked++
		}
		doc.Spec.Variables = vars
	}
	return doc, unlinked, panels, nil
}

// accessNote is who did something to a dashboard and when.
type accessNote struct {
	By    personEnvelope `json:"by"`
	At    time.Time      `json:"at"`
	Until *time.Time     `json:"until,omitempty"`
	// NameUnread says the name could not be read, which is not a deleted user.
	NameUnread bool `json:"name_unread,omitempty"`
}

// noteAccesses fills what an answer tells of the administrators' accesses and of the transfer: the owner of those of the
// last store.RecentDays days, an administrator of their own that is live. A name that cannot be read is left empty.
func (a *API) noteAccesses(ctx context.Context, p auth.TokenPayload, d store.Dashboard, e *envelope) {
	if len(d.Recent) == 0 {
		return
	}
	now := time.Now()
	if d.Owner != p.UserID {
		if !manages(p, d.Doc.Metadata.Scope.Cluster) {
			return
		}
		for _, g := range d.Recent {
			if g.Origin == store.OriginAdmin && g.Principal == p.UserID && g.Live(now) {
				e.AdminAccessUntil = g.ExpiresAt
			}
		}
		return
	}
	var transferred *store.Grant
	ids := []string{}
	for _, g := range d.Recent {
		switch {
		case g.Origin == store.OriginAdmin && g.Principal != d.Owner:
			ids = append(ids, g.Principal)
		case g.Origin == store.OriginTransfer && g.Principal != d.Owner && (transferred == nil || g.CreatedAt.After(transferred.CreatedAt)):
			t := g
			transferred = &t
			ids = append(ids, g.CreatedBy)
		}
	}
	people, unread := map[string]store.Person{}, false
	if a.Grants != nil && len(ids) > 0 {
		if found, err := a.Grants.People(ctx, ids); err == nil {
			people = found
		} else {
			unread = true
		}
	}
	person := func(id string) personEnvelope {
		found := people[id]
		found.ID = id
		return personEnvelope(found)
	}
	for _, g := range d.Recent {
		// their own access from before the dashboard was theirs tells them nothing
		if g.Origin == store.OriginAdmin && g.Principal != d.Owner {
			e.AdminAccess = append(e.AdminAccess, accessNote{By: person(g.Principal), At: g.CreatedAt, Until: g.ExpiresAt, NameUnread: unread})
		}
	}
	if transferred != nil {
		e.TransferredBy = &accessNote{NameUnread: unread, By: person(transferred.CreatedBy), At: transferred.CreatedAt}
	}
}
