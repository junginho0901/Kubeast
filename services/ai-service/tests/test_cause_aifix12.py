"""The twelfth bundle: ai.anomalyWorkloadPeaks (anomaly_rank's description and the record of its highest values),
ai.causeAnswerShort (a line in AI Chat's cause rules) and the answer's length in the record. Names here are written for this test."""
import json

import pytest

from app.services.ai import cause_mode, cause_prompt_lines, cause_verify
from app.services.ai import tools as catalog
from tests.test_cause_aifix8 import ALL_TOOLS, ASK, DRAFT
from tests.test_cause_aifix8 import clean as _clean8  # noqa: F401  (autouse fixture)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in ("AI_CAUSE_CURRENT_STATE_FIRST", "AI_CAUSE_ANSWER_SHORT", "AI_ANOMALY_WORKLOAD_PEAKS", "AI_CAUSE_CLOSING_LABEL", "AI_CAUSE_CLOSING_OBJECT"):
        monkeypatch.delenv(name, raising=False)


def description(tools, name):
    return next(t["function"]["description"] for t in tools if t["function"]["name"] == name)


# ---- ai.causeAnswerShort ----------------------------------------------------------------------------------------------


def test_answer_short_off_or_without_the_cause_mode_the_rules_are_empty(monkeypatch):
    monkeypatch.delenv("AI_CAUSE_MODE", raising=False)
    monkeypatch.setenv("AI_CAUSE_ANSWER_SHORT", "true")
    assert cause_prompt_lines.rules(chat=True) == ""
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert cause_prompt_lines.rules(chat=True) == cause_prompt_lines.ANSWER_SHORT
    monkeypatch.setenv("AI_CAUSE_ANSWER_SHORT", "false")
    assert cause_prompt_lines.rules(chat=True) == ""


