"""Finding a cause past the first failure (AI_CAUSE_DISCOVERY, chart ai.causeDiscovery, off by default): the words of the
tools whose answers carry more with it on, the chat's section and the lines that end its reading early, and the rule cards.
Off, every tool list, the prompt and the cards are what they were to the byte."""
import hashlib
import json
import re

import pytest

from app.services import rule_cards
from app.services.ai import prompts, tools
from app.services.ai.tools import get_tools_definition
from tests.test_cause_questions_switch import BEFORE, COMBINATIONS
from tests.test_cause_questions_switch import OTHERS as Q_OTHERS
from tests.renamed_tools import earlier

SWITCH = "AI_CAUSE_DISCOVERY"


class _Service:
    def _filter_tools_by_role(self, listed):
        return listed


def _offered(monkeypatch, value=None):
    monkeypatch.delenv(SWITCH, raising=False)
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    return tools.offer_cause_discovery(get_tools_definition(_Service()))


def _description(listed, name):
    (fn,) = [t["function"] for t in listed if t["function"]["name"] == name]
    return fn["description"]


@pytest.mark.parametrize("value", ["true", "TRUE", " true ", "1", "on", "yes"])
def test_the_switch_is_on_for_the_switch_rules_words(monkeypatch, value):
    monkeypatch.setenv(SWITCH, value)
    assert tools.cause_discovery_on()


@pytest.mark.parametrize("value", [None, "", "false", "no", "0", "t"])
def test_off_every_tool_is_what_it_was(monkeypatch, value):
    base = get_tools_definition(_Service())
    assert json.dumps(_offered(monkeypatch, value), ensure_ascii=False) == json.dumps(base, ensure_ascii=False)
    assert not tools.cause_discovery_on()


def test_on_only_the_listed_tools_get_their_words_after_their_own(monkeypatch):
    off, on = _offered(monkeypatch), _offered(monkeypatch, "true")
    changed = {}
    for a, b in zip(off, on):
        name = a["function"]["name"]
        if a != b:
            assert b["function"]["description"].startswith(a["function"]["description"])
            assert {k: v for k, v in b["function"].items() if k != "description"} == {k: v for k, v in a["function"].items() if k != "description"}
            changed[name] = b["function"]["description"][len(a["function"]["description"]):]
    assert changed == tools._CAUSE_DISCOVERY
    assert "MixedBackends" in changed["issues"] and "TargetPortNotExposed" in changed["issues"] and "SelectorNotAsApplied" in changed["issues"]
    assert "wiring_note" in changed["anomaly_rank"]
    # when and how often: the issue check's timing, and the log tools' shapes
    assert "at_start_only" in changed["issues"] and "keeps its severity" in changed["issues"]
    assert "timing" in changed["anomaly_rank"]
    assert changed["logsearch"] == changed["logs_query"] == tools.LOG_SHAPES and "after_start_seconds" in tools.LOG_SHAPES
    # what changed around then
    assert changed["issues"].endswith(tools.ISSUES_CHANGES) and "changed_near" in tools.ISSUES_CHANGES
    # a Service's path to its pods
    assert changed["k8s_check_service_connectivity"] == tools.SERVICE_PATH and "broken_at" in tools.SERVICE_PATH


# --- the chat's prompt ---

PROMPT_SWITCHES = (*Q_OTHERS, "AI_CAUSE_QUESTIONS", "AI_FAULT_ONSET", "AI_TIMELINE_CHANGES_MORE", "NODE_NEIGHBORS_ENABLED", "AI_QUIET_CHANGES",
                   "AI_CAUSE_NAMING", "AI_EDGE_GAP")
# What the section and the lines add to the prompt with no other switch on, so a longer text is seen here: every model call
# of an answer sends it (English in the place of Korean lines, hence fewer bytes than characters).
ADDED_CHARS, ADDED_BYTES = 1996, 1976


def _prompt(monkeypatch, *on, value=None):
    for name in (*PROMPT_SWITCHES, SWITCH):
        monkeypatch.delenv(name, raising=False)
    for name in on:
        monkeypatch.setenv(name, "true")
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    return prompts.system_message()


@pytest.mark.parametrize("on", COMBINATIONS, ids=lambda on: "+".join(on) or "none")
@pytest.mark.parametrize("value", [None, "", "false"])
def test_off_the_chats_prompt_is_to_the_byte_what_it_was(monkeypatch, on, value):
    off = _prompt(monkeypatch, *on, value=value)
    off = earlier(off)
    assert (len(off), len(off.encode()), hashlib.sha256(off.encode()).hexdigest()) == BEFORE[on]
    assert "Before naming a cause" not in off and "When you find a problem" not in off


