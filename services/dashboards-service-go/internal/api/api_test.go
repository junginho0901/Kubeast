package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// memStore is the Store in memory, as the API reads it: the Postgres one is held to the same answers by
// internal/store's tests.
type memStore struct {
	mu       sync.Mutex
	rows     map[string]*store.Dashboard
	deleted  map[string]bool
	versions map[string]map[int]model.Dashboard
	// userTeam is the IDs of the teams of each person by id, as the core holds them.
	userTeam map[string][]int
	// teamsFail makes the writing of a save's team names fail, the save with it.
	teamsFail error
	// now is the clock a temporary dashboard's end is read against; nil is time.Now.
	now func() time.Time
	// jsonb gives a row's document back as PostgreSQL's jsonb does: each object's keys in jsonb's order (the shorter
	// key first, then by bytes), in Get and in the row a write's check holds.
	jsonb bool
	// folders are the folder lists a write reads; released is the last write check's confirmation.
	folders  *memFolders
	released bool
}

// gone: the dashboard is deleted, or a temporary one whose end has passed (every read leaves both out).
func (s *memStore) gone(id string) bool {
	if s.deleted[id] {
		return true
	}
	d, ok := s.rows[id]
	if !ok || d.ExpiresAt == nil {
		return false
	}
	now := time.Now()
	if s.now != nil {
		now = s.now()
	}
	return !d.ExpiresAt.After(now)
}

// ended: a temporary dashboard whose end has passed, deleted or not.
func (s *memStore) ended(id string) bool {
	d, ok := s.rows[id]
	if !ok || d.ExpiresAt == nil {
		return false
	}
	now := time.Now()
	if s.now != nil {
		now = s.now()
	}
	return !d.ExpiresAt.After(now)
}

func newMemStore() *memStore {
	return &memStore{rows: map[string]*store.Dashboard{}, deleted: map[string]bool{}, versions: map[string]map[int]model.Dashboard{}, userTeam: map[string][]int{}}
}

// folderRow is the Postgres list's clause of a shared row (store's folderClause): its folder text is not a hidden one,
// or it is stored as "folder" and its text is an opened one; the managers of its cluster see both.
func (s *memStore) folderRow(d store.Dashboard, hidden, open []string, manage store.Clusters) bool {
	if d.Visibility != store.Shared {
		return false
	}
	folder := d.Doc.Metadata.Folder
	if manage.Has(d.Doc.Metadata.Scope.Cluster) {
		return true
	}
	if d.InFolder {
		return slices.Contains(open, folder)
	}
	return !slices.Contains(hidden, folder)
}

// List finds by the rules the Postgres one holds in SQL (store's TestPostgres_TheListFindsWhatTheRulesFindAndPagesToTheEnd):
// the visibility, the clusters and search.Match, the newest change first, then the id; its cursor is the last id of
// the page, and a Limit of 0 is all of them.
func (s *memStore) List(_ context.Context, q store.ListQuery) ([]store.Summary, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var found []store.Dashboard
	for id, d := range s.rows {
		doc := d.Doc
		if !s.gone(id) && (s.folderRow(*d, q.FolderHidden, q.FolderOpen, q.Manage) || d.Owner == q.Viewer || s.teamSees(q, *d) || s.given(*d, q.Viewer, q.ByTeam, q.Manage, "") || q.ByTeam && d.Visibility == store.Team && d.EditAccess == store.EditOwner && q.Manage.Has(doc.Metadata.Scope.Cluster)) && (q.Author == "" || d.Owner == q.Author) && (q.UID == "" || (doc.Source != nil && doc.Source.UID == q.UID)) && q.Clusters.Has(doc.Metadata.Scope.Cluster) &&
			search.Match(&doc, q.Search) {
			found = append(found, *d)
		}
	}
	sort.Slice(found, func(i, j int) bool {
		if a, b := found[i].UpdatedAt, found[j].UpdatedAt; !a.Equal(b) {
			return a.After(b)
		}
		return found[i].Doc.Metadata.ID < found[j].Doc.Metadata.ID
	})
	start := 0
	if q.After != "" {
		start = -1
		for i, d := range found {
			if d.Doc.Metadata.ID == q.After {
				start = i + 1
			}
		}
		if start < 0 {
			return nil, "", store.ErrBadCursor
		}
	}
	end := len(found)
	if q.Limit > 0 && start+q.Limit < end {
		end = start + q.Limit
	}
	var out []store.Summary
	for _, d := range found[start:end] {
		m := d.Doc.Metadata
		out = append(out, store.Summary{ID: m.ID, Name: m.Name, Title: m.Title, Folder: m.Folder, Tags: m.Tags, Scope: m.Scope,
			Owner: d.Owner, Visibility: d.Visibility, EditAccess: d.EditAccess, Version: m.Version, UpdatedAt: d.UpdatedAt, Teams: d.Teams, Grants: d.Grants, ExpiresAt: d.ExpiresAt, Description: m.Description, InFolder: d.InFolder})
	}
	if end < len(found) {
		return out, found[end-1].Doc.Metadata.ID, nil
	}
	return out, "", nil
}

