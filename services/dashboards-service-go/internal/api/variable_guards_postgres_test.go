package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const hidden = "HIDDENEXPR"

func execSQL(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

// injectLinks puts link forms into a dashboard and its versions that no save would make.
func injectLinks(t *testing.T, pool *pgxpool.Pool, id, variables string) {
	t.Helper()
	execSQL(t, pool, `UPDATE dash_dashboards SET spec = jsonb_set(spec, '{variables}', $2::jsonb) WHERE id = $1`, id, variables)
	execSQL(t, pool, `UPDATE dash_versions SET document = jsonb_set(document, '{spec,variables}', $2::jsonb) WHERE dashboard_id = $1`, id, variables)
}

func TestPostgres_NoAnswerHoldsAVariableThatMayNotBeFilled(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	secret := func(name string) model.Variable {
		v := queryVariable(hidden + name)
		v.Label = hidden + "label"
		return v
	}
	private := hs.makeVariable(otherWriter, "hiddenname1", "c1", "private", secret("private"))
	far := hs.makeVariable(admin, "hiddenname2", "c2", "shared", secret("far"))
	gone := hs.makeVariable(otherWriter, "hiddenname3", "c1", "shared", secret("gone"))
	if rec := hs.do(otherWriter, http.MethodDelete, "/library-variables/"+gone.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	for name, lib := range map[string]variableEnvelope{"private": private, "far": far, "gone": gone} {
		t.Run(name, func(t *testing.T) {
			hs.t = t
			id := hs.create(writer, doc("d"+name), "shared").Dashboard.Metadata.ID
			injectLinks(t, pool, id, fmt.Sprintf(`[{"name":"job","kind":"query","libraryVariable":{"id":"%s"}}]`, lib.ID))
			look := func(what string, body string) {
				t.Helper()
				if strings.Contains(body, hidden) || strings.Contains(body, "hiddenname") {
					t.Errorf("%s: %s", what, body)
				}
			}
			for _, p := range []string{"", "?view=summary", "?panels=req-rate", "/versions/1", "/export", "/export?format=v2"} {
				rec := hs.do(writer, http.MethodGet, "/"+id+p, nil)
				if rec.Code != http.StatusOK {
					t.Errorf("GET %q = %d %s", p, rec.Code, rec.Body.String())
				}
				look("GET "+p, rec.Body.String())
			}
			// the right definition and a wrong one are answered alike, whatever version they claim
			answers, bare := map[string]bool{}, map[int]bool{}
			for _, sent := range []model.Variable{lib.Variable, queryVariable("wrong")} {
				for _, version := range []int{0, 1, 7} {
					sent.Name, sent.Library = "job", &model.VariableRef{ID: lib.ID, Version: version}
					d := withVariables(doc("d"+name), sent)
					d.Metadata.ID, d.Metadata.Version = id, 1
					rec, _ := hs.put(writer, d, "shared")
					look("PUT", rec.Body.String())
					answers[fmt.Sprintf("%d %s", rec.Code, rec.Body.String())] = true
					d.Metadata.ID, d.Metadata.Version, d.Metadata.Name = "", 0, "new"
					rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"})
					look("POST", rec.Body.String())
					answers[fmt.Sprintf("%d %s", rec.Code, rec.Body.String())] = true
				}
			}
			if len(answers) != 1 {
				t.Errorf("different answers: %v", answers)
			}
			// nor does a kind alone tell which version the variable is at
			for _, version := range []int{0, 1, 7} {
				e := hs.get(writer, id)
				e.Dashboard.Spec.Variables = []model.Variable{{Name: "job", Kind: model.VarCustom, Library: &model.VariableRef{ID: lib.ID, Version: version}}}
				rec, _ := hs.put(writer, e.Dashboard, "shared")
				bare[rec.Code] = true
				look("PUT kind", rec.Body.String())
			}
			if len(bare) != 1 {
				t.Errorf("a kind alone = %v", bare)
			}
			for _, row := range hs.rows.take() {
				b, _ := json.Marshal(row)
				look("audit row", string(b))
			}
		})
	}
}

// What the ID keeps, what moves refuse and what a kind, a version and a name read are held to.
func TestPostgres_ASaveOfALinkedVariableKeepsTheRules(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)

	every := hs.makeVariable(admin, "every", "*", "shared", queryVariable("up"))
	id := hs.create(admin, withVariables(doc("star"), linkTo("job", every)), "shared").Dashboard.Metadata.ID
	e := hs.get(writer, id)
	e.Dashboard.Spec.Variables[0].Name = "renamed"
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("rename of a variable of every cluster = %d %s", rec.Code, rec.Body.String())
	}

	// a data source's extension in the order it was written in
	ordered := queryVariable("up")
	ordered.Ext = map[string]json.RawMessage{"datasource": json.RawMessage(`{"uid":"u","type":"prometheus"}`)}
	lib := hs.makeVariable(writer, "ordered", "c1", "shared", ordered)
	id = hs.create(writer, withVariables(doc("ordered"), linkTo("job", lib)), "shared").Dashboard.Metadata.ID
	title := operations(t, `[{"op":"replace","path":"/metadata/title","value":"p"}]`)
	if rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": title}); rec.Code != http.StatusOK {
		t.Fatalf("PATCH title = %d %s", rec.Code, rec.Body.String())
	}

	plain := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	differs := func(what string, v model.Variable) {
		t.Helper()
		rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("x"), v), "visibility": "shared"})
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "differs from library variable") {
			t.Errorf("%s = %d %s", what, rec.Code, rec.Body.String())
		}
	}
	other := queryVariable("other")
	other.Name, other.Library = "job", &model.VariableRef{ID: plain.ID}
	differs("another definition without a version", other)
	differs("another kind at the version read", model.Variable{Name: "job", Kind: model.VarCustom, Library: &model.VariableRef{ID: plain.ID, Version: 1}})
	made := hs.create(writer, withVariables(doc("kind"), model.Variable{Name: "job", Kind: model.VarCustom, Library: &model.VariableRef{ID: plain.ID}}), "shared")
	if k := made.Dashboard.Spec.Variables[0].Kind; k != model.VarQuery {
		t.Errorf("a link without a version takes the library's kind, got %q", k)
	}
	// the read fills the kind in, so the stored row is what shows it
	var kept string
	if err := pool.QueryRow(context.Background(), `SELECT spec->'variables'->0->>'kind' FROM dash_dashboards WHERE id = $1`, made.Dashboard.Metadata.ID).Scan(&kept); err != nil || kept != string(model.VarQuery) {
		t.Errorf("stored kind = %q %v", kept, err)
	}

	all := hs.makeVariable(writer, "all", "c1", "shared", model.Variable{Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}}, IncludeAll: true, AllValue: "$other"})
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("all"), linkTo("job", all)), "visibility": "shared"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "it reads $other") {
		t.Errorf("All value = %d %s", rec.Code, rec.Body.String())
	}

	moved := hs.create(admin, withVariables(doc("moved"), linkTo("job", plain)), "shared").Dashboard
	moved.Metadata.Scope.Cluster = "c2"
	rec, _ = hs.put(admin, moved, "shared")
	// the store's own fence answers with the same path, so the sentence is what tells the two apart
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "spec.variables[0].libraryVariable.id") || !strings.Contains(rec.Body.String(), "links only library variables of its own cluster") {
		t.Errorf("moved with a link = %d %s", rec.Code, rec.Body.String())
	}

	of := variableReq("loop", "c1", "shared", model.Variable{Kind: model.VarQuery, Store: model.StorePrometheus,
		Query: queryVariable("up").Query, Library: &model.VariableRef{ID: plain.ID}})
	rec = hs.do(writer, http.MethodPost, "/library-variables", of)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "variable.libraryVariable") {
		t.Errorf("a library variable with a link = %d %s", rec.Code, rec.Body.String())
	}

	private := variableReq("job", "c1", "private", queryVariable("up"))
	private["version"] = 1
	hs.create(otherWriter, withVariables(doc("theirs"), linkTo("job", plain)), "private")
	rec = hs.do(writer, http.MethodPut, "/library-variables/"+plain.ID, private)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "used by") {
		t.Errorf("made private while used = %d %s", rec.Code, rec.Body.String())
	}
}

