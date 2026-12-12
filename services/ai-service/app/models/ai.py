"""
AI 서비스 모델
"""
from typing import List, Optional

from pydantic import BaseModel, Field


class RejectToolRequest(BaseModel):
    """POST /tool-approvals/{id}/reject body: the reason is optional; no body at all is a rejection without one."""
    reason: Optional[str] = Field(default=None, max_length=500)


class AnswerFeedbackRequest(BaseModel):
    """PUT /sessions/{id}/messages/{message_id}/feedback body: value is 'up' or 'down'; the note is kept for 'down' only."""
    value: str = Field(pattern="^(up|down)$")
    note: Optional[str] = Field(default=None, max_length=500)


class SessionChatRequest(BaseModel):
    """세션 챗 요청 — message 는 body 로(쿼리에 두면 접근 로그에 남는다)

    attachments / earlier_attachments: the files of the question and those of earlier questions sent again from the
    tab (chart ai.attachments.*, app/services/ai/attachments.py); with the switch off any file is a 400."""
    message: str
    attachments: Optional[List[dict]] = None
    earlier_attachments: Optional[List[dict]] = None
