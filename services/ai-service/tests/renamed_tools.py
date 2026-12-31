"""The metrics and log tools' earlier names, put back into what is sent now before it is compared with the hashes and
sizes an earlier release recorded: a match says those names, and resource_graph's added group_by, are the only differences."""
import re

_EARLIER = {"metrics_query": "prometheus_query", "metrics_names": "prometheus_metrics", "metrics_labels": "prometheus_labels",
            "metrics_rules": "prometheus_rules", "metrics_targets": "prometheus_targets", "logs_query": "loki_query",
            "logs_labels": "loki_labels", "logs_patterns": "loki_patterns"}
# not inside another word: no_metrics_query, victorialogs_query
_NOW = re.compile(r"(?<!no_)(?<!victoria)(?:%s)" % "|".join(_EARLIER))
# resource_graph's group_by, a parameter added since: taken out as written, its description naming it
# wherever among the parameters it stands: with the comma before it, or with the one after it when it is the first
_ADDED = re.compile(r'"group_by": ?\{[^{}]*app adds each object[^{}]*\}, ?|, ?"group_by": ?\{[^{}]*app adds each object[^{}]*\}')


def earlier(text: str) -> str:
    return _NOW.sub(lambda m: _EARLIER[m.group(0)], _ADDED.sub("", text))
