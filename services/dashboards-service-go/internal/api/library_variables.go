package api

// The library variables: a variable kept once that several dashboards use. The routes are under
// /api/v1/dashboards/library-variables and read and write as the library panels' do: read on a variable's cluster to
// see it, write there to change it, a private one is its owner's alone.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the library variables (docs/audit-log-plan.md §5-2).
const (
	ActionVariableCreate = "dashboard.library_variable.create"
	ActionVariableUpdate = "dashboard.library_variable.update"
	ActionVariableDelete = "dashboard.library_variable.delete"
)

const (
	// maxVariableBytes is the most a library variable's definition may hold as JSON.
	maxVariableBytes     = 16 << 10
	noLibraryVariableID  = "No library variable has this id"
	libraryVariableShape = "The id is not a library variable's id: a UUID"
)

func (a *API) libraryVariableRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/library-variables", a.variableList)
	r.Get("/library-variables/{id}", a.variableGet)
	r.Get("/library-variables/{id}/uses", a.variableUses)
	r.With(writable).Post("/library-variables", a.variableCreate)
	r.With(writable).Put("/library-variables/{id}", a.variableUpdate)
	r.With(writable).Delete("/library-variables/{id}", a.variableDelete)
}

// variableEnvelope is a library variable as the API answers it.
type variableEnvelope struct {
	ID         string `json:"id"`
	UID        string `json:"uid,omitempty"`
	Name       string `json:"name"`
	Folder     string `json:"folder"`
	Cluster    string `json:"cluster"`
	Visibility string `json:"visibility"`
	Owner      string `json:"owner_user_id"`
	EditAccess string `json:"edit_access"`
	CanEdit    bool   `json:"can_edit"`
	// CanTransfer is whether the caller may give it another owner.
	CanTransfer bool           `json:"can_transfer"`
	Variable    model.Variable `json:"variable"`
	Version     int            `json:"version"`
	Uses        int            `json:"uses"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
}

func (a *API) variableEnvelopeOf(ctx context.Context, p auth.TokenPayload, v store.LibraryVariable) variableEnvelope {
	return variableEnvelope{ID: v.ID, UID: v.UID, Name: v.Name, Folder: v.Folder, Cluster: v.Cluster, Visibility: v.Visibility,
		Owner: v.Owner, EditAccess: v.EditAccess, CanEdit: a.canEdit(ctx, p, variableRowFacts(v)), CanTransfer: a.mayTransferItem(p, v.Owner, v.Visibility, v.Cluster), Variable: v.Variable, Version: v.Version, Uses: v.Uses, CreatedAt: v.CreatedAt, UpdatedAt: v.UpdatedAt}
}

// variableFacts is what an audit row holds of a library variable: no query, option or value.
func variableFacts(v store.LibraryVariable) map[string]any {
	return map[string]any{"name": v.Name, "folder": v.Folder, "cluster": v.Cluster, "visibility": v.Visibility, "version": v.Version,
		"kind": v.Variable.Kind, "uid": v.UID, "edit_access": v.EditAccess}
}

func (a *API) variablesOff(w http.ResponseWriter) bool {
	if a.LibraryVariables == nil {
		writeError(w, http.StatusNotFound, "Library variables are not served here")
		return true
	}
	return false
}

func (a *API) variableList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) {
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
	rows, more, err := a.LibraryVariables.LibraryVariableList(r.Context(), lq)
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

// libraryVariableHits is libraryHits for the library variables, listed under the same search (?library=true). The
// answer names them only when there is one, so without any it is the answer it was.
func (a *API) libraryVariableHits(r *http.Request, p auth.TokenPayload, q search.Query) ([]librarySummary, error) {
	if a.LibraryVariables == nil || len(q.Tags) > 0 || len(q.Folders) > 0 || len(q.Metrics) > 0 {
		return nil, nil
	}
	lq, err := a.libraryQuery(r.Context(), p, q.Text, "", maxLibraryHits)
	if err != nil {
		return nil, err
	}
	rows, _, err := a.LibraryVariables.LibraryVariableList(r.Context(), lq)
	if err != nil {
		return nil, err
	}
	var hits []librarySummary
	for _, l := range rows {
		if a.findsLibrary(r.Context(), p, summaryRowFacts(l)) {
			hits = append(hits, a.librarySummaryOf(r.Context(), p, l))
		}
	}
	return hits, nil
}

// readVariable is readLibrary for a library variable.
func (a *API) readVariable(w http.ResponseWriter, r *http.Request, p auth.TokenPayload) (store.LibraryVariable, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, libraryVariableShape)
		return store.LibraryVariable{}, false
	}
	v, err := a.LibraryVariables.LibraryVariableGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, noLibraryVariableID)
		return store.LibraryVariable{}, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return store.LibraryVariable{}, false
	}
	switch {
	case !a.seen(r.Context(), p, variableRowFacts(v)), !may(p, PermRead, v.Cluster):
		writeError(w, http.StatusNotFound, noLibraryVariableID)
	case limitedToNone(p, v.Cluster):
		writeError(w, http.StatusForbidden, noNamespaceDetail(v.Cluster))
	default:
		return v, true
	}
	return store.LibraryVariable{}, false
}

func (a *API) variableGet(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) {
		return
	}
	if v, ok := a.readVariable(w, r, p); ok {
		writeJSON(w, http.StatusOK, a.variableEnvelopeOf(r.Context(), p, v))
	}
}

// variableUses is libraryUses for a library variable.
func (a *API) variableUses(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) {
		return
	}
	v, ok := a.readVariable(w, r, p)
	if !ok {
		return
	}
	uses, err := a.LibraryVariables.LibraryVariableUses(r.Context(), v.ID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	type item struct {
		DashboardID string `json:"dashboard_id"`
		Title       string `json:"title"`
		Folder      string `json:"folder"`
		Variable    string `json:"variable"`
	}
	items, hidden := []item{}, 0
	for _, u := range uses {
		if !a.mayPlay(r.Context(), p, store.PlaylistItem{Owner: u.Owner, Visibility: u.Visibility, Cluster: u.Cluster, Folder: &u.Folder, InFolder: u.InFolder, Teams: u.Teams, Grants: u.Grants, EditAccess: u.EditAccess}) {
			hidden++
			continue
		}
		items = append(items, item{DashboardID: u.DashboardID, Title: u.Title, Folder: u.Folder, Variable: u.Variable})
	}
	writeJSON(w, http.StatusOK, map[string]any{"uses": v.Uses, "items": items, "hidden": hidden})
}

// variableBody is what a create or an update sends. Of the variable, its name, current value and hide are each
// dashboard's own and are dropped.
type variableBody struct {
	Name       string         `json:"name"`
	Folder     string         `json:"folder,omitempty"`
	UID        string         `json:"uid,omitempty"`
	Cluster    string         `json:"cluster"`
	Visibility string         `json:"visibility,omitempty"`
	Variable   model.Variable `json:"variable"`
	// EditAccess is a dashboard's; an update that leaves it out keeps it.
	EditAccess *string `json:"edit_access,omitempty"`
	// Version is the version an update was read at.
	Version int `json:"version,omitempty"`
	// ConfirmWiden is a libraryBody's.
	ConfirmWiden bool `json:"confirm_widen,omitempty"`
}

func (b *variableBody) head() libraryHead {
	return libraryHead{name: b.Name, folder: b.Folder, uid: b.UID, cluster: b.Cluster, visibility: b.Visibility}
}

// variableProblems checks a body as a save would: the variable as a dashboard's variable is checked, under the
// library variable's name.
func variableProblems(b *variableBody) []model.Problem {
	problems := libraryHeadProblems(b.head())
	b.Variable.Name, b.Variable.Current, b.Variable.Hide = b.Name, nil, 0
	if !slices.Contains(model.LibraryVariableKinds, b.Variable.Kind) {
		problems = append(problems, model.Problem{Path: "variable.kind", Message: "is not a kind of variable a library keeps"})
	}
	if b.Variable.Library != nil {
		problems = append(problems, model.Problem{Path: "variable.libraryVariable", Message: "a library variable is not itself linked to one"})
		b.Variable.Library = nil // the dashboard's check below would take it for a link and skip the definition
	}
	// the size is the one the database will hold: a number written short is written out in full there
	if n, err := model.ExpandedSize(b.Variable); err != nil {
		problems = append(problems, model.Problem{Path: "variable", Message: "cannot be written as JSON"})
	} else if n > maxVariableBytes {
		problems = append(problems, model.Problem{Path: "variable", Message: fmt.Sprintf("is %d bytes as JSON, past the %d bytes a library variable may hold", n, maxVariableBytes)})
	}
	// the variable is checked as the one variable of a dashboard
	doc := model.Dashboard{APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{Name: "library-variable", Title: "library variable", Scope: model.Scope{Cluster: "*"}},
		Spec:     model.Spec{Time: model.TimeRange{From: "now-1h", To: "now"}, Variables: []model.Variable{b.Variable}}}
	for _, pr := range documentProblems(&doc, "spec.variables[0]", "variable") {
		if pr.Path == "variable.name" {
			pr.Path = "name" // the variable's name is the library variable's
		}
		problems = append(problems, pr)
	}
	return problems
}

func (w *write) variableInvalid(rw http.ResponseWriter, problems []model.Problem) {
	w.store(nil, map[string]any{"problems": len(problems)}, errInvalid)
	writeJSON(rw, http.StatusBadRequest, map[string]any{"detail": "The library variable is not valid", "problems": problems})
}

func (a *API) beginVariable(r *http.Request, p auth.TokenPayload, action string) *write {
	row := a.begin(r, p, action)
	row.rec.TargetType = "library_variable"
	return row
}

// variableReachProblems is libraryReachProblems of a shared library variable, which names one store by its source.
func (a *API) variableReachProblems(ctx context.Context, p auth.TokenPayload, b *variableBody, prev *store.LibraryVariable) ([]model.Problem, error) {
	var had []storeRef
	if prev != nil && prev.Visibility == store.Shared && prev.Cluster == b.Cluster {
		had = addStoreRef(nil, "variable.source", prev.Variable.Store, prev.Variable.Source)
	}
	return a.sharedReach(ctx, p, b.Visibility, b.Cluster, addStoreRef(nil, "variable.source", b.Variable.Store, b.Variable.Source), had)
}

func (a *API) variableCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) {
		return
	}
	row := a.beginVariable(r, p, ActionVariableCreate)
	if !holdsAnywhere(p, PermWrite) {
		row.fail(w, http.StatusForbidden, errPermission, "You do not hold "+PermWrite+" on any cluster", map[string]any{"permission": PermWrite})
		return
	}
	var body variableBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	row.target("", body.Cluster)
	if body.Visibility == "" {
		body.Visibility = store.Private
	}
	if problems := append(variableProblems(&body), editAccessProblems(body.EditAccess)...); len(problems) > 0 {
		row.variableInvalid(w, problems)
		return
	}
	if row.refuse(w, p, PermWrite, body.Cluster) {
		return
	}
	reach, err := a.variableReachProblems(r.Context(), p, &body, nil)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(reach) > 0 {
		row.variableInvalid(w, reach)
		return
	}
	id := a.NewID()
	row.target(id, body.Cluster)
	stored, err := a.LibraryVariables.LibraryVariableCreate(r.Context(), store.LibraryVariable{ID: id, UID: body.UID, Name: body.Name,
		Folder: body.Folder, Cluster: body.Cluster, Owner: p.UserID, Visibility: body.Visibility, EditAccess: valueOr(body.EditAccess), Variable: body.Variable,
		CheckPlace: a.libraryCheckPlace(r.Context(), p, body.Folder, body.Cluster)})
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrLibraryVariableNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, fmt.Sprintf("Another of your library variables of folder %q is named %q", body.Folder, body.Name), nil)
	case errors.Is(err, store.ErrLibraryVariableUIDTaken):
		row.fail(w, http.StatusConflict, errNameTaken, fmt.Sprintf("Another library variable has the uid %q", body.UID), nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(nil, variableFacts(stored), "")
		writeJSON(w, http.StatusCreated, a.variableEnvelopeOf(r.Context(), p, stored))
	}
}

// writeVariable is writeLibrary for a library variable.
func (a *API) writeVariable(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write) (store.LibraryVariable, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, libraryVariableShape, nil)
		return store.LibraryVariable{}, false
	}
	row.target(id, "")
	v, err := a.LibraryVariables.LibraryVariableGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !a.seen(r.Context(), p, variableRowFacts(v))) {
		row.fail(w, http.StatusNotFound, errNotFound, noLibraryVariableID, nil)
		return store.LibraryVariable{}, false
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return store.LibraryVariable{}, false
	}
	row.target(id, v.Cluster)
	if e := storedRefusalOf(p, v.Cluster); e != nil {
		if e.code == errNotFound {
			e.detail = noLibraryVariableID
		}
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.LibraryVariable{}, false
	}
	// a write's refusals say the variable's use count and whether a name is its own: what reading it says
	if !readsVersionOf(p, v.Cluster) {
		row.fail(w, http.StatusForbidden, errPermission, "You may write library variables of this cluster but not read them, so a change answers nothing of one",
			map[string]any{"permission": PermRead})
		return store.LibraryVariable{}, false
	}
	if a.levelOf(r.Context(), p, variableRowFacts(v)) == levelView {
		e := libraryViewOnly(v.EditAccess, v.Cluster)
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.LibraryVariable{}, false
	}
	return v, true
}

func (a *API) variableUpdate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) {
		return
	}
	row := a.beginVariable(r, p, ActionVariableUpdate)
	current, ok := a.writeVariable(w, r, p, row)
	if !ok {
		return
	}
	var body variableBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if body.Visibility == "" {
		body.Visibility = current.Visibility
	}
	problems := append(variableProblems(&body), editAccessProblems(body.EditAccess)...)
	if body.Version < 1 {
		problems = append(problems, model.Problem{Path: "version", Message: "is required: the version the library variable was read at"})
	}
	if len(problems) > 0 {
		row.variableInvalid(w, problems)
		return
	}
	asked := body.Version
	before := variableFacts(current)
	from := libraryHead{name: current.Name, folder: current.Folder, uid: current.UID, cluster: current.Cluster, visibility: current.Visibility}
	if asked == current.Version {
		if clusterKey(body.Cluster) != clusterKey(current.Cluster) && row.refuse(w, p, PermWrite, body.Cluster) {
			return
		}
		if e := libraryItemOwnerOnly(p, current.Owner, "variable", from, body.head()); e != nil {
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
	reach, err := a.variableReachProblems(r.Context(), p, &body, prev)
	if err != nil {
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	check := func(h store.Held) error {
		if e := a.libraryStillWritable(r.Context(), p, h, noLibraryVariableID); e != nil {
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
		if e := libraryItemOwnerOnly(p, h.Owner, "variable", libraryHead{name: h.Name, folder: h.Folder, uid: h.UID, cluster: h.Cluster, visibility: h.Visibility}, body.head()); e != nil {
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
	stored, err := a.LibraryVariables.LibraryVariableUpdate(r.Context(), current.ID, asked, store.LibraryVariable{UID: body.UID, Name: body.Name,
		Folder: body.Folder, Cluster: body.Cluster, Visibility: body.Visibility, EditAccess: valueOr(body.EditAccess), Variable: body.Variable}, check)
	var conflict *store.VersionConflict
	var refused *refusal
	var out *unreached
	var inUse *store.LibraryVariableInUse
	switch {
	case errors.As(err, &out):
		row.variableInvalid(w, out.problems)
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &inUse):
		row.store(before, map[string]any{"uses": inUse.Uses}, errInUse)
		writeJSON(w, http.StatusConflict, map[string]any{"detail": fmt.Sprintf("The library variable is used by %d dashboards: remove or unlink it from them first", inUse.Uses), "code": errInUse,
			"uses": inUse.Uses})
	case errors.As(err, &conflict):
		row.store(before, map[string]any{"asked": conflict.Asked, "current": conflict.Current}, errVersionConflict)
		writeError(w, http.StatusConflict, fmt.Sprintf("The library variable is at version %d, not %d: read it again", conflict.Current, conflict.Asked))
	case errors.Is(err, store.ErrLibraryVariableNameTaken):
		row.store(before, nil, errNameTaken)
		answerNameTaken(w, fmt.Sprintf("Another of your library variables of folder %q is named %q", body.Folder, body.Name))
	case errors.Is(err, store.ErrLibraryVariableUIDTaken):
		row.store(before, nil, errNameTaken)
		answerNameTaken(w, fmt.Sprintf("Another library variable has the uid %q", body.UID))
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		writeError(w, http.StatusNotFound, noLibraryVariableID)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		after := variableFacts(stored)
		after["uses"] = stored.Uses
		row.store(before, after, "")
		writeJSON(w, http.StatusOK, a.variableEnvelopeOf(r.Context(), p, stored))
	}
}

func (a *API) variableDelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.variablesOff(w) {
		return
	}
	row := a.beginVariable(r, p, ActionVariableDelete)
	current, ok := a.writeVariable(w, r, p, row)
	if !ok {
		return
	}
	// A delete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	before := variableFacts(current)
	a.readTeamsAhead(r.Context(), p)
	err := a.LibraryVariables.LibraryVariableDelete(r.Context(), current.ID, checked(func(h store.Held) *refusal {
		return a.libraryStillWritable(r.Context(), p, h, noLibraryVariableID)
	}))
	var refused *refusal
	var inUse *store.LibraryVariableInUse
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &inUse):
		row.store(before, map[string]any{"uses": inUse.Uses}, errInUse)
		writeJSON(w, http.StatusConflict, map[string]any{"detail": fmt.Sprintf("The library variable is used by %d dashboards: remove or unlink it from them first", inUse.Uses), "code": errInUse,
			"uses": inUse.Uses})
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		writeError(w, http.StatusNotFound, noLibraryVariableID)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(before, nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}
