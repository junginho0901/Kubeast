"""A person's good or bad mark on an AI answer (table ai_answer_feedback, migration 00039).

One mark for each answer and person; marking again changes it. The mark and its note are for the operator's AI Usage
screen only: nothing here is read by a prompt, a history window or a tool, and a deleted chat takes its marks along
(ON DELETE CASCADE on the message)."""
from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import delete, select

from app.database import AiAnswerFeedback, Message, Session, utcnow

NOTE_MAX = 500


class FeedbackRefused(Exception):
    """The mark cannot be kept: `status` is the HTTP answer, `detail` the reason (also the audit row's `error`)."""

    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


async def _answer_of(db, session_id: str, message_id: int, user_id: str) -> Message:
    """The assistant message of the person's own session, else a refusal that does not say which part was wrong."""
    async with db.async_session() as s:
        row = (await s.execute(
            select(Message, Session.user_id).join(Session, Session.id == Message.session_id)
            .where(Message.id == message_id, Message.session_id == session_id)
        )).first()
    if row is None or row[1] != user_id:
        raise FeedbackRefused(404, "Answer not found")
    if row[0].role != "assistant":
        raise FeedbackRefused(409, "Only an answer can be marked")
    return row[0]


def _model_of(message: Message) -> str:
    usage = message.usage if isinstance(message.usage, dict) else {}
    return str(usage.get("model") or "")[:200]


async def put(db, *, session_id: str, message_id: int, user_id: str, value: str, note: str) -> dict[str, Any]:
    """Keep the mark (a new one, or the person's earlier one changed). A note belongs to a bad mark only."""
    message = await _answer_of(db, session_id, message_id, user_id)
    note = note.strip()[:NOTE_MAX] if value == "down" else ""
    async with db.async_session() as s:
        row = (await s.execute(
            select(AiAnswerFeedback).where(AiAnswerFeedback.message_id == message_id, AiAnswerFeedback.user_id == user_id)
        )).scalar_one_or_none()
        if row is None:
            s.add(AiAnswerFeedback(message_id=message_id, user_id=user_id, value=value, note=note, model=_model_of(message)))
        else:
            row.value, row.note, row.updated_at = value, note, utcnow()
        await s.commit()
    return {"message_id": message_id, "value": value, "note": note, "model": _model_of(message)}


async def remove(db, *, session_id: str, message_id: int, user_id: str) -> dict[str, Any]:
    """Take the person's mark back."""
    message = await _answer_of(db, session_id, message_id, user_id)
    async with db.async_session() as s:
        await s.execute(delete(AiAnswerFeedback).where(
            AiAnswerFeedback.message_id == message_id, AiAnswerFeedback.user_id == user_id))
        await s.commit()
    return {"message_id": message_id, "value": None, "note": "", "model": _model_of(message)}


async def of_session(db, *, session_id: str, user_id: str) -> dict[str, dict[str, str]]:
    """The person's marks on a conversation's answers, by message id, for the page to draw them again."""
    async with db.async_session() as s:
        rows = (await s.execute(
            select(AiAnswerFeedback).join(Message, Message.id == AiAnswerFeedback.message_id)
            .where(Message.session_id == session_id, AiAnswerFeedback.user_id == user_id)
        )).scalars().all()
    return {str(r.message_id): {"value": r.value, "note": r.note} for r in rows}


def masked_note(note: Optional[str]) -> str:
    """The note as it is kept: credentials masked as for a chat message, cut at the cap."""
    if not note or not note.strip():
        return ""
    from app.services.redact import redact_text

    return redact_text(note.strip())[0][:NOTE_MAX]
