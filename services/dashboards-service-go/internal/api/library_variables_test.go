package api

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// memVariables is the LibraryVariableStore in memory; internal/store's tests hold the Postgres one. A use is put there
// by a test, since memStore's save writes none.
type memVariables struct {
	mu      sync.Mutex
	ds      *memStore
	rows    map[string]*store.LibraryVariable
	deleted map[string]bool
	uses    map[string][]store.LibraryVariableUse
}

func newMemVariables(ds *memStore) *memVariables {
	return &memVariables{ds: ds, rows: map[string]*store.LibraryVariable{}, deleted: map[string]bool{}, uses: map[string][]store.LibraryVariableUse{}}
}

func (m *memVariables) with(v store.LibraryVariable) store.LibraryVariable {
	seen := map[string]bool{}
	for _, u := range m.uses[v.ID] {
		seen[u.DashboardID] = true
	}
	v.Uses = len(seen)
	v.Variable.Name = v.Name
	return v
}

func (m *memVariables) LibraryVariableList(_ context.Context, q store.LibraryListQuery) ([]store.LibrarySummary, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []store.LibrarySummary{}
	for id, v := range m.rows {
		if !m.deleted[id] && (v.Visibility == store.Shared || v.Owner == q.Viewer) && q.Clusters.Has(v.Cluster) &&
			strings.Contains(strings.ToLower(v.Name), strings.ToLower(q.Text)) && (q.Kind == "" || v.Variable.Kind == q.Kind) {
			out = append(out, store.LibrarySummary{ID: v.ID, UID: v.UID, Name: v.Name, Folder: v.Folder, Cluster: v.Cluster,
				Kind: v.Variable.Kind, Owner: v.Owner, Visibility: v.Visibility, EditAccess: v.EditAccess, Version: v.Version, Uses: m.with(*v).Uses, InFolder: v.InFolder})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	if len(out) > q.Limit {
		return out[:q.Limit], true, nil
	}
	return out, false, nil
}

func (m *memVariables) held(id string, check store.Check, release *bool) (*store.LibraryVariable, error) {
	v, ok := m.rows[id]
	if !ok || m.deleted[id] {
		return nil, store.ErrNotFound
	}
	if check != nil {
		if err := check(store.Held{Owner: v.Owner, Visibility: v.Visibility, Cluster: v.Cluster, Folder: v.Folder, Name: v.Name, Version: v.Version, UID: v.UID, EditAccess: v.EditAccess, Teams: []store.TeamRef{}, InFolder: v.InFolder, Release: release}); err != nil {
			return nil, err
		}
	}
	return v, nil
}

func (m *memVariables) LibraryVariableGet(_ context.Context, id string) (store.LibraryVariable, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, err := m.held(id, nil, nil)
	if err != nil {
		return store.LibraryVariable{}, err
	}
	return m.with(*v), nil
}

func (m *memVariables) clash(id string, n store.LibraryVariable) error {
	for other, v := range m.rows {
		if other == id || m.deleted[other] {
			continue
		}
		if n.UID != "" && v.UID == n.UID && n.Visibility == store.Shared && v.Visibility == store.Shared {
			return store.ErrLibraryVariableUIDTaken
		}
		if v.Owner == n.Owner && v.Folder == n.Folder && v.Name == n.Name {
			return store.ErrLibraryVariableNameTaken
		}
	}
	return nil
}

// stored is the definition as a row keeps it.
func stored(v model.Variable) model.Variable {
	b, _ := store.VariableDefinition(v)
	var out model.Variable
	_ = json.Unmarshal(b, &out)
	return out
}

func (m *memVariables) LibraryVariableCreate(_ context.Context, v store.LibraryVariable) (store.LibraryVariable, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.clash("", v); err != nil {
		return store.LibraryVariable{}, err
	}
	inFolder, err := placed(m.ds, v.Folder, v.Visibility, v.CheckPlace)
	if err != nil {
		return store.LibraryVariable{}, err
	}
	v.InFolder, v.CheckPlace = inFolder, nil
	v.Version, v.Variable = 1, stored(v.Variable)
	if v.EditAccess == "" {
		v.EditAccess = store.EditInherit
	}
	m.rows[v.ID] = &v
	return m.with(v), nil
}

func (m *memVariables) LibraryVariableUpdate(_ context.Context, id string, asked int, n store.LibraryVariable, check store.Check) (store.LibraryVariable, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	release := new(bool)
	v, err := m.held(id, check, release)
	if err != nil {
		return store.LibraryVariable{}, err
	}
	if v.Version != asked {
		return store.LibraryVariable{}, &store.VersionConflict{Asked: asked, Current: v.Version}
	}
	n.Owner = v.Owner
	if err := m.clash(id, n); err != nil {
		return store.LibraryVariable{}, err
	}
	v.InFolder = kept(m.ds, n.Folder, n.Visibility, v.InFolder, *release)
	v.UID, v.Name, v.Folder, v.Cluster, v.Visibility, v.Variable = n.UID, n.Name, n.Folder, n.Cluster, n.Visibility, stored(n.Variable)
	if n.EditAccess != "" {
		v.EditAccess = n.EditAccess
	}
	v.Version++
	return m.with(*v), nil
}

func (m *memVariables) LibraryVariableDelete(_ context.Context, id string, check store.Check) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, err := m.held(id, check, new(bool))
	if err != nil {
		return err
	}
	if n := m.with(*v).Uses; n > 0 {
		return &store.LibraryVariableInUse{Uses: n}
	}
	m.deleted[id] = true
	return nil
}

func (m *memVariables) LibraryVariableMany(_ context.Context, ids []string) (map[string]store.LibraryVariable, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]store.LibraryVariable{}
	for _, id := range ids {
		if v, ok := m.rows[id]; ok && !m.deleted[id] {
			out[id] = m.with(*v)
		}
	}
	return out, nil
}

