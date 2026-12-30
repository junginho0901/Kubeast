package api

// The hand-written annotations: a note a person leaves on a dashboard's time axis, that everyone who reads the dashboard
// sees. The routes are under /api/v1/dashboards/{id}/annotations: a read asks what a read of the dashboard asks, an add,
// a change and a delete ask what a change of the dashboard asks (a dashboard's writer may do them to any note of it), each
// write leaves a dashboard.annotation.* audit row, on success and on failure, that holds counts and times, never the
// note's text.

import (
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the annotations (docs/audit-log-plan.md §5-2).
const (
	ActionAnnotationCreate = "dashboard.annotation.create"
	ActionAnnotationUpdate = "dashboard.annotation.update"
	ActionAnnotationDelete = "dashboard.annotation.delete"
)

const (
	errAnnotationLimit = "annotation_limit"
	// maxAnnotationPanel is the longest panel name a note may name.
	maxAnnotationPanel = 128
	// maxAnnotationSpan is the longest range a note may span.
	maxAnnotationSpan = 366 * 24 * time.Hour
)

// The times a note may stand at.
var (
	annotationEarliest = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	annotationLatest   = time.Date(2100, 1, 1, 0, 0, 0, 0, time.UTC)
)

func (a *API) annotationRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/{id}/annotations", a.annotationList)
	r.With(writable).Post("/{id}/annotations", a.annotationCreate)
	r.With(writable).Put("/{id}/annotations/{annotation}", a.annotationUpdate)
	r.With(writable).Delete("/{id}/annotations/{annotation}", a.annotationDelete)
}

