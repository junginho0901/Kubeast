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
from typing import Sequence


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
_QUOTED = re.compile(r"\"[^\"\n]*\"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|(?<![\w])'[^'\n]*'(?![A-Za-z])")


class Undecided(str):
    """The answer's language is left to the model: the conversation has Korean and the current message has none outside
    quotes and code. The value is the person's last Korean message, for what needs a language with no answer to go by."""


def _own(text: str) -> str:
    return _QUOTED.sub(" ", _CODE_SPAN.sub(" ", text or ""))


def answer_language(answer: str) -> str:
    """The language an answer is written in, by the share of Hangul in its own words, "" when it has none: an English answer
    may show a Korean log line, and a Korean one is full of English names."""
    own = _own(answer)
    hangul, latin = sum("가" <= ch <= "힣" for ch in own), sum(ch.isascii() and ch.isalpha() for ch in own)
    return "" if not hangul + latin else "Korean" if hangul >= 0.2 * (hangul + latin) else "English"


UNDECIDED_LINE = (
    "[Answer language, not written by the user] The language of the user's message above decides, not that of the conversation. "
    "If the user wrote a sentence, a question or a request in English there, write everything from your first word in English. "
    "If it is only names, numbers, pasted output or a reply of a word or two, go on in Korean."
)


def spoken(message: str, earlier: Sequence[str], answered: str = "") -> str:
    """The message whose language the answer is in, or Undecided. Code decides two cases only: Korean outside quotes and
    code is answered in Korean, and with no Korean earlier a message without it is answered in English."""
    own = _own(message)
    if detect_response_language(own) == "Korean":
        return message
    if answer_language(answered) == "English":  # the conversation is in English by now
        return own if own.strip() else message
    korean = next((said for said in reversed(earlier) if detect_response_language(_own(said)) == "Korean"), None)
    if korean is not None:
        return Undecided(korean)
    return own if own.strip() else message  # Korean that is only quoted does not name the language


def for_lines(said: str, answer: str) -> str:
    """What a line of the server's under `answer` takes its language from: the answer's own words where the model chose."""
    return "" if isinstance(said, Undecided) and answer_language(answer) == "English" else said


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
            "your entire response in the language of the user's earlier messages (Korean, unless the user has since asked for "
            "or changed to another). "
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
