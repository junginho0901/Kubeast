"""The metrics and log tools' earlier names, put back into what is sent now before it is compared with the hashes and
sizes an earlier release recorded: a match says the names are the only difference."""
import re

_EARLIER = {"metrics_query": "prometheus_query", "metrics_names": "prometheus_metrics", "metrics_labels": "prometheus_labels",
            "metrics_rules": "prometheus_rules", "metrics_targets": "prometheus_targets", "logs_query": "loki_query",
            "logs_labels": "loki_labels", "logs_patterns": "loki_patterns"}
# not inside another word: no_metrics_query, victorialogs_query
_NOW = re.compile(r"(?<!no_)(?<!victoria)(?:%s)" % "|".join(_EARLIER))


def earlier(text: str) -> str:
    return _NOW.sub(lambda m: _EARLIER[m.group(0)], text)
