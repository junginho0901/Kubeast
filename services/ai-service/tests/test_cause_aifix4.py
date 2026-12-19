"""ai.windowValuesScoped, ai.causeNoteTargetOnly, ai.causeNoteKeepDraft, ai.causeToolDiscovery and ai.causeQuestionWider: off,
nothing changes; on, each does what its module says. Questions and names here are written for this test."""
import re
from types import SimpleNamespace

import pytest

from app.services.ai import cause_ledger, cause_mode, prompts, window_values
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
WINDOW = "AI_WINDOW_VALUES"
SCOPED = "AI_WINDOW_VALUES_SCOPED"
SWITCHES = (WINDOW, SCOPED, "AI_CAUSE_MODE", "AI_CAUSE_ONE_NOTE", "AI_CAUSE_LEAN_NOTE", "AI_CAUSE_NOTE_TARGET_ONLY",
            "AI_CAUSE_NOTE_KEEP_DRAFT", "AI_CAUSE_TOOL_DISCOVERY", "AI_CAUSE_QUESTION_WIDER", "AI_CAUSE_TRACE_FIRST",
            "AI_CAUSE_VALUE_LIGHT")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


# ---- ai.windowValuesScoped -----------------------------------------------------------------------------------------

def _plain_window_prompt(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    return prompts.system_message()


def test_scoped_alone_or_with_window_values_off_is_the_bytes_it_was(monkeypatch):
    monkeypatch.setenv(SCOPED, "true")
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE
    assert window_values.offer_window_values(ALL_TOOLS) is ALL_TOOLS
    monkeypatch.setenv(WINDOW, "false")
    assert prompts.system_message() == prompts.SYSTEM_MESSAGE


def test_window_values_alone_is_the_prompt_it_was(monkeypatch):
    plain = _plain_window_prompt(monkeypatch)
    monkeypatch.setenv(SCOPED, "false")
    assert prompts.system_message() == plain
    assert window_values.TREND_WORDS in plain and window_values.SCOPED_TREND_WORDS not in plain
    assert window_values.SCOPED_SOURCE_WORDS not in plain


def test_with_both_only_the_trend_line_and_the_trace_line_change(monkeypatch):
    plain = _plain_window_prompt(monkeypatch).split("\n")
    monkeypatch.setenv(SCOPED, "true")
    scoped = prompts.system_message().split("\n")
    assert len(plain) == len(scoped)
    changed = [(a, b) for a, b in zip(plain, scoped) if a != b]
    assert len(changed) == 2
    (a1, b1), (a2, b2) = changed
    assert b1 == a1.replace(window_values.TREND_WORDS, window_values.SCOPED_TREND_WORDS)
    assert b2 == a2 + window_values.SCOPED_SOURCE_WORDS


def test_the_new_words_hold_no_number_no_fixed_window_and_no_metric_or_service_name():
    for words in (window_values.SCOPED_TREND_WORDS, window_values.SCOPED_SOURCE_WORDS):
        assert not re.search(r"\d", words), words
        assert not re.search(r"\b(minute|hour|second)s?\b", words)
        for name in ("http_", "request_duration", "cart", "checkout", "frontend", "kube_", "container_"):
            assert name not in words
    assert "<대상 레이블>" in window_values.SCOPED_TREND_WORDS
    assert "max_over_time(<식>[<구간>:<간격>])" in window_values.SCOPED_TREND_WORDS  # over an expression it takes a subquery
    assert "get_pod_metrics" in window_values.SCOPED_TREND_WORDS


def test_the_tool_descriptions_are_not_changed_by_scoped(monkeypatch):
    monkeypatch.setenv(WINDOW, "true")
    before = window_values.offer_window_values(ALL_TOOLS)
    monkeypatch.setenv(SCOPED, "true")
    assert window_values.offer_window_values(ALL_TOOLS) == before


def test_the_cause_mode_prompt_carries_the_scoped_words(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(WINDOW, "true")
    monkeypatch.setenv(SCOPED, "true")
    turn = cause_mode.chat_turn("Why is the api slow?", ALL_TOOLS)
    assert turn is not None
    assert window_values.SCOPED_TREND_WORDS in turn.prompt and window_values.SCOPED_SOURCE_WORDS in turn.prompt
    assert window_values.TREND_WORDS not in turn.prompt


# ---- ai.causeNoteTargetOnly ----------------------------------------------------------------------------------------

CAUSE = {"id": "h1", "state": "cause", "resource": "Deployment/shop/api", "statement": "x", "closed": True, "for": [], "against": []}
OTHER = {**CAUSE, "id": "h2", "state": "symptom", "resource": "ConfigMap/shop/api-config"}


def block(*problems, status="ok", main="h1", closed=True):
    hyps = [{**CAUSE, "closed": closed}, OTHER]
    return cause_ledger.Read(status=status, main=main, hypotheses=hyps, problems=list(problems))


def noted(monkeypatch, got, checks=(), *, target=True, one_note=True):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    for name, on in (("AI_CAUSE_ONE_NOTE", one_note), ("AI_CAUSE_NOTE_TARGET_ONLY", target)):
        monkeypatch.setenv(name, "true") if on else monkeypatch.delenv(name, raising=False)
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    monkeypatch.setattr(turn, "_read_ledger", lambda answer: got)
    found = [SimpleNamespace(check=c, line=f"- {c} line") for c in checks]
    monkeypatch.setattr(turn, "check", lambda answer, g=None: found)
    return turn, turn.note_before_answer(steps_left=10, draft="draft")


def test_a_block_that_only_has_a_shape_problem_gets_no_note_and_says_what_was_left(monkeypatch):
    turn, text = noted(monkeypatch, block(status="missing", main=""))
    assert text is None
    assert turn.record_checks()["note_skipped"] == ["missing"]
    assert turn.notes == 0 and not turn.checked


def test_an_unclosed_hypothesis_and_too_few_hypotheses_are_not_a_reason_for_a_note(monkeypatch):
    turn, text = noted(monkeypatch, block({"reason": "too_few", "given": 1}, closed=False))
    assert text is None
    assert turn.record_checks()["note_skipped"] == ["too_few"]


def test_a_depth_check_alone_gets_no_note(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["logs_not_read", "log_read_once", "previous_not_read"])
    assert text is None
    assert turn.record_checks()["note_skipped"] == ["logs_not_read", "log_read_once", "previous_not_read"]


@pytest.mark.parametrize("check", sorted(cause_mode.TARGET_CHECKS))
def test_a_check_that_doubts_the_main_cause_gets_a_note(monkeypatch, check):
    turn, text = noted(monkeypatch, block(), [check])
    assert text and f"- {check} line" in text
    assert "note_skipped" not in turn.record_checks()


def test_no_main_and_the_other_main_problems_get_a_note_with_their_lines(monkeypatch):
    turn, text = noted(monkeypatch, block({"reason": "no_main"}, main=""))
    assert text and "No main cause" in text
    assert turn.record_checks()["noted"] == [] and turn.noted_ledger == ["no_main"]
    for problem in ({"reason": "main_not_cause", "id": "h2", "state": "symptom"}, {"reason": "two_causes", "ids": ["h1", "h2"]},
                    {"reason": "cause_not_main", "ids": ["h1"]}):
        _, text = noted(monkeypatch, block(problem, main="h2" if problem["reason"] == "main_not_cause" else "h1"))
        assert text


def test_a_mixed_note_keeps_the_main_lines_and_lists_what_was_left(monkeypatch):
    turn, text = noted(monkeypatch, block({"reason": "no_main"}, closed=False, main=""), ["victim", "logs_not_read"])
    assert text and "- victim line" in text and "logs_not_read line" not in text and "not closed" not in text
    rec = turn.record_checks()
    assert rec["noted"] == ["victim"] and rec["note_dropped"] == ["logs_not_read"] and "note_skipped" not in rec


def test_off_or_without_one_note_the_note_is_the_one_it_was(monkeypatch):
    got = block(status="missing", main="")
    _, plain = noted(monkeypatch, got, ["logs_not_read"], target=False)
    assert plain and "logs_not_read line" in plain
    _, many = noted(monkeypatch, got, ["logs_not_read"], target=True, one_note=False)
    assert many and many == plain
    assert not cause_mode.note_target_only_on()


def test_target_only_needs_the_cause_mode(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_NOTE_TARGET_ONLY", "true")
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    assert not cause_mode.note_target_only_on()


# ---- ai.causeNoteKeepDraft -----------------------------------------------------------------------------------------

import pytest_asyncio  # noqa: E402,F401
from app.services.ai import lean_note  # noqa: E402
from tests.test_cause_mode_subscription import (CHECKING, DESCRIBE, DESCRIBE_2, DRAFT, FINAL, ClaudeCode, api_replies, chat,  # noqa: E402
                                                kept, notes_of)

KEEP = "AI_CAUSE_NOTE_KEEP_DRAFT"
KEEP_RUNS = ([(CHECKING, [DESCRIBE]), (DRAFT, [])], [("", [DESCRIBE_2]), ("KEEP_DRAFT", [])])


def lines_of(turn, prefix):
    return [e for e in turn.events if isinstance(e, dict) and str(e.get("usage_phase", "")).startswith(prefix)]


BLOCK = '```hypotheses\n{"main": "h1", "hypotheses": []}\n```'
KEEP_FORMS = ["KEEP_DRAFT", "  KEEP_DRAFT\n", "`KEEP_DRAFT`", "KEEP_DRAFT.", "`KEEP_DRAFT`.", "\n\nKEEP_DRAFT. \n", "**KEEP_DRAFT**",
              "*KEEP_DRAFT*", "_KEEP_DRAFT_", '"KEEP_DRAFT"', "'KEEP_DRAFT'", "“KEEP_DRAFT”", "**`KEEP_DRAFT`**.", "``KEEP_DRAFT``",
              f"KEEP_DRAFT\n\n{BLOCK}", f"**KEEP_DRAFT**\n\n{BLOCK}\n", "The DNS axis cannot matter here.\n\nKEEP_DRAFT",
              "Nothing changes.\n**KEEP_DRAFT**\n"]


@pytest.mark.parametrize("text", KEEP_FORMS)
def test_a_run_that_says_the_word_keeps_the_draft(text):
    assert cause_mode.is_keep_draft(text)


@pytest.mark.parametrize("text", ["", "KEEP_DRAFT is right", "keep_draft", "x KEEP_DRAFT", "The answer.\n\n" + BLOCK, None])
def test_a_run_that_does_not_say_the_word_alone_does_not(text):
    assert not cause_mode.is_keep_draft(text)


def test_the_word_inside_a_hypotheses_block_does_not_count():
    assert not cause_mode.is_keep_draft('The cause is x.\n```hypotheses\n{"main": "h1",\nKEEP_DRAFT\n"hypotheses": []}\n```')
    assert not cause_mode.is_keep_draft('The cause is x.\n```hypotheses\n{"main": "h1",\n**KEEP_DRAFT**\n"hypotheses": []}\n```')


EXPLAINED = ["KEEP_DRAFT: the checks changed nothing", "KEEP_DRAFT - nothing changed", "KEEP_DRAFT — nothing changed",
             "**KEEP_DRAFT**: nothing changed", "`KEEP_DRAFT`: nothing changed", "KEEP_DRAFT : nothing changed"]
MIXED_IN = ["Use KEEP_DRAFT when nothing changes.", "- KEEP_DRAFT", "* KEEP_DRAFT", "The word `KEEP_DRAFT` is what I would write.",
            "I wrote KEEP_DRAFT because nothing changed", "1. KEEP_DRAFT", "KEEP_DRAFT_AGAIN", "KEEP_DRAFT-ish"]


@pytest.mark.parametrize("text", EXPLAINED)
def test_the_word_with_an_explanation_after_a_colon_or_a_dash_keeps_the_draft(text):
    assert cause_mode.is_keep_draft(text) and cause_mode.is_keep_draft(f"The cause is x.\n{text}\n")


@pytest.mark.parametrize("text", MIXED_IN)
def test_the_word_in_the_middle_of_a_sentence_in_a_list_or_in_inline_code_does_not(text):
    assert not cause_mode.is_keep_draft(text) and not cause_mode.is_keep_draft(f"{FINAL}\n{text}\n")


def test_the_notes_say_to_write_the_word_alone_when_nothing_is_written_again(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(KEEP, "true")
    for whole in (False, True):
        for checks in ("", "- c line"):
            text = cause_mode.note_text(["dns"], {"k8s_get_resources"}, checks=checks, whole=whole)
            assert "if you write none, write only KEEP_DRAFT" in text
            assert "say in one short line why" not in text and "say so in one short line." not in text


@pytest.mark.parametrize("report", [False, True])
@pytest.mark.parametrize("whole", [False, True])
def test_the_notes_end_sentence_changes_only_on_and_not_for_a_report(monkeypatch, whole, report):
    def text():
        return cause_mode.note_text(["dns"], {"k8s_get_resources"}, report=report, checks="- c line", whole=whole)

    off = text()
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert text() == off
    monkeypatch.setenv(KEEP, "true")
    on = text()
    if report:
        assert on == off
    else:
        assert on != off and "KEEP_DRAFT" in on and "KEEP_DRAFT" not in off
        assert "write your whole answer" in on
    monkeypatch.delenv("AI_CAUSE_MODE")
    assert text() == off  # nothing without the cause mode


def test_the_form_sentence_stays_with_the_keep_draft_sentence(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(KEEP, "true")
    monkeypatch.setenv("AI_CAUSE_NOTE_KEEPS_FORM", "true")
    for whole in (False, True):
        text = cause_mode.note_text(["dns"], {"k8s_get_resources"}, whole=whole)
        assert lean_note.KEEPS_FORM in text and text.index("KEEP_DRAFT") < text.index(lean_note.KEEPS_FORM)


def test_the_second_checks_note_is_not_changed(monkeypatch):
    from app.services.ai import cause_counter

    verdict = {"verdict": "refuted", "call": 2}
    off = cause_counter.note(verdict, "Deployment/shop/api", whole=True)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(KEEP, "true")
    assert cause_counter.note(verdict, "Deployment/shop/api", whole=True) == off


@pytest.mark.asyncio
async def test_a_run_that_writes_keep_draft_leaves_the_draft_as_the_answer(monkeypatch):
    cc = ClaudeCode(*KEEP_RUNS)
    turn = await chat(monkeypatch, cc=cc, limit=6, env={KEEP: "true"})
    assert turn.sent == []
    row = kept(turn)
    assert row["content"].endswith(DRAFT) and "KEEP_DRAFT" not in row["content"]
    assert row["usage"]["cause_checks"]["note_kept"] is True
    shown = "".join(e["content"] for e in turn.events if isinstance(e, dict) and "content" in e)
    assert "KEEP_DRAFT" not in shown and DRAFT in shown
    assert lines_of(turn, "session_chat_iteration") == []
    call_lines = lines_of(turn, "claude_code_call_")
    assert len(call_lines) == 2
    for key in ("prompt_tokens", "completion_tokens"):
        assert sum(line["usage"][key] for line in call_lines) == row["usage"][key]
    assert len(lines_of(turn, "claude_code_turn")) == 2
    assert len(notes_of(cc.requests[1]["messages"])) == 1


@pytest.mark.asyncio
async def test_a_run_that_writes_the_answer_again_is_what_it_was(monkeypatch):
    runs = ([(CHECKING, [DESCRIBE]), (DRAFT, [])], [("", [DESCRIBE_2]), (FINAL, [])])
    on = await chat(monkeypatch, cc=ClaudeCode(*runs), env={KEEP: "true"})
    off = await chat(monkeypatch, cc=ClaudeCode(*runs))
    assert kept(on)["content"] == kept(off)["content"] and kept(on)["content"].endswith(FINAL)
    assert "note_kept" not in kept(on)["usage"]["cause_checks"]


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["**KEEP_DRAFT**", '"KEEP_DRAFT"', f"KEEP_DRAFT\n\n{BLOCK}", "The DNS axis cannot matter here.\n\nKEEP_DRAFT",
                                  f"KEEP_DRAFT\n{FINAL}", "KEEP_DRAFT: the checks changed nothing", "KEEP_DRAFT — nothing changed"])
async def test_a_run_that_says_the_word_in_any_form_leaves_the_draft_not_what_is_beside_it(monkeypatch, text):
    runs = ([(CHECKING, [DESCRIBE]), (DRAFT, [])], [("", [DESCRIBE_2]), (text, [])])
    turn = await chat(monkeypatch, cc=ClaudeCode(*runs), limit=6, env={KEEP: "true"})
    row = kept(turn)
    assert row["content"].endswith(DRAFT) and "KEEP_DRAFT" not in row["content"] and FINAL not in row["content"]
    assert "DNS axis" not in row["content"] and "hypotheses" not in row["content"]
    assert row["usage"]["cause_checks"]["note_kept"] is True
    shown = "".join(e["content"] for e in turn.events if isinstance(e, dict) and "content" in e)
    assert "KEEP_DRAFT" not in shown and DRAFT in shown and "DNS axis" not in shown


@pytest.mark.asyncio
async def test_off_the_word_is_the_answer_as_it_was(monkeypatch):
    turn = await chat(monkeypatch, cc=ClaudeCode(*KEEP_RUNS), limit=6)
    assert kept(turn)["content"].endswith("KEEP_DRAFT")
    assert "note_kept" not in kept(turn)["usage"]["cause_checks"]


@pytest.mark.asyncio
async def test_the_run_after_ask_once_more_is_not_judged(monkeypatch):
    from app.services.ai import once_more
    from tests.test_ask_once_more import ONE_SENTENCE

    announce, announce_2 = ONE_SENTENCE[2], ONE_SENTENCE[1]
    runs = ([(announce, [])], [(announce_2, [])], [("KEEP_DRAFT", [])], [(FINAL, [])], [(FINAL, [])], [(FINAL, [])], [(FINAL, [])])
    cc = ClaudeCode(*runs)
    turn = await chat(monkeypatch, cc=cc, limit=8, replies=api_replies((FINAL, [])), env={KEEP: "true", "AI_ASK_ONCE_MORE": "true"})
    assert any(r["messages"][-1]["content"].endswith(once_more.READ_TEXT) for r in cc.requests)
    assert "note_kept" not in kept(turn)["usage"].get("cause_checks", {})


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["KEEP_DRAFT", "**KEEP_DRAFT**", '"KEEP_DRAFT"', f"KEEP_DRAFT\n\n{BLOCK}",
                                  "The DNS axis cannot matter here.\n\nKEEP_DRAFT", "KEEP_DRAFT: the checks changed nothing",
                                  "KEEP_DRAFT - nothing changed"])
async def test_with_an_api_key_the_call_after_a_note_that_writes_keep_draft_leaves_the_draft(monkeypatch, text):
    replies = api_replies((CHECKING, [DESCRIBE]), (DRAFT, []), (text, []), (FINAL, []))
    turn = await chat(monkeypatch, provider="anthropic", replies=replies, env={KEEP: "true"})
    row = kept(turn)
    assert row["content"].endswith(DRAFT) and "KEEP_DRAFT" not in row["content"] and "DNS axis" not in row["content"]
    assert "hypotheses" not in row["content"]
    assert row["usage"]["cause_checks"]["note_kept"] is True
    shown = "".join(e["content"] for e in turn.events if isinstance(e, dict) and "content" in e)
    assert "KEEP_DRAFT" not in shown and DRAFT in shown and "DNS axis" not in shown


@pytest.mark.asyncio
async def test_with_an_api_key_a_call_that_writes_the_answer_again_is_what_it_was(monkeypatch):
    replies = api_replies((CHECKING, [DESCRIBE]), (DRAFT, []), (FINAL, []), (FINAL, []), (FINAL, []))
    on = await chat(monkeypatch, provider="anthropic", replies=replies, env={KEEP: "true"})
    off = await chat(monkeypatch, provider="anthropic", replies=api_replies((CHECKING, [DESCRIBE]), (DRAFT, []), (FINAL, []),
                                                                            (FINAL, []), (FINAL, [])))
    assert kept(on)["content"] == kept(off)["content"] and kept(on)["content"].endswith(FINAL)
    assert "note_kept" not in kept(on)["usage"]["cause_checks"]


# ---- ai.causeToolDiscovery -----------------------------------------------------------------------------------------

DISCOVERY = "AI_CAUSE_TOOL_DISCOVERY"


def names(tools):
    return [t["function"]["name"] for t in tools]


def kinds(*prefixes):
    return [t for t in ALL_TOOLS if not names([t])[0].startswith(("prometheus_", "traces_", "loki_"))
            or names([t])[0].startswith(prefixes)]


def picked(monkeypatch, tools, on):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(DISCOVERY, "true") if on else monkeypatch.delenv(DISCOVERY, raising=False)
    return names(cause_mode.pick_tools(tools))


def test_with_every_tool_the_pairs_come_with_their_query_tools_past_the_limit(monkeypatch):
    off = picked(monkeypatch, ALL_TOOLS, False)
    on = picked(monkeypatch, ALL_TOOLS, True)
    assert len(off) == cause_mode.TOOL_LIMIT and len(on) == len(off) + 3 <= cause_mode.TOOL_LIMIT + 3 == 27
    assert set(off) < set(on) and set(on) - set(off) == {"prometheus_metrics", "prometheus_labels", "traces_tags"}
    assert "prometheus_query" in off and "traces_search" in off


def test_the_offered_order_is_the_order_the_tools_had(monkeypatch):
    on = picked(monkeypatch, ALL_TOOLS, True)
    assert on == [n for n in names(ALL_TOOLS) if n in on]


def test_without_the_query_tools_nothing_is_added(monkeypatch):
    base = kinds()
    assert picked(monkeypatch, base, True) == picked(monkeypatch, base, False)


def test_with_prometheus_or_traces_alone_only_their_pairs_come(monkeypatch):
    prom = kinds("prometheus_")
    assert set(picked(monkeypatch, prom, True)) - set(picked(monkeypatch, prom, False)) <= {"prometheus_metrics", "prometheus_labels"}
    traces = kinds("traces_")
    assert set(picked(monkeypatch, traces, True)) - set(picked(monkeypatch, traces, False)) <= {"traces_tags"}
    assert "traces_tags" in picked(monkeypatch, traces, True)
    assert "prometheus_metrics" in picked(monkeypatch, prom, True)


def test_a_pair_the_gates_left_out_is_not_added_and_a_query_tool_not_chosen_adds_none(monkeypatch):
    rest = [t for t in ALL_TOOLS if names([t])[0] not in ("prometheus_labels", "traces_tags")]
    assert set(picked(monkeypatch, rest, True)) - set(picked(monkeypatch, rest, False)) == {"prometheus_metrics"}
    no_query = [t for t in ALL_TOOLS if names([t])[0] not in ("prometheus_query", "traces_search")]
    assert not set(picked(monkeypatch, no_query, True)) & {"prometheus_query", "traces_search"}
    added = set(picked(monkeypatch, no_query, True)) - set(picked(monkeypatch, no_query, False))
    assert added <= {"loki_labels"}  # the slots the two left free went to loki_query, which brings its pair


def test_a_loki_query_chosen_brings_loki_labels_and_none_chosen_brings_none(monkeypatch):
    base = [t for t in ALL_TOOLS if names([t])[0] in ("loki_query", "loki_labels", "issues")]
    assert picked(monkeypatch, base, False) == picked(monkeypatch, base, True)  # both already offered
    only = [t for t in ALL_TOOLS if names([t])[0] in ("loki_query", "issues")]
    assert picked(monkeypatch, only, True) == picked(monkeypatch, only, False)  # the pair is not offered: not added


def test_trace_first_and_the_pair_add_traces_tags_once(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    on = picked(monkeypatch, ALL_TOOLS, True)
    assert on.count("traces_tags") == 1 and len(on) <= cause_mode.TOOL_LIMIT + 3


def test_off_the_list_is_the_list_it_was_and_the_switch_needs_the_cause_mode(monkeypatch):
    monkeypatch.setenv(DISCOVERY, "true")
    assert not cause_mode.tool_discovery_on()
    monkeypatch.delenv(DISCOVERY)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    assert len(cause_mode.pick_tools(ALL_TOOLS)) == cause_mode.TOOL_LIMIT


def test_the_chats_turn_offers_the_pairs(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(DISCOVERY, "true")
    turn = cause_mode.chat_turn("Why is the api slow?", ALL_TOOLS)
    assert turn is not None and {"prometheus_metrics", "prometheus_labels", "traces_tags"} <= set(names(turn.tools))
    assert len(turn.tools) == 27


# ---- ai.causeQuestionWider -----------------------------------------------------------------------------------------

WIDER = "AI_CAUSE_QUESTION_WIDER"
WIDER_EN = (
    "Which component is the bottleneck in the api path?",
    "Who is responsible for the shop latency spike",
    "What is behind the web errors?",
    "Is the api the culprit here?",
    "What makes the shop page return 502?",
    "What is the source of the web timeouts",
    "What led to the api restarts",
    "Which dependency is slowing the web requests down?",
    "Is the web cache at fault for the stale pages?",
    "What triggered the shop pods crash looping?",
)
WIDER_KO = (
    "api 경로의 병목이 어디야?",
    "shop이 느린 건 무엇 때문이야?",
    "web 파드가 안 뜨는 건 어떤 설정 때문이야?",
    "shop 지연을 일으키는 게 뭐야",
    "api 오류를 유발하는 쪽이 어디야",
    "web이 안 올라오는 건 설정 탓이야?",
    "shop 서버 느려진 주범이 뭐야",
    "어디서 api가 실패하고 있어?",
    "api를 느리게 만드는 게 뭐야",
    "web 요청이 야기한 지연이 어느 서비스 때문이야",
)


def asked(monkeypatch, text, *, on):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(WIDER, "true") if on else monkeypatch.delenv(WIDER, raising=False)
    return cause_mode.is_cause_question(text)


@pytest.mark.parametrize("text", WIDER_EN + WIDER_KO)
def test_the_wider_ways_of_asking_start_the_mode_only_when_on(monkeypatch, text):
    assert asked(monkeypatch, text, on=True) is True
    assert asked(monkeypatch, text, on=False) is False  # as the question stood before: no word of a cause in it


def test_a_noun_at_the_start_of_a_sentence_is_not_a_change(monkeypatch):
    text = "Scale-up of web is stuck. What is the root cause?"
    assert asked(monkeypatch, text, on=False) is False and asked(monkeypatch, text, on=True) is True
    for text in ("Scale of the web deployment keeps failing, why?", "Restart has failed twice on web. What is wrong?",
                 "Rollout of api was stuck. What happened?"):
        assert asked(monkeypatch, text, on=True) is True


def test_a_request_for_a_change_is_still_no_cause_question(monkeypatch):
    for text in ("restart the api pod and tell me why it failed", "Please scale the web deployment up. Why is it slow?",
                 "Fix the shop deployment, what is the root cause?"):
        assert asked(monkeypatch, text, on=True) is False
        assert asked(monkeypatch, text, on=False) is False


def test_a_question_for_a_value_or_a_ranking_is_not_started_by_the_wider_words(monkeypatch):
    for text in ("which pod has the highest CPU usage right now", "지난 15분 동안 p95 지연이 가장 높은 서비스는",
                 "list the top 5 pods by restarts"):
        assert asked(monkeypatch, text, on=True) is False
    # the value forms hold whatever other words the question has
    assert asked(monkeypatch, "which api pod is the bottleneck by the highest cpu usage", on=True) is False


def test_the_words_alone_are_not_enough(monkeypatch):
    for text in ("The api is behind the shop in the list", "어디서 api 로그를 보나요", "Show the pods of the web namespace"):
        assert asked(monkeypatch, text, on=True) is False


def test_the_wider_switch_needs_the_cause_mode(monkeypatch):
    monkeypatch.delenv("AI_CAUSE_MODE", raising=False)
    monkeypatch.setenv(WIDER, "true")
    assert not cause_mode.question_wider_on()
    assert cause_mode.is_cause_question(WIDER_EN[0]) is False


@pytest.mark.asyncio
async def test_with_an_api_key_a_call_after_a_note_that_fails_leaves_the_draft_as_the_answer(monkeypatch):
    from tests.test_cause_mode_subscription import text_chunk

    replies = [*api_replies((CHECKING, [DESCRIBE]), (DRAFT, [])), [text_chunk("A part of the"), RuntimeError("the stream broke")]]
    turn = await chat(monkeypatch, provider="anthropic", replies=replies, env={KEEP: "true"})
    row = kept(turn)
    assert row["content"].endswith(DRAFT) and "A part of the" not in row["content"]
    assert row["usage"]["cause_checks"]["note_run_failed"]
    shown = "".join(e["content"] for e in turn.events if isinstance(e, dict) and "content" in e)
    assert DRAFT in shown and "A part of the" not in shown
    assert not any(isinstance(e, dict) and e.get("error") for e in turn.events)


@pytest.mark.asyncio
async def test_with_an_api_key_off_a_call_after_a_note_that_fails_ends_the_turn_as_it_did(monkeypatch):
    from tests.test_cause_mode_subscription import text_chunk

    replies = [*api_replies((CHECKING, [DESCRIBE]), (DRAFT, [])), [text_chunk("A part of the"), RuntimeError("the stream broke")]]
    turn = await chat(monkeypatch, provider="anthropic", replies=replies)
    assert any(isinstance(e, dict) and e.get("error") for e in turn.events) or DRAFT not in kept(turn)["content"]
    assert "note_run_failed" not in kept(turn)["usage"].get("cause_checks", {})


def test_a_pair_that_is_not_offered_takes_none_of_the_three_places(monkeypatch):
    # prometheus_query's two pairs and traces_search's one are not offered: they are three that would take the three places,
    # and loki_labels, which is offered, must still come (it fails if a pair that is not offered is counted)
    tools = [t for t in ALL_TOOLS if names([t])[0] not in ("prometheus_metrics", "prometheus_labels", "traces_tags")]
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.delenv(DISCOVERY, raising=False)
    first = ("prometheus_query", "traces_search", "loki_query")  # the extras come in this order: the three unoffered, then loki_labels
    off = names(cause_mode.pick_tools(tools, first=first))
    monkeypatch.setenv(DISCOVERY, "true")
    on = names(cause_mode.pick_tools(tools, first=first))
    assert {"prometheus_query", "traces_search", "loki_query"} <= set(off) and "loki_labels" not in off
    assert set(on) - set(off) == {"loki_labels"}


VALUE_WITH_WIDER_WORDS = (
    "what is the bottleneck: which pod has the highest cpu usage right now",
    "show the top 5 pods by restarts and who is responsible for the most",
    "which api pod is the culprit by the highest memory usage",
    "병목인 서비스 중 가장 높은 p95는 얼마야",
)


@pytest.mark.parametrize("text", VALUE_WITH_WIDER_WORDS)
def test_a_value_question_with_a_wider_word_in_it_is_not_started_by_the_word(monkeypatch, text):
    assert cause_mode._EN_WIDER.search(text.lower()) or cause_mode._KO_WIDER.search(text.lower())  # the word alone would start it
    assert asked(monkeypatch, text, on=True) is False
    assert asked(monkeypatch, text, on=False) is False


@pytest.mark.asyncio
@pytest.mark.parametrize("text", MIXED_IN[:4])
async def test_an_answer_that_holds_the_word_in_a_sentence_a_list_or_code_is_the_answer_on_both_paths(monkeypatch, text):
    answer = f"{FINAL}\n\n{text}"
    runs = ([(CHECKING, [DESCRIBE]), (DRAFT, [])], [("", [DESCRIBE_2]), (answer, [])])
    sub = await chat(monkeypatch, cc=ClaudeCode(*runs), limit=6, env={KEEP: "true"})
    assert kept(sub)["content"].endswith(text) and "note_kept" not in kept(sub)["usage"]["cause_checks"]
    api = await chat(monkeypatch, provider="anthropic", replies=api_replies((CHECKING, [DESCRIBE]), (DRAFT, []), (answer, [])),
                     env={KEEP: "true"})
    assert kept(api)["content"].endswith(text) and "note_kept" not in kept(api)["usage"]["cause_checks"]


@pytest.mark.parametrize("text", ["어떤!" * 20000, "어느!" * 20000, "어떤 " * 5000, "뭐" * 20000, "which " * 5000, "what " * 5000,
                                  "restart " * 5000, "!" * 20000, "\n" * 20000, "KEEP_DRAFT " * 3000])
def test_a_long_repeated_text_is_searched_in_a_short_time(monkeypatch, text):
    import time

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv(WIDER, "true")
    lowered = text.lower()
    sentences = [s for s in cause_mode._SENTENCES.split(lowered) if s.strip()]
    start = time.perf_counter()
    cause_mode._asks_wider(lowered, sentences)
    cause_mode.is_cause_question(text)
    cause_mode.is_keep_draft(text)
    assert time.perf_counter() - start < 1.0


@pytest.mark.parametrize("text", ["이게 어떤 파드 때문이야", "어느 노드 때문에 느려요", "어떤거 때문이야", "무엇 때문이야", "뭐 때문에 느려",
                                  "어디 때문이야", "api가 느린 건 어떤 설정 때문이야", "shop 지연은 어느 서비스 때문이야", "병목이 어디야"])
def test_the_korean_because_of_forms_are_still_asked_wider(monkeypatch, text):
    assert asked(monkeypatch, text, on=True) is True