func (s *memStore) Get(_ context.Context, id string) (store.Dashboard, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.rows[id]
	if !ok || s.gone(id) {
		return store.Dashboard{}, store.ErrNotFound
	}
	out := *d
	out.Recent = recent(d.Grants)
	if s.jsonb {
		out.Doc = viaJSONB(out.Doc)
	}
	return out, nil
}

func (s *memStore) Head(ctx context.Context, id string) (store.Summary, error) {
	d, err := s.Get(ctx, id)
	if err != nil {
		return store.Summary{}, err
	}
	m := d.Doc.Metadata
	return store.Summary{ID: m.ID, Name: m.Name, Title: m.Title, Folder: m.Folder, Tags: m.Tags, Scope: m.Scope, Owner: d.Owner,
		Visibility: d.Visibility, EditAccess: d.EditAccess, Version: m.Version, UpdatedAt: d.UpdatedAt, Teams: d.Teams, Grants: d.Grants, ExpiresAt: d.ExpiresAt, InFolder: d.InFolder}, nil
}

// teamSees is the Postgres list's team clause: ByTeam, a dashboard of visibility team that names the viewer's team.
func (s *memStore) teamSees(q store.ListQuery, d store.Dashboard) bool {
	return q.ByTeam && d.Visibility == store.Team && slices.ContainsFunc(d.Teams, func(t store.TeamRef) bool { return slices.Contains(s.userTeam[q.Viewer], t.ID) })
}

// taken: another dashboard of owner, not deleted, has doc's folder and name (the unique index of migration 43).
func (s *memStore) taken(id, owner string, doc model.Dashboard) bool {
	for other, d := range s.rows {
		if other != id && !s.deleted[other] && d.Owner == owner && d.Doc.Metadata.Folder == doc.Metadata.Folder &&
			d.Doc.Metadata.Name == doc.Metadata.Name {
			return true
		}
	}
	return false
}

func (s *memStore) Create(_ context.Context, d store.Dashboard, _ string, _ store.Retention) (store.Dashboard, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := d.Doc.Metadata.ID
	if s.taken(id, d.Owner, d.Doc) {
		return store.Dashboard{}, store.ErrNameTaken
	}
	if s.folders != nil && d.Visibility == store.Shared {
		lists := s.folders.snapshot()
		if d.CheckPlace != nil {
			if err := d.CheckPlace(lists); err != nil {
				return store.Dashboard{}, err
			}
		}
		d.InFolder = store.InFolder(lists, d.Doc.Metadata.Folder, d.Visibility, false, false)
	}
	d.CheckPlace = nil
	d.Doc.Metadata.Version = 1
	d.CreatedAt, d.UpdatedAt = time.Unix(1, 0), time.Unix(1, 0)
	d.Teams = teamsNamed(store.TeamIDs(d.Teams))
	if len(d.Teams) == 0 {
		d.Teams = nil
	}
	if d.EditAccess == "" {
		d.EditAccess = store.EditInherit // the column's default
	}
	s.rows[id] = &d
	s.versions[id] = map[int]model.Dashboard{1: d.Doc}
	return d, nil
}

