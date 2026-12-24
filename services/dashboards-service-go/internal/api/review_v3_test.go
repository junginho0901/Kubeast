package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The review of the module's server steps V1 to V3: each test is one input and the answer the API should give.

// A library panel defined once in __elements and referenced by many panels is written out once per reference: the
// stored document is not bounded by the 1 MiB body.
func TestReviewAnImportStoresNoMoreThanABoundedDocument(t *testing.T) {
	content := strings.Repeat("x", 100<<10)
	bodyOf := func(refs int) []byte {
		panels := make([]string, refs)
		for i := range panels {
			panels[i] = fmt.Sprintf(`{"id":%d,"gridPos":{"x":0,"y":%d,"w":1,"h":1},"libraryPanel":{"uid":"big","name":"Big"}}`, i+1, i)
		}
		src := `{"title":"Many references","schemaVersion":39,` +
			`"__elements":{"big":{"uid":"big","name":"Big","kind":1,"model":{"type":"text","title":"Big","options":{"content":"` + content + `"}}}},` +
			`"panels":[` + strings.Join(panels, ",") + `]}`
		body, _ := json.Marshal(map[string]any{"grafana": json.RawMessage(src), "cluster": "c1"})
		return body
	}
	if rec := newHarness(t).do(writer, http.MethodPost, "/import", string(bodyOf(1))); rec.Code != http.StatusCreated {
		t.Fatalf("the same dashboard with one reference = %d %s, want 201", rec.Code, rec.Body.String())
	}
	hs := newHarness(t)
	body := bodyOf(400)
	if len(body) > MaxImportBytes {
		t.Fatalf("the body is %d bytes, past the cap", len(body))
	}
	rec := hs.do(writer, http.MethodPost, "/import", string(body))
	if rec.Code != http.StatusCreated {
		t.Logf("import = %d (refused): what this test asks for", rec.Code)
		return
	}
	var stored int
	for _, d := range hs.store.rows {
		spec, err := json.Marshal(d.Doc.Spec)
		if err != nil {
			t.Fatal(err)
		}
		stored = len(spec)
	}
	const most = 4 << 20
	if stored > most {
		t.Fatalf("an import body of %d bytes stored a spec of %d bytes (%dx) and answered %d bytes; want at most %d or a refusal",
			len(body), stored, stored/len(body), rec.Body.Len(), most)
	}
}

// Panels that share an id (or have none) are named p1, p1-2, p1-3 …: each name is looked for from -2 up, so the work
// grows with the square of the panels a body of under 1 MiB can hold.
func TestReviewAnImportOfManyPanelsWithOneIdIsQuick(t *testing.T) {
	var small time.Duration
	importOf := func(n int) time.Duration {
		hs := newHarness(t)
		panels := strings.TrimSuffix(strings.Repeat(`{"id":1},`, n), ",")
		src := `{"title":"Same ids","schemaVersion":39,"panels":[` + panels + `]}`
		body, _ := json.Marshal(map[string]any{"grafana": json.RawMessage(src), "cluster": "c1"})
		req := httptest.NewRequest(http.MethodPost, "/import", strings.NewReader(string(body)))
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), writer))
		done := make(chan int, 1)
		start := time.Now()
		go func() {
			rec := httptest.NewRecorder()
			hs.h.ServeHTTP(rec, req)
			done <- rec.Code
		}()
		select {
		case code := <-done:
			took := time.Since(start)
			t.Logf("%d panels (%d bytes): %d in %v", n, len(body), code, took)
			// 30000 panels convert to more than a save may send again (model.MaxSpecBytes): the import refuses them
			// with 413 once the conversion is past it, and what matters here is that it answers at once
			want := http.StatusCreated
			if n >= 30000 {
				want = http.StatusRequestEntityTooLarge
			}
			if code != want {
				t.Fatalf("the import of %d panels = %d, want %d", n, code, want)
			}
			return took
		case <-time.After(15 * time.Second):
			t.Fatalf("an import of %d panels with one id (%d bytes, under the 1 MiB cap) still runs after 15s; 3000 of them took %v",
				n, len(body), small)
		}
		return 0
	}
	small = importOf(3000)
	importOf(30000)
}

