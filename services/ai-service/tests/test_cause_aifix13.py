"""The thirteenth bundle: ai.toolResultsCompact (a tool result's JSON on one line for the model, and the record of what the
results, the first request and the answer's links took). Names here are written for this test."""
import json

import pytest

from app.services.ai import cause_mode, formatters, tool_result_compact
from tests.test_cause_aifix8 import ALL_TOOLS, ASK
from tests.test_cause_aifix8 import clean as _clean8  # noqa: F401  (autouse fixture)

ENV = "AI_TOOL_RESULTS_COMPACT"


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.delenv(ENV, raising=False)


PRETTY = json.dumps({"b": [1, 2, {"z": "é", "a": None}], "a": {"x": 1.5, "y": "line\nbreak"}}, ensure_ascii=False, indent=2)


def test_compact_json_keeps_keys_order_and_values_on_one_line():
    out = tool_result_compact.compact_json(PRETTY)
    assert "\n" not in out.replace("\\n", "")
    assert json.loads(out) == json.loads(PRETTY)
    assert list(json.loads(out)) == ["b", "a"]
    assert out.index('"b"') < out.index('"a"')
    assert "é" in out
    assert len(out) < len(PRETTY) * 0.8


def test_compact_json_leaves_text_that_is_not_json_alone():
    for text in ("plain text", "{not json", "# Pod log of x\nline"):
        assert tool_result_compact.compact_json(text) == text


def test_model_text_is_the_text_itself_while_the_switch_is_off(monkeypatch):
    assert tool_result_compact.model_text(PRETTY, True) == (PRETTY, False)
    monkeypatch.setenv(ENV, "true")
    text, compacted = tool_result_compact.model_text(PRETTY, True)
    assert compacted and text == tool_result_compact.compact_json(PRETTY)
    assert tool_result_compact.model_text(PRETTY, False) == (PRETTY, False)
    assert tool_result_compact.model_text("plain", True) == ("plain", False)


def test_the_cut_of_a_compacted_result_is_at_the_same_characters_of_the_shorter_text(monkeypatch):
    monkeypatch.setenv(ENV, "true")
    big = json.dumps({"items": [{"name": f"pod-{i}", "ready": "1/1"} for i in range(400)]}, indent=2)
    compacted, flag = tool_result_compact.model_text(big, True)
    cut = formatters._truncate_tool_result_for_llm(compacted, 2000, tool="k8s_get_resources", compact=flag)
    assert cut == compacted[:2000] + formatters._CUT_MARK
    assert cut.count('"name"') > formatters._truncate_tool_result_for_llm(big, 2000, tool="k8s_get_resources").count('"name"')


def test_a_log_answers_cut_measures_the_indent_it_was_written_with():
    answer = {"namespace": "a", "content": "line one\n" * 600}
    pretty = json.dumps(answer, indent=2)
    one_line = json.dumps(answer)
    off = formatters._truncate_tool_result_for_llm(pretty, 1500, tool="logfiles")
    assert off == formatters._cut_log_answer(pretty, 1500, "content") and "\n  " in off
    on = formatters._truncate_tool_result_for_llm(one_line, 1500, tool="logfiles", compact=True)
    assert on == formatters._cut_log_answer(one_line, 1500, "content", None)
    assert json.loads(on)["truncated"] is True and len(on) <= 1500 and "\n  " not in on


def test_default_cut_is_the_bytes_it_was():
    big = json.dumps({"items": list(range(3000))}, indent=2)
    assert formatters._truncate_tool_result_for_llm(big, 500) == big[:500] + formatters._CUT_MARK
    assert formatters._truncate_tool_result_for_llm(big, 500, tool="logfiles") == formatters._truncate_tool_result_for_llm(big, 500, tool="logfiles", compact=False)


