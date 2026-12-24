package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// nsWriter writes on c1 but only for one namespace of it, as the token's "ns" claim says; no write of it is accepted.
var nsWriter = auth.TokenPayload{UserID: "u-ns-writer", Email: "ns-writer@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}},
	Namespaces: map[string][]string{"c1": {"web"}}}

func routesOf(a *API) http.Handler {
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	return r
}

type viewHarness struct {
	*harness
	views *memSavedViews
}

func newViewHarness(t *testing.T) *viewHarness {
	t.Helper()
	hs := newHarness(t)
	views := newMemSavedViews()
	a := &API{Store: hs.store, Library: hs.lib, Annotations: hs.ann, SavedViews: views, Audit: hs.rows, Keep: store.Retention{Keep: 50},
		NewID: func() string {
			hs.ids++
			return fmt.Sprintf("00000000-0000-4000-9000-%012d", hs.ids)
		}}
	hs.h = routesOf(a)
	return &viewHarness{harness: hs, views: views}
}

func viewBody(title string) map[string]any {
	return map[string]any{"cluster": "c1", "signal": "logs", "title": title, "visibility": "private",
		"state": map[string]any{"query": `{app="web"} |= "error"`, "range": "1h"}}
}

func (vh *viewHarness) add(p auditPerson, body map[string]any) (savedViewEnvelope, *httptest.ResponseRecorder) {
	vh.t.Helper()
	rec := vh.do(p, http.MethodPost, "/saved-views", body)
	var v savedViewEnvelope
	if rec.Code == http.StatusCreated {
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
			vh.t.Fatal(err)
		}
	}
	return v, rec
}

type viewList struct {
	Items []savedViewSummary `json:"items"`
	More  bool               `json:"more"`
	Total int                `json:"total"`
}

func (vh *viewHarness) list(p auditPerson, query string) (viewList, int) {
	vh.t.Helper()
	rec := vh.do(p, http.MethodGet, "/saved-views"+query, nil)
	var l viewList
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &l); err != nil {
			vh.t.Fatal(err)
		}
	}
	return l, rec.Code
}

