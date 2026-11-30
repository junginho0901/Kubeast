package retention

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// ctxWriter keeps the records it is given while ctx goes on, as a write to the database would.
type ctxWriter struct{ recs []audit.Record }

func (w *ctxWriter) Write(ctx context.Context, rec audit.Record) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	w.recs = append(w.recs, rec)
	return int64(len(w.recs)), nil
}

// A run the service's stop (SIGTERM ends its context) cuts after a batch is recorded with what it had deleted.
func TestARunStoppedPartWayIsRecordedWithWhatItDeleted(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	db := &limitedDB{rows: map[string]int{"session_recordings": 12_000}, cutTable: "session_recordings", limit: 12_000, afterBatch: cancel}
	w := &ctxWriter{}
	now := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	res := Purger{Pool: db, Cfg: Config{AuditDays: 365}, Audit: w, Now: func() time.Time { return now }}.RunOnce(ctx)
	if res.SessionRecordings != BatchSize || len(w.recs) != 1 || w.recs[0].Result != audit.ResultFailure {
		t.Fatalf("deleted %d recordings, records %+v; want one batch and its failure row", res.SessionRecordings, w.recs)
	}
	var after struct {
		SessionRecordings int64    `json:"session_recordings"`
		FailedWindows     []string `json:"failed_windows"`
	}
	if err := json.Unmarshal(w.recs[0].After, &after); err != nil {
		t.Fatal(err)
	}
	if after.SessionRecordings != BatchSize || !slices.Equal(after.FailedWindows, []string{"audit"}) {
		t.Fatalf("row %s, want %d recordings and the audit window failed", w.recs[0].After, BatchSize)
	}
}

// A service that stops while it asks for the lock has run nothing: no row, no purge.
func TestATurnStoppedWhileItAsksForTheLockWritesNoRow(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	log := &turnLog{}
	Purger{Cfg: Config{AuditDays: 365}, Audit: &loggedWriter{log: log}}.turn(ctx, fakeLock{log: log, err: context.Canceled, onTry: cancel})
	if want := []string{"lock"}; !slices.Equal(log.events, want) {
		t.Fatalf("events = %v, want %v", log.events, want)
	}
}
