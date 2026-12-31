"""The time a dashboard's panels read, worked out as the screens work it out: frontend modules/dashboards/timeRange.ts
(parseTime, resolveSpecRange) and timeCompare.ts (parseSpan, panelTime). Both are held to the same cases,
frontend/src/modules/dashboards/timeRange.cases.json.

A dashboard with no named time zone ("" or "browser") is shown in the viewer's zone, which the server does not know:
its roundings are made in UTC (Range.zone says which zone was used)."""
from __future__ import annotations

import math
import re
from calendar import monthrange
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional, Tuple
from zoneinfo import ZoneInfo

_UNIT_MS = {"s": 1000, "m": 60_000, "h": 3_600_000, "d": 86_400_000, "w": 604_800_000}
_SPAN_MS = {"ms": 1, **_UNIT_MS, "M": 2_592_000_000, "y": 31_536_000_000}
_STEP_MONTHS = {"M": 1, "Q": 3, "fQ": 3, "y": 12, "fy": 12}
_WEEK_START = {"sunday": 0, "monday": 1, "saturday": 6}
_STEP = re.compile(r"([+-])([0-9]*)(fy|fQ|[smhdwMyQ])|/(fy|fQ|[smhdwMyQ])")
_SPAN = re.compile(r"\s*([0-9]+(?:\.[0-9]+)?)\s*(ms|s|m|h|d|w|M|y)\s*")
_DELAY = re.compile(r"([0-9]+)(s|m|h|d)")
UNREAD_FROM = "the panel's own relative time {span} does not read and is not applied, as on the screen"
UNREAD_SHIFT = "the panel's own time shift {span} does not read and is not applied, as on the screen"
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_MS = timedelta(milliseconds=1)


class _Zone:
    def __init__(self, name: str):
        self.info = None
        self.name = "UTC"
        if name not in ("", "browser", "utc", "UTC"):
            try:
                self.info, self.name = ZoneInfo(name), name
            except Exception:  # a name this server does not know
                pass

    def offset(self, at_ms: int) -> int:
        if self.info is None:
            return 0
        return int((_EPOCH + at_ms * _MS).astimezone(self.info).utcoffset().total_seconds() * 1000)

    def wall(self, ms: int) -> datetime:
        return _EPOCH + (ms + self.offset(ms)) * _MS

    def instant(self, wall: datetime) -> int:
        """When the zone's clock shows the (UTC-read) wall time; across a change of offset the later offset wins."""
        w = (wall - _EPOCH) // _MS
        guess = w - self.offset(w - self.offset(w))
        return w - self.offset(guess)


def _months(wall: datetime, n: int) -> datetime:
    """wall moved by n months, a day the month reached does not have cut to its last one, as the screen cuts it."""
    year, month = divmod(wall.year * 12 + wall.month - 1 + n, 12)
    return wall.replace(year=year, month=month + 1, day=min(wall.day, monthrange(year, month + 1)[1]))


def _add(t: int, unit: str, n: int, zone: _Zone) -> int:
    months = _STEP_MONTHS.get(unit)
    if months:
        return zone.instant(_months(zone.wall(t), months * n))
    if unit in ("d", "w"):
        return zone.instant(zone.wall(t) + timedelta(days=(7 if unit == "w" else 1) * n))
    return t + n * _UNIT_MS[unit]


def _round(t: int, unit: str, up: bool, zone: _Zone, week_start: str, fiscal: int) -> int:
    d = zone.wall(t).replace(microsecond=0)
    day = d.replace(hour=0, minute=0, second=0)
    into = (d.month - 1 - fiscal) % 12
    if unit in ("h", "m", "s"):
        # an hour, minute or second starts where its own offset puts it: a wall-clock hour that comes twice is two hours
        past = t % 1000 + (d.second * 1000 if unit != "s" else 0) + (d.minute * 60000 if unit == "h" else 0)
        return t - past + _UNIT_MS[unit] - 1 if up else t - past
    if unit == "d":
        start = day
    elif unit == "w":
        sunday_based = (d.weekday() + 1) % 7
        start = day - timedelta(days=(sunday_based - _WEEK_START.get(week_start, 0)) % 7)
    else:
        first = day.replace(day=1)
        back = {"M": 0, "Q": (d.month - 1) % 3, "y": d.month - 1, "fy": into, "fQ": into % 3}[unit]
        start = _months(first, -back)
    begin = zone.instant(start)
    if not up:
        return begin
    # the next unit's start, found again: a day that begins at 01:00 (its midnight skipped) must not end at 01:00 too
    return _round(_add(begin, unit, 1, zone), unit, False, zone, week_start, fiscal) - 1


def parse_time(text: Any, now_ms: int, round_up: bool = False, zone: str = "", week_start: str = "", fiscal: int = 0) -> Optional[int]:
    """A time of a range in milliseconds, or None when it does not read."""
    s = str(text or "").strip()
    if not s:
        return None
    z = _Zone(zone)
    try:
        if s.startswith("now"):
            t, rest = now_ms, s[3:]
            while rest:
                m = _STEP.match(rest)
                if not m:
                    return None
                if m.group(4):
                    t = _round(t, m.group(4), round_up, z, week_start, max(0, min(int(fiscal or 0), 11)))
                else:
                    t = _add(t, m.group(3), int(m.group(2) or 1) * (-1 if m.group(1) == "-" else 1), z)
                rest = rest[m.end():]
            return t
        if re.fullmatch(r"[0-9]+", s):
            return int(s)
        at = datetime.fromisoformat(s)
        if at.tzinfo is None:
            # a date alone is UTC's, a date and time the viewer's zone's (Date.parse)
            return z.instant(at.replace(tzinfo=timezone.utc)) if len(s) > 10 else (at.replace(tzinfo=timezone.utc) - _EPOCH) // _MS
        return (at - _EPOCH) // _MS
    except (ValueError, OverflowError, KeyError):
        return None


