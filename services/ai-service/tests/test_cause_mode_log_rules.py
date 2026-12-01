"""ai.causeMode's lines on how logs are read and weighed (cause_mode.LOG_RULES): in the chat's prompt for a cause question
and in an investigation's in the mode, and nowhere with the mode off or for another question."""
import pytest

from app.services.ai import cause_mode, prompts
from app.services.investigation import prompt as inv_prompt


LINES = (*cause_mode.LOG_RULES, *cause_mode.LOG_SUMMARY_RULES)


def test_the_log_rules_follow_the_rules_of_the_mode():
    assert "".join(cause_mode.LOG_RULES) in cause_mode.RULES
    assert all(line.startswith("- ") and line.endswith("\n") for line in LINES)


def test_a_conclusion_of_no_error_from_part_of_a_log_says_the_part(monkeypatch):
    (line,) = [line for line in cause_mode.LOG_RULES if "only part of a log" in line]
    assert all(arg in line for arg in ("since", "since_time", "until_time", "grep", "head_lines", "around_line"))
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_LOG_READ_WHOLE", "false")
    assert prompts.cause_mode_message({"k8s_get_pod_logs", "issues"}).count(line) == 1


def test_the_summary_rules_come_with_the_whole_log_read_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_LOG_READ_WHOLE", "false")
    chat = prompts.cause_mode_message({"k8s_get_pod_logs", "issues"})
    report = inv_prompt.system_prompt(cluster="c", namespace="ns", language="en", cause_mode=True)
    for line in cause_mode.LOG_SUMMARY_RULES:
        assert line not in chat and line not in report
    for line in cause_mode.LOG_RULES:
        assert chat.count(line) == 1 and report.count(line) == 1
    monkeypatch.setenv("AI_LOG_READ_WHOLE", "true")
    chat = prompts.cause_mode_message({"k8s_get_pod_logs", "issues"})
    assert cause_mode.RULES + "".join(cause_mode.LOG_SUMMARY_RULES) in chat


def test_the_chat_and_the_investigation_in_the_mode_read_them(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_LOG_READ_WHOLE", "true")
    chat = prompts.cause_mode_message({"k8s_get_pod_logs", "issues"})
    report = inv_prompt.system_prompt(cluster="c", namespace="ns", language="en", cause_mode=True)
    for line in LINES:
        assert chat.count(line) == 1 and report.count(line) == 1


@pytest.mark.parametrize("value", ["false", ""])
def test_off_no_prompt_holds_them(monkeypatch, value):
    monkeypatch.setenv("AI_CAUSE_MODE", value)
    plain = prompts.system_message()
    report = inv_prompt.system_prompt(cluster="c", namespace="ns", language="en")
    for line in LINES:
        assert line not in plain and line not in report


def test_the_scope_rule_goes_to_both_and_the_answer_rule_to_the_chat_alone(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    chat = prompts.cause_mode_message({"k8s_get_pod_logs", "issues"})
    report = inv_prompt.system_prompt(cluster="c", namespace="ns", language="en", cause_mode=True)
    assert chat.count(cause_mode.SCOPE_RULE) == 1 and report.count(cause_mode.SCOPE_RULE) == 1
    assert chat.count(cause_mode.ANSWER_RULE) == 1 and cause_mode.ANSWER_RULE not in report
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert cause_mode.SCOPE_RULE not in prompts.system_message() and cause_mode.ANSWER_RULE not in prompts.system_message()


def _logs_turn(text, asked=("ns-1", ["app-1"]), more=()):
    from app.services.ai import cause_mode as mode

    turn = mode.Turn(offered=frozenset({"k8s_get_pod_logs", "k8s_get_resources", "timeline"}), asked=asked)
    turn.called("k8s_get_pod_logs", {"pod_name": "app-1-7d9f-x", "namespace": "ns-1"}, ok=True, step=1, text=text)
    for name, args, result in more:
        turn.called(name, args, ok=True, step=1, text=result)
    return turn


def test_a_log_read_with_errors_leaves_admission_and_scheduling_out_of_the_note():
    from tests.test_cause_verify import LOG_STILL, W1_HEAD

    note = _logs_turn(LOG_STILL).note_before_answer(steps_left=5)
    assert "what changed recently (timeline)" in note and "admission" not in note and "scheduling and nodes" not in note
    assert "A log read already shows error lines (call 1): read further there before these." in note
    turn = _logs_turn(LOG_STILL)
    turn.note_before_answer(steps_left=5)
    assert {"admission", "scheduling"} <= set(turn.record()["unread"])  # the record keeps what no call read

    quiet = _logs_turn(W1_HEAD + "- ×9 L1 06:00:00→06:00:09 +2s still: INFO ok\n").note_before_answer(steps_left=5)
    assert "admission webhooks, quotas and LimitRanges" in quiet and "scheduling and nodes" in quiet
    assert "already shows error lines" not in quiet


@pytest.mark.parametrize("asked, more", [
    (("ns-1", ["app-2"]), ()),  # the log of a pod of another workload than the one asked about
    ((), ()),                   # no question's words (an investigation)
    (("ns-1", ["app-1"]), [("k8s_get_resources", {"resource_type": "pods", "namespace": "ns-1"},
                            "NAME          READY   STATUS    RESTARTS\napp-1-9x-q   0/1     Pending   0")]),
    (("ns-1", ["app-1"]), [("k8s_get_events", {"namespace": "ns-1"}, "Warning FailedScheduling 0/3 nodes are available")]),
])
def test_admission_and_scheduling_stay_unless_the_asked_workload_runs_and_its_log_shows_errors(asked, more):
    from tests.test_cause_verify import LOG_STILL

    note = _logs_turn(LOG_STILL, asked=asked, more=more).note_before_answer(steps_left=5)
    assert "admission webhooks, quotas and LimitRanges" in note and "already shows error lines" not in note


def test_the_note_says_it_is_the_servers():
    from app.services.ai import cause_mode as mode

    assert mode.note_text(["logs"], {"k8s_get_pod_logs"}).startswith(
        "The answer above was not shown to the user. This note is the server's, not the user's: do not mention it in the "
        "answer. Before you answer: no call has read logs (k8s_get_pod_logs).")
    assert mode.note_text(["logs"], {"k8s_get_pod_logs"}, report=True).startswith(
        "The report above was not kept. This note is the server's: do not mention it in the report. Before you answer:")
