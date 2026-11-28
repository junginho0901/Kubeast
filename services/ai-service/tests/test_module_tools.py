"""The AI tools come from the modules that declare them (docs/core-and-modules.md, rule 5): console's are every tool
there is, in the order the lists had before, and a module that is not turned on offers none."""
import json

from app.services.ai import tools
from app.services.ai.tool_calls import known_tools

BEFORE = (tools.CLUSTER_METRICS_TOOLS, tools.K8S_READONLY_TOOLS, tools.ADMIN_READ_TOOLS, tools.WRITE_PREVIEW_TOOLS,
          tools.ACTION_TOOLS, tools.K8S_WRITE_TOOLS)


class Unfiltered:
    def _filter_tools_by_role(self, offered):
        return offered


def test_console_is_the_one_module_with_tools_and_it_is_on():
    assert list(tools.MODULE_TOOLS) == ["console"]
    assert tools.turned_on_modules() == ("console",)
    assert tuple(tools.MODULE_TOOLS["console"]) == BEFORE


def test_the_chats_list_is_the_lists_in_their_order_before():
    before = [t for listed in BEFORE for t in listed]
    offered = tools.get_tools_definition(Unfiltered())
    assert len(offered) == len(before) and all(a is b for a, b in zip(offered, before))
    assert json.dumps(offered, ensure_ascii=False) == json.dumps(before, ensure_ascii=False)
    assert known_tools() == frozenset(t["function"]["name"] for t in before)


def test_the_kinds_named_come_in_the_order_named():
    reads = tools.module_tools("metrics", "reads", "admin_reads", "previews")
    assert reads == [*tools.CLUSTER_METRICS_TOOLS, *tools.K8S_READONLY_TOOLS, *tools.ADMIN_READ_TOOLS,
                     *tools.WRITE_PREVIEW_TOOLS]
    assert tools.module_tools("writes") == tools.K8S_WRITE_TOOLS
    assert tools.module_tools("actions") == tools.ACTION_TOOLS


def test_each_tool_is_declared_by_one_module_once():
    names = [t["function"]["name"] for declared in tools.MODULE_TOOLS.values() for listed in declared for t in listed]
    assert len(names) == len(set(names))


def test_a_module_offers_its_tools_only_while_it_is_turned_on(monkeypatch):
    extra = {"type": "function", "function": {"name": "example_read", "description": "An example module's read.",
                                              "parameters": {"type": "object", "properties": {}}}}
    example = tools.ModuleTools([], [extra], [], [], [], [])
    monkeypatch.setitem(tools.MODULE_TOOLS, "example", example)
    names = [t["function"]["name"] for t in tools.get_tools_definition(Unfiltered())]
    assert "example_read" not in names

    monkeypatch.setattr(tools, "turned_on_modules", lambda: ("console", "example"))
    offered = tools.get_tools_definition(Unfiltered())
    assert offered[-1] is extra
    assert offered[:-1] == [t for listed in BEFORE for t in listed]
    assert tools.module_tools("reads")[-1] is extra and extra not in tools.module_tools("writes")
