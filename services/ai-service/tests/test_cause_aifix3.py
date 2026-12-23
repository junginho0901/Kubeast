"""ai.windowValues, ai.causeNoteKeepsForm, ai.causeNoteDraftAtLimit, the note's record (`cause_note`, ai.causeOneNote) and
the several-field changes of ai.causeReverted: off, nothing changes; on, each does what its module says. Questions and names
here are written for this test."""
import re
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from app.services.ai import cause_brief, cause_ledger, cause_mode, lean_note, prompts, window_values
from app.services.ai import tools as catalog
from tests.test_cause_mode_subscription import (CHECKING, DESCRIBE, DESCRIBE_2, DRAFT, FINAL, ClaudeCode, chat, kept, notes_of,
                                                api_replies)

ALL_TOOLS = catalog.module_tools()
WINDOW = "AI_WINDOW_VALUES"


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in (WINDOW, "AI_CAUSE_NOTE_KEEPS_FORM", "AI_CAUSE_NOTE_DRAFT_AT_LIMIT", "AI_CAUSE_ONE_NOTE", "AI_CAUSE_LEAN_NOTE"):
        monkeypatch.delenv(name, raising=False)


# ---- ai.windowValues -----------------------------------------------------------------------------------------------

NEW_WORDS = (window_values.TREND_WORDS, window_values.HISTOGRAM_WORDS, window_values.TRACE_WORDS,
             window_values.TRACES_METRICS_WORDS, window_values.PROMETHEUS_METRICS_WORDS)


def test_off_the_prompt_is_the_bytes_it_was(monkeypatch):
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE
    monkeypatch.setenv(WINDOW, "false")
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE


def test_on_three_lines_change_and_nothing_else(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    before, after = prompts.SYSTEM_MESSAGE.split("\n"), prompts.system_message().split("\n")
    assert len(before) == len(after)
    changed = [(a, b) for a, b in zip(before, after) if a != b]
    assert len(changed) == 3
    assert all(b.startswith(a) or a.split("`")[0] == b.split("`")[0] for a, b in changed)
    assert sum(len(b) - len(a) for a, b in changed) == (
        len(window_values.TREND_WORDS) + len(window_values.HISTOGRAM_WORDS) + len(window_values.TRACE_WORDS)
        + len(window_values.TRACE_TREND_NEW) - len(window_values.TRACE_TREND_OLD))


def test_the_trend_line_and_the_trace_line_no_longer_send_the_error_rate_two_ways(monkeypatch):
    old = "오류율·지연 추이는 `traces_metrics`"
    assert old in prompts.SYSTEM_MESSAGE and "오류율)는 `prometheus_query`" in prompts.SYSTEM_MESSAGE
    monkeypatch.setenv(WINDOW, "true")
    text = prompts.system_message()
    assert old not in text and "오류율)는 `prometheus_query`" in text
    assert "히스토그램·카운터가 있으면 그것으로 셉니다" in text and "근사값" in text


def test_the_new_words_hold_no_number_no_fixed_window_and_no_metric_or_service_name():
    for words in NEW_WORDS:
        assert not re.search(r"\d", words), words
        assert not re.search(r"\b(minute|hour|second)s?\b(?<!seconds)", words.replace("seconds or milliseconds", ""))
        for name in ("http_", "request_duration", "cart", "checkout", "frontend", "kube_", "container_"):
            assert name not in words
    assert "[<구간>]" in window_values.TREND_WORDS and "<지연 히스토그램>_bucket" in window_values.TREND_WORDS


def test_the_cause_mode_prompt_carries_the_lines_and_agrees_with_its_fallback(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(WINDOW, "true")
    monkeypatch.setenv("AI_CAUSE_METRICS_FALLBACK", "true")
    turn = cause_mode.chat_turn("Why is the api slow?", ALL_TOOLS)
    assert turn is not None
    for words in (window_values.TREND_WORDS, window_values.HISTOGRAM_WORDS, window_values.TRACE_WORDS):
        assert words in turn.prompt
    # the fallback line is the case of a Prometheus that cannot be read: the traces then, said to be from the traces
    assert "traces_metrics" in turn.prompt and "not from Prometheus" in turn.prompt


def _described(tools):
    return {t["function"]["name"]: t["function"]["description"] for t in tools}


def test_the_tool_descriptions_change_only_on_and_only_for_the_two_tools(monkeypatch):
    assert window_values.offer_window_values(ALL_TOOLS) is ALL_TOOLS
    monkeypatch.setenv(WINDOW, "false")
    assert window_values.offer_window_values(ALL_TOOLS) is ALL_TOOLS
    monkeypatch.setenv(WINDOW, "true")
    out = window_values.offer_window_values(ALL_TOOLS)
    before, after = _described(ALL_TOOLS), _described(out)
    assert [t["function"]["name"] for t in out] == [t["function"]["name"] for t in ALL_TOOLS]
    for name in before:
        if name in ("traces_metrics", "prometheus_metrics"):
            assert after[name] != before[name]
        else:
            assert after[name] == before[name]
    assert after["prometheus_metrics"] == before["prometheus_metrics"] + window_values.PROMETHEUS_METRICS_WORDS
    assert after["traces_metrics"].replace(window_values.TRACES_METRICS_WORDS, "") == before["traces_metrics"]
    assert after["traces_metrics"].index("p95 latency per service.") < after["traces_metrics"].index(window_values.TRACES_METRICS_WORDS)


def test_a_tool_that_is_not_offered_is_not_added(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    rest = [t for t in ALL_TOOLS if t["function"]["name"] not in ("traces_metrics", "prometheus_metrics")]
    assert window_values.offer_window_values(rest) == rest


@pytest.mark.asyncio
async def test_the_offer_is_in_the_gate_after_the_stores_gates(monkeypatch):
    from app.services.ai import features

    monkeypatch.setenv(WINDOW, "true")
    tools = [t for t in ALL_TOOLS if t["function"]["name"] in ("traces_metrics", "prometheus_metrics", "issues")]

    async def features_of(*a, **kw):
        return {"prometheus": {"enabled": True}, "traceStore": {"enabled": True, "backend": "tempo", "clusters": ["self"]}}

    monkeypatch.setattr(features, "fetch_features", features_of)
    service = SimpleNamespace(cluster_name="self", token=None, k8s_service=object())
    out = await features.gate_tools(tools, service)
    described = _described(out)
    assert "traces_metrics" in described and "prometheus_metrics" in described
    assert window_values.TRACES_METRICS_WORDS in described["traces_metrics"]
    assert described["prometheus_metrics"].endswith(window_values.PROMETHEUS_METRICS_WORDS)
    monkeypatch.setenv(WINDOW, "false")
    plain = _described(await features.gate_tools(tools, service))
    assert "traces_metrics" in plain and "prometheus_metrics" in plain
    assert all(window_values.PROMETHEUS_METRICS_WORDS not in d and window_values.TRACES_METRICS_WORDS not in d for d in plain.values())


# ---- ai.causeNoteKeepsForm -----------------------------------------------------------------------------------------


def note(whole, report=False):
    return cause_mode.note_text([cause_mode.AXES[0]], {t["function"]["name"] for t in ALL_TOOLS}, report=report,
                                checks="a check line", whole=whole)


@pytest.mark.parametrize("whole", [False, True])
def test_the_note_asks_for_the_form_the_question_set_only_with_the_switch(monkeypatch, whole):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    off = note(whole)
    assert lean_note.KEEPS_FORM not in off
    monkeypatch.setenv("AI_CAUSE_NOTE_KEEPS_FORM", "true")
    on = note(whole)
    assert on == off + lean_note.KEEPS_FORM and on.endswith(lean_note.KEEPS_FORM)
    assert not re.search(r"json|markdown|yaml", lean_note.KEEPS_FORM, re.I)
    monkeypatch.delenv("AI_CAUSE_NOTE_KEEPS_FORM")
    report_off = note(whole, report=True)
    monkeypatch.setenv("AI_CAUSE_NOTE_KEEPS_FORM", "true")
    assert note(whole, report=True) == report_off  # a report's note is as it was


def test_the_form_switch_needs_the_cause_mode(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_NOTE_KEEPS_FORM", "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert lean_note.form(False) == "" and not lean_note.keeps_form_on()


# ---- ai.causeNoteDraftAtLimit --------------------------------------------------------------------------------------

LIMIT_RUNS = ([(CHECKING, [DESCRIBE]), (DRAFT, [])], [("", [DESCRIBE_2]), ("", [DESCRIBE_2]), "max_turns"])


def lines_of(turn, prefix):
    return [e for e in turn.events if isinstance(e, dict) and str(e.get("usage_phase", "")).startswith(prefix)]


@pytest.mark.asyncio
async def test_a_notes_run_at_its_limit_leaves_the_draft_as_the_answer(monkeypatch):
    cc = ClaudeCode(*LIMIT_RUNS)
    turn = await chat(monkeypatch, cc=cc, limit=4, env={"AI_CAUSE_NOTE_DRAFT_AT_LIMIT": "true"})
    assert turn.sent == []  # no closing call
    row = kept(turn)
    assert row["content"].endswith(DRAFT) and FINAL not in row["content"]
    assert row["usage"]["cause_checks"]["note_run_limit"] is True
    assert lines_of(turn, "session_chat_iteration") == []
    call_lines = lines_of(turn, "claude_code_call_")
    assert len(call_lines) == 2
    for key in ("prompt_tokens", "completion_tokens"):
        assert sum(line["usage"][key] for line in call_lines) == row["usage"][key]
    assert len(notes_of(cc.requests[1]["messages"])) == 1


@pytest.mark.asyncio
async def test_off_a_notes_run_at_its_limit_goes_to_the_closing_call_as_before(monkeypatch):
    cc = ClaudeCode(*LIMIT_RUNS)
    turn = await chat(monkeypatch, cc=cc, replies=api_replies((FINAL, [])), limit=4)
    assert len(turn.sent) == 1 and kept(turn)["content"].endswith(FINAL)
    assert "note_run_limit" not in kept(turn)["usage"]["cause_checks"]


@pytest.mark.asyncio
async def test_with_the_switch_a_notes_run_that_ends_normally_is_unchanged(monkeypatch):
    runs = ([(CHECKING, [DESCRIBE]), (DRAFT, [])], [("", [DESCRIBE_2]), (FINAL, [])])
    on = await chat(monkeypatch, cc=ClaudeCode(*runs), env={"AI_CAUSE_NOTE_DRAFT_AT_LIMIT": "true"})
    off = await chat(monkeypatch, cc=ClaudeCode(*runs))
    assert kept(on)["content"] == kept(off)["content"] and kept(on)["content"].endswith(FINAL)
    assert "note_run_limit" not in kept(on)["usage"]["cause_checks"]


@pytest.mark.asyncio
async def test_the_run_after_ask_once_more_at_its_limit_is_not_replaced_by_the_draft(monkeypatch):
    from tests.test_ask_once_more import ONE_SENTENCE

    announce, announce_2 = ONE_SENTENCE[2], ONE_SENTENCE[1]
    runs = ([(announce, [])], [(announce_2, [])], [("", [DESCRIBE]), "max_turns"], [(FINAL, [])], [(FINAL, [])],
            [(FINAL, [])], [(FINAL, [])])
    from app.services.ai import once_more

    cc = ClaudeCode(*runs)
    turn = await chat(monkeypatch, cc=cc, limit=8, replies=api_replies((FINAL, [])),
                      env={"AI_CAUSE_NOTE_DRAFT_AT_LIMIT": "true", "AI_ASK_ONCE_MORE": "true"})
    asked = [i for i, r in enumerate(cc.requests) if r["messages"][-1]["content"].endswith(once_more.READ_TEXT)]
    assert asked and asked[0] == 2  # the run that read at its limit is the one the question started
    assert "note_run_limit" not in kept(turn)["usage"].get("cause_checks", {})
    assert len(turn.sent) == 1 and kept(turn)["content"].endswith(FINAL)  # the closing call ran, as without the switch


def test_the_limit_switch_needs_the_cause_mode(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_NOTE_DRAFT_AT_LIMIT", "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert not cause_mode.note_draft_at_limit_on()


@pytest.mark.asyncio
async def test_an_investigations_subscription_run_at_its_limit_leaves_the_report(monkeypatch):
    from app.services.ai import tool_turn

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_NOTE_DRAFT_AT_LIMIT", "true")
    cause = cause_mode.investigation_turn(ALL_TOOLS)
    report = "## Report\nThe api lost its setting."
    runs = [(report, [])], [("", [DESCRIBE_2]), "max_turns"]
    cc = ClaudeCode(*runs)
    monkeypatch.setattr(cause, "note_before_answer", lambda **kw: "Before you answer: read more." if not cause.noted else None)
    cause.noted = False

    def note_once(**kw):
        if cause.noted:
            return None
        cause.noted = True
        return "Before you answer: read more."

    monkeypatch.setattr(cause, "note_before_answer", note_once)
    service = SimpleNamespace(provider="claude-code", client=SimpleNamespace(claude_code=cc))

    async def run_tool(name, args, step):
        return "{}"

    messages = [{"role": "user", "content": "alert"}]
    out = await tool_turn._claude_code_turn(service, messages, [t for t in ALL_TOOLS if t["function"]["name"] == "issues"], run_tool,
                                            max_steps=6, final_message="final", remaining=lambda: 30.0, lane="x", cause=cause)
    assert out.answer == report and cause.note_run_limit and cause.record_checks()["note_run_limit"] is True
    assert cc.runs == []  # no closing call was made: it would have found no run to take


# ---- the note's record (ai.causeOneNote) ---------------------------------------------------------------------------

CAUSE = {"id": "h1", "state": "cause", "resource": "Deployment/shop/api", "statement": "x", "closed": True, "for": [], "against": []}
OTHER = {**CAUSE, "id": "h2", "resource": "ConfigMap/shop/api-config"}


def read(*hypotheses, main="h1", status="ok"):
    return cause_ledger.Read(status=status, main=main, hypotheses=list(hypotheses))


def given(monkeypatch, draft_read, final_read, *, one_note=True, calls_after=0):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    if one_note:
        monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    reads = iter([draft_read, final_read])
    monkeypatch.setattr(turn, "_read_ledger", lambda answer: next(reads))
    line = SimpleNamespace(check="c", line="a check line")
    monkeypatch.setattr(turn, "check", lambda answer, got=None: [line] if answer == "draft" else [])
    assert turn.note_before_answer(steps_left=10, draft="draft")
    turn.calls.extend([object()] * calls_after)
    turn.keep("final")
    return turn.record()


def test_the_record_names_both_mains_and_says_whether_it_changed(monkeypatch):
    rec = given(monkeypatch, read(CAUSE, OTHER), read(CAUSE, OTHER), calls_after=2)
    assert rec["cause_note"] == {"draft_main": {"id": "h1", "object": "Deployment/shop/api"},
                                 "final_main": {"id": "h1", "object": "Deployment/shop/api"}, "main_changed": False,
                                 "calls_after_note": 2}
    rec = given(monkeypatch, read(CAUSE, OTHER), read({**CAUSE, "state": "ruled_out"}, {**OTHER, "state": "cause"}, main="h2"))
    assert rec["cause_note"]["main_changed"] is True and rec["cause_note"]["final_main"]["object"] == "ConfigMap/shop/api-config"
    assert "draft" not in repr(rec["cause_note"]).replace("draft_main", "")


def test_a_draft_without_a_block_has_no_main_and_no_verdict_on_change(monkeypatch):
    rec = given(monkeypatch, read(status="missing", main=""), read(CAUSE, OTHER))
    assert rec["cause_note"] == {"draft_main": None, "final_main": {"id": "h1", "object": "Deployment/shop/api"},
                                 "main_changed": None, "calls_after_note": 0}


def test_without_a_note_or_without_the_switch_there_is_no_key(monkeypatch):
    assert "cause_note" not in given(monkeypatch, read(CAUSE), read(CAUSE), one_note=False)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    turn.keep("an answer")
    assert "cause_note" not in turn.record()


# ---- ai.causeReverted: a change of several fields ------------------------------------------------------------------

T0 = datetime(2026, 1, 1, 13, 49)
KEY = ("Deployment", "shop", "api")


def change(minutes, fields):
    return cause_brief.Change(KEY, "update", T0 + timedelta(minutes=minutes), "", fields, "", "changes")


def test_again_is_the_earliest_later_change_of_any_of_the_fields():
    first = change(0, ["replicas: 1 → 0", "image: v1 → v2"])
    image_later, replicas_sooner = change(4, ["image: v2 → v3"]), change(2, ["replicas: 0 → 2"])
    cause_brief.mark_changed_again([first, image_later, replicas_sooner])
    assert first.again == replicas_sooner.when


def test_a_change_of_two_fields_is_reverted_only_when_every_known_field_was_put_back():
    first = change(0, ["replicas: 1 → 0", "image: v1 → v2"])
    one_back = change(3, ["replicas: 0 → 1"])
    cause_brief.mark_changed_again([first, one_back])
    assert first.again == one_back.when and first.reverted is False
    both = change(5, ["image: v2 → v1"])
    cause_brief.mark_changed_again([first, one_back, both])
    assert first.reverted is True and first.again == one_back.when


def test_a_field_with_no_known_from_keeps_the_change_from_being_reverted():
    first = change(0, ["replicas: ? → 0", "image: v1 → v2"])
    back = change(3, ["image: v2 → v1"])
    cause_brief.mark_changed_again([first, back])
    assert first.reverted is False and first.again == back.when
    only_unknown = change(0, ["replicas: ? → 0"])
    cause_brief.mark_changed_again([only_unknown, change(3, ["replicas: 0 → 1"])])
    assert only_unknown.reverted is False and only_unknown.again is not None


def test_a_field_no_later_change_touched_keeps_the_change_from_being_reverted():
    first = change(0, ["image: v1 → v2", "env: added BAR"])
    back = change(3, ["image: v2 → v1"])
    cause_brief.mark_changed_again([first, back])
    assert first.again == back.when and first.reverted is False
    with_resources = change(0, ["image: v1 → v2", "resources (app)"])
    cause_brief.mark_changed_again([with_resources, back])
    assert with_resources.reverted is False


def test_a_field_put_to_another_value_keeps_the_change_from_being_reverted():
    first = change(0, ["image: v1 → v2", "replicas: 1 → 0"])
    cause_brief.mark_changed_again([first, change(3, ["image: v2 → v1"]), change(4, ["replicas: 0 → 2"])])
    assert first.reverted is False
