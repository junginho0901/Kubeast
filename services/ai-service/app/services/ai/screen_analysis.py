"""Deterministic range comparison for a dashboard panel: the chosen range against the one before it, by code (S12, 12-1).

No model is called here (C7). The values are read through the query pool as the person (C1): at most MAX_READS reads,
two per query (the chosen range, the range before), MAX_ANSWER_BYTES a read. What comes back is numbers made by this
file, with series names masked as the model's inputs are; a later press may put them into words.
"""
from __future__ import annotations

import asyncio
import json
import statistics
from typing import Any, Dict, List, Optional, Tuple

from app.services.ai import screen_assist as sa

TOOL_NAME = "dashboards_analysis"
PERMISSION = f"ai.tool.{TOOL_NAME}"
READ_PERMISSION = sa.READ_PERMISSION

# Two reads a query, six reads in all.
MAX_READS = 6
MAX_QUERIES = MAX_READS // 2
# The range before is this many times the chosen one, read with this many times its step: the same count of points.
PREVIOUS_FACTOR = 4
# More series than this in one query is a label of high cardinality: its contributors are not listed.
MAX_LABEL_VALUES = 50
TOP = 5
MIN_CHANGE_POINTS = 8


def previous_window(window: Tuple[int, int, int]) -> Tuple[int, int, int]:
    start, end, step = window
    length = (end - start) * PREVIOUS_FACTOR
    return max(1, start - length), start, step * PREVIOUS_FACTOR


def _name(series: Any) -> str:
    labels = sorted((series.get("metric") or {}).items()) if isinstance(series, dict) else []
    label = ", ".join(f"{k}={v}" for k, v in labels if k != "__name__")
    return sa._text(label, 200) or "(no labels)"


def _key(series: Dict[str, Any]) -> str:
    """The series' own labels, whole: two series whose shown names are alike (cut, or masked) stay two."""
    return json.dumps(series.get("metric") or {}, sort_keys=True, default=str)


def _levels(results: Any) -> Dict[str, Tuple[str, List[Optional[float]]]]:
    """Per series of an answer, keyed by its labels: the name it is shown by and its values."""
    out: Dict[str, Tuple[str, List[Optional[float]]]] = {}
    for series in results if isinstance(results, list) else []:
        points = series.get("points") if isinstance(series, dict) else None
        if not isinstance(points, list):
            continue
        out[_key(series)] = (_name(series), [sa._number(p.get("v")) if isinstance(p, dict) else None for p in points])
    return out


def _mean(values: List[Optional[float]]) -> Optional[float]:
    xs = [v for v in values if v is not None]
    return statistics.fmean(xs) if xs else None


def change_point(values: List[Optional[float]]) -> Optional[int]:
    """The index that splits the finite points in two stretches whose means differ most (3 points at least on each side)."""
    pts = [(i, v) for i, v in enumerate(values) if v is not None]
    if len(pts) < MIN_CHANGE_POINTS:
        return None
    best, gap_best = -1, 0.0
    for k in range(3, len(pts) - 2):
        gap = abs(statistics.fmean(v for _, v in pts[k:]) - statistics.fmean(v for _, v in pts[:k]))
        if gap > gap_best:
            best, gap_best = k, gap
    return pts[best][0] if best >= 0 else None


def compare(current: Any, previous: Any, more: int = 0) -> Dict[str, Any]:
    """One query's two answers (their `results`) compared: the summed level, the series that moved it, where it moved.
    `more` is the most series the query pool left out of one of the answers."""
    now, before = _levels(current), _levels(previous)
    keys = list({**before, **now})
    if len(keys) > MAX_LABEL_VALUES:
        return {"skipped": "high_cardinality", "series_total": len(keys), **({"series_more": more} if more else {})}
    rows, alike = [], {}
    for key in keys:
        name, was = before.get(key, ("", []))
        name, is_now = now.get(key, (name, []))
        alike[name] = alike.get(name, 0) + 1
        if alike[name] > 1:
            name = f"{name} ({alike[name]})"  # two series whose shown names are alike are two rows on the card
        b = _mean(was) or 0.0
        a = _mean(is_now) or 0.0
        rows.append({"series": name, "before": b, "after": a, "delta": a - b})
    total_before, total_after = sum(r["before"] for r in rows), sum(r["after"] for r in rows)
    spread = sum(abs(r["delta"]) for r in rows)
    top = sorted((r for r in rows if r["delta"] != 0), key=lambda r: -abs(r["delta"]))[:TOP]
    values = [v for _, v in now.values()]
    length = max((len(v) for v in values), default=0)
    summed: List[Optional[float]] = []
    for i in range(length):
        xs = [v[i] for v in values if i < len(v) and v[i] is not None]
        summed.append(sum(xs) if xs else None)
    return {
        "before": sa._round(total_before), "after": sa._round(total_after), "delta": sa._round(total_after - total_before),
        "ratio": sa._round(total_after / total_before) if total_before else None,
        "top": [{"series": r["series"], "before": sa._round(r["before"]), "after": sa._round(r["after"]), "delta": sa._round(r["delta"]),
                 "share": round(abs(r["delta"]) / spread, 3) if spread else 0.0} for r in top],
        "change_index": change_point(summed), "series_total": len(keys), **({"series_more": more} if more else {}),
    }


async def read_comparison(queries: List[Dict[str, Any]], window: Tuple[int, int, int], cluster: str, fetch) -> Dict[str, Any]:
    """The comparison of each readable query: both ranges of at most MAX_QUERIES queries, a refusal or failure named in
    `notes` and costing nothing more."""
    prev = previous_window(window)
    readable = [q for q in queries if q.get("store", "prometheus") == "prometheus" and not q.get("hidden") and str(q.get("expr", "")).strip()]
    chosen, left_out = readable[:MAX_QUERIES], [q["ref_id"] for q in readable[MAX_QUERIES:]]
    jobs = [(q, w) for q in chosen for w in (window, prev)]
    answers = await asyncio.gather(*(fetch(q["expr"], w[0], w[1], w[2], cluster, *([q["source"]] if q.get("source") else [])) for q, w in jobs), return_exceptions=True)
    got: Dict[Tuple[str, int], Any] = {}
    notes: List[str] = []
    more: Dict[str, int] = {}
    for (q, w), answer in zip(jobs, answers):
        ref = q["ref_id"]
        which = 0 if w is window else 1
        if isinstance(answer, BaseException):
            notes.append(f"{ref}: the read failed")
            continue
        status, body = answer
        if status != 200:
            notes.append(f"{ref}: the read was refused or failed ({status})")
        elif len(body) > sa.MAX_ANSWER_BYTES:
            notes.append(f"{ref}: the answer is past {sa.MAX_ANSWER_BYTES // 1024} KiB and was not compared")
        else:
            try:
                data = json.loads(body)
            except ValueError:
                notes.append(f"{ref}: the answer is not JSON")
                continue
            if isinstance(data, dict) and data.get("available", True):
                got[(ref, which)] = data.get("results")
                left = data.get("more") if isinstance(data.get("more"), int) else 0
                more[ref] = max(more.get(ref, 0), left)
            else:
                notes.append(f"{ref}: the store is not available")
    out = [{"ref_id": q["ref_id"], **compare(got[(q["ref_id"], 0)], got[(q["ref_id"], 1)], more.get(q["ref_id"], 0))}
           for q in chosen if (q["ref_id"], 0) in got and (q["ref_id"], 1) in got]
    return {"reads": len(jobs), "window": list(window), "previous": list(prev), "queries": out, "notes": notes,
            **({"not_read_over_the_limit": left_out} if left_out else {})}
