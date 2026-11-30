"""ConfigMap and Secret writes edited in place (AI_QUIET_CHANGES, chart ai.quietChanges, off by default): where timeline's
changes view is offered (AI_TIMELINE_CHANGES), the chat's line after the rule for state questions, the view's words for
config_in_use and its near_time. Off, or without the view, the model is sent what it was to the byte."""
import itertools
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app import mcp_server
from app.services.ai import prompts, tools
from app.services.ai.tool_dispatch import execute_function_with_context
from app.services.ai.tools import get_tools_definition

SWITCH = "AI_QUIET_CHANGES"
VIEW = "AI_TIMELINE_CHANGES"
OTHERS = ("ANOMALY_RANK_ENABLED", "CALL_GRAPH_ENABLED", "AI_CAUSE_QUESTIONS", "AI_FAULT_ONSET", "AI_TIMELINE_CHANGES_MORE")
COMBINATIONS = [on for n in range(len(OTHERS) + 1) for on in itertools.combinations(OTHERS, n)]
ALL = (SWITCH, VIEW, *OTHERS, "AI_CAUSE_NAMING", "NODE_NEIGHBORS_ENABLED", "AI_TOOL_RESULT_DETAILS")


def _set(monkeypatch, *on, value=None):
    for name in ALL:
        monkeypatch.delenv(name, raising=False)
    for name in on:
        monkeypatch.setenv(name, "true")
    if value is not None:
        monkeypatch.setenv(SWITCH, value)


def _prompt(monkeypatch, *on, value=None):
    _set(monkeypatch, *on, value=value)
    return prompts.system_message()


def _offered(monkeypatch, *on, value=None):
    _set(monkeypatch, *on, value=value)
    return tools.offer_quiet_changes(tools.offer_timeline_changes(get_tools_definition(SimpleNamespace(_filter_tools_by_role=lambda t: t))))


def _timeline(offered):
    return next(t for t in offered if t["function"]["name"] == "timeline")["function"]


# the one switch rule (app/services/switch.py, fixtures/switch_cases.json)
@pytest.mark.parametrize("value", ["true", "TRUE", " true ", "1", "on", "yes"])
def test_the_switch_is_on_for_the_switch_rules_words(monkeypatch, value):
    _set(monkeypatch, value=value)
    assert tools.quiet_changes_on()


@pytest.mark.parametrize("value", [None, "", "false", "no", "0", "t"])
def test_the_switch_is_off_otherwise(monkeypatch, value):
    _set(monkeypatch, value=value)
    assert not tools.quiet_changes_on()


@pytest.mark.parametrize("on", COMBINATIONS, ids=lambda on: "+".join(on) or "none")
@pytest.mark.parametrize("view", [False, True], ids=["", "view"])
@pytest.mark.parametrize("value", ["", "false", "0"])
def test_off_the_prompt_and_the_tools_are_to_the_byte_what_they_were(monkeypatch, on, view, value):
    on = (*on, VIEW) if view else on
    before, tools_before = _prompt(monkeypatch, *on), json.dumps(_offered(monkeypatch, *on))
    assert _prompt(monkeypatch, *on, value=value) == before
    assert json.dumps(_offered(monkeypatch, *on, value=value)) == tools_before
    assert "config_in_use" not in before and "near_time" not in tools_before


def _issues(offered):
    return next(t for t in offered if t["function"]["name"] == "issues")["function"]


def _apart_from(offered, *names):
    return json.dumps([t for t in offered if t["function"]["name"] not in names])


@pytest.mark.parametrize("on", COMBINATIONS, ids=lambda on: "+".join(on) or "none")
def test_without_the_changes_view_only_issues_says_its_service_rows(monkeypatch, on):
    assert _prompt(monkeypatch, *on, value="true") == _prompt(monkeypatch, *on)
    off, with_switch = _offered(monkeypatch, *on), _offered(monkeypatch, *on, value="true")
    assert _apart_from(with_switch, "issues") == _apart_from(off, "issues")
    assert _issues(with_switch)["description"] == _issues(off)["description"] + tools.ISSUES_SERVICE_ENDPOINTS
    assert _issues(with_switch)["parameters"] == _issues(off)["parameters"]


@pytest.mark.parametrize("on", COMBINATIONS, ids=lambda on: "+".join(on) or "none")
def test_on_only_its_line_is_added_right_after_the_rule_for_state_questions(monkeypatch, on):
    off, text = _prompt(monkeypatch, VIEW, *on), _prompt(monkeypatch, VIEW, *on, value="true")
    before, after = text.split("\n" + prompts.CONFIG_CHANGE_RULE + "\n")  # once
    assert before + "\n" + after == off
    assert len(text) - len(off) == len(prompts.CONFIG_CHANGE_RULE) + 1
    # after the rule for state questions, and after the one order rule where it follows that line
    state = next(line for line in off.split("\n") if line.startswith("- 클러스터·네임스페이스의 상태를 묻는 질문"))
    rest = off.split(state + "\n", 1)[1].split("\n")[0]
    tail = rest if rest.startswith("- **\"왜 깨졌어?\"") else state
    assert before.endswith(tail)


