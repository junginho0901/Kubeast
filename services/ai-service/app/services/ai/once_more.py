"""ai.askOnceMore (AI_ASK_ONCE_MORE, chart ai.askOnceMore, off by default): AI Chat asks once more when an answer ended
unfinished. Both cases are read from the question and the answer alone; nothing is read from the cluster for them.

- The answer called no tool while tools were offered, and it only said what it would read (one short paragraph whose
  last sentence says it will check or look, no code block), or it lacks the block below: the model is told so once and
  the answer's own tool loop goes on, within the chat's model calls (ai.chat.maxSteps), when two of them are left.
- The question asks for a fenced code block with a tag ("a code block tagged rca", "a ```json block") and the answer,
  which called tools, has none: one more model call that may call no tool (tool_turn.answer_once, the call an alert
  investigation asks for its rca block again with) asks for that block alone from what the calls returned, and its
  answer is added under the first when it holds such a block.

At most one of the two per answer. The floating chat, alert investigations, the MCP server and a Claude subscription's
turn are as before.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Optional, Sequence

from app.services import switch
from app.services.ai.debug_dump import log, safe_error

# The longest answer the block's call may give, as the chat's own calls (limits.answer_tokens, the model's own first).
ANSWER_TOKENS = 4096
# Seconds the block's call may take, as one of the chat's calls.
SECONDS = 60.0
# An answer that only says what it will read is one short paragraph.
ANNOUNCE_MAX_CHARS = 300
# What comes after such a paragraph on screen when the loop goes on, as the saved answer parts its texts.
PARAGRAPH = "\n\n"

_TAG = r"[`'\"]?([A-Za-z][\w+-]{0,31})"
# "a fenced code block tagged rca", "a block labelled `json`"
_TAGGED = re.compile(r"\bblock\s+(?:tagged|labell?ed)\s+" + _TAG, re.I)
# "a ```json block", "a ```yaml fence" (a block pasted into the question opens a line of its own and is not asked for)
_FENCE_ASKED = re.compile(r"`{3,}([A-Za-z][\w+-]{0,31})`{0,3}[ \t]+(?:code[ \t]+)?(?:block|fence)\b", re.I)
_FENCE_OPEN = re.compile(r"^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*([^\n`]*)$", re.M)
_SENTENCE_END = re.compile(r"(?<=[.!?。])\s+|\n+")
# The last sentence says what it will read: Korean "… 확인하겠습니다." / "… 찾아볼게요.", English "Let me check …" / "I'll look …".
_KO_WILL = re.compile(r"(?:겠습니다|겠어요|볼게요|할게요)[.!…]*$")
_KO_READ = re.compile(r"확인|찾아|살펴|조회|읽어|알아보|점검|조사|들여다")
_EN_WILL = re.compile(r"\b(?:let me|i'll|i will|i am going to|i'm going to|first,? i)\s+(?:\w+\s+){0,2}?"
                      r"(?:check|look|find|inspect|read|investigate|examine|query|list|search|see|review|get|fetch)\b", re.I)


def enabled() -> bool:
    """AI_ASK_ONCE_MORE (chart ai.askOnceMore, default off), read with the one switch rule (app/services/switch.py)."""
    return switch.env_on("AI_ASK_ONCE_MORE")


def asked_tag(question: str) -> Optional[str]:
    """The tag of the fenced code block the question asks the answer to hold, in small letters; None when it asks none."""
    for pattern in (_TAGGED, _FENCE_ASKED):
        found = pattern.search(question or "")
        if found:
            return found.group(1).lower()
    return None


def has_block(answer: str, tag: str) -> bool:
    """A fence whose info words hold the tag in any case (```rca, ```RCA, ```json rca)."""
    return any(tag in found.group(1).lower().split() for found in _FENCE_OPEN.finditer(answer or ""))


def announces(answer: str) -> bool:
    """One short paragraph, no code block, whose last sentence says what it will read."""
    text = (answer or "").strip()
    if not text or len(text) > ANNOUNCE_MAX_CHARS or "```" in text or "\n\n" in text:
        return False
    last = [s for s in _SENTENCE_END.split(text) if s.strip()][-1].strip()
    return bool(_KO_WILL.search(last) and _KO_READ.search(last)) or bool(_EN_WILL.search(last))


@dataclass(frozen=True)
class Again:
    """The one more question: `read` = the tool loop goes on (the answer called no tool); `tag` = the block the question
    asked for and the answer lacks, or None; `text` = what the model is told."""
    read: bool
    tag: Optional[str]
    text: str


def read_text(tag: Optional[str]) -> str:
    block = f", and end it with the fenced code block tagged {tag} the question asked for" if tag else ""
    return ("Your answer called no tool, so nothing has been read yet. Read what the question needs with the tools now, "
            f"then answer it{block}.")


def block_text(tag: str) -> str:
    return (f"Your answer does not end with the fenced code block tagged {tag} the question asked for. Write that block now "
            "from what your tool calls returned and what you wrote above, and nothing else.")


def unfinished(question: str, answer: str, *, calls: int, tools_offered: bool, steps_left: int) -> Optional[Again]:
    """What to ask once more about this answer, or None. `calls`: the tool calls the answer made; `steps_left`: the model
    calls the answer may still make (a read takes one with tools and one to answer)."""
    tag = asked_tag(question)
    missing = tag if tag and not has_block(answer, tag) else None
    if calls == 0:
        if tools_offered and steps_left >= 2 and (missing or announces(answer)):
            return Again(True, missing, read_text(missing))
        return None
    if missing:
        return Again(False, missing, block_text(missing))
    return None


async def block_again(service, messages: list[dict[str, Any]], again: Again, usage: dict[str, Any],
                      tools: Sequence[dict] = ()) -> str:
    """The block's one model call (tool_turn.answer_once, no tool to call): two line breaks and its answer when that holds
    the block, else "" — the first answer stands, also when the call fails."""
    from app.services.ai.tool_turn import answer_once

    try:
        text, _finish = await answer_once(service, messages + [{"role": "user", "content": again.text}],
                                          remaining=lambda: SECONDS, lane="chat", usage=usage,
                                          answer_tokens=ANSWER_TOKENS, tools=tools)
    except Exception as e:  # the model or the clock: the answer stays as it came
        log.warning("the chat's ask for the %s block failed: %s", again.tag, safe_error(e))
        return ""
    if not again.tag or not has_block(text, again.tag):
        log.info("the chat's ask for the %s block was answered without it", again.tag)
        return ""
    return "\n\n" + text.strip()