// held is the row of id as a write holds it, after check: ErrNotFound for none, check's error.
func (s *memStore) held(id string, check store.Check) (*store.Dashboard, error) {
	d, ok := s.rows[id]
	if !ok || s.gone(id) {
		return nil, store.ErrNotFound
	}
	m := d.Doc.Metadata
	s.released = false
	if check != nil {
		h := store.Held{Owner: d.Owner, Visibility: d.Visibility, Cluster: m.Scope.Cluster, Folder: m.Folder, Name: m.Name,
			Version: m.Version, Teams: d.Teams, EditAccess: d.EditAccess, Grants: d.Grants, InFolder: d.InFolder, Release: &s.released}
		if s.folders != nil {
			h.Lists = s.folders.snapshot()
		}
		if d.Doc.Locked() {
			cur := d.Doc
			if s.jsonb {
				cur = viaJSONB(cur)
			}
			h.Locked, h.Current = true, &cur
		}
		if err := check(h); err != nil {
			return nil, err
		}
	}
	return d, nil
}

func (s *memStore) Update(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, a, m string, k store.Retention, check store.Check) (store.Dashboard, error) {
	return s.update(ctx, id, asked, doc, visibility, a, m, k, check, nil, false, "")
}

// UpdateWithTeams saves and sets the names together, as the Postgres one does in one transaction: with teamsFail set
// nothing is changed.
func (s *memStore) UpdateWithTeams(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, a, m string, k store.Retention, check store.Check, teams []int) (store.Dashboard, error) {
	return s.update(ctx, id, asked, doc, visibility, a, m, k, check, teams, true, "")
}

func (s *memStore) UpdateWithAccess(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, access, a, m string, k store.Retention, check store.Check, teams []int, withTeams bool) (store.Dashboard, error) {
	return s.update(ctx, id, asked, doc, visibility, a, m, k, check, teams, withTeams, access)
}

func (s *memStore) update(_ context.Context, id string, asked int, doc model.Dashboard, visibility, _, _ string, _ store.Retention, check store.Check, teams []int, withTeams bool, access string) (store.Dashboard, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.held(id, check)
	if err != nil {
		return store.Dashboard{}, err
	}
	if d.Doc.Metadata.Version != asked {
		return store.Dashboard{}, &store.VersionConflict{Asked: asked, Current: d.Doc.Metadata.Version}
	}
	if s.taken(id, d.Owner, doc) {
		return store.Dashboard{}, store.ErrNameTaken
	}
	if withTeams && s.teamsFail != nil {
		return store.Dashboard{}, s.teamsFail
	}
	doc.Metadata.ID, doc.Metadata.Version = id, d.Doc.Metadata.Version+1
	if s.folders != nil {
		d.InFolder = store.InFolder(s.folders.snapshot(), doc.Metadata.Folder, visibility, d.InFolder, s.released)
	}
	d.Doc, d.Visibility = doc, visibility
	if access != "" { // one that names none keeps it
		d.EditAccess = access
	}
	if withTeams {
		d.Teams = teamsNamed(teams)
	}
	s.versions[id][doc.Metadata.Version] = doc
	return *d, nil
}

func (s *memStore) Delete(_ context.Context, id string, check store.Check) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.held(id, check); err != nil {
		return err
	}
	s.deleted[id] = true
	return nil
}

func (s *memStore) Versions(_ context.Context, id string) ([]store.Version, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []store.Version
	for v, doc := range s.versions[id] {
		out = append(out, store.Version{Version: v, Cluster: doc.Metadata.Scope.Cluster})
	}
	return out, nil
}

func (s *memStore) VersionDocument(_ context.Context, id string, version int) (model.Dashboard, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.versions[id][version]
	if !ok || s.gone(id) {
		return model.Dashboard{}, store.ErrNotFound
	}
	return doc, nil
}

// rows records the audit rows the API writes.
type rows struct {
	mu  sync.Mutex
	got []audit.Record
	// broken refuses every write, as a store that cannot take a row.
	broken bool
}

func (r *rows) Write(_ context.Context, rec audit.Record) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.broken {
		return 0, errors.New("the audit table takes no row")
	}
	r.got = append(r.got, rec)
	return int64(len(r.got)), nil
}

func (r *rows) take() []audit.Record {
	r.mu.Lock()
	defer r.mu.Unlock()
	got := r.got
	r.got = nil
	return got
}

