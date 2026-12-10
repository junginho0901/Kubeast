package retention

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

func TestConfigValidateAndEnabled(t *testing.T) {
	if (Config{}).Enabled() {
		t.Fatal("zero config must be disabled")
	}
	for _, c := range []Config{{AuditDays: 365}, {ReviewDays: 1095}, {AuditDays: 365, InvestigationDays: 90}} {
		if !c.Enabled() {
			t.Fatalf("%+v should be enabled", c)
		}
		if err := c.Validate(); err != nil {
			t.Fatalf("%+v: %v", c, err)
		}
	}
	for _, c := range []Config{{AuditDays: -1}, {ReviewDays: -7}} {
		if err := c.Validate(); err == nil {
			t.Fatalf("%+v should be rejected", c)
		}
	}
}

func TestAuditCutoff(t *testing.T) {
	now := time.Date(2026, 9, 28, 12, 0, 0, 0, time.UTC)
	if got := (Config{AuditDays: 365}).AuditCutoff(now); got != now.AddDate(0, 0, -365) {
		t.Fatalf("cutoff = %v", got)
	}
	if got := (Config{ReviewDays: 1095}).AuditCutoff(now); !got.IsZero() {
		t.Fatalf("audit cutoff must be zero when off: %v", got)
	}
}

func TestPurgeWithoutPolicyTouchesNothing(t *testing.T) {
	res, err := Purger{Cfg: Config{}}.Purge(context.Background(), time.Now())
	if err != nil || !reflect.DeepEqual(res, Result{}) {
		t.Fatalf("disabled purge = %+v, %v", res, err)
	}
	if _, err := (Purger{Cfg: Config{AuditDays: 1}}).Purge(context.Background(), time.Now()); err == nil {
		t.Fatal("enabled purge without a pool must fail, not panic")
	}
}

type captureWriter struct{ recs []audit.Record }

func (c *captureWriter) Write(_ context.Context, rec audit.Record) (int64, error) {
	c.recs = append(c.recs, rec)
	return int64(len(c.recs)), nil
}

func TestRunOnceRecordsTheRunEvenWhenItFails(t *testing.T) {
	w := &captureWriter{}
	now := time.Date(2026, 9, 28, 0, 0, 0, 0, time.UTC)
	p := Purger{Cfg: Config{AuditDays: 365, ReviewDays: 1095}, Audit: w, Now: func() time.Time { return now }}
	p.RunOnce(context.Background()) // no pool → failure path

	if len(w.recs) != 1 {
		t.Fatalf("want one audit record, got %d", len(w.recs))
	}
	rec := w.recs[0]
	if rec.Action != Action || rec.Service != audit.ServiceAdmin || rec.ActorEmail != "system" || rec.TargetType != "retention" {
		t.Fatalf("record identity: %+v", rec)
	}
	if rec.Result != audit.ResultFailure || rec.Error == "" {
		t.Fatalf("failure must be recorded: result=%q error=%q", rec.Result, rec.Error)
	}
	var after map[string]any
	if err := json.Unmarshal(rec.After, &after); err != nil {
		t.Fatal(err)
	}
	if after["audit_days"].(float64) != 365 || after["review_days"].(float64) != 1095 {
		t.Fatalf("after payload: %v", after)
	}
	if after["audit_cutoff"] != now.AddDate(0, 0, -365).Format(time.RFC3339) || after["review_cutoff"] != now.AddDate(0, 0, -1095).Format(time.RFC3339) {
		t.Fatalf("cutoffs in payload: %v", after)
	}
}

