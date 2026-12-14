"""ai.causeNoteTargetOnly's note_dropped, ai.causeNoteTurns, ai.causeTimeMatch, ai.windowValuesGaugeAverage, ai.causeDefectNamed and
ai.alertWhyOrder: off, nothing changes; on, each does what its module says. Questions and names here are written for this test."""
from types import SimpleNamespace

import pytest

from app.services.ai import cause_ledger, cause_mode
from app.services.ai import tools as catalog

ALL_TOOLS = catalog.module_tools()
SWITCHES = ("AI_CAUSE_MODE", "AI_CAUSE_ONE_NOTE", "AI_CAUSE_LEAN_NOTE", "AI_CAUSE_NOTE_TARGET_ONLY", "AI_CAUSE_NOTE_TURNS",
            "AI_CAUSE_TIME_MATCH", "AI_WINDOW_VALUES", "AI_WINDOW_VALUES_SCOPED", "AI_WINDOW_VALUES_GAUGE_AVERAGE",
            "AI_CAUSE_DEFECT_NAMED", "AI_ALERT_WHY_ORDER")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SWITCHES:
        monkeypatch.delenv(name, raising=False)


# ---- ai.causeNoteTargetOnly: note_dropped --------------------------------------------------------------------------

CAUSE = {"id": "h1", "state": "cause", "resource": "Deployment/shop/api", "statement": "x", "closed": True, "for": [], "against": []}
OTHER = {**CAUSE, "id": "h2", "state": "symptom", "resource": "ConfigMap/shop/api-config"}


def block(*problems, status="ok", main="h1", closed=True):
    return cause_ledger.Read(status=status, main=main, hypotheses=[{**CAUSE, "closed": closed}, OTHER], problems=list(problems))


def noted(monkeypatch, got, checks=(), *, target=True):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_CAUSE_ONE_NOTE", "true")
    if target:
        monkeypatch.setenv("AI_CAUSE_NOTE_TARGET_ONLY", "true")
    turn = cause_mode.chat_turn("Why is the api failing?", ALL_TOOLS)
    monkeypatch.setattr(turn, "_read_ledger", lambda answer: got)
    found = [SimpleNamespace(check=c, line=f"- {c} line") for c in checks]
    monkeypatch.setattr(turn, "check", lambda answer, g=None: found)
    return turn, turn.note_before_answer(steps_left=10, draft="draft")


def test_a_note_that_stands_records_the_kinds_left_out_as_dropped_not_skipped(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["victim", "logs_not_read", "previous_not_read"])
    assert text and "- victim line" in text
    rec = turn.record_checks()
    assert rec["note_dropped"] == ["logs_not_read", "previous_not_read"]
    assert "note_skipped" not in rec


def test_no_note_records_the_kinds_left_out_as_skipped_and_no_dropped_key(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["logs_not_read"])
    assert text is None
    rec = turn.record_checks()
    assert rec["note_skipped"] == ["logs_not_read"] and "note_dropped" not in rec


def test_a_note_with_nothing_left_out_has_neither_key(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["victim"])
    assert text
    rec = turn.record_checks()
    assert "note_skipped" not in rec and "note_dropped" not in rec


def test_off_the_record_has_neither_key(monkeypatch):
    turn, text = noted(monkeypatch, block(), ["victim", "logs_not_read"], target=False)
    assert text and "logs_not_read line" in text
    rec = turn.record_checks()
    assert "note_skipped" not in rec and "note_dropped" not in rec


# ---- END ----
