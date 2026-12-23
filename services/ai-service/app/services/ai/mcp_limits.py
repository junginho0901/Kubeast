"""A person's limit on the MCP calls that read through the query pool (dashboard_panel_state.FAN_OUT_TOOLS).

Each such call makes up to six reads for the person, whose own reads a minute the pool holds as well (429); this holds
the calls an external agent may start: at most CALLS_PER_MINUTE a person a minute on this pod (a count kept in the
process, so the install's total is that times the replicas; docs/high-availability.md). A refused call reads nothing.
"""
from __future__ import annotations

import math
import time
from collections import deque
from typing import Callable, Deque, Dict, Optional

CALLS_PER_MINUTE = 10
WINDOW_SECONDS = 60.0
_SWEEP_AT = 1024  # people kept before the ones whose minute is empty are forgotten


class FanOutLimit:
    def __init__(self, per_minute: int = CALLS_PER_MINUTE, now: Callable[[], float] = time.monotonic):
        self._per_minute, self._now = per_minute, now
        self._calls: Dict[str, Deque[float]] = {}

    def take(self, person: str) -> Optional[int]:
        """None when the call may go on (it is counted), else the whole seconds until a place frees."""
        at = self._now()
        if len(self._calls) > _SWEEP_AT:
            self._calls = {p: q for p, q in self._calls.items() if q and at - q[-1] < WINDOW_SECONDS}
        calls = self._calls.setdefault(person, deque())
        while calls and at - calls[0] >= WINDOW_SECONDS:
            calls.popleft()
        if len(calls) >= self._per_minute:
            return max(1, math.ceil(WINDOW_SECONDS - (at - calls[0])))
        calls.append(at)
        return None


LIMIT = FanOutLimit()
