"""ai.causeMode's checks of how an answer weighs the logs its calls read (cause_verify): log_errors_unweighed, firing and
not, with a cause named and without one; through the chat's turn (cause_mode.Turn) with its hypotheses. Off, nothing here
runs (test_cause_mode_off.py)."""
import json
import pathlib

import pytest

from app.services.ai import cause_mode, cause_verify
from tests.test_cause_mode import hypotheses
from tests.test_cause_verify import LOG_ONCE, LOG_STILL, W1_HEAD, answer, block, calls

LOGS = ("k8s_get_pod_logs", {"pod_name": "app-1-7d9f-x", "namespace": "ns-1"})
DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "name": "app-1", "namespace": "ns-1"},
            "Name: app-1\nReplicas: 1 desired | 1 available")
CAUSE = answer("## Root cause\nDeployment app-1 is down.", block("Deployment/ns-1/app-1", evidence=(1,)))
READERS = ("k8s_get_pod_logs",)
FIXTURES = pathlib.Path(__file__).parent / "fixtures"


def checks(text, cs, **kw):
    return [f.check for f in cause_verify.check(text, cs, **kw)]


def test_a_log_read_with_errors_no_hypothesis_names_is_noted():
    cs = calls(DESCRIBE, (*LOGS, LOG_STILL))
    found = cause_verify.check(CAUSE, cs, offered=READERS, cited={1})
    (unweighed,) = [f for f in found if f.check == "log_errors_unweighed"]
    assert unweighed.line.startswith("- Log errors not weighed: k8s_get_pod_logs (call 2) of Pod ns-1/app-1-7d9f-x shows "
                                     "error lines, and no hypothesis names that call.")
    assert unweighed.objects == [("pod", "ns-1", "app-1-7d9f-x")]


def test_a_log_read_a_hypothesis_or_the_text_names_is_weighed():
    cs = calls(DESCRIBE, (*LOGS, LOG_STILL))
    assert "log_errors_unweighed" not in checks(CAUSE, cs, offered=READERS, cited={1, 2})
    said = CAUSE.replace("is down.", "is down (call 2).")
    assert "log_errors_unweighed" not in checks(said, cs, offered=READERS, cited={1})


def test_a_start_up_error_that_ended_alone_is_not_noted():
    cs = calls(DESCRIBE, (*LOGS, LOG_ONCE))
    assert "log_errors_unweighed" not in checks(CAUSE, cs, offered=READERS, cited={1})


def test_without_the_hypotheses_or_a_log_tool_it_does_not_run():
    cs = calls(DESCRIBE, (*LOGS, LOG_STILL))
    assert "log_errors_unweighed" not in checks(CAUSE, cs, offered=READERS)  # an investigation: cited is None
    assert "log_errors_unweighed" not in checks(CAUSE, cs, offered=("k8s_describe_resource",), cited={1})


def test_an_answer_that_names_no_cause_is_held_to_the_log_errors_too():
    cs = calls((*LOGS, LOG_STILL))
    text = "Nothing is wrong: app-1 is Running and Ready."
    assert checks(text, cs, offered=READERS, cited=set()) == ["log_errors_unweighed", "log_read_once"]
    assert checks(text, cs, offered=READERS) == []  # as before without the hypotheses


def test_the_chat_turn_notes_a_no_fault_answer_whose_log_shows_errors():
    turn = cause_mode.Turn(offered=frozenset({"k8s_get_pod_logs", "k8s_describe_resource"}), ledger=True)
    turn.called(*DESCRIBE[:2], ok=True, step=1, text=DESCRIBE[2])
    turn.called(*LOGS, ok=True, step=1, text=LOG_STILL)
    draft = "app-1 is healthy.\n\n" + hypotheses(
        "no_fault", {"id": "h1", "state": "ruled_out", "resource": "Deployment/ns-1/app-1", "against": [1]},
        {"id": "h2", "state": "ruled_out", "resource": "Pod/ns-1/app-1-7d9f-x", "against": [1]})
    note = turn.note_before_answer(steps_left=5, draft=draft)
    assert note is not None and "- Log errors not weighed: k8s_get_pod_logs (call 2) of Pod ns-1/app-1-7d9f-x" in note
    assert turn.noted_checks == ["log_errors_unweighed", "log_read_once", "ruled_out_against_log"]
    weighed = draft.replace('"against": [1]}', '"against": [1, 2]}')
    turn2 = cause_mode.Turn(offered=turn.offered, ledger=True, calls=list(turn.calls))
    assert turn2.checks_of(weighed) == ["log_read_once"]  # weighed, and still read as its shapes alone