// The unique folder and name are those of every dashboard, another person's private one and one of a cluster the
// caller cannot read included: the 409 and the import's renamed_from say that such a dashboard is there.
func TestReviewAnotherPersonsPrivateDashboardNamesNothing(t *testing.T) {
	hs := newHarness(t)
	secret := doc("layoffs-2027")
	secret.Metadata.Folder = "hr"
	hs.create(writer, secret, "private")
	cuts := doc("budget-cuts")
	cuts.Metadata.Folder = "finance"
	hs.create(writer, cuts, "private")

	mine := doc("layoffs-2027")
	mine.Metadata.Folder = "hr"
	rec := hs.do(otherWriter, http.MethodPost, "/", map[string]any{"dashboard": mine, "visibility": "private"})
	hs.rows.take()
	if rec.Code == http.StatusConflict {
		t.Errorf("another person's create of folder hr, name layoffs-2027 = 409 %s; the only such dashboard is a private one it cannot see",
			strings.TrimSpace(rec.Body.String()))
	}

	src := json.RawMessage(`{"title":"Budget cuts","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`)
	rec, got := hs.importDoc(otherWriter, map[string]any{"grafana": src, "cluster": "c1", "folder": "finance"})
	hs.rows.take()
	if rec.Code != http.StatusCreated {
		t.Errorf("another person's import into folder finance = %d %s, want 201", rec.Code, rec.Body.String())
	} else if got.RenamedFrom != "" {
		t.Errorf("another person's import of \"Budget cuts\" into folder finance = renamed_from %q, name %q: it names a private dashboard it cannot see",
			got.RenamedFrom, got.Dashboard.Metadata.Name)
	}

	onC1 := doc("payments")
	onC1.Metadata.Folder = "ops"
	hs.create(writer, onC1, "shared")
	onC2 := doc("payments")
	onC2.Metadata.Folder = "ops"
	onC2.Metadata.Scope.Cluster = "c2"
	rec = hs.do(elsewhere, http.MethodPost, "/", map[string]any{"dashboard": onC2, "visibility": "shared"})
	hs.rows.take()
	if rec.Code == http.StatusConflict {
		t.Errorf("a create on c2 by a person without read on c1 = 409 %s; the dashboard of that name is on c1",
			strings.TrimSpace(rec.Body.String()))
	}
}

// newestFirst is the Store's List as PostgreSQL's answers it (ORDER BY updated_at DESC … LIMIT): the newest change
// first, at most limit of them, and whether there were more.
type newestFirst struct {
	*memStore
	order []string // ids, the newest change first
}

func (s *newestFirst) Create(ctx context.Context, d store.Dashboard, message string, keep store.Retention) (store.Dashboard, error) {
	out, err := s.memStore.Create(ctx, d, message, keep)
	if err == nil {
		s.order = append([]string{out.Doc.Metadata.ID}, s.order...)
	}
	return out, err
}

// The Store's List takes the list's question, the clusters the person may read among it, and answers the next page's
// cursor: this one keeps what memStore finds for it, in its own order, cut at the limit.
func (s *newestFirst) List(ctx context.Context, q store.ListQuery) ([]store.Summary, string, error) {
	all, _, err := s.memStore.List(ctx, store.ListQuery{Viewer: q.Viewer, Clusters: q.Clusters, Search: q.Search})
	if err != nil {
		return nil, "", err
	}
	byID := map[string]store.Summary{}
	for _, d := range all {
		byID[d.ID] = d
	}
	var out []store.Summary
	for _, id := range s.order {
		if d, ok := byID[id]; ok {
			out = append(out, d)
		}
	}
	next := ""
	if len(out) > q.Limit {
		out = out[:q.Limit]
		next = out[len(out)-1].ID
	}
	return out, next, nil
}

// The list cuts the store's answer at its limit before it keeps the dashboards the caller may read and the search
// finds: newer dashboards of a cluster the caller cannot read push theirs out, with no way to page to them.
func TestReviewTheListShowsAReadableDashboardBehindTheLimit(t *testing.T) {
	st := &newestFirst{memStore: newMemStore()}
	ids := 0
	a := &API{Store: st, Audit: &rows{}, Keep: store.Retention{Keep: 50}, ListLimit: 2, NewID: func() string {
		ids++
		return fmt.Sprintf("00000000-0000-4000-8000-%012d", ids)
	}}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	do := func(p auth.TokenPayload, method, path string, body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, strings.NewReader(string(b)))
		if body == nil {
			req = httptest.NewRequest(method, path, nil)
		}
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), p))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	if rec := do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("ours"), "visibility": "shared"}); rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	for _, n := range []string{"other-1", "other-2", "other-3"} {
		d := doc(n)
		d.Metadata.Scope.Cluster = "c2"
		if rec := do(elsewhere, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"}); rec.Code != http.StatusCreated {
			t.Fatalf("create %s = %d %s", n, rec.Code, rec.Body.String())
		}
	}
	var list struct {
		Items []summary `json:"items"`
		Total int       `json:"total"`
		More  bool      `json:"more"`
	}
	rec := do(reader, http.MethodGet, "/", nil)
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, it := range list.Items {
		names = append(names, it.Name)
	}
	sort.Strings(names)
	if len(names) != 1 || names[0] != "ours" {
		t.Fatalf("a reader of c1 lists %v (total %d, more %v); want [ours], the one dashboard of c1", names, list.Total, list.More)
	}
}

