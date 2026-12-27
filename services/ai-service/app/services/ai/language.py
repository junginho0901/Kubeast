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


# single words that are a reply or a request of their own, so a message of one of them is in the language it is written in
_SPOKEN = frozenset("yes no ok okay sure why how what when where who which more again continue go stop thanks thank please "
                    "english korean next retry help done hi hello yep nope right wrong explain show fix delete restart logs "
                    "events pods status details summary all".split())
_CODE_SPAN = re.compile(r"`[^`]*`")
_NAME_LIKE = re.compile(r"[\d\-_./:=*{}\[\]\"'$|]")


def only_names(text: str) -> bool:
    """Whether a message is nothing but names, numbers and code, which say nothing of the language spoken."""
    rest = _CODE_SPAN.sub(" ", text or "").strip()
    if not (text or "").strip():
        return False
    if not rest:
        return True
    if not rest.isascii():
        return False
    words = [w.strip(",;") for w in rest.split()]
    if all(_NAME_LIKE.search(w.rstrip(".!?")) for w in words):
        return True
    word = words[0].rstrip(".!")
    return len(words) == 1 and word.isalpha() and word.lower() not in _SPOKEN


def spoken(message: str, earlier: Sequence[str]) -> str:
    """The message whose language the answer is in: this one, or the person's last one that says a language when this
    one is only names, numbers or code."""
    if not only_names(message) or detect_response_language(message) == "Korean":
        return message
    return next((said for said in reversed(earlier) if said and not only_names(said)), message)


# part of the line after the history, in every turn of AI Chat
NAME_RULE = (
    "Names: if a name the user gives is not found, say first that it is not found; do not put another name in its "
    "place, or read it as every namespace, without saying so."
)
# and, in a conversation that has earlier messages of the person's
EARLIER_TURNS_RULE = (
    "Earlier turns: if you narrow a read to a namespace the current message does not name, say in the answer which "
    "namespace you looked in."
)


def build_language_directive(user_message: str) -> str:
    """LLM 의 system message 마지막에 주입할 언어 강제 directive."""
    lang = detect_response_language(user_message)
    return (
        f"LANGUAGE OVERRIDE (highest priority): The user's current message is in {lang}. "
        f"You MUST write your entire response in {lang}, regardless of the language used "
        f"in earlier turns or the rest of this system prompt. Keep command names, code, "
        f"and Kubernetes resource identifiers verbatim."
        + (f"\n{NAME_RULE}" if NAME_RULE else "")
    )


def ui_language_directive(lang: str) -> str:
    """Directive for a request that names the UI language ("ko" / "en") instead of a user message."""
    name = "Korean" if lang == "ko" else "English"
    return (
        f"LANGUAGE OVERRIDE (highest priority): The user's screen is in {name}. "
        f"You MUST write your entire response in {name}, including any line you take from the data. "
        f"Keep command names, code, and Kubernetes resource identifiers verbatim."
    )
