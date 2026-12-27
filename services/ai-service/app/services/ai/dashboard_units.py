"""The units a panel's number is drawn in, held by tests/test_dashboard_units.py to the console's list (format.ts, as
dashboards-service's import keeps it), and the check that a write names one of them."""
from __future__ import annotations

import difflib
import re
from typing import Any, Dict, List

from app.services.ai import dashboard_plan as plans

# id -> the words a person or a model may write it by
UNITS = {
    "none": "", "string": "text", "short": "number count", "percent": "percent percentage 0-100", "percentunit": "percent ratio fraction 0-1",
    "bytes": "bytes IEC", "decbytes": "bytes SI", "bits": "bits IEC", "decbits": "bits SI", "kbytes": "kilobytes KiB", "mbytes": "megabytes MiB",
    "gbytes": "gigabytes GiB", "tbytes": "terabytes TiB", "deckbytes": "kilobytes KB", "decmbytes": "megabytes MB", "decgbytes": "gigabytes GB",
    "binBps": "bytes per second IEC", "Bps": "bytes per second SI", "binbps": "bits per second IEC", "bps": "bits per second SI",
    "reqps": "requests per second", "rps": "reads per second", "wps": "writes per second", "iops": "io operations per second",
    "ops": "operations per second", "cps": "counts per second", "pps": "packets per second", "eps": "events per second", "locale": "locale",
    "ns": "nanoseconds", "µs": "microseconds us", "ms": "milliseconds", "s": "seconds", "m": "minutes", "h": "hours", "d": "days",
    "hertz": "hertz Hz", "celsius": "celsius degrees", "bool": "boolean true false", "bool_yes_no": "boolean yes no", "bool_on_off": "boolean on off",
}
# the console writes what follows these as the person wants it
PREFIXES = ("suffix:", "prefix:", "si:", "count:")


def _tokens(text: str) -> List[str]:
    text = re.sub(r"/\s*s(?:ec)?\b|\bpersec\b", " per second", text.lower())
    return [t[:-1] if len(t) > 3 and t.endswith("s") else t for t in re.findall(r"[a-zµ]+", text)]


def nearest(unit: str) -> List[str]:
    """The units closest to one that is not drawn, at most three."""
    asked = _tokens(unit)
    scored = []
    for n, (ident, words) in enumerate(UNITS.items()):
        known = _tokens(words)
        hit = sum(1 for a in asked if any(a == k or (min(len(a), len(k)) >= 3 and (a.startswith(k) or k.startswith(a))) for k in known))
        if ident.lower() == unit.lower():
            hit = len(asked) + 1
        if hit:
            scored.append((-hit, abs(len(known) - len(asked)), n, ident))
    found = [ident for *_, ident in sorted(scored)]
    return (found or difflib.get_close_matches(unit, list(UNITS), 3, 0.4))[:3]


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
    """A problem for each unit this write puts in that the console draws no number by. A unit the panel already had is
    not the write's to change."""
    old = plans.panels_of(before) if before is not None else {}
    out = []
    for pid, panel in plans.panels_of(doc).items():
        had = {unit for _, unit in _written(old.get(pid))}
        for at, unit in _written(panel):
            if unit in UNITS or unit in had or unit.startswith(PREFIXES):
                continue
            close = ", ".join(nearest(unit))
            out.append({"path": f"/spec/panels/{pid}/{at}", "message": (
                f"{unit[:40]!r} is not a unit the screens draw. " + (f"Closest: {close}. " if close else "")
                + f"Units: {', '.join(UNITS)}; suffix:<text> writes a word of your own after the number.")})
    return out
