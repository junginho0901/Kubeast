package temporary

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// ActionExpire is the audit action of a temporary dashboard that ended (docs/audit-log-plan.md §5-2).
const ActionExpire = "dashboard.dashboard.expire"

// DefaultBatch is how many dashboards one sweep marks at most; a longer backlog goes on at the next turn.
const DefaultBatch = 100

// Locker gives the turn to one pod at a time: TryLock does not wait, ok is false while another pod holds the lock, and
// release gives it back.
type Locker interface {
	TryLock(ctx context.Context) (release func(), ok bool, err error)
}

// Sweeper ends the temporary dashboards that have run out.
type Sweeper struct {
	Store store.Expirer
	Lock  Locker
	Audit audit.Writer
	// Ready is audit.Readier's check: the sweep changes nothing while its row could not be stored.
	Ready func(ctx context.Context) error
	Batch int
}

// Run sweeps every `every` (the first turn after one), until ctx is done.
func (s Sweeper) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.Once(ctx)
		}
	}
}

// Once takes one turn and says how many dashboards it ended. Of several pods one has the turn and the others do none;
// errors are logged and never stop the service.
func (s Sweeper) Once(ctx context.Context) int {
	if s.Ready != nil {
		if err := s.Ready(ctx); err != nil {
			slog.Warn("dashboards: temporary sweep skipped, the audit store is not writable", "error", err)
			return 0
		}
	}
	release, ok, err := s.Lock.TryLock(ctx)
	if err != nil {
		slog.Error("dashboards: temporary sweep could not ask for its turn", "error", err)
		return 0
	}
	if !ok {
		return 0
	}
	defer release()
	batch := s.Batch
	if batch < 1 {
		batch = DefaultBatch
	}
	ended, err := s.Store.ExpireDue(ctx, batch)
	if err != nil {
		slog.Error("dashboards: temporary sweep failed", "error", err)
		return 0
	}
	for _, e := range ended {
		s.record(ctx, e)
	}
	if len(ended) > 0 {
		slog.Info("dashboards: temporary dashboards ended", "count", len(ended))
	}
	return len(ended)
}

// record is the audit row of one ended dashboard: the system's, with where it stood and when it ended, never its
// document.
func (s Sweeper) record(ctx context.Context, e store.Expired) {
	before, _ := json.Marshal(map[string]any{"name": e.Name, "folder": e.Folder, "owner": e.Owner, "version": e.Version,
		"expires_at": e.ExpiresAt.UTC().Format(time.RFC3339)})
	rec := audit.Record{Service: audit.ServiceDashboards, Action: ActionExpire, ActorUserID: "system", ActorEmail: "system",
		TargetType: "dashboard", TargetID: e.ID, Cluster: auditCluster(e.Cluster), Before: before, Result: audit.ResultSuccess}
	if _, err := s.Audit.Write(ctx, rec); err != nil {
		slog.ErrorContext(ctx, "dashboards: audit row not stored", "action", ActionExpire, "dashboard", e.ID, "error", err)
	}
}

// auditCluster is the row's cluster: empty for "*", which names no cluster (as the API's rows).
func auditCluster(cluster string) string {
	if cluster == "*" {
		return ""
	}
	return cluster
}

// Wanted is whether this service runs the sweep: while temporary dashboards are on, and also while off if one made
// earlier is still stored (a read leaves an ended one out whatever the switch says, so its name would stay taken). With
// them off and none stored, it asks once and does nothing more. A failed ask counts as no: the next start asks again.
func Wanted(ctx context.Context, on bool, any func(context.Context) (bool, error)) bool {
	if on {
		return true
	}
	found, err := any(ctx)
	return err == nil && found
}
