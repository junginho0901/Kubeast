# 응답 언어 판정 + LANGUAGE OVERRIDE directive 생성. ai_service.py 의
# _detect_response_language / _build_language_directive 에서 추출 (모듈 함수
# 라 self 의존 X). AIService 의 wrapper 메서드가 이 함수들로 위임.
#
# 변경 이력:
#   - 기존 heuristic: hangul >= ascii_letters 면 Korean (ASCII letter 단순 비교)
#     → K8s 리소스 이름 (pod/deployment 명) 이 영문이라 한국어 입력에서도
#     ASCII 비중이 더 커서 English 로 오판하는 사례 빈번 (사용자 보고 2026-05-04)
#   - 새 heuristic: hangul > 0 면 무조건 Korean. 한글이 1자라도 있다는 건
#     사용자가 한국어로 의도했다는 강한 신호. K8s 환경은 영어 리소스 이름이
#     항상 끼므로 ASCII 비율 비교는 무의미.

import re
from typing import Optional, Sequence


def detect_response_language(text: str) -> str:
    """사용자 메시지에서 응답 언어 결정.

    Returns:
        "Korean" — 한글 음절/자모가 1자라도 포함된 경우
        "English" — 그 외 (빈 문자열 / ASCII 만 / 다른 스크립트 만)
    """
    if not isinstance(text, str) or not text.strip():
        return "English"

    for ch in text:
        code = ord(ch)
        # 한글 음절 (가~힣) + 자모 (초성/중성/종성) + 호환 자모
        if 0xAC00 <= code <= 0xD7A3 or 0x1100 <= code <= 0x11FF or 0x3130 <= code <= 0x318F:
            return "Korean"
    return "English"


_CODE_SPAN = re.compile(r"```.*?```|`[^`]*`", re.S)
# words the person quotes are not the ones they speak in
_QUOTED = re.compile(r"\"[^\"\n]*\"|“[^“”\n]*”|‘[^‘’\n]*’|「[^「」\n]*」|(?<![\w])'[^'\n]*'(?![A-Za-z])")


class Undecided(str):
    """The answer's language is left to the model: the conversation has Korean and the current message has none outside
    quotes and code. The value is the person's last Korean message, for what needs a language with no answer to go by."""

    unsaid = False  # the answer before has no sentence that says what the conversation is in: only a table, a list or names


def _own(text: str) -> str:
    return _QUOTED.sub(" ", _CODE_SPAN.sub(" ", text or ""))


# a row of a table, an item of a list (numbered too) or a quoted line: what was read, not the words that answer
_LISTED = ("|", ">", "- ", "* ", "+ ")
_NUMBERED = re.compile(r"\d{1,3}[.)] ")
# a heading, a label in bold, a name on a line of its own or the mark of a long answer cut for the model: no sentence either
_LABEL = re.compile(r"#|\*\*[^*]*\*\*:?\s*$|[^\s가-힣]+\s*$|\.\.\. \(truncated\) \.\.\.")


def _hangul_share(answer: str, labels: bool = True) -> Optional[float]:
    """The share of Hangul among the letters of an answer's sentences: what is outside code, quotes, tables, lists and
    quoted lines, and without `labels` outside headings and names too. None when no sentence with a letter is left."""
    text = answer or ""
    if text.count("```") % 2:  # an answer that was cut may leave its block open
        text += "\n```"
    lines = (line.lstrip() for line in _own(text).splitlines())
    said = "".join(line for line in lines if not (line.startswith(_LISTED) or _NUMBERED.match(line) or not labels and _LABEL.match(line)))
    hangul, latin = sum("가" <= ch <= "힣" for ch in said), sum(ch.isascii() and ch.isalpha() for ch in said)
    return hangul / (hangul + latin) if hangul + latin else None


def answer_language(answer: str) -> str:
    """The language an answer is written in where it is plain: "English" with next to no Hangul in its sentences, "Korean"
    with a fifth or more, "" between the two or with no sentence."""
    share = _hangul_share(answer, labels=False)
    if share is None or 0.05 <= share < 0.2:
        return ""
    return "English" if share < 0.05 else "Korean"


