"""What the code writes into a draft so the model need not: the minimum step, the places of the
panels and a shared read. Pure functions of the document.

fill answers JSON Patch operations and one note for each thing it changed. A new document takes the operations; a change
of a saved one takes them after its own. Only the panels named in `changed` are touched, and a value already written is
kept: running fill on its own result changes nothing.
"""
from __future__ import annotations

import copy
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.services.ai import dashboard_base, dashboard_pieces
from app.services.ai import dashboard_plan as plans
from app.services.ai.dashboard_signals import metric_names_of, panel_signals

MIN_STEP = "1m"  # the built-in templates' value
SLOW_MIN_STEP = "5m"  # a series that answered only in the window of this step

# --- the screen's rate window (frontend interval.ts minInterval, rateInterval, parseInterval) ----------------------------

_SECOND = 1_000_000_000
_GO_UNITS = {"ns": 1, "us": 1_000, "µs": 1_000, "μs": 1_000, "ms": 1_000_000, "s": _SECOND, "m": 60 * _SECOND, "h": 3600 * _SECOND}
_GO_PART = re.compile(r"([0-9]*(?:\.[0-9]*)?)(ns|us|µs|μs|ms|s|m|h)")
_DAY = 86400 * _SECOND
_DATE_UNITS = {"d": _DAY, "w": 7 * _DAY, "M": int(365.25 * _DAY) // 12, "y": int(365.25 * _DAY)}


# longer than any duration a screen can hold: a longer one is not read, so no number of hundreds of digits is worked out
_MAX_INTERVAL_CHARS = 32
# the screen's own interval (interval.ts screenMs): a number is seconds, else the first number and unit, the rest not read
_SCREEN_NUMBER = re.compile(r"\s*[-+]?[0-9]+(?:\.[0-9]*)?\s*")
_SCREEN_UNIT = re.compile(r"(-?[0-9]+(?:\.[0-9]+)?)(ms|[Mwdhmsy])")
_SCREEN_UNITS = {"y": 31536000 * _SECOND, "M": 2592000 * _SECOND, "w": 604800 * _SECOND, "d": 86400 * _SECOND,
                 "h": 3600 * _SECOND, "m": 60 * _SECOND, "s": _SECOND, "ms": _SECOND // 1000}


def screen_least(panel_interval: str, scraped: str) -> str:
    """The screen's lower limit of a panel's interval as written (queries.ts): the panel's smallest interval, else
    `scraped`, the longest scrape interval of its stores; "" where neither is set."""
    return re.sub(r"^\s*>=?\s*", "", panel_interval) or scraped


def screen_ns(written: str) -> int:
    """screen_least's text as the screen reads it: 15 s where it cannot, and never under 0."""
    if len(written) <= _MAX_INTERVAL_CHARS:
        if _SCREEN_NUMBER.fullmatch(written) and (number := float(written)):
            return max(0, int(number)) * _SECOND
        if m := _SCREEN_UNIT.match(written):
            return max(0, int(m.group(1).split(".")[0])) * _SCREEN_UNITS[m.group(2)]
    return 15 * _SECOND


def parse_interval(raw: str) -> Optional[int]:
    """Nanoseconds of <10m>, 10m, a bare number of seconds or a duration with d, w, M, y; None for anything else."""
    if len(raw) > _MAX_INTERVAL_CHARS:
        return None
    text = raw[1:] if raw.startswith("<") else raw
    text = text[:-1] if text.endswith(">") else text
    if re.fullmatch(r"[0-9]+", text):
        return int(text) * _SECOND
    if m := re.fullmatch(r"([0-9]+)([dwMy])", text):
        return int(m.group(1)) * _DATE_UNITS[m.group(2)]
    total, at = 0, 0
    while at < len(text):
        m = _GO_PART.match(text, at)
        if not m or not re.search(r"[0-9]", m.group(1)):
            return None
        total += int(float(m.group(1)) * _GO_UNITS[m.group(2)])
        at = m.end()
    return total if at else None


def rate_window(min_step: str = "", interval_ms: int = 0) -> int:
    """The $__rate_interval the screen writes, in nanoseconds: max(interval + min step, 4 x min step), the min step 15 s
    when none is written (the screen's scrape interval) and interval_ms the screen's own interval, 0 for a short range.
    A min step that is no interval gives 0, as on the screen."""
    if re.fullmatch(r"\$\{?__(rate_interval|interval)(_ms)?\}?", min_step or ""):
        min_step = ""  # the screen works these out from its own step, which is not known here
    d = parse_interval(min_step or "15s")
    if d is None:
        return 0
    return max(interval_ms * 1_000_000 + d, 4 * d)


def rate_min_step(min_step: str, every: str) -> str:
    """The min step the screen works $__rate_interval out from on a store that says how often it is scraped
    (storeScrape.ts rateMinStep): the longer of the two. With no interval, min_step as it was."""
    if not every:
        return min_step
    written = "" if re.fullmatch(r"\$\{?__(rate_interval|interval)(_ms)?\}?", min_step or "") else min_step
    if not written:
        return every
    step, scraped = parse_interval(written), parse_interval(every)
    if step is None or scraped is None:
        return min_step
    return every if step < scraped else min_step


def least_step(min_step: str, panel_least: str, scraped: str, every: str) -> str:
    """$__interval of a Prometheus query where the screen's is at least a minute (queries.ts, interval.ts promStep): the
    query's min step, else the panel's smallest interval, else `scraped`, the longest scrape interval of the panel's
    stores; `every` is the query's own store's. "1m" where that is shorter: the screen's width is not known here."""
    floor = None
    if min_step.startswith("-"):
        floor = 0  # the screen's step is then the range over the width alone
    elif not re.fullmatch(r"\$\{?__(rate_interval|interval)(_ms)?\}?", min_step) and min_step != "0s":
        floor = parse_interval(min_step) if min_step else None
    if floor is None:
        floor = screen_ns(screen_least(panel_least, scraped) or "15s")
    if re.fullmatch(r"\$\{?__rate_interval\}?", min_step):
        d = parse_interval(every or "15s") or 0
        floor = max(floor + d, 4 * d)
    seconds = -(-floor // _SECOND)
    if seconds <= 60:
        return "1m"
    for unit, size in (("y", 31536000), ("d", 86400), ("h", 3600), ("m", 60)):
        if seconds >= size and seconds % size == 0:
            return f"{seconds // size}{unit}"
    return f"{seconds}s"


def panel_rate_window(min_step: str, every: str, panel_least: str, scraped: str = "") -> int:
    """rate_window of a query on a store scraped `every`, in a panel whose smallest interval is `panel_least` and whose
    stores are scraped `scraped` at the longest: the screen adds its lower limit (screen_least) to the min step
    (interval.ts rateInterval)."""
    written = screen_least(panel_least, scraped)
    if not written:
        return rate_window(rate_min_step(min_step, every))
    least = screen_ns(written)
    step = rate_min_step("" if parse_interval(min_step or "") == 0 else min_step, every)
    # under 15 s with no scrape interval set, the screen's step is its width's, which is not known here
    if (re.fullmatch(r"\$\{?__interval\}?", min_step or "") and least > (parse_interval(every) or 0)
            and (every or least >= 15 * _SECOND)):
        step = f"{least // _SECOND}s"  # a min step of $__interval is the screen's own step, which the limit holds this long
    return rate_window(step, least // 1_000_000)


def go_duration(ns: int) -> str:
    """A whole number of seconds as Go writes it (4m0s), as the screen writes $__rate_interval."""
    seconds = ns // _SECOND
    if seconds == 0:
        return "0s"
    hours, rest = divmod(seconds, 3600)
    minutes, seconds = divmod(rest, 60)
    return (f"{hours}h{minutes}m" if hours else f"{minutes}m" if minutes else "") + f"{seconds}s"


# --- places -------------------------------------------------------------------------------------------------------------

GRID = 24
# The size a new panel starts at in the editor (frontend edit/layoutEdit.ts START_SIZES), any other kind 12 by 8.
START_SIZES = {
    "stat": (6, 4), "gauge": (6, 6), "bargauge": (12, 6), "timeseries": (12, 8), "table": (12, 8), "logs": (24, 10),
    "traces": (24, 10), "text": (12, 4), "heatmap": (12, 8), "histogram": (12, 8), "barchart": (12, 8), "piechart": (8, 8),
    "state-timeline": (24, 8), "status-history": (24, 8), "datagrid": (12, 8), "alertlist": (12, 8), "dashlist": (8, 8),
    "annolist": (12, 8), "nodeGraph": (12, 10), "issues": (12, 8), "boxplot": (12, 8), "hostmap": (12, 8),
    "flamegraph": (24, 10), "canvas": (12, 8), "geomap": (12, 8), "slo": (8, 6),
}
NUMBER_KINDS = ("stat", "gauge")  # one number: the first line
_SIGNAL_ORDER = ("requests", "errors", "latency", "saturation", "cpu", "memory", "disk", "network", "restarts",
                 "not_ready", "logs", "traces")


def _obj(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


def _pointer(*tokens: Any) -> str:
    return "".join("/" + str(t).replace("~", "~0").replace("/", "~1") for t in tokens)


def _full_line(panel: Dict[str, Any]) -> bool:
    repeat = _obj(panel.get("repeat"))
    return bool(repeat.get("variable")) and repeat.get("direction") != "v"


def _signal(panel: Dict[str, Any]) -> str:
    found = panel_signals(panel)
    return next((s for s in _SIGNAL_ORDER if s in found), "")


def _places(panels: Dict[str, Dict[str, Any]], ids: List[str], top: int) -> List[Dict[str, Any]]:
    """Cells for these panels from line `top` down: the one-number panels first, then the rest in the document's order (by
    signal when there are more than three signals and more than seven panels). Each line is spread over the whole width
    at one height, so there is no gap and no overlap."""
    groups = {pid: _signal(panels[pid]) for pid in ids}
    if len(ids) > 7 and len(set(groups.values()) - {""}) > 3:
        ids = sorted(ids, key=lambda p: _SIGNAL_ORDER.index(groups[p]) if groups[p] else len(_SIGNAL_ORDER))
    else:
        groups = dict.fromkeys(ids, "")
    ordered = sorted(ids, key=lambda p: panels[p].get("kind") not in NUMBER_KINDS)  # a stable sort keeps the order

    lines: List[List[Tuple[str, int, int]]] = []
    last: Optional[tuple] = None
    used = 0
    for pid in ordered:
        kind = str(panels[pid].get("kind") or "")
        w, h = START_SIZES.get(kind, (12, 8))
        if _full_line(panels[pid]):
            w = GRID
        number = kind in NUMBER_KINDS
        group = (number, "" if number else groups[pid])
        if not lines or group != last or used + w > GRID:
            lines.append([])
            used = 0
        lines[-1].append((pid, w, h))
        used, last = used + w, group

    out, y = [], top
    for line in lines:
        base, extra = divmod(GRID, len(line))
        height, x = max(h for _pid, _w, h in line), 0
        for n, (pid, _w, _h) in enumerate(line):
            width = base + (1 if n < extra else 0)
            out.append({"panel": pid, "x": x, "y": y, "w": width, "h": height})
            x += width
        y += height
    return out


def _cell(item: Any) -> Optional[tuple]:
    values = tuple(_obj(item).get(k, 0) for k in ("x", "y", "w", "h"))
    return values if all(isinstance(v, int) and not isinstance(v, bool) for v in values) else None


def _broken(items: List[Any]) -> bool:
    """Cells that overlap, leave the grid or have no size."""
    cells = [_cell(i) for i in items]
    if any(c is None or c[0] < 0 or c[1] < 0 or c[2] < 1 or c[3] < 1 or c[0] + c[2] > GRID for c in cells):
        return True
    return any(a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]
               for n, a in enumerate(cells) for b in cells[n + 1:])


def _layout_ops(doc: Dict[str, Any], targets: List[str], new: bool, keep_layout: bool) -> Tuple[list, list]:
    panels = plans.panels_of(doc)
    layout = plans.spec_of(doc).get("layout")
    items = _list(_obj(layout).get("items"))
    placed = plans.placed(doc)
    unplaced = [pid for pid in targets if pid not in placed]
    # a new document whose own cells cannot be drawn is laid again, unless the person said where the panels go
    if new and not keep_layout and not _obj(layout).get("rows") and items and _broken(items):
        ids = [pid for pid in panels if pid in {_obj(i).get("panel") for i in items} or pid in unplaced]
        return ([{"op": "replace", "path": "/spec/layout/items", "value": _places(panels, ids, 0)}],
                [{"code": "laid_out_again", "panels": ids}])
    if not unplaced:
        return [], []
    rows = [_obj(r) for r in _list(_obj(layout).get("rows"))]  # a row may hold its panels itself: below those too
    held = [c for c in map(_cell, [*items, *(i for r in rows for i in _list(r.get("items")))]) if c]
    bottom = max([c[1] + c[3] for c in held] + [r["y"] + 1 for r in rows if isinstance(r.get("y"), int)], default=0)
    cells = _places(panels, unplaced, bottom)
    if not isinstance(layout, dict):
        ops = [{"op": "add", "path": "/spec/layout", "value": {"items": cells}}]
    elif not isinstance(layout.get("items"), list):
        ops = [{"op": "add", "path": "/spec/layout/items", "value": cells}]
    else:
        ops = [{"op": "add", "path": "/spec/layout/items/-", "value": cell} for cell in cells]
    return ops, [{"code": "placed", "panels": unplaced}]


def line_gaps(doc: Dict[str, Any]) -> bool:
    """Whether a line of the layout stops short of the grid's width."""
    return bool(_widened(doc, ()))


def _widened(doc: Dict[str, Any], words: Iterable[str]) -> List[Tuple[tuple, Dict[str, int]]]:
    """(path of a cell, its x and w) for the cells of each line that stops short of the width, spread over it in their
    order and in proportion. A line is left where another cell stands in its height, where the person's words hold one of
    its widths, where the screen lays the panels out itself, and where the cells cannot be read or already overlap."""
    layout = _obj(plans.spec_of(doc).get("layout"))
    words = list(words)
    holders = [(("spec", "layout"), layout)]
    holders += [(("spec", "layout", "rows", r), _obj(row)) for r, row in enumerate(_list(layout.get("rows")))]
    out = []
    for path, holder in holders:
        items = _list(holder.get("items"))
        if not items or holder.get("auto") or layout.get("auto") or _broken(items):
            continue
        cells = [_cell(i) for i in items]
        for y in sorted({c[1] for c in cells}):
            line = sorted((n for n, c in enumerate(cells) if c[1] == y), key=lambda n: cells[n][0])
            total, end = sum(cells[n][2] for n in line), y + max(cells[n][3] for n in line)
            if total >= GRID or any(n not in line and c[1] < end and y < c[1] + c[3] for n, c in enumerate(cells)):
                continue
            if any(re.search(rf"(?<![A-Za-z0-9_.-]){cells[n][2]}(?![A-Za-z0-9_.])", text or "") for n in line for text in words):
                continue
            widths = {n: cells[n][2] * GRID // total for n in line}
            most = sorted(line, key=lambda n: -(cells[n][2] * GRID % total))
            for n in most[:GRID - sum(widths.values())]:
                widths[n] += 1
            x = 0
            for n in line:
                out.append(((*path, "items", n), {"x": x, "w": widths[n]}))
                x += widths[n]
    return out


def _width_ops(doc: Dict[str, Any], words: Iterable[str]) -> Tuple[list, list]:
    found = _widened(doc, words)
    ops = [{"op": "add", "path": _pointer(*path, member), "value": value} for path, cell in found for member, value in cell.items()]
    if not ops:
        return [], []
    layout = plans.spec_of(doc)["layout"]
    ids = []
    for path, _cells in found:
        holder = layout if len(path) == 4 else layout["rows"][path[3]]
        ids.append(str(_obj(holder["items"][path[-1]]).get("panel") or ""))
    return ops, [{"code": "line_widened", "panels": ids}]


# --- the fill -----------------------------------------------------------------------------------------------------------

_STEP_BUILTINS = ("__rate_interval", "__interval", "__rate_interval_ms", "__interval_ms")
# A panel that reads its own time or points: its read is not another panel's.
_OWN_READ = ("timeFrom", "timeShift", "maxDataPoints", "interval")


def _uses_step(expr: str) -> bool:
    return any((m.group("a") or m.group("b") or m.group("c")) in _STEP_BUILTINS for m in plans._REF.finditer(expr))


def _saved(before: Any, pid: str) -> List[Tuple[str, str]]:
    """(refId, expr) of the queries the saved panel already had: a change of something else leaves them as they are."""
    return [(str(q.get("refId") or ""), str(q.get("expr") or "")) for q in map(_obj, _list(_obj(_obj(before).get(pid)).get("queries")))]


def _step_ops(panels, targets, slow, before=None) -> Tuple[list, list]:
    ops, notes = [], []
    for pid in targets:
        saved = _saved(before, pid)
        for n, q in enumerate(_list(panels[pid].get("queries"))):
            q = _obj(q)
            if (q.get("store") or "prometheus") != "prometheus" or q.get("minStep") or _obj(q.get("ext")).get("sharedFrom"):
                continue
            if not _uses_step(str(q.get("expr") or "")):
                continue
            ref = str(q.get("refId") or "")
            if (ref, str(q.get("expr") or "")) in saved:
                continue
            is_slow = (pid, ref) in slow
            step = SLOW_MIN_STEP if is_slow else MIN_STEP
            ops.append({"op": "add", "path": _pointer("spec", "panels", pid, "queries", n, "minStep"), "value": step})
            notes.append({"code": "min_step", "why": "slow_series" if is_slow else "rate_window", "panel": pid, "ref": ref, "after": step})
    return ops, notes


# a rate over one fixed window, `rate(x{...}[1m])`; a variable's or a subquery's window is left as written
_RATE = re.compile(r"\b(?:rate|irate)\s*\(")
_FIXED_WINDOW = re.compile(r"\[((?:\d+(?:ms|[smhd]))+)\]")
# the other functions that read a window: of these a difference needs two samples in it, the rest one
_OTHER_RANGE = re.compile(r"\b(?:increase|delta|idelta|deriv|predict_linear|changes|resets|[a-z]+_over_time)\s*\(")
_NEEDS_TWO = ("increase", "delta", "idelta", "deriv", "predict_linear")
# where how often the store is collected is not set, a window under this (the screen's $__rate_interval at MIN_STEP) is
# one a longer read can be tried for; it is not thereby too short
UNSEEN_WINDOW = 4 * 60 * 1_000_000_000


def _window_starts(expr: str) -> List[int]:
    """For each place of a query, taken as outside a string: where the first bracket after it stands when that is a "[",
    else -1. Worked out from the end, so each place is read once."""
    end = len(expr)
    out, within = [-1] * (end + 2), [-1] * (end + 2)  # within: the same for a place taken as inside a string
    for i in range(end - 1, -1, -1):
        c = expr[i]
        if c == '"':
            out[i], within[i] = within[i + 1], out[i + 1]
            continue
        out[i] = i if c == "[" else -1 if c in "()]" else out[i + 1]
        if c != "\\":
            within[i] = within[i + 1]
        elif expr[i + 1:i + 2] != "\n":  # no string holds a backslash at the end of a line
            within[i] = within[i + 2]
    return out


def window_of(query: Any, saved: list, scrape: Optional[Dict[str, str]], unseen: bool = False) -> Optional[Tuple[str, str]]:
    """(the query with $__rate_interval, the window it had) where a rate window of it is too short to hold two samples of
    its store (`scrape`, by source); the screen works that variable out from how often the store is scraped. None for
    a query the panel had (`saved`), another store's and one with no such window. unseen: also where the collection
    interval is not set, for a window under UNSEEN_WINDOW."""
    q = _obj(query)
    expr, ref = str(q.get("expr") or ""), str(q.get("refId") or "")
    every = scraped_ns(q, scrape)
    if (q.get("store") or "prometheus") != "prometheus" or (not every and not unseen) or (ref, expr) in saved:
        return None
    return _rewritten(expr, _RATE, lambda _function: 2 * every if every else UNSEEN_WINDOW)


def scraped_ns(query: Any, scrape: Optional[Dict[str, str]]) -> int:
    """How often the query's store is collected, in nanoseconds; 0 where that is not set."""
    return parse_interval(str((scrape or {}).get(str(_obj(query).get("source") or ""), ""))) or 0


def other_window_of(query: Any, saved: list, scrape: Optional[Dict[str, str]]) -> Optional[Tuple[str, str]]:
    """window_of for a function that is no rate (increase, delta, the _over_time ones): written with $__rate_interval its
    number would be another one, so the answer is only for a read that tries it and for the words about it."""
    q = _obj(query)
    expr, ref = str(q.get("expr") or ""), str(q.get("refId") or "")
    every = scraped_ns(q, scrape)
    if (q.get("store") or "prometheus") != "prometheus" or (ref, expr) in saved:
        return None
    return _rewritten(expr, _OTHER_RANGE, lambda function: UNSEEN_WINDOW if not every else 2 * every
                      if function in _NEEDS_TWO else every)


def _rewritten(expr: str, functions: "re.Pattern[str]", least: Callable[[str], int]) -> Optional[Tuple[str, str]]:
    """(the query with $__rate_interval for each window of `functions` shorter than `least` of the function, the first
    such window); None when there is none."""
    starts = _window_starts(expr)
    written: List[str] = []
    at, had, read = 0, "", set()
    for rate in functions.finditer(expr):
        start = starts[rate.end()]
        if rate.start() < at or start < 0 or start in read:
            continue
        read.add(start)
        found = _FIXED_WINDOW.match(expr, start)
        if not found:
            continue
        window = parse_interval(found.group(1))
        short = window is not None and window < least(rate.group().split("(")[0].strip())
        written += [expr[at:start], "[$__rate_interval]" if short else found.group()]
        at, had = found.end(), had or (found.group(1) if short else "")
    return ("".join([*written, expr[at:]]), had) if had else None


def _window_ops(panels, targets, scrape, wide: set, before=None) -> Tuple[list, list]:
    """The queries the check found answering only with a wider window (`wide`: (panel, refId)), written that way."""
    ops, notes = [], []
    for pid in targets:
        saved = _saved(before, pid)
        for n, q in enumerate(_list(panels[pid].get("queries"))):
            ref = str(_obj(q).get("refId") or "")
            found = window_of(q, saved, scrape, unseen=True) if (pid, ref) in wide else None
            if found:
                ops.append({"op": "replace", "path": _pointer("spec", "panels", pid, "queries", n, "expr"), "value": found[0]})
                code = "window_widened" if scraped_ns(q, scrape) else "window_empty"
                notes.append({"code": code, "panel": pid, "ref": ref, "before": found[1]})
    return ops, notes


def _share_ops(doc, targets, before=None) -> Tuple[list, list]:
    """A query written twice reads once (ext.sharedFrom) where the two panels are drawn at one width the same way."""
    panels = plans.panels_of(doc)
    widths = {_obj(i).get("panel"): _obj(i).get("w") for i in _list(_obj(plans.spec_of(doc).get("layout")).get("items"))}

    def alike(pid: str) -> bool:
        panel = panels.get(pid, {})
        return (panel.get("kind") != "stat" and not panel.get("repeat") and not panel.get("libraryPanel")
                and not any(_obj(panel.get("ext")).get(k) for k in _OWN_READ))

    ops, notes = [], []
    for found in plans.duplicate_queries(doc):
        pid, source = found["panel"], found["sharedFrom"]["panel"]
        if pid not in targets or not (alike(pid) and alike(source)) or widths.get(pid) is None or widths.get(pid) != widths.get(source):
            continue
        for n, q in enumerate(_list(panels[pid].get("queries"))):
            if str(_obj(q).get("refId")) != found["refId"] or _obj(_obj(q).get("ext")).get("sharedFrom"):
                continue
            if (found["refId"], str(q.get("expr") or "")) in _saved(before, pid):
                continue
            at = ("spec", "panels", pid, "queries", n, "ext")
            if isinstance(q.get("ext"), dict):
                ops.append({"op": "add", "path": _pointer(*at, "sharedFrom"), "value": found["sharedFrom"]})
            else:
                ops.append({"op": "add", "path": _pointer(*at), "value": {"sharedFrom": found["sharedFrom"]}})
            notes.append({"code": "shared", "why": "same_query", "panel": pid, "ref": found["refId"], "after": found["sharedFrom"]})
    return ops, notes


def fill(doc: Any, *, changed: Optional[Iterable[str]] = None, slow: Iterable[Tuple[str, str]] = (),
         keep_layout: bool = False, before: Any = None, scrape: Optional[Dict[str, str]] = None,
         wide: Iterable[Tuple[str, str]] = (), words: Iterable[str] = ()) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """(operations, notes) for a document. changed: the panels this write adds or changes, None for a new document.
    slow: (panel, refId) of queries the check found only in the slow step's window; wide: of those it found only with a
    wider rate window. keep_layout: the person said where
    the panels go, so their cells are not laid again. before: the saved panels by id, what they already had is left as it
    is. words: the person's, whose widths a new document's lines keep. doc is not modified."""
    panels = plans.panels_of(doc)
    wanted = None if changed is None else set(changed)
    targets = [pid for pid in panels if wanted is None or pid in wanted]
    ops, notes = _window_ops(panels, targets, scrape, set(wide), before)
    widened = plans.panels_of(plans.apply_patch(doc, ops)) if ops else panels
    more, said = _step_ops(widened, targets, set(slow), before)
    ops, notes = ops + more, notes + said
    more, said = _layout_ops(doc, targets, wanted is None, keep_layout)
    ops, notes = ops + more, notes + said
    if wanted is None:  # a board's own layout is not touched
        more, said = _width_ops(plans.apply_patch(doc, ops), words)
        ops, notes = ops + more, notes + said
    # the shared reads are found on the document as filled: the step is part of what makes two reads one
    more, said = _share_ops(plans.apply_patch(doc, ops), set(targets), before)
    return ops + more, notes + said


# --- a template's panel ("from": "<template>/<panel>") -------------------------------------------------------------------

_OWN_MEMBERS = ("title", "description")  # what the model may write beside "from"


def wants_templates(doc: Any) -> bool:
    return any(isinstance(p.get("from"), str) and p["from"] not in dashboard_pieces.REFS for p in plans.panels_of(doc).values())


def _value(current: Any) -> Any:
    """A first value as the model wrote it, in the shape a saved variable holds."""
    return current if isinstance(current, dict) else {"text": current, "value": current}


def _meaning(variable: Dict[str, Any]) -> Dict[str, Any]:
    """What makes two variables of one name the same one: everything but the value picked and the words shown."""
    return {k: v for k, v in variable.items() if k not in ("current", "label")}


def _read_by(panel: Dict[str, Any], variables: Dict[str, Any]) -> set:
    """The template's variables a panel reads, those they read among them."""
    found = dashboard_base._reads(panel) & set(variables)
    while more := {n for f in found for n in dashboard_base._reads(variables[f]) if n in variables} - found:
        found |= more
    return found


def expand(doc: Any, templates: Any, *, names: Optional[Iterable[str]] = None,
           keep: Optional[Dict[str, Any]] = None, held: Any = None) -> Tuple[Any, Dict[str, Dict[str, Any]], List[Dict[str, Any]], List[str]]:
    """Each panel that names a template panel ("from") made that panel, with the variables it reads.

    Answers (the document, {panel id: {template, title, panel}} of the panels taken, the panels not put, the problems
    that stop the write). A panel is not put when a metric it needs is not among `names` (every metric of the cluster;
    None when that is not known, and then the check's reads decide): a panel of `keep` (the document being changed) stays
    as it was, any other leaves with its place. A name no template has, or a variable of the same name with another
    meaning, is a problem. doc is not modified."""
    by_ref = {}
    for t in templates if isinstance(templates, list) else []:
        spec = _obj(_obj(_obj(t).get("dashboard")).get("spec"))
        for pid, panel in _obj(spec.get("panels")).items():
            by_ref[f'{t.get("id")}/{pid}'] = (t, spec, _obj(panel))
    out = copy.deepcopy(doc)
    panels = _obj(plans.spec_of(out).get("panels"))  # written in place: panels_of answers a copy
    have = None if names is None else set(names)
    taken: Dict[str, Dict[str, Any]] = {}
    not_put: List[Dict[str, Any]] = []
    problems: List[str] = []
    declared = {str(v.get("name")): v for v in map(_obj, _list(plans.spec_of(out).get("variables")))}
    added: Dict[str, Dict[str, Any]] = {}  # template variables this write brings, by name
    for pid, mine in list(panels.items()):
        ref = mine.get("from") if isinstance(mine, dict) else None
        if not isinstance(ref, str) or ref in dashboard_pieces.REFS:
            continue
        if ref not in by_ref:
            problems.append(f"panel {pid}: no template panel is called {ref[:100]!r}: use one of the listed `template/panel` names, or write the queries")
            continue
        template, spec, panel = by_ref[ref]
        optional = set(_list(template.get("optional")))
        needed = {n for q in map(_obj, _list(panel.get("queries"))) for n in metric_names_of(str(q.get("expr") or ""))}
        missing = sorted(needed - optional - have) if have is not None else []
        if missing:
            not_put.append({"panel": pid, "from": ref, "title": str(mine.get("title") or panel.get("title") or pid), "metrics": missing})
            if keep and pid in keep:
                panels[pid] = copy.deepcopy(keep[pid])
            else:
                del panels[pid]
            continue
        theirs = {v["name"]: v for v in map(_obj, _list(spec.get("variables"))) if isinstance(v.get("name"), str)}
        wanted = _read_by(panel, theirs)
        clash = []
        for name, definition in theirs.items():
            if name not in wanted:
                continue
            written = declared.get(name)
            first_value_only = written is not None and "kind" not in written and set(written) <= {"name", "current", "label"}
            other = added.get(name)
            if other is None and written is not None and not first_value_only:
                other = written
            if other is not None and not plans._equal(_meaning(other), _meaning(definition)):
                clash.append(name)
        if clash:
            problems.append(f"panel {pid}: {ref} reads the variable {', '.join('$' + n for n in clash)}, and the dashboard already "
                            "has one of that name that means something else: write this panel's queries yourself")
            continue
        for name, definition in theirs.items():
            if name not in wanted or name in added:
                continue
            written = declared.get(name)
            if written is None:
                added[name] = copy.deepcopy(definition)
            elif "kind" not in written:
                value = copy.deepcopy(definition)
                if "current" in written:
                    value["current"] = _value(written["current"])
                if "label" in written:
                    value["label"] = written["label"]
                added[name] = value
        panels[pid] = {**copy.deepcopy(panel), **{k: mine[k] for k in _OWN_MEMBERS if isinstance(mine.get(k), str) and mine[k]}}
        taken[pid] = {"template": str(template.get("id")), "title": str(template.get("title") or template.get("id")), "panel": panel,
                      "ignored": sorted(str(k)[:40] for k in mine if k not in ("from", *_OWN_MEMBERS))[:8]}
    spec = out.get("spec") if isinstance(out, dict) else None
    if isinstance(spec, dict):
        if added:
            # a template's variable reads only those before it: theirs keep the template's order, after the document's own
            own = [v for v in _list(spec.get("variables")) if str(_obj(v).get("name")) not in added]
            spec["variables"] = own + list(added.values())
        dashboard_pieces.drop_cells(spec.get("layout"), {r["panel"] for r in not_put if r["panel"] not in panels}, held)
    return out, taken, not_put, problems


def unset_values(written: Any, doc: Any) -> Tuple[List[str], List[str]]:
    """The query variables the templates brought that have no first value and no All, so the screen opens on the first of
    their list: (those the template requires the person to choose, the others). written: the document before."""
    own = {str(_obj(v).get("name")) for v in _list(plans.spec_of(written).get("variables")) if "kind" in _obj(v)}
    required, other = [], []
    for variable in map(_obj, _list(plans.spec_of(doc).get("variables"))):
        name = str(variable.get("name"))
        if name in own or variable.get("kind") != "query" or variable.get("includeAll"):
            continue
        # null, an empty list, and All where the variable has none: the screen opens on the first of the list
        values = [v for v in plans._plain_values(variable.get("current")) if v and plans._usable(v)]
        if values and "$__all" not in values:
            continue
        (required if _obj(variable.get("ext")).get("required") else other).append(name)
    return required, other


def drop_unread_values(doc: Any) -> Tuple[Any, List[str]]:
    """A variable written as a first value alone (no kind) is one a template panel was to bring. One nothing reads leaves,
    as its panel was not put; one that is read has no definition: (the document, those names). doc is not modified."""
    out = copy.deepcopy(doc)
    spec = _obj(plans.spec_of(out))
    variables = _list(spec.get("variables"))
    bare = {str(_obj(v).get("name")) for v in variables if "kind" not in _obj(v)}
    if not bare:
        return doc, []
    layout = _obj(spec.get("layout"))
    repeated = {_obj(_obj(x).get("repeat")).get("variable")
                for x in [*_obj(spec.get("panels")).values(), *_list(layout.get("rows"))]}
    read = dashboard_base._reads([spec.get("panels"), layout, [v for v in variables if "kind" in _obj(v)]]) | repeated
    missing = sorted(bare & read)
    spec["variables"] = [v for v in variables if str(_obj(v).get("name")) not in bare - read]
    return out, missing
