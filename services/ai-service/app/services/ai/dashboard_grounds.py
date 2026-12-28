"""A threshold the code cannot find a ground for is taken out of a draft, and said. Pure functions.

A number is grounded when the person said it (in another unit too: 80% and 0.8), when the same panel of the base or the
template already had it, when the kind of value gives it (1 of a count, 100% of a limit), or when an alert rule over the
same metrics compares with it. A number with no such ground whose digits the person did write, in words that do not say
for sure it is this number, is kept and said to be a value to check; one whose digits they never wrote is taken out.
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai.dashboard_fill import _list, _obj, _pointer
from app.services.ai.dashboard_signals import metric_names_of
from app.services.ai.screen_assist_scope import replaced, strings_of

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
# A number with the Korean powers behind it (3만, 5천만), then a unit: Latin letters, with /s for a rate, or a Korean word.
_NUMBER = re.compile(
    r"(?<![A-Za-z0-9_.])(?P<n>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?P<mag>(?:\s?[십백천만억조])*)(?P<gap>\s*)"
    r"(?:(?P<a>%|[A-Za-zµμ]+(?:\s?/\s?(?:sec|second|s)\b)?)(?![A-Za-z0-9_])"
    r"|(?P<k>(?:(?:나노|마이크로|밀리|킬로|메가|기가|테라)(?:\s?(?:초|바이트|비트|코어))?|퍼센트|프로|바이트|비트|코어|시간|초(?!\s?과)|분|일(?!\s?때))))?")
_MAGNITUDES = {"십": 10.0, "백": 100.0, "천": 1e3, "만": 1e4, "억": 1e8, "조": 1e12}
_SI = {"n": 1e-9, "µ": 1e-6, "μ": 1e-6, "u": 1e-6, "m": 1e-3, "k": 1e3, "K": 1e3, "M": 1e6, "G": 1e9, "T": 1e12, "P": 1e15}
_PREFIX_WORDS = {"nano": "n", "micro": "µ", "milli": "m", "kilo": "k", "mega": "M", "giga": "G", "tera": "T", "peta": "P",
                 "나노": "n", "마이크로": "µ", "밀리": "m", "킬로": "k", "메가": "M", "기가": "G", "테라": "T"}
_IEC = {"ki": 1, "mi": 2, "gi": 3, "ti": 4, "pi": 5}
_IEC_WORDS = {"kibi": "ki", "mebi": "mi", "gibi": "gi", "tebi": "ti", "pebi": "pi"}
_SECONDS = {"s": 1.0, "sec": 1.0, "secs": 1.0, "second": 1.0, "seconds": 1.0, "초": 1.0, "min": 60.0, "mins": 60.0, "minute": 60.0,
            "minutes": 60.0, "분": 60.0, "h": 3600.0, "hr": 3600.0, "hrs": 3600.0, "hour": 3600.0, "hours": 3600.0, "시간": 3600.0,
            "d": 86400.0, "day": 86400.0, "days": 86400.0, "일": 86400.0, "week": 604800.0, "weeks": 604800.0}
_CORES = ("core", "cores", "cpu", "cpus", "코어")
# attached to a number with no space, what is still a plain number
_COUNTED = ("x", "req", "reqs", "requests", "rps", "qps", "rpm", "iops", "ops", "reqps")
# every run of digits, in a name or a word too, and the powers a number may have been written without
# what a number is a part of when it ends right before it: a name (web-, ip-10-0-), a date (2026-, 2026-12-); "80-90%" is two numbers
_IN_A_NAME = re.compile(r"(?:[A-Za-z][\w.\-]*|\d-\d+|\d{4})-$")
_NAME_BEFORE = 40
_DIGITS = re.compile(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?")
_SCALES = (1.0, 0.01, 100.0) + tuple(base ** power for base in (1000.0, 1024.0) for power in range(1, 5))
_DATA = re.compile(r"(?P<p>[kmgtp]i?)?(?P<base>bytes?|bits?|b)(?P<ps>ps)?", re.I)

Quantity = Tuple[str, Tuple[float, ...]]  # the kind, its values in the kind's base unit


def _data(word: str) -> List[Quantity]:
    """Bytes or bits, with an SI or an IEC prefix: MB, MiB, Mbps, gigabytes. A decimal prefix may mean either power."""
    m = _DATA.fullmatch(word)
    if m is None:
        return []
    prefix, base = (m.group("p") or "").lower(), m.group("base")
    bits = base.lower().startswith("bit") or (base == "b" and (bool(m.group("ps")) or not prefix or m.group("p")[0].isupper()))
    if not prefix:
        sizes: Tuple[float, ...] = (1.0,)
    else:
        power = "kmgtp".index(prefix[0]) + 1
        sizes = (1024.0 ** power,) if prefix.endswith("i") else (1024.0 ** power, 1000.0 ** power)
    return [("bits" if bits else "bytes", sizes)]


def _quantities(word: str) -> List[Quantity]:
    """What a unit word can mean; none when it is not one known here. One rule for Kubernetes quantities (512Mi, 500m),
    SI and IEC prefixes, times, shares, rates and the Korean words."""
    word = re.sub(r"\s", "", word)
    word = re.sub(r"/(?:sec|second|s)$", "", word)
    low = word.lower()
    if low in ("%", "percent", "pct", "퍼센트", "프로"):
        return [("percent", (0.01,))]
    for spelled, short in _IEC_WORDS.items():
        if low.startswith(spelled):
            word, low = short + word[len(spelled):], short + low[len(spelled):]
    if low in _IEC:
        return [("bytes", (1024.0 ** _IEC[low],))]
    prefix = next((p for p in _PREFIX_WORDS if low.startswith(p)), "")
    if prefix:
        letter, rest = _PREFIX_WORDS[prefix], low[len(prefix):]
        rest = {"": "", "s": "", "바이트": "bytes", "비트": "bits", "초": "초"}.get(rest, rest)
        if not rest:  # "millis", "300 megas", "2기가"
            found: List[Quantity] = [("plain", (_SI[letter],))]
            if _SI[letter] < 1:
                return found + [("time", (_SI[letter],))]
            return found + _data(letter + "B")
    elif low in ("msec", "msecs", "usec", "usecs"):
        return [("time", (_SI["m" if low[0] == "m" else "u"],))]
    else:
        letter, rest = "", word
    if not letter:
        if low in _SECONDS:
            return [("time", (_SECONDS[low],))]
        if word == "m":  # minutes, or the milli of a CPU
            return [("time", (60.0,)), ("plain", (1e-3,))]
        if low in _CORES:
            return [("plain", (1.0,))]
        if found := _data(word):
            return found
        if word in _SI:  # 1.5M, 2G: a count, or a memory quantity
            return [("plain", (_SI[word],))] + (_data(word + "B") if _SI[word] > 1 else [])
        if len(word) > 1 and word[0] in _SI:
            letter, rest = word[0], word[1:]
        else:
            return []
    low = rest.lower()
    if low in ("s", "sec", "second", "seconds", "초") and letter in ("n", "µ", "μ", "u", "m"):
        return [("time", (_SI[letter],))]
    if (low in _CORES or low == "코어") and letter == "m":
        return [("plain", (1e-3,))]
    if low in ("bytes", "byte", "bits", "bit"):
        return _data(letter + low)
    return []


def said_numbers(texts: Iterable[str]) -> List[Tuple[str, float, Tuple[float, ...]]]:
    """(kind, number as written, its values in the base unit) of each number in the person's words that stands as a number
    of its own: not a part of a name (web-5d8f) and not run into letters that are no unit known here (1h30m)."""
    out = []
    for text in texts:
        text = text or ""
        for m in _NUMBER.finditer(text):
            if text[m.start() - 1:m.start()] == "-" and _IN_A_NAME.search(text[max(0, m.start() - _NAME_BEFORE):m.start()]):
                continue
            n = float(m.group("n").replace(",", ""))
            for power in m.group("mag").replace(" ", ""):
                n *= _MAGNITUDES[power]
            unit = m.group("a") or m.group("k") or ""
            found = _quantities(unit) if unit else []
            if found:
                out.extend((kind, n, tuple(n * size for size in sizes)) for kind, sizes in found)
            elif (m.group("gap") or unit.lower() in _COUNTED if unit
                  else not re.match(r"[A-Za-z0-9_]", text[m.end():m.end() + 1])):  # "5xx" and "3am" are no number
                out.append(("plain", n, ()))
    return list(dict.fromkeys(out))


def _unit(unit: str) -> Tuple[Optional[str], Tuple[float, ...]]:
    """(dimension, sizes in its base unit) of a panel unit, one the screen only writes behind the number (MiB, cores) too."""
    if unit in _DIMENSIONS:
        dimension, size = _DIMENSIONS[unit]
        return dimension, (size,)
    found = _quantities(unit) if unit and unit not in ("short", "none") else []
    if not found:
        return None, (1.0,)
    kind, sizes = found[0]
    return {"plain": None, "percent": "ratio"}.get(kind, kind), sizes


def _same(a: float, b: float) -> bool:
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)


def _was_said(t: float, unit: str, mode: str, said) -> bool:
    """Whether the person surely said this number."""
    dimension, sizes = _unit(unit)
    for kind, n, bases in said:
        if mode == "percentage":  # a share of min to max, whatever the unit
            if (kind == "percent" or (kind == "plain" and not bases)) and _same(t, n):
                return True
        elif kind == "plain" and bases:  # "500m" of a CPU is 0.5, and nothing else: no share and no time
            if dimension is None and any(_same(t * size, bases[0]) for size in sizes):
                return True
        elif kind == "plain":  # a bare number is in the panel's unit, or of the size its name says
            if (_same(t, n) or (dimension is None and any(_same(t * size, n) for size in sizes))
                    or (unit == "percentunit" and _same(t, n / 100))):
                return True
        elif kind == "percent":
            if (unit == "percentunit" and _same(t, n / 100)) or (unit != "percentunit" and dimension in (None, "ratio") and _same(t, n)):
                return True
        elif dimension == kind and any(_same(t * size, b) for size in sizes for b in bases):  # "6 hours" grounds no bare 6
            return True
    return False


def _near(value: float) -> str:
    return f"{value:.9g}"


def _written(texts: Sequence[str], said) -> frozenset:
    """Every number the digits the person wrote stand for, however they wrote them."""
    return frozenset(_near(float(d.replace(",", ""))) for text in texts for d in _DIGITS.findall(text or "")) | frozenset(
        _near(value) for _kind, n, bases in said for value in (n, *bases))


def _may_be_said(t: float, written: frozenset) -> bool:
    """Whether the number can be made of digits the person wrote."""
    return any(_near(abs(t) / scale) in written for scale in _SCALES)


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


_COUNTS = re.compile(r"\s*(?:(?:sum|max|min|topk|bottomk|sort|sort_desc)\s*(?:(?:by|without)\s*\([^)]*\)\s*)?\(\s*(?:\d+\s*,\s*)?)*"
                     r"(?:count|count_values|count_over_time|changes|resets|increase)\b")


# a series a state has, 1 while it holds (up, kube_*{phase|condition|reason=…}, ALERTS{alertstate=…}): its sum is a count
_STATE = re.compile(r"\bup\b|\bbool\b|\b(?:phase|condition|reason|alertstate)\s*(?:=~|!~|!=|=)")
_MEASURED = re.compile(r"/|\b(?:i?rate|deriv|avg|avg_over_time|quantile|histogram_quantile)\b")


def _counts(expr: str) -> bool:
    bare = replaced(expr, strings_of(expr), '""')
    return bool(_COUNTS.match(expr)) or bool(_STATE.search(bare) and not _MEASURED.search(bare))


def _of_a_limit(expr: str) -> bool:
    """A division by a limit, an allocatable or a capacity."""
    bare = replaced(expr, strings_of(expr), '""')
    _left, slash, right = bare.partition("/")
    return bool(slash) and any(re.search(r"limit|allocatable|capacity", n) for n in metric_names_of(right))


def _by_kind(t: float, unit: str, mode: str, panel: Dict[str, Any]) -> bool:
    exprs = _expressions(panel)
    if not exprs or mode != "absolute":
        return False
    if unit in ("", "none", "short") and _same(t, 1) and all(_counts(e) for e in exprs):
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
        for found in _COMPARED.findall(replaced(rule, strings_of(rule), '""')):
            n = float(found)
            if _same(t, n) or (unit == "percent" and _same(t, n * 100)):
                return True
    return False


def ground(doc: Any, *, changed: Optional[Iterable[str]] = None, said: Iterable[str] = (),
           before: Optional[Mapping[str, Any]] = None, rules: Sequence[str] = ()) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """(operations, notes): each threshold step with a number nothing grounds is removed, and the thresholds with no
    number left go whole; a number that may be the person's stays and is noted. changed: the panels this write adds or changes, None for a new document. said: the person's own
    words in this conversation. before: panel id -> that panel of the base or the template. rules: the expressions of the
    alert rules the person may read. doc is not modified."""
    wanted = None if changed is None else set(changed)
    texts = list(said)
    numbers = said_numbers(texts)
    written = _written(texts, numbers)
    ops: List[Dict[str, Any]] = []
    notes: List[Dict[str, Any]] = []
    for pid, panel in plans.panels_of(doc).items():
        if wanted is not None and pid not in wanted:
            continue
        for tokens, thresholds, unit in _thresholds(panel):
            mode = str(thresholds.get("mode") or "absolute")
            steps = _list(thresholds.get("steps"))
            kept, dropped, unsure = [], [], []
            for n, step in enumerate(steps):
                t = _obj(step).get("value")
                if n == 0 and len(steps) > 1 and _number(t) and t == 0:
                    kept.append({k: v for k, v in step.items() if k != "value"})  # the colour under the first number, no threshold
                    continue
                if (not _number(t) or _was_said(t, unit, mode, numbers) or _had(t, unit, mode, (before or {}).get(pid))
                        or _by_kind(t, unit, mode, panel) or _ruled(t, unit, mode, panel, rules)):
                    kept.append(step)
                elif _may_be_said(t, written):
                    kept.append(step)
                    unsure.append(t)
                else:
                    dropped.append(t)
            if unsure:
                notes.append({"code": "threshold_unsure", "why": "not_sure_said", "panel": pid, "before": unsure})
            if not dropped:
                continue
            path = ("spec", "panels", pid, *tokens)
            if any(_number(_obj(s).get("value")) for s in kept):
                ops.append({"op": "replace", "path": _pointer(*path, "steps"), "value": kept})
            else:
                ops.append({"op": "remove", "path": _pointer(*path)})
            notes.append({"code": "threshold_removed", "why": "no_ground", "panel": pid, "before": dropped})
    return ops, notes
