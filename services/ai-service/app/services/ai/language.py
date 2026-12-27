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
import unicodedata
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
# A line a machine wrote, by its shape alone: a time, a level, a command with a flag or a short one, `key=value`, a brace,
# a YAML line, columns, or an error chain of two `: `. Any other line is the person's: an English message answered in
# English is the worse of the two to lose.
_PASTED = re.compile(r"^\s*(?:\$ |\d{4}-\d\d-\d\d|[IWEF]\d{4} |(?:ERROR|WARN|INFO|DEBUG|FATAL|PANIC)\b[^,]*[:=\]]"
                     r"|(?:[Ee]rror|[Ww]arning|fatal|panic)(?: [^,:]*\))?:|\[\s*(?:\d|(?i:error|warn|info|debug|fatal)\b)|[{<]"
                     r"|[\w.-]+=\S|(?:- )?[\w./-]+:(?: \S+)?\s*$|(?:kubectl|helm) (?=.*\s--?\w|\S+(?: \S+)?\s*$))"
                     r"|\S {2,}\S+ {2,}\S|\t| \| .* \| |: .*\S: ")
# words the person quotes are not the ones they speak in
_QUOTED = re.compile(r"\"[^\"\n]*\"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|(?<![\w])'[^'\n]*'(?![A-Za-z])")
_WORD = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?")
# words an English sentence is built of, whatever it is about (those a query uses too, by, from, and, or, on, are left
# out), and the verbs a request starts with
_SENTENCE = frozenset("a an the is are was were be it its this that these those there i you we they he she my your our me "
                      "us them what why how when where who which whose can could do does did will would should may must has "
                      "have had don doesn didn isn aren wasn won couldn shouldn let not but if then than of in at to for "
                      "with about into tell show give english".split())
_REQUEST = frozenset("check compare delete describe explain find fix get list look restart scale show tell".split())
_BEFORE_A_REQUEST = frozenset("please ok okay yes and now then also".split())


def _says_a_language(line: str) -> bool:
    """A line of the person's own that is a sentence or a request, not a name or a reply of a word."""
    tokens = [t.strip(",;:.!?()\"'\u201c\u201d") for t in line.split()]
    tokens = [t for t in tokens if t]
    words = [t.lower().split("'")[0] for t in tokens if _WORD.fullmatch(t)]
    if "english" in words:
        return True
    if len(tokens) < 2:
        return False
    asked = [t.lower() for t in tokens]
    while asked and asked[0] in _BEFORE_A_REQUEST:
        asked = asked[1:]
    if len(asked) > 1 and asked[0] in _REQUEST:  # a verb and what it is asked of
        return True
    if any(word in _SENTENCE for word in words):
        return True
    # by its length: a run of plain words, or a question of three
    return len(words) >= (3 if line.rstrip().endswith("?") else 4) and "," not in line


def _pasted(line: str) -> bool:
    # a question is the person's own
    return not line.rstrip().endswith("?") and bool(_PASTED.search(line))


def only_names(text: str) -> bool:
    """Whether a message says no language: names, numbers, code, pasted output or a reply of a word or two."""
    if not (text or "").strip():
        return False
    rest = _CODE_SPAN.sub(" ", text)
    if any(ch.isalpha() and not unicodedata.name(ch, "").startswith("LATIN") for ch in rest):
        return False
    return not any(_says_a_language(line) for line in rest.splitlines() if not _pasted(line))


def spoken(message: str, earlier: Sequence[str]) -> str:
    """The message whose language the answer is in: this one, or the person's last one that says a language when this
    one says none (only_names)."""
    if detect_response_language(message) == "Korean":
        # an English sentence that quotes Korean or comes with a pasted line that has some is answered in English
        own = "\n".join(line for line in _QUOTED.sub(" ", _CODE_SPAN.sub(" ", message)).splitlines() if not _pasted(line)).strip()
        english = own and detect_response_language(own) == "English" and not only_names(own)
        return own if english else message
    if not only_names(message):
        return message
    return next((said for said in reversed(earlier) if said and not only_names(said)), message)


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
