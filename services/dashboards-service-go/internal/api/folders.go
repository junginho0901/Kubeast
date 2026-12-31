package api

// Folder permission lists (docs/dashboards.md, "Folder permissions"): who sees and edits the shared dashboards of a
// folder. An installation's dashboard administrator (PermManage on "*") makes and removes a list; they and those the list
// itself gives "manage" change its lines. What a list opens is access.go's rule; what a save that puts a dashboard into a
// folder is refused is here (placeRefusal). Each change leaves a dashboard.folder.* audit row, on success and on failure.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The audit actions of the folder lists (docs/audit-log-plan.md §5-2).
const (
	ActionFolderCreate = "dashboard.folder.create"
	ActionFolderDelete = "dashboard.folder.delete"
	ActionFolderGrant  = "dashboard.folder.grant"
	ActionFolderRevoke = "dashboard.folder.revoke"
)

const (
	errFolder       = "dashboard_folder"
	errWidens       = "dashboard_widens"
	errFolderExists = "folder_exists"
	errFolderLimit  = "folder_limit"

	folderDetail       = "You may not put a dashboard into this folder: its permission list gives you no edit. Choose another folder, keep the dashboard private, or ask whoever keeps the folder"
	widensOwnerDetail  = "This would show the dashboard to more people: only its owner moves it out of a narrowed folder"
	widensDetail       = "This would show the dashboard to more people than see it now: confirm it"
	widensScreenDetail = "This would show the dashboard to more people: its owner moves it on the screen"

	foldersUnreadDetail = "The folder permissions could not be read: try again"

	// everyonePrincipal is how a route names the line of everyone, which names no one.
	everyonePrincipal = "all"
)

type folderMemoKey struct{}

// folderMemo is the folder lists as they decide the caller's answers, read at most once in a request.
type folderMemo struct {
	once   sync.Once
	viewer string
	lists  []store.Folder
	failed bool
}

// folderAnswer turns an answer made without the lists into 500: a part of what there is, or a refusal made of not
// knowing, is not answered. A write that succeeded keeps its answer.
type folderAnswer struct {
	http.ResponseWriter
	memo           *folderMemo
	get            bool
	wrote, instead bool
}

func (f *folderAnswer) WriteHeader(status int) {
	if f.wrote {
		return
	}
	f.wrote = true
	if f.memo.failed && status < 500 && (f.get || status >= 400) {
		f.instead = true
		writeError(f.ResponseWriter, http.StatusInternalServerError, foldersUnreadDetail)
		return
	}
	f.ResponseWriter.WriteHeader(status)
}

func (f *folderAnswer) Write(b []byte) (int, error) {
	if !f.wrote {
		f.WriteHeader(http.StatusOK)
	}
	if f.instead {
		return len(b), nil
	}
	return f.ResponseWriter.Write(b)
}

func (f *folderAnswer) Unwrap() http.ResponseWriter { return f.ResponseWriter }

// withFolderMemo gives a request room to remember the folder lists.
func withFolderMemo(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m := &folderMemo{}
		next.ServeHTTP(&folderAnswer{ResponseWriter: w, memo: m, get: r.Method == http.MethodGet},
			r.WithContext(context.WithValue(r.Context(), folderMemoKey{}, m)))
	})
}

// folderLists is every folder list as it decides what p is given (store.FolderStore.FolderRules): it holds no line that
// names another. False when they could not be read, and then nothing is opened by not having them.
func (a *API) folderLists(ctx context.Context, p auth.TokenPayload) ([]store.Folder, bool) {
	if a.Folders == nil {
		return nil, true
	}
	read := func() ([]store.Folder, bool) {
		lists, err := a.Folders.FolderRules(ctx, p.UserID)
		if err != nil {
			slog.Warn("the folder lists could not be read", "error", err)
			return nil, true
		}
		return lists, false
	}
	m, ok := ctx.Value(folderMemoKey{}).(*folderMemo)
	if !ok {
		lists, failed := read()
		return lists, !failed
	}
	m.once.Do(func() {
		m.viewer = p.UserID
		m.lists, m.failed = read()
	})
	if m.viewer != p.UserID {
		lists, failed := read()
		return lists, !failed
	}
	return m.lists, !m.failed
}

