"""dashboard_base: a change of a held document touches only what its operations name, or is refused whole."""
import copy
import json

import pytest

from app.services.ai import dashboard_base as base_edit
from app.services.ai import dashboard_plan as plans


def base():
    panel = lambda title, expr: {"kind": "timeseries", "title": title, "queries": [{"refId": "A", "expr": expr}]}
    return {
        "metadata": {"name": "n", "title": "T", "scope": {"cluster": "c"}},
        "spec": {
            "variables": [{"name": "namespace", "kind": "custom", "current": {"value": "shop"}},
                          {"name": "pod", "kind": "query", "query": {"expr": 'up{namespace="$namespace"}'}}],
            "panels": {"cpu": panel("CPU", "a"), "mem": panel("Memory", "b"), "pods": panel("Pods", 'c{pod="$pod"}')},
            "layout": {"items": [{"panel": p, "x": x, "y": 0, "w": 8, "h": 8} for p, x in (("cpu", 0), ("mem", 8), ("pods", 16))]},
        },
    }


def text(value):
    return json.dumps(value, ensure_ascii=False)


def test_removing_a_panel_leaves_every_other_letter():
    doc = base()
    held = copy.deepcopy(doc)
    out = base_edit.apply(doc, [{"op": "remove", "path": "/spec/panels/mem"}])
    assert doc == held
    for pid in ("cpu", "pods"):
        assert text(out.document["spec"]["panels"][pid]) == text(held["spec"]["panels"][pid])
    assert [i["panel"] for i in out.document["spec"]["layout"]["items"]] == ["cpu", "pods"]
    assert out.marks == {"cpu": "kept", "pods": "kept", "mem": "removed"}
    assert out.check == set() and not out.unchanged
    assert out.notes == [{"code": "layout_item_removed", "panel": "mem"}]
    assert plans.apply_patch(held, out.operations) == out.document


@pytest.mark.parametrize("ops", [
    [{"op": "replace", "path": "/spec/panels/ghost/title", "value": "x"}],
    [{"op": "remove", "path": "/spec/panels/ghost"}],
    [{"op": "add", "path": "/spec/panels/ghost/title", "value": "x"}],
    # the order is tangled: the panel is changed after it is removed
    [{"op": "remove", "path": "/spec/panels/mem"}, {"op": "replace", "path": "/spec/panels/mem/title", "value": "x"}],
    # the first operation applies, the second does not: nothing is answered
    [{"op": "replace", "path": "/spec/panels/cpu/title", "value": "x"}, {"op": "remove", "path": "/spec/panels/ghost"}],
])
def test_an_operation_that_does_not_apply_refuses_the_whole_change(ops):
    doc = base()
    with pytest.raises(base_edit.Refused) as e:
        base_edit.apply(doc, ops)
    assert e.value.code == "does_not_apply" and doc == base()


def test_one_panel_changed_twice_takes_both_in_order():
    out = base_edit.apply(base(), [{"op": "replace", "path": "/spec/panels/cpu/title", "value": "one"},
                                   {"op": "replace", "path": "/spec/panels/cpu/title", "value": "two"}])
    assert out.document["spec"]["panels"]["cpu"]["title"] == "two"
    assert out.marks == {"cpu": "changed", "mem": "kept", "pods": "kept"} and out.check == {"cpu"}


@pytest.mark.parametrize("path", ["", "/metadata", "/metadata/scope", "/spec", "/spec/panels", "/spec/layout"])
@pytest.mark.parametrize("op", ["replace", "add", "remove", "move_from"])
def test_a_whole_part_is_not_rewritten(path, op):
    operation = {"op": "move", "from": path, "path": "/spec/x"} if op == "move_from" else {"op": op, "path": path, "value": {}}
    with pytest.raises(base_edit.Refused) as e:
        base_edit.apply(base(), [operation])
    assert e.value.code == "whole"


def test_a_layout_index_that_hits_another_panel_is_refused():
    # the model removes mem and "its" cell by an index that is another panel's once read in order
    with pytest.raises(base_edit.Refused) as e:
        base_edit.apply(base(), [{"op": "remove", "path": "/spec/panels/mem"}, {"op": "remove", "path": "/spec/layout/items/2"}])
    assert e.value.code == "lost_place"
    with pytest.raises(base_edit.Refused) as e:
        base_edit.apply(base(), [{"op": "replace", "path": "/spec/layout/items/0/panel", "value": "mem"}])
    assert e.value.code == "lost_place"


@pytest.mark.parametrize("hidden", ["<REDACTED:password>", "<EMAIL_1>"])
def test_a_hidden_value_is_not_written_back(hidden):
    doc = base()
    doc["spec"]["panels"]["cpu"]["title"] = "call 010-0000-0000"
    with pytest.raises(base_edit.Refused) as e:
        base_edit.apply(doc, [{"op": "replace", "path": "/spec/panels/cpu/title", "value": f"call {hidden}"}])
    assert e.value.code == "masked"
    # the real value the model never names stays as it was
    out = base_edit.apply(doc, [{"op": "replace", "path": "/spec/panels/mem/title", "value": "m"}])
    assert out.document["spec"]["panels"]["cpu"]["title"] == "call 010-0000-0000"


def test_operations_that_change_nothing():
    for ops in ([], [{"op": "replace", "path": "/spec/panels/cpu/title", "value": "CPU"}]):
        out = base_edit.apply(base(), ops)
        assert out.unchanged and out.check == set()


def test_a_changed_variable_is_read_again_through_another():
    out = base_edit.apply(base(), [{"op": "replace", "path": "/spec/variables/0/current/value", "value": "pay"}])
    assert out.check == {"pods"}  # pods reads $pod, whose values are read with $namespace
    assert set(out.marks.values()) == {"kept"}


def test_bounds():
    for bad, code in ((None, "not_a_document"), ({"spec": 1}, "not_a_document"),
                      ({"spec": {"x": "a" * base_edit.MAX_BASE_CHARS}}, "too_big")):
        with pytest.raises(base_edit.Refused) as e:
            base_edit.apply(bad, [])
        assert e.value.code == code
    for ops, code in (({}, "not_operations"), ([{"op": "test", "path": "/spec", "value": 1}] * 101, "too_many")):
        with pytest.raises(base_edit.Refused) as e:
            base_edit.apply(base(), ops)
        assert e.value.code == code
    from app.services.ai import dashboard_builder
    assert base_edit.MAX_OPERATIONS == dashboard_builder.MAX_OPERATIONS