// auth-service's row holds none of the chat window's fields, which session-service's row holds, whatever the windows
// and the result.
func TestTheRecordHoldsNoChatFields(t *testing.T) {
	now := time.Date(2026, 11, 27, 3, 0, 0, 0, time.UTC)
	for _, cfg := range []Config{{AuditDays: 365, ReviewDays: 1095, InvestigationDays: 90}, {ReviewDays: 1095}} {
		w := &captureWriter{}
		Purger{Cfg: cfg, Audit: w}.record(context.Background(), now, Result{AuditRows: 2}, []string{"audit"}, errors.New("refused"))
		var after map[string]json.RawMessage
		if err := json.Unmarshal(w.recs[0].After, &after); err != nil {
			t.Fatal(err)
		}
		for _, field := range []string{"chat_days", "chat_cutoff", "sessions", "tool_approvals", "open_approvals"} {
			if v, ok := after[field]; ok {
				t.Errorf("%+v: the row holds %s = %s, a field of session-service's row", cfg, field, v)
			}
		}
	}
}

func TestInvestigationWindow(t *testing.T) {
	now := time.Date(2026, 10, 13, 12, 0, 0, 0, time.UTC)
	c := Config{InvestigationDays: 90}
	if !c.Enabled() || c.Validate() != nil {
		t.Fatalf("%+v should be enabled and valid", c)
	}
	if got := c.InvestigationCutoff(now); got != now.AddDate(0, 0, -90) {
		t.Fatalf("cutoff = %v", got)
	}
	if !(Config{AuditDays: 30}).InvestigationCutoff(now).IsZero() {
		t.Fatal("investigation cutoff must be zero when off")
	}
	if err := (Config{InvestigationDays: -1}).Validate(); err == nil {
		t.Fatal("negative window should be rejected")
	}
}

// A cut-off is in UTC, the same instant, whatever zone now is in: the TIMESTAMP columns hold UTC and pgx sends a
// time's clock reading without its zone, so a pod with TZ=Asia/Seoul would keep or delete nine hours off.
func TestCutoffsAreInUTC(t *testing.T) {
	now := time.Date(2026, 11, 18, 5, 0, 0, 0, time.FixedZone("KST", 9*60*60))
	c := Config{AuditDays: 1, ReviewDays: 1, InvestigationDays: 1}
	want := time.Date(2026, 11, 16, 20, 0, 0, 0, time.UTC)
	for name, got := range map[string]time.Time{"audit": c.AuditCutoff(now), "review": c.ReviewCutoff(now), "investigation": c.InvestigationCutoff(now)} {
		if got.Location() != time.UTC || !got.Equal(want) {
			t.Errorf("%s cut-off = %v, want %v", name, got, want)
		}
	}
}

// fakeDB answers every statement, keeping them in the order they came: a statement holding "DELETE FROM <table> "
// of a table in fail returns that error, and one of a table in deleted says it deleted that many rows.
type fakeDB struct {
	fail    map[string]error
	deleted map[string]int64
	ran     []string
}

func (f *fakeDB) answer(sql string) (int64, error) {
	f.ran = append(f.ran, sql)
	for table, err := range f.fail {
		if strings.Contains(sql, "DELETE FROM "+table+" ") {
			return 0, err
		}
	}
	for table, n := range f.deleted {
		if strings.Contains(sql, "DELETE FROM "+table+" ") {
			return n, nil
		}
	}
	return 0, nil
}

func (f *fakeDB) Exec(_ context.Context, sql string, _ ...any) (pgconn.CommandTag, error) {
	n, err := f.answer(sql)
	if err != nil {
		return pgconn.CommandTag{}, err
	}
	return pgconn.NewCommandTag(fmt.Sprintf("DELETE %d", n)), nil
}

func (f *fakeDB) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	_, err := f.answer(sql)
	return fakeRow{err}
}

type fakeRow struct{ err error }

func (r fakeRow) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	*dest[0].(*int64) = 1
	return nil
}

// The tables each window deletes from, in the order a run takes the windows.
var windowTables = []struct {
	name   string
	tables []string
}{
	{"audit", []string{"auth_audit_logs", "session_recordings"}},
	{"review", []string{"access_reviews", "hygiene_reviews"}},
	{"investigation", []string{"alert_investigations", "alert_inbox", "alert_incidents"}},
}