func (m *memVariables) LibraryVariableUses(_ context.Context, id string) ([]store.LibraryVariableUse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]store.LibraryVariableUse{}, m.uses[id]...), nil
}

func queryVariable(expr string) model.Variable {
	return model.Variable{Kind: model.VarQuery, Store: model.StorePrometheus, Query: &model.VariableQuery{Fn: "label_values", Expr: expr, Label: "job"}}
}

func variableReq(name, cluster, visibility string, v model.Variable) map[string]any {
	return map[string]any{"name": name, "cluster": cluster, "visibility": visibility, "variable": v}
}

func (hs *harness) createVariable(p auditPerson, name, cluster, visibility string) variableEnvelope {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/library-variables", variableReq(name, cluster, visibility, queryVariable("up")))
	if rec.Code != http.StatusCreated {
		hs.t.Fatalf("create library variable = %d %s", rec.Code, rec.Body.String())
	}
	var e variableEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		hs.t.Fatal(err)
	}
	hs.rows.take()
	return e
}

func TestLibraryVariableWritesKeepTheDefinitionAndLeaveTheirRows(t *testing.T) {
	hs := newHarness(t)
	v := queryVariable("secretexpr")
	v.Name, v.Hide, v.Current = "other", 2, json.RawMessage(`{"value":"picked"}`)
	rec := hs.do(writer, http.MethodPost, "/library-variables", variableReq("job", "c1", "shared", v))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var made variableEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	if made.Variable.Name != "job" || made.Variable.Hide != 0 || made.Variable.Current != nil || made.Version != 1 || made.Owner != writer.UserID {
		t.Fatalf("created = %+v", made)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionVariableCreate || row.TargetType != "library_variable" || row.TargetID != made.ID || row.Result != audit.ResultSuccess ||
		field(t, row.After, "kind") != "query" || strings.Contains(string(row.After), "secretexpr") {
		t.Fatalf("create row = %+v %s", row, row.After)
	}

	up := variableReq("job", "c1", "shared", queryVariable("up2"))
	up["version"] = 1
	if rec := hs.do(writer, http.MethodPut, "/library-variables/"+made.ID, up); rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	row = one(t, hs.rows.take())
	if row.Action != ActionVariableUpdate || field(t, row.After, "uses") != float64(0) || field(t, row.After, "version") != float64(2) {
		t.Fatalf("update row = %+v %s", row, row.After)
	}
	rec = hs.do(writer, http.MethodPut, "/library-variables/"+made.ID, up)
	if rec.Code != http.StatusConflict {
		t.Fatalf("a stale version = %d %s", rec.Code, rec.Body.String())
	}
	if row = one(t, hs.rows.take()); row.Error != errVersionConflict {
		t.Fatalf("conflict row = %+v", row)
	}

	rec = hs.do(writer, http.MethodPost, "/library-variables", variableReq("job", "c1", "private", queryVariable("up")))
	if rec.Code != http.StatusConflict || one(t, hs.rows.take()).Error != errNameTaken {
		t.Fatalf("name taken = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodDelete, "/library-variables/"+made.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	if row = one(t, hs.rows.take()); row.Action != ActionVariableDelete || row.Result != audit.ResultSuccess || len(row.Before) == 0 {
		t.Fatalf("delete row = %+v", row)
	}
	if rec := hs.do(writer, http.MethodGet, "/library-variables/"+made.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a deleted one = %d", rec.Code)
	}
}

func TestALibraryVariableUIDIsOneAmongTheSharedOnesAlone(t *testing.T) {
	hs := newHarness(t)
	ids := map[string]string{}
	for name, p := range map[string]auditPerson{"holder": writer, "second": otherWriter} {
		body := variableReq(name, "c1", "private", queryVariable("up"))
		body["uid"] = "env"
		rec := hs.do(p, http.MethodPost, "/library-variables", body)
		var e variableEnvelope
		if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &e) != nil {
			t.Fatalf("a private one = %d %s", rec.Code, rec.Body.String())
		}
		ids[name] = e.ID
	}
	share := func(p auditPerson, name string) (int, string) {
		body := variableReq(name, "c1", "shared", queryVariable("up"))
		body["uid"], body["version"] = "env", 1
		rec := hs.do(p, http.MethodPut, "/library-variables/"+ids[name], body)
		return rec.Code, rec.Body.String()
	}
	if code, body := share(writer, "holder"); code != http.StatusOK {
		t.Fatalf("the first shared = %d %s", code, body)
	}
	hs.rows.take()
	code, body := share(otherWriter, "second")
	if code != http.StatusConflict || !strings.Contains(body, "uid") {
		t.Fatalf("the second shared = %d %s", code, body)
	}
	for _, told := range []string{"holder", ids["holder"], writer.UserID, "c1"} {
		if strings.Contains(body, told) {
			t.Errorf("the refusal tells %q: %s", told, body)
		}
	}
	if row := one(t, hs.rows.take()); row.Error != errNameTaken {
		t.Errorf("row = %+v", row)
	}
}

func TestALibraryVariablesSizeIsTheOneTheDatabaseWillHold(t *testing.T) {
	hs := newHarness(t)
	numbers := "[" + strings.TrimSuffix(strings.Repeat("1e308,", 2650), ",") + "]"
	rec := hs.do(writer, http.MethodPost, "/library-variables",
		`{"name":"a","cluster":"c1","variable":{"kind":"textbox","ext":{"query":`+numbers+`}}}`)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"path":"variable"`) {
		t.Errorf("numbers written out in full = %d %.200s", rec.Code, rec.Body.String())
	}
	rec = hs.do(writer, http.MethodPost, "/library-variables",
		`{"name":"b","cluster":"c1","variable":{"kind":"textbox","ext":{"query":"`+strings.Repeat("<", 3000)+`"}}}`)
	if rec.Code != http.StatusCreated {
		t.Errorf("3000 '<' = %d %.200s", rec.Code, rec.Body.String())
	}
}

// staleVariables answers a read with an older row than the one a write then holds.
type staleVariables struct {
	*memVariables
	stale *store.LibraryVariable
}

func (s *staleVariables) LibraryVariableGet(ctx context.Context, id string) (store.LibraryVariable, error) {
	if s.stale != nil && s.stale.ID == id {
		return *s.stale, nil
	}
	return s.memVariables.LibraryVariableGet(ctx, id)
}

func TestALibraryVariableIsNotMovedToAClusterItsOwnerDoesNotWrite(t *testing.T) {
	hs := newHarness(t)
	v := hs.createVariable(writer, "job", "c1", "shared")
	for _, cluster := range []string{"c2", "*"} {
		body := variableReq("job", cluster, "shared", queryVariable("up"))
		body["version"] = 1
		rec := hs.do(writer, http.MethodPut, "/library-variables/"+v.ID, body)
		if rec.Code != http.StatusForbidden {
			t.Errorf("to %s = %d %s", cluster, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errPermission {
			t.Errorf("to %s row = %+v", cluster, row)
		}
	}
}

func TestOnlyTheOwnerChangesALibraryVariablesUID(t *testing.T) {
	var s *staleVariables
	hs := newHarnessWith(t, func(hs *harness, a *API) {
		s = &staleVariables{memVariables: hs.vars}
		a.LibraryVariables = s
	})
	body := variableReq("job", "c1", "shared", queryVariable("up"))
	body["uid"] = "owners"
	rec := hs.do(writer, http.MethodPost, "/library-variables", body)
	var made variableEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	body["uid"], body["version"] = "stolen", 1
	if rec := hs.do(otherWriter, http.MethodPut, "/library-variables/"+made.ID, body); rec.Code != http.StatusForbidden {
		t.Errorf("another writer's uid = %d %s", rec.Code, rec.Body.String())
	}
	// asking the version the row is about to have, read before it got there
	first, _ := hs.vars.LibraryVariableGet(context.Background(), made.ID)
	own := variableReq("job", "c1", "shared", queryVariable("up2"))
	own["uid"], own["version"] = "owners", 1
	if rec := hs.do(writer, http.MethodPut, "/library-variables/"+made.ID, own); rec.Code != http.StatusOK {
		t.Fatalf("the second version = %d %s", rec.Code, rec.Body.String())
	}
	s.stale = &first
	body["version"] = 2
	if rec := hs.do(otherWriter, http.MethodPut, "/library-variables/"+made.ID, body); rec.Code != http.StatusForbidden {
		t.Errorf("another writer's uid past an older read = %d %s", rec.Code, rec.Body.String())
	}
	if got, _ := hs.vars.LibraryVariableGet(context.Background(), made.ID); got.UID != "owners" {
		t.Errorf("uid = %q", got.UID)
	}
}

func TestAGrantWithNoNamespaceOrNoReadGetsNothingOfALibraryVariable(t *testing.T) {
	hs := newHarness(t)
	v := hs.createVariable(writer, "job", "c1", "shared")
	none := auditPerson{UserID: "u-none", Perms: reader.Perms, Namespaces: map[string][]string{"c1": {}}}
	for _, path := range []string{"", "/uses"} {
		if rec := hs.do(none, http.MethodGet, "/library-variables/"+v.ID+path, nil); rec.Code != http.StatusForbidden {
			t.Errorf("a grant of no namespace, get%s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := hs.do(none, http.MethodGet, "/library-variables", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"items":[]`) {
		t.Errorf("a grant of no namespace, list = %d %s", rec.Code, rec.Body.String())
	}
	writeOnly := auditPerson{UserID: "u-write-only", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.write"}}}
	body := variableReq("job", "c1", "shared", queryVariable("up2"))
	body["version"] = 1
	if rec := hs.do(writeOnly, http.MethodPut, "/library-variables/"+v.ID, body); rec.Code != http.StatusForbidden {
		t.Errorf("write with no read, put = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writeOnly, http.MethodDelete, "/library-variables/"+v.ID, nil); rec.Code != http.StatusForbidden {
		t.Errorf("write with no read, delete = %d %s", rec.Code, rec.Body.String())
	}
}

func TestALibraryVariableMadePrivateSinceItWasReadIsAsNoneToAnother(t *testing.T) {
	var s *staleVariables
	hs := newHarnessWith(t, func(hs *harness, a *API) {
		s = &staleVariables{memVariables: hs.vars}
		a.LibraryVariables = s
	})
	v := hs.createVariable(writer, "job", "c1", "shared")
	read, _ := hs.vars.LibraryVariableGet(context.Background(), v.ID)
	body := variableReq("job", "c1", "private", queryVariable("up"))
	body["version"] = 1
	if rec := hs.do(writer, http.MethodPut, "/library-variables/"+v.ID, body); rec.Code != http.StatusOK {
		t.Fatalf("made private = %d %s", rec.Code, rec.Body.String())
	}
	s.stale = &read
	absent := hs.do(otherWriter, http.MethodGet, "/library-variables/00000000-0000-4000-8000-00000000ffff", nil)
	body["visibility"], body["version"] = "shared", 2
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		var sent any = body
		if method == http.MethodDelete {
			sent = nil
		}
		rec := hs.do(otherWriter, method, "/library-variables/"+v.ID, sent)
		if rec.Code != http.StatusNotFound || rec.Body.String() != absent.Body.String() {
			t.Errorf("%s = %d %s", method, rec.Code, rec.Body.String())
		}
	}
}

func TestASharedLibraryVariableKeepsASourceOfItsClusterAsReadOnly(t *testing.T) {
	var s *staleVariables
	hs := newHarnessWith(t, func(hs *harness, a *API) {
		s = &staleVariables{memVariables: hs.vars}
		a.Store, a.LibraryVariables = reachStores(hs), s
	})
	with := func(cluster, source string, version int) map[string]any {
		v := queryVariable("up")
		v.Source = source
		body := variableReq("job", cluster, "shared", v)
		if version > 0 {
			body["version"] = version
		}
		return body
	}
	const path = "variable.source"
	rec := hs.do(admin, http.MethodPost, "/library-variables", with("c1", "far", 0))
	var made variableEnvelope
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &made) != nil {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	// the same name is another store on another cluster
	rec = hs.do(admin, http.MethodPut, "/library-variables/"+made.ID, with("c2", "far", 1))
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)

	first, _ := hs.vars.LibraryVariableGet(context.Background(), made.ID)
	if rec := hs.do(admin, http.MethodPut, "/library-variables/"+made.ID, with("c1", "mine", 1)); rec.Code != http.StatusOK {
		t.Fatalf("the second version = %d %s", rec.Code, rec.Body.String())
	}
	s.stale = &first
	rec = hs.do(noPods, http.MethodPut, "/library-variables/"+made.ID, with("c1", "far", 2))
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)
}

