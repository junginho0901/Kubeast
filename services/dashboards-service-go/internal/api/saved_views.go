package api

// The saved views: a search a person keeps from an Explore screen (the signal it opens on, and its queries and range as
// the screen writes them) to open again. A view is its owner's alone (private), or everyone's who may read dashboards
// on its cluster (shared), and only its owner changes or removes it. The permissions are the dashboards': a read asks
// resource.dashboard.read on the view's cluster, a write asks resource.dashboard.write there, and a grant limited to
// namespaces reads the shared views of its cluster as it reads its dashboards and changes none. A view that is another's
// private one is not there for anyone else (404). Each write leaves a dashboard.saved_view.* audit row, on success and
// on failure, that holds the title, signal, cluster and the size of the state, never the state.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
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

// The audit actions of the saved views (docs/audit-log-plan.md §5-2).
const (
	ActionSavedViewCreate = "dashboard.saved_view.create"
	ActionSavedViewUpdate = "dashboard.saved_view.update"
	ActionSavedViewDelete = "dashboard.saved_view.delete"
)

const (
	errSavedViewLimit = "saved_view_limit"
	errOwnerOnly      = "owner_only"
	// maxSavedViewDepth is the deepest nesting a view's state may have.
	maxSavedViewDepth = 20
	// maxSavedViewCluster is the longest cluster name a view may name.
	maxSavedViewCluster = 128
	// MaxPinsRead is the most log pins one list of them answers; MaxPins the most one set holds.
	MaxPinsRead = 50
	MaxPins     = 50
	// maxPinField and maxPinValue are the longest field and value of a pin.
	maxPinField = 128
	maxPinValue = 256
	// pinsTitle is the start of the title of a set of log pins: "log-pins:private" or "log-pins:shared".
	pinsTitle = "log-pins:"
)

// pinLabels are the labels of a log line a pin may name, and pinJSONPrefix starts the path of a field of a JSON line.
var pinLabels = []string{"level", "namespace", "pod", "container", "service"}

const pinJSONPrefix = "json."

func (a *API) savedViewRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/saved-views", a.savedViewList)
	r.Get("/saved-views/{view}", a.savedViewGet)
	r.With(writable).Post("/saved-views", a.savedViewCreate)
	r.With(writable).Patch("/saved-views/{view}", a.savedViewUpdate)
	r.With(writable).Delete("/saved-views/{view}", a.savedViewDelete)
}

// savedViewEnvelope is a view as the API answers it.
type savedViewEnvelope struct {
	ID         string          `json:"id"`
	Title      string          `json:"title"`
	Signal     string          `json:"signal"`
	Cluster    string          `json:"cluster"`
	Visibility string          `json:"visibility"`
	Owner      string          `json:"owner_user_id"`
	CanDelete  bool            `json:"can_delete"`
	State      json.RawMessage `json:"state"`
	CreatedAt  time.Time       `json:"created_at"`
	UpdatedAt  time.Time       `json:"updated_at"`
}

func savedViewEnvelopeOf(p auth.TokenPayload, v store.SavedView) savedViewEnvelope {
	return savedViewEnvelope{CanDelete: savedViewRemoveRefusal(p, v.SummaryOf()) == nil,
		ID: v.ID, Title: v.Title, Signal: v.Signal, Cluster: v.Cluster, Visibility: v.Visibility, Owner: v.Owner,
		State: json.RawMessage(v.State), CreatedAt: v.CreatedAt, UpdatedAt: v.UpdatedAt}
}

// savedViewSummary is a view in a list, and among the hits of a dashboard search: no state.
type savedViewSummary struct {
	ID         string    `json:"id"`
	Title      string    `json:"title"`
	Signal     string    `json:"signal"`
	Cluster    string    `json:"cluster"`
	Visibility string    `json:"visibility"`
	Owner      string    `json:"owner_user_id"`
	CanDelete  bool      `json:"can_delete"`
	UpdatedAt  time.Time `json:"updated_at"`
}

