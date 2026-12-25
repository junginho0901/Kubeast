package dbmigrate

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
)

// publicColumns is every column of every table but goose's, with its type, nullability and default.
func publicColumns(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '')
		FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> $1 ORDER BY 1`, versionTable)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return got
}

var alertEngineTables = []string{"alert_rules", "alert_instances", "alert_rule_health", "alert_state_history", "alert_contact_points",
	"alert_policies", "alert_notify_log", "alert_engine_silences", "alert_engine_status"}

// 00062 only adds: nine empty tables and alert_inbox.source, so an install in alerting mode a sees no difference.
func TestPostgresAlertEngineUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 61); err != nil {
		t.Fatal(err)
	}
	before := publicColumns(t, pool)
	if _, err := pool.Exec(ctx, `INSERT INTO alert_inbox (id, cluster, fingerprint, starts_at, state, first_received_at, last_received_at)
		VALUES ('i1', 'c', 'f', now(), 'firing', now(), now())`); err != nil {
		t.Fatal(err)
	}

	up := func() {
		t.Helper()
		if _, err := p.UpTo(ctx, 62); err != nil {
			t.Fatal(err)
		}
		var added []string
		after := publicColumns(t, pool)
		for _, c := range after {
			table, _, _ := strings.Cut(c, ".")
			if !slices.Contains(before, c) && !slices.Contains(alertEngineTables, table) {
				added = append(added, c)
			}
		}
		if len(added) != 1 || !strings.HasPrefix(added[0], "alert_inbox.source character varying NO 'webhook'") {
			t.Fatalf("changes to the older tables = %q; want only alert_inbox.source", added)
		}
		for _, c := range before {
			if !slices.Contains(after, c) {
				t.Fatalf("column changed or gone: %s", c)
			}
		}
		var source string
		if err := pool.QueryRow(ctx, `SELECT source FROM alert_inbox WHERE id = 'i1'`).Scan(&source); err != nil || source != "webhook" {
			t.Fatalf("source of an earlier row = %q, %v", source, err)
		}
		for _, table := range alertEngineTables {
			var n int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil || n != 0 {
				t.Fatalf("%s holds %d rows, %v", table, n, err)
			}
		}
	}
	up()
	if _, err := p.DownTo(ctx, 61); err != nil {
		t.Fatal(err)
	}
	if got := publicColumns(t, pool); !slices.Equal(got, before) {
		t.Fatalf("Down left a difference:\n got  %v\n want %v", got, before)
	}
	up()
}

func TestPostgresAlertEngineConstraints(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	if _, err := Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	const rule = `INSERT INTO alert_rules (id, cluster_id, name, owner_user_id, created_by, kind, interval_s, window_s) VALUES `
	const contact = `INSERT INTO alert_contact_points (id, name, kind, created_by, watchdog) VALUES `
	cases := []struct {
		name, sql, refused string // refused "" means accepted
	}{
		{"metric rule", rule + `('r1','c1','a','u','u','metric',60,0)`, ""},
		{"same live name", rule + `('r2','c1','a','u','u','metric',60,0)`, "alert_rules_name"},
		{"same name, other cluster", rule + `('r3','c2','a','u','u','metric',60,0)`, ""},
		{"same name after delete", `UPDATE alert_rules SET deleted_at = now() WHERE id = 'r1'`, ""},
		{"the name is free", rule + `('r4','c1','a','u','u','metric',60,0)`, ""},
		{"window of twice the interval", rule + `('e1','c1','e1','u','u','event',300,600)`, ""},
		{"window under twice the interval", rule + `('e2','c1','e2','u','u','event',300,599)`, "alert_rules_event_shape"},
		{"window over an hour", rule + `('e3','c1','e3','u','u','event',60,3601)`, "alert_rules_event_shape"},
		{"window under two minutes", rule + `('e4','c1','e4','u','u','event',60,119)`, "alert_rules_event_shape"},
		{"event rule with an expression", `UPDATE alert_rules SET expr = 'up' WHERE id = 'e1'`, "alert_rules_event_shape"},
		{"interval under a minute", rule + `('r5','c1','b','u','u','metric',59,0)`, "alert_rules_interval_s_check"},
		{"unknown kind", rule + `('r6','c1','b','u','u','log',60,0)`, "alert_rules_kind_check"},
		{"negative for", `UPDATE alert_rules SET for_s = -1 WHERE id = 'r4'`, "alert_rules_for_s_check"},
		{"pending with fired and resolved times", `INSERT INTO alert_instances (rule_id, fingerprint, labels, state, active_at, fired_at, resolved_at)
			VALUES ('r4','f','{}','pending',now(),now(),now())`, ""},
		{"unknown state", `UPDATE alert_instances SET state = 'nodata'`, "alert_instances_state_check"},
		{"instance of no rule", `INSERT INTO alert_instances (rule_id, fingerprint, labels, state, active_at) VALUES ('none','f','{}','firing',now())`, "alert_instances_rule_id_fkey"},
		{"new health", `INSERT INTO alert_rule_health (rule_id) VALUES ('r4')`, ""},
		{"history of no rule", `INSERT INTO alert_state_history (rule_id, cluster_id, fingerprint, labels, from_state, to_state, at) VALUES ('none','c','f','{}','normal','firing',now())`, ""},
		{"watchdog", contact + `('p1','one','slack','u',TRUE)`, ""},
		{"not a watchdog", contact + `('p2','two','slack','u',FALSE)`, ""},
		{"second watchdog", contact + `('p3','three','slack','u',TRUE)`, "alert_contact_points_watchdog"},
		{"second policy tree", `INSERT INTO alert_policies (id, tree, updated_by) VALUES (2,'{}','u')`, "alert_policies_id_check"},
		{"empty silence comment", `INSERT INTO alert_engine_silences (id, cluster_id, matchers, starts_at, ends_at, comment, created_by) VALUES ('s','c','[]',now(),now(),'','u')`, "alert_engine_silences_comment_check"},
		{"long silence comment", `INSERT INTO alert_engine_silences (id, cluster_id, matchers, starts_at, ends_at, comment, created_by) VALUES ('s','c','[]',now(),now(),repeat('a',501),'u')`, "alert_engine_silences_comment_check"},
		{"unknown contact kind", contact + `('p4','four','sms','u',FALSE)`, "alert_contact_points_kind_check"},
		{"event rule with another no_data_state", `UPDATE alert_rules SET no_data_state = 'nodata' WHERE id = 'e1'`, "alert_rules_event_shape"},
		{"event rule with a store", `UPDATE alert_rules SET store_name = 'main' WHERE id = 'e1'`, "alert_rules_event_shape"},
		{"interval over an hour", rule + `('r7','c1','b','u','u','metric',3601,0)`, "alert_rules_interval_s_check"},
		{"status line", `INSERT INTO alert_engine_status (id) VALUES (1)`, ""},
		{"second status line", `INSERT INTO alert_engine_status (id) VALUES (2)`, "alert_engine_status_id_check"},
		{"a sent message", `INSERT INTO alert_notify_log (contact_point_id, group_key, sent_at) VALUES ('p1','g',now())`, ""},
		// Deleting a rule or a contact point takes its own rows with it.
		{"rule deleted for good", `DELETE FROM alert_rules WHERE id = 'r4'`, ""},
		{"contact point deleted", `DELETE FROM alert_contact_points WHERE id = 'p1'`, ""},
	}
	for _, c := range cases {
		if c.name == "rule deleted for good" {
			var health string
			var version int
			if err := pool.QueryRow(ctx, `SELECT health, rule_version FROM alert_rule_health WHERE rule_id = 'r4'`).Scan(&health, &version); err != nil || health != "unknown" || version != 0 {
				t.Fatalf("new health row = %q version %d, %v", health, version, err)
			}
		}
		_, err := pool.Exec(ctx, c.sql)
		var pg *pgconn.PgError
		got := ""
		if errors.As(err, &pg) {
			got = pg.ConstraintName
		}
		if got != c.refused || (c.refused == "") != (err == nil) {
			t.Errorf("%s: constraint %q (%v); want %q", c.name, got, err, c.refused)
		}
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM alert_instances) + (SELECT count(*) FROM alert_rule_health) + (SELECT count(*) FROM alert_notify_log)`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("rows left of a deleted rule and contact point = %d, %v", left, err)
	}

	rows, err := pool.Query(ctx, `SELECT replace(indexdef, 'public.', '') FROM pg_indexes WHERE tablename = ANY($1) AND indexname NOT LIKE '%\_pkey' ORDER BY indexname`, alertEngineTables)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"CREATE UNIQUE INDEX alert_contact_points_name_key ON alert_contact_points USING btree (name)",
		"CREATE UNIQUE INDEX alert_contact_points_watchdog ON alert_contact_points USING btree (watchdog) WHERE watchdog",
		"CREATE INDEX alert_engine_silences_live ON alert_engine_silences USING btree (cluster_id, ends_at)",
		"CREATE INDEX alert_rules_enabled ON alert_rules USING btree (cluster_id) WHERE enabled",
		"CREATE UNIQUE INDEX alert_rules_name ON alert_rules USING btree (cluster_id, name) WHERE (deleted_at IS NULL)",
		"CREATE INDEX alert_state_history_at ON alert_state_history USING btree (at)",
		"CREATE INDEX alert_state_history_cluster ON alert_state_history USING btree (cluster_id, at DESC)",
		"CREATE INDEX alert_state_history_rule ON alert_state_history USING btree (rule_id, at DESC)",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("indexes = %q; want %q", got, want)
	}
}