def test_was_cut_knows_the_models_marks():
    assert tool_result_compact.was_cut("abc" + formatters._CUT_MARK)
    assert tool_result_compact.was_cut(json.dumps({"truncated_for_llm": "earlier lines left out", "content": "x"}))
    assert tool_result_compact.was_cut("... (earlier lines truncated for LLM) ...\nlast lines")
    assert not tool_result_compact.was_cut('{"ok": true}')


def test_links_in_counts_console_links_only():
    answer = "see [pod a](/workloads/pods?detail=Pod/x/a) and [b](/nodes) but not [c](https://x.example/y) or [d](#frag)"
    assert tool_result_compact.links_in(answer) == 2
    assert tool_result_compact.links_in("") == 0


def _turn(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    return cause_mode.chat_turn(ASK, ALL_TOOLS)


def test_record_has_the_sizes_the_input_parts_and_the_links_only_with_the_switch(monkeypatch):
    turn = _turn(monkeypatch)
    turn.called("k8s_get_resources", {}, ok=True, step=1, text="{}")
    turn.note_result("k8s_get_resources", '{"a":1}', json.dumps({"a": 1}, indent=2), 6000)
    turn.input_parts["system"] = 10
    turn.keep("see [a](/nodes)")
    assert not {"result_chars", "input_parts", "answer_links"} & set(turn.record_checks())

    monkeypatch.setenv(ENV, "true")
    turn.note_result("k8s_get_resources", '{"a":1}', json.dumps({"a": 1}, indent=2), 6000)
    turn.note_result("k8s_get_resources", '{"b":1}' + formatters._CUT_MARK, json.dumps({"b": 1}, indent=2), 6000)
    turn.input_parts["system"] = 10
    turn.keep("see [a](/nodes) and [b](/workloads/pods)")
    record = turn.record_checks()
    assert record["result_chars"] == {"k8s_get_resources": {"calls": 2, "sent": 7 + 7 + len(formatters._CUT_MARK), "indented": len(json.dumps({"a": 1}, indent=2)) + len(json.dumps({"b": 1}, indent=2)), "cut": 1}}
    assert record["input_parts"] == {"system": 10}
    assert record["answer_links"] == 2


def test_the_would_be_length_is_of_the_indented_text_cut_at_the_models_length(monkeypatch):
    monkeypatch.setenv(ENV, "true")
    turn = _turn(monkeypatch)
    big = json.dumps({"items": list(range(2000))}, indent=2)
    sent = json.dumps({"items": list(range(2000))})[:1000] + formatters._CUT_MARK
    turn.note_result("k8s_get_resources", sent, big, 1000)
    row = turn.record_checks()["result_chars"]["k8s_get_resources"]
    assert row["indented"] == 1000 + len(formatters._CUT_MARK) and row["sent"] == len(sent) and row["cut"] == 1


def test_a_result_that_is_not_text_is_not_counted(monkeypatch):
    monkeypatch.setenv(ENV, "true")
    turn = _turn(monkeypatch)
    turn.note_result("x", None, None, 1000)
    assert "result_chars" not in turn.record_checks()


# ---- the brief's record (K12-4): cut always written, room, current_pods -----------------------------------------------

from app.services.ai import cause_brief  # noqa: E402
from tests import cause_brief_fixtures as fx  # noqa: E402
from tests.test_cause_aifix12 import _brief_doc  # noqa: E402
from tests.test_cause_brief_path import run as run_brief  # noqa: E402

CURRENT = "AI_CAUSE_CURRENT_STATE_FIRST"


def _first_state():
    return next(iter(fx.states()))


def test_room_is_the_one_expression_fit_uses():
    for limit in (100, 2500, 6000, 12000):
        assert cause_brief._room(limit) == max(200, limit - cause_brief._WRAP - 8)


def test_a_brief_within_its_limit_records_an_empty_cut_and_the_room(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    brief, _ = run_brief(_first_state(), "081", "what is wrong in the cluster?", True, 12000)
    assert brief.record["given"] is True
    assert brief.record["cut"] == "" and brief.record["room"] == cause_brief._room(12000)
    assert len(brief.text) <= brief.record["room"]


def test_a_brief_over_its_limit_records_the_steps_in_order(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(CURRENT, "true")
    state = _first_state()
    big, _ = run_brief(state, "081", "what is wrong in the cluster?", True, 12000)
    limit = max(len(big.text) * 3 // 4, 600)  # a limit fit can reach by cutting; below it the text stays over its room (fit's own rule)
    small, _ = run_brief(state, "081", "what is wrong in the cluster?", True, limit)
    assert small.record["cut"] and small.record["room"] == cause_brief._room(limit)
    assert small.record["cut"].split(", ")[0] in ("candidates' current pods beyond three", "symptoms", "the links' words")
    assert len(small.text) <= limit  # the room is the limit less the object around the text; fit can end a few characters over it


def test_the_text_is_the_same_with_the_record_written_or_not(monkeypatch):
    # the record is made from fit's own return values: the text is fit's text, the room is the limit less the wrap
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    state = _first_state()
    a, _ = run_brief(state, "081", "what is wrong in the cluster?", True, 6000)
    b, _ = run_brief(state, "081", "what is wrong in the cluster?", True, 6000)
    assert a.text == b.text and a.record == b.record


def test_current_pods_counts_the_tables_the_doc_holds():
    rows = [f"web-{i} 1/1 Running on n{i}" for i in range(6)] + ["and 3 more"]
    doc = _brief_doc(rows)
    assert cause_brief._current_pods_record(doc, "") == {"candidates": 2, "rows": 12, "shortened": False}
    assert cause_brief._current_pods_record(doc, "symptoms, candidates' current pods beyond three")["shortened"] is True
    assert cause_brief._current_pods_record({"candidates": [{"context": "not read"}, {"id": "x"}]}, "") == {"candidates": 0, "rows": 0, "shortened": False}


def test_current_pods_is_in_the_record_only_with_the_switch(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    state = _first_state()
    monkeypatch.delenv(CURRENT, raising=False)
    off, _ = run_brief(state, "081", "what is wrong in the cluster?", True, 12000)
    assert "current_pods" not in off.record
    monkeypatch.setenv(CURRENT, "true")
    on, _ = run_brief(state, "081", "what is wrong in the cluster?", True, 12000)
    pods = on.record["current_pods"]
    assert set(pods) == {"candidates", "rows", "shortened"} and pods["shortened"] is False and pods["candidates"] >= 0


def test_a_brief_that_was_not_given_has_no_cut_or_room(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    plan = cause_brief.Plan("what is wrong in the cluster?", ("issues",), changes_view=True, now=fx.NOW, clock=lambda: 0.0)
    brief = plan.brief(12000)
    assert brief.record["given"] is False and not {"cut", "room", "current_pods"} & set(brief.record)


def test_the_cause_checks_output_carries_the_brief_record(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    turn = cause_mode.chat_turn(ASK, ALL_TOOLS)
    brief, _ = run_brief(_first_state(), "081", "what is wrong in the cluster?", True, 12000)
    turn.brief = brief.record
    usage = cause_mode.with_axes({}, turn)
    assert usage["cause_brief"]["cut"] == "" and usage["cause_brief"]["room"] == brief.record["room"]


def test_the_before_hashes_leave_out_only_what_the_brief_record_gained():
    from tests.claude_code_fake import without_times

    old = {"given": True, "chars": 10, "reads": 5, "candidates": ["a"], "seconds": 1.0}
    new = {**old, "cut": "", "room": 100, "current_pods": {"candidates": 1, "rows": 2, "shortened": False}}
    assert without_times(new) == without_times(old)
    assert without_times({**old, "cut": "symptoms", "room": 100})["cut"] == "symptoms"  # a real cut is still held
    assert without_times({"cut": "", "room": 1}) == {"cut": "", "room": 1}  # no other record is touched
    assert without_times({"saved": [new]}) == {"saved": [without_times(old)]}
