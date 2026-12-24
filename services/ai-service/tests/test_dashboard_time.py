"""The time the dashboard tools read is the time the screen draws: the cases of
frontend/src/modules/dashboards/timeRange.cases.json, which the frontend's own code is held to (timeRange.cases.test.ts)."""
import json
from pathlib import Path

from app.services.ai import dashboard_time

CASES = json.loads((Path(__file__).resolve().parents[3] / "frontend/src/modules/dashboards/timeRange.cases.json").read_text())


def test_each_dashboard_range_is_the_screens():
    for case in CASES["range"]:
        got = dashboard_time.resolve(case["spec"], case["now"] / 1000)
        assert (None if got is None else [got.from_ms, got.to_ms]) == case["want"], case["spec"]


def test_each_panel_time_is_the_screens():
    for case in CASES["panel"]:
        got = dashboard_time.panel_range({"ext": case["ext"]}, dashboard_time.Range(*case["dash"]))
        assert [got.from_ms, got.to_ms] == case["want"], case["ext"]