// A window that fails is named, and the windows after it still delete.
func TestAWindowThatFailsLeavesTheOthersToRun(t *testing.T) {
	all := Config{AuditDays: 365, ReviewDays: 1095, InvestigationDays: 90}
	for _, failing := range windowTables {
		t.Run(failing.name, func(t *testing.T) {
			db := &fakeDB{fail: map[string]error{failing.tables[0]: errors.New("refused")}}
			_, failed, err := Purger{Pool: db, Cfg: all}.purge(context.Background(), time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC))
			if err == nil || !slices.Equal(failed, []string{failing.name}) {
				t.Fatalf("failed windows %v, error %v; want [%s] and its error", failed, err, failing.name)
			}
			for _, w := range windowTables {
				if w.name == failing.name {
					continue
				}
				for _, table := range w.tables {
					if !slices.ContainsFunc(db.ran, func(sql string) bool { return strings.Contains(sql, "DELETE FROM "+table+" ") }) {
						t.Errorf("window %s failed and %s's delete of %s did not run; ran:\n%s", failing.name, w.name, table, strings.Join(db.ran, "\n"))
					}
				}
			}
			if slices.ContainsFunc(db.ran, func(sql string) bool {
				return strings.Contains(sql, "sessions") || strings.Contains(sql, "tool_approvals") || strings.Contains(sql, "messages")
			}) {
				t.Errorf("a run touched the chat tables, which are session-service's; ran:\n%s", strings.Join(db.ran, "\n"))
			}
		})
	}
}

// The run's audit record keeps its fields and counts and adds the windows that failed, in the order they ran.
func TestRunOnceNamesTheFailedWindowsInItsRecord(t *testing.T) {
	now := time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC)
	cfg := Config{AuditDays: 365, ReviewDays: 1095, InvestigationDays: 90}
	fields := slices.Sorted(slices.Values([]string{"audit_days", "audit_cutoff", "audit_rows", "session_recordings",
		"review_days", "review_cutoff", "access_reviews", "hygiene_reviews", "investigation_days", "alert_investigations", "alert_inbox", "alert_incidents", "failed_windows"}))
	for _, tc := range []struct {
		name   string
		fail   map[string]error
		failed []any
	}{
		{"none", nil, []any{}},
		{"review", map[string]error{"access_reviews": errors.New("reviews refused")}, []any{"review"}},
		{"review and investigation", map[string]error{"access_reviews": errors.New("reviews refused"), "alert_inbox": errors.New("inbox refused")}, []any{"review", "investigation"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := &captureWriter{}
			db := &fakeDB{fail: tc.fail, deleted: map[string]int64{"auth_audit_logs": 4, "hygiene_reviews": 1, "alert_investigations": 2}}
			Purger{Pool: db, Cfg: cfg, Audit: w, Now: func() time.Time { return now }}.RunOnce(context.Background())
			if len(w.recs) != 1 {
				t.Fatalf("want one audit record, got %d", len(w.recs))
			}
			rec := w.recs[0]
			var after map[string]any
			if err := json.Unmarshal(rec.After, &after); err != nil {
				t.Fatal(err)
			}
			if got := slices.Sorted(maps.Keys(after)); !slices.Equal(got, fields) {
				t.Fatalf("after fields %v, want %v", got, fields)
			}
			if got, ok := after["failed_windows"].([]any); !ok || !slices.Equal(got, tc.failed) {
				t.Fatalf("failed_windows = %#v, want %v", after["failed_windows"], tc.failed)
			}
			for field, want := range map[string]float64{"audit_rows": 4, "alert_investigations": 2} {
				if after[field] != want {
					t.Errorf("%s = %v, want %v (a window after a failed one still counts)", field, after[field], want)
				}
			}
			if len(tc.failed) == 0 {
				if rec.Result != audit.ResultSuccess || rec.Error != "" {
					t.Fatalf("a run with no failed window: result %q, error %q", rec.Result, rec.Error)
				}
				return
			}
			if rec.Result != audit.ResultFailure {
				t.Fatalf("result = %q, want failure", rec.Result)
			}
			for _, err := range tc.fail {
				if !strings.Contains(rec.Error, err.Error()) {
					t.Errorf("error %q does not say %q", rec.Error, err)
				}
			}
		})
	}
}