func TestALibraryVariableInUseIsNotDeletedAndNamesOnlyWhatTheCallerMayRead(t *testing.T) {
	hs := newHarness(t)
	v := hs.createVariable(writer, "job", "c1", "shared")
	hs.vars.uses[v.ID] = []store.LibraryVariableUse{
		{DashboardID: "d1", Title: "Seen", Folder: "f", Cluster: "c1", Owner: writer.UserID, Visibility: store.Shared, EditAccess: store.EditInherit, Variable: "job"},
		{DashboardID: "d2", Title: "Their secret", Folder: "hidden", Cluster: "c1", Owner: otherWriter.UserID, Visibility: store.Private, Variable: "job"},
		{DashboardID: "d3", Title: "Other cluster", Folder: "hidden", Cluster: "c2", Owner: otherWriter.UserID, Visibility: store.Shared, Variable: "job"},
	}
	rec := hs.do(writer, http.MethodGet, "/library-variables/"+v.ID+"/uses", nil)
	var got struct {
		Uses, Hidden int
		Items        []map[string]string
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
		t.Fatalf("uses = %d %s", rec.Code, rec.Body.String())
	}
	if got.Uses != 3 || got.Hidden != 2 || len(got.Items) != 1 || got.Items[0]["dashboard_id"] != "d1" || got.Items[0]["variable"] != "job" {
		t.Errorf("uses = %s", rec.Body.String())
	}
	for _, leak := range []string{"d2", "d3", "Their secret", "Other cluster", "hidden\":\""} {
		if strings.Contains(rec.Body.String(), leak) {
			t.Errorf("uses names %q: %s", leak, rec.Body.String())
		}
	}
	rec = hs.do(writer, http.MethodDelete, "/library-variables/"+v.ID, nil)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"uses":3`) || strings.Contains(rec.Body.String(), "Their secret") {
		t.Fatalf("delete in use = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errInUse || row.Result != audit.ResultFailure || field(t, row.After, "uses") != float64(3) {
		t.Fatalf("row = %+v %s", row, row.After)
	}
}

func TestLibraryVariablesFollowThePermissionsAndHideWhatIsNotTheCallers(t *testing.T) {
	hs := newHarness(t)
	shared := hs.createVariable(writer, "shared", "c1", "shared")
	private := hs.createVariable(otherWriter, "private", "c1", "private")
	every := hs.createVariable(admin, "every", "*", "shared")
	theirs := hs.createVariable(admin, "theirs", "c2", "shared")

	list := func(p auditPerson) []string {
		rec := hs.do(p, http.MethodGet, "/library-variables", nil)
		var got struct{ Items []librarySummary }
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
			t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
		}
		var names []string
		for _, i := range got.Items {
			names = append(names, i.Name)
		}
		sort.Strings(names)
		return names
	}
	for _, c := range []struct {
		p    auditPerson
		want string
	}{{reader, "shared"}, {writer, "shared"}, {otherWriter, "private shared"}, {elsewhere, "theirs"}, {admin, "every shared theirs"}} {
		if got := strings.Join(list(c.p), " "); got != c.want {
			t.Errorf("list of %s = %q, want %q", c.p.UserID, got, c.want)
		}
	}

	absent := hs.do(writer, http.MethodGet, "/library-variables/00000000-0000-4000-8000-00000000ffff", nil)
	for name, id := range map[string]string{"another's private": private.ID, "of every cluster": every.ID, "of another cluster": theirs.ID} {
		for _, path := range []string{"", "/uses"} {
			rec := hs.do(writer, http.MethodGet, "/library-variables/"+id+path, nil)
			if rec.Code != http.StatusNotFound || rec.Body.String() != absent.Body.String() {
				t.Errorf("%s%s = %d %s", name, path, rec.Code, rec.Body.String())
			}
		}
		up := variableReq("x", "c1", "shared", queryVariable("up"))
		up["version"] = 1
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			var body any = up
			if method == http.MethodDelete {
				body = nil
			}
			rec := hs.do(writer, method, "/library-variables/"+id, body)
			if rec.Code != http.StatusNotFound || rec.Body.String() != absent.Body.String() {
				t.Errorf("%s %s = %d %s", method, name, rec.Code, rec.Body.String())
			}
			if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure {
				t.Errorf("%s %s row = %+v", method, name, row)
			}
		}
	}

	up := variableReq("shared", "c1", "shared", queryVariable("up2"))
	up["version"] = 1
	for _, c := range []struct {
		name, method, path, code string
		p                        auditPerson
		body                     any
	}{
		{"create by a reader", http.MethodPost, "", errPermission, reader, variableReq("n", "c1", "private", queryVariable("up"))},
		{"update by a reader", http.MethodPut, "/" + shared.ID, errPermission, reader, up},
		{"delete by a reader", http.MethodDelete, "/" + shared.ID, errPermission, reader, nil},
		{"create by a limited grant", http.MethodPost, "", errNamespaceLimited, limited, variableReq("n", "c1", "private", queryVariable("up"))},
		{"create for every cluster", http.MethodPost, "", errPermission, writer, variableReq("n", "*", "private", queryVariable("up"))},
		{"create for another cluster", http.MethodPost, "", errPermission, writer, variableReq("n", "c2", "private", queryVariable("up"))},
		{"rename by another writer", http.MethodPut, "/" + shared.ID, errPermission, otherWriter, map[string]any{"name": "mine", "cluster": "c1", "version": 1, "variable": queryVariable("up")}},
	} {
		rec := hs.do(c.p, c.method, "/library-variables"+c.path, c.body)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != c.code {
			t.Errorf("%s row = %+v", c.name, row)
		}
	}
	if rec := hs.do(otherWriter, http.MethodPut, "/library-variables/"+shared.ID, up); rec.Code != http.StatusOK {
		t.Errorf("another writer's change of the definition = %d %s", rec.Code, rec.Body.String())
	}
}

func TestALibraryVariableIsCheckedAsADashboardsVariable(t *testing.T) {
	hs := newHarness(t)
	big := queryVariable(strings.Repeat("a", maxVariableBytes))
	for name, c := range map[string]struct {
		body map[string]any
		path string
	}{
		"a name with a space":   {variableReq("a b", "c1", "private", queryVariable("up")), "name"},
		"a reserved name":       {variableReq("__a", "c1", "private", queryVariable("up")), "name"},
		"no name":               {variableReq("", "c1", "private", queryVariable("up")), "name"},
		"no cluster":            {variableReq("a", "", "private", queryVariable("up")), "cluster"},
		"team visibility":       {variableReq("a", "c1", "team", queryVariable("up")), "visibility"},
		"adhoc":                 {variableReq("a", "c1", "private", model.Variable{Kind: model.VarAdhoc}), "variable.kind"},
		"no kind":               {variableReq("a", "c1", "private", model.Variable{}), "variable.kind"},
		"a query with no store": {variableReq("a", "c1", "private", model.Variable{Kind: model.VarQuery}), "variable.store"},
		"past the size":         {variableReq("a", "c1", "private", big), "variable"},
	} {
		rec := hs.do(writer, http.MethodPost, "/library-variables", c.body)
		var got struct{ Problems []model.Problem }
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		found := false
		for _, p := range got.Problems {
			found = found || p.Path == c.path
		}
		if rec.Code != http.StatusBadRequest || !found {
			t.Errorf("%s = %d %s, want a problem at %s", name, rec.Code, rec.Body.String(), c.path)
		}
		if row := one(t, hs.rows.take()); row.Error != errInvalid {
			t.Errorf("%s row = %+v", name, row)
		}
	}
	for _, kind := range []model.Variable{
		{Kind: model.VarCluster}, {Kind: model.VarInterval}, {Kind: model.VarTextbox}, {Kind: model.VarConstant}, {Kind: model.VarSwitch},
		{Kind: model.VarDate}, {Kind: model.VarGroupBy}, {Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}}},
	} {
		if rec := hs.do(writer, http.MethodPost, "/library-variables", variableReq("k_"+kind.Kind, "c1", "private", kind)); rec.Code != http.StatusCreated {
			t.Errorf("%s = %d %s", kind.Kind, rec.Code, rec.Body.String())
		}
	}
	hs.rows.take()
	v := hs.createVariable(writer, "v", "c1", "private")
	rec := hs.do(writer, http.MethodPut, "/library-variables/"+v.ID, variableReq("v", "c1", "private", queryVariable("up")))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"version"`) {
		t.Errorf("an update with no version = %d %s", rec.Code, rec.Body.String())
	}
}

