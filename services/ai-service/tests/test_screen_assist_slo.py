"""KP-G5: an SLO panel's explanation starts from facts the code worked out the way the panel does (frontend panels/slo.ts),
which both languages are held to by slo.cases.json."""
import json
from pathlib import Path

import pytest

from app.services.ai import screen_assist as sa

CASES = json.loads(
    (Path(__file__).resolve().parents[3] / "frontend" / "src" / "modules" / "dashboards" / "panels" / "slo.cases.json").read_text(encoding="utf-8")
)


def _by_ref(series):
    out = {}
    for s in series:
        out.setdefault(s["ref"], []).append({"metric": s["labels"], "points": [{"t": i * 60, "v": v} for i, v in enumerate(s["values"])]})
    return out


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_slo_figures_are_the_panels(case):
    got = sa.slo_of(_by_ref(case["series"]), case["options"])
    want = case["expect"]
    assert got["state"] == want["state"]
    assert got["total"] == pytest.approx(want["total"]) and got["errors"] == pytest.approx(want["errors"])
    for k in ("availability", "remaining", "burn"):
        if want[k] is None:
            assert got[k] is None
        else:
            assert got[k] == pytest.approx(want[k])


SHOWN = [c for c in CASES if "shown" in c]


@pytest.mark.parametrize("case", SHOWN, ids=[c["name"] for c in SHOWN])
def test_the_facts_are_rounded_as_the_panel_prints_them_a_half_going_up(case):
    facts = {f["name"]: f["value"] for f in sa.slo_facts(_by_ref(case["series"]), case["options"])}
    shown = case["shown"]
    assert (facts["availability"], facts["error_budget_left"], facts["burn_rate"]) == (shown["availability"], shown["budget"], shown["burn"])


def test_the_facts_hold_no_call_counts_since_a_step_other_than_the_panels_changes_them():
    names = {f["name"] for f in sa.slo_facts(_by_ref(CASES[0]["series"]), CASES[0]["options"])}
    assert not names & {"calls", "failed_calls"}


def test_the_facts_come_first_as_name_value_unit_and_a_panel_with_no_verdict_has_only_its_objective_and_state():
    facts = sa.slo_facts(_by_ref(CASES[0]["series"]), CASES[0]["options"])
    assert [f["name"] for f in facts] == ["objective", "state", "availability", "error_budget_left", "burn_rate"]
    assert facts[2] == {"name": "availability", "value": 99.95, "unit": "%"}
    assert facts[3] == {"name": "error_budget_left", "value": 50.0, "unit": "%"}
    none = sa.slo_facts(_by_ref(CASES[-1]["series"]), CASES[-1]["options"])
    assert [f["name"] for f in none] == ["objective", "state"] and none[1]["value"] == "no_data"


@pytest.mark.asyncio
async def test_an_slo_panel_read_carries_facts_and_another_kind_does_not():
    queries = [{"ref_id": "A", "store": "prometheus", "expr": "calls"}, {"ref_id": "B", "store": "prometheus", "expr": "failed"}]
    body = {"A": [{"metric": {}, "points": [{"t": 1, "v": 1000}, {"t": 2, "v": 1000}]}], "B": [{"metric": {"code": "500"}, "points": [{"t": 1, "v": 1}, {"t": 2, "v": 0}]}]}

    async def fetch(query, start, end, step, cluster):
        return 200, json.dumps({"available": True, "results": body["A" if query == "calls" else "B"]}).encode()

    with_slo = await sa.read_panel(queries, (1, 100, 10), "c1", fetch, slo={})
    assert {f["name"]: f["value"] for f in with_slo["facts"]}["availability"] == 99.95
    assert "facts" not in await sa.read_panel(queries, (1, 100, 10), "c1", fetch)
    assert "never work them out again" in sa.TASK_WORDS["explain_panel"]