def test_answer_short_is_in_ai_chat_only_after_the_closing_lines(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_CLOSING_OBJECT", "true")
    monkeypatch.setenv("AI_CAUSE_CLOSING_LABEL", "true")
    before = cause_prompt_lines.rules(chat=True)
    investigation = cause_prompt_lines.rules()
    monkeypatch.setenv("AI_CAUSE_ANSWER_SHORT", "true")
    assert cause_prompt_lines.rules() == investigation
    assert cause_prompt_lines.rules(chat=True) == before + cause_prompt_lines.ANSWER_SHORT
    line = cause_prompt_lines.ANSWER_SHORT
    assert line.count("\n") == 1 and line.endswith("\n") and len(line) < 330
    assert "at most four" in line and "for each call" not in line


def test_answer_short_prompts_differ_by_that_line_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    monkeypatch.setenv("AI_CAUSE_ANSWER_SHORT", "true")
    on = cause_mode.chat_turn(ASK, ALL_TOOLS).prompt
    assert on != off and on.replace(cause_prompt_lines.ANSWER_SHORT, "", 1) == off
    assert cause_prompt_lines.ANSWER_SHORT not in cause_mode.investigation_turn(ALL_TOOLS).prompt


# ---- ai.anomalyWorkloadPeaks ------------------------------------------------------------------------------------------


def test_anomaly_rank_is_described_with_the_highest_values_only_when_the_switch_is_on(monkeypatch):
    offer = catalog.offer_ended_and_silence_scope
    assert json.dumps(offer(ALL_TOOLS), sort_keys=True) == json.dumps(ALL_TOOLS, sort_keys=True)
    monkeypatch.setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
    on = offer(ALL_TOOLS)
    assert [t["function"]["name"] for a, t in zip(ALL_TOOLS, on) if a != t] == ["anomaly_rank"]
    assert description(on, "anomaly_rank") == description(ALL_TOOLS, "anomaly_rank") + catalog.ANOMALY_PEAKS_WORDS


# ---- the record -------------------------------------------------------------------------------------------------------


def rank_call(number, highest):
    text = json.dumps({"findings": [], "normal": ["cpu_throttling"], "highest": [{"check": "cpu_throttling"}] * highest})
    return cause_verify.Call(number, "anomaly_rank", {"namespace": "ns-1"}, True, text)


def test_the_record_has_the_answers_length_and_the_highest_values_only_with_a_switch(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn(ASK, ALL_TOOLS)
    turn.calls = [rank_call(0, 3), rank_call(1, 2)]
    turn.keep(DRAFT)
    assert "answer_chars" not in turn.record_checks() and "anomaly_highest" not in turn.record_checks()
    monkeypatch.setenv("AI_ANOMALY_WORKLOAD_PEAKS", "true")
    turn.keep(DRAFT)
    got = turn.record_checks()
    assert got["answer_chars"] == len(DRAFT) and got["anomaly_highest"] == 5
    turn.calls = []
    assert "anomaly_highest" not in turn.record_checks()
    monkeypatch.delenv("AI_ANOMALY_WORKLOAD_PEAKS")
    monkeypatch.setenv("AI_CAUSE_ANSWER_SHORT", "true")
    turn.keep(DRAFT + "x")
    assert turn.record_checks()["answer_chars"] == len(DRAFT) + 1


# ---- ai.causeCurrentStateFirst ----------------------------------------------------------------------------------------

from types import SimpleNamespace  # noqa: E402

from app.services.ai import cause_brief  # noqa: E402


def _graph():
    nodes = [{"id": f"p{i}", "kind": "Pod", "name": f"web-{i}", "status": "CrashLoopBackOff" if i == 1 else "Running",
              "ready": "0/1" if i == 1 else "1/1", "nodeName": f"n{i}"} for i in range(8)]
    nodes.append({"id": "g", "kind": "Pod", "group": True, "count": 4, "status": "Running", "restarted": 2, "name": "web"})
    return cause_brief.Graph({"nodes": nodes, "edges": []})


def _context(**kw):
    cand = SimpleNamespace(key=("Deployment", "shop", "web"), graph_read=True)
    return cause_brief._context(_graph(), cand, ["p1", "p0", "g"] + [f"p{i}" for i in range(2, 8)], [], [])


def test_current_state_off_the_pods_are_the_first_three_as_before(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    pods = _context()["pods"]
    assert pods[:3] == ["web-1 CrashLoopBackOff 0/1", "web-0 Running 1/1", "4 pods Running"] and pods[3] == "and 6 more"


def test_current_state_on_the_pods_are_a_table_of_ready_status_and_node(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_CURRENT_STATE_FIRST", "true")
    pods = _context()["pods"]
    assert pods[:3] == ["web-1 0/1 CrashLoopBackOff on n1", "web-0 1/1 Running on n0", "4 pods Running, 2 restarted"]
    assert len(pods) == cause_brief.CURRENT_PODS_MAX + 1 and pods[-1] == "and 3 more"
    monkeypatch.delenv("AI_CAUSE_MODE")
    assert _context()["pods"][-1] == "and 6 more"  # without the cause mode the switch does nothing


def _brief_doc(rows):
    cands = [{"rank": i, "id": f"Deployment/shop/web-{i}", "why": "changed before it started", "start": "not known", "changes": "not read",
              "context": {"owner": f"Deployment/shop/web-{i}", "pods": list(rows)}} for i in (1, 2)]
    return {"brief": "head", "scope": {"namespace": "shop"}, "summary": {}, "candidates": cands,
            "symptoms": [{"id": f"Pod/shop/s-{i}", "reason": "x" * 60} for i in range(6)], "not_read": []}


def test_current_state_table_is_cut_back_before_anything_the_brief_keeps_without_it(monkeypatch):
    import copy

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off_rows = [f"web-{i} Running 1/1" for i in range(3)] + ["and 3 more"]
    on_rows = [f"web-{i} 1/1 Running on node-ip-10-0-0-{i}" for i in range(6)] + ["and 3 more"]
    off_doc = _brief_doc(off_rows)
    limit = len(cause_brief._dump(off_doc)) + cause_brief._WRAP + 8 + 20  # the table with the switch off fits whole
    off_text, off_cut = cause_brief.fit(copy.deepcopy(off_doc), limit)
    assert off_cut == ""
    monkeypatch.setenv("AI_CAUSE_CURRENT_STATE_FIRST", "true")
    assert len(cause_brief._dump(_brief_doc(on_rows))) > limit - cause_brief._WRAP - 8  # it does not fit before the cut
    on_doc = _brief_doc(on_rows)
    on_text, on_cut = cause_brief.fit(on_doc, limit)
    assert on_cut == "candidates' current pods beyond three"
    assert on_doc["candidates"][-1]["context"]["pods"] == ["web-0 1/1 Running", "web-1 1/1 Running", "web-2 1/1 Running", "and 6 more"]
    assert len(on_doc["symptoms"]) == 6