def test_the_note_holds_no_text_the_cluster_wrote():
    cs = calls((*LOGS, LOG_STILL))
    for found in cause_verify.check("Nothing is wrong.", cs, offered=READERS, cited=set()):
        assert "upstream" not in found.line and "timeout" not in found.line and json.dumps(found.line)


def test_the_shape_lines_are_read_with_their_last_line_and_numbers_or_without():
    old = "E ×20 L3401 06:56:40→06:59:50 +3402s still: ERROR store: i/o timeout\n"
    new = "E ×20 L3401→L3591 06:56:40→06:59:50 +3402s still [505→506]: ERROR store: i/o timeout\n"
    end = "# E ×1 end-9 06:00:05 +7s start-up ended: ERROR config\nW ×2 end-12→end-3 06:00:05→06:00:09 +7s ended [1→2]: WARN x\n"
    counted = "E ×20 L3401→L3591 06:56:40→06:59:50 +3402s still [505→506; values per <_>: 1, 7]: ERROR store: i/o timeout\n"
    for text, want in ((old, [("E", "06:56:40→06:59:50", "3402", None, "still")]),
                       (new, [("E", "06:56:40→06:59:50", "3402", None, "still")]),
                       (counted, [("E", "06:56:40→06:59:50", "3402", None, "still")]),
                       (end, [("E", "06:00:05", "7", " start-up", "ended"), ("W", "06:00:05→06:00:09", "7", None, "ended")])):
        assert [m.groups() for m in cause_verify._SHAPE.finditer(text)] == want


# --- log_read_once ---------------------------------------------------------------------------------------------------

NEWEST_ALL = ("\n# The newest 3 of the 3 lines read (L1 to L3):\nL1 06:00:00 a\nL2 06:00:01 b\nL3 06:00:02 c\n")


def test_a_log_read_only_as_its_shapes_is_noted_once_per_pod():
    cs = calls(DESCRIBE, (*LOGS, LOG_STILL), (*LOGS, LOG_STILL))
    (once,) = [f for f in cause_verify.check(CAUSE, cs, offered=READERS, cited={1, 2, 3}) if f.check == "log_read_once"]
    assert once.line == ("- Log read once only: k8s_get_pod_logs (call 2) gave the shapes of Pod ns-1/app-1-7d9f-x's log, and "
                         "no call read further in it. Read once more where it decides (around_line at the earliest error, "
                         "where the lines change, or a line cut short), or say in one line why the shapes settle it.")
    assert once.objects == [("pod", "ns-1", "app-1-7d9f-x")]


@pytest.mark.parametrize("further", [{"around_line": 151}, {"grep": "timeout"}, {"head_lines": 20},
                                     {"since_time": "2026-11-30T07:00:00Z"}, {"since": "30m"}])
def test_a_read_of_a_part_of_the_log_is_reading_further(further):
    cs = calls((*LOGS, LOG_STILL), ("k8s_get_pod_logs", {**LOGS[1], **further}, "# Pod log of ns-1/app-1-7d9f-x"))
    assert "log_read_once" not in checks(CAUSE, cs, offered=READERS, cited={1, 2})


def test_shapes_of_info_lines_alone_a_start_up_error_that_ended_or_every_line_shown_are_not_noted():
    info = W1_HEAD + "- ×49999 L1 06:00:00→08:46:39 +2s still: INFO GET /api/v1/items 200 0ms\n"
    start_up = W1_HEAD + "E ×1 L151 06:00:30 +32s start-up ended: ERROR config: a setting could not be read\n"
    for text in (info, start_up, LOG_STILL + NEWEST_ALL):
        assert "log_read_once" not in checks(CAUSE, calls((*LOGS, text)), offered=READERS, cited={1})


def test_log_read_once_runs_in_the_chat_with_the_log_tool_only():
    cs = calls((*LOGS, LOG_STILL))
    assert "log_read_once" not in checks(CAUSE, cs, offered=READERS)  # an investigation
    assert "log_read_once" not in checks(CAUSE, cs, offered=("logsearch",), cited={1})


# --- ruled_out_against_log -------------------------------------------------------------------------------------------

EVENTS = ("k8s_get_events", {"namespace": "ns-1", "kind": "Pod", "name": "app-1-7d9f-x"}, "No events.")


def hyp(id_, state, resource, pro=(), con=()):
    return {"id": id_, "state": state, "resource": resource, "for": [{"call": n} for n in pro],
            "against": [{"call": n} for n in con]}


