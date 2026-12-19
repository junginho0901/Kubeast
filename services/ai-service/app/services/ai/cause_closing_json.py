"""ai.causeClosingJson (AI_CAUSE_CLOSING_JSON, chart ai.causeClosingJson, off by default; it needs the cause mode): a question that
asks for a JSON object gets one that parses. AI Chat's cause question mode only; an alert investigation's report ends with its
rca block, which has its own checks.

When the question names JSON and the draft does not end with one JSON object that parses (the hypotheses block aside), the
draft is given back once with the server's own words: the object is missing, or it does not parse and where. The run that
answers a note (any note) is held to the same: when the draft the note was given for ended with an object that parses and the
run's answer ends with none, the draft is the answer, as it is when that run fails (Turn.json_lost).

The question's own words are read for "JSON" only: no key, object or answer form of any question is known here.
"""
from __future__ import annotations

import json
import re
from typing import Optional

from app.services import switch

_WORD = re.compile(r"(?<![a-z])json(?![a-z])", re.I)  # letters of the alphabet bound it, so a Korean particle after it does not
_BLOCK = re.compile(r"```[ \t]*hypotheses[ \t]*\r?\n.*?(?:```|\Z)", re.I | re.S)  # a block never closed is left out too
_TRIES = 2000  # the "{" of the text that are tried from its end


