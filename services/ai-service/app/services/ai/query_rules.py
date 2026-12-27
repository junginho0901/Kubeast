"""The words the two query tasks are told of each query language, and the metric names grouped by the kind the store
reports. The rules speak of kinds and grammar only: no metric, app or word of a person's question."""
from __future__ import annotations

from typing import Any, Dict, Iterable, List, Union

KINDS_OF_METRIC = ("counter", "gauge", "histogram", "summary")
DISAGREE = "kind_reports_disagree"
UNKNOWN = "kind_unknown"

_RULES = {
    "prometheus": (
        "PromQL: apply rate or increase to a counter first and aggregate after; keep the raw counter only when the person asks "
        "for the running total; use neither on a gauge. The _bucket, _count and _sum series of a histogram and the _count and "
        "_sum of a summary are counters. A quantile is histogram_quantile over the rate of the _bucket series summed by le and "
        "the grouping labels; for a histogram listed under its own name, with none of those endings, over the summed rate of that name, without le. "
        "Quantiles are never averaged. The average of a histogram or summary is the summed rate of _sum divided by the summed "
        "rate of _count (for one listed under its own name, histogram_avg over its summed rate). A kind you were not given, "
        "under kind_unknown or kind_reports_disagree is not known: go by the ending (_total, _bucket, _count and _sum count up) "
        "and say that the kind was taken from the name."
    ),
    "loki": (
        "LogQL: count lines with count_over_time or rate over a range such as [5m] and group with sum by (label) around it. "
        "Select the narrowest stream labels first and put line filters before a parser."
    ),
    "victorialogs": (
        "LogsQL: count with | stats by (field) count() after the filters. {field=\"value\"} matches only the fields a log stream "
        "is made of, and which those are is not told: write field:=\"value\" unless the query already has that filter. A word "
        "matches the whole word in the same case: write i(word) or word* when the lines may spell it otherwise. Write no _time "
        "filter: the screen sends its range."
    ),
    "tempo": (
        "TraceQL: over time, | rate() is spans a second, | count_over_time() spans a step and | quantile_over_time(duration, .99) "
        "a quantile, after the span selector, grouped with by(attribute). There is no range window."
    ),
}
# the two languages with a range window in [ ]
_WINDOW_STORES = ("prometheus", "loki")
_WINDOW = (
    "The range window in [ ] of a PromQL or LogQL query is the one the query already has when it is changed (a longer one when the window is why it came back empty), else 5m. The "
    "period the person said is the window only when they ask for one total of it; for a line over time it is the screen's time range."
)
_COMMON = (
    "In say, name what you chose that the person did not say (which metric, grouping or window). Never say that the query "
    "returns results or is right."
)


def rules(stores: Iterable[Any]) -> str:
    """One line for each language of the panel's queries (PromQL for a panel with none), then the lines for them all."""
    read = {str(s or "prometheus") for s in stores if not str(s).startswith("__expr")} or {"prometheus"}
    told = [words for store, words in _RULES.items() if store in read]
    if not told:
        return ""
    window = [_WINDOW] if read & set(_WINDOW_STORES) else []
    return "".join(f"{words}\n" for words in [*told, *window, _COMMON])


def grouped(names: List[str], kinds: Dict[str, List[str]]) -> Union[List[str], Dict[str, List[str]]]:
    """names under the kind each is reported as, every name once; the list as it is when no name has a kind. A name under
    two kinds, or sent as mixed, is under DISAGREE."""
    sets = {kind: set(kinds.get(kind) or ()) for kind in (*KINDS_OF_METRIC, "mixed")}
    out: Dict[str, List[str]] = {}
    for name in names:
        found = [kind for kind in KINDS_OF_METRIC if name in sets[kind]]
        where = DISAGREE if name in sets["mixed"] or len(found) > 1 else found[0] if found else UNKNOWN
        out.setdefault(where, []).append(name)
    return names if set(out) <= {UNKNOWN} else out
