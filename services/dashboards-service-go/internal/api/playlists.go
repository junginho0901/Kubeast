package api

// The playlists: an ordered list of dashboards that a screen plays one after the other, each for a set time (the
// interval, at least 30 seconds). The routes are under /api/v1/dashboards/playlists, so the gateway's location for the
// module takes them. A playlist has a cluster as a library panel does: a read asks resource.dashboard.read there and a
// write resource.dashboard.write there, by a grant not limited to namespaces; a private playlist is its owner's alone.
// A playlist names dashboards and holds nothing of them: a read leaves out (and counts) the dashboards the reader may
// not read, a write names only dashboards its writer may read, and playing one reads each dashboard through the
// dashboard's own route, with that route's checks. Every write leaves a dashboard.playlist.* audit row.

import (
	"context"
	"errors"
	"fmt"
	"io"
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

// The audit actions of the playlists (docs/audit-log-plan.md §5-2).
const (
	ActionPlaylistCreate = "dashboard.playlist.create"
	ActionPlaylistUpdate = "dashboard.playlist.update"
	ActionPlaylistDelete = "dashboard.playlist.delete"
)

const (
	// defaultPlaylistInterval is the interval a playlist made with none gets, in seconds.
	defaultPlaylistInterval = 60
	playlistNotFoundDetail  = "No playlist has this id"
	playlistViewOnlyDetail  = "It is view only for others: only its owner or an administrator changes or deletes it. Ask one of them"
)

func (a *API) playlistRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/playlists", a.playlistList)
	r.Get("/playlists/{id}", a.playlistGet)
	r.With(writable).Post("/playlists", a.playlistCreate)
	r.With(writable).Put("/playlists/{id}", a.playlistUpdate)
	r.With(writable).Delete("/playlists/{id}", a.playlistDelete)
}

type playlistItemEnvelope struct {
	DashboardID string `json:"dashboard_id"`
	Title       string `json:"title"`
	Folder      string `json:"folder"`
}