func TestPostgres_ADeleteAndAnUndeleteOfALinkedDashboard(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	lib := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	id := hs.create(writer, withVariables(doc("web"), linkTo("job", lib)), "shared").Dashboard.Metadata.ID
	remove := func() {
		t.Helper()
		if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
			t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
		}
	}
	remove()
	if rows := hs.rows.take(); !slices.Contains(actionsOf(t, rows), ActionVariableDisconnect) {
		t.Errorf("delete rows = %v", actionsOf(t, rows))
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusOK {
		t.Fatalf("undelete = %d %s", rec.Code, rec.Body.String())
	}
	if rows := hs.rows.take(); !slices.Contains(actionsOf(t, rows), ActionVariableConnect) {
		t.Errorf("undelete rows = %v", actionsOf(t, rows))
	}
	remove()
	if rec := hs.do(writer, http.MethodDelete, "/library-variables/"+lib.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete of the variable = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), variableGoneDetail) {
		t.Fatalf("undelete without the variable = %d %s", rec.Code, rec.Body.String())
	}
}

// Twenty definitions of 15 KiB beside 800 KiB of the dashboard's own: what a read fills in is not what a save sends.
func TestPostgres_APatchOfADashboardWithLargeLinkedVariables(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	lib := hs.makeVariable(writer, "big", "c1", "shared", queryVariable(strings.Repeat("x", 15<<10)))
	var vars []model.Variable
	for i := range maxVariableLinks {
		vars = append(vars, linkTo(fmt.Sprintf("v%d", i), lib))
	}
	d := withVariables(doc("web"), vars...)
	p := d.Spec.Panels["req-rate"]
	p.Description = strings.Repeat("d", 800<<10)
	d.Spec.Panels["req-rate"] = p
	id := hs.create(writer, d, "shared").Dashboard.Metadata.ID
	patch := func(version int, ops string) (int, string) {
		rec, _ := hs.patchDoc(writer, id, map[string]any{"version": version, "operations": operations(t, ops)})
		return rec.Code, rec.Body.String()
	}
	if code, body := patch(1, `[{"op":"replace","path":"/metadata/title","value":"p"}]`); code != http.StatusOK {
		t.Fatalf("title = %d %.300s", code, body)
	}
	if code, body := patch(2, `[{"op":"replace","path":"/spec/variables/0/query/expr","value":"up"}]`); code != http.StatusBadRequest || !strings.Contains(body, "differs from library variable") {
		t.Fatalf("definition = %d %.300s", code, body)
	}

	// copies that are taken away again need the room a read of the links takes
	small := hs.create(writer, withVariables(doc("small"), vars...), "shared").Dashboard.Metadata.ID
	ops := []string{`{"op":"add","path":"/spec/panels/req-rate/ext","value":{}}`}
	// 2.25 MiB at the most: past what a dashboard and its panels alone come to, within what the links add
	for i := range 11 {
		from := "/spec/variables"
		if i >= 6 {
			from = "/spec/variables/0"
		}
		ops = append(ops, fmt.Sprintf(`{"op":"copy","from":"%s","path":"/spec/panels/req-rate/ext/c%d"}`, from, i))
	}
	ops = append(ops, `{"op":"remove","path":"/spec/panels/req-rate/ext"}`)
	rec, _ := hs.patchDoc(writer, small, map[string]any{"version": 1, "operations": operations(t, "["+strings.Join(ops, ",")+"]")})
	if rec.Code != http.StatusOK {
		t.Fatalf("copies = %d %.300s", rec.Code, rec.Body.String())
	}
}

