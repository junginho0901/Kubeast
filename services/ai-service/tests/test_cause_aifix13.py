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
