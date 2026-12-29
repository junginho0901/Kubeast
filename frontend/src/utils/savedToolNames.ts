// A saved conversation keeps the names its calls had: what a saved call is called now.
const RENAMED: Record<string, string> = {
  prometheus_query: 'metrics_query', prometheus_metrics: 'metrics_names', prometheus_labels: 'metrics_labels',
  prometheus_rules: 'metrics_rules', prometheus_targets: 'metrics_targets',
  loki_query: 'logs_query', loki_labels: 'logs_labels', loki_patterns: 'logs_patterns',
}

export const toolNameNow = (name: unknown): unknown => (typeof name === 'string' && Object.hasOwn(RENAMED, name) ? RENAMED[name] : name)
