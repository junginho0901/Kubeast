"""ai.causeReadScope after the second review: the head lines a model writes are taken out however they are spelled, the
section after a screen's streamed text, the step 0 re-cut mark and an empty section in a report."""
import json

import pytest

from app.services.ai import cause_mode, cause_verify, read_scope
from tests.test_cause_read_scope import LOG_ARGS, answered_turn, call
from tests.test_cause_read_scope import investigation as scoped_investigation  # noqa: F401  (the same switches)
from tests.test_cause_mode_investigation_subscription import InvestigatorClaudeCode, GET_PODS
from tests import test_cause_mode_investigation_subscription as inv_tests

KO, EN = read_scope.HEADS
FAKE = "- 로그 ns-1/app-a-1: 통째 99,999줄 (호출 1)"

VARIANTS = {
    "exact": KO,
    "heading": "### " + KO,
    "quote": "> " + KO,
    "list": "- " + KO,
    "double_space": KO.replace("** (", "**  ("),
    "nbsp": KO.replace("** (", "** ("),
    "zero_width": "​" + KO,
    "fullwidth_paren": KO.replace("(", "（").replace(")", "）"),
    "underscore_bold": KO.replace("**", "__"),
    "trailing_colon": KO + ":",
    "soft_break": KO.replace("** (", "**\n("),
    "soft_break_label": KO.replace("이 답의 ", "이 답의\n"),
    "en_case": EN.replace("(the server", "(The server").upper(),
    "en": EN,
}


@pytest.mark.parametrize("name", list(VARIANTS))
def test_a_head_the_model_wrote_is_taken_out_however_it_is_spelled(name):
    text = "답\n\n" + VARIANTS[name] + "\n" + FAKE
    assert read_scope.without_heads(text) == "답\n\n" + FAKE


def test_a_line_that_only_mentions_reading_is_kept():
    text = "읽은 범위가 좁았다.\nthe server was read\n- a: b"
    assert read_scope.without_heads(text) == text


def turn(monkeypatch):
    return answered_turn(monkeypatch)


def test_a_variant_head_is_gone_from_a_shown_answer_above_the_servers_section(monkeypatch):
    out = turn(monkeypatch).shown("답\n\n> **읽은 범위**  (서버가 이 답의 호출에서 적음)\n" + FAKE)
    assert out.count("서버가 이 답의") == 1 and out.endswith("- 로그 ns-1/app-a-1: 마지막 50줄 (호출 1)")


def test_a_screens_end_keeps_what_was_sent_and_the_servers_section_whole(monkeypatch):
    s = cause_mode.Screen(turn(monkeypatch), hold=False)
    out = ""
    for p in ["답\n\n", KO, "\n" + FAKE, "\n"]:
        for ev in s.event("data: " + json.dumps({"content": p}, ensure_ascii=False) + "\n\n"):
            out += json.loads(ev[len("data: "):])["content"]
    out += s.end(final=True)
    assert out.endswith("- 로그 ns-1/app-a-1: 마지막 50줄 (호출 1)") and "(호출 1)음)" not in out
    assert out.count(KO) == 2  # the one streamed before the end stays on screen, the saved text has one


def test_a_tail_read_cut_again_says_what_was_asked_and_that_only_its_end_was_read():
    c = call("k8s_get_pod_logs", LOG_ARGS, "a line")
    c.recut = True
    line = read_scope.section([c], korean=True).split("\n")[1]
    assert line == "- 로그 ns-1/app-a-1: 마지막 50줄 요청 · 그중 끝부분만 읽음 · 잘림 — 일부만 읽음 (호출 1)"


def test_a_cut_the_server_wrote_gets_the_part_read_mark_after_a_re_cut():
    body = json.dumps({"changes": [], "cut": "200 of 1532 lines"})
    c = call("timeline", {"namespace": "ns-1", "view": "changes"}, body)
    plain = read_scope.section([c], korean=True)
    c.recut = True
    cut = read_scope.section([c], korean=True)
    assert "일부만 읽음" not in plain and "일부만 읽음" in cut