def test_the_line_names_only_what_the_model_is_offered_with_it():
    for name in ("`timeline`", "`view: \"changes\"`", "`near_time`", "`config_in_use`", "`used_by`", "`keys`", "`issues`"):
        assert name in prompts.CONFIG_CHANGE_RULE
    assert tools.CONFIG_CHANGES_PARAM == "near_time"


# What was failing before is a cause on the terms of ai.faultOnset: when a call shows the asked symptom coming from it.
def test_with_when_a_failure_began_on_both_say_the_same_of_what_was_there_before(monkeypatch):
    text = _prompt(monkeypatch, VIEW, "AI_FAULT_ONSET", value="true")
    assert prompts.ONSET_SECTION in text and prompts.CONFIG_CHANGE_RULE in text
    same = "물은 증상이 그것에서 온다는 호출"
    assert same in prompts.ONSET_SECTION and same in prompts.CONFIG_CHANGE_RULE
    assert "따로" in prompts.CONFIG_CHANGE_RULE and "시작한 때" in prompts.CONFIG_CHANGE_RULE


def test_on_timeline_takes_near_time_and_says_what_config_in_use_is(monkeypatch):
    off, on = _offered(monkeypatch, VIEW), _offered(monkeypatch, VIEW, value="true")
    before, after = _timeline(off), _timeline(on)
    assert after["description"] == before["description"] + tools.CONFIG_CHANGES_DESCRIPTION
    assert after["parameters"]["properties"] == {**before["parameters"]["properties"], "near_time": tools.CONFIG_CHANGES_PARAM_SPEC}
    assert _apart_from(on, "timeline", "issues") == _apart_from(off, "timeline", "issues")
    assert _issues(on)["description"] == _issues(off)["description"] + tools.ISSUES_SERVICE_ENDPOINTS
    for words in ("config_in_use", "never a value", "pods_with_old_data", "no rollout, no new pod and no event", "kube-state-metrics"):
        assert words in tools.CONFIG_CHANGES_DESCRIPTION
    assert "NoReadyEndpoints" in tools.ISSUES_SERVICE_ENDPOINTS


@pytest.mark.parametrize("value", ["", "false"])
def test_mcp_lists_near_time_only_with_the_switch_and_the_view(monkeypatch, value):
    _set(monkeypatch, VIEW, value=value)
    off = mcp_server._read_tools()
    assert "near_time" not in off["timeline"].input_schema["properties"]
    _set(monkeypatch, value="true")
    assert "near_time" not in mcp_server._read_tools()["timeline"].input_schema["properties"]
    _set(monkeypatch, VIEW, value="true")
    on = mcp_server._read_tools()
    assert set(on["timeline"].input_schema["properties"]) == {*off["timeline"].input_schema["properties"], "near_time"}
    others = lambda tools_: {n: t.description for n, t in tools_.items() if n not in ("timeline", "issues")}  # noqa: E731
    assert others(on) == others(off)
    assert on["issues"].description == off["issues"].description + " " + " ".join(tools.ISSUES_SERVICE_ENDPOINTS.split())


ARGS = {"view": "changes", "namespace": "shop", "near_time": "2026-11-27T08:00:00Z"}


@pytest.mark.parametrize("on, value, args, sent", [
    ((VIEW,), "", ARGS, {"view": "changes", "namespace": "shop"}),
    ((VIEW,), "false", ARGS, {"view": "changes", "namespace": "shop"}),
    ((VIEW,), "true", ARGS, {"view": "changes", "namespace": "shop", "near_time": "2026-11-27T08:00:00Z"}),
    # without the view's switch dispatch drops view, and near_time with it
    ((), "true", ARGS, {"namespace": "shop"}),
    # the events view does not read it
    ((VIEW,), "true", {**ARGS, "view": "events"}, {"view": "events", "namespace": "shop"}),
])
async def test_near_time_reaches_tool_server_only_with_the_switch_and_the_changes_view(monkeypatch, on, value, args, sent):
    _set(monkeypatch, *on, value=value)
    service = SimpleNamespace(_call_tool_server=AsyncMock(return_value="{}"), cluster_name="self", _is_tool_allowed=lambda name: True)
    await execute_function_with_context(service, "timeline", dict(args), SimpleNamespace(state={}, cache={}, session_id="s"))
    service._call_tool_server.assert_awaited_once_with("timeline", sent)