// playlistEnvelope is a playlist as the API answers it. Hidden is how many of its dashboards the reader may not read,
// and Gone how many were deleted since; neither is named.
type playlistEnvelope struct {
	ID              string                 `json:"id"`
	Name            string                 `json:"name"`
	Cluster         string                 `json:"cluster"`
	Visibility      string                 `json:"visibility"`
	Owner           string                 `json:"owner_user_id"`
	IntervalSeconds int                    `json:"interval_seconds"`
	Version         int                    `json:"version"`
	Items           []playlistItemEnvelope `json:"items"`
	Hidden          int                    `json:"hidden"`
	Gone            int                    `json:"gone"`
	// EditAccess and CanEdit are a dashboard's (envelope).
	EditAccess string    `json:"edit_access"`
	CanEdit    bool      `json:"can_edit"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

// mayPlay says whether p may read a playlist's dashboard, as a read of the dashboard itself decides it.
func (a *API) mayPlay(ctx context.Context, p auth.TokenPayload, it store.PlaylistItem) bool {
	return a.seen(ctx, p, itemFacts(it)) && may(p, PermRead, it.Cluster) && !limitedToNone(p, it.Cluster)
}

func (a *API) playlistEnvelopeOf(ctx context.Context, p auth.TokenPayload, l store.Playlist) playlistEnvelope {
	e := playlistEnvelope{ID: l.ID, Name: l.Name, Cluster: l.Cluster, Visibility: l.Visibility, Owner: l.Owner,
		IntervalSeconds: l.IntervalSeconds, Version: l.Version, Items: []playlistItemEnvelope{}, Gone: l.Gone,
		EditAccess: l.EditAccess, CanEdit: a.canEdit(ctx, p, playlistRowFacts(l.Owner, l.Visibility, l.EditAccess, l.Cluster)),
		CreatedAt: l.CreatedAt, UpdatedAt: l.UpdatedAt}
	for _, it := range l.Items {
		if !a.mayPlay(ctx, p, it) {
			e.Hidden++
			continue
		}
		e.Items = append(e.Items, playlistItemEnvelope{DashboardID: it.DashboardID, Title: it.Title, Folder: *it.Folder})
	}
	return e
}

type playlistSummary struct {
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Cluster         string    `json:"cluster"`
	Visibility      string    `json:"visibility"`
	Owner           string    `json:"owner_user_id"`
	IntervalSeconds int       `json:"interval_seconds"`
	Items           int       `json:"items"`
	Version         int       `json:"version"`
	EditAccess      string    `json:"edit_access"`
	CanEdit         bool      `json:"can_edit"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// playlistRowFacts is the facts of a playlist, which is private or shared and in no folder.
func playlistRowFacts(owner, visibility, editAccess, cluster string) rowFacts {
	folder := ""
	f := newRowFacts(owner, visibility, editAccess, cluster, &folder, nil, nil)
	f.Lists = []store.Folder{}
	return f
}

// playlistFacts is what an audit row holds of a playlist: its settings and the ids of its dashboards, never a title.
func playlistFacts(l store.Playlist) map[string]any {
	ids := make([]string, 0, len(l.ItemIDs))
	ids = append(ids, l.ItemIDs...)
	if len(ids) == 0 {
		for _, it := range l.Items {
			ids = append(ids, it.DashboardID)
		}
	}
	return map[string]any{"name": l.Name, "cluster": l.Cluster, "visibility": l.Visibility, "interval_seconds": l.IntervalSeconds,
		"version": l.Version, "items": len(ids), "dashboard_ids": ids, "edit_access": l.EditAccess}
}

func (a *API) playlistsOff(w http.ResponseWriter) bool {
	if a.Playlists == nil {
		writeError(w, http.StatusNotFound, "Playlists are not served here")
		return true
	}
	return false
}

func playlistNotFound(w http.ResponseWriter) {
	writeError(w, http.StatusNotFound, playlistNotFoundDetail)
}

func (a *API) playlistList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.playlistsOff(w) {
		return
	}
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	limit := a.ListLimit
	if limit <= 0 || limit > store.DefaultPlaylistListLimit {
		limit = store.DefaultPlaylistListLimit
	}
	qv := r.URL.Query()
	if raw := qv.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "limit is not a number of 1 or more")
			return
		}
		limit = min(limit, n)
	}
	rows, more, err := a.Playlists.PlaylistList(r.Context(), store.PlaylistListQuery{Viewer: p.UserID, Clusters: readableClusters(p), Text: qv.Get("q"), Limit: limit})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := []playlistSummary{}
	for _, l := range rows {
		if !mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster) {
			continue // the store's filter is the rule's; this is the rule itself
		}
		items = append(items, playlistSummary{ID: l.ID, Name: l.Name, Cluster: l.Cluster, Visibility: l.Visibility, Owner: l.Owner,
			IntervalSeconds: l.IntervalSeconds, Items: l.Items, Version: l.Version, UpdatedAt: l.UpdatedAt,
			EditAccess: l.EditAccess, CanEdit: a.canEdit(r.Context(), p, playlistRowFacts(l.Owner, l.Visibility, l.EditAccess, l.Cluster))})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items), "more": more})
}

// readPlaylist is the playlist of the route's id for a read: 400 for an id that is no UUID, 404 for none, another's
// private one or without read on its cluster, 403 for a grant there limited to no namespace.
func (a *API) readPlaylist(w http.ResponseWriter, r *http.Request, p auth.TokenPayload) (store.Playlist, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		writeError(w, http.StatusBadRequest, "The id is not a playlist's id: a UUID")
		return store.Playlist{}, false
	}
	l, err := a.Playlists.PlaylistGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		playlistNotFound(w)
		return store.Playlist{}, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return store.Playlist{}, false
	}
	switch {
	case !(l.Visibility == store.Shared || l.Owner == p.UserID), !may(p, PermRead, l.Cluster):
		playlistNotFound(w)
	case limitedToNone(p, l.Cluster):
		writeError(w, http.StatusForbidden, noNamespaceDetail(l.Cluster))
	default:
		return l, true
	}
	return store.Playlist{}, false
}

func (a *API) playlistGet(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.playlistsOff(w) {
		return
	}
	if l, ok := a.readPlaylist(w, r, p); ok {
		writeJSON(w, http.StatusOK, a.playlistEnvelopeOf(r.Context(), p, l))
	}
}

