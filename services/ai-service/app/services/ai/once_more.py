"""ai.askOnceMore (AI_ASK_ONCE_MORE, chart ai.askOnceMore, off by default): AI Chat asks once more about an answer that
called no tool while tools were offered and only said what it would read — one short paragraph whose last sentence says
it will check or look, no code block. The model is told once that nothing has been read yet, and the answer's own tool
loop goes on, within the chat's model calls (ai.chat.maxSteps), when two of them are left. On a Claude subscription the
answer is Claude Code's at the end of its run, and one more run gets it and this text, within the model calls
ai.providers.claudeCode.maxTurns leaves (app/services/ai/streaming.py). It is read from the answer alone; nothing is read
from the cluster for it. The floating chat, alert investigations and the MCP server are as before.
"""
from __future__ import annotations

import re
from typing import Optional

from app.services import switch

# An answer that only says what it will read is one short paragraph.
ANNOUNCE_MAX_CHARS = 300
# What comes after such a paragraph on screen when the loop goes on, as the saved answer parts its texts.
PARAGRAPH = "\n\n"
# What the model is told.
READ_TEXT = ("Your answer called no tool, so nothing has been read yet. Read what the question needs with the tools now, "
             "then answer it.")

_SENTENCE_END = re.compile(r"(?<=[.!?。])\s+|\n+")
# The last sentence says what it will read: Korean "… 확인하겠습니다." / "… 찾아볼게요.", English "Let me check …" / "I'll look …".
_KO_WILL = re.compile(r"(?:겠습니다|겠어요|볼게요|할게요)[.!…]*$")
_KO_READ = re.compile(r"확인|찾아|살펴|조회|읽어|알아보|점검|조사|들여다")
_EN_WILL = re.compile(r"\b(?:let me|i'll|i will|i am going to|i'm going to|first,? i)\s+(?:\w+\s+){0,2}?"
                      r"(?:check|look|find|inspect|read|investigate|examine|query|list|search|see|review|get|fetch)\b", re.I)


# An answer that waits for the person (a question back, "tell me the name and I'll look") or speaks of later questions:
# what it will read is not due yet.
_WAITS = re.compile(r"[?\uff1f]|(?:시|으|하|되|르)면[\s,]|앞으로|언제든|다음 (?:질문|요청)|"
                    r"\b(?:if (?:you|anything|there)|once you|tell me|send me|give me|pick|choose|approve|let me know|from now on)\b", re.I)


def enabled() -> bool:
    """AI_ASK_ONCE_MORE (chart ai.askOnceMore, default off), read with the one switch rule (app/services/switch.py)."""
    return switch.env_on("AI_ASK_ONCE_MORE")


def announces(answer: str) -> bool:
    """One short paragraph, no code block, whose last sentence says what it will read."""
    text = (answer or "").strip()
    if not text or len(text) > ANNOUNCE_MAX_CHARS or "```" in text or "\n\n" in text:
        return False
    last = [s for s in _SENTENCE_END.split(text) if s.strip()][-1].strip()
    return bool(_KO_WILL.search(last) and _KO_READ.search(last)) or bool(_EN_WILL.search(last))


def left_unread(answer: str) -> bool:
    """announces, of an answer that waits for nothing from the person: nothing more is coming, and nothing was read."""
    return announces(answer) and not _WAITS.search(answer)


def unfinished(answer: str, *, calls: int, tools_offered: bool, steps_left: int) -> Optional[str]:
    """What to tell the model once about this answer, or None. `calls`: the tool calls the answer made; `steps_left`: the
    model calls the answer may still make (a read takes one with tools and one to answer)."""
    if calls == 0 and tools_offered and steps_left >= 2 and announces(answer):
        return READ_TEXT
    return None
