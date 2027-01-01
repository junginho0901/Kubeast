// Package api is the dashboards module's REST API under /api/v1/dashboards: the list, a dashboard, its scope alone, its
// versions and the document of each, its export as a Grafana dashboard, the check of a document and the preview of an
// import, which ask resource.dashboard.read, and create, update (the whole document, or a JSON Patch of it), delete,
// restore and the import of a Grafana dashboard, which ask resource.dashboard.write and each leave a
// dashboard.dashboard.* audit row, on success and on failure (docs/audit-log-plan.md §5-2). A dashboard is read and changed on the cluster of its scope; a
// private one is its owner's alone, and to anyone else it is not there. A grant limited to namespaces on that cluster
// reads its dashboards as a grant of the whole cluster does, the query pool holding their panels' reads to its
// namespaces, and changes, imports and exports none.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/pathparams"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The module's permission keys (auth-service's catalog, category Dashboards).
const (
	PermRead  = "resource.dashboard.read"
	PermWrite = "resource.dashboard.write"
)

// The audit actions (docs/audit-log-plan.md §5-2, dashboards-service).
const (
	ActionCreate  = "dashboard.dashboard.create"
	ActionUpdate  = "dashboard.dashboard.update"
	ActionDelete  = "dashboard.dashboard.delete"
	ActionRestore = "dashboard.dashboard.restore"
	ActionImport  = "dashboard.dashboard.import"
)

// The error codes of a failure row and their answers.
const (
	errPermission       = "permission"
	errNamespaceLimited = "namespace_limited"
	errInvalid          = "invalid"
	errNotFound         = "not_found"
	errVersionConflict  = "version_conflict"
	errNameTaken        = "name_taken"
	errLocked           = "dashboard_locked"
	errProvisioned      = "dashboard_provisioned"
)

// Lengths of what a person types (docs: a human-readable name up to 100 characters).
const (
	maxTitle   = 100
	maxFolder  = 100
	maxMessage = 255
)

// DefaultListLimit is how many dashboards a page of the list holds at most; the next page is ?after= its next.
const DefaultListLimit = 1000

// API answers the module's routes.
type API struct {
	Store store.Store
	// Library is the library panels' store; nil serves none (a library panel route is 404 and a link is refused).
	Library store.LibraryStore
	// LibraryVariables is the library variables' store; nil serves none.
	LibraryVariables store.LibraryVariableStore
	// Annotations is the hand-written annotations' store; nil serves none (an annotation route is 404).
	Annotations store.AnnotationStore
	// SavedViews is the saved views' store; nil serves none (a saved view route is 404 and a search finds none).
	SavedViews store.SavedViewStore
	// Marks is the personal stars and recent views' store; nil serves none (a star or recent route is 404, a list
	// ignores starred, stars_first and author's stars, and an open of a dashboard is not noted).
	Marks store.MarkStore
	// Trash is the deleted dashboards' store; nil serves none (the trash routes are 404). TrashKeepDays is how long a
	// deleted dashboard stays (modules.dashboards.trash.keepDays; below 1 is store.DefaultTrashKeepDays).
	Trash         store.TrashStore
	TrashKeepDays int
	// Teams reads a person's team and the teams there are, and writes a dashboard's teams; nil serves no team sharing
	// (visibility "team" is refused, and a dashboard that has it is its owner's alone).
	Teams store.TeamStore
	// Grants writes what a dashboard is given to people and teams; nil serves none (the routes are 404). The rows are read
	// with the dashboards whatever it is.
	Grants store.GrantStore
	// Folders is the folder permission lists' store; nil serves none (the routes are 404, and no list opens or closes).
	Folders store.FolderStore
	// Playlists is the playlists' store; nil serves none (a playlist route is 404).
	Playlists store.PlaylistStore
	// AIFeedback is the marks on the screen AI's answers; nil serves none (the mark route is 404).
	AIFeedback store.AIFeedbackStore
	// AIFeedbackKeepDays is how long a mark is kept (DefaultAIFeedbackKeepDays when below 1).
	AIFeedbackKeepDays int
	// Admin is the administrators' list and access and the change of owner (admin.go); nil serves none.
	Admin store.AdminStore
	// Audit takes the rows of the writes; the writes run behind audit.RequireWritable on the same store.
	Audit audit.Writer
	// GrafanaCom reads a dashboard of grafana.com by its number; nil is the import by number off: its routes are 404 and
	// a body's gnet_id an unknown field (grafanacom.go).
	GrafanaCom GrafanaCom
	// Temporary is the temporary dashboards' limits; nil serves none (a create naming expires_in_hours is refused, and
	// GET /temporary is 404).
	Temporary *Temporary
	Keep      store.Retention
	// Sources are the names of the sources of dashboard files this pod's settings hold: a row of another reads as one
	// whose file is gone.
	Sources []string
	// Provisioning is the scans of the dashboard files; nil while they are off.
	Provisioning Provisioning
	// NewID makes a dashboard's id (a UUID).
	NewID     func() string
	ListLimit int

	aiFeedbackPruned atomic.Int64
}

