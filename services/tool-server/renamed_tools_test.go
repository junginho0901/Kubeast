package main

import "strings"

// beforeRename puts the tools' earlier names back into an answer, so it is compared with what an earlier release answered.
var beforeRename = strings.NewReplacer(
	"metrics_query", "prometheus_query", "metrics_names", "prometheus_metrics", "metrics_labels", "prometheus_labels",
	"metrics_rules", "prometheus_rules", "metrics_targets", "prometheus_targets",
	"logs_query", "loki_query", "logs_labels", "loki_labels", "logs_patterns", "loki_patterns",
)
