package k8s

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// What a change of a container's resources did, in the changes view with with_limit_effect (ai.changeLimitEffect): a rollout
// row whose changed fields hold a container's resources (limits or requests) gets limit_effect, read from the cluster's
// Prometheus as the user after the rollout: the new ReplicaSet's pods' CPU throttling, the highest working set against the
// memory limit and the restarts of containers last ended by OOMKilled, and the same of the ReplicaSet before it over a window
// of the same length that ended at the rollout. The metric names are those of the narrowing's checks (anomaly/checks.go).
// Only the newest limitEffectRows such rows are read, their queries side by side, each within limitEffectQueryWait and all
// within limitEffectWait; what cannot be read is said in limit_effect_not_read, which is not a zero.

const (
	limitEffectRows      = 3
	limitEffectQueryWait = 2 * time.Second
	limitEffectWait      = 3 * time.Second
	// limitEffectMinWindow: a rollout younger than this has no window to read.
	limitEffectMinWindow = time.Minute
	limitEffectMaxWindow = 6 * time.Hour
)

// limitRef is what a rollout row keeps for the read: the ReplicaSets of its revision and of the one before it.
type limitRef struct {
	set, previous string
	// containers are those whose resources changed: only they are measured, so a sidecar's numbers do not mix in
	containers []string
}

// LimitEffect is what the pods of a resource change measured after it, against the pods before it.
type LimitEffect struct {
	// Window is the length of each of the two windows: After is from the rollout, Before ends at it.
	Window string       `json:"window"`
	After  LimitMeasure `json:"after"`
	Before LimitMeasure `json:"before"`
}

// LimitMeasure is one ReplicaSet's pods over a window; a value the store holds nothing for is left out.
type LimitMeasure struct {
	ReplicaSet string `json:"replica_set"`
	Read       string `json:"read"`
	// CPUThrottled is throttled CPU periods over all periods; MemoryOfLimit the highest working set over its container's
	// memory limit; OOMKilled the restarts of the containers whose last end was OOMKilled.
	CPUThrottled  *float64 `json:"cpu_throttled,omitempty"`
	MemoryOfLimit *float64 `json:"memory_peak_of_limit,omitempty"`
	OOMKilled     *float64 `json:"oom_killed,omitempty"`
}