UNDECIDED_LINE = (
    "[Answer language, not written by the user] The language of the user's message above decides, not that of the conversation. "
    "If the user wrote a sentence, a question or a request in English there, write everything from your first word in English. "
    "If it is only names, numbers, pasted output or a reply of a word or two, go on in Korean."
)


# where the answer before does not say what the conversation is in, the user's last sentence does; a typed command does not
LAST_SAID = "the language of the last sentence or request the user wrote in their own words before it (a typed command, a query, a name or pasted output is not one)"


def undecided_line(said: Undecided) -> str:
    """The line beside a message the model chooses the language of."""
    return UNDECIDED_LINE.replace("go on in Korean", f"go on in {LAST_SAID}") if said.unsaid else UNDECIDED_LINE


def spoken(message: str, earlier: Sequence[str], answered: str = "") -> str:
    """The message whose language the answer is in, or Undecided. Code decides two cases only: Korean outside quotes and
    code is answered in Korean, and with no Korean earlier a message without it is answered in English."""
    own = _own(message)
    if detect_response_language(own) == "Korean":
        return message
    now = answer_language(answered)
    if now == "English":  # the conversation is in English by now
        return own if own.strip() else message
    korean = next((said for said in reversed(earlier) if detect_response_language(_own(said)) == "Korean"), None)
    if korean is not None:
        said = Undecided(korean)
        said.unsaid = bool(answered) and not now
        return said
    return own if own.strip() else message  # Korean that is only quoted does not name the language


def for_lines(said: str, answer: str) -> str:
    """What a line of the server's under `answer` takes its language from: the answer's sentences where the model chose.
    A line needs one of the two, so below a fifth of Hangul is English here."""
    share = _hangul_share(answer)
    return "" if isinstance(said, Undecided) and share is not None and share < 0.2 else said


# part of the line after the history, in every turn of AI Chat
NAME_RULE = (
    "Names: before you say that a name the user gives is not found, look for it as a namespace, as a workload and as "
    "whatever else the question takes it for; where you cannot read where it could be, say that instead. When it is not found, say so first; do not put another name "
    "in its place, or read it as every namespace, without saying so."
)
# and, in a conversation that has earlier messages of the person's
EARLIER_TURNS_RULE = (
    "Earlier turns: if you narrow a read to a namespace the current message does not name, say in the answer which "
    "namespace you looked in."
)


def build_language_directive(user_message: str) -> str:
    """LLM 의 system message 마지막에 주입할 언어 강제 directive."""
    lang = detect_response_language(user_message)
    if isinstance(user_message, Undecided):
        said = (
            "LANGUAGE OVERRIDE (highest priority): The user has been writing in Korean and the current message has no Korean "
            "of the user's own. If it holds an English sentence or request the user wrote, write your entire response in "
            "English. If it holds only names, numbers, logs, errors, YAML, command output or a reply of a word or two, write "
            "your entire response in "
            + (LAST_SAID if user_message.unsaid else "the language of the user's earlier messages (Korean, unless the user has since asked for or changed to another)")
            + ". "
        )
    else:
        said = (
            f"LANGUAGE OVERRIDE (highest priority): The user's current message is in {lang}. "
            f"You MUST write your entire response in {lang}, regardless of the language used "
            f"in earlier turns or the rest of this system prompt. "
        )
    return said + "Keep command names, code, and Kubernetes resource identifiers verbatim." + (f"\n{NAME_RULE}" if NAME_RULE else "")


def ui_language_directive(lang: str) -> str:
    """Directive for a request that names the UI language ("ko" / "en") instead of a user message."""
    name = "Korean" if lang == "ko" else "English"
    return (
        f"LANGUAGE OVERRIDE (highest priority): The user's screen is in {name}. "
        f"You MUST write your entire response in {name}, including any line you take from the data. "
        f"Keep command names, code, and Kubernetes resource identifiers verbatim."
    )
