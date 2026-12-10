"""A person's good or bad mark on an AI answer: kept once per answer and person, a note only with a bad mark, never on
another person's conversation or on a question, a row of `ai.chat.feedback` for each press (the cascade on delete is
held by the Postgres test of the repository). Context notes (summary made this turn, how full the context was) are display-only."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import app.database
from app.database import DatabaseService
from app.models.ai import AnswerFeedbackRequest
from app.services import audit_writer
from app.services.ai import context_note


@pytest.fixture
def rows(monkeypatch):
    written = []

    async def ready():
        return None

    async def write(**kw):
        written.append(kw)
        return True

    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(audit_writer, "write_audit", write)
    return written


@pytest.fixture
async def db(tmp_path, rows, monkeypatch):
    service = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/feedback.db")
    await service.init_db()
    await service.create_session("s1", user_id="u1", title="t")
    await service.create_session("s2", user_id="u2", title="other")

    async def get():
        return service

    monkeypatch.setattr(app.database, "get_db_service", get)
    import app.api as api

    user = {"id": "u1"}
    monkeypatch.setattr(api, "_caller", lambda _auth: SimpleNamespace(user_id=user["id"]))

    async def allowed(_auth, session_id):
        owner = (await service.get_session(session_id)).user_id
        if owner != user["id"]:
            raise HTTPException(status_code=404, detail="Session not found")

    monkeypatch.setattr(api, "_authorize_session_access", allowed)
    monkeypatch.setattr(api, "_extract_audit_meta", lambda _r, _a: ({"user_id": user["id"], "email": "u@example.com"}, {"ip": "10.0.0.9"}))
    service.as_user = lambda uid: user.update(id=uid)
    yield service
    await service.engine.dispose()


async def _answer(db, session="s1", model="m1"):
    await db.add_message(session, "user", "q")
    return (await db.add_message(session, "assistant", "a", usage={"model": model, "prompt_tokens": 1, "completion_tokens": 1})).id


async def _mark(message_id, body, session="s1"):
    import app.api as api

    if body is None:
        return await api.delete_answer_feedback(session, message_id, request=SimpleNamespace(), authorization="Bearer x")
    return await api.put_answer_feedback(session, message_id, body, request=SimpleNamespace(), authorization="Bearer x")


async def test_a_mark_is_kept_changed_and_taken_back_with_a_row_each_time(db, rows):
    mid = await _answer(db)
    assert await _mark(mid, AnswerFeedbackRequest(value="up")) == {"message_id": mid, "value": "up", "note": ""}
    kept = await _mark(mid, AnswerFeedbackRequest(value="down", note="  wrong namespace  "))
    assert kept["value"] == "down" and kept["note"] == "wrong namespace"
    import app.api as api

    notes = await api.get_session_answer_notes("s1", authorization="Bearer x")
    assert notes["marks"] == {str(mid): {"value": "down", "note": "wrong namespace"}} and notes["summary"] is None
    await _mark(mid, None)
    assert (await api.get_session_answer_notes("s1", authorization="Bearer x"))["marks"] == {}
    assert [(r["after"]["value"], r["after"]["model"]) for r in rows] == [("up", "m1"), ("down", "m1"), ("none", "m1")]
    assert all(r["action"] == "ai.chat.feedback" and "result" not in r for r in rows)
    assert rows[1]["after"]["note_chars"] == len("wrong namespace") and "wrong namespace" not in str(rows[1])


async def test_a_note_belongs_to_a_bad_mark_only_and_a_credential_in_it_is_masked(db):
    mid = await _answer(db)
    assert (await _mark(mid, AnswerFeedbackRequest(value="up", note="nice")))["note"] == ""
    kept = await _mark(mid, AnswerFeedbackRequest(value="down", note="key AKIAIOSFODNN7EXAMPLE exposed"))
    assert "AKIAIOSFODNN7EXAMPLE" not in kept["note"]


async def test_another_persons_answer_a_question_and_a_missing_message_are_refused_with_a_failure_row(db, rows):
    mine = await _answer(db)
    theirs = await _answer(db, session="s2")
    question = (await db.get_messages("s1"))[0].id
    for session, mid, status in (("s1", theirs, 404), ("s1", question, 409), ("s1", 9999, 404)):
        rows.clear()
        with pytest.raises(HTTPException) as refused:
            await _mark(mid, AnswerFeedbackRequest(value="up"), session=session)
        assert refused.value.status_code == status
        assert rows[0]["result"] == "failure" and rows[0]["error"]
    with pytest.raises(HTTPException) as refused:  # another person's conversation
        await _mark(theirs, AnswerFeedbackRequest(value="up"), session="s2")
    assert refused.value.status_code == 404
    assert mine


def test_a_mark_value_outside_up_and_down_and_a_long_note_are_refused():
    for bad in ({"value": "good"}, {"value": "up", "note": "x" * 501}):
        with pytest.raises(ValueError):
            AnswerFeedbackRequest(**bad)


def _outcome(created=True, folded=3, entries=2, compacted=False):
    return SimpleNamespace(created=created, new_messages=folded, compacted=compacted,
                           summary=SimpleNamespace(entries=[{}] * entries))


def test_the_context_note_names_a_summary_made_this_turn_and_the_share_only_with_both_numbers():
    service = SimpleNamespace(options={"context_tokens": 1000})
    assert context_note.build(_outcome(), 250, service) == {
        "summary": {"folded_messages": 3, "notes": 2, "merged": False}, "used_tokens": 250, "limit_tokens": 1000}
    assert context_note.build(_outcome(created=False), 250, service) == {"used_tokens": 250, "limit_tokens": 1000}
    assert context_note.build(None, 250, SimpleNamespace(options={})) is None  # no size: no share
    assert context_note.build(None, None, service) is None  # no input count: no share
    assert context_note.build(_outcome(), None, SimpleNamespace(options={})) == {
        "summary": {"folded_messages": 3, "notes": 2, "merged": False}}