def test_only_the_first_line_of_a_log_answer_is_the_servers_older_lines_notice():
    notice = "… [older lines cut by tool-server: 100 lines]"
    args = dict(LOG_ARGS, tail_lines=2)
    assert "잘림" in read_scope.section([call("k8s_get_pod_logs", args, notice + "\nx\ny")], korean=True)
    assert "잘림" not in read_scope.section([call("k8s_get_pod_logs", args, "x\n" + notice + "\ny")], korean=True)


@pytest.mark.asyncio
async def test_step_zero_reads_are_asked_whether_they_were_cut_again(monkeypatch):
    from tests import test_investigation_narrowing as nar
    from tests.test_alert_investigation import completion

    seen = []
    monkeypatch.setattr(cause_mode.Turn, "recut", lambda self, name, text, limit: seen.append((name, isinstance(limit, int))))
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    nar.anomaly_rank_on(monkeypatch)
    service = nar.NarrowService([completion(content="## Summary\nok")] * 6)
    await nar.run(monkeypatch, service, changes_first=True, narrow_first=True, cause_mode=True)
    assert ("timeline", True) in seen and ("anomaly_rank", True) in seen


@pytest.mark.asyncio
async def test_a_report_loses_a_head_the_model_wrote_when_every_call_failed(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_READ_SCOPE", "true")
    names = ("AI_CAUSE_MODE", "AI_CAUSE_READ_SCOPE")
    monkeypatch.setattr(inv_tests, "V079_SWITCHES", tuple(n for n in inv_tests.V079_SWITCHES if n not in names))
    cc = InvestigatorClaudeCode([("", [GET_PODS]), ("## Summary\nfirst\n\n" + KO + "\n" + FAKE, [])])

    def failed(tool, args):
        return json.dumps({"error": "boom"})

    inv = await inv_tests.investigation(monkeypatch, cc=cc, answer_of=failed, max_steps=3, language="ko")
    report = inv.out["report"]
    assert KO not in report and FAKE in report


@pytest.mark.asyncio
async def test_the_causeNaming_paragraph_after_the_section_holds_no_head_the_model_wrote(monkeypatch):
    from app.services.ai import cause_check
    from tests.test_cause_mode_subscription import DESCRIBE, DRAFT, FINAL, kept, shown
    from tests.test_cause_read_scope import ON, both

    async def second_look(service, messages, answer, *args, **kwargs):
        return "\n\n---\n\nnamed\n" + EN + "\n" + FAKE

    monkeypatch.setattr(cause_check, "second_look", second_look)
    turn = await both(monkeypatch, [[("", [DESCRIBE]), (DRAFT, [])], [(FINAL, [])]], env={**ON, "AI_CAUSE_NAMING": "true"})
    for text in (shown(turn), kept(turn)["content"]):
        assert text.count(EN) == 1 and "named" in text and FAKE in text


def _search(effective, returned, **extra):
    return json.dumps({"traces": [], "effective_query": effective, "returned": returned, **extra})


def _search_line(body, args=None):
    c = call("traces_search", args or {"since": "1h"}, body)
    return read_scope.section([c], korean=False).split("\n")[1]


def test_a_jaeger_search_that_reached_the_stores_limit_says_only_a_part_was_read():
    said = "{ x }; the store's limit of 20 traces was reached: other matching traces, maybe newer, may not have been read, narrow with name"
    assert "only a part read" in _search_line(_search(said, 3))
    assert "only a part read" not in _search_line(_search("{ x }", 3))


def test_a_tempo_search_with_as_many_traces_as_its_limit_says_only_a_part_was_read():
    assert "only a part read" in _search_line(_search("q", 20))
    assert "only a part read" in _search_line(_search("q", 5), {"since": "1h", "limit": 5})
    assert "only a part read" not in _search_line(_search("q", 5))