func TestASavedViewIsAddedReadChangedAndRemovedWithItsRows(t *testing.T) {
	vh := newViewHarness(t)
	v, rec := vh.add(writer, viewBody("  web errors  "))
	if rec.Code != http.StatusCreated {
		t.Fatalf("add = %d %s", rec.Code, rec.Body.String())
	}
	if v.Title != "web errors" || v.Owner != writer.UserID || v.Visibility != "private" || v.Signal != "logs" || v.Cluster != "c1" || !strings.Contains(string(v.State), "error") {
		t.Fatalf("added = %+v", v)
	}
	row := one(t, vh.rows.take())
	if row.Action != ActionSavedViewCreate || row.Result != audit.ResultSuccess || row.Service != audit.ServiceDashboards || row.TargetType != "saved_view" ||
		row.TargetID != v.ID || row.Cluster != "c1" || row.ActorUserID != writer.UserID || field(t, row.After, "title") != "web errors" ||
		field(t, row.After, "state_bytes") == nil {
		t.Fatalf("add row = %+v after %s", row, row.After)
	}
	if strings.Contains(string(row.After), "error") && strings.Contains(string(row.After), "app=") {
		t.Fatalf("the row holds the state: %s", row.After)
	}

	// the owner reads it, with its state; a list leaves the state out
	if rec := vh.do(writer, http.MethodGet, "/saved-views/"+v.ID, nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"state"`) {
		t.Fatalf("get = %d %s", rec.Code, rec.Body.String())
	}
	if rec := vh.do(writer, http.MethodGet, "/saved-views", nil); rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"state"`) || strings.Contains(rec.Body.String(), "app=") {
		t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
	}
	if got := vh.rows.take(); len(got) != 0 {
		t.Fatalf("a read left rows: %+v", got)
	}

	// a change: share it and rename it
	rec = vh.do(writer, http.MethodPatch, "/saved-views/"+v.ID, map[string]any{"title": "web errors 1h", "visibility": "shared"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, vh.rows.take())
	if row.Action != ActionSavedViewUpdate || field(t, row.Before, "visibility") != "private" || field(t, row.After, "visibility") != "shared" || field(t, row.After, "title") != "web errors 1h" {
		t.Fatalf("patch row = %+v before %s after %s", row, row.Before, row.After)
	}
	// the state it had stays when a change sends none
	if got, _ := vh.views.SavedViewGet(context.Background(), v.ID); !strings.Contains(string(got.State), "error") {
		t.Fatalf("state after a rename = %s", got.State)
	}
	if l, _ := vh.list(reader, ""); len(l.Items) != 1 || l.Items[0].ID != v.ID {
		t.Fatalf("the reader's list = %+v", l)
	}

	if rec := vh.do(writer, http.MethodDelete, "/saved-views/"+v.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, vh.rows.take())
	if row.Action != ActionSavedViewDelete || row.Result != audit.ResultSuccess || row.TargetID != v.ID || field(t, row.Before, "title") != "web errors 1h" {
		t.Fatalf("delete row = %+v", row)
	}
	if rec := vh.do(writer, http.MethodDelete, "/saved-views/"+v.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("second delete = %d", rec.Code)
	}
	if row = one(t, vh.rows.take()); row.Result != audit.ResultFailure || row.Error != errNotFound {
		t.Fatalf("second delete row = %+v", row)
	}
}

// Another person's private view is not there: not in a list, a read, a change or a removal, and the answer of each is the
// one for an id that names none.
func TestAnotherPersonsPrivateViewIsNotThere(t *testing.T) {
	vh := newViewHarness(t)
	v, _ := vh.add(writer, viewBody("mine"))
	vh.rows.take()
	for _, p := range []auditPerson{otherWriter, reader} {
		if l, code := vh.list(p, ""); code != http.StatusOK || len(l.Items) != 0 {
			t.Fatalf("%s's list = %d %+v", p.UserID, code, l)
		}
		for _, c := range []struct {
			method string
			body   any
		}{{http.MethodGet, nil}, {http.MethodPatch, map[string]any{"title": "x"}}, {http.MethodDelete, nil}} {
			if rec := vh.do(p, c.method, "/saved-views/"+v.ID, c.body); rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "No saved view has this id") {
				t.Fatalf("%s %s = %d %s", p.UserID, c.method, rec.Code, rec.Body.String())
			}
		}
	}
	for _, row := range vh.rows.take() {
		if row.Result != audit.ResultFailure || row.Error != errNotFound {
			t.Fatalf("row = %+v", row)
		}
	}
	if got, err := vh.views.SavedViewGet(context.Background(), v.ID); err != nil || got.Title != "mine" {
		t.Fatalf("the view after the refusals = %+v %v", got, err)
	}
}

