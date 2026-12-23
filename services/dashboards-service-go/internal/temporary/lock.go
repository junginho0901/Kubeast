// Package temporary ends the temporary dashboards (docs/dashboards.md, "Temporary dashboards") whose time has passed:
// a sweep inside dashboards-service, which marks them deleted and leaves one audit row for each.
package temporary

import "github.com/junginho0901/kubeast/services/pkg/turnlock"

// LockKey is the PostgreSQL advisory lock a sweep holds, so that of several dashboards-service pods one sweeps at a
// time; the database's other keys are in the same list (services/pkg/turnlock).
const LockKey = turnlock.DashboardsExpire