// annotationEnvelope is a note as the API answers it.
type annotationEnvelope struct {
	ID        string     `json:"id"`
	Panel     string     `json:"panel,omitempty"`
	Time      time.Time  `json:"time"`
	TimeEnd   *time.Time `json:"time_end,omitempty"`
	Text      string     `json:"text"`
	Tags      []string   `json:"tags"`
	Author    string     `json:"author_user_id"`
	CreatedAt time.Time  `json:"created_at"`
	// UpdatedBy and UpdatedAt are left out for a note nobody changed.
	UpdatedBy string     `json:"updated_by_user_id,omitempty"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

func annotationEnvelopeOf(n store.Annotation) annotationEnvelope {
	tags := n.Tags
	if tags == nil {
		tags = []string{}
	}
	return annotationEnvelope{ID: n.ID, Panel: n.Panel, Time: n.At, TimeEnd: n.End, Text: n.Text, Tags: tags, Author: n.Author, CreatedAt: n.CreatedAt,
		UpdatedBy: n.UpdatedBy, UpdatedAt: n.UpdatedAt}
}

// annotationFacts is what an audit row holds of a note: where it stands and how long it is, never its text or tags.
func annotationFacts(n store.Annotation) map[string]any {
	facts := map[string]any{"annotation_id": n.ID, "panel": n.Panel, "time": n.At.UTC().Format(time.RFC3339), "range": n.End != nil,
		"text_chars": utf8.RuneCountInString(n.Text), "tags": len(n.Tags), "author": n.Author}
	if n.End != nil {
		facts["time_end"] = n.End.UTC().Format(time.RFC3339)
	}
	return facts
}

func (a *API) annotationsOff(w http.ResponseWriter) bool {
	if a.Annotations == nil {
		writeError(w, http.StatusNotFound, "Annotations are not served here")
		return true
	}
	return false
}

func (a *API) annotationList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.annotationsOff(w) {
		return
	}
	d, ok := a.readOne(w, r, p)
	if !ok {
		return
	}
	q := store.AnnotationQuery{DashboardID: d.Doc.Metadata.ID, Limit: store.MaxAnnotationRead}
	qv := r.URL.Query()
	for name, into := range map[string]*time.Time{"from": &q.From, "to": &q.To} {
		if raw := qv.Get(name); raw != "" {
			t, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				writeError(w, http.StatusBadRequest, name+" is not a time (RFC 3339)")
				return
			}
			*into = t
		}
	}
	if !q.From.IsZero() && !q.To.IsZero() && q.To.Before(q.From) {
		writeError(w, http.StatusBadRequest, "to is before from")
		return
	}
	if raw := qv.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "limit is not a number of 1 or more")
			return
		}
		q.Limit = min(n, store.MaxAnnotationRead)
	}
	found, more, err := a.Annotations.AnnotationList(r.Context(), q)
	if errors.Is(err, store.ErrNotFound) {
		notFound(w)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := make([]annotationEnvelope, 0, len(found))
	for _, n := range found {
		items = append(items, annotationEnvelopeOf(n))
	}
	writeJSON(w, http.StatusOK, map[string]any{"annotations": items, "more": more})
}

// annotationBody is what an add sends.
type annotationBody struct {
	Panel   string     `json:"panel,omitempty"`
	Time    time.Time  `json:"time"`
	TimeEnd *time.Time `json:"time_end,omitempty"`
	Text    string     `json:"text"`
	Tags    []string   `json:"tags,omitempty"`
}

// annotationProblems checks a body as an add would, against the panels the dashboard has.
func annotationProblems(b *annotationBody, panels map[string]model.Panel) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	b.Text = strings.TrimSpace(b.Text)
	if b.Text == "" {
		add("text", "is required")
	}
	if utf8.RuneCountInString(b.Text) > store.MaxAnnotationText {
		add("text", fmt.Sprintf("must be at most %d characters", store.MaxAnnotationText))
	}
	if strings.ContainsRune(b.Text, 0) {
		add("text", model.NulMessage)
	}
	switch {
	case b.Time.IsZero():
		add("time", "is required (RFC 3339)")
	case b.Time.Before(annotationEarliest) || !b.Time.Before(annotationLatest):
		add("time", "must be between the years 2000 and 2099")
	}
	if b.TimeEnd != nil {
		switch {
		case b.TimeEnd.Before(b.Time):
			add("time_end", "must not be before time")
		case b.TimeEnd.Sub(b.Time) > maxAnnotationSpan:
			add("time_end", "must be at most 366 days after time")
		case !b.TimeEnd.Before(annotationLatest):
			add("time_end", "must be before the year 2100")
		}
	}
	if b.Panel != "" {
		if utf8.RuneCountInString(b.Panel) > maxAnnotationPanel {
			add("panel", fmt.Sprintf("must be at most %d characters", maxAnnotationPanel))
		} else if _, ok := panels[b.Panel]; !ok {
			add("panel", "is not a panel of the dashboard")
		}
	}
	if len(b.Tags) > store.MaxAnnotationTags {
		add("tags", fmt.Sprintf("must be at most %d", store.MaxAnnotationTags))
	}
	for i, tag := range b.Tags {
		path := fmt.Sprintf("tags[%d]", i)
		b.Tags[i] = strings.TrimSpace(tag)
		switch {
		case b.Tags[i] == "":
			add(path, "must not be empty")
		case utf8.RuneCountInString(b.Tags[i]) > store.MaxAnnotationTag:
			add(path, fmt.Sprintf("must be at most %d characters", store.MaxAnnotationTag))
		case strings.ContainsRune(b.Tags[i], 0):
			add(path, model.NulMessage)
		}
	}
	return problems
}

func (w *write) annotationInvalid(rw http.ResponseWriter, problems []model.Problem) {
	w.store(nil, map[string]any{"problems": len(problems)}, errInvalid)
	writeJSON(rw, http.StatusBadRequest, map[string]any{"detail": "The annotation is not valid", "problems": problems})
}

func (a *API) annotationCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.annotationsOff(w) {
		return
	}
	row := a.begin(r, p, ActionAnnotationCreate)
	current, ok := a.writeOne(w, r, p, row)
	if !ok {
		return
	}
	if !readsToWrite(w, p, row, current) {
		return
	}
	var body annotationBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if problems := annotationProblems(&body, current.Doc.Spec.Panels); len(problems) > 0 {
		row.annotationInvalid(w, problems)
		return
	}
	n := store.Annotation{ID: a.NewID(), DashboardID: current.Doc.Metadata.ID, Panel: body.Panel, At: body.Time.UTC(), Text: body.Text,
		Tags: body.Tags, Author: p.UserID}
	if body.TimeEnd != nil {
		end := body.TimeEnd.UTC()
		n.End = &end
	}
	stored, err := a.Annotations.AnnotationCreate(r.Context(), n, checked(func(h store.Held) *refusal { return a.stillWritable(r.Context(), p, h) }))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.store(nil, nil, errNotFound)
		notFound(w)
	case errors.Is(err, store.ErrAnnotationLimit):
		row.fail(w, http.StatusConflict, errAnnotationLimit,
			fmt.Sprintf("The dashboard holds %d annotations, the most it may; remove one first", store.MaxAnnotationsPerDashboard), nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(nil, annotationFacts(stored), "")
		writeJSON(w, http.StatusCreated, annotationEnvelopeOf(stored))
	}
}

// invalidNote is a change's problems, found against the stored note.
type invalidNote struct{ problems []model.Problem }

func (e *invalidNote) Error() string { return errInvalid }

// annotationUpdate rewrites a note with a body as an add's. Who made it and when stay; who changed it and when are kept
// apart. A panel the dashboard no longer has is taken as long as it is the one the note already names.
func (a *API) annotationUpdate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.annotationsOff(w) {
		return
	}
	row := a.begin(r, p, ActionAnnotationUpdate)
	current, ok := a.writeOne(w, r, p, row)
	if !ok {
		return
	}
	if !readsToWrite(w, p, row, current) {
		return
	}
	var body annotationBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	id := chi.URLParam(r, "annotation")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, "The id is not an annotation's id: a UUID", nil)
		return
	}
	check := checked(func(h store.Held) *refusal { return a.stillWritable(r.Context(), p, h) })
	before, after, err := a.Annotations.AnnotationUpdate(r.Context(), current.Doc.Metadata.ID, id, check, func(old store.Annotation) (store.Annotation, error) {
		panels := current.Doc.Spec.Panels
		if old.Panel != "" && body.Panel == old.Panel {
			panels = maps.Clone(panels)
			if panels == nil {
				panels = map[string]model.Panel{}
			}
			panels[old.Panel] = model.Panel{}
		}
		if problems := annotationProblems(&body, panels); len(problems) > 0 {
			return old, &invalidNote{problems}
		}
		old.Panel, old.At, old.End, old.Text, old.Tags, old.UpdatedBy = body.Panel, body.Time.UTC(), nil, body.Text, body.Tags, p.UserID
		if body.TimeEnd != nil {
			end := body.TimeEnd.UTC()
			old.End = &end
		}
		return old, nil
	})
	var refused *refusal
	var invalid *invalidNote
	switch {
	case errors.As(err, &invalid):
		row.annotationInvalid(w, invalid.problems)
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "No annotation of this dashboard has this id", map[string]any{"annotation_id": id})
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(annotationFacts(before), annotationFacts(after), "")
		writeJSON(w, http.StatusOK, annotationEnvelopeOf(after))
	}
}

func (a *API) annotationDelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.annotationsOff(w) {
		return
	}
	row := a.begin(r, p, ActionAnnotationDelete)
	current, ok := a.writeOne(w, r, p, row)
	if !ok {
		return
	}
	// A delete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	id := chi.URLParam(r, "annotation")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, "The id is not an annotation's id: a UUID", nil)
		return
	}
	gone, err := a.Annotations.AnnotationDelete(r.Context(), current.Doc.Metadata.ID, id, checked(func(h store.Held) *refusal { return a.stillWritable(r.Context(), p, h) }))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "No annotation of this dashboard has this id", map[string]any{"annotation_id": id})
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(annotationFacts(gone), nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}