// textQueryValues refuses a read whose query values are not text PostgreSQL takes (a NUL, or bytes that are no UTF-8):
// the values go to the database, which would fail the request.
func textQueryValues(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			for name, values := range r.URL.Query() {
				for _, v := range values {
					if !utf8.ValidString(v) || strings.ContainsRune(v, 0) || !utf8.ValidString(name) {
						writeError(w, http.StatusBadRequest, "a query value must be UTF-8 text without U+0000")
						return
					}
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

// Routes registers the routes on r, the module's router under /api/v1/dashboards (behind the sign-in check). writable
// is audit.RequireWritable on the audit store: a write is refused with 503 while no row can be stored.
func (a *API) Routes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Group(func(r chi.Router) {
		r.Use(pathparams.Unescape)
		r.Use(withTeamMemo, withFolderMemo)
		r.Use(textQueryValues)
		r.Use(boundedValues)
		r.Get("/teams", a.teamsList) // always routed, so the route table sees it; 404 while team sharing is off
		a.libraryRoutes(r, writable)
		a.libraryVariableRoutes(r, writable)
		a.annotationRoutes(r, writable)
		a.grantRoutes(r, writable)
		a.adminRoutes(r, writable)
		a.folderRoutes(r, writable)
		a.savedViewRoutes(r, writable)
		a.starRoutes(r)
		a.trashRoutes(r, writable)
		a.templateRoutes(r)
		a.grafanaComRoutes(r, writable)
		a.playlistRoutes(r, writable)
		a.aiFeedbackRoutes(r, writable)
		a.temporaryRoutes(r)
		a.provisionRoutes(r, writable)
		r.Get("/", a.list)
		r.Get("/panels", a.panels)
		r.Post("/validate", a.validate)
		r.Get("/{id}", a.get)
		r.Get("/{id}/scope", a.scope)
		r.Get("/{id}/versions", a.versions)
		r.Get("/{id}/versions/{version}", a.version)
		r.Get("/{id}/export", a.export)
		r.Post("/import/preview", a.previewImport)
		r.With(writable).Post("/", a.create)
		r.With(writable).Post("/import", a.importGrafana)
		r.With(writable).Put("/{id}", a.update)
		r.With(writable).Patch("/{id}", a.patch)
		r.With(writable).Delete("/{id}", a.remove)
		r.With(writable).Post("/{id}/versions/{version}/restore", a.restore)
	})
}

// clusterKey is the permission matrix's entry a dashboard's scope asks: the cluster, or every cluster ("*") for a
// dashboard of the cluster the viewer picks.
func clusterKey(cluster string) string {
	if cluster == "" {
		return "*"
	}
	return cluster
}

// auditCluster is the row's cluster: empty for "*", which names no cluster.
func auditCluster(cluster string) string {
	if cluster == "*" {
		return ""
	}
	return cluster
}

func may(p auth.TokenPayload, perm, cluster string) bool {
	return p.HasPermissionForCluster(perm, clusterKey(cluster))
}

// limitedTo: the caller's grant on the cluster is limited to namespaces, an entry of the token's "ns" claim. Such a
// grant reads the cluster's dashboards as a grant of the whole cluster does (the query pool puts its namespaces into
// its panels' reads, and a document holds no series) and writes, imports and exports none; its reads leave out the
// Grafana JSON an imported dashboard came from (withoutRawSource).
func limitedTo(p auth.TokenPayload, cluster string) bool {
	_, ok := p.Namespaces[clusterKey(cluster)]
	return ok
}

// limitedToNone: the caller's grant on the cluster is limited to no namespace, an entry that names none. It reads no
// dashboard there: a scope with no namespace reads nothing, never everything. A token never carries one
// (auth.ParseNamespaces drops it), and a payload made otherwise is refused rather than read as the whole cluster.
func limitedToNone(p auth.TokenPayload, cluster string) bool {
	ns, ok := p.Namespaces[clusterKey(cluster)]
	return ok && len(ns) == 0
}

// noNamespaceDetail is the refusal of a read by a grant limited to no namespace on cluster.
func noNamespaceDetail(cluster string) string {
	return fmt.Sprintf("Your grant on %s is limited to no namespace: such a grant reads no dashboard", describeCluster(cluster))
}

// holdsAnywhere: perm on some cluster, or on every one.
func holdsAnywhere(p auth.TokenPayload, perm string) bool {
	for cluster := range p.Perms {
		if p.HasPermissionForCluster(perm, cluster) {
			return true
		}
	}
	return false
}

// envelope is a dashboard as the API answers it: the document and what it does not hold.
type envelope struct {
	Dashboard  model.Dashboard `json:"dashboard"`
	Visibility string          `json:"visibility"`
	Teams      []store.TeamRef `json:"teams,omitempty"`
	Owner      string          `json:"owner_user_id"`
	// EditAccess is "inherit" or "owner" (view only for others); CanEdit is whether the caller's permissions let them
	// change the dashboard.
	EditAccess string `json:"edit_access"`
	CanEdit    bool   `json:"can_edit"`
	// CanManage is whether the caller may give others the dashboard; OthersRead whether anyone besides its owner is given
	// to read it (it is not private, or it was given to someone).
	CanManage  bool      `json:"can_manage"`
	OthersRead bool      `json:"others_read"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
	// ExpiresAt is when a temporary dashboard ends; the key is left out for any other.
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	// Provisioned is set for a dashboard kept from files; the key is left out for any other.
	Provisioned *provisionedMark `json:"provisioned,omitempty"`
	// HiddenFromOthers says, to those who give it, that others do not see it until its owner shares it again.
	HiddenFromOthers bool `json:"hidden_from_others,omitempty"`
	// AdminAccessUntil says, to an administrator who opened it, when their access ends.
	AdminAccessUntil *time.Time `json:"admin_access_until,omitempty"`
	// AdminAccess and TransferredBy tell its owner who opened it as an administrator and who made them its owner, of
	// the last store.RecentDays days.
	AdminAccess   []accessNote `json:"admin_access,omitempty"`
	TransferredBy *accessNote  `json:"transferred_by,omitempty"`
}

func (a *API) envelopeOf(ctx context.Context, p auth.TokenPayload, d store.Dashboard) envelope {
	e := envelope{Dashboard: d.Doc, Visibility: d.Visibility, Teams: d.Teams, Owner: d.Owner, EditAccess: d.EditAccess,
		CanEdit: a.canEdit(ctx, p, dashboardFacts(d)), CanManage: a.canManage(ctx, p, dashboardFacts(d)),
		OthersRead: store.ReadByOthers(d.Visibility, d.Grants), CreatedAt: d.CreatedAt, UpdatedAt: d.UpdatedAt, ExpiresAt: d.ExpiresAt,
		Provisioned: a.provisionedOf(d.Provision), HiddenFromOthers: a.hiddenFromOthers(ctx, p, d)}
	a.noteAccesses(ctx, p, d, &e)
	return e
}

// summary is a dashboard in the list.
type summary struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Title      string          `json:"title"`
	Folder     string          `json:"folder"`
	Tags       []string        `json:"tags"`
	Scope      model.Scope     `json:"scope"`
	Visibility string          `json:"visibility"`
	Teams      []store.TeamRef `json:"teams,omitempty"`
	Owner      string          `json:"owner_user_id"`
	EditAccess string          `json:"edit_access"`
	CanEdit    bool            `json:"can_edit"`
	Version    int             `json:"version"`
	UpdatedAt  time.Time       `json:"updated_at"`
	// Given says whether the caller or a team of theirs was given it (givenTo); the list alone answers it.
	Given *bool `json:"given,omitempty"`
	// Description is the start of the dashboard's description (at most store.SummaryDescriptionMax characters), for a list that shows one line of it.
	Description string `json:"description,omitempty"`
	// Starred is the viewer's mark, told by a list that asked for the viewer's stars alone.
	Starred bool `json:"starred,omitempty"`
	// ExpiresAt is when a temporary dashboard ends; the key is left out for any other.
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	// Provisioned is set for a dashboard kept from files; the key is left out for any other.
	Provisioned *provisionedMark `json:"provisioned,omitempty"`
}

// shortDescription is a description cut to what a list row holds, on a character boundary.
func shortDescription(s string) string {
	if utf8.RuneCountInString(s) <= store.SummaryDescriptionMax {
		return s
	}
	return string([]rune(s)[:store.SummaryDescriptionMax])
}

// facts is what an audit row holds of a dashboard: no text of its panels or queries.
func facts(doc model.Dashboard, visibility, editAccess string) map[string]any {
	return map[string]any{
		"edit_access": editAccess,
		"name":        doc.Metadata.Name, "title": doc.Metadata.Title, "folder": doc.Metadata.Folder,
		"scope": doc.Metadata.Scope, "visibility": visibility, "version": doc.Metadata.Version,
		"panels": len(doc.Spec.Panels),
	}
}

// write is one write's audit row, filled as the handler learns its target.
type write struct {
	a       *API
	r       *http.Request
	rec     audit.Record
	written bool
}

func (a *API) begin(r *http.Request, p auth.TokenPayload, action string) *write {
	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceDashboards
	rec.Action = action
	rec.ActorUserID = p.UserID
	rec.ActorEmail = p.Email
	rec.TargetType = "dashboard"
	return &write{a: a, r: r, rec: rec}
}

func (w *write) target(id, cluster string) {
	w.rec.TargetID = id
	w.rec.Cluster = auditCluster(cluster)
}

func payload(v any) json.RawMessage {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return audit.MaskSensitive(b)
}

func (w *write) store(before, after any, code string) {
	if w.written {
		return
	}
	w.written = true
	w.rec.Before, w.rec.After = payload(before), payload(after)
	if code != "" {
		w.rec.Result, w.rec.Error = audit.ResultFailure, code
	} else {
		w.rec.Result = audit.ResultSuccess
	}
	if _, err := w.a.Audit.Write(w.r.Context(), w.rec); err != nil {
		slog.ErrorContext(w.r.Context(), "dashboards: audit row not stored", "action", w.rec.Action, "error", err)
	}
}

// answerNameTaken answers a save that names what another has; a write not answered through fail says the code too.
func answerNameTaken(rw http.ResponseWriter, detail string) {
	writeJSON(rw, http.StatusConflict, map[string]string{"detail": detail, "code": errNameTaken})
}

// fail answers the failure and stores its row.
func (w *write) fail(rw http.ResponseWriter, status int, code, detail string, after any) {
	w.store(nil, after, code)
	if status == http.StatusConflict || code == errViewOnly || code == errFolder || code == errWidens || code == errOwnerOnly {
		// a screen tells the refusals of one status apart by the code
		writeJSON(rw, status, map[string]string{"detail": detail, "code": code})
		return
	}
	writeError(rw, status, detail)
}

func (w *write) invalid(rw http.ResponseWriter, problems []model.Problem) {
	w.store(nil, map[string]any{"problems": len(problems)}, errInvalid)
	writeJSON(rw, http.StatusBadRequest, map[string]any{"detail": "The dashboard is not valid", "problems": problems})
}

func (w *write) refuse(rw http.ResponseWriter, p auth.TokenPayload, perm, cluster string) bool {
	if e := refusalOf(p, perm, cluster); e != nil {
		w.fail(rw, e.status, e.code, e.detail, e.after)
		return true
	}
	return false
}

// refusalOf is the refusal of perm on cluster to p, a write's: not held there, or held by a grant limited to
// namespaces, which changes no dashboard; nil when p may.
func refusalOf(p auth.TokenPayload, perm, cluster string) *refusal {
	if !may(p, perm, cluster) {
		return &refusal{http.StatusForbidden, errPermission, fmt.Sprintf("You do not hold %s on %s", perm, describeCluster(cluster)),
			map[string]any{"permission": perm, "cluster": cluster}}
	}
	if limitedTo(p, cluster) {
		return &refusal{http.StatusForbidden, errNamespaceLimited,
			fmt.Sprintf("Your grant on %s is limited to namespaces: such a grant changes no dashboard", describeCluster(cluster)), nil}
	}
	return nil
}

// storedRefusalOf is refusalOf for a dashboard that is stored: a person who holds neither write nor read on its cluster
// is told what a read tells them (404, naming no cluster: that one is not theirs to learn), the audit row keeping the
// cluster; one who reads it but may not write is refused as refusalOf refuses.
func storedRefusalOf(p auth.TokenPayload, cluster string) *refusal {
	if !may(p, PermWrite, cluster) && !may(p, PermRead, cluster) {
		return &refusal{http.StatusNotFound, errNotFound, "No dashboard has this id", map[string]any{"permission": PermWrite, "cluster": cluster}}
	}
	return refusalOf(p, PermWrite, cluster)
}

// stillWritable is a write's check of the row it holds (store.Check): the dashboard is still one p sees (404 as for
// none), one p may write on its cluster, and one its edit_access lets p change, whatever the read before the write said.
func (a *API) stillWritable(ctx context.Context, p auth.TokenPayload, h store.Held) *refusal {
	level := a.levelOf(ctx, p, heldFacts(h))
	if level == levelNone {
		return &refusal{http.StatusNotFound, errNotFound, "No dashboard has this id", nil}
	}
	if e := storedRefusalOf(p, h.Cluster); e != nil {
		return e
	}
	if level < levelEdit {
		return viewOnlyRefusal(h.EditAccess, h.Cluster)
	}
	return nil
}

// lockedDetail is what a write to a locked dashboard is told.
const lockedDetail = "The dashboard is locked against changes (editable: false). Unlock it first; unlocking changes nothing else in the same save"

// lockRefusal is a write's check of the lock on the row it holds: a locked dashboard takes no write but one that only
// unlocks it (409 dashboard_locked). visibility, teams and editAccess are those the save would leave; unlocking changes
// none of them either. It is a guard against a change by mistake, not a permission: whoever may write the dashboard may unlock it.
func lockRefusal(h store.Held, doc *model.Dashboard, visibility string, teams []int, editAccess string) *refusal {
	if !h.Locked {
		return nil
	}
	if doc != nil && h.Current != nil && !doc.Locked() && model.SameButLock(*doc, *h.Current) && visibility == h.Visibility && editAccess == h.EditAccess &&
		(visibility != store.Team || sameTeams(teams, store.TeamIDs(h.Teams))) {
		return nil
	}
	return &refusal{http.StatusConflict, errLocked, lockedDetail, map[string]any{"locked": true}}
}

// checked is check as a store.Check: a refusal is its error, nil none.
func checked(check func(store.Held) *refusal) store.Check {
	return func(h store.Held) error {
		if e := check(h); e != nil {
			return e
		}
		return nil
	}
}

func describeCluster(cluster string) string {
	if cluster == "*" || cluster == "" {
		return "every cluster"
	}
	return "cluster " + cluster
}

func notFound(w http.ResponseWriter) {
	writeError(w, http.StatusNotFound, "No dashboard has this id")
}

// The shapes of the routes' path parameters: a dashboard's id is a UUID (NewID), a version a number. A parameter of
// another shape is refused before anything reads it, so no client may count on its escaping to keep a value to the
// one segment (a gateway decodes %2F and resolves dots before it picks a location).
var (
	idShape      = regexp.MustCompile(`^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$`)
	versionShape = regexp.MustCompile(`^[0-9]{1,9}$`)
)

const otherNameTaken = "Another dashboard of its owner in that folder has this name"

const badIDDetail = "The id is not a dashboard's id: a UUID"

// decode reads a JSON body into v, refusing fields v does not have: a document's unknown fields would otherwise be
// dropped without a word.
func decode(r *http.Request, v any) error {
	return jsonbody.Decode(r.Body, v)
}

// problemsOf is the model's check of doc and the lengths of what a person types.
func problemsOf(doc *model.Dashboard, message string) []model.Problem {
	return problemsOfSaved(doc, message, nil)
}

// problemsOfSaved is problemsOf for a save of the stored dashboard prev (an edit or a patch), which is refused only
// what it adds to the tags and variable names the stored one already has (model.ValidateSaved).
func problemsOfSaved(doc *model.Dashboard, message string, prev *model.Dashboard) []model.Problem {
	problems := model.ValidateSaved(doc, prev)
	if utf8.RuneCountInString(doc.Metadata.Title) > maxTitle {
		problems = append(problems, model.Problem{Path: "metadata.title", Message: fmt.Sprintf("must be at most %d characters", maxTitle)})
	}
	if utf8.RuneCountInString(doc.Metadata.Folder) > maxFolder {
		problems = append(problems, model.Problem{Path: "metadata.folder", Message: fmt.Sprintf("must be at most %d characters", maxFolder)})
	}
	problems = append(problems, messageProblems(message)...)
	return problems
}

// messageProblems is the check of a version's message: its length, and no U+0000, which the version row's text
// cannot hold.
func messageProblems(message string) []model.Problem {
	var problems []model.Problem
	if utf8.RuneCountInString(message) > maxMessage {
		problems = append(problems, model.Problem{Path: "message", Message: fmt.Sprintf("must be at most %d characters", maxMessage)})
	}
	if strings.ContainsRune(message, 0) {
		problems = append(problems, model.Problem{Path: "message", Message: model.NulMessage})
	}
	return problems
}

// storedFits says whether doc fits what a stored dashboard may hold (model.MaxStoredBytes); otherwise it answers 413
// with the size and the cap, as a body past its cap is answered, and stores the failure row.
func (w *write) storedFits(rw http.ResponseWriter, r *http.Request, doc *model.Dashboard) bool {
	// a number out of range that was stored before bodies were checked comes back through a restore
	var number string
	var bad bool
	// an encoding that fails is met by StoredSize below
	_ = model.Encoded(doc, func(data []byte) { number, bad = model.NumberPastRange(data) })
	if bad {
		w.invalid(rw, []model.Problem{{Path: "", Message: numberPastRange{number}.Error()}})
		return false
	}
	size, err := model.StoredSize(doc)
	if err != nil {
		w.store(nil, nil, err.Error())
		response.InternalError(rw, r, err)
		return false
	}
	if size > model.MaxStoredBytes {
		w.tooLarge(rw, size, model.MaxStoredBytes, fmt.Sprintf("The dashboard is %d bytes as stored JSON, past the %d bytes (4 MiB) a dashboard may hold", size, model.MaxStoredBytes))
		return false
	}
	return true
}

// savedAs is d as a save sends it back once the store has made it: with an id and version 1.
func savedAs(d model.Dashboard) *model.Dashboard {
	d.Metadata.ID, d.Metadata.Version = "00000000-0000-4000-8000-000000000000", 1
	return &d
}

// specFits says whether the document a create or an update sends fits what a save may send (model.MaxSpecBytes), so
// the editor can send it back; otherwise it answers 413 with the size and the cap and stores the failure row.
func (w *write) specFits(rw http.ResponseWriter, r *http.Request, doc *model.Dashboard) bool {
	size, err := model.SpecSize(doc)
	if err != nil {
		w.store(nil, nil, err.Error())
		response.InternalError(rw, r, err)
		return false
	}
	if size > model.MaxSpecBytes {
		w.tooLarge(rw, size, model.MaxSpecBytes, fmt.Sprintf("The dashboard is %d bytes as JSON, past the %d bytes a save may send", size, model.MaxSpecBytes))
		return false
	}
	return true
}

// tooLarge answers a dashboard past a cap (413) and stores its row: invalid, with the bytes and the cap.
func (w *write) tooLarge(rw http.ResponseWriter, size, limit int, detail string) {
	w.fail(rw, http.StatusRequestEntityTooLarge, errInvalid, detail, map[string]any{"bytes": size, "limit_bytes": limit})
}

// bodyProblem answers a body that could not be read as one: 413 past the cap, else a problem at its root.
func (w *write) bodyProblem(rw http.ResponseWriter, err error) {
	if limits.TooLarge(err) {
		w.fail(rw, http.StatusRequestEntityTooLarge, errInvalid, bodyTooLargeDetail(err, limits.DefaultMaxBody), nil)
		return
	}
	w.invalid(rw, []model.Problem{{Path: "", Message: "is not a JSON body of this route: " + err.Error()}})
}

func (a *API) list(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	limit := a.ListLimit
	if limit <= 0 {
		limit = DefaultListLimit
	}
	qv := r.URL.Query()
	// a caller that shows a few rows asks for that many; past the list's own limit is that limit
	if raw := qv.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "limit must be a whole number above 0")
			return
		}
		limit = min(n, limit)
	}
	q := search.Query{Text: qv.Get("q"), Tags: qv["tag"], Folders: qv["folder"], Metrics: qv["metric"]}
	lq := store.ListQuery{Viewer: p.UserID, Clusters: readableClusters(p), Search: q, Limit: limit, After: qv.Get("after"),
		Author: qv.Get("author"), ByTeam: a.Teams != nil, Manage: clustersHolding(p, PermManage)}
	if a.Marks != nil {
		lq.Starred, lq.StarsFirst = flag(qv.Get("starred")), flag(qv.Get("stars_first"))
	}
	// the Grafana uid an imported dashboard came from (a link /d/<uid> names it): found through the same visibility rules
	// as any list, so a dashboard the caller may not see answers as no dashboard
	if lq.UID = qv.Get("uid"); lq.UID != "" {
		if utf8.RuneCountInString(lq.UID) > maxUID || strings.ContainsRune(lq.UID, 0) {
			writeError(w, http.StatusBadRequest, "uid is not a Grafana dashboard uid")
			return
		}
		lq.StarsFirst = false
	}
	if utf8.RuneCountInString(lq.Author) > maxAuthor {
		writeError(w, http.StatusBadRequest, "author is longer than a user id")
		return
	}
	rows, next, answered, err := a.listWithoutFolders(r.Context(), p, lq)
	if !answered {
		if lq.FolderHidden, lq.FolderOpen, err = a.folderTexts(r.Context(), p, levelView, false); err != nil {
			response.InternalError(w, r, err)
			return
		}
		rows, next, err = a.Store.List(r.Context(), lq)
	}
	if errors.Is(err, store.ErrBadCursor) {
		writeError(w, http.StatusBadRequest, "after is not a next a list answered")
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := []summary{}
	holds := map[string]clusterHold{}
	for _, d := range rows {
		on, ok := holds[d.Scope.Cluster]
		if !ok {
			on = holdOn(p, d.Scope.Cluster)
			holds[d.Scope.Cluster] = on
		}
		facts := summaryFacts(d)
		l := a.levelOf(r.Context(), p, facts)
		if l == levelNone || !on.read {
			continue // the store's filter is the rule's; this is the rule itself (mayList)
		}
		tags := d.Tags
		if tags == nil {
			tags = []string{}
		}
		named := a.givenTo(r.Context(), p, facts)
		items = append(items, summary{Given: &named, ID: d.ID, Name: d.Name, Title: d.Title, Folder: d.Folder, Tags: tags, Scope: d.Scope,
			Visibility: d.Visibility, Teams: d.Teams, Owner: d.Owner, EditAccess: d.EditAccess, CanEdit: l >= levelEdit && on.write, Version: d.Version, UpdatedAt: d.UpdatedAt, Starred: d.Starred, ExpiresAt: d.ExpiresAt, Description: shortDescription(d.Description), Provisioned: a.provisionedOf(d.Provision)})
	}
	answer := map[string]any{"items": items, "total": len(items), "more": next != ""}
	// no folder has a list, which the request already knows: GET /folders would answer the same, and is not asked
	if a.Folders != nil && a.Grants != nil {
		if lists, ok := a.folderLists(r.Context(), p); ok && len(lists) == 0 {
			answer["folders"] = []folderSummary{}
		}
	}
	if teamsUnread(r.Context()) {
		answer["teams_unread"] = true
	}
	if next != "" {
		answer["next"] = next
	}
	if v := qv.Get("saved"); v == "1" || v == "true" {
		hits, err := a.savedHits(r, p, q)
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		answer["saved_views"] = hits
	}
	if flag(qv.Get("library")) {
		hits, err := a.libraryHits(r, p, q)
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		answer["library_panels"] = hits
		variables, err := a.libraryVariableHits(r, p, q)
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		if len(variables) > 0 {
			answer["library_variables"] = variables
		}
	}
	writeJSON(w, http.StatusOK, answer)
}

// readableClusters is the clusters whose dashboards p may read, as mayList decides it for one: read there, by an
// entry of that cluster or of every cluster ("*"), and a grant there that is not limited to no namespace (one limited
// to namespaces reads as the whole cluster's). A dashboard's cluster "" is read as "*", so the lists name both.
func readableClusters(p auth.TokenPayload) store.Clusters {
	var c store.Clusters
	add := func(list *[]string, key string) {
		*list = append(*list, key)
		if key == "*" {
			*list = append(*list, "")
		}
	}
	if auth.MatchAny(p.Perms["*"], PermRead) {
		c.Every = true
		for key, ns := range p.Namespaces {
			if key != "" && len(ns) == 0 {
				add(&c.Except, key)
			}
		}
	} else {
		for key, perms := range p.Perms {
			if key != "*" && key != "" && auth.MatchAny(perms, PermRead) && !limitedToNone(p, key) {
				add(&c.Only, key)
			}
		}
	}
	slices.Sort(c.Except)
	slices.Sort(c.Only)
	return c
}

// clusterHold is what p holds on one cluster, the same for each of a list's rows there: read is the cluster's part of
// mayList, write that of canEdit.
type clusterHold struct{ read, write bool }

func holdOn(p auth.TokenPayload, cluster string) clusterHold {
	read := may(p, PermRead, cluster) && !limitedToNone(p, cluster)
	return clusterHold{read: read, write: read && refusalOf(p, PermWrite, cluster) == nil}
}

// mayList says whether p may read a row of the list: shared, theirs or shared with their team, read on its cluster and a
// grant there that is not limited to no namespace.
func (a *API) mayList(ctx context.Context, p auth.TokenPayload, d store.Summary) bool {
	c := d.Scope.Cluster
	return a.seen(ctx, p, summaryFacts(d)) && may(p, PermRead, c) && !limitedToNone(p, c)
}

// readOne is the dashboard of the route's id for a read (a dashboard, its versions and the document of each, its
// export): 400 for an id that is no UUID, 404 when there is none or it is another's private one, 403 without read on
// its cluster or for a grant there limited to no namespace. A grant limited to namespaces reads it as the whole
// cluster's does.
func (a *API) readOne(w http.ResponseWriter, r *http.Request, p auth.TokenPayload) (store.Dashboard, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, badIDDetail)
		return store.Dashboard{}, false
	}
	d, err := a.Store.Get(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return store.Dashboard{}, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return store.Dashboard{}, false
	}
	if d.NoFolderLists {
		noFolderLists(r.Context(), p)
	}
	if refusedRead(w, p, a.seen(r.Context(), p, dashboardFacts(d)), d.Doc.Metadata.Scope.Cluster) {
		return store.Dashboard{}, false
	}
	return d, true
}

// refusedRead answers a read's refusal of a dashboard of cluster, and says whether it did: 404 when p does not see it
// (another's private one) or without read on its cluster (the same answer, naming no cluster: that one is not the
// reader's to learn), 403 for a grant there limited to no namespace.
func refusedRead(w http.ResponseWriter, p auth.TokenPayload, seen bool, c string) bool {
	switch {
	case !seen, !may(p, PermRead, c):
		notFound(w)
	case limitedToNone(p, c):
		writeError(w, http.StatusForbidden, noNamespaceDetail(c))
	default:
		return false
	}
	return true
}

// scope is a dashboard's scope alone (GET /{id}/scope), read from its metadata without its document and refused as
// readOne refuses the dashboard: k8s-service's query pool asks it, with the person's token, whether a log read is made
// for a dashboard the person may read (query_pool_dashboards.go). A lookup, with no audit row.
func (a *API) scope(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, badIDDetail)
		return
	}
	s, err := a.Store.Head(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if s.NoFolderLists {
		noFolderLists(r.Context(), p)
	}
	if refusedRead(w, p, a.seen(r.Context(), p, summaryFacts(s)), s.Scope.Cluster) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": s.ID, "scope": s.Scope})
}

func (a *API) get(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if d, ok := a.readOne(w, r, p); ok {
		if flag(r.URL.Query().Get("opened")) {
			a.noteOpened(r, p, d.Doc.Metadata.ID) // only the screen asks as an open: the AI's and MCP's reads are not "recently viewed"
		}
		doc, ok := a.resolved(w, r, d.Doc)
		if !ok {
			return
		}
		d.Doc = withoutRawSource(p, doc, d.Doc.Metadata.Scope.Cluster)
		if shaped, asked, ok := a.part(w, r, d); !ok {
			return
		} else if asked {
			writeJSON(w, http.StatusOK, shaped)
			return
		}
		writeJSON(w, http.StatusOK, a.envelopeOf(r.Context(), p, d))
	}
}

// withoutRawSource is doc for p: without source.raw, the Grafana JSON an imported dashboard came from, when p's grant on
// one of clusters is limited to namespaces, as the export (the same Grafana JSON written again) is refused to such a
// grant: a copy would run in a Grafana without the query pool's namespaces. The source's kind, schema version and uid
// stay. doc's source is copied, never changed.
func withoutRawSource(p auth.TokenPayload, doc model.Dashboard, clusters ...string) model.Dashboard {
	if doc.Source == nil || len(doc.Source.Raw) == 0 || !slices.ContainsFunc(clusters, func(c string) bool { return limitedTo(p, c) }) {
		return doc
	}
	source := *doc.Source
	source.Raw = nil
	doc.Source = &source
	return doc
}

// readsVersionOf says whether p may read a kept version whose document was of cluster: read there and a grant there
// that is not limited to no namespace, as readOne decides for the dashboard's own cluster.
func readsVersionOf(p auth.TokenPayload, cluster string) bool {
	return may(p, PermRead, cluster) && !limitedToNone(p, cluster)
}

// versions is the kept versions of the dashboard, the newest first. A version saved while the dashboard was of a
// cluster p may not read (it was moved since) is left out whole, with no author, message or time of it, and the
// answer says nothing of how many were left out.
func (a *API) versions(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	d, ok := a.readOne(w, r, p)
	if !ok {
		return
	}
	vs, err := a.Store.Versions(r.Context(), d.Doc.Metadata.ID)
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	named := r.URL.Query().Get("with_cluster") == "1"
	read := make([]store.Version, 0, len(vs))
	for _, v := range vs {
		if readsVersionOf(p, v.Cluster) {
			if named {
				v.Cluster = clusterKey(v.Cluster)
			} else {
				v.Cluster = ""
			}
			read = append(read, v)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": read})
}

// version is the document a kept version of the dashboard saved, with its id and that version number (the history
// screen shows it beside the current one): a read, like the versions. A version saved while the dashboard was of
// another cluster (it was moved since) holds what was made for that cluster, so it is read only by a person who may
// read a dashboard of that cluster too, as readOne decides for the dashboard's own (403 otherwise, naming no cluster:
// that one is not the reader's to learn); the versions list leaves it out for anyone else.
func (a *API) version(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	d, ok := a.readOne(w, r, p)
	if !ok {
		return
	}
	raw := chi.URLParam(r, "version")
	v, err := strconv.Atoi(raw)
	if !versionShape.MatchString(raw) || err != nil || v < 1 {
		writeError(w, http.StatusBadRequest, "The version is not a version number")
		return
	}
	doc, err := a.Store.VersionDocument(r.Context(), d.Doc.Metadata.ID, v)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, fmt.Sprintf("The dashboard keeps no version %d", v))
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if !readsVersionOf(p, doc.Metadata.Scope.Cluster) {
		writeError(w, http.StatusForbidden, fmt.Sprintf("Version %d of this dashboard was of a cluster whose dashboards you do not read", v))
		return
	}
	doc.Metadata.ID, doc.Metadata.Version = d.Doc.Metadata.ID, v
	doc, ok = a.resolvedAt(w, r, doc, &d.Doc)
	if !ok {
		return
	}
	doc = withoutRawSource(p, doc, d.Doc.Metadata.Scope.Cluster, doc.Metadata.Scope.Cluster)
	writeJSON(w, http.StatusOK, map[string]any{"version": v, "dashboard": doc})
}

// validate checks a document as a save would, without saving it (the editor and the AI builder ask it).
func (a *API) validate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	var doc model.Dashboard
	if err := decode(r, &doc); err != nil {
		if limits.TooLarge(err) {
			writeError(w, http.StatusRequestEntityTooLarge, bodyTooLargeDetail(err, limits.DefaultMaxBody))
			return
		}
		if errors.As(err, &numberPastRange{}) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"valid": false, "problems": []model.Problem{{Path: "", Message: "is not a dashboard document: " + err.Error()}}})
		return
	}
	// a document that names a stored dashboard the person reads is judged as its save would be (an old one over the
	// tag or variable-name limits is refused only what it adds); any other is checked whole
	var prev *model.Dashboard
	var stored *store.Dashboard
	// ?visibility= is what the save would give; without it the stored one's, private for a new document
	visibility := r.URL.Query().Get("visibility")
	if id := doc.Metadata.ID; idShape.MatchString(id) {
		if d, err := a.Store.Get(r.Context(), id); err == nil && a.seen(r.Context(), p, dashboardFacts(d)) && may(p, PermRead, d.Doc.Metadata.Scope.Cluster) && !limitedToNone(p, d.Doc.Metadata.Scope.Cluster) {
			prev, stored = &d.Doc, &d
			if visibility == "" {
				visibility = d.Visibility
			}
		}
	}
	problems := problemsOfSaved(&doc, "", prev)
	if problems == nil {
		problems = []model.Problem{}
	}
	refusals, ok := a.folderRefusals(r.Context(), p, stored, &doc, visibility)
	if !ok {
		writeError(w, http.StatusInternalServerError, foldersUnreadDetail)
		return
	}
	answer := map[string]any{"valid": len(problems) == 0, "problems": problems, "refusals": refusals}
	if place := a.savePlace(r.Context(), p, refusals, doc.Metadata.Folder, visibility); place != nil {
		answer["place"] = place
	}
	writeJSON(w, http.StatusOK, answer)
}

// saveBody is what a create or an update sends.
type saveBody struct {
	Dashboard  model.Dashboard `json:"dashboard"`
	Visibility string          `json:"visibility,omitempty"`
	// Teams names, by ID (organizations.id), the teams a dashboard of visibility "team" is shared with; an update that
	// leaves it out keeps them.
	Teams []int `json:"teams,omitempty"`
	// EditAccess is "inherit" or "owner" (view only for others); an update that leaves it out keeps it.
	EditAccess *string `json:"edit_access,omitempty"`
	Message    string  `json:"message,omitempty"`
}

// editAccessProblems is the check of a body's edit_access.
func editAccessProblems(v *string) []model.Problem {
	if v == nil || *v == store.EditInherit || *v == store.EditOwner {
		return nil
	}
	return []model.Problem{{Path: "edit_access", Message: `must be "inherit" or "owner"`}}
}

// updateBody is saveBody and the owner's yes to showing the dashboard to more people than see it now.
type updateBody struct {
	saveBody
	ConfirmWiden bool `json:"confirm_widen,omitempty"`
}

// createBody is saveBody and, for a dashboard made as temporary, the hours it lasts (an update takes no such field).
type createBody struct {
	saveBody
	ExpiresInHours *int `json:"expires_in_hours,omitempty"`
}

func (a *API) create(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionCreate)
	if !holdsAnywhere(p, PermWrite) {
		row.fail(w, http.StatusForbidden, errPermission, "You do not hold "+PermWrite+" on any cluster", map[string]any{"permission": PermWrite})
		return
	}
	var asked createBody
	if err := decode(r, &asked); err != nil {
		row.bodyProblem(w, err)
		return
	}
	body := asked.saveBody
	doc := body.Dashboard
	cluster := doc.Metadata.Scope.Cluster
	row.target("", cluster)
	if !row.specFits(w, r, savedAs(doc)) || !row.storedFits(w, r, &doc) {
		return
	}
	visibility := body.Visibility
	if visibility == "" {
		visibility = store.Private
	}
	problems := problemsOf(&doc, body.Message)
	if visibility != store.Private && visibility != store.Shared && !(visibility == store.Team && a.Teams != nil) {
		problems = append(problems, model.Problem{Path: "visibility", Message: visibilityChoices(a.Teams != nil)})
	} else {
		problems = append(problems, a.teamProblems(r.Context(), visibility, body.Teams)...)
	}
	expires, expiryProblems := a.expiry(asked.ExpiresInHours)
	problems = append(problems, expiryProblems...)
	problems = append(problems, editAccessProblems(body.EditAccess)...)
	editAccess := store.EditInherit
	if body.EditAccess != nil {
		editAccess = *body.EditAccess
	}
	if len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	if row.refuse(w, p, PermWrite, cluster) {
		return
	}
	doc, panelValues, linkProblems, err := a.linkLibrary(r.Context(), p, doc, nil, false)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(linkProblems) > 0 {
		row.invalid(w, linkProblems)
		return
	}
	linked, linkProblems, err := a.linkVariables(r.Context(), p, doc, nil, visibility, p.UserID, false, panelValues)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(linkProblems) > 0 {
		row.invalid(w, linkProblems)
		return
	}
	doc = linked.stored
	reach, err := a.reachProblems(r.Context(), p, &linked.filled, visibility, nil)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(reach) > 0 {
		row.invalid(w, reach)
		return
	}
	doc.Metadata.ID = a.NewID()
	doc.Metadata.Version = 1
	row.target(doc.Metadata.ID, cluster)
	stored, err := a.Store.Create(r.Context(), store.Dashboard{Doc: doc, Owner: p.UserID, Visibility: visibility, Teams: teamRefs(teamsFor(visibility, body.Teams)), EditAccess: editAccess, ExpiresAt: expires,
		CheckPlace: a.checkPlace(r.Context(), p, doc.Metadata.Folder, cluster)}, body.Message, a.Keep)
	var placed *refusal
	switch {
	case errors.As(err, &placed):
		row.fail(w, placed.status, placed.code, placed.detail, placed.after)
	case errors.Is(err, store.ErrNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, nameTakenDetail(doc), nil)
	case errors.Is(err, store.ErrLibraryMissing):
		row.fail(w, http.StatusBadRequest, errInvalid, libraryGoneDetail, nil)
	case errors.Is(err, store.ErrLibraryVariableMissing):
		row.fail(w, http.StatusBadRequest, errInvalid, variableGoneDetail, nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		after := facts(stored.Doc, stored.Visibility, stored.EditAccess)
		if stored.Visibility == store.Team {
			after["teams"] = teamNamesOf(stored.Teams)
		}
		if stored.Doc.Source != nil {
			after["source_kind"] = stored.Doc.Source.Kind
		}
		if stored.ExpiresAt != nil {
			after["temporary"] = true
			after["expires_at"] = stored.ExpiresAt.UTC().Format(time.RFC3339)
		}
		row.store(nil, after, "")
		a.libraryLinkRows(r, p, stored.Doc.Metadata.ID, stored.Doc.Metadata.Scope.Cluster, nil, linkMap(&stored.Doc))
		a.variableLinkRows(r, p, stored.Doc.Metadata.ID, stored.Doc.Metadata.Scope.Cluster, nil, variableLinkMap(&stored.Doc))
		if shown, ok := a.resolved(w, r, stored.Doc); ok {
			stored.Doc = shown
			writeJSON(w, http.StatusCreated, a.envelopeOf(r.Context(), p, stored))
		}
	}
}

// nameTakenDetail: a name is unique among its owner's dashboards of a folder alone, so a name taken is the owner's:
// the words for the owner. Another who renames it is told otherNameTaken, which names nothing.
func nameTakenDetail(doc model.Dashboard) string {
	return fmt.Sprintf("Another of your dashboards of folder %q is named %q", doc.Metadata.Folder, doc.Metadata.Name)
}

// ownerOnly is the refusal of a change only a dashboard's owner makes, its visibility, its name, its folder or its scope
// cluster (a save from the settings, or a restore of a version of another cluster), by another; nil when there is none.
// The name and folder of a shared one are its cluster's administrators' too.
func ownerOnly(p auth.TokenPayload, owner, cluster string, from, to model.Metadata, fromVisibility, toVisibility string) *refusal {
	if owner == p.UserID {
		return nil
	}
	after := map[string]any{"permission": "owner", "cluster": cluster}
	if toVisibility != fromVisibility {
		return &refusal{http.StatusForbidden, errPermission, "Only its owner changes a dashboard's visibility", after}
	}
	// the administrators of its cluster rename and move a shared one too; a move that shows it to more people stays its
	// owner's (placeRefusal)
	if (to.Name != from.Name || to.Folder != from.Folder) && !(fromVisibility == store.Shared && manages(p, cluster)) {
		return &refusal{http.StatusForbidden, errPermission, "Only its owner renames a dashboard or moves it to another folder", after}
	}
	if clusterKey(to.Scope.Cluster) != clusterKey(from.Scope.Cluster) {
		return &refusal{http.StatusForbidden, errPermission, "Only its owner moves a dashboard to another cluster", after}
	}
	return nil
}

// checkPlace is a create's check of the folder it goes into, run on the lists as the write holds them.
func (a *API) checkPlace(ctx context.Context, p auth.TokenPayload, folder, cluster string) func([]store.Folder) error {
	a.readTeamsAhead(ctx, p)
	return func(lists []store.Folder) error {
		if e := a.mayPlace(ctx, p, lists, folder, cluster); e != nil {
			return e
		}
		return nil
	}
}

// noteVia names in a write's row why another than the owner could write.
func (a *API) noteVia(ctx context.Context, p auth.TokenPayload, d store.Dashboard, into map[string]any) {
	if d.Owner == p.UserID {
		return
	}
	if _, via := a.judge(ctx, p, dashboardFacts(d)); via != "" {
		into["via"] = via
	}
}

// visibilityChoices is the detail of a visibility that is none of the choices.
func visibilityChoices(teams bool) string {
	if teams {
		return `must be "private", "shared" or "team"`
	}
	return `must be "private" or "shared"`
}

// teamsFor is the teams a save of that visibility writes: none for any other.
func teamsFor(visibility string, teams []int) []int {
	if visibility != store.Team {
		return nil
	}
	return teamIDs(teams)
}

// teamRefs is teams as a write names them: by ID alone.
func teamRefs(teams []int) []store.TeamRef {
	if teams == nil {
		return nil
	}
	out := make([]store.TeamRef, 0, len(teams))
	for _, id := range teams {
		out = append(out, store.TeamRef{ID: id})
	}
	return out
}

// ownerOnlyTeams is the refusal of a change of the teams a dashboard is shared with by another than its owner.
func ownerOnlyTeams(p auth.TokenPayload, owner, cluster string, from []store.TeamRef, to []int) *refusal {
	if owner == p.UserID || sameTeams(store.TeamIDs(from), to) {
		return nil
	}
	return &refusal{http.StatusForbidden, errPermission, "Only its owner changes the teams a dashboard is shared with", map[string]any{"permission": "owner", "cluster": cluster}}
}

// refusal is a write refused, with its answer and its failure row.
type refusal struct {
	status       int
	code, detail string
	after        map[string]any
}

func (e *refusal) Error() string { return e.code + ": " + e.detail }

// writeOne is the dashboard of the route's id for a write: a failure row and its answer when the id is no UUID (400, the
// row naming no target), there is none, it is another's private one (404 both), the caller may not write on its
// cluster, or it is view only for them.
func (a *API) writeOne(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, seenAlso ...func(store.Dashboard) bool) (store.Dashboard, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, badIDDetail, nil)
		return store.Dashboard{}, false
	}
	row.target(id, "")
	d, err := a.Store.Get(r.Context(), id)
	var seenAs level
	if err == nil {
		seenAs = a.levelOf(r.Context(), p, dashboardFacts(d))
	}
	if errors.Is(err, store.ErrNotFound) || (err == nil && seenAs == levelNone &&
		!slices.ContainsFunc(seenAlso, func(also func(store.Dashboard) bool) bool { return also(d) })) {
		row.fail(w, http.StatusNotFound, errNotFound, "No dashboard has this id", nil)
		return store.Dashboard{}, false
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return store.Dashboard{}, false
	}
	row.target(id, d.Doc.Metadata.Scope.Cluster)
	if e := storedRefusalOf(p, d.Doc.Metadata.Scope.Cluster); e != nil {
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.Dashboard{}, false
	}
	if seenAs == levelView {
		e := viewOnlyRefusal(d.EditAccess, d.Doc.Metadata.Scope.Cluster)
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.Dashboard{}, false
	}
	// A write's check weighs every line of the lists as it holds them (Held.Lists), which name others' teams too, while a
	// connection is held: whom those lines are weighed for has their teams read before.
	if d.Visibility == store.Shared && d.Owner != p.UserID && !manages(p, d.Doc.Metadata.Scope.Cluster) {
		a.readTeamsAhead(r.Context(), p)
	}
	return d, true
}

// readsToWrite is false, with the refusal answered and its row, when p may write the dashboard's cluster but not read
// it: an update or a patch answers the stored document or says what it holds (a version, a document error), which is
// what reading is. The refusal names no cluster.
func readsToWrite(w http.ResponseWriter, p auth.TokenPayload, row *write, current store.Dashboard) bool {
	if readsVersionOf(p, current.Doc.Metadata.Scope.Cluster) {
		return true
	}
	row.fail(w, http.StatusForbidden, errPermission, "You may write dashboards of this cluster but not read them, so an update answers nothing of it",
		map[string]any{"permission": PermRead})
	return false
}

// save stores doc as the next version of current and answers it, with its row: the dashboard keeps the teams it has.
func (a *API) save(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, current store.Dashboard, asked int,
	doc model.Dashboard, visibility, message string, extra map[string]any) {
	a.saveWith(w, r, p, row, current, asked, doc, visibility, nil, nil, nil, message, extra)
}

// saveWith is save with the teams a dashboard of visibility team is shared with from now on and its edit_access: nil
// keeps what it has.
func (a *API) saveWith(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write, current store.Dashboard, asked int,
	doc model.Dashboard, visibility string, teams []int, access *string, confirmWiden *bool, message string, extra map[string]any) {
	id := current.Doc.Metadata.ID
	before := facts(current.Doc, current.Visibility, current.EditAccess)
	if current.Visibility == store.Team {
		before["teams"] = teamNamesOf(current.Teams)
	}
	if visibility == store.Team && teams == nil {
		teams = store.TeamIDs(current.Teams) // an update that names none keeps them; a dashboard that was not team has none to keep and was refused before
	}
	// A save at another version than the one read goes to the row the save holds without the checks of what it changes,
	// and that row's check compares the version first: an editor out of date is told "read it again" (409), not that a
	// field it did not change is the owner's. The read may be the older one, so the held row decides.
	if asked == current.Doc.Metadata.Version {
		if doc.Metadata.Scope.Cluster != current.Doc.Metadata.Scope.Cluster && row.refuse(w, p, PermWrite, doc.Metadata.Scope.Cluster) {
			return
		}
		// another's move out of a narrowed folder is told as that, not as a change only the owner makes
		if current.Owner != p.UserID {
			was := store.Held{Owner: current.Owner, Visibility: current.Visibility, Folder: current.Doc.Metadata.Folder, InFolder: current.InFolder}
			if e, _ := a.placeRefusal(r.Context(), p, was, doc.Metadata.Folder, doc.Metadata.Scope.Cluster, visibility, nil); e != nil && e.code == errWidens {
				row.fail(w, e.status, e.code, e.detail, e.after)
				return
			}
		}
		if e := ownerOnly(p, current.Owner, current.Doc.Metadata.Scope.Cluster, current.Doc.Metadata, doc.Metadata, current.Visibility, visibility); e != nil {
			row.fail(w, e.status, e.code, e.detail, e.after)
			return
		}
		if visibility == store.Team && current.Visibility == store.Team {
			if e := ownerOnlyTeams(p, current.Owner, current.Doc.Metadata.Scope.Cluster, current.Teams, teams); e != nil {
				row.fail(w, e.status, e.code, e.detail, e.after)
				return
			}
		}
		if access != nil {
			if e := a.editAccessChange(r.Context(), p, dashboardFacts(current), *access); e != nil {
				row.fail(w, e.status, e.code, e.detail, e.after)
				return
			}
		}
	}
	_, restore := extra["restored_from"]
	outOfDate := func(c *store.VersionConflict) {
		row.store(before, map[string]any{"asked": c.Asked, "current": c.Current}, errVersionConflict)
		writeError(w, http.StatusConflict, fmt.Sprintf("The dashboard is at version %d, not %d: read it again", c.Current, c.Asked))
	}
	// links refused to an editor out of date may be ones it did not add: it is told to read again
	refuseLinks := func(problems []model.Problem) {
		if asked != current.Doc.Metadata.Version {
			outOfDate(&store.VersionConflict{Asked: asked, Current: current.Doc.Metadata.Version})
			return
		}
		row.invalid(w, problems)
	}
	// a restore brings back what a version held; any other save may not empty a panel whose content it was not given
	if !restore {
		emptied, err := a.emptiedUnread(r.Context(), p, doc, current.Doc)
		if err != nil {
			row.store(before, nil, err.Error())
			response.InternalError(w, r, err)
			return
		}
		if len(emptied) > 0 {
			refuseLinks(emptied)
			return
		}
	}
	// A private dashboard given to someone is read by others: what it names and links is checked as a shared one's.
	readAs := visibility
	if visibility == store.Private && store.ReadByOthers(visibility, current.Grants) {
		readAs = store.Shared
	}
	doc, panelValues, linkProblems, err := a.linkLibrary(r.Context(), p, doc, &current.Doc, restore)
	if err != nil {
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(linkProblems) > 0 {
		refuseLinks(linkProblems)
		return
	}
	linked, linkProblems, err := a.linkVariables(r.Context(), p, doc, &current.Doc, readAs, current.Owner, restore, panelValues)
	if err != nil {
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(linkProblems) > 0 {
		refuseLinks(linkProblems)
		return
	}
	doc = linked.stored
	if !row.storedFits(w, r, &doc) {
		return
	}
	// What the stored document held is known of the version that was read alone; a save at another, or one that lets
	// more people read it, is looked at whole.
	prev := linked.filledBefore
	if asked != current.Doc.Metadata.Version || widens(current.Visibility, store.TeamIDs(current.Teams), visibility, teamsFor(visibility, teams)) {
		prev = nil
	}
	reach, err := a.reachProblems(r.Context(), p, &linked.filled, readAs, prev)
	if err != nil {
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	widened := false
	if visibility == store.Shared {
		a.readTeamsAhead(r.Context(), p)
	}
	// The same checks again on the row the save holds, the version first: another write may have changed it since
	// current was read.
	check := func(h store.Held) error {
		if e := a.stillWritable(r.Context(), p, h); e != nil {
			return e
		}
		// before the version: whoever saves a row kept from files is told that, not to read it again
		if h.Provision != nil {
			return provisionedRefusal(p, h.Cluster, h.Provision)
		}
		if h.Version != asked {
			return &store.VersionConflict{Asked: asked, Current: h.Version}
		}
		next := h.EditAccess
		if access != nil {
			next = *access
		}
		if e := lockRefusal(h, &doc, visibility, teams, next); e != nil {
			return e
		}
		if doc.Metadata.Scope.Cluster != h.Cluster {
			if e := refusalOf(p, PermWrite, doc.Metadata.Scope.Cluster); e != nil {
				return e
			}
		}
		place, more := a.placeRefusal(r.Context(), p, h, doc.Metadata.Folder, doc.Metadata.Scope.Cluster, visibility, confirmWiden)
		widened = more
		if place != nil && place.code == errWidens && h.Owner != p.UserID {
			return place
		}
		if e := ownerOnly(p, h.Owner, h.Cluster, model.Metadata{Name: h.Name, Folder: h.Folder, Scope: model.Scope{Cluster: h.Cluster}}, doc.Metadata, h.Visibility, visibility); e != nil {
			return e
		}
		if visibility == store.Team && h.Visibility == store.Team {
			if e := ownerOnlyTeams(p, h.Owner, h.Cluster, h.Teams, teams); e != nil {
				return e
			}
		}
		if e := a.editAccessChange(r.Context(), p, heldFacts(h), next); e != nil {
			return e
		}
		if place != nil {
			return place
		}
		// given to someone since it was read: this save was not checked for others to read
		if readAs == store.Private && store.ReadByOthers(visibility, h.Grants) {
			return &refusal{http.StatusConflict, errVersionConflict, "The dashboard was given to someone while you saved it: read it again", nil}
		}
		if len(reach) > 0 {
			return &unreached{reach}
		}
		return nil
	}
	// With team sharing the names go in the save's own transaction: a save that fails to write them is not made, so no
	// committed version is left without its success row and no team keeps a dashboard that was moved off it.
	newTeams := teamsFor(visibility, teams)
	var stored store.Dashboard
	if access != nil {
		if au, ok := a.Store.(store.AccessUpdater); ok {
			stored, err = au.UpdateWithAccess(r.Context(), id, asked, doc, visibility, *access, p.UserID, message, a.Keep, check, newTeams, a.Teams != nil)
		} else {
			err = errors.New("the store does not save a dashboard and its edit_access together")
		}
	} else if a.Teams != nil {
		if tu, ok := a.Store.(store.TeamsUpdater); ok {
			stored, err = tu.UpdateWithTeams(r.Context(), id, asked, doc, visibility, p.UserID, message, a.Keep, check, newTeams)
		} else {
			err = errors.New("the store does not save a dashboard and its teams together")
		}
	} else {
		stored, err = a.Store.Update(r.Context(), id, asked, doc, visibility, p.UserID, message, a.Keep, check)
	}
	var conflict *store.VersionConflict
	var refused *refusal
	var out *unreached
	switch {
	case errors.As(err, &out):
		row.invalid(w, out.problems)
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &conflict):
		outOfDate(conflict)
	case errors.Is(err, store.ErrNameTaken):
		row.store(before, nil, errNameTaken)
		detail := nameTakenDetail(doc)
		if current.Owner != p.UserID {
			detail = otherNameTaken
		}
		answerNameTaken(w, detail)
	case errors.Is(err, store.ErrLibraryMissing):
		row.store(before, nil, errInvalid)
		writeError(w, http.StatusBadRequest, libraryGoneDetail)
	case errors.Is(err, store.ErrLibraryVariableMissing):
		row.store(before, nil, errInvalid)
		writeError(w, http.StatusBadRequest, variableGoneDetail)
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		notFound(w)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		after := facts(stored.Doc, stored.Visibility, stored.EditAccess)
		if stored.Visibility == store.Team {
			after["teams"] = teamNamesOf(stored.Teams)
		}
		for k, v := range extra {
			after[k] = v
		}
		if was, now := current.Doc.Locked(), stored.Doc.Locked(); was != now {
			after["locked"] = now
		}
		if widened {
			after["widened"] = true
		}
		a.noteVia(r.Context(), p, current, after)
		row.store(before, after, "")
		a.libraryLinkRows(r, p, id, stored.Doc.Metadata.Scope.Cluster, linkMap(&current.Doc), linkMap(&stored.Doc))
		a.variableLinkRows(r, p, id, stored.Doc.Metadata.Scope.Cluster, variableLinkMap(&current.Doc), variableLinkMap(&stored.Doc))
		if shown, ok := a.resolved(w, r, stored.Doc); ok {
			stored.Doc = shown
			writeJSON(w, http.StatusOK, a.envelopeOf(r.Context(), p, stored))
		}
	}
}

func (a *API) update(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionUpdate)
	current, ok := a.writeOne(w, r, p, row)
	if !ok || !readsToWrite(w, p, row, current) || refuseProvisioned(w, p, row, current) {
		return
	}
	var body updateBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	doc := body.Dashboard
	if !row.specFits(w, r, &doc) {
		return
	}
	asked := doc.Metadata.Version
	visibility := body.Visibility
	if visibility == "" {
		visibility = current.Visibility
	}
	problems := problemsOfSaved(&doc, body.Message, &current.Doc)
	if asked < 1 {
		problems = append(problems, model.Problem{Path: "metadata.version", Message: "is required: the version the dashboard was read at"})
	}
	teams := body.Teams
	if visibility == store.Team && teams == nil && current.Visibility == store.Team {
		teams = store.TeamIDs(current.Teams)
	}
	if visibility != store.Private && visibility != store.Shared && !(visibility == store.Team && a.Teams != nil) {
		problems = append(problems, model.Problem{Path: "visibility", Message: visibilityChoices(a.Teams != nil)})
	} else if !(visibility == store.Team && current.Visibility == store.Team && sameTeams(teams, store.TeamIDs(current.Teams))) {
		problems = append(problems, a.teamProblems(r.Context(), visibility, teams)...) // the teams it has are not asked again
	}
	problems = append(problems, editAccessProblems(body.EditAccess)...)
	if len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	doc.Metadata.ID = current.Doc.Metadata.ID
	a.saveWith(w, r, p, row, current, asked, doc, visibility, teamsFor(visibility, teams), body.EditAccess, &body.ConfirmWiden, body.Message, nil)
}

func (a *API) remove(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionDelete)
	current, ok := a.writeOne(w, r, p, row, func(d store.Dashboard) bool { return a.clearsSource(p, d.Visibility, d.Provision) })
	if !ok || current.Provision != nil && !a.sourceGone(current.Provision) && refuseProvisioned(w, p, row, current) {
		return
	}
	// A delete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	before := facts(current.Doc, current.Visibility, current.EditAccess)
	err := a.Store.Delete(r.Context(), current.Doc.Metadata.ID, checked(func(h store.Held) *refusal {
		if a.clearsSource(p, h.Visibility, h.Provision) {
			return storedRefusalOf(p, h.Cluster)
		}
		if e := a.stillWritable(r.Context(), p, h); e != nil {
			return e
		}
		// a row kept from files is deleted once its file is gone, locked or not: nothing else could end it
		if h.Provision != nil {
			if a.sourceGone(h.Provision) {
				return nil
			}
			return provisionedRefusal(p, h.Cluster, h.Provision)
		}
		return lockRefusal(h, nil, "", nil, "")
	}))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		notFound(w)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		a.noteVia(r.Context(), p, current, before)
		row.store(before, nil, "")
		a.libraryLinkRows(r, p, current.Doc.Metadata.ID, current.Doc.Metadata.Scope.Cluster, linkMap(&current.Doc), nil)
		a.variableLinkRows(r, p, current.Doc.Metadata.ID, current.Doc.Metadata.Scope.Cluster, variableLinkMap(&current.Doc), nil)
		a.purgeTrash(r, p, a.trashDays())
		w.WriteHeader(http.StatusNoContent)
	}
}

// restoreBody is what a restore may send.
type restoreBody struct {
	Message string `json:"message,omitempty"`
}

func (a *API) restore(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	row := a.begin(r, p, ActionRestore)
	current, ok := a.writeOne(w, r, p, row)
	if !ok || refuseProvisioned(w, p, row, current) {
		return
	}
	raw := chi.URLParam(r, "version")
	v, err := strconv.Atoi(raw)
	if !versionShape.MatchString(raw) || err != nil || v < 1 {
		row.invalid(w, []model.Problem{{Path: "version", Message: "is not a version number"}})
		return
	}
	// The body is optional: none restores with the default message.
	var body restoreBody
	if err := decode(r, &body); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	if body.Message == "" {
		body.Message = fmt.Sprintf("Restored version %d", v)
	} else if problems := messageProblems(body.Message); len(problems) > 0 {
		row.invalid(w, problems)
		return
	}
	doc, err := a.Store.VersionDocument(r.Context(), current.Doc.Metadata.ID, v)
	if errors.Is(err, store.ErrNotFound) {
		row.fail(w, http.StatusNotFound, errNotFound, fmt.Sprintf("The dashboard keeps no version %d", v), map[string]any{"restored_from": v})
		return
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	// Every restore, of a version of the dashboard's own cluster too, asks read on the cluster that version was of, as
	// the version and the versions list decide (a restore brings back the version's content): a person who may write
	// that cluster but not read it restores no version of it. The refusal names no cluster.
	if !readsVersionOf(p, doc.Metadata.Scope.Cluster) {
		row.fail(w, http.StatusForbidden, errPermission, fmt.Sprintf("Version %d of this dashboard was of a cluster whose dashboards you do not read", v),
			map[string]any{"restored_from": v, "permission": PermRead})
		return
	}
	release, ok := storedTurn(w, r, doc)
	if !ok {
		return
	}
	defer release()
	doc.Metadata.ID = current.Doc.Metadata.ID
	// A writer who is not the owner restoring a version of the dashboard's own cluster brings back its content and keeps
	// what only the owner changes as it is now: the name, the scope's cluster (and the visibility, which a
	// restore keeps for everyone). The owner restores the version's own.
	if m := current.Doc.Metadata; current.Owner != p.UserID && clusterKey(doc.Metadata.Scope.Cluster) == clusterKey(m.Scope.Cluster) {
		doc.Metadata.Name, doc.Metadata.Scope.Cluster = m.Name, m.Scope.Cluster
	}
	// whoever restores, the folder stays: an old folder text would put the dashboard under another list, or none
	doc.Metadata.Folder = current.Doc.Metadata.Folder
	a.save(w, r, p, row, current, current.Doc.Metadata.Version, doc, current.Visibility, body.Message, map[string]any{"restored_from": v})
}