def on() -> bool:
    """AI_CAUSE_CLOSING_JSON while AI_CAUSE_MODE is on, read with the one switch rule (app/services/switch.py), at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_CLOSING_JSON") and cause_mode.on()


def first_on() -> bool:
    """AI_CAUSE_JSON_FIRST (chart ai.causeJsonFirst, off by default) while ai.causeClosingJson is on, read with the one switch rule, at
    each use: a run after a note that loses the closing object is given the note for it first while two model calls are left, and the
    draft the first note was given for stands only when none is."""
    return switch.env_on("AI_CAUSE_JSON_FIRST") and on()


_SPLIT = re.compile(r"(?<=[.?!;])\s+|\n+")  # a sentence or a line is one clause; a dot inside a name ("a.json") does not end one
_NOT_BEFORE = re.compile(r"(?:\bnot|\bno|\bnon|\bwithout|\binstead of|\brather than|\bdon't|\bdo not|\bnever)[\s-]+(?:\w+[\s-]+){0,2}$", re.I)
_NOT_AFTER = re.compile(r"\s*(?:말고|빼고|제외|아닌|아니라|아니고|없이|싫|필요\s*없|원하지\s*않)")
# Korean: JSON (a form word after it) with the particle that makes it the form of an answer, or its object named as what is written
_KO_NOT_OF = r"(?!\s*(?:된|쓰인|작성된|저장된|이루어진|들어))"  # "JSON으로 된 로그": JSON is what the thing is written in
_KO_FORM = re.compile(r"json\s*(?:객체|오브젝트|배열|리스트|형식|형태|포맷|양식|구조)\s*(?:으로|로)" + _KO_NOT_OF, re.I)  # names a form: no ask word needed
_KO_BARE = re.compile(r"json\s*(?:으로|로)" + _KO_NOT_OF, re.I)  # "JSON으로" needs an ask word with it
_KO_OBJECT = re.compile(r"json\s*(?:객체|오브젝트|배열|리스트|블록|블럭)\s*(?:를|을|도|만|하나를|하나)", re.I)
_KO_END = re.compile(r"(?:끝에|마지막에|맨\s*끝에|뒤에|말미에)[^.?!\n]{0,12}json", re.I)
_KO_ASK = re.compile(r"답|알려|줘|주세요|주십시오|주시|달라|출력|반환|응답|정리|보여|작성|써\s*(?:줘|주)|만들|붙여|말해|내놔|리턴|제시|표시|해\s*줘|해줘|하세요|해라|바람|바랍")
# English: JSON as the form of what the model writes, asked of it (a verb that starts the clause or follows "please", "can you", "and")
_EN_LEAD = r"(?:^|\b(?:please|pls|then|also|and|but|just|now|kindly|can you|could you|would you|will you|you (?:should|must|need to|can|may)|i (?:want|need|would like)(?: you)? to|(?:you|we) (?:want|need)(?: you)? to)\b[\s,:-]*|[,:;-]\s*)"
_EN_VERB = r"(?:answer|respond|reply|return|output|give|provide|format|write|print|present|produce|emit|send|show|end|finish|close|conclude|append|add|include|wrap|structure|summari[sz]e|list|report|express|encode|render|dump)"
_EN_ASK = re.compile(_EN_LEAD + r"\s*(?:me\s+)?(?:your\s+|the\s+)?" + _EN_VERB + r"\b[^.?!\n]{0,70}?(?<![a-z])json(?![a-z])", re.I)
_EN_WANT = re.compile(r"\b(?:i (?:want|need|expect|prefer|would like)|give me|send me|show me)\b[^.?!\n]{0,40}?(?<![a-z])json(?![a-z])", re.I)


def _negated(clause: str, m: "re.Match[str]") -> bool:
    """Whether the JSON of the match is the one the clause does not want ("not JSON", "JSON 말고")."""
    word = _WORD.search(m.group(0))
    at = m.start() + (word.start() if word else 0)
    return bool(_NOT_BEFORE.search(clause[:at]) or _NOT_AFTER.match(clause, at + 4))


def asked(question: Optional[str]) -> bool:
    """Whether the question asks for its answer in JSON: JSON together with words that set the form of an answer, in Korean or
    English ("JSON으로 답해줘", "answer in JSON", "end your answer with a JSON object"), and not named as what the question is about
    ("JSON 파싱 오류", "invalid JSON errors") nor refused ("JSON 말고 표로", "not JSON"). An array is asked for the same way."""
    if not question or _WORD.search(question) is None:
        return False
    for clause in _SPLIT.split(question):
        if _WORD.search(clause) is None:
            continue
        if _ko_ask(clause) or _en_ask(clause):
            return True
    return False


def _ko_ask(clause: str) -> bool:
    if not re.search(r"[가-힣]", clause):
        return False
    patterns = (_KO_FORM,) + ((_KO_BARE, _KO_OBJECT, _KO_END) if _KO_ASK.search(clause) is not None else ())
    return any(not _negated(clause, m) for pattern in patterns for m in pattern.finditer(clause))


def _en_ask(clause: str) -> bool:
    for pattern in (_EN_ASK, _EN_WANT):
        for m in pattern.finditer(clause):
            if not _negated(clause, m):
                return True
    return False


def _tail(rest: str) -> tuple[str, str, int]:
    """(kind, where, start) for a text with no hypotheses block and no trailing space or fence: `start` is where the JSON value
    that ends it begins, -1 when none does."""
    if not rest.endswith(("}", "]")):
        return "missing", "", -1
    decoder = json.JSONDecoder()
    at, tries, where = len(rest), 0, ""
    opener = "{" if rest.endswith("}") else "["
    while tries < _TRIES:
        at = max(rest.rfind("{", 0, at), rest.rfind("[", 0, at)) if opener == "[" else rest.rfind("{", 0, at)
        if at < 0:
            break
        tries += 1
        try:
            value, end = decoder.raw_decode(rest, at)
        except ValueError as e:
            where = f"{e.msg} at character {e.pos - at}" if isinstance(e, json.JSONDecodeError) else ""
            continue
        if isinstance(value, (dict, list)) and not rest[end:].strip() and (opener == "[") == isinstance(value, list):
            if isinstance(value, list) and len(value) == 1 and isinstance(value[0], int):
                continue  # a reference like "see [1]" is no answer
            return "ok", "", at
    return ("broken" if opener == "{" else "missing"), (where if opener == "{" else ""), -1


def state(text: Optional[str]) -> tuple[str, str]:
    """("ok", "") when `text`, its hypotheses block left out, ends with one JSON object or array that parses (what follows it is white
    space or a closing fence), ("broken", where) when it ends with a closing brace but no object that ends it parses (where: the
    parser's own words about the last brace that was tried), ("missing", "") otherwise (an end in "]" that is no array too)."""
    rest = _BLOCK.sub("", text or "").rstrip()
    rest = rest.rstrip("`").rstrip()
    kind, where, _ = _tail(rest)
    return kind, where


_FENCE = re.compile(r"```[ \t]*(?:jsonc?|json5|js|javascript)?[ \t]*\r?\n[ \t]*\Z", re.I)


def closing_start(text: Optional[str]) -> int:
    """Where the closing JSON of `text` (a text with no hypotheses block) begins, its opening fence with it; -1 with none."""
    text = text or ""
    rest = text.rstrip().rstrip("`").rstrip()
    kind, _, start = _tail(rest)
    if kind != "ok":
        return -1
    fence = _FENCE.search(rest[:start])
    return fence.start() if fence else start


LINES = {
    "broken": ("- Closing JSON: the object that ends your answer does not parse{where}. Write the answer again, ending with one "
               "JSON object that parses: a double quote or a backslash inside one of its strings is escaped, and a line copied from "
               "a result keeps its words."),
    "missing": ("- Closing JSON: your answer does not end with the JSON the question asks for. Write the answer again, "
                "ending with that JSON."),
}


def line(kind: str, where: str = "") -> str:
    """The note's line for a state `broken` or `missing`."""
    return LINES[kind].format(where=f" ({where})" if where else "")