// folderlessLister is a store that answers a list of an installation with no folder list in one statement.
type folderlessLister interface {
	ListWithoutFolders(context.Context, store.ListQuery) ([]store.Summary, string, error)
}

// listWithoutFolders is q's list when no folder has a list: rows say it themselves, and the request then remembers that
// there is none; with no row the lists are read, and the list is not asked again. answered is false when there are lists
// and the caller has to ask the list held to them. It is asked before anything of the request reads the lists.
func (a *API) listWithoutFolders(ctx context.Context, p auth.TokenPayload, q store.ListQuery) (rows []store.Summary, next string, answered bool, err error) {
	s, can := a.Store.(folderlessLister)
	_, ok := ctx.Value(folderMemoKey{}).(*folderMemo)
	if !can || !ok || a.Folders == nil {
		return nil, "", false, nil
	}
	rows, next, err = s.ListWithoutFolders(ctx, q)
	if err != nil {
		return nil, "", true, err
	}
	if len(rows) == 0 {
		// no row does not say whether there is a list: the lists say it, and with none the answer stands
		lists, ok := a.folderLists(ctx, p)
		return nil, "", ok && len(lists) == 0, nil
	}
	noFolderLists(ctx, p)
	return rows, next, true, nil
}

// noFolderLists remembers for the request that no folder had a list when its dashboard was read, in the same statement:
// folderLists then asks nothing.
func noFolderLists(ctx context.Context, p auth.TokenPayload) {
	if m, ok := ctx.Value(folderMemoKey{}).(*folderMemo); ok {
		m.once.Do(func() { m.viewer, m.lists = p.UserID, []store.Folder{} })
	}
}

// folderTexts is what a list's SQL needs to hold to the folder lists: the folder texts of shared dashboards whose list
// gives p less than need (hidden), and those under a narrowed list that gives need, whose rows stored as "folder" open
// (open). Nothing is read while no list narrows.
func (a *API) folderTexts(ctx context.Context, p auth.TokenPayload, need level, trashed bool) (hidden, open []string, err error) {
	return a.textsUnder(ctx, p, need, func() (map[string]int, error) { return a.Folders.SharedFolders(ctx, "", trashed) })
}

// libraryQuery is what a list of library items asks of the store, held to the folder lists as a dashboard list is.
func (a *API) libraryQuery(ctx context.Context, p auth.TokenPayload, text, kind string, limit int) (store.LibraryListQuery, error) {
	q := store.LibraryListQuery{Viewer: p.UserID, Clusters: readableClusters(p), Text: text, Kind: kind, Limit: limit, Manage: clustersHolding(p, PermManage)}
	var err error
	q.FolderHidden, q.FolderOpen, err = a.textsUnder(ctx, p, levelView, func() (map[string]int, error) { return a.Folders.LibraryFolders(ctx, "") })
	return q, err
}

// textsUnder is folderTexts of the folder texts read gives.
func (a *API) textsUnder(ctx context.Context, p auth.TokenPayload, need level, read func() (map[string]int, error)) (hidden, open []string, err error) {
	lists, ok := a.folderLists(ctx, p)
	if !ok {
		return nil, nil, errors.New("the folder lists could not be read")
	}
	if !slices.ContainsFunc(lists, func(f store.Folder) bool { return f.Narrowed() }) {
		return nil, nil, nil
	}
	texts, err := read()
	if err != nil {
		return nil, nil, err
	}
	for folder := range texts {
		switch list := store.Governing(lists, folder); {
		case list == nil:
		case a.listLevel(ctx, p, list) < need:
			hidden = append(hidden, folder)
		case list.Narrowed():
			open = append(open, folder)
		}
	}
	slices.Sort(hidden)
	slices.Sort(open)
	return hidden, open, nil
}