// A shared view is read by whoever reads dashboards on its cluster, and changed or removed by its owner alone.
func TestASharedViewIsReadByReadersAndChangedByItsOwnerAlone(t *testing.T) {
	vh := newViewHarness(t)
	body := viewBody("shared one")
	body["visibility"] = "shared"
	v, _ := vh.add(writer, body)
	vh.rows.take()
	if rec := vh.do(reader, http.MethodGet, "/saved-views/"+v.ID, nil); rec.Code != http.StatusOK {
		t.Fatalf("reader get = %d", rec.Code)
	}
	if rec := vh.do(nobody, http.MethodGet, "/saved-views/"+v.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a person with no read on c1 = %d", rec.Code)
	}
	for _, c := range []struct {
		name   string
		p      auditPerson
		method string
		status int
		code   string
	}{
		{"another writer changes", otherWriter, http.MethodPatch, http.StatusForbidden, errOwnerOnly},
		{"another writer removes", otherWriter, http.MethodDelete, http.StatusForbidden, errOwnerOnly},
		{"a reader changes", reader, http.MethodPatch, http.StatusForbidden, errPermission},
		{"a reader removes", reader, http.MethodDelete, http.StatusForbidden, errPermission},
	} {
		var b any
		if c.method == http.MethodPatch {
			b = map[string]any{"title": "taken over"}
		}
		rec := vh.do(c.p, c.method, "/saved-views/"+v.ID, b)
		if rec.Code != c.status {
			t.Fatalf("%s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, vh.rows.take()); row.Result != audit.ResultFailure || row.Error != c.code || row.ActorUserID != c.p.UserID || row.TargetID != v.ID {
			t.Fatalf("%s row = %+v", c.name, row)
		}
	}
	if got, _ := vh.views.SavedViewGet(context.Background(), v.ID); got.Title != "shared one" {
		t.Fatalf("the view was changed: %+v", got)
	}
	// the owner may change it back to private; then the reader no longer sees it
	if rec := vh.do(writer, http.MethodPatch, "/saved-views/"+v.ID, map[string]any{"visibility": "private"}); rec.Code != http.StatusOK {
		t.Fatalf("unshare = %d", rec.Code)
	}
	if rec := vh.do(reader, http.MethodGet, "/saved-views/"+v.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("reader get after unshare = %d", rec.Code)
	}
}

func TestAViewWriteAsksTheWritePermissionOnItsCluster(t *testing.T) {
	vh := newViewHarness(t)
	for _, c := range []struct {
		name string
		p    auditPerson
		body map[string]any
		code string
	}{
		{"a reader", reader, viewBody("r"), errPermission},
		{"no read on the cluster", nobody, viewBody("n"), errPermission},
		{"a writer of another cluster", writer, func() map[string]any { b := viewBody("o"); b["cluster"] = "c2"; return b }(), errPermission},
		{"a grant limited to namespaces", nsWriter, viewBody("ns"), errNamespaceLimited},
	} {
		rec := vh.do(c.p, http.MethodPost, "/saved-views", c.body)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, vh.rows.take()); row.Result != audit.ResultFailure || row.Error != c.code || row.ActorUserID != c.p.UserID {
			t.Fatalf("%s row = %+v", c.name, row)
		}
	}
	if len(vh.views.rows) != 0 {
		t.Fatalf("a refused add stored %+v", vh.views.rows)
	}
}

// A grant limited to namespaces reads the shared views of its cluster as it reads its dashboards and changes none; a
// grant limited to no namespace reads none.
func TestNamespaceLimitedGrantsReadSharedViewsAndChangeNone(t *testing.T) {
	vh := newViewHarness(t)
	shared := viewBody("shared")
	shared["visibility"] = "shared"
	pub, _ := vh.add(writer, shared)
	priv, _ := vh.add(writer, viewBody("private"))
	vh.rows.take()
	if l, code := vh.list(nsReader, ""); code != http.StatusOK || len(l.Items) != 1 || l.Items[0].ID != pub.ID {
		t.Fatalf("the namespace reader's list = %d %+v", code, l)
	}
	if rec := vh.do(nsReader, http.MethodGet, "/saved-views/"+pub.ID, nil); rec.Code != http.StatusOK {
		t.Fatalf("ns get = %d", rec.Code)
	}
	if rec := vh.do(nsReader, http.MethodGet, "/saved-views/"+priv.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("ns get private = %d", rec.Code)
	}
	if l, _ := vh.list(noneWriter, ""); len(l.Items) != 0 {
		t.Fatalf("the grant limited to none lists %+v", l)
	}
	if rec := vh.do(noneWriter, http.MethodGet, "/saved-views/"+pub.ID, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("none get = %d", rec.Code)
	}
	for _, p := range []auditPerson{nsReader, nsWriter} {
		for _, method := range []string{http.MethodPatch, http.MethodDelete} {
			var b any
			if method == http.MethodPatch {
				b = map[string]any{"title": "x"}
			}
			if rec := vh.do(p, method, "/saved-views/"+pub.ID, b); rec.Code != http.StatusForbidden {
				t.Fatalf("%s %s = %d", p.UserID, method, rec.Code)
			}
		}
	}
	for _, row := range vh.rows.take() {
		if row.Result != audit.ResultFailure {
			t.Fatalf("row = %+v", row)
		}
	}
}

