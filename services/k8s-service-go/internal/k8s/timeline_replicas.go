package k8s

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strconv"
	"time"
)

// The changes view's replica counts over the window, with ai.quietChanges: a Deployment or StatefulSet scaled to 0 and
// back keeps only its last count, and the events that said each scale live about an hour, so the counts come from
// kube-state-metrics in the cluster's Prometheus — one range query per read, in a named namespace only, as the user, of
// the lowest desired count in each step, so a dip shorter than a step still shows. No list goes to the cluster.

const (
	replicaHistorySource = "replica_history"
	// replicaHistoryPoints is about how many steps a window is read in; a step is never under replicaHistoryMinStep, two
	// scrapes of the common 15 s interval.
	replicaHistoryPoints  = 120
	replicaHistoryMinStep = 30 * time.Second
	// replicaHistoryRowsMax is how many count changes of one workload are listed, the newest; all are counted.
	replicaHistoryRowsMax = 6
)

// replicaHistoryStep is the step a window is read at.
func replicaHistoryStep(since, until time.Time) time.Duration {
	step := time.Duration(math.Ceil(float64(until.Sub(since))/replicaHistoryPoints/float64(time.Second)) * float64(time.Second))
	return max(step, replicaHistoryMinStep)
}

// replicaHistoryQuery is the lowest desired count of each Deployment and StatefulSet of namespace in each step.
func replicaHistoryQuery(namespace string, step time.Duration) string {
	ns, r := strconv.Quote(namespace), strconv.Itoa(int(step/time.Second))+"s"
	return fmt.Sprintf("min_over_time(kube_deployment_spec_replicas{namespace=%s}[%s]) or min_over_time(kube_statefulset_replicas{namespace=%s}[%s])", ns, r, ns, r)
}

// replicaHistoryChanges writes each change of a Deployment's or StatefulSet's desired count in the window, from one count
// to the next, at the step where the new count was first read. Without a namespace, outside a limited grant's
// namespaces or without a Prometheus it reads nothing and summary says why, which is not a zero.
func (s *Service) replicaHistoryChanges(ctx context.Context, namespace string, sink *changeSink) {
	switch scope := scopeFromCtx(ctx); {
	case namespace == "":
		sink.skip(replicaHistorySource, "read in a named namespace only")
		return
	case len(scope) > 0 && !containsString(scope, namespace):
		sink.skip(replicaHistorySource, "the namespace is outside the grant")
		return
	case !PrometheusFeatureEnabled() || s.getPromSource(ctx) == nil:
		sink.note(replicaHistorySource, "no Prometheus is set or found for this cluster, so the replica counts before each workload's last scale are not known")
		return
	}
	step := replicaHistoryStep(sink.since, sink.until)
	series, err := s.PrometheusQueryRange(ctx, replicaHistoryQuery(namespace, step), sink.since, sink.until, int(step/time.Second))
	if err != nil {
		sink.failed(replicaHistorySource, fmt.Errorf("kube-state-metrics replica counts: %w", err))
		return
	}
	if len(series) == 0 {
		sink.note(replicaHistorySource, "Prometheus holds no kube_deployment_spec_replicas or kube_statefulset_replicas for this namespace in the window: no Deployment or StatefulSet, or no kube-state-metrics")
		return
	}
	for _, ser := range series {
		replicaChangesOf(ser, namespace, step, sink)
	}
}

// replicaChangesOf writes one workload's count changes, the newest replicaHistoryRowsMax of them, and counts them all.
func replicaChangesOf(ser PrometheusRangeSeries, namespace string, step time.Duration, sink *changeSink) {
	kind, name := "Deployment", fmt.Sprint(ser.Metric["deployment"])
	if _, ok := ser.Metric["deployment"]; !ok {
		kind, name = "StatefulSet", fmt.Sprint(ser.Metric["statefulset"])
		if _, ok := ser.Metric["statefulset"]; !ok {
			return
		}
	}
	points := append([]PrometheusRangePoint(nil), ser.Points...)
	sort.Slice(points, func(i, j int) bool { return points[i].T < points[j].T })
	var rows []TimelineChange
	for i := 1; i < len(points); i++ {
		from, to := int(points[i-1].V), int(points[i].V)
		if from == to {
			continue
		}
		at := time.Unix(int64(points[i].T), 0).UTC()
		rows = append(rows, TimelineChange{
			at: at, Kind: kind, Name: name, Namespace: namespace, What: "replicas", From: from, To: to, By: "kube-state-metrics",
			Note: fmt.Sprintf("the lowest desired count in each %s step: it changed after %s", step, time.Unix(int64(points[i-1].T), 0).UTC().Format(time.RFC3339)),
		})
	}
	total := len(rows)
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].at.After(rows[j].at) })
	if len(rows) > replicaHistoryRowsMax {
		rows = rows[:replicaHistoryRowsMax]
		rows[len(rows)-1].addNote(fmt.Sprintf("%d count changes of this workload in the window; the newest %d are listed", total, replicaHistoryRowsMax))
	}
	sink.addOf(replicaHistorySource, rows, total)
}
