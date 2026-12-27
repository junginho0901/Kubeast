"""A change of a document the screen holds (a draft, the editor's): only what the operations name changes.

The model sends JSON Patch operations (RFC 6902, as dashboards_patch takes them) and the code holds the base. apply
answers the whole changed document or raises Refused: never a half-changed one. The base is not modified.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Dict, List

from app.services.ai import dashboard_plan as plans
from app.services.ai.masked_writes import _placeholders

MAX_BASE_CHARS = 60_000
MAX_OPERATIONS = 100  # dashboard_builder.MAX_OPERATIONS
# A place an operation may not replace, remove or move as a whole: what it holds would be rewritten from memory.
WHOLE = ("", "/metadata", "/metadata/scope", "/spec", "/spec/panels", "/spec/layout")


class Refused(ValueError):
    """The change is not applied. code: not_a_document, too_big, not_operations, too_many, whole, masked,
    does_not_apply, lost_place."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass
class Edited:
    document: Dict[str, Any]
    operations: List[Dict[str, Any]]  # applied to the base in order, these give `document`
    marks: Dict[str, str]  # each panel of either document: added, changed, kept, removed
    check: set  # the panels to read: added, changed, and those that read a changed variable
    unchanged: bool = False  # the operations change nothing: no card
    notes: List[Dict[str, Any]] = field(default_factory=list)  # what the code did beyond the operations


def too_big(document: Any) -> bool:
    return len(json.dumps(document, ensure_ascii=False, separators=(",", ":"))) > MAX_BASE_CHARS


def _obj(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


def _item_lists(doc: Any) -> List[tuple]:
    """(pointer, items) of each list of layout cells: the top one and each row's."""
    layout = _obj(plans.spec_of(doc).get("layout"))
    out = [("/spec/layout/items", _list(layout.get("items")))]
    out += [(f"/spec/layout/rows/{n}/items", _list(_obj(row).get("items"))) for n, row in enumerate(_list(layout.get("rows")))]
    return out


def _variables(doc: Any) -> Dict[str, Any]:
    spec = plans.spec_of(doc)
    lists = [_list(spec.get("variables"))]
    lists += [_list(_obj(row).get("variables")) for row in _list(_obj(spec.get("layout")).get("rows"))]
    return {v["name"]: v for items in lists for v in items if isinstance(v, dict) and isinstance(v.get("name"), str)}


def _reads(value: Any) -> set:
    """The variable names written anywhere in a value's strings."""
    if isinstance(value, str):
        return {m.group("a") or m.group("b") or m.group("c") for m in plans._REF.finditer(value)}
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
    return set().union(*(_reads(v) for v in items)) if items else set()


def _changed_variables(before: Any, after: Any) -> set:
    old, new = _variables(before), _variables(after)
    names = {n for n in old.keys() | new.keys() if n not in old or n not in new or not plans._equal(old[n], new[n])}
    while more := {n for n, v in new.items() if n not in names and _reads(v) & names}:  # a variable read through another
        names |= more
    return names


def apply(base: Any, operations: Any) -> Edited:
    if not isinstance(base, dict) or not isinstance(base.get("spec"), dict):
        raise Refused("not_a_document", "the base is not a dashboard document")
    if too_big(base):
        raise Refused("too_big", f"the base is longer than {MAX_BASE_CHARS} characters")
    if not isinstance(operations, list):
        raise Refused("not_operations", "operations is not a list")
    if len(operations) > MAX_OPERATIONS:
        raise Refused("too_many", f"a change holds at most {MAX_OPERATIONS} operations")
    for n, op in enumerate(operations, 1):
        op = _obj(op)
        touched = [] if op.get("op") == "test" else [op.get("path")]
        if op.get("op") == "move":
            touched.append(op.get("from"))
        if any(isinstance(p, str) and p in WHOLE for p in touched):
            raise Refused("whole", f"operation {n} rewrites a whole part of the document: name the panel, variable or member to change")
    # a placeholder the model reads in place of a hidden value must not be written where the value was
    if found := _placeholders({"operations": operations}):
        raise Refused("masked", f"the operations hold {', '.join(found[:5])}: a placeholder read in place of a value that is never given."
                                " Leave that value out, or ask the user for it. If it stands inside a longer text, do not write that"
                                " text again: leave it as it is and tell the user to change it on the screen")
    try:
        document = plans.apply_patch(base, operations)
    except plans.PatchError as e:
        raise Refused("does_not_apply", str(e)) from None
    if not isinstance(document, dict) or not isinstance(document.get("spec"), dict):
        raise Refused("does_not_apply", "the operations leave no dashboard document")

    applied = list(operations)
    notes: List[Dict[str, Any]] = []
    gone = set(plans.panels_of(base)) - set(plans.panels_of(document))
    drops: List[Dict[str, Any]] = []
    for pointer, items in _item_lists(document):
        for i in range(len(items) - 1, -1, -1):  # from the end, so the earlier indexes stay
            if _obj(items[i]).get("panel") in gone:
                drops.append({"op": "remove", "path": f"{pointer}/{i}"})
                notes.append({"code": "layout_item_removed", "panel": items[i]["panel"]})
    if drops:
        document = plans.apply_patch(document, drops)
        applied += drops

    # operations on layout cells go by index: one that lands on another panel's cell must not move or drop that panel
    cells = [_obj(i).get("panel") for _pointer, items in _item_lists(document) for i in items]
    lost = sorted((plans.placed(base) & set(plans.panels_of(document))) - plans.placed(document))
    twice = sorted({p for p in cells if isinstance(p, str) and cells.count(p) > 1})
    if lost or twice:
        raise Refused("lost_place", f"the operations leave {', '.join((lost or twice)[:5])} {'without a cell' if lost else 'in two cells'}"
                                    " in spec.layout: a removed panel's cell is removed by the code, leave the layout indexes out")

    marks, check = affected(base, document)
    return Edited(document, applied, marks, check, unchanged=plans._equal(base, document), notes=notes)


def affected(base: Any, document: Any) -> tuple:
    """(each panel's mark, the panels to read) from base to document: added, changed, and those that read a changed
    variable."""
    marks = plans.changed_ids(base, document)
    check = {pid for pid, mark in marks.items() if mark in ("added", "changed")}
    if names := _changed_variables(base, document):
        for pid, panel in plans.panels_of(document).items():
            if _reads(panel) & names or _obj(panel.get("repeat")).get("variable") in names:
                check.add(pid)
    return marks, check
