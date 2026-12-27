package k8s

import (
	"context"
	"fmt"
	"sync"
)

// GetGPUMetrics returns real-time GPU metrics from DCGM Exporter via Prometheus.
// Returns {available: false} if Prometheus is unavailable, so callers can gracefully degrade.
func (s *Service) GetGPUMetrics(ctx context.Context) (map[string]interface{}, error) {
	if !s.PrometheusAvailable(ctx) {
		return map[string]interface{}{
			"available": false,
			"gpus":      []interface{}{},
		}, nil
	}

	// Query all DCGM metrics in parallel using the shared Prometheus client
	type queryResult struct {
		name    string
		results []PrometheusQueryResult
		err     error
	}

	// dcgm-exporter 4.9.0 writes these under DCGM 4.7's names, utilization as a 0 to 1 ratio and memory in bytes: each
	// query reads the name before 4.9.0 and, where no series of it has the same labels, the new one in the old unit
	// (percent, MiB, °C), so an exporter of either version, or both, gives the same numbers.
	queries := []struct {
		name  string
		query string
	}{
		{"gpu_util", "DCGM_FI_DEV_GPU_UTIL or (DCGM_FI_DEV_GPU_UTIL_RATIO * 100)"},
		{"fb_used", "DCGM_FI_DEV_FB_USED or (DCGM_FI_DEV_FB_USED_BYTES / 1048576)"},
		{"fb_free", "DCGM_FI_DEV_FB_FREE or (DCGM_FI_DEV_FB_FREE_BYTES / 1048576)"},
		{"mem_temp", "DCGM_FI_DEV_MEMORY_TEMP or DCGM_FI_DEV_MEMORY_TEMP_CELSIUS"},
	}

	results := make([]queryResult, len(queries))
	var wg sync.WaitGroup

	for i, q := range queries {
		wg.Add(1)
		go func(idx int, name, query string) {
			defer wg.Done()
			res, err := s.PrometheusQuery(ctx, query)
			results[idx] = queryResult{name: name, results: res, err: err}
		}(i, q.name, q.query)
	}
	wg.Wait()

	// Build per-GPU metrics map keyed by UUID. A value is nil while no series gave it: not read is not 0.
	type gpuMetric struct {
		UUID              string
		Instance          string
		Profile           string
		GPU               string
		Hostname          string
		ModelName         string
		GPUUtil           *float64
		MemoryUsedMB      *float64
		MemoryFreeMB      *float64
		MemoryTemp        *float64
		ExportedPod       string
		ExportedNamespace string
	}

	gpuMap := make(map[string]*gpuMetric)

	getOrCreate := func(r PrometheusQueryResult) *gpuMetric {
		m := r.Metric
		if m == nil {
			return nil
		}
		uuid := dcgmLabel(m, "UUID", "uuid")
		if uuid == "" {
			uuid = dcgmLabel(m, "hostname", "Hostname") + "/" + dcgmLabel(m, "device")
		}
		// a MIG instance's series carry its GPU's UUID: the instance id tells them apart
		instance := dcgmLabel(m, "GPU_I_ID")
		key := uuid
		if instance != "" {
			key += "/" + instance
		}
		if g, ok := gpuMap[key]; ok {
			return g
		}
		g := &gpuMetric{UUID: uuid, Instance: instance, Profile: dcgmLabel(m, "GPU_I_PROFILE")}
		g.GPU = dcgmLabel(m, "gpu")
		g.Hostname = dcgmLabel(m, "hostname", "Hostname")
		g.ModelName = dcgmLabel(m, "modelName")
		// the GPU's pod: exported_pod where the scrape renamed the exporter's pod label for its own target label
		// (honor_labels false), else pod (honor_labels true, or a target without one)
		g.ExportedPod = dcgmLabel(m, "exported_pod", "pod")
		g.ExportedNamespace = dcgmLabel(m, "exported_namespace", "namespace")
		gpuMap[key] = g
		return g
	}

	// a query that failed (the store refused the caller, timed out) is the answer: zeros would read as "no GPUs"
	for _, qr := range results {
		if qr.err != nil {
			return nil, fmt.Errorf("GPU metric %s: %w", qr.name, qr.err)
		}
	}
	for _, qr := range results {
		for _, r := range qr.results {
			g := getOrCreate(r)
			if g == nil {
				continue
			}
			value := r.Value
			switch qr.name {
			case "gpu_util":
				g.GPUUtil = &value
			case "fb_used":
				g.MemoryUsedMB = &value
			case "fb_free":
				g.MemoryFreeMB = &value
			case "mem_temp":
				// dcgm-exporter 4.8.4 writes 0 for a GPU that reports no memory temperature (a T4), where 4.9.0 writes no series
				if value != 0 {
					g.MemoryTemp = &value
				}
			}
		}
	}

	// Calculate totals and build response: each is of the GPUs that have the value, as PromQL's avg() and a division of
	// two series are, and null with none. A GPU's memory takes both its series; one alone would read as 0 % or 100 %.
	gpus := make([]map[string]interface{}, 0, len(gpuMap))
	var totalUtil, totalMemUsed, totalMemFree float64
	utilCount, memCount := 0, 0
	physical, split := map[string]bool{}, map[string]bool{}
	for _, g := range gpuMap {
		if g.Instance != "" {
			split[g.UUID] = true
		}
	}

	for _, key := range sortedKeys(gpuMap) {
		g := gpuMap[key]
		physical[g.UUID] = true
		// dcgm-exporter -d g+i writes the whole GPU beside its instances: its memory is theirs again, so not added
		whole := g.Instance == "" && split[g.UUID]
		var memTotal, memPercent interface{}
		if g.MemoryUsedMB != nil && g.MemoryFreeMB != nil {
			total := *g.MemoryUsedMB + *g.MemoryFreeMB
			memTotal = total
			if total > 0 {
				memPercent = (*g.MemoryUsedMB / total) * 100
			}
			if !whole {
				totalMemUsed += *g.MemoryUsedMB
				totalMemFree += *g.MemoryFreeMB
				memCount++
			}
		}
		if g.GPUUtil != nil {
			totalUtil += *g.GPUUtil
			utilCount++
		}

		row := map[string]interface{}{
			"uuid":                g.UUID,
			"gpu":                 g.GPU,
			"hostname":            g.Hostname,
			"model_name":          g.ModelName,
			"gpu_util":            numberOrNull(g.GPUUtil),
			"memory_used_mb":      numberOrNull(g.MemoryUsedMB),
			"memory_free_mb":      numberOrNull(g.MemoryFreeMB),
			"memory_total_mb":     memTotal,
			"memory_util_percent": memPercent,
			"memory_temp":         numberOrNull(g.MemoryTemp),
			"exported_pod":        g.ExportedPod,
			"exported_namespace":  g.ExportedNamespace,
		}
		if g.Instance != "" {
			row["mig_instance_id"], row["mig_profile"] = g.Instance, g.Profile
		}
		gpus = append(gpus, row)
	}

	var avgUtil, avgMemUtil, memUsed, memFree, memTotal interface{}
	if utilCount > 0 {
		avgUtil = totalUtil / float64(utilCount)
	}
	if memCount > 0 {
		memUsed, memFree, memTotal = totalMemUsed, totalMemFree, totalMemUsed+totalMemFree
		if total := totalMemUsed + totalMemFree; total > 0 {
			avgMemUtil = (totalMemUsed / total) * 100
		}
	}

	out := map[string]interface{}{
		"available":            true,
		"gpu_count":            len(physical), // physical GPUs; a MIG instance is its own row
		"avg_gpu_util":         avgUtil,
		"avg_memory_util":      avgMemUtil,
		"total_memory_used_mb": memUsed,
		"total_memory_free_mb": memFree,
		"total_memory_mb":      memTotal,
		"gpus":                 gpus,
	}
	if why := s.PrometheusSharedWarning(ctx); why != "" {
		out["warnings"] = []string{why}
	}
	return out, nil
}

// numberOrNull is a value a series gave, or nil for JSON's null.
func numberOrNull(v *float64) interface{} {
	if v == nil {
		return nil
	}
	return *v
}

// dcgmLabel is the first of names a DCGM series carries: dcgm-exporter writes UUID (uuid with
// --use-old-namespace) and, since 4.6.0, hostname where it wrote Hostname.
func dcgmLabel(m map[string]interface{}, names ...string) string {
	for _, n := range names {
		if v, _ := m[n].(string); v != "" {
			return v
		}
	}
	return ""
}

// placeholder to keep fmt imported (used in prometheus.go via Sscanf)
var _ = fmt.Sprintf
