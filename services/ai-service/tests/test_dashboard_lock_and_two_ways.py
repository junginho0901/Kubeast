"""A locked dashboard (spec.ext.editable false) gets no card from dashboards_patch, and the builder's prompt names the
two ways to make a variable's fixed choices and a tag link, which the fixture holds to what the screens read."""
import copy
import json

from app.services.ai import dashboard_builder, module_ai_tools
from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_dashboard_panel_query import DASHBOARD
from tests.test_module_ai_tools import D1, gateway  # noqa: F401

OPS = [{"op": "replace", "path": "/metadata/title", "value": "x"}]
PATCH = {"id": D1, "version": 3, "operations": OPS}


def _locked(value):
    doc = copy.deepcopy(DASHBOARD)
    doc["spec"]["ext"] = {"editable": value}
    return doc


async def _named(gateway, doc, tool="dashboards_patch"):
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, {"dashboard": doc})
    return await module_ai_tools.changed_document(module_ai_tools.get(tool), PATCH, authorization="Bearer t", cluster="c1")


async def test_a_patch_of_a_locked_dashboard_makes_no_card_and_says_the_user_unlocks_it(modules_on, gateway):
    named, answer, document = await _named(gateway, _locked(False))
    body = json.loads(answer)
    assert body["status"] == "locked" and "unlock" in body["message"] and "no card" in body["message"] and document is None


async def test_an_unlocked_or_unmarked_dashboard_is_patched_as_before(modules_on, gateway):
    for doc in (_locked(True), DASHBOARD, _locked("false")):
        named, answer, document = await _named(gateway, doc)
        assert (named, answer) == ("c1", None) and document is not None


async def test_a_restore_of_a_locked_dashboard_makes_no_card_either_and_names_the_unlock_button(modules_on, gateway):
    named, answer, document = await _named(gateway, _locked(False), tool="dashboards_restore")
    body = json.loads(answer)
    assert body["status"] == "locked" and "Unlock button" in body["message"] and "Settings" not in body["message"] and document is None
    named, answer, document = await _named(gateway, _locked(True), tool="dashboards_restore")
    assert answer is None and document is not None


def test_the_lock_reads_the_document_as_the_service_does():
    assert module_ai_tools.is_locked(_locked(False)) and not module_ai_tools.is_locked(_locked(True))
    assert not module_ai_tools.is_locked(None) and not module_ai_tools.is_locked({"spec": {"ext": []}})


def test_the_prompt_names_static_options_and_the_tag_link():
    layout, draw = dashboard_builder.LAYOUT_KEYS, dashboard_builder.DRAW_KEYS
    assert "staticOptions [{text, value}], staticOptionsOrder before|after|sorted" in layout
    assert "type dashboards, tags [...], asDropdown, newTab, keepTime, includeVars} with no url" in draw
    assert "carry every tag" in draw


def test_the_new_lines_name_no_scene_and_stay_in_the_size_the_prompt_keeps():
    assert len(dashboard_builder.DRAW_KEYS) < 3600 and len(dashboard_builder.LAYOUT_KEYS) < 2800
    for line in (next(l for l in dashboard_builder.LAYOUT_KEYS.splitlines() if l.startswith("- Fixed choices")),):
        assert line.isascii() and len(line) < 160
