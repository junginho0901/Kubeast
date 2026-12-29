"""A new document's line that stops short of the width is spread over it; a board's own and a person's widths are not."""
import pytest

from app.services.ai import dashboard_fill
from app.services.ai import dashboard_plan as plans

from tests.test_dashboard_builder import _doc, _panel

SETS = [("Orders", ["show the orders in {w} columns"]), ("주문", ["주문을 {w}칸으로 보여줘"])]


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
def test_a_boards_own_layout_and_a_width_the_person_said_stay(title, words):
    cells = [("a", 0, 0, 8, 8), ("b", 8, 0, 8, 8)]
    want = {"a": (0, 8), "b": (8, 8)}
    doc = _board(title, cells)
    assert _filled(doc, changed={"a"})[0] == want
    assert _filled(doc, words=[words[0].format(w=8)])[0] == want
    assert _filled(doc, words=[words[0].format(w=3)])[0] != want
    doc["spec"]["layout"]["auto"] = {"maxColumns": 3}
    assert _filled(doc)[0] == want
