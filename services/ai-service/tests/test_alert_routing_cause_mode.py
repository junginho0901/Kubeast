"""The alert reading order of alerts_list with routing reaches the prompt of the cause question mode too: the mode makes
its prompt anew from system_message(), so the order goes in again where the tool is offered with routing, and with the
switch off, or no routing argument offered, the prompt is the bytes the mode made."""
from unittest import mock

import pytest

from app.services.ai import cause_mode, prompts, tools

SWITCH = "AI_ALERT_ROUTING"
CATALOGUE = [*tools.CLUSTER_METRICS_TOOLS, *tools.K8S_READONLY_TOOLS]
QUESTION = "why didn't the alert reach anyone?"
ALERTS = ["why didn't the alert reach anyone?", "알림이 안 와요 왜?"]
OTHER = ["why does the api pod crash?", "왜 web 파드가 재시작해?"]
PAIR = {"prometheus_rules", "alerts_list"}


@pytest.fixture(autouse=True)
def modes(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    monkeypatch.delenv("AI_CAUSE_TRACE_FIRST", raising=False)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")


def _turn(offered, question=QUESTION):
    # the whole catalogue, not a few tools: with every tool offered alerts_list is far down TOOL_ORDER
    return cause_mode.chat_turn(question, offered)


def _names(turn):
    return [cause_mode.tool_name(t) for t in turn.tools]


def _before(monkeypatch, offered, question):
    """The turn as it was made before the alert tools came first: pick_tools(tools) alone."""
    with mock.patch.object(cause_mode, "ALERT_FIRST", ()):
        return _turn(offered, question)


def _full(monkeypatch, routing=True):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    if routing:
        monkeypatch.setenv(SWITCH, "true")
    return tools.offer_alert_routing(tools.module_tools())


@pytest.mark.parametrize("question", ALERTS)
def test_on_an_alert_cause_question_gets_the_rules_and_the_alerts_within_the_limit(monkeypatch, question):
    offered = _full(monkeypatch)
    before = _names(_before(monkeypatch, offered, question))
    assert PAIR <= set(before)  # TOOL_ORDER holds the two within the limit without coming first
    names = _names(_turn(offered, question))
    assert PAIR <= set(names) and len(names) == cause_mode.TOOL_LIMIT
    # the others are the first of TOOL_ORDER, as before
    ranked = sorted(set(before) - PAIR, key=cause_mode.TOOL_ORDER.index)
    assert set(names) - PAIR == set(ranked[:cause_mode.TOOL_LIMIT - 2])


@pytest.mark.parametrize("question", OTHER)
def test_on_another_cause_question_picks_what_it_picked(monkeypatch, question):
    offered = _full(monkeypatch)
    before = _before(monkeypatch, offered, question)
    turn = _turn(offered, question)
    assert _names(turn) == _names(before)
    assert prompts.with_alert_routing(turn.prompt, turn.tools) == prompts.with_alert_routing(before.prompt, before.tools)


def _without_routing_argument(offered):
    out = []
    for t in offered:
        fn = t["function"]
        if fn["name"] == "alerts_list":
            props = {k: v for k, v in fn["parameters"]["properties"].items() if k != "routing"}
            t = {**t, "function": {**fn, "parameters": {**fn["parameters"], "properties": props}}}
        out.append(t)
    return out


@pytest.mark.parametrize("how", ["switch off", "no routing argument"])
def test_without_routing_an_alert_cause_question_picks_what_it_picked(monkeypatch, how):
    offered = tools.module_tools() if how == "switch off" else _without_routing_argument(_full(monkeypatch))
    assert not tools.alert_routing_offered(offered)
    before = _before(monkeypatch, offered, ALERTS[0])
    turn = _turn(offered, ALERTS[0])
    assert _names(turn) == _names(before) and turn.prompt == before.prompt


def test_the_reading_order_is_in_the_prompt_only_with_the_tool(monkeypatch):
    for routing in (False, True):
        offered = _full(monkeypatch, routing)
        for question in (*ALERTS, *OTHER):
            turn = _turn(offered, question)
            text = prompts.with_alert_routing(turn.prompt, turn.tools)
            has_tool = "alerts_list" in _names(turn) and tools.alert_routing_offered(turn.tools)
            assert (text != turn.prompt) == has_tool
            assert has_tool == (routing and question in ALERTS)
        monkeypatch.delenv(SWITCH, raising=False)


def test_the_alert_first_keeps_the_limit_with_trace_first(monkeypatch):
    offered = _full(monkeypatch)
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    names = _names(_turn(offered, ALERTS[0]))
    assert PAIR <= set(names) and len(names) <= cause_mode.TOOL_LIMIT


def test_the_question_is_a_cause_question():
    assert cause_mode.is_cause_question(QUESTION)


def test_on_the_cause_mode_prompt_holds_the_reading_order(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    turn = _turn(tools.offer_alert_routing(CATALOGUE))
    assert "alerts_list" in {cause_mode.tool_name(t) for t in turn.tools}
    text = prompts.with_alert_routing(turn.prompt, turn.tools)
    assert text != turn.prompt and "①" in text and "③" in text


def test_off_the_cause_mode_prompt_is_the_bytes_it_was():
    turn = _turn(tools.offer_alert_routing(CATALOGUE))
    assert prompts.with_alert_routing(turn.prompt, turn.tools) == turn.prompt


def test_without_the_routing_argument_the_prompt_is_the_bytes_it_was(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    turn = _turn(CATALOGUE)  # offered without the switch's definitions: alerts_list has no routing
    assert prompts.with_alert_routing(turn.prompt, turn.tools) == turn.prompt


def test_a_cause_question_that_names_no_alert_is_sent_nothing_of_routing(monkeypatch):
    """alerts_list is among the tools of every cause question, so the reading order goes with the question's words: a
    question that names no alert object gets the tool as it is without the switch, and a prompt the order leaves alone."""
    offered = _full(monkeypatch)
    plain = {t["function"]["name"]: t for t in tools.module_tools()}
    for question in OTHER:
        turn = _turn(offered, question)
        assert [t for t in turn.tools if t["function"]["name"] == "alerts_list"] == [plain["alerts_list"]]
        assert not tools.alert_routing_offered(turn.tools)
        assert prompts.with_alert_routing(turn.prompt, turn.tools) == turn.prompt
        assert prompts.ALERT_ROUTING_WHY_RULE not in turn.prompt