// playlistBody is what a create or an update sends.
type playlistBody struct {
	Name            string   `json:"name"`
	Cluster         string   `json:"cluster"`
	Visibility      string   `json:"visibility,omitempty"`
	IntervalSeconds int      `json:"interval_seconds,omitempty"`
	Dashboards      []string `json:"dashboards"`
	// Version is the version an update was read at.
	Version int `json:"version,omitempty"`
	// EditAccess is a dashboard's; an update that leaves it out keeps it.
	EditAccess *string `json:"edit_access,omitempty"`
}

// playlistProblems checks a body as a save would: the lengths of what a person types, the interval and the list of ids.
func playlistProblems(b *playlistBody) []model.Problem {
	var problems []model.Problem
	add := func(path, msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
	b.Name = strings.TrimSpace(b.Name)
	if b.Name == "" {
		add("name", "is required")
	}
	if utf8.RuneCountInString(b.Name) > maxTitle {
		add("name", fmt.Sprintf("must be at most %d characters", maxTitle))
	}
	if strings.ContainsRune(b.Name, 0) {
		add("name", model.NulMessage)
	}
	if b.Cluster == "" {
		add("cluster", `is required (a cluster ID or "*")`)
	}
	if strings.ContainsRune(b.Cluster, 0) {
		add("cluster", model.NulMessage)
	}
	if b.Visibility != store.Private && b.Visibility != store.Shared {
		add("visibility", `must be "private" or "shared"`)
	}
	if b.IntervalSeconds == 0 {
		b.IntervalSeconds = defaultPlaylistInterval
	}
	if b.IntervalSeconds < store.MinPlaylistInterval || b.IntervalSeconds > store.MaxPlaylistInterval {
		add("interval_seconds", fmt.Sprintf("must be from %d to %d seconds", store.MinPlaylistInterval, store.MaxPlaylistInterval))
	}
	if len(b.Dashboards) > store.MaxPlaylistItems {
		add("dashboards", fmt.Sprintf("must be at most %d", store.MaxPlaylistItems))
	}
	for i, id := range b.Dashboards {
		if !idShape.MatchString(id) {
			add(fmt.Sprintf("dashboards[%d]", i), "is not a dashboard's id: a UUID")
			continue
		}
		b.Dashboards[i] = strings.ToLower(id) // as the store gives ids
	}
	return problems
}

// itemProblems checks that each dashboard of the body is one the writer may read; a dashboard that is not there and
// one the writer may not read answer alike, so a playlist tells nothing of a dashboard that is not theirs.
func (a *API) itemProblems(r *http.Request, p auth.TokenPayload, ids []string) ([]model.Problem, error) {
	heads, err := a.Playlists.PlaylistHeads(r.Context(), ids)
	if err != nil {
		return nil, err
	}
	var problems []model.Problem
	for i, id := range ids {
		it, ok := heads[id]
		if !ok || !a.mayPlay(r.Context(), p, it) {
			problems = append(problems, model.Problem{Path: fmt.Sprintf("dashboards[%d]", i), Message: "is not a dashboard you can read"})
		}
	}
	return problems, nil
}

// keepUnreadable is the dashboards a save stores: the ones the writer sent, in their order, with every dashboard the
// stored playlist holds that the writer may not read left where it was. Such a dashboard is its first author's to remove
// (they read it), so a save by someone who cannot see it neither shows it nor drops it. Returns the list and how many
// were kept.
func (a *API) keepUnreadable(ctx context.Context, p auth.TokenPayload, stored []store.PlaylistItem, sent []string) ([]string, int) {
	out := make([]string, 0, len(stored)+len(sent))
	next, kept := 0, 0
	for _, it := range stored {
		if a.mayPlay(ctx, p, it) {
			if next < len(sent) {
				out = append(out, sent[next])
				next++
			}
			continue
		}
		out = append(out, it.DashboardID)
		kept++
	}
	return append(out, sent[next:]...), kept
}

func (w *write) playlistInvalid(rw http.ResponseWriter, problems []model.Problem) {
	w.store(nil, map[string]any{"problems": len(problems)}, errInvalid)
	writeJSON(rw, http.StatusBadRequest, map[string]any{"detail": "The playlist is not valid", "problems": problems})
}

func (a *API) beginPlaylist(r *http.Request, p auth.TokenPayload, action string) *write {
	row := a.begin(r, p, action)
	row.rec.TargetType = "playlist"
	return row
}

func (a *API) playlistCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.playlistsOff(w) {
		return
	}
	row := a.beginPlaylist(r, p, ActionPlaylistCreate)
	if !holdsAnywhere(p, PermWrite) {
		row.fail(w, http.StatusForbidden, errPermission, "You do not hold "+PermWrite+" on any cluster", map[string]any{"permission": PermWrite})
		return
	}
	var body playlistBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	row.target("", body.Cluster)
	if body.Visibility == "" {
		body.Visibility = store.Private
	}
	problems := append(playlistProblems(&body), editAccessProblems(body.EditAccess)...)
	if len(problems) > 0 {
		row.playlistInvalid(w, problems)
		return
	}
	if row.refuse(w, p, PermWrite, body.Cluster) {
		return
	}
	more, err := a.itemProblems(r, p, body.Dashboards)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(more) > 0 {
		row.playlistInvalid(w, more)
		return
	}
	id := a.NewID()
	row.target(id, body.Cluster)
	stored, err := a.Playlists.PlaylistCreate(r.Context(), store.Playlist{ID: id, Name: body.Name, Cluster: body.Cluster, Owner: p.UserID,
		Visibility: body.Visibility, IntervalSeconds: body.IntervalSeconds, ItemIDs: body.Dashboards, EditAccess: valueOr(body.EditAccess)})
	switch {
	case errors.Is(err, store.ErrPlaylistNameTaken):
		row.fail(w, http.StatusConflict, errNameTaken, fmt.Sprintf("Another of your playlists is named %q", body.Name), nil)
	case errors.Is(err, store.ErrPlaylistItemGone):
		row.playlistInvalid(w, []model.Problem{{Path: "dashboards", Message: "names a dashboard that is no longer there"}})
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		stored.ItemIDs = body.Dashboards
		row.store(nil, playlistFacts(stored), "")
		writeJSON(w, http.StatusCreated, a.playlistEnvelopeOf(r.Context(), p, stored))
	}
}