func savedViewSummaryOf(p auth.TokenPayload, v store.SavedViewSummary) savedViewSummary {
	return savedViewSummary{CanDelete: savedViewRemoveRefusal(p, v) == nil, ID: v.ID, Title: v.Title, Signal: v.Signal, Cluster: v.Cluster, Visibility: v.Visibility, Owner: v.Owner, UpdatedAt: v.UpdatedAt}
}

// pinsEnvelope is a set of log pins in a list of them: the summary and the state, which holds the pins.
type pinsEnvelope struct {
	savedViewSummary
	State json.RawMessage `json:"state"`
}

// savedViewFacts is what an audit row holds of a view: never its state.
func savedViewFacts(v store.SavedView) map[string]any {
	return map[string]any{"title": v.Title, "signal": v.Signal, "cluster": v.Cluster, "visibility": v.Visibility, "state_bytes": len(v.State)}
}

func (a *API) savedViewsOff(w http.ResponseWriter) bool {
	if a.SavedViews == nil {
		writeError(w, http.StatusNotFound, "Saved views are not served here")
		return true
	}
	return false
}

func savedViewNotFound(w http.ResponseWriter) {
	writeError(w, http.StatusNotFound, "No saved view has this id")
}

// mayListView is the rule of a read of a view: shared or the caller's own, read on its cluster, and a grant there that
// is not limited to no namespace.
func mayListView(p auth.TokenPayload, v store.SavedViewSummary) bool {
	return (v.Visibility == store.Shared || v.Owner == p.UserID) && may(p, PermRead, v.Cluster) && !limitedToNone(p, v.Cluster)
}

func (a *API) savedViewList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.savedViewsOff(w) {
		return
	}
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	qv := r.URL.Query()
	q := store.SavedViewQuery{Viewer: p.UserID, Clusters: readableClusters(p), Cluster: qv.Get("cluster"), Signal: qv.Get("signal"),
		Text: qv.Get("q"), Limit: store.MaxSavedViewRead, After: qv.Get("after")}
	if q.Signal != "" && !slices.Contains(store.SavedViewSignals, q.Signal) {
		writeError(w, http.StatusBadRequest, "signal is not one of "+strings.Join(store.SavedViewSignals, ", "))
		return
	}
	if raw := qv.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "limit is not a number of 1 or more")
			return
		}
		q.Limit = min(n, store.MaxSavedViewRead)
	}
	switch qv.Get("pins") {
	case "", "false":
	case "true":
		// the log pins alone, with their state, the caller's own first (a view that is no pin is not in this answer)
		q.Pins, q.Limit, q.After = true, MaxPinsRead, ""
	default:
		writeError(w, http.StatusBadRequest, "pins is true or false")
		return
	}
	found, next, err := a.SavedViews.SavedViewList(r.Context(), q)
	if errors.Is(err, store.ErrBadCursor) {
		writeError(w, http.StatusBadRequest, "after is not a next a list answered")
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := []savedViewSummary{}
	for _, v := range found {
		if mayListView(p, v) { // the store's filter is the rule's; this is the rule itself
			items = append(items, savedViewSummaryOf(p, v))
		}
	}
	if q.Pins {
		pins := []pinsEnvelope{}
		for _, v := range found {
			if mayListView(p, v) {
				pins = append(pins, pinsEnvelope{savedViewSummaryOf(p, v), json.RawMessage(v.State)})
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": pins, "total": len(pins), "more": false})
		return
	}
	answer := map[string]any{"items": items, "total": len(items), "more": next != ""}
	if next != "" {
		answer["next"] = next
	}
	writeJSON(w, http.StatusOK, answer)
}

// savedHits is the views a dashboard search (?saved=true) adds to its answer: the ones whose title holds the text and
// that the caller may read, at most store.MaxSavedViewHits. A search by tag, folder or metric finds none, a view having
// none of those.
func (a *API) savedHits(r *http.Request, p auth.TokenPayload, q search.Query) ([]savedViewSummary, error) {
	hits := []savedViewSummary{}
	if a.SavedViews == nil || len(q.Tags) > 0 || len(q.Folders) > 0 || len(q.Metrics) > 0 {
		return hits, nil
	}
	found, _, err := a.SavedViews.SavedViewList(r.Context(), store.SavedViewQuery{Viewer: p.UserID, Clusters: readableClusters(p), Text: q.Text, Limit: store.MaxSavedViewHits})
	if err != nil {
		return nil, err
	}
	for _, v := range found {
		if mayListView(p, v) {
			hits = append(hits, savedViewSummaryOf(p, v))
		}
	}
	return hits, nil
}

// readView is the view of the route's id for a read: 400 for an id that is no UUID, 404 when there is none, it is
// another's private one or the caller may not read its cluster, 403 for a grant there limited to no namespace.
func (a *API) readView(w http.ResponseWriter, r *http.Request, p auth.TokenPayload) (store.SavedView, bool) {
	id := chi.URLParam(r, "view")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, "The id is not a saved view's id: a UUID")
		return store.SavedView{}, false
	}
	v, err := a.SavedViews.SavedViewGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		savedViewNotFound(w)
		return store.SavedView{}, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return store.SavedView{}, false
	}
	switch {
	case !(v.Visibility == store.Shared || v.Owner == p.UserID), !may(p, PermRead, v.Cluster):
		savedViewNotFound(w)
	case limitedToNone(p, v.Cluster):
		writeError(w, http.StatusForbidden, noNamespaceDetail(v.Cluster))
	default:
		return v, true
	}
	return store.SavedView{}, false
}

