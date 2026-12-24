"""The check before a new dashboard's card names a link the screens would not draw (dashboard_builder.link_problems).

The dashboards service takes any address that has no scheme, so this check is the only one: its connection in card()
is held here, for a new dashboard and for a change (a change leaves a saved dashboard's old links alone).
"""
import copy
import json

from app.services.ai import dashboard_builder, module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import ADMIN, AUTH, DOC, SAVED_ID, _doc, _panel, _person, gateway  # noqa: F401
from tests.test_module_ai_tools import WRITER  # noqa: F401

BAD = "/pods?namespace=shop"


def with_link(url):
    doc = copy.deepcopy(DOC)
    doc["spec"]["links"] = [{"title": "Pods", "url": url}]
    return doc


async def test_a_new_dashboard_with_a_link_the_screens_drop_gets_no_card_and_the_problem_is_named(modules_on, gateway):
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": with_link(BAD)},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert made.answer is not None
    answer = json.loads(made.answer)
    assert answer["status"] == "invalid"
    assert {"path": "spec.links[0].url", "message": dashboard_builder.LINK_PROBLEM} in answer["problems"]


async def test_the_same_dashboard_with_a_link_the_screens_draw_gets_its_card(modules_on, gateway):
    for url in ("https://example.com/runbook", "/dashboards/0b8f4f7e-1c2d-4e3f-8a9b-0c1d2e3f4a5b", "/explore?cluster=c1&left=%5B%5D"):
        made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": with_link(url)},
                                            authorization=AUTH, cluster="c1", now=1_800_000_000)
        assert made.answer is None and made.plan is not None, url


async def test_a_change_does_not_hold_the_saved_dashboards_old_links_against_the_person(modules_on, gateway):
    saved = _doc({"rate": _panel("timeseries", "Requests", 'sum(rate(http_requests_total{job="web"}[5m]))', unit="reqps")}, id=SAVED_ID, version=3, scope={"cluster": "*"})
    saved["spec"]["links"] = [{"title": "Pods", "url": BAD}]
    gateway.answers[("GET", f"/api/v1/dashboards/{SAVED_ID}")] = (200, {"dashboard": saved, "visibility": "shared"})
    ops = [{"op": "replace", "path": "/metadata/title", "value": "Web RED 2"}]
    made = await dashboard_builder.card(_person(ADMIN), module_ai_tools.get("dashboards_patch"), {"id": SAVED_ID, "version": 3, "operations": ops},
                                        authorization=AUTH, cluster="c1", now=1_800_000_000)
    assert made.answer is None and made.plan is not None