// playlistStillWritable is a write's check of the playlist row it holds (store.Check), as stillWritable is for a
// dashboard: still one p sees, still writable on its cluster.
func (a *API) playlistStillWritable(ctx context.Context, p auth.TokenPayload, h store.Held) *refusal {
	h.Lists = []store.Folder{} // a playlist is in no folder
	e := a.stillWritable(ctx, p, h)
	switch {
	case e == nil:
	case e.code == errNotFound:
		e.detail = playlistNotFoundDetail
	case e.code == errViewOnly:
		e.detail = playlistViewOnlyDetail
	}
	return e
}

// playlistAccessRefusal is editAccessRefusal of a playlist; to is nil for an update that names none.
func playlistAccessRefusal(p auth.TokenPayload, owner, cluster, from string, to *string) *refusal {
	if to == nil {
		return nil
	}
	e := editAccessRefusal(p, owner, cluster, from, *to)
	if e != nil {
		e.detail = "Only its owner or an administrator of its cluster changes whether others may edit a playlist"
	}
	return e
}

// writePlaylist is the playlist of the route's id for a write: the refusals of writeOne for a dashboard.
func (a *API) writePlaylist(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write) (store.Playlist, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		row.fail(w, http.StatusBadRequest, errInvalid, "The id is not a playlist's id: a UUID", nil)
		return store.Playlist{}, false
	}
	row.target(id, "")
	l, err := a.Playlists.PlaylistGet(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && l.Visibility != store.Shared && l.Owner != p.UserID) {
		row.fail(w, http.StatusNotFound, errNotFound, playlistNotFoundDetail, nil)
		return store.Playlist{}, false
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return store.Playlist{}, false
	}
	row.target(id, l.Cluster)
	if e := storedRefusalOf(p, l.Cluster); e != nil {
		if e.code == errNotFound {
			e.detail = playlistNotFoundDetail
		}
		row.fail(w, e.status, e.code, e.detail, e.after)
		return store.Playlist{}, false
	}
	return l, true
}