// The people of the tests: their permission matrices as auth-service writes them in the token.
var (
	writer      = auth.TokenPayload{UserID: "u-writer", Email: "writer@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	otherWriter = auth.TokenPayload{UserID: "u-other", Email: "other@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}}}
	reader      = auth.TokenPayload{UserID: "u-reader", Email: "reader@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}}
	nobody      = auth.TokenPayload{UserID: "u-nobody", Email: "nobody@example.com", Perms: auth.PermissionMatrix{"c1": {"menu.dashboard"}}}
	limited     = auth.TokenPayload{UserID: "u-limited", Email: "limited@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}},
		Namespaces: map[string][]string{"c1": {"web"}}}
	elsewhere = auth.TokenPayload{UserID: "u-elsewhere", Email: "elsewhere@example.com", Perms: auth.PermissionMatrix{"c2": {"resource.*.read", "resource.dashboard.write"}}}
	admin     = auth.TokenPayload{UserID: "u-admin", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": {"*"}}}
)

type harness struct {
	t       *testing.T
	store   *memStore
	lib     *memLibrary
	vars    *memVariables
	ann     *memAnnotations
	given   *memGrants
	folders *memFolders
	bin     *memTrash
	pl      *memPlaylists
	api     *API
	rows    *rows
	h       http.Handler
	ids     int
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	return newHarnessWith(t, nil)
}

// newHarnessWith is newHarness with a say in the API before its routes are made (the temporary dashboards are off in
// newHarness, as in the chart's defaults).
func newHarnessWith(t *testing.T, set func(hs *harness, a *API)) *harness {
	t.Helper()
	hs := &harness{t: t, store: newMemStore(), rows: &rows{}}
	hs.lib = newMemLibrary(hs.store)
	hs.vars = newMemVariables(hs.store)
	hs.ann = newMemAnnotations(hs.store)
	hs.bin = newMemTrash(hs.store, hs.lib)
	hs.pl = newMemPlaylists(hs.store)
	hs.given = newMemGrants(hs.store, hs.vars)
	hs.folders = newMemFolders(hs.store)
	hs.folders.lib, hs.folders.vars = hs.lib, hs.vars
	a := &API{Admin: newMemAdmin(hs.store, hs.given), Store: hs.store, Library: hs.lib, LibraryVariables: hs.vars, Annotations: hs.ann, Grants: hs.given, Folders: hs.folders, SavedViews: newMemSavedViews(), Trash: hs.bin, TrashKeepDays: 30, Playlists: hs.pl, Audit: hs.rows, Keep: store.Retention{Keep: 50}, NewID: func() string {
		hs.ids++
		return fmt.Sprintf("00000000-0000-4000-8000-%012d", hs.ids)
	}}
	hs.api = a
	if set != nil {
		set(hs, a)
	}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	hs.h = r
	return hs
}

func (hs *harness) do(p auth.TokenPayload, method, path string, body any) *httptest.ResponseRecorder {
	hs.t.Helper()
	return hs.doContext(context.Background(), p, method, path, body)
}

// doContext is do with the request's context.
func (hs *harness) doContext(ctx context.Context, p auth.TokenPayload, method, path string, body any) *httptest.ResponseRecorder {
	hs.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if s, ok := body.(string); ok {
			buf.WriteString(s)
		} else if err := json.NewEncoder(&buf).Encode(body); err != nil {
			hs.t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req = req.WithContext(context.WithValue(ctx, auth.TokenPayloadContextKey(), p))
	rec := httptest.NewRecorder()
	hs.h.ServeHTTP(rec, req)
	return rec
}

// doc is a valid dashboard of cluster c1 with one panel whose query names a metric no row may hold.
func doc(name string) model.Dashboard {
	return model.Dashboard{
		APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{Name: name, Title: "Web " + name, Folder: "team-a", Tags: []string{"web"}, Scope: model.Scope{Cluster: "c1"}},
		Spec: model.Spec{
			Time: model.TimeRange{From: "now-6h", To: "now"},
			Panels: map[string]model.Panel{"req-rate": {Title: "Requests", Kind: "timeseries",
				Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: `sum(rate(secret_metric_in_a_query_total[5m]))`}}}},
			Layout: model.Layout{Items: []model.LayoutItem{{Panel: "req-rate", X: 0, Y: 0, W: 12, H: 8}}},
		},
	}
}

func (hs *harness) create(p auth.TokenPayload, d model.Dashboard, visibility string) envelope {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": visibility})
	if rec.Code != http.StatusCreated {
		hs.t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		hs.t.Fatal(err)
	}
	hs.rows.take()
	return e
}

