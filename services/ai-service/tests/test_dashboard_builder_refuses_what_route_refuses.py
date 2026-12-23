"""Review S7-D: writes dashboards-service always refuses (internal/api/patch.go, api.go create) for which the builder's
check before its card still makes a card. Each case asserts what the route does: no card."""
from app.services.ai import dashboard_builder
from app.services.ai import module_ai_tools
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, ERRORS, SAVED_ID, _doc, _panel, _person, gateway  # noqa: F401
from tests.test_dashboard_builder_refusals import TITLE, _saved
from tests.test_module_ai_tools import WRITER, db  # noqa: F401

ONE = _doc({"errors": _panel("stat", "Error ratio", ERRORS)})


async def _patch(args):
    return await dashboard_builder.card(_person(WRITER), module_ai_tools.get("dashboards_patch"), {"id": SAVED_ID, **args},
                                        authorization=AUTH, cluster="c1")


async def _create(args):
    return await dashboard_builder.card(_person(WRITER), module_ai_tools.get("dashboards_create"), {"dashboard": ONE, **args},
                                        authorization=AUTH, cluster="c1")


def _no_card(made, case):
    assert made.answer is not None and made.plan is None, f"{case}: a card is made (plan {made.plan is not None}), the route answers 400"


async def test_a_card_is_made_only_for_a_patch_the_route_takes_a_version_of(modules_on, gateway):
    _saved(gateway)
    assert (await _patch({"version": 3, "operations": TITLE})).answer is None, "the change the route takes"
    _no_card(await _patch({"operations": TITLE}), "no version (patch.go: version is required)")


async def test_a_card_is_made_only_for_an_integer_version(modules_on, gateway):
    _saved(gateway)
    _no_card(await _patch({"version": "3", "operations": TITLE}), "version \"3\" (decode into int: 400)")


async def test_a_card_is_made_only_for_a_patch_of_at_least_one_operation(modules_on, gateway):
    _saved(gateway)
    _no_card(await _patch({"version": 3, "operations": []}), "no operation (patch.go: at least one JSON Patch operation)")


async def test_a_card_is_made_only_for_a_message_the_route_takes(modules_on, gateway):
    _saved(gateway)
    _no_card(await _patch({"version": 3, "operations": TITLE, "message": "m" * 300}), "patch message of 300 (maxMessage 255)")
    _no_card(await _create({"message": "m" * 300}), "create message of 300 (maxMessage 255)")


async def test_a_card_is_made_only_for_a_visibility_the_route_takes(modules_on, gateway):
    assert (await _create({})).answer is None, "the create the route takes"
    _no_card(await _create({"visibility": "public"}), "visibility public (create: private or shared)")
