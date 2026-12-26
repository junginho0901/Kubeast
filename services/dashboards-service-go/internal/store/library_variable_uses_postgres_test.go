package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func variableTestDoc(name string, links map[string]string) model.Dashboard {
	d := testDoc(name, "team-a")
	d.Spec.Variables = nil
	for _, n := range []string{"ns", "pod"} {
		if id, ok := links[n]; ok {
			d.Spec.Variables = append(d.Spec.Variables, model.Variable{Name: n, Kind: model.VarQuery, Library: &model.VariableRef{ID: id}})
		}
	}
	return d
}

func variableUses(t *testing.T, pool *pgxpool.Pool, dashboard string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM dash_library_variable_uses WHERE dashboard_id = $1`, dashboard).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestPostgres_ASaveWritesTheUsesOfItsLinkedVariables(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	a := newVariable(t, s, "a", "c1", Shared, "u1")
	b := newVariable(t, s, "b", "c1", Shared, "u1")
	d := create(t, s, variableTestDoc("one", map[string]string{"ns": a.ID, "pod": b.ID}), "u1", Shared)
	id := d.Doc.Metadata.ID
	if n := variableUses(t, s.Pool, id); n != 2 {
		t.Fatalf("uses after create = %d", n)
	}
	if _, err := s.Update(ctx, id, 1, variableTestDoc("one", map[string]string{"ns": a.ID}), Shared, "u1", "x", keepAll, nil); err != nil {
		t.Fatal(err)
	}
	if n := variableUses(t, s.Pool, id); n != 1 {
		t.Fatalf("uses after update = %d", n)
	}
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	if n := variableUses(t, s.Pool, id); n != 0 {
		t.Fatalf("uses after delete = %d", n)
	}
	if _, err := s.Undelete(ctx, id, 30, nil); err != nil {
		t.Fatal(err)
	}
	if n := variableUses(t, s.Pool, id); n != 1 {
		t.Fatalf("uses after undelete = %d", n)
	}

	temp := Dashboard{Doc: variableTestDoc("temp", map[string]string{"ns": a.ID}), Owner: "u1", Visibility: Shared}
	past := time.Now().Add(-time.Minute)
	temp.ExpiresAt = &past
	made, err := s.Create(ctx, temp, "x", keepAll)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ExpireDue(ctx, 10); err != nil {
		t.Fatal(err)
	}
	if n := variableUses(t, s.Pool, made.Doc.Metadata.ID); n != 0 {
		t.Fatalf("uses after expiry = %d", n)
	}

	// a link the dashboard may not hold is refused with the save
	private := newVariable(t, s, "private", "c1", Private, "u9")
	far := newVariable(t, s, "far", "c2", Shared, "u1")
	for name, v := range map[string]string{"private": private.ID, "another cluster": far.ID, "no such": uuid.NewString()} {
		_, err := s.Create(ctx, Dashboard{Doc: variableTestDoc("r"+uuid.NewString()[:8], map[string]string{"ns": v}), Owner: "u1", Visibility: Shared}, "x", keepAll)
		if !errors.Is(err, ErrLibraryVariableMissing) {
			t.Errorf("%s = %v", name, err)
		}
	}
}

func TestPostgres_AChangeOfAUsedVariableThatWouldBreakADashboardIsRefused(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	v := newVariable(t, s, "v", "*", Shared, "u1")
	create(t, s, variableTestDoc("open", map[string]string{"ns": v.ID}), "u1", Shared)
	create(t, s, variableTestDoc("theirs", map[string]string{"ns": v.ID}), "u9", Private)

	refusedFor := func(name string, change func(*LibraryVariable), uses int) {
		t.Helper()
		next := v
		change(&next)
		_, err := s.LibraryVariableUpdate(ctx, v.ID, 1, next, nil)
		var inUse *LibraryVariableInUse
		if !errors.As(err, &inUse) || inUse.Uses != uses {
			t.Errorf("%s = %v, want in use by %d", name, err, uses)
		}
	}
	refusedFor("made private", func(n *LibraryVariable) { n.Visibility = Private }, 2)
	refusedFor("moved to another cluster", func(n *LibraryVariable) { n.Cluster = "c2" }, 2)
	refusedFor("made the cluster kind", func(n *LibraryVariable) { n.Variable = model.Variable{Kind: model.VarCluster} }, 2)
	refusedFor("reading a variable they lack", func(n *LibraryVariable) { n.Variable = queryDefinition(`up{a="$other"}`) }, 2)

	next := v
	next.Variable = queryDefinition("changed")
	if got, err := s.LibraryVariableUpdate(ctx, v.ID, 1, next, nil); err != nil || got.Version != 2 {
		t.Fatalf("a change that breaks none = %+v %v", got, err)
	}
}

// The library variable's row is held by a delete or a change while a save that links it comes: the save waits and then
// sees what was done.
func TestPostgres_ASaveThatLinksAVariableWaitsForTheWriteHoldingItsRow(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	for name, write := range map[string]string{
		"delete":       `UPDATE dash_library_variables SET deleted_at = now() WHERE id = $1`,
		"made private": `UPDATE dash_library_variables SET visibility = 'private' WHERE id = $1`,
	} {
		v := newVariable(t, s, "v"+uuid.NewString()[:8], "c1", Shared, "u9")
		tx, err := s.Pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := holdRow(ctx, tx, "dash_library_variables", v.ID, nil); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() {
			_, err := s.Create(ctx, Dashboard{Doc: variableTestDoc("o"+uuid.NewString()[:8], map[string]string{"ns": v.ID}), Owner: "u1", Visibility: Shared}, "x", keepAll)
			done <- err
		}()
		select {
		case err := <-done:
			t.Fatalf("%s: the save did not wait: %v", name, err)
		case <-time.After(500 * time.Millisecond):
		}
		if _, err := tx.Exec(ctx, write, v.ID); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if err := <-done; !errors.Is(err, ErrLibraryVariableMissing) {
			t.Fatalf("%s: the save = %v", name, err)
		}
	}
}