func TestAViewIsCheckedOnTheWayIn(t *testing.T) {
	vh := newViewHarness(t)
	big := viewBody("big")
	big["state"] = map[string]any{"q": strings.Repeat("a", store.MaxSavedViewStateBytes)}
	deep := viewBody("deep")
	deep["state"] = json.RawMessage(strings.Repeat(`{"a":`, 25) + "1" + strings.Repeat("}", 25))
	for name, b := range map[string]map[string]any{
		"no title":       {"cluster": "c1", "signal": "logs", "state": map[string]any{}},
		"blank title":    func() map[string]any { x := viewBody("   "); return x }(),
		"long title":     viewBody(strings.Repeat("t", 101)),
		"NUL in title":   viewBody("a\x00b"),
		"bad signal":     func() map[string]any { x := viewBody("s"); x["signal"] = "events"; return x }(),
		"bad visibility": func() map[string]any { x := viewBody("v"); x["visibility"] = "team"; return x }(),
		"no cluster":     func() map[string]any { x := viewBody("c"); delete(x, "cluster"); return x }(),
		"state not obj":  func() map[string]any { x := viewBody("a"); x["state"] = []int{1}; return x }(),
		"no state":       func() map[string]any { x := viewBody("n"); delete(x, "state"); return x }(),
		"state too big":  big,
		"state too deep": deep,
		"state with NUL": func() map[string]any { x := viewBody("z"); x["state"] = json.RawMessage(`{"q":"a\u0000b"}`); return x }(),
	} {
		rec := vh.do(writer, http.MethodPost, "/saved-views", b)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d %s", name, rec.Code, rec.Body.String())
		}
		if row := one(t, vh.rows.take()); row.Result != audit.ResultFailure || row.Error != errInvalid {
			t.Fatalf("%s row = %+v", name, row)
		}
	}
	if rec := vh.do(writer, http.MethodPost, "/saved-views", `{"cluster":"c1","signal":"logs","title":"x","state":{},"owner_user_id":"u-other"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("an unknown field = %d", rec.Code)
	}
	vh.rows.take()
	v, _ := vh.add(writer, viewBody("ok"))
	vh.rows.take()
	for name, b := range map[string]any{
		"nothing set": map[string]any{}, "cluster": map[string]any{"cluster": "c2"}, "signal": map[string]any{"signal": "traces"},
		"visibility": map[string]any{"visibility": "all"}, "id": "not json",
	} {
		if rec := vh.do(writer, http.MethodPatch, "/saved-views/"+v.ID, b); rec.Code != http.StatusBadRequest {
			t.Fatalf("patch %s = %d", name, rec.Code)
		}
		if row := one(t, vh.rows.take()); row.Result != audit.ResultFailure || row.Error != errInvalid {
			t.Fatalf("patch %s row = %+v", name, row)
		}
	}
	if rec := vh.do(writer, http.MethodGet, "/saved-views/not-a-uuid", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("a bad id = %d", rec.Code)
	}
	if rec := vh.do(writer, http.MethodPatch, "/saved-views/not-a-uuid", map[string]any{"title": "x"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("a bad id on a change = %d", rec.Code)
	}
	if row := one(t, vh.rows.take()); row.Error != errInvalid {
		t.Fatalf("bad id row = %+v", row)
	}
}

func TestATitleIsTakenOnceAndTheOwnersViewsAreCapped(t *testing.T) {
	vh := newViewHarness(t)
	vh.views.owned = 2
	if _, rec := vh.add(writer, viewBody("one")); rec.Code != http.StatusCreated {
		t.Fatalf("first = %d", rec.Code)
	}
	if _, rec := vh.add(writer, viewBody("ONE")); rec.Code != http.StatusConflict {
		t.Fatalf("the same title in another case = %d", rec.Code)
	}
	other := viewBody("one")
	other["signal"] = "traces"
	second, rec := vh.add(writer, other)
	if rec.Code != http.StatusCreated {
		t.Fatalf("the same title on another signal = %d %s", rec.Code, rec.Body.String())
	}
	if _, rec := vh.add(writer, viewBody("three")); rec.Code != http.StatusConflict {
		t.Fatalf("past the cap = %d", rec.Code)
	}
	// traces and logs are different signals: the rename to the title of the logs view is no conflict
	if rec := vh.do(writer, http.MethodPatch, "/saved-views/"+second.ID, map[string]any{"title": "one"}); rec.Code != http.StatusOK {
		t.Fatalf("rename on its own signal = %d", rec.Code)
	}
	if _, rec := vh.add(otherWriter, viewBody("one")); rec.Code != http.StatusCreated {
		t.Fatalf("another owner's same title = %d", rec.Code)
	}
	var codes []string
	for _, row := range vh.rows.take() {
		if row.Error != "" {
			codes = append(codes, row.Error)
		}
	}
	if got := strings.Join(codes, ","); got != "name_taken,saved_view_limit" {
		t.Fatalf("failure codes = %q", got)
	}
}

// The dashboard search finds saved views too, when it is asked to (?saved=true), and the answer without it is the one
// it always was.
func TestTheDashboardSearchFindsSavedViewsOnlyWhenAsked(t *testing.T) {
	vh := newViewHarness(t)
	own := viewBody("web error logs")
	mine, _ := vh.add(writer, own)
	pub := viewBody("web slow traces")
	pub["visibility"] = "shared"
	pub["signal"] = "traces"
	shared, _ := vh.add(otherWriter, pub)
	vh.add(otherWriter, viewBody("web private of another"))
	vh.rows.take()

	plain := vh.do(writer, http.MethodGet, "/?q=web", nil)
	if plain.Code != http.StatusOK || strings.Contains(plain.Body.String(), "saved_views") {
		t.Fatalf("the search without saved = %d %s", plain.Code, plain.Body.String())
	}
	rec := vh.do(writer, http.MethodGet, "/?q=web&saved=true", nil)
	var got struct {
		Items      []json.RawMessage  `json:"items"`
		SavedViews []savedViewSummary `json:"saved_views"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
		t.Fatalf("the search = %d %s", rec.Code, rec.Body.String())
	}
	if one := vh.do(writer, http.MethodGet, "/?q=web&saved=1", nil); !strings.Contains(one.Body.String(), `"saved_views"`) {
		t.Fatalf("saved=1 asks for the saved views as saved=true does: %s", one.Body.String())
	}
	ids := map[string]bool{}
	for _, s := range got.SavedViews {
		ids[s.ID] = true
	}
	if len(got.SavedViews) != 2 || !ids[mine.ID] || !ids[shared.ID] {
		t.Fatalf("saved views found = %+v", got.SavedViews)
	}
	if strings.Contains(rec.Body.String(), "app=") {
		t.Fatalf("the search answers a state: %s", rec.Body.String())
	}
	// by tag, folder or metric no view matches; a person who reads no cluster gets none
	for _, q := range []string{"tag=a", "folder=f", "metric=up"} {
		var none struct {
			SavedViews []savedViewSummary `json:"saved_views"`
		}
		rec := vh.do(writer, http.MethodGet, "/?saved=true&"+q, nil)
		if json.Unmarshal(rec.Body.Bytes(), &none) != nil || none.SavedViews == nil || len(none.SavedViews) != 0 {
			t.Fatalf("%s = %s", q, rec.Body.String())
		}
	}
	if rec := vh.do(nobody, http.MethodGet, "/?saved=true", nil); rec.Code != http.StatusForbidden && strings.Contains(rec.Body.String(), mine.ID) {
		t.Fatalf("nobody's search = %d %s", rec.Code, rec.Body.String())
	}
	if rec := vh.do(reader, http.MethodGet, "/?saved=true&q=web", nil); strings.Contains(rec.Body.String(), mine.ID) || !strings.Contains(rec.Body.String(), shared.ID) {
		t.Fatalf("reader's search = %s", rec.Body.String())
	}
}