def test_a_hypothesis_ruled_out_by_state_alone_while_its_log_shows_errors_is_noted():
    cs = calls(DESCRIBE, EVENTS, (*LOGS, LOG_STILL))
    hs = [hyp("h1", "cause", "ConfigMap/ns-1/app-1-config", pro=(1,)),
          hyp("h2", "ruled_out", "Deployment/ns-1/app-1", con=(1, 2))]
    (found,) = [f for f in cause_verify.check(CAUSE, cs, hypotheses=hs) if f.check == "ruled_out_against_log"]
    assert found.line == (
        "- Ruled out against the log: h2 (Deployment/ns-1/app-1) is ruled out with reads of Kubernetes state alone "
        "(k8s_describe_resource (call 1), k8s_get_events (call 2)) while k8s_get_pod_logs (call 3) shows error lines of its "
        "pods. Rule a hypothesis out only with a call whose result contradicts it; a Kubernetes read that shows no symptom "
        "does not rule out what the app's log shows.")
    assert found.objects == [("deployment", "ns-1", "app-1")]


def test_a_hypothesis_ruled_out_with_its_supporting_log_under_for_is_noted():
    cs = calls(DESCRIBE, (*LOGS, LOG_STILL))
    hs = [hyp("h1", "ruled_out", "Service/ns-1/db", pro=(2,), con=(1,))]
    (found,) = [f for f in cause_verify.check("Nothing is wrong.", cs, hypotheses=hs) if f.check == "ruled_out_against_log"]
    assert "h1 (Service/ns-1/db) is ruled out while k8s_get_pod_logs (call 2), a log read with error lines, is under its" in found.line


@pytest.mark.parametrize("hs", [
    [hyp("h2", "ruled_out", "Deployment/ns-1/app-1", con=(1, 3))],  # the log is among the calls against it
    [hyp("h2", "ruled_out", "Deployment/ns-1/other", con=(1, 2))],  # another workload's pods
    [hyp("h2", "symptom", "Deployment/ns-1/app-1", pro=(3,))],      # not ruled out
])
def test_a_ruling_out_the_log_does_not_speak_against_is_not_noted(hs):
    cs = calls(DESCRIBE, EVENTS, (*LOGS, LOG_STILL))
    assert "ruled_out_against_log" not in checks(CAUSE, cs, hypotheses=hs)
    quiet = calls(DESCRIBE, EVENTS, (*LOGS, LOG_ONCE))  # a start-up error that ended shows no error that goes on
    assert "ruled_out_against_log" not in checks(CAUSE, quiet, hypotheses=[hyp("h2", "ruled_out", "Deployment/ns-1/app-1", con=(1, 2))])


def test_the_chat_turn_gives_the_hypotheses_to_the_check():
    turn = cause_mode.Turn(offered=frozenset({"k8s_describe_resource", "k8s_get_events"}), ledger=True)
    for spec in (DESCRIBE, EVENTS, (*LOGS, LOG_STILL)):
        turn.called(*spec[:2], ok=True, step=1, text=spec[2])
    draft = "app-1 is fine.\n\n" + hypotheses(
        "h1", {"id": "h1", "state": "cause", "resource": "ConfigMap/ns-1/app-1-config", "for": [1]},
        {"id": "h2", "state": "ruled_out", "resource": "Deployment/ns-1/app-1", "against": [1, 2]})
    assert "ruled_out_against_log" in turn.checks_of(draft)


# --- logs_not_read and previous_not_read ----------------------------------------------------------------------------

CRASHING = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                        "reason": "CrashLoopBackOff", "restarts": 7}]}
NOT_STARTED = {"issues": [{"kind": "Deployment", "namespace": "ns-1", "name": "app-1", "severity": "critical",
                           "reason": "ImagePullBackOff"}]}
RAN_BEFORE = ("# Pod log of ns-1/app-1-7d9f-x container app (the run now): read whole, 40 lines (2.0 KiB), "
              "2026-11-30T08:00:00Z to 2026-11-30T08:00:39Z. Read at 2026-11-30T09:00:00Z; times are UTC on 2026-11-30.\n"
              "# Container app started 2026-11-30T07:59:58Z; it ran before, and that run ended 2026-11-30T07:59:50Z "
              "(previous=true reads it).\n- ×40 L1→L40 08:00:00→08:00:39 +2s ended: INFO starting\n")


def test_the_cause_s_logs_unread_are_noted_unless_its_containers_never_started():
    cs = calls(("issues", {"namespace": "ns-1"}, CRASHING), DESCRIBE)
    (found,) = [f for f in cause_verify.check(CAUSE, cs, offered=READERS) if f.check == "logs_not_read"]
    assert found.line.startswith("- Logs not read: no call read the container logs of Deployment/ns-1/app-1. ")
    assert "(k8s_get_pod_logs, previous=true for a container that restarted)" in found.line
    assert found.objects == [("deployment", "ns-1", "app-1")]
    never = calls(("issues", {"namespace": "ns-1"}, NOT_STARTED), DESCRIBE)
    assert "logs_not_read" not in checks(CAUSE, never, offered=READERS)
    assert "logs_not_read" not in checks(CAUSE, cs, offered=("k8s_describe_resource",))  # no log tool offered