// playlistOwnerOnly: the name, cluster and visibility are changed by the owner alone; another writer of a shared
// playlist changes its dashboards and its interval.
func playlistOwnerOnly(p auth.TokenPayload, owner string, from store.Held, to playlistBody) *refusal {
	if owner == p.UserID {
		return nil
	}
	after := map[string]any{"permission": "owner", "cluster": from.Cluster}
	switch {
	case to.Visibility != from.Visibility:
		return &refusal{http.StatusForbidden, errPermission, "Only its owner changes a playlist's visibility", after}
	case to.Name != from.Name:
		return &refusal{http.StatusForbidden, errPermission, "Only its owner renames a playlist", after}
	case clusterKey(to.Cluster) != clusterKey(from.Cluster):
		return &refusal{http.StatusForbidden, errPermission, "Only its owner moves a playlist to another cluster", after}
	}
	return nil
}

func (a *API) playlistUpdate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.playlistsOff(w) {
		return
	}
	row := a.beginPlaylist(r, p, ActionPlaylistUpdate)
	current, ok := a.writePlaylist(w, r, p, row)
	if !ok {
		return
	}
	var body playlistBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	if body.Visibility == "" {
		body.Visibility = current.Visibility
	}
	problems := append(playlistProblems(&body), editAccessProblems(body.EditAccess)...)
	if body.Version < 1 {
		problems = append(problems, model.Problem{Path: "version", Message: "is required: the version the playlist was read at"})
	}
	if len(problems) > 0 {
		row.playlistInvalid(w, problems)
		return
	}
	more, err := a.itemProblems(r, p, body.Dashboards)
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return
	}
	if len(more) > 0 {
		row.playlistInvalid(w, more)
		return
	}
	kept := 0
	body.Dashboards, kept = a.keepUnreadable(r.Context(), p, current.Items, body.Dashboards)
	if len(body.Dashboards) > store.MaxPlaylistItems {
		row.playlistInvalid(w, []model.Problem{{Path: "dashboards", Message: fmt.Sprintf("must be at most %d, with the %d you cannot read that it already holds", store.MaxPlaylistItems, kept)}})
		return
	}
	asked := body.Version
	before := playlistFacts(current)
	check := func(h store.Held) error {
		if e := a.playlistStillWritable(r.Context(), p, h); e != nil {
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
		if e := playlistOwnerOnly(p, h.Owner, h, body); e != nil {
			return e
		}
		if e := playlistAccessRefusal(p, h.Owner, h.Cluster, h.EditAccess, body.EditAccess); e != nil {
			return e
		}
		return nil
	}
	stored, err := a.Playlists.PlaylistUpdate(r.Context(), current.ID, asked, store.Playlist{Name: body.Name, Cluster: body.Cluster,
		Visibility: body.Visibility, IntervalSeconds: body.IntervalSeconds, ItemIDs: body.Dashboards, EditAccess: valueOr(body.EditAccess)}, check)
	var conflict *store.VersionConflict
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.As(err, &conflict):
		row.store(before, map[string]any{"asked": conflict.Asked, "current": conflict.Current}, errVersionConflict)
		writeError(w, http.StatusConflict, fmt.Sprintf("The playlist is at version %d, not %d: read it again", conflict.Current, conflict.Asked))
	case errors.Is(err, store.ErrPlaylistNameTaken):
		row.store(before, nil, errNameTaken)
		answerNameTaken(w, fmt.Sprintf("Another of your playlists is named %q", body.Name))
	case errors.Is(err, store.ErrPlaylistItemGone):
		row.playlistInvalid(w, []model.Problem{{Path: "dashboards", Message: "names a dashboard that is no longer there"}})
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		playlistNotFound(w)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		stored.ItemIDs = body.Dashboards
		after := playlistFacts(stored)
		after["unreadable_kept"] = kept
		row.store(before, after, "")
		writeJSON(w, http.StatusOK, a.playlistEnvelopeOf(r.Context(), p, stored))
	}
}

func (a *API) playlistDelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.playlistsOff(w) {
		return
	}
	row := a.beginPlaylist(r, p, ActionPlaylistDelete)
	current, ok := a.writePlaylist(w, r, p, row)
	if !ok {
		return
	}
	// A delete reads no body: a body that is not empty or {} is refused, with its row.
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return
	}
	before := playlistFacts(current)
	_, err := a.Playlists.PlaylistDelete(r.Context(), current.ID, checked(func(h store.Held) *refusal { return a.playlistStillWritable(r.Context(), p, h) }))
	var refused *refusal
	switch {
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.store(before, nil, errNotFound)
		playlistNotFound(w)
	case err != nil:
		row.store(before, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(before, nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}