func TestASharedLibraryVariableNamesOnlyStoresTheSaverReads(t *testing.T) {
	hs := reachHarness(t)
	with := func(name, visibility, source string) map[string]any {
		v := queryVariable("up")
		v.Source = source
		return variableReq(name, "c1", visibility, v)
	}
	const path = "variable.source"
	rec := hs.do(reaches, http.MethodPost, "/library-variables", with("shared", "shared", "theirs"))
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)
	rec = hs.do(reaches, http.MethodPost, "/library-variables", with("mine", "private", "theirs"))
	if rec.Code != http.StatusCreated {
		t.Fatalf("a private one = %d %s", rec.Code, rec.Body.String())
	}
	var made variableEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	up := with("mine", "shared", "theirs")
	up["version"] = made.Version
	rec = hs.do(reaches, http.MethodPut, "/library-variables/"+made.ID, up)
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)

	// what a shared one already holds stays
	rec = hs.do(admin, http.MethodPost, "/library-variables", with("admins", "shared", "far"))
	if rec.Code != http.StatusCreated {
		t.Fatalf("the owner's create = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &made)
	up = with("admins", "shared", "far")
	up["version"] = made.Version
	if rec := hs.do(noPods, http.MethodPut, "/library-variables/"+made.ID, up); rec.Code != http.StatusOK {
		t.Errorf("a save that keeps the source = %d %s", rec.Code, rec.Body.String())
	}
	up = with("admins", "shared", "theirs")
	up["version"] = made.Version + 1
	rec = hs.do(noPods, http.MethodPut, "/library-variables/"+made.ID, up)
	refused(t, rec.Code, rec.Body.String(), path, unreadableStore)
}
