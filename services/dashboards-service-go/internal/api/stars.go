package api

// The personal marks on the dashboard list: the dashboards a person starred and the ones they opened last. A mark is the
// signed-in person's own (no route takes a user), asks only what a read of the dashboard asks, and leaves no audit row
// (it is a display setting, not a change of a dashboard). The routes: PUT and DELETE /{id}/star, GET /recent; the list
// takes starred=1 (the person's stars alone), stars_first=1 (them before the others) and author=<user id>.

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// maxAuthor is the longest user id a list's author may name.
const maxAuthor = 255

// maxUID is the longest Grafana dashboard uid a list may ask for (Grafana's own limit is 40).
const maxUID = 128

func (a *API) starRoutes(r chi.Router) {
	r.Get("/recent", a.recent)
	r.Put("/{id}/star", a.star)
	r.Delete("/{id}/star", a.unstar)
}

// flag reads a yes of a query parameter: 1 or true.
func flag(v string) bool { return v == "1" || v == "true" }

func (a *API) marksOff(w http.ResponseWriter) bool {
	if a.Marks == nil {
		writeError(w, http.StatusNotFound, "Stars are not served here")
		return true
	}
	return false
}

// noBody refuses a body that is not empty or {} (a star route reads none), and says whether it did.
func noBody(w http.ResponseWriter, r *http.Request) bool {
	err := decode(r, &struct{}{})
	switch {
	case err == nil || errors.Is(err, io.EOF):
		return false
	case limits.TooLarge(err):
		writeError(w, http.StatusRequestEntityTooLarge, bodyTooLargeDetail(err, limits.DefaultMaxBody))
	default:
		writeError(w, http.StatusBadRequest, "is not a JSON body of this route: "+err.Error())
	}
	return true
}

func (a *API) star(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.marksOff(w) || noBody(w, r) {
		return
	}
	d, ok := a.readOne(w, r, p)
	if !ok {
		return
	}
	switch err := a.Marks.StarSet(r.Context(), p.UserID, d.Doc.Metadata.ID); {
	case errors.Is(err, store.ErrNotFound):
		notFound(w)
	case errors.Is(err, store.ErrStarLimit):
		writeError(w, http.StatusConflict, "You already star the most dashboards you may")
	case err != nil:
		response.InternalError(w, r, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// unstar removes the person's own star; it asks no read of the dashboard, so a star of a dashboard the person can no
// longer read can still be taken off.
func (a *API) unstar(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.marksOff(w) || noBody(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, badIDDetail)
		return
	}
	if err := a.Marks.StarClear(r.Context(), p.UserID, id); err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// recentEnvelope is a recent view as the API answers it: the dashboard as the list shows it and the time of the last open.
type recentEnvelope struct {
	summary
	ViewedAt time.Time `json:"viewed_at"`
}

func (a *API) recent(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.marksOff(w) {
		return
	}
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	rows, err := a.Marks.RecentList(r.Context(), p.UserID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if len(rows) > 0 && rows[0].NoFolderLists {
		noFolderLists(r.Context(), p)
	}
	items := []recentEnvelope{}
	for _, v := range rows {
		d := v.Summary
		if !a.mayList(r.Context(), p, d) { // what the person may read now, as the list reads it
			continue
		}
		tags := d.Tags
		if tags == nil {
			tags = []string{}
		}
		items = append(items, recentEnvelope{summary: summary{ID: d.ID, Name: d.Name, Title: d.Title, Folder: d.Folder, Tags: tags,
			Scope: d.Scope, Visibility: d.Visibility, Owner: d.Owner, EditAccess: d.EditAccess, CanEdit: a.canEdit(r.Context(), p, summaryFacts(d)), Version: d.Version, UpdatedAt: d.UpdatedAt, Provisioned: a.provisionedOf(d.Provision)}, ViewedAt: v.ViewedAt})
	}
	answer := map[string]any{"items": items, "total": len(items)}
	if teamsUnread(r.Context()) {
		answer["teams_unread"] = true
	}
	writeJSON(w, http.StatusOK, answer)
}

// noteOpened notes that p opened dashboard id, best effort: a failure is logged and the read goes on.
func (a *API) noteOpened(r *http.Request, p auth.TokenPayload, id string) {
	if a.Marks == nil || p.UserID == "" {
		return
	}
	if err := a.Marks.RecentTouch(r.Context(), p.UserID, id); err != nil {
		slog.Warn("recent view not noted", "err", err)
	}
}
