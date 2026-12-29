"""metrics_query with a window given by since alone is read as a range (tool-server), and this service says so too."""
import json

import pytest

from app.services.ai import cause_verify, console_links, read_scope


@pytest.mark.parametrize("args, ranged", [({"since": "24h"}, True), ({"since": "24h", "range": False}, True),
                                          ({"since_time": "24h"}, True), ({"since": ""}, False), ({}, False)])
def test_a_window_makes_a_range(args, ranged):
    assert console_links._asks_for_range({"promql": "up", **args}) is ranged


@pytest.mark.parametrize("since, korean", [("6h", True), ("3d", False)])
def test_the_read_range_of_a_since_alone_is_not_called_an_instant(since, korean):
    result = json.dumps({"promql": "up", "range": True, "results": [], "start": "2026-05-01T00:00:00Z", "end": "2026-05-01T06:00:00Z"})
    call = cause_verify.Call(1, "metrics_query", {"promql": "up", "since": since}, True, result)
    said = read_scope.section([call], korean=korean)
    assert ("순간값" if korean else "instant value") not in said
    assert ("범위" if korean else "range") in said
