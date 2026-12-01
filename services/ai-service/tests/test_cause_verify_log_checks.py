"""ai.causeMode's checks of how an answer weighs the logs its calls read (cause_verify): log_errors_unweighed, firing and
not, with a cause named and without one; through the chat's turn (cause_mode.Turn) with its hypotheses. Off, nothing here
runs (test_cause_mode_off.py)."""
import json

import pytest

from app.services.ai import cause_mode, cause_verify
from tests.test_cause_mode import hypotheses
from tests.test_cause_verify import LOG_ONCE, LOG_STILL, W1_HEAD, answer, block, calls

LOGS = ("k8s_get_pod_logs", {"pod_name": "app-1-7d9f-x", "namespace": "ns-1"})
DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "name": "app-1", "namespace": "ns-1"},
            "Name: app-1\nReplicas: 1 desired | 1 available")
CAUSE = answer("## Root cause\nDeployment app-1 is down.", block("Deployment/ns-1/app-1", evidence=(1,)))
READERS = ("k8s_get_pod_logs",)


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
    assert turn.noted_checks == ["log_errors_unweighed", "log_read_once"]
    weighed = draft.replace('"against": [1]}', '"against": [1, 2]}', 1)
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
    for text, want in ((old, [("E", "06:56:40→06:59:50", "3402", None, "still")]),
                       (new, [("E", "06:56:40→06:59:50", "3402", None, "still")]),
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
