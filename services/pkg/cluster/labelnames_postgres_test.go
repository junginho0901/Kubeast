package cluster

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
)

// These run against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset).

func labelNamesCluster(t *testing.T) (*PostgresRegistry, ID) {
	t.Helper()
	r, _ := migratedRegistry(t)
	meta, err := r.AddExternal(context.Background(), "Prod", "apiVersion: v1\nkind: Config\n", "", "", "tester", NewFilesystemSecretStore(t.TempDir()))
	if err != nil {
		t.Fatalf("AddExternal: %v", err)
	}
	return r, meta.ID
}

func setNames(t *testing.T, r *PostgresRegistry, id ID, body string) *Meta {
	t.Helper()
	norm, err := NormalizeLabelNamesPatch(json.RawMessage(body))
	if err != nil {
		t.Fatalf("normalize %s: %v", body, err)
	}
	raw := json.RawMessage(norm)
	m, err := r.UpdateMeta(context.Background(), id, MetaPatch{LabelNames: &raw})
	if err != nil {
		t.Fatalf("UpdateMeta %s: %v", body, err)
	}
	return m
}

func sameJSON(t *testing.T, got json.RawMessage, want string) {
	t.Helper()
	var a, b any
	if want == "" {
		if len(got) != 0 {
			t.Fatalf("label_names = %s, want none", got)
		}
		return
	}
	if err := json.Unmarshal(got, &a); err != nil {
		t.Fatalf("label_names %q: %v", got, err)
	}
	_ = json.Unmarshal([]byte(want), &b)
	ga, _ := json.Marshal(a)
	gb, _ := json.Marshal(b)
	if string(ga) != string(gb) {
		t.Fatalf("label_names = %s, want %s", ga, gb)
	}
}

func TestPostgres_LabelNames_MergeKeepsOtherSignals(t *testing.T) {
	r, id := labelNamesCluster(t)
	setNames(t, r, id, `{"logs":{"kind":"loki","namespace":"namespace"}}`)
	m := setNames(t, r, id, `{"traces":{"namespace":"namespace"}}`)
	sameJSON(t, m.LabelNames, `{"logs":{"kind":"loki","namespace":"namespace"},"traces":{"namespace":"namespace"}}`)
	// a signal named again is replaced whole
	m = setNames(t, r, id, `{"logs":{"kind":"victorialogs","pod":"k8s.pod.name"}}`)
	sameJSON(t, m.LabelNames, `{"logs":{"kind":"victorialogs","pod":"k8s.pod.name"},"traces":{"namespace":"namespace"}}`)
	info, err := r.Get(context.Background(), id)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	sameJSON(t, json.RawMessage(info.LabelNames), `{"logs":{"kind":"victorialogs","pod":"k8s.pod.name"},"traces":{"namespace":"namespace"}}`)
	list, err := r.List(context.Background())
	if err != nil || len(list) != 1 {
		t.Fatalf("List: %v %v", list, err)
	}
	sameJSON(t, json.RawMessage(list[0].LabelNames), info.LabelNames)
}

func TestPostgres_LabelNames_NullClears(t *testing.T) {
	r, id := labelNamesCluster(t)
	setNames(t, r, id, `{"logs":{"kind":"loki","namespace":"namespace"},"metrics":{"cluster":"c"}}`)
	m := setNames(t, r, id, `{"logs":null}`)
	sameJSON(t, m.LabelNames, `{"metrics":{"cluster":"c"}}`)
}

func TestPostgres_LabelNames_AllClearedIsNull(t *testing.T) {
	r, id := labelNamesCluster(t)
	setNames(t, r, id, `{"logs":{"kind":"loki","namespace":"namespace"}}`)
	m := setNames(t, r, id, `{"logs":null}`)
	sameJSON(t, m.LabelNames, "")
	var isNull bool
	if err := r.pool.QueryRow(context.Background(), `SELECT label_names IS NULL FROM clusters WHERE id = $1`, id).Scan(&isNull); err != nil || !isNull {
		t.Fatalf("the column after clearing every signal is not NULL: %v %v", isNull, err)
	}
}

func TestPostgres_LabelNames_ConfigVersionMovesOnlyWithNames(t *testing.T) {
	r, id := labelNamesCluster(t)
	v0, _ := versionOf(t, r, id)
	name := "Prod (eu)"
	if _, err := r.UpdateMeta(context.Background(), id, MetaPatch{DisplayName: &name}); err != nil {
		t.Fatal(err)
	}
	if v, _ := versionOf(t, r, id); v != v0 {
		t.Fatalf("a display name moved the version %d -> %d", v0, v)
	}
	setNames(t, r, id, `{"metrics":{"cluster":"c"}}`)
	v1, _ := versionOf(t, r, id)
	if v1 == v0 {
		t.Fatal("names did not move the version")
	}
	setNames(t, r, id, `{"metrics":null}`)
	if v2, _ := versionOf(t, r, id); v2 == v1 {
		t.Fatal("clearing names did not move the version")
	}
}

func TestPostgres_LabelNames_TwoPatchesAtOnceKeepBoth(t *testing.T) {
	r, id := labelNamesCluster(t)
	var wg sync.WaitGroup
	for _, body := range []string{`{"logs":{"kind":"loki","namespace":"namespace"}}`, `{"traces":{"namespace":"namespace"}}`, `{"metrics":{"cluster":"c"}}`, `{"profiles":{"cluster":"k8s_cluster"}}`} {
		wg.Add(1)
		go func(body string) {
			defer wg.Done()
			setNames(t, r, id, body)
		}(body)
	}
	wg.Wait()
	m, err := r.GetMeta(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	sameJSON(t, m.LabelNames, `{"logs":{"kind":"loki","namespace":"namespace"},"traces":{"namespace":"namespace"},"metrics":{"cluster":"c"},"profiles":{"cluster":"k8s_cluster"}}`)
}

func TestPostgres_LabelNames_WithoutNamesReadsAsBefore(t *testing.T) {
	r, id := labelNamesCluster(t)
	u := "https://prom.example"
	if _, err := r.UpdateMeta(context.Background(), id, MetaPatch{PrometheusURL: &u}); err != nil {
		t.Fatal(err)
	}
	m, _ := r.GetMeta(context.Background(), id)
	if len(m.LabelNames) != 0 {
		t.Fatalf("label_names = %s", m.LabelNames)
	}
	b, _ := json.Marshal(m)
	var keys map[string]any
	_ = json.Unmarshal(b, &keys)
	if _, has := keys["label_names"]; has {
		t.Fatal("the Meta JSON of a cluster with no names has a label_names key")
	}
	info, _ := r.Get(context.Background(), id)
	if len(info.LabelNames) != 0 {
		t.Fatalf("Info.LabelNames = %s", info.LabelNames)
	}
	// the column only takes an object
	if _, err := r.pool.Exec(context.Background(), `UPDATE clusters SET label_names = '[1]'::jsonb WHERE id = $1`, id); err == nil {
		t.Fatal("the column took an array")
	}
}
