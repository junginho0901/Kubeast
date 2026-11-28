package sharedwatch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PGStore keeps the off list in the shared database, one row of shared_watch_switch (migration 00036).
type PGStore struct{ Pool *pgxpool.Pool }

// ReadOff (Source) reads the row: version 0 and an empty list when none was written, ErrBadDoc for a list that is not
// one.
func (s PGStore) ReadOff(ctx context.Context) (int64, Off, error) {
	var version int64
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT version, off FROM shared_watch_switch WHERE id = 1`).Scan(&version, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, Off{}, nil
	}
	if err != nil {
		return 0, Off{}, err
	}
	var off Off
	if err := json.Unmarshal(raw, &off); err != nil {
		return 0, Off{}, fmt.Errorf("%w: %w", ErrBadDoc, err)
	}
	return version, off, nil
}

// WriteOff replaces the off list in one transaction and gives it a new version from the sequence; before is the list
// it replaced (empty when there was none).
func (s PGStore) WriteOff(ctx context.Context, off Off, reason, by string) (version int64, before Off, err error) {
	doc, err := json.Marshal(off)
	if err != nil {
		return 0, Off{}, err
	}
	err = pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		var raw []byte
		switch err := tx.QueryRow(ctx, `SELECT off FROM shared_watch_switch WHERE id = 1 FOR UPDATE`).Scan(&raw); {
		case errors.Is(err, pgx.ErrNoRows):
		case err != nil:
			return err
		default:
			// a list that is not one is replaced all the same; before stays empty
			_ = json.Unmarshal(raw, &before)
		}
		return tx.QueryRow(ctx, `INSERT INTO shared_watch_switch (id, version, off, reason, updated_by, updated_at)
			VALUES (1, nextval('shared_watch_switch_version_seq'), $1, $2, $3, now())
			ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, off = EXCLUDED.off, reason = EXCLUDED.reason,
				updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
			RETURNING version`, doc, reason, by).Scan(&version)
	})
	return version, before, err
}

// Switcher changes the off list: it stores it, takes it on this server at once (Sync.Read) and tells the others.
type Switcher struct {
	Store interface {
		WriteOff(ctx context.Context, off Off, reason, by string) (int64, Off, error)
	}
	Sync    *Sync
	Notices *Notices // nil: the others read it on their clock
}

// SetOff stores off (refused when it names what no shared list has), reads it here and tells the other replicas.
func (s Switcher) SetOff(ctx context.Context, off Off, reason, by string) (int64, Off, error) {
	if err := off.Check(); err != nil {
		return 0, Off{}, err
	}
	version, before, err := s.Store.WriteOff(ctx, off, reason, by)
	if err != nil {
		return 0, Off{}, err
	}
	if s.Sync != nil {
		s.Sync.Read(ctx)
	}
	if s.Notices != nil {
		s.Notices.Publish(ctx, version)
	}
	return version, before, nil
}
