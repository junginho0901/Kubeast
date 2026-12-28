"""The model calls one chat answer may make (AI_CHAT_MAX_STEPS, chart ai.chat.maxSteps), what the last of them is told and
what the chat says when that one wrote nothing. On a Claude subscription Claude Code makes the calls and stops at its own
limit (ai.providers.claudeCode.maxTurns); one call without tools then writes the answer. An answer cut at its length goes
on with CONTINUE."""

from __future__ import annotations

import os
from typing import Any, Optional

from app.services.ai.language import Undecided, detect_response_language

DEFAULT_STEPS = 20
STEPS_RANGE = (1, 100)
SETTING = "ai.chat.maxSteps"
CLAUDE_CODE_SETTING = "ai.providers.claudeCode.maxTurns"
NOT_STARTED = "not_started"  # in place of a finish reason: a subscription's closing run got no slot or did not start
# The language is the answer's, which the model has in front of it: the instruction names none.
CONTINUE = ("Your last answer stopped at its length limit. Go on from right after where it stopped, in the language of that "
            "answer, and do not repeat what it already says.")


def max_steps() -> int:
    """1 to 100: a number outside is the nearer end, anything that is not a number the default. float() first, since the
    chart writes a million as 1e+06."""
    low, high = STEPS_RANGE
    try:
        return min(high, max(low, int(float(os.getenv("AI_CHAT_MAX_STEPS", "").strip() or DEFAULT_STEPS))))
    except (ValueError, OverflowError):
        return DEFAULT_STEPS


def final_message(question: str) -> str:
    """The last call's user message. It names the language of the question, as the language directive does: an English
    sentence that names none can turn a Korean question's answer English."""
    language = ("the language the LANGUAGE OVERRIDE above calls for" if isinstance(question, Undecided)
                else f"{detect_response_language(question)}, the language of the question")
    return (
        "You cannot call any more tools for this answer. Answer the question now from what you have read, and say plainly "
        f"what you could not read or check. Write the answer in {language}."
    )


NO_END = "no_end"  # in place of a finish reason: the provider's response was closed without giving one
CONTEXT_FULL = "context_full"  # beside "length": the model's context was full, so going on would be refused

_CUT = {
    "length": ("※ 답이 길이 한도에서 잘렸습니다. 이어서 써 달라고 하거나 질문을 좁혀 물어보세요.",
               "Note: the answer was cut at its length limit. Ask it to go on, or ask something narrower."),
    "content_filter": ("※ 모델 공급자의 콘텐츠 필터가 답을 중간에 멈췄습니다.",
                       "Note: the model provider's content filter stopped the answer part way."),
    CONTEXT_FULL: ("※ 모델이 한 번에 읽을 수 있는 길이가 다 차서 답이 잘렸습니다. 질문을 좁혀 다시 물어보세요.",
                   "Note: the answer was cut because the model's context was full. Ask something narrower."),
    NO_END: ("※ 모델 서버가 답이 끝났다는 표시 없이 응답을 닫았습니다. 답이 중간에 끊겼을 수 있습니다.",
             "Note: the model server closed the response without saying the answer had ended. It may be cut off."),
}


def context_full(choice: Any) -> bool:
    """Whether the answer ended because the model's context was full: Anthropic's adapter says so beside "length",
    Mistral's own finish reason is model_length."""
    return getattr(choice, "context_full", False) is True or getattr(choice, "finish_reason", None) == "model_length"


def finish_of(choice: Any) -> Optional[str]:
    """A choice's finish reason, "length" for a full context too; None when it gives none."""
    reason = getattr(choice, "finish_reason", None)
    return "length" if context_full(choice) else str(reason) if reason else None


def cut_note(question: str, finish_reason: Optional[str]) -> str:
    """The line under an answer that did not end on its own, in the language of the question; "" for any other end."""
    said = _CUT.get(finish_reason or "")
    if said is None:
        return ""
    return said[0] if detect_response_language(question) == "Korean" else said[1]


# The line under an answer of a turn that had read tools and called none: a fact about the turn, no judgement of the answer
_UNREAD_NOTES = ("※ 이번 답은 클러스터를 새로 읽지 않고 쓴 것입니다.", "Note: this answer was written without a new read of the cluster.")


def unread_note(question: str) -> str:
    """The line, in the language of the question."""
    return _UNREAD_NOTES[0] if detect_response_language(question) == "Korean" else _UNREAD_NOTES[1]


def without_unread_note(answer: str) -> str:
    """A saved answer without the line at its end, as the model reads the history: the line is the server's, not words to
    write again."""
    for line in _UNREAD_NOTES:
        if answer.rstrip().endswith(line):
            return answer.rstrip()[:-len(line)].rstrip()
    return answer


def no_answer(question: str, setting: str, finish_reason: Optional[str] = None, *, used_all: bool = True) -> str:
    """What the chat shows when an answer has no text, in the language of the question: that the calls are used up,
    unless the answer ended at its length or the provider's filter stopped it (the last finish reason), or the run that
    would have written it did not start (NOT_STARTED). In both languages where the model was to choose (Undecided):
    there is no answer to go by."""
    if isinstance(question, Undecided):
        return "\n\n".join(no_answer(one, setting, finish_reason, used_all=used_all) for one in (str(question), ""))
    korean = detect_response_language(question) == "Korean"
    if finish_reason == NOT_STARTED:
        if korean:
            return "Claude Code가 바쁘거나 시작되지 않아, 읽은 것으로 답을 쓰지 못했습니다. 잠시 뒤 다시 질문하세요."
        return "Claude Code was busy or did not start, so no answer was written from what was read. Ask again in a moment."
    if finish_reason == CONTEXT_FULL:
        if korean:
            return "모델이 한 번에 읽을 수 있는 길이가 다 차서 답을 쓰지 못했습니다. 질문을 더 좁혀 다시 물어보세요."
        return "The model's context was full before it wrote an answer. Ask something narrower."
    if finish_reason == "length":
        if korean:
            return ("모델이 답을 쓰기 전에 답 최대 길이에 닿았습니다. 질문을 더 좁혀 다시 묻거나, "
                    "관리자에게 이 모델의 답 최대 길이(max_tokens)를 올려 달라고 요청하세요.")
        return ("The model reached its answer length before it wrote an answer. Ask something narrower, or ask an "
                "administrator to raise the model's answer length (max_tokens).")
    if finish_reason == "content_filter":
        if korean:
            return "모델 공급자의 콘텐츠 필터가 답이 나오기 전에 답을 막았습니다. 다른 말로 다시 질문하세요."
        return ("The model provider's content filter stopped the answer before any of it came. Ask the question in other "
                "words.")
    if not used_all:  # the model ended on its own, before the last call, with no text
        if finish_reason == NO_END:
            if korean:
                return "모델 서버가 답을 쓰기 전에 응답을 닫았습니다. 다시 질문하세요."
            return "The model server closed the response before any answer came. Ask again."
        if korean:
            return "모델이 아무 글도 쓰지 않고 답을 끝냈습니다. 다시 질문하세요."
        return "The model ended its answer without writing any text. Ask again."
    if korean:
        return (f"모델이 한 답변에 쓸 수 있는 호출을 모두 쓰고도 답을 쓰지 못했습니다. 질문을 더 좁혀 다시 묻거나, "
                f"관리자에게 {setting} 값을 올려 달라고 요청하세요.")
    return ("The model used all the calls one answer may make and wrote no answer. Ask something narrower, or ask an "
            f"administrator to raise {setting}.")