func TestAServiceWithoutTheStoreServesNoSavedViewsAndAddsNothingToTheSearch(t *testing.T) {
	hs := newHarness(t)
	hs.h = routesOf(&API{Store: hs.store, Library: hs.lib, Annotations: hs.ann, Audit: hs.rows, NewID: func() string { return "" }}) // no SavedViews
	for _, c := range [][2]string{{http.MethodGet, "/saved-views"}, {http.MethodPost, "/saved-views"}} {
		if rec := hs.do(writer, c[0], c[1], map[string]any{}); rec.Code != http.StatusNotFound {
			t.Fatalf("%s %s = %d", c[0], c[1], rec.Code)
		}
	}
	if len(hs.rows.take()) != 0 {
		t.Fatal("a route that is not served left a row")
	}
	rec := hs.do(writer, http.MethodGet, "/?saved=true", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"saved_views":[]`) {
		t.Fatalf("the search = %d %s", rec.Code, rec.Body.String())
	}
}

func TestTheListIsPagedAndLimited(t *testing.T) {
	vh := newViewHarness(t)
	for i := 0; i < 3; i++ {
		vh.add(writer, viewBody(fmt.Sprintf("v%d", i)))
	}
	vh.rows.take()
	if l, code := vh.list(writer, "?limit=2"); code != http.StatusOK || len(l.Items) != 2 || !l.More {
		t.Fatalf("limit = %d %+v", code, l)
	}
	for _, q := range []string{"?limit=0", "?limit=x", "?signal=events"} {
		if _, code := vh.list(writer, q); code != http.StatusBadRequest {
			t.Fatalf("%s = %d", q, code)
		}
	}
	if l, _ := vh.list(writer, "?signal=traces"); len(l.Items) != 0 {
		t.Fatalf("signal filter = %+v", l)
	}
	if _, code := vh.list(nobody, ""); code != http.StatusForbidden {
		t.Fatalf("a person who reads nothing = %d", code)
	}
}

// wideViews lists every view whoever asks: the rule in the handler is what holds, whatever the store's filter does.
type wideViews struct{ *memSavedViews }

func (l wideViews) SavedViewList(ctx context.Context, q store.SavedViewQuery) ([]store.SavedViewSummary, string, error) {
	q.Viewer, q.Clusters = "", store.Clusters{Every: true}
	l.mu.Lock()
	defer l.mu.Unlock()
	out := []store.SavedViewSummary{}
	for _, v := range l.rows {
		out = append(out, v.SummaryOf())
	}
	return out, "", nil
}

func TestTheListHoldsTheReadRuleWhateverTheStoreAnswers(t *testing.T) {
	vh := newViewHarness(t)
	vh.add(writer, viewBody("private of the writer"))
	other := viewBody("elsewhere")
	other["cluster"] = "c2"
	vh.views.rows = append(vh.views.rows, store.SavedView{ID: "00000000-0000-4000-9000-0000000000aa", Owner: "u-x", Cluster: "c2", Signal: "logs", Title: "c2 shared", Visibility: store.Shared})
	a := &API{Store: vh.store, SavedViews: wideViews{vh.views}, Audit: vh.rows, NewID: func() string { return "" }}
	vh.h = routesOf(a)
	if l, code := vh.list(reader, ""); code != http.StatusOK || len(l.Items) != 0 {
		t.Fatalf("the reader's list = %d %+v", code, l)
	}
	if rec := vh.do(reader, http.MethodGet, "/?saved=true", nil); strings.Contains(rec.Body.String(), "private of the writer") || strings.Contains(rec.Body.String(), "c2 shared") {
		t.Fatalf("the search answered more than it may: %s", rec.Body.String())
	}
}
