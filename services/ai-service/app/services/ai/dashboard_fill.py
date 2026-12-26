"""What the code writes into a draft so the model need not: the minimum step, a unit the screen knows, the places of the
panels and a shared read. Pure functions of the document.

fill answers JSON Patch operations and one note for each thing it changed. A new document takes the operations; a change
of a saved one takes them after its own. Only the panels named in `changed` are touched, and a value already written is
kept: running fill on its own result changes nothing.
"""
from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai.dashboard_signals import panel_signals

MIN_STEP = "1m"  # the built-in templates' value
SLOW_MIN_STEP = "5m"  # a series that answered only in the window of this step

# --- the screen's rate window (frontend interval.ts minInterval, rateInterval, parseInterval) ----------------------------

_SECOND = 1_000_000_000
_GO_UNITS = {"ns": 1, "us": 1_000, "µs": 1_000, "μs": 1_000, "ms": 1_000_000, "s": _SECOND, "m": 60 * _SECOND, "h": 3600 * _SECOND}
_GO_PART = re.compile(r"([0-9]*(?:\.[0-9]*)?)(ns|us|µs|μs|ms|s|m|h)")
_DAY = 86400 * _SECOND
_DATE_UNITS = {"d": _DAY, "w": 7 * _DAY, "M": int(365.25 * _DAY) // 12, "y": int(365.25 * _DAY)}


def parse_interval(raw: str) -> Optional[int]:
    """Nanoseconds of <10m>, 10m, a bare number of seconds or a duration with d, w, M, y; None for anything else."""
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


def go_duration(ns: int) -> str:
    """A whole number of seconds as Go writes it (4m0s), as the screen writes $__rate_interval."""
    seconds = ns // _SECOND
    if seconds == 0:
        return "0s"
    hours, rest = divmod(seconds, 3600)
    minutes, seconds = divmod(rest, 60)
    return (f"{hours}h{minutes}m" if hours else f"{minutes}m" if minutes else "") + f"{seconds}s"


# --- units --------------------------------------------------------------------------------------------------------------

# The units the panels know how to write (frontend format.ts UNITS and its prefixes), "" for none.
KNOWN_UNITS = frozenset((
    "none short percent percentunit bytes decbytes bits decbits kbytes mbytes bps Bps binBps binbps reqps rps wps iops ops "
    "cps pps eps locale s ms µs ns m h d hertz celsius string gbytes tbytes deckbytes decmbytes decgbytes bool bool_yes_no "
    "bool_on_off").split()) | {""}
UNIT_PREFIXES = ("suffix:", "prefix:", "si:", "count:")
UNKNOWN_UNIT_AS = "short"


def known_unit(unit: str) -> bool:
    return unit in KNOWN_UNITS or unit.startswith(UNIT_PREFIXES)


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
    bottom = max((c[1] + c[3] for c in map(_cell, items) if c), default=0)
    cells = _places(panels, unplaced, bottom)
    if not isinstance(layout, dict):
        ops = [{"op": "add", "path": "/spec/layout", "value": {"items": cells}}]
    elif not isinstance(layout.get("items"), list):
        ops = [{"op": "add", "path": "/spec/layout/items", "value": cells}]
    else:
        ops = [{"op": "add", "path": "/spec/layout/items/-", "value": cell} for cell in cells]
    return ops, [{"code": "placed", "panels": unplaced}]


# --- the fill -----------------------------------------------------------------------------------------------------------

_STEP_BUILTINS = ("__rate_interval", "__interval", "__rate_interval_ms", "__interval_ms")
# A panel that reads its own time or points: its read is not another panel's.
_OWN_READ = ("timeFrom", "timeShift", "maxDataPoints", "interval")


def _uses_step(expr: str) -> bool:
    return any((m.group("a") or m.group("b") or m.group("c")) in _STEP_BUILTINS for m in plans._REF.finditer(expr))


def _step_ops(panels, targets, slow) -> Tuple[list, list]:
    ops, notes = [], []
    for pid in targets:
        for n, q in enumerate(_list(panels[pid].get("queries"))):
            q = _obj(q)
            if (q.get("store") or "prometheus") != "prometheus" or q.get("minStep") or _obj(q.get("ext")).get("sharedFrom"):
                continue
            if not _uses_step(str(q.get("expr") or "")):
                continue
            ref = str(q.get("refId") or "")
            is_slow = (pid, ref) in slow
            step = SLOW_MIN_STEP if is_slow else MIN_STEP
            ops.append({"op": "add", "path": _pointer("spec", "panels", pid, "queries", n, "minStep"), "value": step})
            notes.append({"code": "min_step", "why": "slow_series" if is_slow else "rate_window", "panel": pid, "ref": ref, "after": step})
    return ops, notes


def _unit_ops(panels, targets) -> Tuple[list, list]:
    ops, notes = [], []
    for pid in targets:
        panel = panels[pid]
        found = [(("fieldDefaults", "unit"), _obj(panel.get("fieldDefaults")).get("unit"))]
        found += [(("overrides", n, "set", "unit"), _obj(_obj(o).get("set")).get("unit"))
                  for n, o in enumerate(_list(panel.get("overrides")))]
        for tokens, unit in found:
            if isinstance(unit, str) and not known_unit(unit):
                ops.append({"op": "replace", "path": _pointer("spec", "panels", pid, *tokens), "value": UNKNOWN_UNIT_AS})
                notes.append({"code": "unit", "why": "unknown_unit", "panel": pid, "before": unit[:40], "after": UNKNOWN_UNIT_AS})
    return ops, notes


def _share_ops(doc, targets) -> Tuple[list, list]:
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
            at = ("spec", "panels", pid, "queries", n, "ext")
            if isinstance(q.get("ext"), dict):
                ops.append({"op": "add", "path": _pointer(*at, "sharedFrom"), "value": found["sharedFrom"]})
            else:
                ops.append({"op": "add", "path": _pointer(*at), "value": {"sharedFrom": found["sharedFrom"]}})
            notes.append({"code": "shared", "why": "same_query", "panel": pid, "ref": found["refId"], "after": found["sharedFrom"]})
    return ops, notes


def fill(doc: Any, *, changed: Optional[Iterable[str]] = None, slow: Iterable[Tuple[str, str]] = (),
         keep_layout: bool = False) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """(operations, notes) for a document. changed: the panels this write adds or changes, None for a new document.
    slow: (panel, refId) of queries the check found only in the slow step's window. keep_layout: the person said where
    the panels go, so their cells are not laid again. doc is not modified."""
    panels = plans.panels_of(doc)
    wanted = None if changed is None else set(changed)
    targets = [pid for pid in panels if wanted is None or pid in wanted]
    ops, notes = _step_ops(panels, targets, set(slow))
    more, said = _unit_ops(panels, targets)
    ops, notes = ops + more, notes + said
    more, said = _layout_ops(doc, targets, wanted is None, keep_layout)
    ops, notes = ops + more, notes + said
    # the shared reads are found on the document as filled: the step is part of what makes two reads one
    more, said = _share_ops(plans.apply_patch(doc, ops), set(targets))
    return ops + more, notes + said