func (a *API) savedViewGet(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.savedViewsOff(w) {
		return
	}
	if v, ok := a.readView(w, r, p); ok {
		writeJSON(w, http.StatusOK, savedViewEnvelopeOf(p, v))
	}
}

// savedViewWriteRefusal is a change's or a removal's refusal of the view as the store holds it: a person who neither
// sees it nor reads or writes on its cluster is told what a read tells them (404); one who sees it but may not write
// on its cluster is refused as every write is (403); and one who is not its owner is refused (403 owner_only).
func savedViewWriteRefusal(p auth.TokenPayload, v store.SavedViewSummary) *refusal {
	if !(v.Visibility == store.Shared || v.Owner == p.UserID) || (!may(p, PermWrite, v.Cluster) && !may(p, PermRead, v.Cluster)) {
		return &refusal{http.StatusNotFound, errNotFound, "No saved view has this id", map[string]any{"permission": PermWrite, "cluster": v.Cluster}}
	}
	if e := refusalOf(p, PermWrite, v.Cluster); e != nil {
		return e
	}
	if v.Owner != p.UserID {
		return &refusal{http.StatusForbidden, errOwnerOnly, "Only the owner of a saved view changes or removes it", nil}
	}
	return nil
}

// savedViewRemoveRefusal is savedViewWriteRefusal of a removal: an administrator of its cluster also removes another's
// shared view. Changing one stays its owner's.
func savedViewRemoveRefusal(p auth.TokenPayload, v store.SavedViewSummary) *refusal {
	e := savedViewWriteRefusal(p, v)
	if e != nil && e.code == errOwnerOnly && v.Visibility == store.Shared && manages(p, v.Cluster) {
		return nil
	}
	return e
}

func savedViewRemoveCheck(p auth.TokenPayload) store.SavedViewCheck {
	return func(v store.SavedViewSummary) error {
		if e := savedViewRemoveRefusal(p, v); e != nil {
			return e
		}
		return nil
	}
}

func savedViewCheck(p auth.TokenPayload) store.SavedViewCheck {
	return func(v store.SavedViewSummary) error {
		if e := savedViewWriteRefusal(p, v); e != nil {
			return e
		}
		return nil
	}
}

// savedViewBody is what an add sends, and a change (without cluster and signal, which a view keeps).
type savedViewBody struct {
	Cluster    *string         `json:"cluster,omitempty"`
	Signal     *string         `json:"signal,omitempty"`
	Title      *string         `json:"title,omitempty"`
	Visibility *string         `json:"visibility,omitempty"`
	State      json.RawMessage `json:"state,omitempty"`
}