// staleGets answers Get from a copy read before another request changed the dashboard: the interleaving of a write's
// read (writeOne) and another save that commits before the write's own transaction.
type staleGets struct {
	*memStore
	stale map[string]store.Dashboard
}

func (s *staleGets) Get(ctx context.Context, id string) (store.Dashboard, error) {
	if d, ok := s.stale[id]; ok {
		return d, nil
	}
	return s.memStore.Get(ctx, id)
}

// A write checks visibility, owner and cluster on what it read before its transaction; the store's Update checks only
// the version and Delete nothing, so a change the owner made in between is written over.
func TestReviewAWriteChecksTheDashboardItChanges(t *testing.T) {
	hs := newHarness(t)
	ctx := context.Background()
	upd := hs.create(writer, doc("web"), "shared")
	del := hs.create(writer, doc("api"), "shared")
	stale := map[string]store.Dashboard{}
	for _, id := range []string{upd.Dashboard.Metadata.ID, del.Dashboard.Metadata.ID} {
		d, err := hs.store.Get(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		stale[id] = d
	}
	for _, e := range []envelope{upd, del} {
		if rec := hs.do(writer, http.MethodPut, "/"+e.Dashboard.Metadata.ID, map[string]any{"dashboard": e.Dashboard, "visibility": "private"}); rec.Code != http.StatusOK {
			t.Fatalf("the owner making it private = %d %s", rec.Code, rec.Body.String())
		}
	}
	hs.rows.take()

	a := &API{Store: &staleGets{memStore: hs.store, stale: stale}, Audit: hs.rows, Keep: store.Retention{Keep: 50}, NewID: func() string { return "unused" }}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	send := func(method, path string, body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, strings.NewReader(string(b)))
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), otherWriter))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	changed := upd.Dashboard
	changed.Metadata.Version = 2
	changed.Metadata.Title = "Changed by another"
	rec := send(http.MethodPut, "/"+upd.Dashboard.Metadata.ID, map[string]any{"dashboard": changed})
	now := hs.store.rows[upd.Dashboard.Metadata.ID]
	if rec.Code != http.StatusNotFound || now.Visibility != store.Private {
		t.Errorf("another person's save of a dashboard its owner made private = %d; now %s, %q, version %d; want 404 and it private",
			rec.Code, now.Visibility, now.Doc.Metadata.Title, now.Doc.Metadata.Version)
	}

	rec = send(http.MethodDelete, "/"+del.Dashboard.Metadata.ID, nil)
	if rec.Code != http.StatusNotFound || hs.store.deleted[del.Dashboard.Metadata.ID] {
		t.Errorf("another person's delete of a dashboard its owner made private = %d, deleted %v; want 404 and it kept",
			rec.Code, hs.store.deleted[del.Dashboard.Metadata.ID])
	}
}

// The check and the save take a text with U+0000, which PostgreSQL's text and jsonb refuse (22021, 22P05): the check
// says valid, and the save is the store's error, a 500, where a refusal of the document (400) is its answer.
func TestReviewTheCheckRefusesTextTheStoreCannotHold(t *testing.T) {
	hs := newHarness(t)
	d := doc("nul")
	d.Metadata.Title = "Web\x00title"
	body, _ := json.Marshal(d)
	if !strings.Contains(string(body), `\u0000`) {
		t.Fatalf("the body holds no \\u0000: %s", body)
	}
	rec := hs.do(reader, http.MethodPost, "/validate", string(body))
	var got struct {
		Valid bool `json:"valid"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got.Valid {
		t.Errorf("the check of a title holding \\u0000 = valid; PostgreSQL's text column refuses it")
	}
	rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d})
	hs.rows.take()
	if rec.Code != http.StatusBadRequest {
		t.Errorf("a create of a title holding \\u0000 = %d (on PostgreSQL the store's error, 500); want 400 invalid", rec.Code)
	}
}
