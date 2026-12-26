package main

import "os"

// logStoreIsVictoriaLogs: the install's log store is VictoriaLogs (LOG_SEARCH_BACKEND, from the chart's ConfigMap, absent
// while log search is off). Read at each call.
func logStoreIsVictoriaLogs() bool { return os.Getenv("LOG_SEARCH_BACKEND") == "victorialogs" }

// logWords is the Loki words, or the VictoriaLogs ones where the log store is VictoriaLogs.
func logWords(loki, victoriaLogs string) string {
	if logStoreIsVictoriaLogs() {
		return victoriaLogs
	}
	return loki
}

// logStoreKindIsVictoriaLogs says whether an answer's log store is VictoriaLogs, by the rule logWordsFor reads the words by.
func logStoreKindIsVictoriaLogs(backend string) bool {
	return backend == "victorialogs" || (backend == "" && logStoreIsVictoriaLogs())
}

// logWordsFor is logWords for an answer that names its cluster's log store kind (k8s-service's `backend`): loki or
// victorialogs decide the words, an answer that names none leaves it to the installation's kind.
func logWordsFor(backend, loki, victoriaLogs string) string {
	switch backend {
	case "victorialogs":
		return victoriaLogs
	case "loki":
		return loki
	}
	return logWords(loki, victoriaLogs)
}

const (
	victoriaLogsCutHint             = "The result is cut: do not answer from it. Aggregate (| stats by (…) count() n, | first 10 by (n desc)), add filters or narrow the window, then query again."
	victoriaLogsNoPatternsHint      = "No patterns in the window: no line matched. Widen since, or count lines with loki_query."
	victoriaLogsPatternsAlternative = "This log store keeps no patterns. Count line shapes with loki_query instead, e.g. {<namespace field>=\"<ns>\"} <level filter> | collapse_nums | stats by (_msg) count() lines, with the names and the level filter loki_labels gives."
	victoriaLogsNoSeriesHint        = "No series: no line matched. Check the field names and values with loki_labels, or widen the window."
	victoriaLogsNoLineHint          = "No line matched. Check the field names and values with loki_labels, loosen the line filter, or widen the window."
	victoriaLogsValuesCutHint       = "More values than listed: match the ones you need with a regex filter (field:~\"web-.*\") instead of listing them."
	victoriaLogsPastReadsFilter     = ` ~"(?i)error|refused|timeout" (loki_labels has the field names)`
)

// The tools' MCP descriptions where the log store is VictoriaLogs.
const (
	victoriaLogsSearchDescription   = "Search the cluster's log store (VictoriaLogs) through Kubeast — also pods that no longer exist"
	victoriaLogsQueryDescription    = "LogsQL on the cluster's log store (VictoriaLogs): newest lines, or series for a stats query"
	victoriaLogsLabelsDescription   = "Field names, or one field's values, on the cluster's logs"
	victoriaLogsPatternsDescription = "Log shapes of the selected lines (VictoriaLogs collapse_nums), most lines first"
)