func TestPostgres_TheCapHoldsForEveryLinkAndEveryWayToAdd(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	lib := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	links := func(n int) (out []model.Variable) {
		for i := range n {
			out = append(out, linkTo(fmt.Sprintf("v%d", i), lib))
		}
		return
	}
	const tooMany = "at most 20 library variables"
	id := hs.create(writer, withVariables(doc("web"), links(1)...), "shared").Dashboard.Metadata.ID
	for _, n := range []int{maxVariableLinks + 1, 3000} {
		e := hs.get(writer, id)
		e.Dashboard.Spec.Variables = links(n)
		if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), tooMany) {
			t.Errorf("%d links of one variable = %d %.300s", n, rec.Code, rec.Body.String())
		}
	}
	ops := []string{}
	for i := range maxVariableLinks {
		ops = append(ops, fmt.Sprintf(`{"op":"add","path":"/spec/variables/-","value":{"name":"p%d","kind":"query","libraryVariable":{"id":"%s"}}}`, i, lib.ID))
	}
	rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": operations(t, "["+strings.Join(ops, ",")+"]")})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), tooMany) {
		t.Errorf("PATCH = %d %.300s", rec.Code, rec.Body.String())
	}

	// with twenty linked, a rename alone passes
	e := hs.get(writer, id)
	e.Dashboard.Spec.Variables = links(maxVariableLinks)
	rec, full := hs.put(writer, e.Dashboard, "shared")
	if rec.Code != http.StatusOK {
		t.Fatalf("20 = %d %.300s", rec.Code, rec.Body.String())
	}
	full.Dashboard.Spec.Variables[0].Name = "renamed"
	if rec, _ := hs.put(writer, full.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Errorf("rename of one of 20 = %d %.300s", rec.Code, rec.Body.String())
	}

	// a kept version that holds more is not restored over one that holds fewer
	var over []string
	for i := range maxVariableLinks + 1 {
		over = append(over, fmt.Sprintf(`{"name":"o%d","kind":"query","libraryVariable":{"id":"%s"}}`, i, lib.ID))
	}
	execSQL(t, pool, `UPDATE dash_versions SET document = jsonb_set(document, '{spec,variables}', $2::jsonb) WHERE dashboard_id = $1 AND version = 1`, id, "["+strings.Join(over, ",")+"]")
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), tooMany) {
		t.Errorf("restore = %d %.300s", rec.Code, rec.Body.String())
	}

	// a document that already holds more opens, and a save that adds no link to it passes
	injectLinks(t, pool, id, "["+strings.Join(over, ",")+"]")
	stored := hs.get(writer, id)
	if n := len(stored.Dashboard.Spec.Variables); n != maxVariableLinks+1 {
		t.Fatalf("read of an over-limit document: %d variables", n)
	}
	if rec, _ := hs.put(writer, stored.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Errorf("save of an over-limit document = %d %.300s", rec.Code, rec.Body.String())
	}
}