// readTeamsAhead reads p's teams before a transaction that judges on folder lists: asked for inside it, a second
// connection of the pool is waited for while one is held, and as many writes at once as the pool is wide stop there.
// Nothing is read while no folder has a list.
func (a *API) readTeamsAhead(ctx context.Context, p auth.TokenPayload) {
	if lists, ok := a.folderLists(ctx, p); ok && len(lists) > 0 {
		a.viewerTeams(ctx, p)
	}
}

// hiddenFromOthers says a dashboard stored as "folder" is under no narrowed list: nobody is opened it by its folder or
// by being shared, until its owner shares it again. Told to those who give it.
func (a *API) hiddenFromOthers(ctx context.Context, p auth.TokenPayload, d store.Dashboard) bool {
	if !d.InFolder || !a.mayGive(ctx, p, dashboardFacts(d)) {
		return false
	}
	lists, ok := a.folderLists(ctx, p)
	return ok && !store.Governing(lists, d.Doc.Metadata.Folder).Narrowed()
}

// mayPlace refuses a new shared dashboard in a folder whose list gives p no edit, unless p administers its cluster.
func (a *API) mayPlace(ctx context.Context, p auth.TokenPayload, lists []store.Folder, folder, cluster string) *refusal {
	list := store.Governing(lists, folder)
	if list == nil || manages(p, cluster) || a.listLevel(ctx, p, list) >= levelEdit {
		return nil
	}
	return &refusal{http.StatusForbidden, errFolder, folderDetail, map[string]any{"folder": folder, "cluster": cluster}}
}

// placeRefusal judges where a save puts a shared dashboard, on the row h (h.Lists, or the request's lists). confirm is
// the body's confirm_widen, nil for a route that has none (PATCH, restore). widened says the save shows it to more
// people; the owner's confirmation is noted in h.Release.
func (a *API) placeRefusal(ctx context.Context, p auth.TokenPayload, h store.Held, folder, cluster, visibility string, confirm *bool) (e *refusal, widened bool) {
	if visibility != store.Shared {
		return nil, false
	}
	lists := h.Lists
	if lists == nil {
		read, ok := a.folderLists(ctx, p)
		if !ok {
			return &refusal{http.StatusInternalServerError, "internal", foldersUnreadDetail, nil}, false
		}
		lists = read
	}
	was := h.Visibility == store.Shared
	from, to := store.Governing(lists, h.Folder), store.Governing(lists, folder)
	owner := h.Owner == p.UserID
	release := func() {
		if owner && confirm != nil && *confirm && h.Release != nil {
			*h.Release = true
		}
	}
	// the folder kept, or the same list: a person who lost the list's edit still saves their own
	if was && (store.CanonicalFolder(h.Folder) == store.CanonicalFolder(folder) || from != nil && to != nil && from.ID == to.ID) {
		release()
		return nil, false
	}
	widens := was && (h.InFolder || from.Narrowed())
	after := map[string]any{"folder": folder, "cluster": cluster}
	if widens && !owner {
		return &refusal{http.StatusForbidden, errWidens, widensOwnerDetail, after}, false
	}
	if e := a.mayPlace(ctx, p, lists, folder, cluster); e != nil {
		return e, false
	}
	if widens {
		switch {
		case confirm == nil:
			return &refusal{http.StatusForbidden, errWidens, widensScreenDetail, after}, false
		case !*confirm:
			return &refusal{http.StatusConflict, errWidens, widensDetail, after}, false
		}
		release()
	}
	return nil, widens
}

// libraryWording is a dashboard's folder refusal in a library item's words.
func libraryWording(e *refusal) *refusal {
	if e == nil {
		return nil
	}
	out := *e
	out.detail = strings.NewReplacer("a dashboard", "a library item", "the dashboard", "the library item").Replace(e.detail)
	return &out
}

