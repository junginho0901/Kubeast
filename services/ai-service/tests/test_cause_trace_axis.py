"""ai.causeTraceFirst: for a symptom on the requests' way the reads of the trace tools are an axis of their own (cause_mode.TRACES),
not the logs axis, so the note before the answer names the traces when no call read them. Off, or for another symptom, a
trace read is a read of the logs as before (test_cause_lean_note.py holds the requests of the chat to the bytes they were)."""
import json

import pytest

from app.services.ai import cause_mode, trace_first
from tests.test_cause_mode import ALL_TOOLS
from tests.test_cause_lean_note import CLOSED

REQUEST_QUESTION = "Why are requests to ordering-api returning 503?"
OTHER_QUESTION = "Why does ordering-api keep restarting?"
TOOLS = ("k8s_get_pod_logs", "timeline", "traces_search", "traces_tags")


@pytest.fixture(autouse=True)
def switches(monkeypatch):
    for name in ("AI_CAUSE_MODE", "AI_CAUSE_TRACE_FIRST", "AI_CAUSE_LEAN_NOTE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")


def _turn(trace_axis):
    return cause_mode.Turn(offered=frozenset(TOOLS), ledger=True, trace_axis=trace_axis)


def _logs(turn):
    turn.called("k8s_get_pod_logs", {"pod_name": "app-1-0", "namespace": "ns-1"}, ok=True, step=1, text="OOM at 10:03")


def _traces(turn, step=2):
    turn.called("traces_search", {"query": "{ status = error }"}, ok=True, step=step, text="{}")


@pytest.mark.parametrize("text, want", [
    ("Why are requests to ordering-api returning 503?", True),
    ("The p99 latency of app-1 is high", True),
    ("connection refused calling app-2", True),
    ("HighErrorRate: 5xx on web", True),
    ("requests to app-1 time out", True),
    ("The upstream call to app-2 failed", True),
    ("Ingress returns bad gateway", True),
    ("web 응답이 느려", True),  # Korean: the response is slow
    ("요청이 실패한다", True),  # Korean: the request fails
    ("Why does ordering-api keep restarting?", False),
    ("Why is the pod Pending?", False),
    ("", False),
    # a word of the requests' way or a symptom word alone is not a symptom on the requests' way
    ("Why is app-1 in ns-1 Pending? Its memory requests look high.", False),
    ("KubeMemoryOvercommit: Cluster has overcommitted memory resource requests for Pods and cannot tolerate node failure.", False),
    ("KubeCPUOvercommit: Cluster has overcommitted CPU resource requests for Pods", False),
    ("ImagePullBackOff? dial tcp: i/o timeout", False),
    ("PVC mount time out", False),
    ("helm upgrade timed out", False),
    ("Why does the rollout of app-1 go slowly?", False),
    ("The log shows a short response", False),
    ("원인 분석 요청드립니다", False),  # Korean: please analyse the cause
    ("노드에 접속해서 확인", False),  # Korean: log in to the node and check
])
def test_which_symptoms_are_on_the_requests_way(text, want):
    assert trace_first.request_symptom(text) is want


def test_off_a_trace_read_is_a_read_of_the_logs(monkeypatch):
    assert not cause_mode.chat_turn(REQUEST_QUESTION, ALL_TOOLS).trace_axis
    turn = _turn(False)
    _traces(turn)
    assert "logs" in turn.read and cause_mode.TRACES not in turn.read and cause_mode.TRACES not in turn.relevant
    assert cause_mode.TRACES not in turn.unread()


def test_on_the_axis_is_taken_for_a_symptom_on_the_requests_way_only(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_TRACE_FIRST", "true")
    assert cause_mode.chat_turn(REQUEST_QUESTION, ALL_TOOLS).trace_axis
    assert not cause_mode.chat_turn(OTHER_QUESTION, ALL_TOOLS).trace_axis
    no_traces = [t for t in ALL_TOOLS if not t["function"]["name"].startswith("traces_")]
    assert not cause_mode.chat_turn(REQUEST_QUESTION, no_traces).trace_axis
    assert cause_mode.investigation_turn(ALL_TOOLS, symptom="HighLatency app-1 p99").trace_axis
    assert not cause_mode.investigation_turn(ALL_TOOLS, symptom="KubePodCrashLooping").trace_axis
    assert not cause_mode.investigation_turn(ALL_TOOLS).trace_axis
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert cause_mode.chat_turn(REQUEST_QUESTION, ALL_TOOLS) is None


def test_the_traces_are_unread_after_a_log_read_and_read_by_a_trace_search(monkeypatch):
    turn = _turn(True)
    _logs(turn)
    assert cause_mode.TRACES in turn.relevant and cause_mode.TRACES in turn.unread()
    note = turn.note_before_answer(steps_left=5, draft="The upstream fails.")
    assert "the traces of the requests (traces_search)" in note
    turn = _turn(True)
    _logs(turn)
    _traces(turn)
    assert cause_mode.TRACES in turn.read and cause_mode.TRACES not in turn.unread()
    assert turn.record()["read"] == ["logs", "traces"]


def test_a_trace_read_alone_is_not_a_read_of_the_logs_with_the_axis():
    turn = _turn(True)
    _traces(turn, step=1)
    assert turn.read == {cause_mode.TRACES} and "logs" in turn.unread()


def test_a_failed_trace_read_is_tried_not_read():
    turn = _turn(True)
    turn.called("traces_search", {"query": "x"}, ok=False, step=1, text="")
    assert turn.tried == {cause_mode.TRACES} and cause_mode.TRACES not in turn.unread()
    assert cause_mode.TRACES not in turn.read


def test_the_lean_note_keeps_the_note_of_unread_traces(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    turn = _turn(True)
    _logs(turn)
    note = turn.note_before_answer(steps_left=5, draft=CLOSED)
    assert note is not None and "traces of the requests" in note
    other = _turn(False)
    _logs(other)
    assert other.note_before_answer(steps_left=5, draft=CLOSED) is None


def test_a_draft_that_stands_with_only_the_traces_unread_gets_a_note_of_the_traces_alone(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    turn = _turn(True)
    _logs(turn)
    note = turn.note_before_answer(steps_left=5, draft=CLOSED)
    assert "the traces of the requests (traces_search)" in note
    for other in ("pods", "changes", "DNS", "scheduling"):
        assert other not in note
    assert not turn.lean_skipped and turn.record()["noted"]


def test_a_skipped_note_is_recorded_only_with_the_switch(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_LEAN_NOTE", "true")
    turn = _turn(False)
    _logs(turn)
    assert turn.note_before_answer(steps_left=5, draft=CLOSED) is None
    assert turn.record()["lean_skipped"] is True
    monkeypatch.delenv("AI_CAUSE_LEAN_NOTE")
    other = _turn(False)
    _logs(other)
    assert other.note_before_answer(steps_left=5, draft=CLOSED) is not None
    assert "lean_skipped" not in other.record()
