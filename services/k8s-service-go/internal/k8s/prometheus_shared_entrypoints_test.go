package k8s

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Every way a store is read (the console's routes, the query pool, the AI tools and the Check window all end in one of
// these) sends nothing to a store shared with another cluster when this cluster has no value in it.
func TestEveryMetricsReadRefusesASharedStoreWithoutAValue(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	store := &seenQueries{}
	t.Setenv("PROMETHEUS_URL", store.server(t).URL)
	s := newTestService(t, sharedClusters("c1", ""))
	ctx := cluster.WithID(context.Background(), "c2")
	now := time.Now()
	hour := now.Add(-time.Hour)

	reads := map[string]func() error{
		"query":       func() error { _, err := s.PrometheusQuery(ctx, "up"); return err },
		"query at":    func() error { _, err := s.PrometheusQueryAt(ctx, "up", now); return err },
		"query milli": func() error { _, err := s.PrometheusQueryAtMilli(ctx, "up", now); return err },
		"query raw":   func() error { _, err := s.PrometheusQueryRaw(ctx, "up"); return err },
		"range":       func() error { _, err := s.PrometheusQueryRange(ctx, "up", hour, now, 60); return err },
		"range stats": func() error { _, _, err := s.PrometheusQueryRangeStats(ctx, "up", hour, now, 60); return err },
		"range cut":   func() error { _, err := s.PrometheusQueryRangeCut(ctx, "up", hour, now, 60, 10); return err },
		"instant cut": func() error { _, err := s.PrometheusInstantCut(ctx, "up", now, true, 10); return err },
		"exemplars":   func() error { _, err := s.PrometheusQueryExemplars(ctx, "up", hour, now); return err },
		"metric names": func() error {
			_, _, err := s.PrometheusMetricNames(ctx, "", 10)
			return err
		},
		"labels":         func() error { _, err := s.PrometheusLabels(ctx, "job", "", time.Hour, 10); return err },
		"labels between": func() error { _, err := s.PrometheusLabelsBetween(ctx, "job", "", hour, now, 10); return err },
		"rules":          func() error { _, _, err := s.PrometheusRules(ctx, "", ""); return err },
		"targets":        func() error { _, _, err := s.PrometheusTargets(ctx); return err },
	}
	for name, read := range reads {
		if err := read(); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("%s: %v, want the shared-store refusal", name, err)
		}
	}
	if _, _, err := s.PrometheusTSDBStatus(ctx); err != nil && !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("tsdb status: %v", err)
	}
	if got := store.all(); len(got) != 0 {
		t.Errorf("the store was asked %q", got)
	}
}
