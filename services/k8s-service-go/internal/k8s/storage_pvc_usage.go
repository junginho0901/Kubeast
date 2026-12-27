package k8s

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// PVCUsage is the kubelet's view of a mounted volume, read from Prometheus
// (kubelet_volume_stats_*): how full it is and, from the 6-hour trend, in
// how many days it fills up. Absent when the CSI driver reports no volume
// stats or Prometheus does not scrape the kubelet.
type PVCUsage struct {
	UsedBytes     int64    `json:"used_bytes"`
	CapacityBytes int64    `json:"capacity_bytes"`
	Percent       float64  `json:"percent"`
	FillsInDays   *float64 `json:"fills_in_days,omitempty"`
	Source        string   `json:"source"`
}

// GetAllPVCsWithUsage is GetAllPVCs with a "usage" field on every claim
// (null when unknown).
func (s *Service) GetAllPVCsWithUsage(ctx context.Context) ([]map[string]interface{}, error) {
	items, err := s.GetAllPVCs(ctx)
	if err != nil {
		return nil, err
	}
	s.addPVCUsage(ctx, items)
	return items, nil
}

// GetPVCsWithUsage is GetPVCs with a "usage" field on every claim.
func (s *Service) GetPVCsWithUsage(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	items, err := s.GetPVCs(ctx, namespace)
	if err != nil {
		return nil, err
	}
	s.addPVCUsage(ctx, items)
	return items, nil
}

// Why the usage was not read; "" when it was, or when there are no stats to read.
const (
	usageOff     = "off"     // no Prometheus is set up or found for the cluster
	usageBlocked = "blocked" // the store is not read for this person (cluster.ErrSharedStoreNoValue)
	usageRefused = "refused" // the cluster refuses this person the Prometheus Service
	usageFailed  = "failed"
)

func unreadUsage(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, cluster.ErrSharedStoreNoValue):
		return usageBlocked
	case apierrors.IsForbidden(err):
		return usageRefused
	}
	return usageFailed
}

// pvcUsage returns the usage of every claim Prometheus knows, keyed
// "namespace/name"; nil when Prometheus is off, unreachable or has no stats.
// unread says why it was not read, and trendUnread that the growth trend alone
// was not (so no claim says when it fills); the screen says both.
func (s *Service) pvcUsage(ctx context.Context) (usage map[string]PVCUsage, unread string, trendUnread bool) {
	if !s.PrometheusAvailable(ctx) {
		return nil, usageOff, false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	used, err := s.PrometheusQuery(ctx, `max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_used_bytes)`)
	if err != nil || len(used) == 0 {
		return nil, unreadUsage(err), false
	}
	capacity, err := s.PrometheusQuery(ctx, `max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes)`)
	if err != nil {
		return nil, unreadUsage(err), false
	}
	trend, trendErr := s.PrometheusQuery(ctx, `max by (namespace, persistentvolumeclaim) (deriv(kubelet_volume_stats_available_bytes[6h]))`)
	return pvcUsageFromSeries(used, capacity, trend), "", trendErr != nil
}

func pvcUsageFromSeries(used, capacity, trend []PrometheusQueryResult) map[string]PVCUsage {
	key := func(r PrometheusQueryResult) string {
		return fmt.Sprint(r.Metric["namespace"]) + "/" + fmt.Sprint(r.Metric["persistentvolumeclaim"])
	}
	out := map[string]PVCUsage{}
	for _, r := range used {
		out[key(r)] = PVCUsage{UsedBytes: int64(r.Value), Source: sourcePrometheus}
	}
	for _, r := range capacity {
		u, ok := out[key(r)]
		if !ok || r.Value <= 0 {
			continue
		}
		u.CapacityBytes = int64(r.Value)
		u.Percent = math.Round(float64(u.UsedBytes)/r.Value*1000) / 10
		out[key(r)] = u
	}
	for _, r := range trend {
		u, ok := out[key(r)]
		if !ok || u.CapacityBytes == 0 || r.Value >= 0 {
			continue
		}
		days := math.Round(float64(u.CapacityBytes-u.UsedBytes)/-r.Value/86400*10) / 10
		u.FillsInDays = &days
		out[key(r)] = u
	}
	for k, u := range out {
		if u.CapacityBytes == 0 {
			delete(out, k)
		}
	}
	return out
}

// addPVCUsage puts "usage" on every claim, and where it was not read "usage_blocked" (the store is not read for this
// person) or "usage_unread" (off, refused or failed), "usage_trend_unread" on usage without its trend, and
// "usage_store_warning" on usage of a store that may hold other clusters' claims.
func (s *Service) addPVCUsage(ctx context.Context, items []map[string]interface{}) {
	usage, unread, trendUnread := s.pvcUsage(ctx)
	attachPVCUsage(items, usage)
	if len(usage) > 0 {
		if why := s.PrometheusSharedWarning(ctx); why != "" {
			for _, it := range items {
				if it["usage"] != nil {
					it["usage_store_warning"] = why
				}
			}
		}
	}
	for _, it := range items {
		switch unread {
		case usageBlocked:
			it["usage_blocked"] = true
		case usageOff, usageRefused, usageFailed:
			it["usage_unread"] = unread
		}
		if trendUnread && it["usage"] != nil {
			it["usage_trend_unread"] = true
		}
	}
}

func attachPVCUsage(items []map[string]interface{}, usage map[string]PVCUsage) {
	for _, it := range items {
		if u, ok := usage[mapStr(it, "namespace")+"/"+mapStr(it, "name")]; ok {
			it["usage"] = u
		} else {
			it["usage"] = nil
		}
	}
}
