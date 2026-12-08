package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The log checks' words when the store is VictoriaLogs: it has no pattern ingester and no index stats, so the shapes
// and counts are read from the lines themselves.
const (
	vlogsNoPatterns       = "the log store (VictoriaLogs) holds no line for this namespace (or workload) in the window or the one before"
	vlogsNoPatternsNow    = "the log store (VictoriaLogs) holds lines for this namespace in the window before and none in the window"
	vlogsNoPatternsBefore = "the log store (VictoriaLogs) holds no line for the window before, so the shapes are not compared"
)

// logChecksVL is logChecks on VictoriaLogs: three reads (the lines of both windows counted, the error shapes, the
// error line counts per container), no byte limit. Three store queries were taken, and spare of them goes back.
func (h *Handler) logChecksVL(r *http.Request, run func(func(context.Context)), budget *anomalyBudget, reads *storeReads, namespace string, wl *anomaly.Workload, win anomaly.Window, spare int) []anomaly.CheckResult {
	id, _ := cluster.FromContext(r.Context())
	before := win.Before()
	defer func() { budget.give(spare) }()
	req := logsearch.WindowRequest{Cluster: string(id), Namespace: namespace, Now: [2]time.Time{win.Start, win.End}, Before: [2]time.Time{before.Start, before.End}, ErrorPattern: anomaly.ErrorLinePattern}
	if wl != nil {
		req.WorkloadKind, req.WorkloadName = wl.Kind, wl.Name
	}

	var (
		totNow, totPrev int64
		totErr          error
		shapes          []logsearch.ShapeCount
		shapeErr        error
		now, prev       map[string]float64
		countErr        error
	)
	run(func(c context.Context) {
		var eff string
		totNow, totPrev, eff, totErr = h.logSearch.WindowTotals(c, req)
		reads.sent(eff, totErr)
	})
	run(func(c context.Context) {
		var eff string
		shapes, eff, shapeErr = h.logSearch.WindowShapes(c, req)
		reads.sent(eff, shapeErr)
	})
	run(func(c context.Context) {
		var eff string
		now, prev, eff, countErr = h.logSearch.WindowCounts(c, req)
		reads.sent(eff, countErr)
	})

	var shapesResult, countsResult anomaly.CheckResult
	switch {
	case shapeErr != nil:
		shapesResult = anomaly.CheckResult{Check: anomaly.CheckErrorLogShapes, NotRun: readFailure("the log store", shapeErr)}
	default:
		shapesResult = anomaly.FromPatterns(vlogsSamples(shapes, totNow, totPrev, win), win)
		switch shapesResult.NotRun {
		case anomaly.NoPatterns:
			shapesResult.NotRun = vlogsNoPatterns
		case anomaly.NoPatternsNow:
			shapesResult.NotRun = vlogsNoPatternsNow
		case anomaly.NoPatternsBefore:
			shapesResult.NotRun = vlogsNoPatternsBefore
		}
	}
	switch {
	case countErr != nil:
		countsResult = anomaly.CheckResult{Check: anomaly.CheckErrorLogCounts, NotRun: readFailure("the log store", countErr)}
	case totErr == nil && totNow == 0 && totPrev == 0:
		countsResult = anomaly.CheckResult{Check: anomaly.CheckErrorLogCounts, NotRun: vlogsNoPatterns}
	default:
		earlier := anomaly.EarlierNone
		switch {
		case totErr != nil:
			earlier = anomaly.EarlierUnknown
		case totPrev > 0:
			earlier = anomaly.EarlierSome
		}
		countsResult = anomaly.FromLogCounts(now, prev, earlier)
	}
	reads.count("patterns", len(shapes))
	reads.count("series", len(now))
	return []anomaly.CheckResult{shapesResult, countsResult}
}

// vlogsSamples turns the error shapes into the pattern samples FromPatterns reads: a shape's lines of the window at the
// time of its first, those of the window before at its start. One row with no shape says whether either window holds
// lines at all (errorShape of no pattern is false, so it is no finding, and LinesIn reads it).
func vlogsSamples(shapes []logsearch.ShapeCount, totNow, totPrev int64, win anomaly.Window) []anomaly.PatternSample {
	before := win.Before()
	out := make([]anomaly.PatternSample, 0, len(shapes)+1)
	for _, s := range shapes {
		smp := [][2]int64{{s.First.Unix(), s.Now}}
		if s.Prev > 0 {
			smp = append(smp, [2]int64{before.Start.Unix(), s.Prev})
		}
		out = append(out, anomaly.PatternSample{Pattern: s.Shape, Samples: smp})
	}
	var marks [][2]int64
	if totNow > 0 {
		marks = append(marks, [2]int64{win.Start.Unix(), totNow})
	}
	if totPrev > 0 {
		marks = append(marks, [2]int64{before.Start.Unix(), totPrev})
	}
	if marks != nil {
		out = append(out, anomaly.PatternSample{Samples: marks})
	}
	return out
}
