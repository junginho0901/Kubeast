package alertengine

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

func must(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func TestPostgresWhatIsHandedOn(t *testing.T) {
	pool, ctx := testDB(t), context.Background()
	rule := addRule(t, pool, "r")
	now := planStart
	row := func(fp, state string, fired, resolved *time.Time, summary string) {
		must(t, pool, `INSERT INTO alert_instances (rule_id, fingerprint, labels, annotations, state, active_at, fired_at, resolved_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, rule.ID, fp, map[string]string{alertrules.LabelAlertName: "r"},
			map[string]string{"summary": summary}, state, now.Add(-time.Hour), fired, resolved)
	}
	at := func(d time.Duration) *time.Time { v := now.Add(d); return &v }
	row("firing", "firing", at(-time.Hour), nil, strings.Repeat("x", 600))
	row("lately", "normal", at(-time.Hour), at(-14*time.Minute), "")
	row("long-ago", "normal", at(-time.Hour), at(-16*time.Minute), "")
	row("never-fired", "pending", nil, at(-time.Minute), "")
	row("pending-again", "pending", at(-time.Hour), at(-time.Minute), "")
	d := db{pool}
	read := func(only []string) map[string]alert {
		got, err := d.forwardAlerts(ctx, now, only)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]alert{}
		for _, a := range got {
			out[a.Fingerprint] = a
		}
		return out
	}
	all := read(nil)
	if len(all) != 3 || !all["firing"].Firing || all["lately"].Firing || all["pending-again"].Firing || len(all["firing"].Summary) != 500 {
		t.Fatalf("what is read: %+v", all)
	}
	if got := read([]string{"lately"}); len(got) != 1 || !got["lately"].EndsAt.Equal(now.Add(-14*time.Minute)) {
		t.Fatalf("one fingerprint: %+v", got)
	}
	marks, err := d.forwardMarks(ctx, now)
	if err != nil || len(marks) != 3 {
		t.Fatalf("marks %+v %v", marks, err)
	}
	// the rows of a rule that was deleted go on being handed on until their time is up
	must(t, pool, `UPDATE alert_rules SET deleted_at = now() WHERE id = $1`, rule.ID)
	if got := read(nil); len(got) != 3 {
		t.Fatalf("of a deleted rule: %+v", got)
	}
}

// With no policy a firing alert reaches the inbox, then its end; a new session tells what fires at its first turn.
func TestPostgresTheInboxHearsFromStartToEnd(t *testing.T) {
	pool := testDB(t)
	w := newWorld(t)
	addRule(t, pool, "r")
	e := w.engine(pool)
	e.cfg.InboxURL = "http://ai-service.invalid"
	s := started(t, e)
	var got []string
	handing := func(s *session) *forwarder {
		f := newForwarder(s)
		f.post = func(_ context.Context, _ string, body []byte) error {
			var m struct {
				Alerts []struct{ Status string }
			}
			if err := json.Unmarshal(body, &m); err != nil {
				return err
			}
			for _, a := range m.Alerts {
				got = append(got, a.Status)
			}
			return nil
		}
		return f
	}
	turn := func(f *forwarder, s *session) []string {
		got = nil
		e.heldAt.Store(e.wall().UnixNano())
		f.turn(context.Background(), s.now(), nil)
		f.wg.Wait()
		return got
	}
	f := handing(s)
	w.round(s)
	if sent := turn(f, s); !slices.Equal(sent, []string{statusFiring}) {
		t.Fatalf("the start: %v", sent)
	}
	w.set(func() { w.series = 0 })
	w.round(s)
	if sent := turn(f, s); !slices.Equal(sent, []string{statusResolved}) {
		t.Fatalf("the end: %v", sent)
	}
	w.advance(16 * time.Minute)
	if sent := turn(f, s); len(sent) != 0 || len(f.sent) != 0 || len(f.held) != 0 {
		t.Fatalf("after its time: %v, noted %d, held %d", sent, len(f.sent), len(f.held))
	}
	w.set(func() { w.series = 1 })
	w.round(s)
	second := started(t, e)
	if sent := turn(handing(second), second); !slices.Equal(sent, []string{statusFiring}) {
		t.Fatalf("a new session: %v", sent)
	}
}

func TestPostgresTheWatchdogContactPoint(t *testing.T) {
	pool, ctx := testDB(t), context.Background()
	store := alertrules.NewStore(pool)
	contact := func(id, kind string, watchdog bool) (alertrules.ContactPoint, error) {
		return store.CreateContactPoint(ctx, alertrules.ContactPoint{ID: id, Name: id, Kind: kind, SecretName: "s", AllClusters: true, Watchdog: watchdog, CreatedBy: "u"})
	}
	if _, err := contact("dog", "json", true); err != nil {
		t.Fatal(err)
	}
	if _, err := contact("second", "json", true); !errors.Is(err, alertrules.ErrWatchdogExists) {
		t.Fatalf("a second watchdog: %v", err)
	}
	plain, err := contact("plain", "json", false)
	if err != nil {
		t.Fatal(err)
	}
	am, err := contact("am", kindAlertmanager, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"dog", am.ID} {
		if _, err := store.PutPolicy(ctx, alertrules.Route{ContactPoint: id}, 0, "u"); !errors.Is(err, alertrules.ErrPolicyContact) {
			t.Fatalf("a policy naming %s: %v", id, err)
		}
	}
	if _, err := store.PutPolicy(ctx, alertrules.Route{ContactPoint: plain.ID}, 0, "u"); err != nil {
		t.Fatal(err)
	}
	must(t, pool, `DELETE FROM alert_contact_points WHERE id = 'dog'`)
	plain.Watchdog = true
	if _, err := store.UpdateContactPoint(ctx, plain); !errors.Is(err, alertrules.ErrContactInUse) {
		t.Fatalf("a routed contact point made the watchdog: %v", err)
	}
	// what was told to a contact point that becomes the watchdog no longer holds resolved rows
	must(t, pool, `INSERT INTO alert_notify_log (contact_point_id, group_key, sent_at) VALUES ($1, 'g', now())`, am.ID)
	am.Watchdog = true
	if _, err := store.UpdateContactPoint(ctx, am); err != nil {
		t.Fatal(err)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM alert_notify_log WHERE contact_point_id = $1`, am.ID).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("send log rows: %d %v", rows, err)
	}
}

func TestPostgresTheLastErrorIsWrittenOnlyForTheSameVersionAndAnotherValue(t *testing.T) {
	pool, ctx := testDB(t), context.Background()
	store := alertrules.NewStore(pool)
	c, err := store.CreateContactPoint(ctx, alertrules.ContactPoint{ID: "c1", Name: "c1", Kind: "json", SecretName: "s", AllClusters: true, CreatedBy: "u"})
	if err != nil {
		t.Fatal(err)
	}
	s := started(t, newWorld(t).engine(pool))
	said := func() string {
		list, err := store.ContactPoints(ctx)
		if err != nil || len(list) != 1 {
			t.Fatal(list, err)
		}
		return list[0].LastError
	}
	old := c
	old.Version--
	s.keepLastError(ctx, old, "stale")
	if got := said(); got != "" {
		t.Fatalf("written for an older version: %q", got)
	}
	s.keepLastError(ctx, c, "refused")
	if got := said(); got != "refused" {
		t.Fatalf("not written: %q", got)
	}
}

// The Watchdog is held back while the clusters could never be read, and while no result can be written.
func TestPostgresTheWatchdogStopsWhenNothingCanBeEvaluated(t *testing.T) {
	pool := testDB(t)
	w := newWorld(t)
	w.listErr = errors.New("no clusters")
	addRule(t, pool, "r")
	s := started(t, w.engine(pool))
	if watchdogConditions(s.watchMarks(), s.now())["scheduler"] {
		t.Fatal("alive with the clusters never read")
	}
	w.set(func() { w.listErr = nil })
	w.round(s)
	must(t, pool, `CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`)
	// a table that every turn writes: an unchanged instance is not written again
	must(t, pool, `CREATE TRIGGER refuse BEFORE INSERT OR UPDATE ON alert_rule_health FOR EACH ROW EXECUTE FUNCTION refuse()`)
	for range 4 {
		w.round(s)
	}
	if watchdogConditions(s.watchMarks(), s.now())["evaluations"] {
		t.Fatalf("alive with nothing written: %+v", s.watchMarks())
	}
}