// libraryPlaceRefusal is placeRefusal of a library panel or variable.
func (a *API) libraryPlaceRefusal(ctx context.Context, p auth.TokenPayload, h store.Held, folder, cluster, visibility string, confirm *bool) *refusal {
	e, _ := a.placeRefusal(ctx, p, h, folder, cluster, visibility, confirm)
	return libraryWording(e)
}

// libraryCheckPlace is checkPlace of a library panel or variable.
func (a *API) libraryCheckPlace(ctx context.Context, p auth.TokenPayload, folder, cluster string) func([]store.Folder) error {
	a.readTeamsAhead(ctx, p)
	return func(lists []store.Folder) error {
		if e := a.mayPlace(ctx, p, lists, folder, cluster); e != nil {
			return libraryWording(e)
		}
		return nil
	}
}

func (a *API) folderRoutes(r chi.Router, writable func(http.Handler) http.Handler) {
	r.Get("/folders", a.foldersList)
	r.With(writable).Post("/folders", a.folderCreate)
	r.Get("/folders/{id}", a.folderRead)
	r.With(writable).Delete("/folders/{id}", a.folderDelete)
	r.With(writable).Put("/folders/{id}/grants/{kind}/{principal}", a.folderGrantPut)
	r.With(writable).Delete("/folders/{id}/grants/{kind}/{principal}", a.folderGrantRemove)
}

func (a *API) foldersOff(w http.ResponseWriter) bool {
	if a.Folders == nil || a.Grants == nil {
		writeError(w, http.StatusNotFound, "Folder permissions are not served here")
		return true
	}
	return false
}

// installationAdmin says whether p administers the dashboards of every cluster.
func installationAdmin(p auth.TokenPayload) bool { return manages(p, "*") }

// listManage is the list's own "manage": the highest line naming p says so.
func (a *API) listManage(ctx context.Context, p auth.TokenPayload, f store.Folder) bool {
	return slices.ContainsFunc(f.Grants, func(g store.FolderGrant) bool {
		return g.Level == store.LevelManage && g.Kind != store.GrantEveryone && a.namesPerson(ctx, p, g.Kind, g.Principal)
	})
}

// mayChangeList says whether p changes the lines of f: the installation's administrator, or one f gives "manage" who
// writes dashboards on some cluster.
func (a *API) mayChangeList(ctx context.Context, p auth.TokenPayload, f store.Folder) bool {
	if installationAdmin(p) {
		return true
	}
	c := writableClusters(p)
	return (c.Every || len(c.Only) > 0) && a.listManage(ctx, p, f)
}

type folderSummary struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	Level     string `json:"level"`
	CanChange bool   `json:"can_change"`
}

