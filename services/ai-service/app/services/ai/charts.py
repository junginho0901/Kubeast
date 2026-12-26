"""A graph under the answer: when the model runs prometheus_query (or a loki_query metric query, or traces_metrics) with chart=true, the
range result becomes chart data the chat draws (and the saved message keeps), so the user sees the trend the answer talks
about. The query text goes in `promql` either way."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Optional

CHART_TOOLS = frozenset({"prometheus_query", "loki_query", "traces_metrics"})
CHART_UNITS = frozenset({"bytes", "percent", "cores", "seconds", "count", "rate"})
MAX_SERIES = 10
MAX_TITLE = 80
PROFILE_POINTS = 12


def without_graphs(tools: list[dict]) -> list[dict]:
    """The tools for a caller that draws no graph (the MCP server's, an alert investigation's): without the arguments that
    ask for one and the sentence that offers it. The given definitions are not changed."""
    out = []
    for tool in tools:
        fn = (tool or {}).get("function") or {}
        parameters = fn.get("parameters") or {}
        if fn.get("name") not in CHART_TOOLS or "chart" not in (parameters.get("properties") or {}):
            out.append(tool)
            continue
        words = " ".join(s for s in re.split(r"(?<=\.)\s+", str(fn.get("description", ""))) if "chart=true" not in s)
        properties = {k: v for k, v in parameters["properties"].items() if k not in ("chart", "title", "unit")}
        out.append({**tool, "function": {**fn, "description": words, "parameters": {**parameters, "properties": properties}}})
    return out


SHOWN_NOTE = ("The user sees every point of this result as a graph under your answer. Describe what it shows "
              "(levels, peaks and when, the last value); do not say points are missing.")
SUMMED_NOTE = ("The whole result is longer than you can read, so each series is summed up here (the highest series first "
               "when there are more than fit). Answer from these figures; for other series or exact points, aggregate "
               "(topk, sum by) or narrow the window and query again.")


# the keys tool-server adds with ai.toolResultDetails that a summary keeps (result_details.go)
RESULT_DETAIL_KEYS = ("cut", "default_window", "empty_reason")


def for_model(chart: dict[str, Any], shown_to_user: bool = True) -> str:
    """What the model reads instead of every point of a range result: per series the low, high, average and last
    value with a coarse profile — the whole result would be cut at the model's limit and read as missing data. For a
    result it charted (shown_to_user) or one too long to read whole. Times are UTC text: a small model misreads unix
    seconds by minutes."""
    def at(t: float) -> str:
        return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def profile(points: list) -> list:
        if len(points) > PROFILE_POINTS:
            step = (len(points) - 1) / (PROFILE_POINTS - 1)
            points = [points[round(i * step)] for i in range(PROFILE_POINTS)]
        return [[at(t), v] for t, v in points]

    series = []
    for s in chart["series"]:
        values = [v for _, v in s["points"]]
        peak = max(s["points"], key=lambda p: p[1])
        series.append({
            "label": s["label"], "points": len(values), "min": min(values), "max": max(values), "max_at": at(peak[0]),
            "avg": round(sum(values) / len(values), 6), "last": values[-1], "last_at": at(s["points"][-1][0]),
            "profile": profile(s["points"]),
        })
    return json.dumps({
        "chart_shown_to_user": shown_to_user,
        "note": SHOWN_NOTE if shown_to_user else SUMMED_NOTE,
        "title": chart["title"], "unit": chart["unit"], "promql": chart["promql"],
        "start": chart["start"], "end": chart["end"], "step_seconds": chart["step_seconds"],
        "common_labels": chart["common_labels"], "series": series,
        "hidden_series": chart["hidden_series"], "truncated": chart["truncated"],
        **chart.get("result_details", {}),
    }, ensure_ascii=False)


def _panel_name(metric: dict[str, Any]) -> str:
    """The name a dashboard panel gives the series (frontend format.ts seriesName: the metric and its labels as Prometheus writes
    them, `up{instance="a", job="api"}`), which the screen hashes to a colour, so a series has one colour in a chat answer and on a
    panel that colours by series name."""
    rest = [(k, v) for k, v in metric.items() if k != "__name__"]
    name = str(metric.get("__name__") or "")
    if not rest:
        return name or "{}"
    labels = ", ".join(k + '="' + str(v) + '"' for k, v in rest)
    return name + "{" + labels + "}"


def _label(metric: dict[str, str], keys: list[str]) -> str:
    return ", ".join(f"{k}={metric[k]}" for k in keys if k in metric)


def chart_from_result(args: dict[str, Any], result: str) -> Optional[dict[str, Any]]:
    """Chart data for a prometheus_query or loki_query result the model asked to show, or None (not asked, not a range, no
    series). Series are named by the labels that differ between them; the ones all series share go to
    common_labels. More than MAX_SERIES keeps the highest and counts the rest in hidden_series."""
    if not args.get("chart") or str(args.get("chart")).lower() in ("false", "0", ""):
        return None
    try:
        data = json.loads(result)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict) or not data.get("range"):
        return None
    raw = [r for r in data.get("results") or [] if isinstance(r, dict) and r.get("points")]
    if not raw:
        return None
    series = []
    for r in raw:
        metric = {k: str(v) for k, v in (r.get("metric") or {}).items() if k != "__name__"}
        points = [[p["t"], p["v"]] for p in r["points"] if isinstance(p, dict) and "t" in p and "v" in p]
        if points:
            series.append((metric, points, _panel_name(r.get("metric") or {})))
    if not series:
        return None
    hidden = 0
    if len(series) > MAX_SERIES:
        series.sort(key=lambda s: max(v for _, v in s[1]), reverse=True)
        hidden = len(series) - MAX_SERIES
        series = series[:MAX_SERIES]
    keys = sorted({k for m, *_ in series for k in m})
    common = {k: series[0][0][k] for k in keys if all(m.get(k) == series[0][0].get(k) for m, *_ in series)}
    differing = [k for k in keys if k not in common]
    promql = str(data.get("promql") or data.get("logql") or data.get("traceql")
                 or args.get("promql") or args.get("logql") or args.get("traceql") or "")
    unit = str(args.get("unit") or "").strip().lower()
    title = str(args.get("title") or "").strip()[:MAX_TITLE] or promql[:MAX_TITLE]
    chart = {
        "title": title,
        "unit": unit if unit in CHART_UNITS else "",
        "promql": promql,
        "start": data.get("start"),
        "end": data.get("end"),
        "step_seconds": data.get("step_seconds"),
        "common_labels": common,
        "series": [{"label": _label(m, differing) or title, "points": pts, "panel_name": name} for m, pts, name in series],
        "hidden_series": hidden,
        "truncated": bool(data.get("truncated")),
    }
    # ai.toolResultDetails: what tool-server said of the cut and the window goes on to the model with the summary
    details = {k: data[k] for k in RESULT_DETAIL_KEYS if isinstance(data.get(k), str)}
    if details:
        chart["result_details"] = details
    return chart