func one(t *testing.T, got []audit.Record) audit.Record {
	t.Helper()
	if len(got) != 1 {
		t.Fatalf("%d audit rows, want 1: %+v", len(got), got)
	}
	return got[0]
}

func field(t *testing.T, raw json.RawMessage, key string) any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("%s is not an object: %v", raw, err)
	}
	return m[key]
}

func TestEachWriteLeavesItsRowOnSuccess(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("web"), "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var created envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	id := created.Dashboard.Metadata.ID
	row := one(t, hs.rows.take())
	if row.Action != ActionCreate || row.Result != audit.ResultSuccess || row.Service != audit.ServiceDashboards ||
		row.TargetType != "dashboard" || row.TargetID != id || row.Cluster != "c1" || row.ActorUserID != writer.UserID || row.Error != "" {
		t.Fatalf("create row = %+v", row)
	}
	if field(t, row.After, "version") != float64(1) || field(t, row.After, "panels") != float64(1) || field(t, row.After, "name") != "web" {
		t.Fatalf("create row after = %s", row.After)
	}

	changed := created.Dashboard
	changed.Metadata.Title = "Web, changed"
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": changed, "message": "a title"})
	if rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, hs.rows.take())
	if row.Action != ActionUpdate || row.Result != audit.ResultSuccess || field(t, row.Before, "version") != float64(1) ||
		field(t, row.After, "version") != float64(2) || field(t, row.After, "title") != "Web, changed" {
		t.Fatalf("update row = %+v before %s after %s", row, row.Before, row.After)
	}

	rec = hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, hs.rows.take())
	if row.Action != ActionRestore || row.Result != audit.ResultSuccess || field(t, row.After, "restored_from") != float64(1) ||
		field(t, row.After, "version") != float64(3) || field(t, row.After, "title") != "Web web" {
		t.Fatalf("restore row = %+v after %s", row, row.After)
	}

	if rec = hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, hs.rows.take())
	if row.Action != ActionDelete || row.Result != audit.ResultSuccess || field(t, row.Before, "version") != float64(3) {
		t.Fatalf("delete row = %+v before %s", row, row.Before)
	}
	if rec = hs.do(writer, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("get after delete = %d", rec.Code)
	}
}

func TestEachWriteLeavesItsRowOnFailure(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	notValid := doc("Not A Slug")
	stale := created.Dashboard
	stale.Metadata.Version = 7
	other := hs.create(writer, doc("api"), "shared")
	sameName := other.Dashboard
	sameName.Metadata.Name = "web"

	for _, c := range []struct {
		name, method, path string
		p                  auth.TokenPayload
		body               any
		status             int
		action, code       string
	}{
		{"create of an invalid document", http.MethodPost, "/", writer, map[string]any{"dashboard": notValid}, 400, ActionCreate, errInvalid},
		{"create of no JSON", http.MethodPost, "/", writer, "{not json", 400, ActionCreate, errInvalid},
		{"create with a field the body has not", http.MethodPost, "/", writer, map[string]any{"dashboard": doc("x"), "owner": "someone"}, 400, ActionCreate, errInvalid},
		{"create of a taken name", http.MethodPost, "/", writer, map[string]any{"dashboard": doc("web")}, 409, ActionCreate, errNameTaken},
		{"create without write", http.MethodPost, "/", reader, map[string]any{"dashboard": doc("y")}, 403, ActionCreate, errPermission},
		{"create on a cluster without write", http.MethodPost, "/", elsewhere, map[string]any{"dashboard": doc("y")}, 403, ActionCreate, errPermission},
		{"create by a grant limited to namespaces", http.MethodPost, "/", limited, map[string]any{"dashboard": doc("y")}, 403, ActionCreate, errNamespaceLimited},
		{"update at a version that is gone", http.MethodPut, "/" + id, writer, map[string]any{"dashboard": stale}, 409, ActionUpdate, errVersionConflict},
		{"update to a taken name", http.MethodPut, "/" + other.Dashboard.Metadata.ID, writer, map[string]any{"dashboard": sameName}, 409, ActionUpdate, errNameTaken},
		{"update of no dashboard", http.MethodPut, "/00000000-0000-4000-8000-999999999999", writer, map[string]any{"dashboard": stale}, 404, ActionUpdate, errNotFound},
		{"update without write", http.MethodPut, "/" + id, reader, map[string]any{"dashboard": created.Dashboard}, 403, ActionUpdate, errPermission},
		{"delete without write", http.MethodDelete, "/" + id, reader, nil, 403, ActionDelete, errPermission},
		{"delete of no dashboard", http.MethodDelete, "/00000000-0000-4000-8000-999999999999", writer, nil, 404, ActionDelete, errNotFound},
		{"delete with a body naming a field", http.MethodDelete, "/" + id, writer, map[string]any{"force": true}, 400, ActionDelete, errInvalid},
		{"delete of an id that is no UUID", http.MethodDelete, "/not-an-id", writer, nil, 400, ActionDelete, errInvalid},
		{"restore of a version not kept", http.MethodPost, "/" + id + "/versions/9/restore", writer, nil, 404, ActionRestore, errNotFound},
		{"restore of no version number", http.MethodPost, "/" + id + "/versions/latest/restore", writer, nil, 400, ActionRestore, errInvalid},
		{"restore without write", http.MethodPost, "/" + id + "/versions/1/restore", reader, nil, 403, ActionRestore, errPermission},
	} {
		rec := hs.do(c.p, c.method, c.path, c.body)
		if rec.Code != c.status {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body.String(), c.status)
			hs.rows.take()
			continue
		}
		got := hs.rows.take()
		if len(got) != 1 {
			t.Errorf("%s: %d rows, want 1", c.name, len(got))
			continue
		}
		row := got[0]
		if row.Action != c.action || row.Result != audit.ResultFailure || row.Error != c.code || row.ActorUserID != c.p.UserID {
			t.Errorf("%s: row = %s %s %q by %s, want %s failure %q", c.name, row.Action, row.Result, row.Error, row.ActorUserID, c.action, c.code)
		}
	}
	if got := hs.store.rows[id].Doc.Metadata.Version; got != 1 {
		t.Fatalf("the failed writes changed the dashboard to version %d", got)
	}
}

