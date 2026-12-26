"""A dashboard kept from files takes no change: a patch or a restore of it makes no card and says what to do instead."""
import json

import pytest

from app.services.ai import module_ai_tools
from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_dashboard_lock_and_two_ways import PATCH
from tests.test_dashboard_panel_query import DASHBOARD
from tests.test_module_ai_tools import D1, gateway  # noqa: F401


@pytest.mark.parametrize("tool", ["dashboards_patch", "dashboards_restore"])
async def test_a_write_of_a_dashboard_kept_from_files_makes_no_card(modules_on, gateway, tool):
    kept = {"dashboard": DASHBOARD, "provisioned": {"source": "platform", "missing": False}}
    gateway.answers[("GET", f"/api/v1/dashboards/{D1}")] = (200, kept)
    named, answer, document = await module_ai_tools.changed_document(module_ai_tools.get(tool), PATCH, authorization="Bearer t", cluster="c1")
    body = json.loads(answer)
    assert body["status"] == "provisioned" and "no card" in body["message"] and "copy" in body["message"] and document is None


def test_the_mark_is_the_envelope_s_not_the_document_s():
    assert module_ai_tools.is_provisioned({"provisioned": {"source": "a", "missing": True}, "dashboard": DASHBOARD})
    assert not module_ai_tools.is_provisioned({"dashboard": DASHBOARD}) and not module_ai_tools.is_provisioned(None)
    assert not module_ai_tools.is_provisioned({"dashboard": {**DASHBOARD, "provisioned": {}}})