def parse_span(text: Any) -> Optional[float]:
    """A duration as a panel's own time writes it (1h, 2d), in milliseconds; None for anything else."""
    m = _SPAN.fullmatch(text) if isinstance(text, str) else None
    return float(m.group(1)) * _SPAN_MS[m.group(2)] if m else None


_LAST_MS = 253_402_300_800_000  # the year 10000: past it no time of a range can be written


def written(*times_ms: int) -> bool:
    """Every time can be written as a date from 1970 to 9999; one that cannot (microseconds taken as milliseconds) is
    no time to read."""
    return all(0 <= t < _LAST_MS for t in times_ms)


def known_zone(name: str) -> bool:
    z = _Zone(name)
    return z.info is not None or name in ("", "browser", "utc", "UTC")


def date_text(ms: float, zone: str) -> Optional[str]:
    """A time in ms as the zone's clock with its offset, or None when no date is made of the number."""
    z = _Zone(zone)
    try:
        wall, off = z.wall(int(ms)), z.offset(int(ms)) // 60000
    except (OverflowError, ValueError, OSError):
        return None
    sign, off = ("+" if off >= 0 else "-"), abs(off)
    return f"{wall:%Y-%m-%d %H:%M:%S}{sign}{off // 60:02d}:{off % 60:02d}"


def without_offset(text: Any) -> bool:
    """A date and time written with no offset, which the screen reads in the viewer's time zone (a date alone is UTC's)."""
    s = str(text or "").strip()
    if len(s) <= 10 or s.startswith("now") or s.isdigit():
        return False
    try:
        return datetime.fromisoformat(s).tzinfo is None
    except ValueError:
        return False


@dataclass(frozen=True)
class Range:
    from_ms: int
    to_ms: int
    zone: str = "UTC"
    ended_early: bool = False  # ended at now by a read, where the screen's range ends later

    @property
    def seconds(self) -> Tuple[int, int]:
        """(start, end) in whole seconds, as the screen's requests round them down."""
        return self.from_ms // 1000, self.to_ms // 1000


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def resolve(spec: Any, now: float) -> Optional[Range]:
    """The dashboard's own range at now (seconds), or None when it does not read."""
    spec = spec if isinstance(spec, dict) else {}
    time = spec.get("time") if isinstance(spec.get("time"), dict) else {}
    delay = _DELAY.fullmatch(_text(spec.get("nowDelay")))
    now_ms = int(now * 1000) - (int(delay.group(1)) * _UNIT_MS[delay.group(2)] if delay else 0)
    zone = _text(spec.get("timezone"))
    fiscal = spec.get("fiscalYearStartMonth")
    opts = (zone, _text(spec.get("weekStart")), fiscal if isinstance(fiscal, int) else 0)
    start = parse_time(time.get("from"), now_ms, False, *opts)
    end = parse_time(time.get("to"), now_ms, True, *opts)
    if start is None or end is None or end <= start or not written(start, end):
        return None
    return Range(start, end, _Zone(zone).name)


def _from_at(relative: str, end: int, zone: str) -> Optional[int]:
    """Where a panel's relative time that is no plain span (now-6h, now/d) starts, or None when it does not read."""
    return parse_time(relative if relative.startswith("now") else f"now-{relative}", end, False, "" if zone == "UTC" else zone)


def unread_from(panel: Any, rng: Range) -> str:
    """A panel's relative time as written when it does not read, so that panel_range leaves the dashboard's range as it
    is and the screen says so (timeCompare.ts unreadFrom); "" otherwise."""
    ext = panel.get("ext") if isinstance(panel, dict) and isinstance(panel.get("ext"), dict) else {}
    relative = _text(ext.get("timeFrom"))
    if not relative or parse_span(relative) is not None or _from_at(relative, rng.to_ms, rng.zone) is not None:
        return ""
    return relative


def unread_shift(panel: Any) -> str:
    """A panel's time shift as written when it does not read, so that panel_range does not apply it and the screen says
    so (timeCompare.ts unreadShift); "" otherwise."""
    ext = panel.get("ext") if isinstance(panel, dict) and isinstance(panel.get("ext"), dict) else {}
    shift = _text(ext.get("timeShift"))
    return shift if shift and parse_span(shift) is None else ""


def unread_notes(panel: Any, rng: Range) -> list:
    """What to say of a panel's own times that do not read, each cut at 60 characters."""
    found = ((UNREAD_FROM, unread_from(panel, rng)), (UNREAD_SHIFT, unread_shift(panel)))
    return [say.format(span=text if len(text) <= 60 else text[:60] + "…") for say, text in found if text]


def panel_range(panel: Any, dash: Range) -> Range:
    """The range a panel reads: the dashboard's, with the panel's relative time and time shift written in."""
    ext = panel.get("ext") if isinstance(panel, dict) and isinstance(panel.get("ext"), dict) else {}
    shift = parse_span(_text(ext.get("timeShift"))) or 0
    start, end = dash.from_ms, dash.to_ms
    relative = _text(ext.get("timeFrom"))
    if relative:
        span = parse_span(relative)
        if span is not None:
            start = end - span
        else:
            at = _from_at(relative, end, dash.zone)
            if at is not None:
                start = at
    start, end = start - shift, end - shift
    end = max(end, start + 1000)
    return Range(math.floor(start), math.floor(end), dash.zone) if written(start, end) else dash
