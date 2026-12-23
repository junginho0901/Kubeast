package cluster

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestSettleInsert(t *testing.T) {
	lost := context.Canceled
	refused := &pgconn.PgError{SeverityUnlocalized: "ERROR", Code: "23505"}
	gone := &pgconn.PgError{SeverityUnlocalized: "FATAL", Code: "57P01"}
	mine := &Meta{ID: "prod", CreatedBy: "me"}
	down := errors.New("database is down")
	for name, c := range map[string]struct {
		insert  error
		row     *Meta
		readErr error
		saved   bool
		unknown bool
		reads   int
	}{
		"saved":                         {saved: true},
		"refused by the database":       {insert: refused},
		"answer lost, the row is there": {insert: lost, row: mine, saved: true, reads: 1},
		"answer lost, no row yet":       {insert: lost, readErr: ErrNotFound, unknown: true, reads: 1},
		"connection ended by a FATAL":   {insert: gone, readErr: ErrNotFound, unknown: true, reads: 1},
		"answer lost, another's row":    {insert: lost, row: &Meta{ID: "prod", CreatedBy: "them"}, reads: 1},
		"answer lost, the read fails":   {insert: lost, readErr: down, unknown: true, reads: 1},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			reads := 0
			m, err := settleInsert(ctx, func(m *Meta) bool { return m.CreatedBy == "me" }, func(context.Context) (*Meta, error) {
				cancel() // the statement's own time runs out as it runs
				if c.insert != nil {
					return nil, c.insert
				}
				return mine, nil
			}, func(fresh context.Context) (*Meta, error) {
				reads++
				if fresh.Err() != nil {
					t.Fatalf("the read back runs on an ended context: %v", fresh.Err())
				}
				return c.row, c.readErr
			})
			if (err == nil) != c.saved || (m != nil) != c.saved || errors.Is(err, ErrOutcomeUnknown) != c.unknown || reads != c.reads {
				t.Fatalf("meta %+v, err %v, reads %d", m, err, reads)
			}
		})
	}
}