// nestingOf is how deep the JSON text b nests arrays and objects.
func nestingOf(b []byte) int {
	depth, deepest, inString := 0, 0, false
	for i := 0; i < len(b); i++ {
		c := b[i]
		switch {
		case inString:
			if c == '\\' {
				i++
			} else if c == '"' {
				inString = false
			}
		case c == '"':
			inString = true
		case c == '{' || c == '[':
			depth++
			deepest = max(deepest, depth)
		case c == '}' || c == ']':
			depth--
		}
	}
	return deepest
}

// savedViewProblems checks what a body sends: all fields of an add, the fields set of a change.
func savedViewProblems(b *savedViewBody, adding bool) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	if adding {
		switch {
		case b.Cluster == nil || *b.Cluster == "":
			add("cluster", `is required (a cluster ID or "*")`)
		case utf8.RuneCountInString(*b.Cluster) > maxSavedViewCluster:
			add("cluster", fmt.Sprintf("must be at most %d characters", maxSavedViewCluster))
		case strings.ContainsRune(*b.Cluster, 0):
			add("cluster", model.NulMessage)
		}
		if b.Signal == nil || !slices.Contains(store.SavedViewSignals, *b.Signal) {
			add("signal", "must be one of "+strings.Join(store.SavedViewSignals, ", "))
		}
		if b.Title == nil {
			add("title", "is required")
		}
		if b.State == nil {
			add("state", "is required (a JSON object)")
		}
	} else {
		if b.Cluster != nil {
			add("cluster", "cannot be changed")
		}
		if b.Signal != nil {
			add("signal", "cannot be changed")
		}
		if b.Title == nil && b.Visibility == nil && b.State == nil {
			add("", "sets nothing: send title, visibility or state")
		}
	}
	if b.Title != nil {
		trimmed := strings.TrimSpace(*b.Title)
		b.Title = &trimmed
		switch {
		case trimmed == "":
			add("title", "must not be empty")
		case utf8.RuneCountInString(trimmed) > store.MaxSavedViewTitle:
			add("title", fmt.Sprintf("must be at most %d characters", store.MaxSavedViewTitle))
		case strings.ContainsRune(trimmed, 0):
			add("title", model.NulMessage)
		}
	}
	if b.Visibility != nil && *b.Visibility != store.Private && *b.Visibility != store.Shared {
		add("visibility", "must be private or shared")
	}
	if b.State != nil {
		trimmed := bytes.TrimSpace(b.State)
		switch {
		case len(trimmed) == 0 || trimmed[0] != '{':
			add("state", "must be a JSON object")
		case len(trimmed) > store.MaxSavedViewStateBytes:
			add("state", fmt.Sprintf("must be at most %d bytes", store.MaxSavedViewStateBytes))
		case bytes.Contains(bytes.ToLower(trimmed), []byte(`\u0000`)):
			add("state", model.NulMessage)
		case nestingOf(trimmed) > maxSavedViewDepth:
			add("state", fmt.Sprintf("must nest at most %d levels", maxSavedViewDepth))
		}
		b.State = trimmed
	}
	return problems
}

