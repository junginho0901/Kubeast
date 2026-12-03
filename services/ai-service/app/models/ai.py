"""
AI 서비스 모델
"""
from typing import List, Optional

from pydantic import BaseModel


class SessionChatRequest(BaseModel):
    """세션 챗 요청 — message 는 body 로(쿼리에 두면 접근 로그에 남는다)

    attachments / earlier_attachments: the files of the question and those of earlier questions sent again from the
    tab (chart ai.attachments.*, app/services/ai/attachments.py); with the switch off any file is a 400."""
    message: str
    attachments: Optional[List[dict]] = None
    earlier_attachments: Optional[List[dict]] = None