// resourceContainers are the containers, init ones too, whose resources are among the fields that differ; an init
// container's metrics carry its name without the "init:" the changes view puts in front.
func resourceContainers(changed []FieldChange) []string {
	var out []string
	for _, c := range changed {
		if name := strings.TrimPrefix(c.Container, "init:"); c.Container != "" && c.Field == "resources" && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

// generatedNameBase is the longest base the API server keeps before the 5 letters it adds to a generated name (63 in all).
const generatedNameBase = 58

// podNameBase is what the names of a ReplicaSet's pods start with: the ReplicaSet's name and a dash, cut to what the API
// server keeps of a long generateName (two ReplicaSets whose names share these bytes cannot be told apart by it).
func podNameBase(set string) string {
	base := set + "-"
	if len(base) > generatedNameBase {
		base = base[:generatedNameBase]
	}
	return base
}

// limitQueries are the three queries of the changed containers of the pods of one ReplicaSet over the d before the time
// they are asked at. The memory limit is read as the highest in that window, so the pods of a ReplicaSet already gone (a
// Recreate rollout, or a ReplicaSet replaced again) still have their limit; the OOMKilled count is 0, not empty, where the
// pods have restart series and none ended by OOMKilled.
func limitQueries(namespace, set string, containers []string, d time.Duration) [3]string {
	names := make([]string, len(containers))
	for i, c := range containers {
		names[i] = strings.ReplaceAll(c, ".", "[.]")
	}
	pods := `namespace="` + namespace + `",pod=~"` + strings.ReplaceAll(podNameBase(set), ".", "[.]") + `[a-z0-9]+",container=~"` + strings.Join(names, "|") + `"`
	r := fmt.Sprintf("%ds", int(d.Seconds()))
	// kube-state-metrics names an init container's series (a sidecar's too) apart; a container has one of the two
	state := func(fn, metric, more string) string {
		return `(` + fn + `(kube_pod_container_` + metric + `{` + pods + more + `}[` + r + `]) or ` +
			fn + `(kube_pod_init_container_` + metric + `{` + pods + more + `}[` + r + `]))`
	}
	restarts := state("increase", "status_restarts_total", "")
	return [3]string{
		`sum(increase(container_cpu_cfs_throttled_periods_total{` + pods + `}[` + r + `])) / ` +
			`sum(increase(container_cpu_cfs_periods_total{` + pods + `}[` + r + `]) > 0)`,
		`max(max by (pod, container) (max_over_time(container_memory_working_set_bytes{` + pods + `}[` + r + `])) / ` +
			`max by (pod, container) (` + state("max_over_time", "resource_limits", `,resource="memory"`) + ` > 0))`,
		`(sum(` + restarts + ` * on (namespace, pod, container) group_left ` +
			`max by (namespace, pod, container) (` + state("max_over_time", "status_last_terminated_reason", `,reason="OOMKilled"`) + `))) ` +
			`or (sum(` + restarts + `) * 0)`,
	}
}

// markLimitEffects gives the newest limitEffectRows rollout rows of res that changed a container's resources their
// limit_effect, or why it could not be read; older such rows say that only the newest are read.
func (s *Service) markLimitEffects(ctx context.Context, res *TimelineChangesResult, until time.Time) {
	end := until
	if now := time.Now(); now.Before(end) {
		end = now
	}
	var rows []int
	for i := range res.Changes {
		switch ref := res.Changes[i].limit; {
		case ref == nil:
		case ref.set == "" || ref.previous == "":
			// a StatefulSet's or DaemonSet's revisions do not name the pods of each, so nothing can be measured by revision
			res.Changes[i].LimitEffectNotRead = "the pods of one revision of a StatefulSet or DaemonSet are not told apart from another's, so nothing is measured"
		case podNameBase(ref.set) == podNameBase(ref.previous):
			// the API server cut both names to the same start, so one query would read the pods of both revisions
			res.Changes[i].LimitEffectNotRead = "the ReplicaSet names are cut to the same start in their pods' names, so the pods of the revision are not told apart from the one before's"
		default:
			rows = append(rows, i)
		}
	}
	if len(rows) == 0 {
		return
	}
	for _, i := range rows[min(len(rows), limitEffectRows):] {
		res.Changes[i].LimitEffectNotRead = fmt.Sprintf("only the newest %d resource changes are measured", limitEffectRows)
	}
	rows = rows[:min(len(rows), limitEffectRows)]
	if scope := scopeFromCtx(ctx); len(scope) > 0 && !PrometheusNamespaceScopedOn() {
		// as the Prometheus routes and prometheus_query refuse such a grant: the cluster's Prometheus covers the whole cluster
		for _, i := range rows {
			res.Changes[i].LimitEffectNotRead = "the cluster's Prometheus covers the whole cluster; your grant on this cluster is limited to namespaces"
		}
		return
	}
	if !PrometheusFeatureEnabled() || s.getPromSource(ctx) == nil {
		for _, i := range rows {
			res.Changes[i].LimitEffectNotRead = "no Prometheus is set or found for this cluster"
		}
		return
	}
	run, cancel := context.WithTimeout(ctx, limitEffectWait)
	defer cancel()
	var wg sync.WaitGroup
	for _, i := range rows {
		wg.Add(1)
		go func(ch *TimelineChange) {
			defer wg.Done()
			s.measureLimitEffect(run, ch, end)
		}(&res.Changes[i])
	}
	wg.Wait()
}

// measureLimitEffect reads the six queries of one rollout row side by side.
func (s *Service) measureLimitEffect(ctx context.Context, ch *TimelineChange, end time.Time) {
	d := end.Sub(ch.at).Truncate(time.Second)
	if d < limitEffectMinWindow {
		ch.LimitEffectNotRead = "the rollout is under a minute old in this window, so there is nothing to measure yet"
		return
	}
	if d > limitEffectMaxWindow {
		d = limitEffectMaxWindow
	}
	got := LimitEffect{Window: d.String(),
		After:  LimitMeasure{ReplicaSet: ch.limit.set, Read: ch.at.UTC().Format(time.RFC3339) + " to " + ch.at.Add(d).UTC().Format(time.RFC3339)},
		Before: LimitMeasure{ReplicaSet: ch.limit.previous, Read: ch.at.Add(-d).UTC().Format(time.RFC3339) + " to " + ch.at.UTC().Format(time.RFC3339)}}
	type read struct {
		into    **float64
		query   string
		at      time.Time
		failure error
	}
	var reads []*read
	for _, m := range []struct {
		measure *LimitMeasure
		set     string
		at      time.Time
	}{{&got.After, ch.limit.set, ch.at.Add(d)}, {&got.Before, ch.limit.previous, ch.at}} {
		q := limitQueries(ch.Namespace, m.set, ch.limit.containers, d)
		reads = append(reads, &read{&m.measure.CPUThrottled, q[0], m.at, nil}, &read{&m.measure.MemoryOfLimit, q[1], m.at, nil}, &read{&m.measure.OOMKilled, q[2], m.at, nil})
	}
	var wg sync.WaitGroup
	for _, r := range reads {
		wg.Add(1)
		go func(r *read) {
			defer wg.Done()
			one, cancel := context.WithTimeout(ctx, limitEffectQueryWait)
			defer cancel()
			rows, err := s.PrometheusQueryAt(one, r.query, r.at)
			if err != nil {
				r.failure = err
				return
			}
			if len(rows) > 0 {
				v := rows[0].Value
				*r.into = &v
			}
		}(r)
	}
	wg.Wait()
	for _, r := range reads {
		if r.failure != nil {
			ch.LimitEffectNotRead = "the Prometheus read failed: " + response.Public(r.failure)
			return
		}
	}
	empty := true
	for _, r := range reads {
		empty = empty && *r.into == nil
	}
	if empty {
		ch.LimitEffectNotRead = "Prometheus holds no series for these pods' containers (no cAdvisor or kube-state-metrics, or the pods were not scraped)"
		return
	}
	ch.LimitEffect = &got
}