// pinsProblems checks the state of a set of log pins, and that it is what its title, signal and visibility say: the
// signal is logs, the title is "log-pins:" and the visibility, and the state holds the pins and nothing else.
func pinsProblems(title, signal, visibility string, state []byte) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	if signal != "logs" {
		add("signal", "of a set of log pins must be logs")
	}
	if title != pinsTitle+visibility {
		add("title", fmt.Sprintf("of a set of log pins must be %q", pinsTitle+visibility))
	}
	var o map[string]json.RawMessage
	if err := json.Unmarshal(state, &o); err != nil {
		return append(problems, model.Problem{Path: "state", Message: "must be a JSON object"})
	}
	for k := range o {
		if k != "pins" {
			add("state."+k, `is not allowed: the state of log pins holds "pins" alone`)
		}
	}
	var pins []struct {
		Field *string `json:"field"`
		Value *string `json:"value"`
	}
	if err := json.Unmarshal(o["pins"], &pins); err != nil {
		return append(problems, model.Problem{Path: "state.pins", Message: `must be a list of {"field", "value"}`})
	}
	if len(pins) > MaxPins {
		add("state.pins", fmt.Sprintf("must hold at most %d pins", MaxPins))
	}
	for i, pin := range pins {
		at := fmt.Sprintf("state.pins[%d]", i)
		switch {
		case pin.Field == nil:
			add(at+".field", "is required")
		case !slices.Contains(pinLabels, *pin.Field) && !(strings.HasPrefix(*pin.Field, pinJSONPrefix) && len(*pin.Field) > len(pinJSONPrefix)):
			add(at+".field", "must be one of "+strings.Join(pinLabels, ", ")+" or a json. path")
		case utf8.RuneCountInString(*pin.Field) > maxPinField:
			add(at+".field", fmt.Sprintf("must be at most %d characters", maxPinField))
		case strings.ContainsRune(*pin.Field, 0):
			add(at+".field", model.NulMessage)
		}
		if pin.Value != nil {
			switch {
			case utf8.RuneCountInString(*pin.Value) > maxPinValue:
				add(at+".value", fmt.Sprintf("must be at most %d characters", maxPinValue))
			case strings.ContainsRune(*pin.Value, 0):
				add(at+".value", model.NulMessage)
			}
		}
	}
	return problems
}

// notPinsProblems: a saved view that is no set of log pins takes neither their title nor their state.
func notPinsProblems(title string, state []byte) []model.Problem {
	var problems []model.Problem
	if strings.HasPrefix(strings.ToLower(title), pinsTitle) {
		problems = append(problems, model.Problem{Path: "title", Message: fmt.Sprintf("must not start with %q: that is the title of a set of log pins", pinsTitle)})
	}
	if store.StateHoldsPins(state) {
		problems = append(problems, model.Problem{Path: "state.pins", Message: "is the state of a set of log pins, which a saved view is not"})
	}
	return problems
}

func (w *write) savedViewInvalid(rw http.ResponseWriter, problems []model.Problem) {
	w.store(nil, map[string]any{"problems": len(problems)}, errInvalid)
	writeJSON(rw, http.StatusBadRequest, map[string]any{"detail": "The saved view is not valid", "problems": problems})
}

// beginSavedView is a write's audit row, for a target that is a saved view.
func (a *API) beginSavedView(r *http.Request, p auth.TokenPayload, action string) *write {
	row := a.begin(r, p, action)
	row.rec.TargetType = "saved_view"
	return row
}

// failSavedView answers the store's refusals of a write; it says whether err was one.
func failSavedView(w http.ResponseWriter, row *write, err error) bool {
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "No saved view has this id", nil)
	case errors.Is(err, store.ErrSavedViewNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, "Another of your saved views on this cluster and signal has this title", nil)
	case errors.Is(err, store.ErrSavedViewLimit):
		row.fail(w, http.StatusConflict, errSavedViewLimit,
			fmt.Sprintf("You keep %d saved views, the most you may; remove one first", store.MaxSavedViewsPerOwner), nil)
	default:
		return false
	}
	return true
}

func (a *API) savedViewCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.savedViewsOff(w) {
		return
	}
	row := a.beginSavedView(r, p, ActionSavedViewCreate)
	var body savedViewBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if body.Cluster != nil && *body.Cluster != "" {
		row.rec.Cluster = auditCluster(*body.Cluster)
		if row.refuse(w, p, PermWrite, *body.Cluster) {
			return
		}
	}
	if problems := savedViewProblems(&body, true); len(problems) > 0 {
		row.savedViewInvalid(w, problems)
		return
	}
	visibility := store.Private
	if body.Visibility != nil {
		visibility = *body.Visibility
	}
	var kind []model.Problem
	if store.StateHoldsPins(body.State) {
		kind = pinsProblems(*body.Title, *body.Signal, visibility, body.State)
	} else {
		kind = notPinsProblems(*body.Title, body.State)
	}
	if len(kind) > 0 {
		row.savedViewInvalid(w, kind)
		return
	}
	v := store.SavedView{ID: a.NewID(), Owner: p.UserID, Cluster: *body.Cluster, Signal: *body.Signal, Title: *body.Title, Visibility: visibility, State: body.State}
	row.target(v.ID, v.Cluster)
	stored, err := a.SavedViews.SavedViewCreate(r.Context(), v)
	switch {
	case failSavedView(w, row, err):
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(nil, savedViewFacts(stored), "")
		writeJSON(w, http.StatusCreated, savedViewEnvelopeOf(p, stored))
	}
}