// A restore brings back a version's links whatever their definitions add up to now.
func TestPostgres_ARestoreIsNotHeldToTheValuesOfItsLinks(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	lib := hs.makeVariable(writer, "job", "c1", "shared", model.Variable{Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}}})
	var vars []model.Variable
	for i := range 15 {
		vars = append(vars, linkTo(fmt.Sprintf("v%d", i), lib))
	}
	id := hs.create(writer, withVariables(doc("web"), vars...), "shared").Dashboard.Metadata.ID
	e := hs.get(writer, id)
	e.Dashboard.Spec.Variables = nil
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("remove = %d %s", rec.Code, rec.Body.String())
	}
	big := variableReq("job", "c1", "shared", model.Variable{Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}},
		Ext: map[string]json.RawMessage{"x": json.RawMessage("[" + strings.Repeat("0,", 6999) + "0]")}})
	big["version"] = 1
	if rec := hs.do(writer, http.MethodPut, "/library-variables/"+lib.ID, big); rec.Code != http.StatusOK {
		t.Fatalf("grow = %d %.300s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil); rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %.300s", rec.Code, rec.Body.String())
	}
}

// A save at an older version is told to read again, not why links it may only be carrying are refused.
func TestPostgres_ASaveOutOfDateIsAnsweredBeforeItsLinksAreJudged(t *testing.T) {
	pool := freshMigratedDatabase(t)
	hs := variablesHarnessOn(pool, t)
	every := hs.makeVariable(admin, "every", "*", "shared", queryVariable("up"))
	panel := hs.createLibrary(writer, "panel", "private", model.Panel{Title: "P", Kind: "timeseries"})
	id := hs.create(admin, withVariables(doc("web"), linkTo("job", every)), "shared").Dashboard.Metadata.ID
	held := hs.get(writer, id).Dashboard
	e := hs.get(admin, id)
	e.Dashboard.Spec.Variables = nil
	if rec, _ := hs.put(admin, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("unlink = %d %s", rec.Code, rec.Body.String())
	}
	const readAgain = "read it again"
	rec, _ := hs.put(writer, held, "shared")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), readAgain) {
		t.Errorf("variable = %d %s", rec.Code, rec.Body.String())
	}
	held.Spec.Variables = nil
	held.Spec.Panels["lp"] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: panel.ID}}
	held.Spec.Layout.Items = append(held.Spec.Layout.Items, model.LayoutItem{Panel: "lp", X: 0, Y: 8, W: 12, H: 8})
	rec, _ = hs.put(writer, held, "shared")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), readAgain) {
		t.Errorf("panel = %d %s", rec.Code, rec.Body.String())
	}
}
