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
	db := &limitedDB{rows: map[string]int{"sessions": 12_000}, cutTable: "messages", limit: 12_000, committed: cancel}
	w := &ctxWriter{}
	now := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	res := Purger{Pool: db, Cfg: Config{ChatDays: 180}, Audit: w, Now: func() time.Time { return now }}.RunOnce(ctx)
	if res.Sessions != BatchSize || len(w.recs) != 1 || w.recs[0].Result != audit.ResultFailure {
		t.Fatalf("deleted %d sessions, records %+v; want one batch and its failure row", res.Sessions, w.recs)
	}
	var after struct {
		Sessions      int64    `json:"sessions"`
		FailedWindows []string `json:"failed_windows"`
	}
	if err := json.Unmarshal(w.recs[0].After, &after); err != nil {
		t.Fatal(err)
	}
	if after.Sessions != BatchSize || !slices.Equal(after.FailedWindows, []string{"chat"}) {
		t.Fatalf("row %s, want %d sessions and the chat window failed", w.recs[0].After, BatchSize)
	}
}

// A service that stops while it asks for the lock has run nothing: no row, no purge.
func TestATurnStoppedWhileItAsksForTheLockWritesNoRow(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	log := &turnLog{}
	Purger{Cfg: Config{ChatDays: 180}, Audit: &loggedWriter{log: log}}.turn(ctx, fakeLock{log: log, err: context.Canceled, onTry: cancel})
	if want := []string{"lock"}; !slices.Equal(log.events, want) {
		t.Fatalf("events = %v, want %v", log.events, want)
	}
}