def test_a_symptom_hypothesis_s_workload_is_held_to_its_logs_too():
    config = ("k8s_describe_resource", {"resource_type": "configmap", "name": "cfg", "namespace": "ns-1"}, "Data")
    cs = calls(config)
    cause = answer("## Root cause\nConfigMap cfg lost its key.", block("ConfigMap/ns-1/cfg"))
    hs = [hyp("h1", "cause", "ConfigMap/ns-1/cfg", pro=(1,)), hyp("h2", "symptom", "Deployment/ns-1/app-1", pro=(1,))]
    assert "logs_not_read" in checks(cause, cs, offered=READERS, hypotheses=hs)
    read = calls(config, (*LOGS, "# Pod log of ns-1/app-1-7d9f-x"))
    assert "logs_not_read" not in checks(cause, read, offered=READERS, hypotheses=hs)


def test_the_run_now_alone_of_a_container_that_ran_before_asks_for_the_run_before():
    cs = calls(DESCRIBE, (*LOGS, RAN_BEFORE))
    (found,) = [f for f in cause_verify.check(CAUSE, cs, offered=READERS) if f.check == "previous_not_read"]
    assert found.line.startswith("- Run before not read: k8s_get_pod_logs (call 2) read the run now of Pod ns-1/app-1-7d9f-x, "
                                 "whose container ran before; that read shows no error line, and no call read the run before.")
    both = calls(DESCRIBE, (*LOGS, RAN_BEFORE), ("k8s_get_pod_logs", {**LOGS[1], "previous": True}, "# Pod log of ns-1/app-1-7d9f-x"))
    assert "previous_not_read" not in checks(CAUSE, both, offered=READERS)
    errors = calls(DESCRIBE, (*LOGS, RAN_BEFORE + "E ×3 L41→L43 08:00:40→08:00:42 +42s still: ERROR x\n"))
    assert "previous_not_read" not in checks(CAUSE, errors, offered=READERS)  # the run now shows what fails


def test_a_read_of_the_run_now_that_gave_the_run_before_s_end_is_a_read_of_it():
    # tool-server's own answers (TestLogReadWhole_CauseAnswersFixture): the run now shows no error, the run before's end does
    answers = json.loads(FIXTURES.joinpath("whole_log_cause_answers.json").read_text())
    for name in ("restarted, run before given", "restarted, run now without a line"):
        assert "previous_not_read" not in checks(CAUSE, calls(DESCRIBE, (*LOGS, answers[name])), offered=READERS), name
        without = "".join(line for line in answers[name].splitlines(True) if not line.startswith("# The run before"))
        assert "previous_not_read" in checks(CAUSE, calls(DESCRIBE, (*LOGS, without)), offered=READERS), name
    # read in part, its end is not there: the run before is still to be read
    (found,) = [f for f in cause_verify.check(CAUSE, calls(DESCRIBE, (*LOGS, answers["restarted, run before in part"])), offered=READERS)
                if f.check == "previous_not_read"]
    assert found.objects == [("pod", "ns-1", "app-1-7d9f-x")]
    failed = RAN_BEFORE + "# The run before (previous=true) could not be read: Error from server (BadRequest): gone\n"
    assert "previous_not_read" in checks(CAUSE, calls(DESCRIBE, (*LOGS, failed)), offered=READERS)


def test_a_describe_of_pods_none_of_which_runs_is_no_sign_they_ran():
    describe = ("k8s_describe_resource", {"resource_type": "deployment", "name": "app-1", "namespace": "ns-1"},
                "Name: app-1\nReplicas: 1 desired | 1 updated | 1 total | 0 available | 1 unavailable\n"
                "Pods Status: 0 Running / 1 Waiting / 0 Succeeded / 0 Failed\n"
                "Events:\n  Warning  Failed  kubelet  Error: ImagePullBackOff")
    assert "logs_not_read" not in checks(CAUSE, calls(describe), offered=READERS)
    running = (describe[0], describe[1], describe[2].replace("0 Running / 1 Waiting", "1 Running / 0 Waiting"))
    assert "logs_not_read" in checks(CAUSE, calls(running), offered=READERS)


@pytest.mark.parametrize("said, numbers", [
    ("as call 5 shows", {5}), ("calls 3 and 7", {3, 7}), ("call #4", {4}), ("calls #2, #6", {2, 6}), ("[call 9]", {9}),
    ("\ud638\ucd9c 8", {8}), ("\ud638\ucd9c #8", {8}), ("12\ubc88 \ud638\ucd9c", {12}), ("no number here", set()),
])
def test_the_calls_an_answer_names(said, numbers):
    assert cause_verify._calls_said(said) == numbers