@pytest.mark.parametrize("on", COMBINATIONS, ids=lambda on: "+".join(on) or "none")
def test_on_the_section_once_and_the_lines_that_end_the_reading_early_give_way(monkeypatch, on):
    off, text = _prompt(monkeypatch, *on), _prompt(monkeypatch, *on, value="true")
    assert text.count(prompts.DISCOVERY_SECTION) == 1
    back = text.replace(prompts.DISCOVERY_SECTION + "\n\n", "")
    for line, words in prompts.DISCOVERY_LINES.items():
        assert words in back
        back = back.replace(words, line)
    assert back == off
    for line in (prompts._FEW_CALLS_RULE, prompts._FOUND_RULE, prompts._LOGS_RULE):
        assert line not in text.split("\n")
    assert text.index(prompts.DISCOVERY_SECTION) < text.index(prompts._NAMESPACE_HEADING)
    if not on:
        assert (len(text) - len(off), len(text.encode()) - len(off.encode())) == (ADDED_CHARS, ADDED_BYTES)


def test_with_the_rules_for_why_questions_theirs_stay_and_the_section_is_added(monkeypatch):
    both, questions = _prompt(monkeypatch, "AI_CAUSE_QUESTIONS", value="true"), _prompt(monkeypatch, "AI_CAUSE_QUESTIONS")
    assert both.replace(prompts.DISCOVERY_SECTION + "\n\n", "") == questions
    onset = _prompt(monkeypatch, "AI_FAULT_ONSET", "AI_CAUSE_QUESTIONS", value="true")
    assert onset.index(prompts.CAUSE_SECTION) < onset.index(prompts.ONSET_SECTION) < onset.index(prompts.DISCOVERY_SECTION) < onset.index(prompts._NAMESPACE_HEADING)


def test_the_section_names_no_case_and_no_tool_first():
    section = prompts.DISCOVERY_SECTION
    hangul = "[" + chr(0xAC00) + "-" + chr(0xD7A3) + "]"
    assert not re.search(hangul, section + prompts.DISCOVERY_FOUND_RULE)
    assert "call it first" not in section.lower() and "first call" not in section.lower()


# --- rule cards ---

def _kinds(cards):
    return [c.kind for c in cards]


def test_off_the_cards_are_what_they_were(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    off = rule_cards.cards_of("", "", False)
    assert off == rule_cards.cards_of("", "", False, False) and "traffic_misrouted" not in _kinds(off)
    (crash,) = [c for c in off if c.kind == "crash"]
    assert crash.checks[4].text == "A dependency it calls at start that refuses or times out (the error line names it)"
    monkeypatch.setenv("AI_RULE_CARDS_INVESTIGATIONS", "true")
    assert rule_cards.load().cards == off
    # a chart's card marked for the switch is left out too
    marked = json.dumps([{"kind": "mine", "cause_discovery": True, "title": "t", "terms": ["x y"], "checks": [{"check": "c", "tools": ["issues"]}]}])
    assert "mine" not in _kinds(rule_cards.cards_of(marked, "", False))


def test_on_the_misrouted_traffic_card_is_added_and_crash_says_when_start_up_is_not_a_cause(monkeypatch):
    off, on = rule_cards.cards_of("", "", False), rule_cards.cards_of("", "", False, True)
    assert _kinds(on) == _kinds(off) + ["traffic_misrouted"]
    changed = {(a.kind, i) for a, b in zip(off, on) for i, (x, y) in enumerate(zip(a.checks, b.checks)) if x != y}
    assert changed == {("crash", 4)}
    (crash,) = [c for c in on if c.kind == "crash"]
    assert crash.checks[4].text.endswith("is start-up, not the cause") and crash.checks[4].tools == off[0].checks[4].tools
    assert _kinds(rule_cards.pick(on, texts=["issues lists MixedBackends for Service/frontend"])) == ["traffic_misrouted"]
    monkeypatch.setenv("AI_RULE_CARDS_INVESTIGATIONS", "true")
    monkeypatch.setenv(SWITCH, "true")
    assert rule_cards.load().cards == on
    text, kinds = rule_cards.render([on[-1]], rule_cards.offered_names(get_tools_definition(_Service())), source=rule_cards.CHAT_SOURCE)
    assert kinds == ["traffic_misrouted"] and "first broken hop" in text
