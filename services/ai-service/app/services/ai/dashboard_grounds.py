"""A threshold the code cannot find a ground for is taken out of a draft, and said. Pure functions.

A number is grounded when the person said it (in another unit too: 80% and 0.8), when the same panel of the base or the
template already had it, when the kind of value gives it (1 of a count, 100% of a limit), or when an alert rule over the
same metrics compares with it.
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai.dashboard_fill import _list, _obj, _pointer
from app.services.ai.dashboard_signals import _STRING, metric_names_of

# unit -> (dimension, size in the dimension's base: a ratio, seconds, bytes, bits)
_DIMENSIONS = {
    "percentunit": ("ratio", 1.0), "percent": ("ratio", 0.01),
    "ns": ("time", 1e-9), "µs": ("time", 1e-6), "ms": ("time", 1e-3), "s": ("time", 1.0), "m": ("time", 60.0),
    "h": ("time", 3600.0), "d": ("time", 86400.0),
    "bytes": ("bytes", 1.0), "decbytes": ("bytes", 1.0), "binBps": ("bytes", 1.0), "Bps": ("bytes", 1.0),
    "kbytes": ("bytes", 1024.0), "mbytes": ("bytes", 1024.0 ** 2), "gbytes": ("bytes", 1024.0 ** 3), "tbytes": ("bytes", 1024.0 ** 4),
    "deckbytes": ("bytes", 1e3), "decmbytes": ("bytes", 1e6), "decgbytes": ("bytes", 1e9),
    "bits": ("bits", 1.0), "decbits": ("bits", 1.0), "bps": ("bits", 1.0), "binbps": ("bits", 1.0),
}
_NUMBER = re.compile(
    r"(?<![A-Za-z0-9_.])(?P<n>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*"
    r"(?P<u>%|퍼센트|percent\b|ms\b|µs\b|us\b|ns\b|초|sec(?:onds?|s)?\b|s\b|분|min(?:utes?|s)?\b|m\b|시간|hours?\b|h\b|일(?!\s?때)|days?\b"
    r"|(?i:[kmgt]i?b)\b|k\b|천|만)?(?![A-Za-z0-9_])")
_TIME_WORDS = {"ms": 1e-3, "µs": 1e-6, "us": 1e-6, "ns": 1e-9, "초": 1.0, "s": 1.0, "분": 60.0, "m": 60.0, "시간": 3600.0,
               "h": 3600.0, "일": 86400.0}


def said_numbers(texts: Iterable[str]) -> List[Tuple[str, float, Tuple[float, ...]]]:
    """(kind, number as written, its values in the base unit) of each number in the person's words."""
    out = []
    for text in texts:
        for m in _NUMBER.finditer(text or ""):
            n, unit = float(m.group("n").replace(",", "")), m.group("u") or ""
            low = unit.lower()
            if unit in ("%", "퍼센트", "percent"):
                out.append(("percent", n, (n / 100,)))
            elif re.fullmatch(r"[kmgt]i?b", low):
                power = "kmgt".index(low[0]) + 1
                out.append(("bytes", n, (n * 1024.0 ** power,) if "i" in low else (n * 1024.0 ** power, n * 1000.0 ** power)))
            elif unit:
                if unit in ("k", "천", "만"):
                    n *= 10000 if unit == "만" else 1000
                    out.append(("plain", n, ()))
                    continue
                size = _TIME_WORDS.get(unit) or (1.0 if unit.startswith("sec") else 60.0 if unit.startswith("min")
                                                 else 3600.0 if unit.startswith("hour") else 86400.0)
                out.append(("time", n, (n * size,)))
            else:
                out.append(("plain", n, ()))
    return out


def _same(a: float, b: float) -> bool:
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)


def _was_said(t: float, unit: str, mode: str, said) -> bool:
    dimension, size = _DIMENSIONS.get(unit, (None, 1.0))
    for kind, n, bases in said:
        if mode == "percentage":  # a share of min to max, whatever the unit
            if kind in ("plain", "percent") and _same(t, n):
                return True
        elif kind == "plain":
            if _same(t, n) or (unit == "percentunit" and _same(t, n / 100)):
                return True
        elif kind == "percent":
            if (unit == "percentunit" and _same(t, n / 100)) or (unit != "percentunit" and dimension in (None, "ratio") and _same(t, n)):
                return True
        elif dimension == kind and any(_same(t * size, b) for b in bases):  # "6 hours" grounds no bare 6
            return True
    return False


