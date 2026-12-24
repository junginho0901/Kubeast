package handler

import (
	"fmt"
	"sort"
	"strings"
)

// cutSeriesOracle is how the pool cut an answer before the answer was read as it arrived: all items up to
// queryPoolMaxSeries, past it the first queryPoolMaxSeries in the order of their labels and "more".
func cutSeriesOracle(items []map[string]interface{}) map[string]interface{} {
	answer := map[string]interface{}{"available": true}
	if len(items) <= queryPoolMaxSeries {
		answer["results"] = items
		return answer
	}
	keys := make([]string, len(items))
	order := make([]int, len(items))
	for i, item := range items {
		keys[i] = labelsKeyOracle(item["metric"])
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool { return keys[order[a]] < keys[order[b]] })
	kept := make([]map[string]interface{}, queryPoolMaxSeries)
	for i := range kept {
		kept[i] = items[order[i]]
	}
	answer["results"] = kept
	answer["more"] = len(items) - queryPoolMaxSeries
	return answer
}

func labelsKeyOracle(metric interface{}) string {
	m, _ := metric.(map[string]interface{})
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		fmt.Fprintf(&b, "%s=%v\x00", name, m[name])
	}
	return b.String()
}
