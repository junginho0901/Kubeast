"""ai.causeClosingJson (AI_CAUSE_CLOSING_JSON, chart ai.causeClosingJson, off by default; it needs the cause mode): a question that
asks for a JSON object gets one that parses. AI Chat's cause question mode only; an alert investigation's report ends with its
rca block, which has its own checks.

When the question names JSON and the draft does not end with one JSON object that parses (the hypotheses block aside), the
draft is given back once with the server's own words: the object is missing, or it does not parse and where. The note for a
missing object needs a question that asks for its answer in JSON (asked: JSON with words that set the form of an answer); one
that only names JSON (mentions) gets the note for an object that does not parse alone. The run that answers a note (any note) is
held to the same: when the draft the note was given for ended with an object that parses, or a note for this object was given,
and the run's answer ends with none (or is empty), the draft is the answer, as it is when that run fails (Turn.json_lost).

The question's own words are read for "JSON" and the words that set the form of an answer only: no key, object or answer form
of any question is known here.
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


_SPLIT = re.compile(r"(?<=[.?!;])\s+|\n")  # a sentence or a line is one clause; a dot inside a name ("a.json") does not end one
_CODE = re.compile(r"```[^`]*```|`[^`\n]*`")  # fenced and inline code is not what the person asked
_T = r"(?<![A-Za-z0-9_./-])json(?![A-Za-z0-9_])(?![./(-][A-Za-z0-9_])"  # not part of a name (nightly-report-json, JSON.parse, a.json)
_TOKEN = re.compile(_T, re.I)
_MAX_CHARS, _MAX_TOKENS, _CLAUSE_CHARS, _WINDOW = 20000, 20, 600, 160  # what is read of a question, so its length costs a bounded time
# A clause that is about something failing is not a request: the form of an answer is not what it is about. (A question word such as
# 왜 or why is not: a request is mostly a question.)
_GUARD = re.compile(r"오류|에러|실패|깨[져진지]|안\s?돼|안\s?되|않|못|죽|파싱|\b(?:fails?|failed|failing|failure|errors?|invalid|"
                    r"broken|malformed|exception|cannot|can't|doesn't|does not|didn't|parse|parsing)\b", re.I)
_NOT_BEFORE = re.compile(r"(?:\bnot|\bno|\bnon|\bwithout|\binstead of|\brather than|\bdon't|\bdo not|\bnever)[ -](?:\w+[ -]){0,2}$", re.I)
_NOT_AFTER = re.compile(r" ?(?:말고|빼고|제외|아닌|아니라|아니고|없이|싫|필요 ?없|원하지 ?않)")
# Korean: JSON with the particle that makes it the form of what is written (a form word first, or 으로 / 로 / 만), then, a few
# characters on, a word that asks ("줘", "부탁", "알려"); not "JSON으로 된 로그", not a thing done to JSON (저장, 남기, 파싱)
_KO_REQ = (r"(?:(?:줘|주세요|주십시오|주시|주라|달라|부탁|바랍|바래|하라|하세요|하시오|해라|적어|써 ?주|알려|말해|보여|붙여|내놔|(?<!응)답해(?!야)|작성해(?!야)|끝내|마무리)"
           r"(?! ?주[는던]|[는던]))")
_KO_FORMS = r"(?:객체|오브젝트|배열|리스트|블록|블럭|형식|형태|포맷|양식|한 ?줄)"
_KO_NOT_OF = r"(?! ?(?:된|쓰인|작성된|저장된|이루어진|들어|남기|남긴|저장|기록|로깅|찍|변환|방법))"
_KO = re.compile(_T + r"(?: ?" + _KO_FORMS + r"?(?: ?(?:하나|한 ?개))? ?(?:으로(?:만)?|로(?:만)?(?![가-힣])|만(?![가-힣]))|(?: ?" + _KO_FORMS + r"(?: ?(?:하나|한 ?개))?) ?(?:을|를|도)|(?: ?으로(?:만)?| ?로(?:만)?(?![가-힣])| ?만(?![가-힣])))" + _KO_NOT_OF
                 + r"[^.?!\n]{0,10}?" + _KO_REQ, re.I)
# English: a verb that starts the clause (or follows "please", "and", ...) naming JSON as the form of what it writes; the answer
# as the subject ("Your final answer must be a single JSON object"); JSON only
_EN_LEAD = r"(?:^|[.,;:!?] ?|\b(?:please|pls|then|also|and|kindly|now|just|can you|could you|would you|will you) )"
_EN_VERB = (r"(?:answer|respond|reply|return|output|give|provide|format|write|print|present|produce|send|show|end|finish|conclude|"
            r"append|add|include|put|hand back|wrap|summari[sz]e|report|express|render)")
_EN_A = re.compile(_EN_LEAD + r"(?:me )?" + _EN_VERB + r"\b(?:(?!\b(?:that|which|who|whose|where|started|began|to)\b)[^.?!\n]){0,60}?\b(?:in|as|with|into|using|via) (?:(?:a|an|the|valid|strict|raw|plain|"
                   r"single|one|pure|only) ){0,3}" + _T, re.I)
_EN_B = re.compile(_EN_LEAD + r"(?:me )?" + _EN_VERB + r"\b[^.?!\n]{0,40}?\b(?:a|an|one|the|single|valid) (?:(?:valid|single|raw|plain) )?" + _T
                   + r" (?:object|array|block|document|list|string|line|only|format|response|answer|output|result)\b", re.I)
_EN_C = re.compile(r"\b(?:your|the final|the whole) (?:(?:final|whole|full|entire|last) )?(?:answer|response|reply|output)\b[^.?!\n]{0,40}?"
                   r"\b(?:must|should|needs? to|has to|shall|will be|be|in|as|with|ends?|ending)\b[^.?!\n]{0,30}?" + _T, re.I)
_EN_E = re.compile(r"^(?:(?:please|then|and) )?(?:answer|respond|reply|return|output|give|provide|write|print|produce|end|finish|conclude) (?:me )?(?:with )?(?:(?:only|just|this|the following|exactly) )*"
                   + _T + r"(?= ?(?:$|[.:,;{]|with\b|like\b|in this\b|containing\b))|\bI (?:need|want|would like) [^.?!\n]{0,40}?\b(?:in|as) " + _T
                   + r"|\b(?:output|answer|response|reply) format ?(?:[:=]|is) ?" + _T + r"|(?:출력|답변?|응답) ?(?:형식|형태|포맷|양식)(?:은|는)? ?[:=]? ?" + _T, re.I)
_EN_D = re.compile(r"\b(?:only|just) " + _T + r"|" + _T + r" only\b", re.I)


def mentions(question: Optional[str]) -> bool:
    """Whether the question holds the word JSON at all: what the notes for an object that does not parse and the closing object's
    place read (a question that names it and was answered with an object is held to that object)."""
    return bool(question) and _WORD.search(question) is not None


def _negated(window: str, m: "re.Match[str]") -> bool:
    """Whether the JSON of the match is the one the clause does not want ("not JSON", "JSON 말고")."""
    word = _TOKEN.search(m.group(0))
    at = m.start() + (word.start() if word else 0)
    return bool(_NOT_BEFORE.search(window[max(0, at - 40):at]) or _NOT_AFTER.match(window, at + 4))


def asked(question: Optional[str]) -> bool:
    """Whether the question asks for its answer in JSON, which the note for an answer that ends with none says: JSON as the form of
    what is written, asked of the model, in Korean or English ("JSON으로 답해줘", "answer in JSON", "end your answer with a JSON
    object", "JSON only", an array the same way). Not a question about JSON ("JSON 파싱 오류", "invalid JSON"), not a name or code
    (nightly-report-json, JSON.parse(x), `x`), not a refusal ("JSON 말고", "not JSON"), not one that fails or errs in its words. A
    question that is unclear is not a request. Reads at most _MAX_CHARS of the question, with runs of white space made one."""
    if not question or _WORD.search(question) is None:
        return False
    text = re.sub(r"([^\w\s])\1{3,}", r"\1\1\1", re.sub(r"[ \t\r\f\v]+", " ", question[:_MAX_CHARS * 4]))[:_MAX_CHARS]
    text = _CODE.sub(" ", text)
    seen = 0
    for clause in _SPLIT.split(text):
        clause = clause.strip()[:_CLAUSE_CHARS]
        found = list(_TOKEN.finditer(clause))
        if not found or _GUARD.search(clause):
            continue
        seen += len(found)
        if seen > _MAX_TOKENS:
            return False
        for token in found:
            window = clause[max(0, token.start() - _WINDOW):token.end() + _WINDOW]
            for pattern in (_KO, _EN_A, _EN_B, _EN_C, _EN_E):
                if any(not _negated(window, m) for m in pattern.finditer(window)):
                    return True
            if not clause.endswith("?") and any(not _negated(window, m) for m in _EN_D.finditer(window)):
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
            if isinstance(value, list) and value and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in value):
                continue  # numbers alone ("see [1]", "see [1, 2]") are references, no answer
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
