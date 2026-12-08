// The changes view's ConfigMap and Secret writes with the running pods that use them, with AI_QUIET_CHANGES (chart
// ai.quietChanges, on in the chart, off without the env): k8s-service answers them from the lists the view reads anyway, and this keeps the
// few nearest the time the model gives (near_time, by default the window's end), those in use first, ahead of the list
// of changes so a cut answer keeps them. Off, near_time is not read and the answer is as it was.

package main

import (
	"fmt"
	"net/url"
	"sort"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

const (
	// configInUseMax is how many writes the answer keeps.
	configInUseMax = 6
	// configLate: what began at near_time began before a write later than this, so such a write comes after the
	// others; the margin is for a near_time read from the first error seen rather than the first that happened.
	configLate = 2 * time.Minute
)

// quietChanges is AI_QUIET_CHANGES by the one switch rule (config.SwitchOn), read at each call.
func quietChanges() bool { return config.EnvSwitch("AI_QUIET_CHANGES") }

// askEndpoints asks the issue check for the Services with no ready endpoint when the switch is on: a workload scaled to 0
// leaves no pod and so no pod issue, only its Service with nowhere to send requests.
func askEndpoints(q url.Values) {
	if quietChanges() {
		q.Set("with_endpoints", "true")
	}
}

// configNearTime is when near_time says (24h, 30m or an RFC3339 time, back from until), or until without one.
func configNearTime(args map[string]interface{}, until time.Time) (time.Time, error) {
	raw := argString(args, "near_time", "")
	if raw == "" {
		return until, nil
	}
	t, err := parseFromTime(raw, until)
	if err != nil {
		return time.Time{}, wrapBadRequest("near_time: " + err.Error())
	}
	return t, nil
}

type configWriteRow struct {
	row  map[string]interface{}
	at   time.Time
	used bool
	late bool
	gap  time.Duration
}

// rankConfigInUse orders k8s-service's writes — used by a running pod first, then those not later than near by more
// than configLate, then by how far each is from near — keeps configInUseMax and says on each how far it is from near.
func rankConfigInUse(writes []interface{}, near time.Time) []interface{} {
	rows := make([]configWriteRow, 0, len(writes))
	for _, w := range writes {
		row, ok := w.(map[string]interface{})
		if !ok {
			continue
		}
		when, _ := row["when"].(string)
		at, err := time.Parse(time.RFC3339, when)
		if err != nil {
			continue
		}
		users, _ := row["used_by"].([]interface{})
		gap := near.Sub(at)
		rows = append(rows, configWriteRow{row: row, at: at, used: len(users) > 0, late: gap < -configLate, gap: gap})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.used != b.used {
			return a.used
		}
		if a.late != b.late {
			return !a.late
		}
		if a.gap.Abs() != b.gap.Abs() {
			return a.gap.Abs() < b.gap.Abs()
		}
		return a.at.After(b.at)
	})
	if len(rows) > configInUseMax {
		rows = rows[:configInUseMax]
	}
	kept := make([]interface{}, 0, len(rows))
	for _, r := range rows {
		row := make(map[string]interface{}, len(r.row)+1)
		for k, v := range r.row {
			row[k] = v
		}
		row["from_near_time"] = configGap(r.gap)
		kept = append(kept, row)
	}
	return kept
}

// configGap says how far a write is from near_time: "4m10s before", "1m0s after" or "at near_time".
func configGap(gap time.Duration) string {
	gap = gap.Round(time.Second)
	switch {
	case gap > 0:
		return gap.String() + " before"
	case gap < 0:
		return (-gap).String() + " after"
	}
	return "at near_time"
}

// addConfigInUse puts k8s-service's writes and their users in the answer, the nearest first, with what they mean.
func addConfigInUse(result, reply map[string]interface{}, near time.Time, nearGiven bool) {
	writes, _ := reply["config_in_use"].([]interface{})
	if len(writes) == 0 {
		return
	}
	kept := rankConfigInUse(writes, near)
	result["config_in_use"] = kept
	from := "the window's end"
	if nearGiven {
		from = "near_time"
	}
	note := fmt.Sprintf("config_in_use: %d of the %d ConfigMap and Secret writes of this window, those a running pod uses first, then the closest to %s (from_near_time; a write more than %s after it comes after the others). "+
		"keys are the data keys its last writer sets, never a value; earlier_writers are other managers that wrote it before. "+
		"A pod that mounts it as a volume reads a write within about a minute or two with no rollout, new pod or event; env and subPath read it only when the container starts again (pods_with_old_data). "+
		"A pod that reads it through the API is not counted as a user. Check the logs of the workloads in used_by around the write.",
		len(kept), len(writes), from, configLate)
	if why, _ := reply["config_users_not_read"].(string); why != "" {
		result["config_users_not_read"] = why
		note += " config_users_not_read says why used_by is null or incomplete: not known, not none."
	}
	result["config_in_use_note"] = note
}