def _thresholds(panel: Dict[str, Any]) -> List[Tuple[tuple, Dict[str, Any], str]]:
    """(pointer tokens under the panel, thresholds, unit) of the panel's own and of each override's."""
    unit = str(_obj(panel.get("fieldDefaults")).get("unit") or "")
    found = [(("fieldDefaults", "thresholds"), _obj(panel.get("fieldDefaults")).get("thresholds"), unit)]
    for n, o in enumerate(_list(panel.get("overrides"))):
        own = _obj(_obj(o).get("set"))
        found.append((("overrides", n, "set", "thresholds"), own.get("thresholds"), str(own.get("unit") or unit)))
    return [(tokens, value, u) for tokens, value, u in found if isinstance(value, dict)]


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _had(t: float, unit: str, mode: str, panel: Any) -> bool:
    dimension, size = _DIMENSIONS.get(unit, (None, 1.0))
    for _tokens, thresholds, was in _thresholds(_obj(panel)):
        if str(thresholds.get("mode") or "absolute") != mode:
            continue
        was_dimension, was_size = _DIMENSIONS.get(was, (None, 1.0))
        for step in _list(thresholds.get("steps")):
            v = _obj(step).get("value")
            if _number(v) and ((was == unit and _same(t, v)) or (dimension and dimension == was_dimension and _same(t * size, v * was_size))):
                return True
    return False


def _expressions(panel: Dict[str, Any]) -> List[str]:
    return [str(q["expr"]) for q in map(_obj, _list(panel.get("queries")))
            if not q.get("hide") and (q.get("store") or "prometheus") == "prometheus" and str(q.get("expr") or "").strip()]


_COUNTS = re.compile(r"\s*(?:sum\s*(?:(?:by|without)\s*\([^)]*\)\s*)?\(\s*)?(?:count|count_values|count_over_time|changes|resets|increase)\b")


def _of_a_limit(expr: str) -> bool:
    """A division by a limit, an allocatable or a capacity."""
    bare = _STRING.sub('""', expr)
    _left, slash, right = bare.partition("/")
    return bool(slash) and any(re.search(r"limit|allocatable|capacity", n) for n in metric_names_of(right))


def _by_kind(t: float, unit: str, mode: str, panel: Dict[str, Any]) -> bool:
    exprs = _expressions(panel)
    if not exprs or mode != "absolute":
        return False
    if unit in ("", "none", "short") and _same(t, 1) and all(_COUNTS.match(e) for e in exprs):
        return True
    whole = 100 if unit == "percent" else 1 if unit in ("percentunit", "", "none", "short") else None
    return whole is not None and _same(t, whole) and all(_of_a_limit(e) for e in exprs)


_COMPARED = re.compile(r"(?:>=|<=|==|!=|>|<)\s*(?:bool\s+)?(-?\d+(?:\.\d+)?(?:e-?\d+)?)\s*(?=$|\)|and\b|or\b|unless\b)")


def _ruled(t: float, unit: str, mode: str, panel: Dict[str, Any], rules: Sequence[str]) -> bool:
    measured = {n for e in _expressions(panel) for n in metric_names_of(e)}
    if mode != "absolute" or not measured:
        return False
    for rule in rules:
        if set(metric_names_of(rule)) != measured:
            continue
        for found in _COMPARED.findall(_STRING.sub('""', rule)):
            n = float(found)
            if _same(t, n) or (unit == "percent" and _same(t, n * 100)):
                return True
    return False


def ground(doc: Any, *, changed: Optional[Iterable[str]] = None, said: Iterable[str] = (),
           before: Optional[Mapping[str, Any]] = None, rules: Sequence[str] = ()) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """(operations, notes): each threshold step with a number nothing grounds is removed, and the thresholds with no
    number left go whole. changed: the panels this write adds or changes, None for a new document. said: the person's own
    words in this conversation. before: panel id -> that panel of the base or the template. rules: the expressions of the
    alert rules the person may read. doc is not modified."""
    wanted = None if changed is None else set(changed)
    numbers = said_numbers(said)
    ops: List[Dict[str, Any]] = []
    notes: List[Dict[str, Any]] = []
    for pid, panel in plans.panels_of(doc).items():
        if wanted is not None and pid not in wanted:
            continue
        for tokens, thresholds, unit in _thresholds(panel):
            mode = str(thresholds.get("mode") or "absolute")
            steps = _list(thresholds.get("steps"))
            kept, dropped = [], []
            for step in steps:
                t = _obj(step).get("value")
                if (not _number(t) or _was_said(t, unit, mode, numbers) or _had(t, unit, mode, (before or {}).get(pid))
                        or _by_kind(t, unit, mode, panel) or _ruled(t, unit, mode, panel, rules)):
                    kept.append(step)
                else:
                    dropped.append(t)
            if not dropped:
                continue
            path = ("spec", "panels", pid, *tokens)
            if any(_number(_obj(s).get("value")) for s in kept):
                ops.append({"op": "replace", "path": _pointer(*path, "steps"), "value": kept})
            else:
                ops.append({"op": "remove", "path": _pointer(*path)})
            notes.append({"code": "threshold_removed", "why": "no_ground", "panel": pid, "before": dropped})
    return ops, notes
