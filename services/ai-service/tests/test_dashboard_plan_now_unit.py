"""The checked values the plan shows are of the queries the panel draws in its own unit: a formula's hidden input, a
transform's input and a panel an override gives another unit send none, since the screen writes them in the panel's unit."""
from app.services.ai import dashboard_builder, module_ai_tools
from tests.module_tools_on import forget, modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, _doc, _formula, _panel, _person, gateway  # noqa: F401


async def _queries(panel):
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": _doc({"u": panel})},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    return made.plan["panels"][0]["queries"]


async def test_a_formulas_hidden_inputs_send_no_value(modules_on, gateway):
    panel = _panel("stat", "Error ratio", unit="percent")
    panel["queries"] = [{"refId": "A", "store": "prometheus", "expr": "bad_total", "hide": True, "minStep": "1m"},
                        {"refId": "B", "store": "prometheus", "expr": "all_total", "hide": True, "minStep": "1m"},
                        _formula("C", "$A / $B * 100")]
    queries = await _queries(panel)
    assert [q["check"] for q in queries] == ["ok", "ok"] and all("now" not in q for q in queries)


async def test_an_override_of_the_unit_or_a_transform_sends_no_value(modules_on, gateway):
    panel = _panel("stat", "Memory", "mem_bytes", unit="bytes")
    assert "now" in (await _queries(panel))[0]
    assert "now" not in (await _queries({**panel, "overrides": [{"matcher": {"kind": "byRefId", "value": "A"}, "set": {"unit": "percentunit"}}]}))[0]
    assert "now" not in (await _queries({**panel, "transforms": [{"id": "reduce", "options": {}}]}))[0]
