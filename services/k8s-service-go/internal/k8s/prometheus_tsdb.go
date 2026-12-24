package k8s

// The store's own account of what makes it heavy: the series each metric name holds, the values each label name
// takes, and the memory each label name costs (Prometheus's /api/v1/status/tsdb, which VictoriaMetrics answers in the
// same shape). It is a reading of the whole store, so it is given only where the store is this cluster's alone: a
// store shared with other clusters (narrowed to this one by a label) would show the others' metric names, and is not
// read. The permission is checked before the kept answer; an external store's answer is kept for everyone who passes,
// a Service's (read through the API server as the person) for that identity alone, five minutes either way.

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
)

const (
	tsdbTop = 10
	tsdbTTL = 5 * time.Minute
	// tsdbKeptMax is how many answers are kept; past it a new one is read each time until the old expire.
	tsdbKeptMax = 1000
)

// PromCount is a name or a value with its count (series, values or bytes, by the list it is in).
type PromCount struct {
	Name  string `json:"name"`
	Value uint64 `json:"value"`
}

// PromTSDBStatus is the heaviest names of the store, each list at most ten long.
type PromTSDBStatus struct {
	// Series and LabelPairs are left out when the store names no total: unknown, not zero
	Series            *uint64     `json:"series,omitempty"`
	LabelPairs        *uint64     `json:"label_pairs,omitempty"`
	SeriesByMetric    []PromCount `json:"series_by_metric"`
	ValuesByLabel     []PromCount `json:"values_by_label"`
	MemoryByLabelName []PromCount `json:"memory_by_label"`
	ReadAt            time.Time   `json:"read_at"`
	// Partial: the store made the numbers from part of its data (VictoriaMetrics' cluster says isPartial)
	Partial bool `json:"partial,omitempty"`
}

type tsdbEntry struct {
	at     time.Time
	status *PromTSDBStatus
}

var (
	tsdbMu    sync.Mutex
	tsdbKept  = map[string]tsdbEntry{}
	tsdbClock = time.Now
	tsdbReads flight.Group[*PromTSDBStatus]
)

func tsdbList(raw []struct {
	Name  string `json:"name"`
	Value uint64 `json:"value"`
}) []PromCount {
	out := make([]PromCount, 0, min(len(raw), tsdbTop))
	for _, r := range raw {
		if len(out) == tsdbTop {
			break
		}
		out = append(out, PromCount{Name: r.Name, Value: r.Value})
	}
	return out
}

// PrometheusTSDBStatus reads the store's heaviest names. shared is true (and nothing is read) when the store holds
// other clusters' series too; a nil status without shared means the cluster has no store.
func (s *Service) PrometheusTSDBStatus(ctx context.Context) (status *PromTSDBStatus, shared bool, err error) {
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, false, nil
	}
	// a Service read although its registration names a cluster value or a tenant may hold other clusters' series too
	if src.unapplied || (src.ext != nil && src.ext.labelValue != "") {
		return nil, true, nil
	}
	// the refusal and the permission come before the kept answer: a store that has become shared gives no earlier
	// cardinality, and a person who may not read the store gets none another read
	if err := promExternalRead(ctx, src); err != nil {
		return nil, false, err
	}
	const path = "/api/v1/status/tsdb"
	// one key for the kept answer and for the wait: it says who asks where the API server does (an identity of its own
	// for a Service), and the store's address, so a cluster whose default store changed is not told the old one's numbers
	key := promCacheKey(ctx, src, path) + "|at:" + src.address()
	if status := keptTSDB(key); status != nil {
		return status, false, nil
	}
	// those who come while one reads wait for its answer
	status, _, err = tsdbReads.Do(ctx, key, func(ctx context.Context) (*PromTSDBStatus, error) {
		if status := keptTSDB(key); status != nil {
			return status, nil
		}
		return s.readTSDB(ctx, src, key)
	})
	return status, false, err
}

func keptTSDB(key string) *PromTSDBStatus {
	tsdbMu.Lock()
	defer tsdbMu.Unlock()
	if e, ok := tsdbKept[key]; ok && tsdbClock().Sub(e.at) < tsdbTTL {
		return e.status
	}
	return nil
}

// readTSDB reads the store's heaviest names and keeps them under key.
func (s *Service) readTSDB(ctx context.Context, src *promSource, key string) (*PromTSDBStatus, error) {
	ctx, warnings := WithPartialNote(ctx)
	data, err := s.promGetData(ctx, src, fmt.Sprintf("/api/v1/status/tsdb?limit=%d", tsdbTop))
	if err != nil {
		return nil, err
	}
	type counts = []struct {
		Name  string `json:"name"`
		Value uint64 `json:"value"`
	}
	var reply struct {
		HeadStats struct {
			NumSeries     *uint64 `json:"numSeries"`
			NumLabelPairs *uint64 `json:"numLabelPairs"`
		} `json:"headStats"`
		// VictoriaMetrics names the two totals here
		TotalSeries                *uint64 `json:"totalSeries"`
		TotalLabelValuePairs       *uint64 `json:"totalLabelValuePairs"`
		SeriesCountByMetricName    counts  `json:"seriesCountByMetricName"`
		LabelValueCountByLabelName counts  `json:"labelValueCountByLabelName"`
		MemoryInBytesByLabelName   counts  `json:"memoryInBytesByLabelName"`
	}
	if err := json.Unmarshal(data, &reply); err != nil {
		return nil, fmt.Errorf("%w: tsdb status: %v", ErrPrometheusUpstream, err)
	}
	status := &PromTSDBStatus{
		Series: cmp.Or(reply.HeadStats.NumSeries, reply.TotalSeries), LabelPairs: cmp.Or(reply.HeadStats.NumLabelPairs, reply.TotalLabelValuePairs),
		SeriesByMetric: tsdbList(reply.SeriesCountByMetricName), ValuesByLabel: tsdbList(reply.LabelValueCountByLabelName),
		MemoryByLabelName: tsdbList(reply.MemoryInBytesByLabelName), ReadAt: tsdbClock().UTC(),
		Partial: warnings() != nil,
	}
	// numbers of a part are not kept: the next press reads the store again
	if status.Partial {
		return status, nil
	}
	tsdbMu.Lock()
	for k, e := range tsdbKept {
		if tsdbClock().Sub(e.at) >= tsdbTTL {
			delete(tsdbKept, k)
		}
	}
	if len(tsdbKept) < tsdbKeptMax {
		tsdbKept[key] = tsdbEntry{at: tsdbClock(), status: status}
	}
	tsdbMu.Unlock()
	return status, nil
}