func TestTheRowsHoldNoTextOfTheDashboard(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("web")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d", rec.Code)
	}
	row := one(t, hs.rows.take())
	for _, part := range []json.RawMessage{row.Before, row.After} {
		if strings.Contains(string(part), "secret_metric_in_a_query_total") || strings.Contains(string(part), "Requests") {
			t.Fatalf("the row holds the dashboard's text: %s", part)
		}
	}
}

func TestReadsAskTheReadPermissionOnTheDashboardsCluster(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	validDoc, _ := json.Marshal(doc("checked"))
	for _, c := range []struct {
		name   string
		p      auth.TokenPayload
		method string
		path   string
		body   any
		status int
	}{
		{"list without read anywhere", nobody, http.MethodGet, "/", nil, 403},
		{"a dashboard without read", nobody, http.MethodGet, "/" + id, nil, 404},
		{"a dashboard of a cluster without read", elsewhere, http.MethodGet, "/" + id, nil, 404},
		{"its versions without read", nobody, http.MethodGet, "/" + id + "/versions", nil, 404},
		{"a check without read anywhere", nobody, http.MethodPost, "/validate", string(validDoc), 403},
		{"a dashboard by a grant limited to namespaces", limited, http.MethodGet, "/" + id, nil, 200},
		{"a dashboard with read", reader, http.MethodGet, "/" + id, nil, 200},
		{"its versions with read", reader, http.MethodGet, "/" + id + "/versions", nil, 200},
		{"a check with read", reader, http.MethodPost, "/validate", string(validDoc), 200},
		{"a dashboard as admin", admin, http.MethodGet, "/" + id, nil, 200},
	} {
		if rec := hs.do(c.p, c.method, c.path, c.body); rec.Code != c.status {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body.String(), c.status)
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("reads left %d audit rows", len(got))
	}
}

func TestAPrivateDashboardIsItsOwnersAlone(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	hs.create(writer, doc("ours"), "shared")
	if rec := hs.do(otherWriter, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("another's private dashboard = %d, want 404", rec.Code)
	}
	rec := hs.do(otherWriter, http.MethodDelete, "/"+id, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("delete of another's private dashboard = %d, want 404", rec.Code)
	}
	if row := one(t, hs.rows.take()); row.Error != errNotFound {
		t.Fatalf("its row = %+v", row)
	}
	var list struct {
		Items []summary `json:"items"`
		Total int       `json:"total"`
	}
	_ = json.Unmarshal(hs.do(otherWriter, http.MethodGet, "/", nil).Body.Bytes(), &list)
	if list.Total != 1 || list.Items[0].Name != "ours" {
		t.Fatalf("another's list = %+v, want the shared one alone", list)
	}
	_ = json.Unmarshal(hs.do(writer, http.MethodGet, "/", nil).Body.Bytes(), &list)
	if list.Total != 2 {
		t.Fatalf("the owner's list = %+v, want both", list)
	}
}

