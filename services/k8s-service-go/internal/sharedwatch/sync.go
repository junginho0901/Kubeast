package sharedwatch

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// DefaultEvery is how often a replica reads the off list, give or take a fifth (internal/clustersync's rhythm): a
	// change reaches every replica within six seconds, at once where a notice reaches it.
	DefaultEvery = 5 * time.Second
	readTimeout  = 2 * time.Second
	warnEvery    = time.Minute
)

// Source reads the off list and its version: version 0 and an empty list when none was ever written.
type Source interface {
	ReadOff(ctx context.Context) (version int64, off Off, err error)
}

// NoOff is the source of an install with nowhere to keep an off list: the chart's limits stand as they are.
type NoOff struct{}

// ReadOff answers version 0 and an empty list.
func (NoOff) ReadOff(context.Context) (int64, Off, error) { return 0, Off{}, nil }

// Read results, as Sync counts them.
const (
	ReadOK     = "ok"
	ReadFailed = "failed"
	ReadBadDoc = "bad_doc"
)

// Sync keeps one replica's reading of the switch. Before its first good reading nothing is shared. A reading that
// fails, or an off list it cannot read, keeps the reading it had: taking a failure for "off" would hand every shared
// list back to its own watch on every replica whenever the store paused, the crowd the sharing is there to avoid.
// Access is checked per list whatever the switch says, so a kept reading never lets anyone read more.
type Sync struct {
	src     Source
	limits  Limits
	notices <-chan struct{}
	cur     atomic.Pointer[Snapshot]

	mu      sync.Mutex
	changed []func(before, now *Snapshot)

	// every is the wait between two readings; nil = DefaultEvery give or take a fifth.
	every func() time.Duration
	// counted, when set, is told each reading's result (ReadOK, ReadFailed, ReadBadDoc).
	counted func(result string)

	warnedAt time.Time
}

// NewSync is a Sync of limits over src; a value on notices asks for a reading at once (nil: readings on the clock only).
func NewSync(src Source, limits Limits, notices <-chan struct{}) *Sync {
	s := &Sync{src: src, limits: limits, notices: notices}
	s.cur.Store(Unread(limits))
	return s
}

// Now is the current reading.
func (s *Sync) Now() *Snapshot { return s.cur.Load() }

// Limits are the chart's limits this Sync narrows.
func (s *Sync) Limits() Limits { return s.limits }

// OnChange calls f with the reading before and the new one each time the version read changes.
func (s *Sync) OnChange(f func(before, now *Snapshot)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.changed = append(s.changed, f)
}

// CountReads tells f each reading's result.
func (s *Sync) CountReads(f func(result string)) { s.counted = f }

func (s *Sync) wait() time.Duration {
	if s.every != nil {
		return s.every()
	}
	return DefaultEvery - DefaultEvery/5 + rand.N(2*DefaultEvery/5)
}

// Run reads at once, then on the clock and on each notice, until ctx ends.
func (s *Sync) Run(ctx context.Context) {
	s.Read(ctx)
	t := time.NewTimer(s.wait())
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case _, open := <-s.notices:
			if !open {
				s.notices = nil
				continue
			}
			if !t.Stop() {
				select {
				case <-t.C:
				default:
				}
			}
		}
		s.Read(ctx)
		t.Reset(s.wait())
	}
}

// Read reads the off list once and takes it when its version changed.
func (s *Sync) Read(ctx context.Context) {
	rctx, cancel := context.WithTimeout(ctx, readTimeout)
	version, off, err := s.src.ReadOff(rctx)
	cancel()
	switch {
	case errors.Is(err, ErrBadDoc):
		s.count(ReadBadDoc)
		s.warn("shared live lists: the off list could not be read as one; the last reading stands", "err", err)
		return
	case err != nil:
		s.count(ReadFailed)
		s.warn("shared live lists: the off list could not be read; the last reading stands", "err", err)
		return
	case off.Check() != nil:
		s.count(ReadBadDoc)
		s.warn("shared live lists: the off list names what no shared list has; the last reading stands", "err", off.Check())
		return
	}
	s.count(ReadOK)
	before := s.cur.Load()
	if before.Version == version {
		return
	}
	now := NewSnapshot(s.limits, off, version)
	s.cur.Store(now)
	s.mu.Lock()
	fs := slices.Clone(s.changed)
	s.mu.Unlock()
	for _, f := range fs {
		f(before, now)
	}
}

func (s *Sync) count(result string) {
	if s.counted != nil {
		s.counted(result)
	}
}

func (s *Sync) warn(msg string, args ...any) {
	if now := time.Now(); now.Sub(s.warnedAt) >= warnEvery {
		s.warnedAt = now
		slog.Warn(msg, args...)
	}
}