// writeView is the view of the route's id for a change or a removal: 400 for an id that is no UUID, and the refusals of
// refuses on the row as read (the store checks the row it holds again).
func (a *API) writeView(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write,
	refuses func(auth.TokenPayload, store.SavedViewSummary) *refusal) (store.SavedView, bool) {
	id := chi.URLParam(r, "view")
	row.rec.TargetID = id
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, "The id is not a saved view's id: a UUID", nil)
		return store.SavedView{}, false
	}
	v, err := a.SavedViews.SavedViewGet(r.Context(), id)
	if err != nil {
		if !failSavedView(w, row, err) {
			row.store(nil, nil, err.Error())
			response.InternalError(w, r, err)
		}
		return store.SavedView{}, false
	}
	row.target(v.ID, v.Cluster)
	if e := refuses(p, v.SummaryOf()); e != nil {
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.SavedView{}, false
	}
	return v, true
}

func (a *API) savedViewUpdate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.savedViewsOff(w) {
		return
	}
	row := a.beginSavedView(r, p, ActionSavedViewUpdate)
	current, ok := a.writeView(w, r, p, row, savedViewWriteRefusal)
	if !ok {
		return
	}
	var body savedViewBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if problems := savedViewProblems(&body, false); len(problems) > 0 {
		row.savedViewInvalid(w, problems)
		return
	}
	// a set of log pins keeps its title in step with its visibility; no other view takes the title or the state of one
	var kind []model.Problem
	if current.IsPins() {
		visibility := current.Visibility
		if body.Visibility != nil {
			visibility = *body.Visibility
		}
		title, state := pinsTitle+visibility, current.State
		if body.Title != nil && *body.Title != title {
			kind = append(kind, model.Problem{Path: "title", Message: fmt.Sprintf("of a set of log pins is %q: it is not changed by hand", title)})
		}
		if body.State != nil {
			state = body.State
		}
		kind = append(kind, pinsProblems(title, current.Signal, visibility, state)...)
		body.Title = &title
	} else {
		title := ""
		if body.Title != nil {
			title = *body.Title
		}
		kind = notPinsProblems(title, body.State)
	}
	if len(kind) > 0 {
		row.savedViewInvalid(w, kind)
		return
	}
	before, after, err := a.SavedViews.SavedViewUpdate(r.Context(), current.ID,
		store.SavedViewPatch{Title: body.Title, Visibility: body.Visibility, State: body.State}, savedViewCheck(p))
	switch {
	case failSavedView(w, row, err):
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(savedViewFacts(before), savedViewFacts(after), "")
		writeJSON(w, http.StatusOK, savedViewEnvelopeOf(p, after))
	}
}

func (a *API) savedViewDelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.savedViewsOff(w) {
		return
	}
	row := a.beginSavedView(r, p, ActionSavedViewDelete)
	current, ok := a.writeView(w, r, p, row, savedViewRemoveRefusal)
	if !ok {
		return
	}
	// A delete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	gone, err := a.SavedViews.SavedViewDelete(r.Context(), current.ID, savedViewRemoveCheck(p))
	switch {
	case failSavedView(w, row, err):
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		before := savedViewFacts(gone)
		if gone.Owner != p.UserID {
			before["owner_user_id"] = gone.Owner
		}
		row.store(before, nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}
