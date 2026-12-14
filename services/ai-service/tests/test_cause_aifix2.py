"""The cause mode's prompt lines and the value question (ai.causeMetricsFallback, ai.causeReverted, ai.causeShortTail,
ai.causeValueLight): off, nothing changes; on, each does what its module says. Questions here are written for this test."""
from datetime import datetime, timedelta

import pytest

from app.services.ai import cause_brief, cause_ledger, cause_mode, cause_prompt_lines, value_question

SWITCHES = ("AI_CAUSE_METRICS_FALLBACK", "AI_CAUSE_REVERTED", "AI_CAUSE_SHORT_TAIL", "AI_CAUSE_VALUE_LIGHT")

TOOLS = [{"type": "function", "function": {"name": n, "description": "d", "parameters": {"type": "object"}}}
         for n in ("issues", "timeline", "k8s_get_pod_logs", "prometheus_query", "traces_metrics")]


@pytest.fixture
def mode(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


def prompt_of(question="why is checkout failing?"):
    turn = cause_mode.chat_turn(question, TOOLS)
    assert turn is not None
    return turn.prompt


def test_off_the_prompt_has_none_of_the_lines(mode):
    assert cause_prompt_lines.rules() == "" and cause_prompt_lines.tail() == ""
    text = prompt_of()
    for line in (cause_prompt_lines.METRICS_FALLBACK, cause_prompt_lines.REVERTED, cause_prompt_lines.SHORT_TAIL_CALLS,
                 cause_prompt_lines.SHORT_TAIL_BLOCK):
        assert line not in text


@pytest.mark.parametrize("switch,line", [("AI_CAUSE_METRICS_FALLBACK", cause_prompt_lines.METRICS_FALLBACK),
                                         ("AI_CAUSE_REVERTED", cause_prompt_lines.REVERTED),
                                         ("AI_CAUSE_SHORT_TAIL", cause_prompt_lines.SHORT_TAIL_CALLS)])
def test_each_switch_adds_its_line_after_the_rules_and_only_its_line(mode, monkeypatch, switch, line):
    base = prompt_of()
    monkeypatch.setenv(switch, "true")
    text = prompt_of()
    assert line in text and cause_mode.RULES + line in text
    assert len(text) - len(base) == len(line) + (len(cause_prompt_lines.tail()) if switch == "AI_CAUSE_SHORT_TAIL" else 0)


def test_the_short_tail_block_follows_the_hypotheses_lines_in_chat_only(mode, monkeypatch):
    monkeypatch.setenv("AI_CAUSE_SHORT_TAIL", "true")
    assert cause_ledger.CHAT_RULES + "\n" + cause_prompt_lines.SHORT_TAIL_BLOCK.rstrip("\n") in prompt_of()
    assert cause_prompt_lines.tail(chat=False) == ""


def test_the_switches_need_the_cause_mode(monkeypatch):
    for name in SWITCHES:
        monkeypatch.setenv(name, "true")
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert cause_prompt_lines.rules() == "" and not value_question.on()


def test_the_investigation_prompt_takes_the_lines(mode, monkeypatch):
    from app.services.investigation import prompt

    args = dict(cluster="c", namespace="ns", language="English", cause_mode=True)
    base = prompt.system_prompt(**args)
    monkeypatch.setenv("AI_CAUSE_REVERTED", "true")
    assert cause_prompt_lines.REVERTED in prompt.system_prompt(**args) and cause_prompt_lines.REVERTED not in base


VALUES = [
    "How many pods are running in the shop namespace?", "Which service has the most restarts?",
    "What is the p95 latency of the cart service?", "Show the top 5 pods by memory usage.",
    "How much CPU does the api deployment use right now?", "List the highest error rates by service.",
    "What is the current replica count of web?", "Which node has the lowest free memory?",
    "How many requests per second does the gateway get?", "What is the average response time of search?",
    "Which namespace uses the most CPU?", "Give me the number of failed pods.",
    "What are the top 3 slowest endpoints?", "How long does the nightly job take?",
    "What is the median latency for orders?", "Which deployments have the most replicas?",
    "Count of pods per node?", "What is the total memory request of the batch namespace?",
    "How often does the worker restart?", "Rank services by request rate.",
    "p99 latency of payments?", "How many nodes are there?", "Which pod has the highest CPU?",
    "What is the error rate of checkout?", "How big is the biggest volume?",
    "pod가 몇 개 떠 있어?", "재시작이 가장 많은 서비스는?", "cart 서비스의 평균 응답 시간은 얼마야?",
    "메모리 사용량 상위 5개 파드를 알려줘.", "현재 replica 수는 몇 개야?", "노드별 파드 수 순위를 보여줘.",
]
CAUSES = [
    "Why is checkout failing?", "What is the root cause of the 500s?", "What's wrong with the cart service?",
    "Why is the p95 latency high?", "What caused the restarts of the worker?", "The api keeps crashing, why?",
    "Is anything wrong in the shop namespace?", "What happened to the payments pods?",
    "Find out why the nightly job is slow.", "Why are so many pods pending?", "Which pod has the most restarts and why?",
    "What is the highest error rate and what is wrong?", "How many pods are failing and what is the cause?",
    "Troubleshoot the search outage.", "Something is wrong with the gateway.", "Is the cart healthy?",
    "checkout이 왜 실패해?", "500 에러의 원인이 뭐야?", "api 서버가 뭐가 문제야?", "재시작이 많은데 왜 그래?",
    "latency가 높은 원인을 찾아줘.", "worker 장애 원인 조사해줘.", "어디가 문제인지 알려줘.",
    "pod가 몇 개 죽었고 원인은 뭐야?", "무슨 문제가 있는지 진단해줘.", "Why does the job take so long?",
    "what went wrong with the rollout", "Which service is down, and why?", "Why is memory usage the highest on node a?",
    "Root cause of the highest latency?",
]


@pytest.mark.parametrize("question", VALUES)
def test_a_question_for_a_value_is_one(question):
    assert value_question.asks_for_a_value(question)


@pytest.mark.parametrize("question", CAUSES)
def test_a_question_with_a_word_of_a_cause_is_not(question):
    assert not value_question.asks_for_a_value(question)


IDIOMS = [  # a cause word, or no value word, in a question that holds a word that looks like one
    "checkout에 장애가 있어. HTTP 500이 나.", "Find the errors behind the HTTP 500 rate on checkout.",
    "결제 장애가 얼마 전부터 계속돼", "최대한 빨리 장애 지점 찾아줘", "상위 서비스 장애인지 확인해줘",
    "몇몇 서비스에 장애가 났어", "Investigate the p99 latency regression of payments.",
    "Is there an anomaly in the p95 latency of cart?", "Troubleshoot the latest rollout of web, it returns HTTP 503.",
    "Diagnose why the average latency doubled.", "Debug the highest error count in orders.",
    "얼마 전에 배포한 앱 상태 알려줘", "몇몇 서비스를 보여줘", "평균보다 느린 이유", "최대한 간단히 요약해줘",
    "What changed before the top 5 pods restarted?", "Are there problems with the total request rate?",
]


@pytest.mark.parametrize("question", IDIOMS)
def test_an_idiom_or_a_word_of_a_cause_keeps_the_question_in_the_mode(question):
    assert not value_question.asks_for_a_value(question)


def test_the_cause_words_are_the_same_in_both_languages():
    for en, ko in (("Investigate the highest latency.", "가장 높은 지연을 조사해줘."), ("Diagnose the number of restarts.", "재시작 횟수 몇 번인지 진단해줘."),
                   ("Troubleshoot the top 3 pods.", "상위 3개 파드 트러블슈팅 해줘."), ("Debug the average latency.", "평균 지연 디버깅 해줘.")):
        assert value_question.asks_for_a_value(en) == value_question.asks_for_a_value(ko) == False


def test_the_value_question_leaves_the_mode_only_with_its_switch(mode, monkeypatch):
    question = "List the highest error rates by service."
    assert cause_mode.is_cause_question(question)
    assert cause_mode.chat_turn(question, TOOLS) is not None
    monkeypatch.setenv("AI_CAUSE_VALUE_LIGHT", "true")
    assert cause_mode.chat_turn(question, TOOLS) is None
    assert cause_mode.chat_turn("Why is checkout failing?", TOOLS) is not None
    assert cause_mode.chat_turn("Troubleshooting question: which service has the most restarts?", TOOLS) is not None


T0 = datetime(2026, 1, 1, 13, 49)
KEY = ("Deployment", "shop", "api")
CM = ("ConfigMap", "shop", "app-config")


def change(key, minutes, fields, what="scale", old=None, new=None):
    return cause_brief.Change(key, what, T0 + timedelta(minutes=minutes), "", fields, "", "changes", old=old, new=new)


def marked(*changes):
    cause_brief.mark_changed_again(list(changes))
    return [(c.again is not None, c.reverted) for c in changes]


def test_a_real_revert_is_marked_changed_again_and_reverted():
    first, later = change(KEY, 0, ["replicas: 1 → 0"]), change(KEY, 6, ["replicas: 0 → 1"])
    assert marked(first, later) == [(True, True), (False, False)]
    assert first.shown(T0)["changed_again"] == cause_brief._stamp(T0 + timedelta(minutes=6)) and first.shown(T0)["reverted"] is True
    assert "changed_again" not in later.shown(T0)


def test_the_same_field_set_to_another_value_is_marked_but_not_reverted():
    assert marked(change(KEY, 0, ["replicas: 3 → 1"]), change(KEY, 6, ["replicas: 1 → 2"])) == [(True, False), (False, False)]
    assert marked(change(KEY, 0, ["image: v1 → v2"]), change(KEY, 3, ["image: v2 → v3"])) == [(True, False), (False, False)]
    # v1 → v2 → v3 → v1 puts the first value back at the end
    a, b, c = change(KEY, 0, ["image: v1 → v2"]), change(KEY, 3, ["image: v2 → v3"]), change(KEY, 9, ["image: v3 → v1"])
    assert marked(a, b, c) == [(True, True), (True, False), (False, False)]


def test_env_changes_of_other_keys_are_not_the_same_field():
    assert marked(change(KEY, 0, ["env (app): changed FOO"]), change(KEY, 4, ["env (app): added BAR"])) == [(False, False)] * 2
    assert marked(change(KEY, 0, ["env (app): changed FOO"]), change(KEY, 4, ["env (app): changed FOO, BAR"])) == [(True, False), (False, False)]


def test_other_fields_and_other_objects_are_not_marked():
    assert marked(change(KEY, 0, ["replicas: 1 → 0"]), change(KEY, 2, ["image: a → b"]),
                  change(("Deployment", "shop", "web"), 3, ["replicas: 0 → 1"])) == [(False, False)] * 3


def test_a_write_that_names_no_field_and_no_value_is_never_marked():
    first = change(CM, 0, [], "written")
    second = change(CM, 11, [], "written")
    assert marked(first, second) == [(False, False)] * 2
    assert "changed_again" not in first.shown(T0)
    rollouts = [change(KEY, 0, [], "rollout"), change(KEY, 1, [], "rollout")]
    assert marked(*rollouts) == [(False, False)] * 2


def test_a_change_with_a_value_and_no_field_is_compared_by_its_value():
    assert marked(change(KEY, 0, [], "scaled", "1", "0"), change(KEY, 6, [], "scaled", "0", "1")) == [(True, True), (False, False)]
    assert marked(change(KEY, 0, [], "scaled", "3", "1"), change(KEY, 6, [], "scaled", "1", "2")) == [(True, False), (False, False)]


def test_a_change_applied_again_after_a_revert_is_not_reverted():
    a, b, c = change(KEY, 0, ["image: v1 → v2"]), change(KEY, 3, ["image: v2 → v1"]), change(KEY, 9, ["image: v1 → v2"])
    # a was undone by b and applied again by c: the field ends as a left it; b was undone by c
    assert marked(a, b, c) == [(True, False), (True, True), (False, False)]
    assert a.again == b.when


def test_a_change_undone_in_two_steps_is_reverted():
    a, b, c = change(KEY, 0, ["image: v1 → v2"]), change(KEY, 3, ["image: v2 → v3"]), change(KEY, 9, ["image: v3 → v1"])
    assert marked(a, b, c) == [(True, True), (True, False), (False, False)]


def test_a_scale_row_with_no_from_is_marked_changed_again_but_never_reverted():
    a, b = change(KEY, 0, [], "scaled", None, "0"), change(KEY, 6, [], "scaled", None, "1")
    assert marked(a, b) == [(True, False), (False, False)]
    assert "reverted" not in a.shown(T0) and "changed_again" in a.shown(T0)
    # a later row with no `to` either: nothing to compare, nothing marked
    assert marked(change(KEY, 0, [], "scaled"), change(KEY, 6, [], "scaled")) == [(False, False)] * 2


def test_only_a_reverted_change_loses_its_promotion_and_only_at_the_promoting_tier(mode, monkeypatch):
    entry = cause_brief.Entry({"kind": "Deployment", "namespace": "shop", "name": "api"}, 0, True)
    first = change(KEY, 0, ["replicas: 1 → 0"])
    cand = cause_brief.Candidate(entry, start=T0 + timedelta(minutes=1), changes=[(first, "itself")])
    first.again, first.reverted = T0 + timedelta(minutes=6), True
    for within in (cause_brief.PROMOTE, cause_brief.NEAR_BEFORE):
        assert cand.linked_before(within, skip_reverted=True)  # the switch is off
    monkeypatch.setenv("AI_CAUSE_REVERTED", "true")
    assert not cand.linked_before(cause_brief.PROMOTE, skip_reverted=True)
    assert cand.linked_before(cause_brief.NEAR_BEFORE)  # a candidate that is not promoted stays a candidate
    first.reverted = False  # replaced by another value, not put back: still promoted
    assert cand.linked_before(cause_brief.PROMOTE, skip_reverted=True)
    first.again, first.reverted = None, False
    assert cand.linked_before(cause_brief.PROMOTE, skip_reverted=True)


def test_one_note_skipped_is_recorded_only_when_it_happened(mode, monkeypatch):
    from tests.test_cause_one_note import issues_turn

    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    turn = issues_turn()
    assert "one_note_skipped" not in turn.record()
    assert turn.note_before_answer(steps_left=5, draft="Nothing is wrong.") is None
    assert turn.record()["one_note_skipped"] is True