func TestOnlyTheOwnerChangesTheVisibility(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	rec := hs.do(otherWriter, http.MethodPut, "/"+created.Dashboard.Metadata.ID, map[string]any{"dashboard": created.Dashboard, "visibility": "private"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("another making it private = %d, want 403", rec.Code)
	}
	if row := one(t, hs.rows.take()); row.Error != errPermission || field(t, row.After, "permission") != "owner" {
		t.Fatalf("its row = %+v after %s", row, row.After)
	}
	rec = hs.do(otherWriter, http.MethodPut, "/"+created.Dashboard.Metadata.ID, map[string]any{"dashboard": created.Dashboard})
	if rec.Code != http.StatusOK {
		t.Fatalf("another saving it as it is shared = %d %s", rec.Code, rec.Body.String())
	}
}

func TestTheListFindsByTheSearchRules(t *testing.T) {
	hs := newHarness(t)
	hs.create(writer, doc("web"), "shared")
	api := doc("api")
	api.Metadata.Tags = []string{"backend"}
	hs.create(writer, api, "shared")
	var list struct {
		Items []summary `json:"items"`
	}
	_ = json.Unmarshal(hs.do(reader, http.MethodGet, "/?tag=backend", nil).Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].Name != "api" {
		t.Fatalf("tag=backend found %+v", list.Items)
	}
	list.Items = nil
	_ = json.Unmarshal(hs.do(reader, http.MethodGet, "/?q=API", nil).Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].Name != "api" {
		t.Fatalf("q=API found %+v", list.Items)
	}
}

func TestTheCheckAnswersTheProblemsWithoutSaving(t *testing.T) {
	hs := newHarness(t)
	bad := doc("Bad Name")
	bad.Metadata.Title = strings.Repeat("t", maxTitle+1)
	body, _ := json.Marshal(bad)
	rec := hs.do(reader, http.MethodPost, "/validate", string(body))
	var got struct {
		Valid    bool            `json:"valid"`
		Problems []model.Problem `json:"problems"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("validate = %d %s", rec.Code, rec.Body.String())
	}
	paths := map[string]bool{}
	for _, p := range got.Problems {
		paths[p.Path] = true
	}
	if got.Valid || !paths["metadata.name"] || !paths["metadata.title"] {
		t.Fatalf("validate = %+v, want metadata.name and metadata.title", got)
	}
	if len(hs.store.rows) != 0 || len(hs.rows.take()) != 0 {
		t.Fatal("the check saved or recorded something")
	}
}

func TestAWriteWhileTheAuditStoreTakesNoRowIsRefused(t *testing.T) {
	st := newMemStore()
	a := &API{Store: st, Audit: &rows{}, NewID: func() string { return "00000000-0000-4000-8000-000000000001" }}
	r := chi.NewRouter()
	down := audit.RequireWritable(readier{errors.New("audit store down")})
	a.Routes(r, down)
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`))
	req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), writer))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable || len(st.rows) != 0 {
		t.Fatalf("a create with the audit store down = %d, %d dashboards", rec.Code, len(st.rows))
	}
}

type readier struct{ err error }

func (r readier) Ready(context.Context) error { return r.err }

// teamNamedBy is the teams of the tests: 1 data, 2 infra, and 100 and up the ones of the sync.
func teamNamedBy(id int) store.TeamRef {
	switch {
	case id == 1:
		return store.TeamRef{ID: 1, Name: "data", Source: store.SourceManual}
	case id == 2:
		return store.TeamRef{ID: 2, Name: "infra", Source: store.SourceManual}
	}
	return store.TeamRef{ID: id, Name: fmt.Sprintf("sso-%d", id), Source: store.SourceOIDC}
}

func teamsNamed(ids []int) []store.TeamRef {
	if ids == nil {
		return nil
	}
	out := []store.TeamRef{}
	for _, id := range ids {
		out = append(out, teamNamedBy(id))
	}
	return out
}
