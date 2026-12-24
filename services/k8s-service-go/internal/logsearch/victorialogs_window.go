package logsearch

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// WindowRequest is the narrowing's read of a namespace's (or workload's) log lines over a window and the one before:
// Now and Before are [start, end) each.
type WindowRequest struct {
	Cluster      string
	Namespace    string
	WorkloadKind string
	WorkloadName string
	Now, Before  [2]time.Time
	// ErrorPattern is the regular expression an error line matches (anomaly.ErrorLinePattern).
	ErrorPattern string
}

// ShapeCount is one error line shape and how many lines had it in each window.
type ShapeCount struct {
	Shape     string
	Now, Prev int64
	First     time.Time
}

// windowTime writes a window's bound as LogsQL reads it.
func windowTime(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// ifWindow is the LogsQL of one counted window: "if (_time:[from, to))".
func ifWindow(w [2]time.Time) string {
	return "if (_time:[" + windowTime(w[0]) + ", " + windowTime(w[1]) + "))"
}

// windowRows runs the selection of w with tail on both windows' range and reads its rows.
func (s *Searcher) windowRows(ctx context.Context, w WindowRequest, tail func(sel string) string) ([]map[string]string, string, error) {
	store, value, err := s.readStore(ctx, w.Cluster)
	if err != nil {
		return nil, "", err
	}
	if store.Kind != cluster.LogStoreKindVictoriaLogs {
		return nil, "", ErrNotServed
	}
	sel := s.cfgOf(store).Selection(Request{Namespace: w.Namespace, WorkloadKind: w.WorkloadKind, WorkloadName: w.WorkloadName}, value)
	query := tail(sel.LogsQL())
	eff := vlEffective(sel.Stream, query)
	rows, err := s.vlOf(store).rows(ctx, store, query, sel.Stream, w.Before[0], w.Now[1])
	return rows, eff, err
}

func errorFilter(w WindowRequest) string {
	p := w.ErrorPattern
	if p == "" {
		p = anomaly.ErrorLinePattern
	}
	return "_msg:~" + strconv.Quote(p)
}

// WindowTotals counts every line of the window and of the one before.
func (s *Searcher) WindowTotals(ctx context.Context, w WindowRequest) (now, prev int64, effective string, err error) {
	rows, eff, err := s.windowRows(ctx, w, func(sel string) string {
		return sel + " | stats count() " + ifWindow(w.Before) + " prev, count() " + ifWindow(w.Now) + " now"
	})
	if err != nil {
		return 0, 0, eff, err
	}
	for _, f := range rows {
		n, _ := strconv.ParseInt(f["now"], 10, 64)
		p, _ := strconv.ParseInt(f["prev"], 10, 64)
		now += n
		prev += p
	}
	return now, prev, eff, nil
}

// WindowShapes groups the error lines by their shape (digits collapsed) with their counts in both windows.
func (s *Searcher) WindowShapes(ctx context.Context, w WindowRequest) ([]ShapeCount, string, error) {
	rows, eff, err := s.windowRows(ctx, w, func(sel string) string {
		return sel + " " + errorFilter(w) + " | collapse_nums prettify | stats by (_msg) count() " + ifWindow(w.Now) + " now, count() " +
			ifWindow(w.Before) + " prev, min(_time) " + ifWindow(w.Now) + " first | filter now:>0 | sort by (now desc) | limit 200"
	})
	if err != nil {
		return nil, eff, err
	}
	out := make([]ShapeCount, 0, len(rows))
	for _, f := range rows {
		c := ShapeCount{Shape: f["_msg"], First: parseTime(f["first"])}
		c.Now, _ = strconv.ParseInt(f["now"], 10, 64)
		c.Prev, _ = strconv.ParseInt(f["prev"], 10, 64)
		out = append(out, c)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Now > out[j].Now })
	return out, eff, nil
}

// WindowCounts counts each container's error lines in both windows.
func (s *Searcher) WindowCounts(ctx context.Context, w WindowRequest) (now, prev map[string]float64, effective string, err error) {
	field := s.ConfigOf(ctx, w.Cluster).Labels.Container
	rows, eff, err := s.windowRows(ctx, w, func(sel string) string {
		return sel + " " + errorFilter(w) + " | stats by (" + strconv.Quote(field) + ") count() " + ifWindow(w.Now) + " now, count() " +
			ifWindow(w.Before) + " prev | limit 101"
	})
	if err != nil {
		return nil, nil, eff, err
	}
	now, prev = map[string]float64{}, map[string]float64{}
	for _, f := range rows {
		n, _ := strconv.ParseFloat(f["now"], 64)
		p, _ := strconv.ParseFloat(f["prev"], 64)
		name := strings.TrimSpace(f[field])
		now[name] += n
		prev[name] += p
	}
	return now, prev, eff, nil
}