// foldersList is GET /folders: the folders with a list that p is in, holds a shared dashboard of theirs, or (for the
// installation's administrator) all of them.
func (a *API) foldersList(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.foldersOff(w) {
		return
	}
	if !holdsAnywhere(p, PermRead) {
		writeError(w, http.StatusForbidden, "You do not hold "+PermRead+" on any cluster")
		return
	}
	lists, ok := a.folderLists(r.Context(), p)
	if !ok {
		writeError(w, http.StatusInternalServerError, foldersUnreadDetail)
		return
	}
	out := []folderSummary{}
	if len(lists) > 0 {
		mine, err := a.Folders.SharedFolders(r.Context(), p.UserID, false)
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		items, err := a.Folders.LibraryFolders(r.Context(), p.UserID)
		if err != nil {
			response.InternalError(w, r, err)
			return
		}
		holdsMine := map[string]bool{}
		for folder := range items {
			if list := store.Governing(lists, folder); list != nil {
				holdsMine[list.ID] = true
			}
		}
		for folder := range mine {
			if list := store.Governing(lists, folder); list != nil {
				holdsMine[list.ID] = true
			}
		}
		for _, f := range lists {
			name := "none"
			switch l := a.listLevel(r.Context(), p, &f); {
			case a.listManage(r.Context(), p, f):
				name = store.LevelManage
			case l == levelEdit:
				name = store.LevelEdit
			case l == levelView:
				name = store.LevelView
			}
			if name == "none" && !holdsMine[f.ID] && !installationAdmin(p) {
				continue
			}
			out = append(out, folderSummary{ID: f.ID, Path: f.Path, Level: name, CanChange: a.mayChangeList(r.Context(), p, f)})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": out})
}

type folderLine struct {
	Kind      string `json:"kind"`
	Principal string `json:"principal"`
	Name      string `json:"name,omitempty"`
	Email     string `json:"email,omitempty"`
	Level     string `json:"level"`
}

type folderEnvelope struct {
	ID         string       `json:"id"`
	Path       string       `json:"path"`
	Lines      []folderLine `json:"lines"`
	Dashboards *int         `json:"dashboards,omitempty"`
	// LinksOutside is how many dashboards outside the folder link a library panel or variable the list holds for.
	LinksOutside *int      `json:"links_outside,omitempty"`
	CreatedBy    string    `json:"created_by_user_id"`
	CreatedAt    time.Time `json:"created_at"`
}

func folderEnvelopeOf(f store.Folder) folderEnvelope {
	e := folderEnvelope{ID: f.ID, Path: f.Path, Lines: []folderLine{}, CreatedBy: f.CreatedBy, CreatedAt: f.CreatedAt}
	for _, g := range f.Grants {
		principal := g.Principal
		if g.Kind == store.GrantEveryone {
			principal = everyonePrincipal
		}
		e.Lines = append(e.Lines, folderLine{Kind: g.Kind, Principal: principal, Name: g.Name, Email: g.Email, Level: g.Level})
	}
	return e
}

// folderFacts is what an audit row holds of a list: ids alone, no name of a person.
func folderFacts(f store.Folder) map[string]any {
	lines := []map[string]any{}
	for _, g := range f.Grants {
		lines = append(lines, map[string]any{"kind": g.Kind, "principal": g.Principal, "level": g.Level})
	}
	return map[string]any{"path": f.Path, "lines": lines}
}

// folderByID reads the list of the route for one who may change it; the refusal is answered by fail.
func (a *API) folderByID(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, fail func(int, string, string)) (store.Folder, bool) {
	id := chi.URLParam(r, "id")
	if !idShape.MatchString(id) {
		fail(http.StatusBadRequest, errInvalid, badIDDetail)
		return store.Folder{}, false
	}
	f, err := a.Folders.Folder(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		fail(http.StatusNotFound, errNotFound, "No folder list has this id")
		return store.Folder{}, false
	}
	if err != nil {
		fail(http.StatusInternalServerError, err.Error(), "")
		response.InternalError(w, r, err)
		return store.Folder{}, false
	}
	if !a.mayChangeList(r.Context(), p, f) {
		fail(http.StatusForbidden, errPermission, "Only an administrator of the installation or one the list gives manage reads and changes it")
		return store.Folder{}, false
	}
	return f, true
}

func (a *API) folderRead(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.foldersOff(w) {
		return
	}
	f, ok := a.folderByID(w, r, p, func(status int, _, detail string) {
		if status < 500 {
			writeError(w, status, detail)
		}
	})
	if !ok {
		return
	}
	lists, ok := a.folderLists(r.Context(), p)
	if !ok {
		writeError(w, http.StatusInternalServerError, foldersUnreadDetail)
		return
	}
	texts, err := a.Folders.SharedFolders(r.Context(), "", false)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	n := 0
	for folder, count := range texts {
		if list := store.Governing(lists, folder); list != nil && list.ID == f.ID {
			n += count
		}
	}
	links, err := a.Folders.LibraryLinks(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	outside := map[string]bool{}
	for _, l := range links {
		if list := store.Governing(lists, l.ItemFolder); list == nil || list.ID != f.ID {
			continue
		}
		if at := store.CanonicalFolder(l.DashboardFolder); at != f.Path && !strings.HasPrefix(at, f.Path+"/") {
			outside[l.DashboardID] = true
		}
	}
	e := folderEnvelopeOf(f)
	e.Dashboards = &n
	count := len(outside)
	e.LinksOutside = &count
	writeJSON(w, http.StatusOK, e)
}

// beginFolder is the audit row of a change of a list.
func (a *API) beginFolder(r *http.Request, p auth.TokenPayload, action string) *write {
	row := a.begin(r, p, action)
	row.rec.TargetType = "dashboard_folder"
	return row
}

// failInto answers a refusal of folderByID with its row.
func failInto(w http.ResponseWriter, row *write) func(int, string, string) {
	return func(status int, code, detail string) {
		if status >= 500 {
			row.store(nil, nil, code)
			return
		}
		row.fail(w, status, code, detail, nil)
	}
}

type folderBody struct {
	Path string `json:"path"`
}

func (a *API) folderCreate(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.foldersOff(w) {
		return
	}
	row := a.beginFolder(r, p, ActionFolderCreate)
	if !installationAdmin(p) {
		row.fail(w, http.StatusForbidden, errPermission, "Only an administrator of the installation makes a folder's list", map[string]any{"permission": PermManage})
		return
	}
	var body folderBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	path := store.CanonicalFolder(body.Path)
	if path == "" || utf8.RuneCountInString(path) > maxFolder || !utf8.ValidString(path) || strings.ContainsRune(path, 0) {
		row.fail(w, http.StatusBadRequest, errInvalid, fmt.Sprintf("path names a folder of at most %d characters", maxFolder), nil)
		return
	}
	f, err := a.Folders.CreateFolder(r.Context(), path, p.UserID)
	switch {
	case errors.Is(err, store.ErrFolderExists):
		row.fail(w, http.StatusConflict, errFolderExists, "The folder has a permission list already", map[string]any{"path": path})
	case errors.Is(err, store.ErrFolderLimit):
		row.fail(w, http.StatusConflict, errFolderLimit, fmt.Sprintf("%d folders have a permission list, the most that may", store.MaxFolders), map[string]any{"path": path})
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.target(f.ID, "")
		row.store(nil, folderFacts(f), "")
		writeJSON(w, http.StatusCreated, folderEnvelopeOf(f))
	}
}

// emptyBody refuses a body that names anything, with its row.
func emptyBody(w http.ResponseWriter, r *http.Request, row *write) bool {
	if err := decode(r, &struct{}{}); err != nil && !errors.Is(err, io.EOF) {
		row.bodyProblem(w, err)
		return false
	}
	return true
}

func (a *API) folderDelete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.foldersOff(w) {
		return
	}
	row := a.beginFolder(r, p, ActionFolderDelete)
	row.target(chi.URLParam(r, "id"), "")
	if !installationAdmin(p) {
		row.fail(w, http.StatusForbidden, errPermission, "Only an administrator of the installation removes a folder's list", map[string]any{"permission": PermManage})
		return
	}
	if !idShape.MatchString(chi.URLParam(r, "id")) {
		row.fail(w, http.StatusBadRequest, errInvalid, badIDDetail, nil)
		return
	}
	if !emptyBody(w, r, row) {
		return
	}
	gone, err := a.Folders.DeleteFolder(r.Context(), chi.URLParam(r, "id"))
	switch {
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "No folder list has this id", nil)
	case err != nil:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	default:
		row.store(folderFacts(gone), nil, "")
		w.WriteHeader(http.StatusNoContent)
	}
}

// folderChange is the list, kind and principal of a route that changes a line, the principal as the store holds it.
func (a *API) folderChange(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, row *write) (f store.Folder, kind, principal string, ok bool) {
	row.target(chi.URLParam(r, "id"), "")
	f, ok = a.folderByID(w, r, p, failInto(w, row))
	if !ok {
		return f, "", "", false
	}
	kind, principal = chi.URLParam(r, "kind"), chi.URLParam(r, "principal")
	switch {
	case kind == store.GrantEveryone && principal == everyonePrincipal:
		return f, kind, "", true
	case (kind == store.GrantUser || kind == store.GrantTeam) && principal != "" && utf8.RuneCountInString(principal) <= maxAuthor &&
		utf8.ValidString(principal) && !strings.ContainsRune(principal, 0):
		return f, kind, principal, true
	}
	row.fail(w, http.StatusBadRequest, errInvalid, `A line names a "user" or a "team" by its id, or "everyone" as "all"`, nil)
	return f, "", "", false
}

// lineSubject checks that the named one is there; the refusal is answered.
func (a *API) lineSubject(w http.ResponseWriter, r *http.Request, row *write, kind, principal string) bool {
	found := true
	var err error
	switch kind {
	case store.GrantUser:
		var people map[string]store.Person
		people, err = a.Grants.People(r.Context(), []string{principal})
		_, found = people[principal]
	case store.GrantTeam:
		id, bad := strconv.Atoi(principal)
		found = a.Teams != nil && bad == nil && id >= 1 && strconv.Itoa(id) == principal
		if found {
			var known []int
			known, err = a.Teams.TeamsOffered(r.Context(), []int{id})
			found = slices.Contains(known, id)
		}
	}
	if err != nil {
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
		return false
	}
	if !found {
		row.fail(w, http.StatusBadRequest, errInvalid, "No "+kind+" has this id", nil)
	}
	return found
}

// stillChanges is a line's check of the list it holds.
func (a *API) stillChanges(ctx context.Context, p auth.TokenPayload) func(store.Folder) error {
	a.readTeamsAhead(ctx, p)
	return func(f store.Folder) error {
		if !a.mayChangeList(ctx, p, f) {
			return &refusal{http.StatusForbidden, errPermission, "You no longer change this list", nil}
		}
		return nil
	}
}

func lineFacts(f store.Folder, kind, principal, level string) map[string]any {
	return map[string]any{"path": f.Path, "kind": kind, "principal": principal, "level": level}
}

// folderOutcome answers the failures a line's write has, and says whether there was one.
func folderOutcome(w http.ResponseWriter, r *http.Request, row *write, err error) bool {
	var refused *refusal
	switch {
	case err == nil:
		return false
	case errors.As(err, &refused):
		row.fail(w, refused.status, refused.code, refused.detail, refused.after)
	case errors.Is(err, store.ErrNotFound):
		row.fail(w, http.StatusNotFound, errNotFound, "The list or the line is not there", nil)
	case errors.Is(err, store.ErrLineChanged):
		row.fail(w, http.StatusConflict, errLineChanged, lineChangedDetail, nil)
	case errors.Is(err, store.ErrFolderGrantLimit):
		row.fail(w, http.StatusConflict, errFolderLimit, fmt.Sprintf("The list has %d lines, the most it may", store.MaxFolderGrants), nil)
	default:
		row.store(nil, nil, err.Error())
		response.InternalError(w, r, err)
	}
	return true
}

func (a *API) folderGrantPut(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.foldersOff(w) {
		return
	}
	row := a.beginFolder(r, p, ActionFolderGrant)
	f, kind, principal, ok := a.folderChange(w, r, p, row)
	if !ok {
		return
	}
	var body grantBody
	if err := decode(r, &body); err != nil {
		row.bodyProblem(w, err)
		return
	}
	switch {
	case body.Level == store.LevelView, body.Level == store.LevelEdit:
	case body.Level == store.LevelManage && kind != store.GrantEveryone:
	default:
		row.fail(w, http.StatusBadRequest, errInvalid, `level is "view", "edit" or, for a user or a team, "manage"`, nil)
		return
	}
	if kind != store.GrantEveryone && !a.lineSubject(w, r, row, kind, principal) {
		return
	}
	was, err := a.Folders.PutFolderGrant(r.Context(), f.ID, store.FolderGrant{Kind: kind, Principal: principal, Level: body.Level, CreatedBy: p.UserID, Was: body.Was}, a.stillChanges(r.Context(), p))
	if folderOutcome(w, r, row, err) {
		return
	}
	var before any
	if was != nil {
		before = lineFacts(f, kind, principal, was.Level)
	}
	row.store(before, lineFacts(f, kind, principal, body.Level), "")
	writeJSON(w, http.StatusOK, map[string]any{"kind": kind, "principal": chi.URLParam(r, "principal"), "level": body.Level})
}

func (a *API) folderGrantRemove(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	if a.foldersOff(w) {
		return
	}
	row := a.beginFolder(r, p, ActionFolderRevoke)
	f, kind, principal, ok := a.folderChange(w, r, p, row)
	if !ok || !emptyBody(w, r, row) {
		return
	}
	gone, err := a.Folders.RemoveFolderGrant(r.Context(), f.ID, kind, principal, a.stillChanges(r.Context(), p))
	if folderOutcome(w, r, row, err) {
		return
	}
	row.store(lineFacts(f, kind, principal, gone.Level), nil, "")
	w.WriteHeader(http.StatusNoContent)
}

// refusals of a save that has not been made (POST /validate, POST /import/preview): what would be refused because of
// the folder. Not a problem of the document.
type saveRefusal struct {
	Code    string `json:"code"`
	Path    string `json:"path"`
	Message string `json:"message"`
}

// savePlace says which list a save that shares into folder falls under, "none", "open" (everyone edits) or "narrowed",
// and nothing of the list itself; nil for a save that does not share, one refused for the folder (refusals), or lists
// that could not be read. It is told to one who may not see the list, who moves a dashboard under it all the same.
func (a *API) savePlace(ctx context.Context, p auth.TokenPayload, refusals []saveRefusal, folder, visibility string) map[string]string {
	if visibility != store.Shared || slices.ContainsFunc(refusals, func(r saveRefusal) bool { return r.Code == errFolder }) {
		return nil
	}
	lists, ok := a.folderLists(ctx, p)
	if !ok {
		return nil
	}
	list := "none"
	if l := store.Governing(lists, folder); l != nil {
		list = "open"
		if l.Narrowed() {
			list = "narrowed"
		}
	}
	return map[string]string{"list": list}
}

// folderRefusals is what placeRefusal would say of saving doc as visibility over stored (nil for a new dashboard); false
// when the lists could not be read, so that an empty answer is never one made of not knowing.
func (a *API) folderRefusals(ctx context.Context, p auth.TokenPayload, stored *store.Dashboard, doc *model.Dashboard, visibility string) ([]saveRefusal, bool) {
	out := []saveRefusal{}
	if visibility != store.Shared {
		return out, true
	}
	lists, ok := a.folderLists(ctx, p)
	if !ok {
		return nil, false
	}
	h := store.Held{Owner: p.UserID}
	if stored != nil {
		h = store.Held{Owner: stored.Owner, Visibility: stored.Visibility, Folder: stored.Doc.Metadata.Folder, InFolder: stored.InFolder}
	}
	h.Lists = lists
	// confirm is the screen's unconfirmed save: a widening by the owner is told, not let through
	unconfirmed := false
	if e, _ := a.placeRefusal(ctx, p, h, doc.Metadata.Folder, doc.Metadata.Scope.Cluster, visibility, &unconfirmed); e != nil {
		out = append(out, saveRefusal{Code: e.code, Path: "metadata.folder", Message: e.detail})
	}
	return out, true
}
