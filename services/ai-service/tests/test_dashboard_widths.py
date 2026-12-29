"""A new document's line that stops short of the width is spread over it; a board's own and a person's widths are not."""
import pytest

from app.services.ai import dashboard_builder, dashboard_fill, module_ai_tools
from app.services.ai import dashboard_plan as plans

from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import AUTH, _doc, _panel, _person, gateway  # noqa: F401

SETS = [("Orders", []), ("주문", [])]


def _board(title, cells, rows=None):
    panels = {pid: _panel("timeseries", f"{title} {pid}", "up") for pid, *_ in cells + [c for r in rows or [] for c in r]}
    doc = _doc(panels)
    layout = {"items": [dict(zip(("panel", "x", "y", "w", "h"), c)) for c in cells]}
    if rows:
        layout["rows"] = [{"title": title, "y": 40 + n, "items": [dict(zip(("panel", "x", "y", "w", "h"), c)) for c in r]}
                          for n, r in enumerate(rows)]
    doc["spec"]["layout"] = layout
    return doc


def _filled(doc, **kw):
    ops, notes = dashboard_fill.fill(doc, **kw)
    layout = plans.apply_patch(doc, ops)["spec"]["layout"]
    held = [*layout["items"], *(i for r in layout.get("rows") or [] for i in r["items"])]
    assert not dashboard_fill._broken(layout["items"])
    return {i["panel"]: (i["x"], i["w"]) for i in held}, [n for n in notes if n["code"] == "line_widened"]


@pytest.mark.parametrize("title,_words", SETS)
@pytest.mark.parametrize("cells,want", [
    ([("a", 0, 0, 8, 8), ("b", 8, 0, 8, 8)], {"a": (0, 12), "b": (12, 12)}),
    ([("a", 0, 0, 6, 8)], {"a": (0, 24)}),
    ([("a", 0, 0, 6, 4), ("b", 6, 0, 12, 10), ("c", 0, 10, 24, 6)], {"a": (0, 8), "b": (8, 16), "c": (0, 24)}),
    ([("a", 12, 0, 5, 8), ("b", 0, 0, 6, 8)], {"b": (0, 13), "a": (13, 11)}),
    ([("a", 0, 0, 8, 12), ("b", 8, 6, 8, 6)], {"a": (0, 8), "b": (8, 8)}),  # one stands in the other's height
])
def test_a_short_line_is_spread_over_the_width(title, _words, cells, want):
    got, noted = _filled(_board(title, cells))
    assert got == want
    assert bool(noted) is (want != {c[0]: (c[1], c[3]) for c in cells})


@pytest.mark.parametrize("title,words", SETS)
def test_rows_are_spread_each_by_itself(title, words):
    got, _noted = _filled(_board(title, [("a", 0, 0, 24, 8)], rows=[[("b", 0, 41, 12, 8)], [("c", 0, 42, 8, 8)]]))
    assert got == {"a": (0, 24), "b": (0, 24), "c": (0, 24)}


@pytest.mark.parametrize("title,words", SETS)
def test_a_boards_own_layout_stays(title, words):
    cells = [("a", 0, 0, 8, 8), ("b", 8, 0, 8, 8)]
    want = {"a": (0, 8), "b": (8, 8)}
    doc = _board(title, cells)
    assert _filled(doc, changed={"a"})[0] == want
    doc["spec"]["layout"]["auto"] = {"maxColumns": 3}
    assert _filled(doc)[0] == want


@pytest.mark.parametrize("words", [["requests over the last 12 hours"], ["errors in the last 6 hours"], ["show 8 pods"],
                                   ["최근 12시간 동안의 요청 수"], ["메모리 많이 쓰는 Pod 8개"]])
async def test_a_number_in_the_persons_words_leaves_no_gap(modules_on, gateway, words):
    async def said():
        return words

    doc = _doc({"a": _panel("timeseries", "a", "up", unit="short")})
    doc["spec"]["layout"] = {"items": [{"panel": "a", "x": 0, "y": 0, "w": 12, "h": 8}]}
    made = await dashboard_builder.card(_person(), module_ai_tools.get("dashboards_create"), {"dashboard": doc},
                                        authorization=AUTH, cluster="c1", said=said)
    assert made.args["dashboard"]["spec"]["layout"]["items"][0]["w"] == 24
