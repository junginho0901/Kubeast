"""A unit written by another name than the one the screens draw it by. A unit no name here means is left as written:
the screens write it after the number (frontend valueFormat.ts)."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.ai import dashboard_plan as plans

# the ids the screens draw (format.ts, as dashboards-service's import keeps it)
UNITS = frozenset((
    "none", "string", "short", "percent", "percentunit", "bytes", "decbytes", "bits", "decbits", "kbytes", "mbytes", "gbytes", "tbytes",
    "deckbytes", "decmbytes", "decgbytes", "binBps", "Bps", "binbps", "bps", "reqps", "rps", "wps", "iops", "ops", "cps", "pps", "eps",
    "locale", "ns", "µs", "ms", "s", "m", "h", "d", "hertz", "celsius", "bool", "bool_yes_no", "bool_on_off",
))
# symbols whose capitals carry the meaning (B bytes, b bits)
_SYMBOLS = {
    "B/s": "Bps", "b/s": "bps", "KiB": "kbytes", "MiB": "mbytes", "GiB": "gbytes", "TiB": "tbytes", "KB": "deckbytes", "kB": "deckbytes",
    "MB": "decmbytes", "GB": "decgbytes", "Hz": "hertz", "°C": "celsius", "μs": "µs", "%": "percent",
}
# words, in any case
_WORDS = {
    **{name: unit for unit, names in {
        "s": "second seconds sec secs", "ms": "millisecond milliseconds msec msecs", "µs": "microsecond microseconds us",
        "ns": "nanosecond nanoseconds", "m": "minute minutes min mins", "h": "hour hours hr hrs", "d": "day days",
        "bytes": "byte", "percent": "percentage",
        # the id rps is reads a second ("rd/s"); written in capitals it is requests a second
        "reqps": "rps",
    }.items() for name in names.split()},
    **{f"{what}{per}": unit for what, unit in (("request", "reqps"), ("requests", "reqps"), ("req", "reqps"), ("operations", "ops"),
                                               ("ops", "ops"), ("packets", "pps"), ("events", "eps"), ("reads", "rps"),
                                               ("writes", "wps"), ("bytes", "Bps"), ("bits", "bps"))
       for per in ("/s", "/sec", " per second")},
}


# ids one capital apart from another: BPS says neither bits nor bytes
_EITHER = frozenset(("bps", "binbps"))


def same_as(unit: str) -> Optional[str]:
    """The id the screens draw a unit by, where `unit` is another name of the same one."""
    name = " ".join(unit.split())
    if name in UNITS or name.startswith(("suffix:", "prefix:", "si:", "count:")):
        return None
    return _SYMBOLS.get(name) or _WORDS.get(name.lower()) or (name.lower() if len(name) > 1 and name.lower() in UNITS - _EITHER else None)


def _written(panel: Any) -> List[tuple]:
    """(where, unit) of every unit a panel writes."""
    panel = panel if isinstance(panel, dict) else {}
    defaults = panel.get("fieldDefaults") if isinstance(panel.get("fieldDefaults"), dict) else {}
    out = [("fieldDefaults/unit", defaults.get("unit"))]
    for n, override in enumerate(panel.get("overrides") if isinstance(panel.get("overrides"), list) else []):
        put = override.get("set") if isinstance(override, dict) else None
        if isinstance(put, dict):
            out.append((f"overrides/{n}/set/unit", put.get("unit")))
    return [(at, unit) for at, unit in out if isinstance(unit, str) and unit]


def problems(doc: Any, before: Any = None) -> List[Dict[str, str]]:
    """A problem for each unit this write puts in by another name than the screens'. A unit the panel already had is
    not the write's to change."""
    old = plans.panels_of(before) if before is not None else {}
    out = []
    for pid, panel in plans.panels_of(doc).items():
        had = {unit for _, unit in _written(old.get(pid))}
        for at, unit in _written(panel):
            if unit not in had and (same := same_as(unit)):
                out.append({"path": f"/spec/panels/{pid}/{at}",
                            "message": f"{unit[:40]!r} is drawn as unit {same!r}: write {same}."})
    return out
