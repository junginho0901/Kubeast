package anomaly

import "time"

// EndedGone is the ended_because of a finding about a pod the pod list no longer holds (k8s.EndedGone).
const EndedGone = "gone"

// endedGrace is how recent a pod's last record may be for the pod to be taken as made after the list was read.
const endedGrace = time.Minute

// KeepListed makes ps keep the name of every pod it reads, for MarkGone; call it before the pods are read.
func (ps *Pods) KeepListed() { ps.listed = map[string]bool{} }

// hasEnded reports whether a finding says ended_because: such a finding goes after the rest even without an Onset.
func hasEnded(found []Finding) bool {
	for _, f := range found {
		if f.EndedBecause != "" {
			return true
		}
	}
	return false
}

// MarkGone says ended_because gone, background stopped, on the restarts and crash_reasons findings whose pods are all
// not among the pods read and whose last record (the newest Warning event time of the pod's issue row, which a pod
// that is gone keeps for an hour) is before now less a minute. A pod with no record, or a finding whose pod list was
// not kept, is left as it is. Call it with the pods read without error.
func MarkGone(results []CheckResult, pods *Pods, rows []IssueRow, now time.Time) {
	if pods == nil || pods.listed == nil {
		return
	}
	last := map[string]time.Time{}
	for _, row := range rows {
		if row.Kind != "Pod" {
			continue
		}
		if at, err := time.Parse(time.RFC3339, row.LastSeen); err == nil && at.After(last[row.Name]) {
			last[row.Name] = at
		}
	}
	gone := func(pod string) bool {
		at, ok := last[pod]
		return ok && !pods.listed[pod] && at.Before(now.Add(-endedGrace))
	}
	for i := range results {
		if results[i].Check != CheckRestarts && results[i].Check != CheckCrashReasons {
			continue
		}
		for j := range results[i].Findings {
			f := &results[i].Findings[j]
			names := f.pods
			if pod, ok := targetPod(f.Target); ok && results[i].Check == CheckRestarts {
				names = []string{pod}
			}
			if len(names) == 0 {
				continue
			}
			all := true
			for _, pod := range names {
				all = all && gone(pod)
			}
			if all {
				f.EndedBecause, f.Background, f.given = EndedGone, BackgroundStopped, BackgroundStopped
			}
		}
	}
}
