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
# A clause that is about JSON failing, or that cannot or does not do something, is not a request: the form of an answer is not what
# it is about. (A question word such as 왜 or why is not: a request is mostly a question.)
_HARD = re.compile(r"안\s?돼|안\s?되|않|못|파싱|\b(?:cannot|can't|doesn't|does not|didn't|parse|parsing)\b", re.I)
# A failure word is held against the JSON only where it is about it: after it in the clause, right before it ("invalid JSON", "JSON 오류"),
# or before it with a word that makes what follows conditional or a reason between them ("errors when I answer in JSON"). A failure
# that only the subject of the request has ("배치 실패 원인을 JSON으로") is not.
_FAIL = re.compile(r"오류|에러|실패|깨[져진지]|죽|\b(?:fails?|failed|failing|failure|errors?|invalid|broken|malformed|exception)\b", re.I)
_IF_EN = re.compile(r"\b(?:when|whenever|if|while|because|since|after|once|unless|until|whether|every time|as soon as)\b", re.I)
_IF_KO = re.compile(r"(?:으?면|때|는데|인데|니까|다가|라면)$")
_FILLER = {"a", "an", "the", "in", "of", "from", "with", "on", "for", "about", "as", "to", "this", "that", "some", "any"}
_NOT_BEFORE = re.compile(r"(?:\bnot|\bno|\bnon|\bwithout|\binstead of|\brather than|\bdon't|\bdo not|\bnever)[ -](?:\w+[ -]){0,2}$", re.I)
_NOT_AFTER = re.compile(r" ?(?:말고|빼고|제외|아닌|아니라|아니고|없이|싫|필요 ?없|원하지 ?않)")
# Korean: JSON with the particle that makes it the form of what is written (a form word first, or 으로 / 로 / 만), then, a few
# characters on, a word that asks ("줘", "부탁", "알려"); not "JSON으로 된 로그", not a thing done to JSON (저장, 남기, 파싱)
_KO_REQ = (r"(?:(?:줘|주세요|주십시오|주시|주라|달라|부탁|바랍|바래|하라|하세요|하시오|해라|적어|써 ?주|알려|말해|보여|붙여|내놔|(?<!응)답해(?!야)|작성해(?!야)|끝내|마무리)"
           r"(?! ?주[는던]|[는던]))")
_KO_FORMS = r"(?:객체|오브젝트|배열|리스트|블록|블럭|형식|형태|포맷|양식|한 ?줄)"
_KO_NOT_OF = r"(?! ?(?:된|쓰인|작성된|저장된|이루어진|들어|남기|남긴|저장|기록|로깅|찍|변환|방법))"
_KO = re.compile(_T + r"(?: ?" + _KO_FORMS + r"?(?: ?(?:하나|한 ?개))? ?(?:으로(?:만)?|로(?:만)?(?![가-힣])|만(?![가-힣]))|(?: ?" + _KO_FORMS + r"(?: ?(?:하나|한 ?개))?) ?(?:을|를|도)|(?: ?으로(?:만)?| ?로(?:만)?(?![가-힣])| ?만(?![가-힣])))" + _KO_NOT_OF
                 + r"(?P<gap>[^.?!\n]{0,10}?)(?P<req>" + _KO_REQ + r")", re.I)
# English: a verb that starts the clause (or follows "please", "and", ...) naming JSON as the form of what it writes; the answer
# as the subject ("Your final answer must be a single JSON object"); JSON only
_EN_LEAD = r"(?P<lead>^|[.,;:!?] ?|\b(?:please|pls|then|also|and|kindly|now|just|can you|could you|would you|will you) )"
_EN_VERB = (r"(?:answer|respond|reply|return|output|give|provide|format|write|print|present|produce|send|show|end|finish|conclude|"
            r"append|add|include|put|hand back|wrap|summari[sz]e|report|express|render)")
_EN_A = re.compile(_EN_LEAD + r"(?:me )?" + _EN_VERB + r"\b(?:(?!\b(?:that|which|who|whose|where|started|began|to)\b)[^.?!\n]){0,60}?\b(?:in|as|with|into|using|via) (?:(?:a|an|the|valid|strict|raw|plain|"
                   r"single|one|pure|only) ){0,3}" + _T, re.I)
# the answer as what is given, named by a pronoun: "give me that as JSON", "give it to me in JSON"
_EN_F = re.compile(_EN_LEAD + r"(?:me )?" + _EN_VERB + r" (?:me )?(?:it|that|this|them|these|those|everything|all of it|the (?:result|answer|output|report|summary))"
                   r"(?: to me)? (?:in|as|into|using|via|with) (?:(?:a|an|the|valid|strict|raw|plain|single|one|pure|only) ){0,3}" + _T, re.I)
_EN_B = re.compile(_EN_LEAD + r"(?:me )?" + _EN_VERB + r"\b[^.?!\n]{0,40}?\b(?:a|an|one|the|single|valid) (?:(?:valid|single|raw|plain) )?" + _T
                   + r" (?:object|array|block|document|list|string|line|only|format|response|answer|output|result)\b", re.I)
# A clause that opens with its own subject has no imperative: a verb after "and" or a comma goes on that subject's ("The pods restart and
# respond with JSON"), unless a word of asking leads it ("please", "can you", the start of the clause).
_SUBJECT = re.compile(r"^(?:the|a|an|our|my|their|its|these|those|this|that|we|they|it|there|each|every|some|all|both|most|many|any|which|who)\b", re.I)
_PLAIN_LEAD = {"", "and", "then", "also", "now", "just"}
# Korean: a word before the verb that asks, or the word after a connecting verb, that ends as a verb that describes a noun ("쓴", "둔",
# "준", "하는", "하던") makes the JSON the form of that noun, not of the answer ("JSON으로 쓴 설정 파일을 알려줘")
_KO_CONNECTING = re.compile(r"[어여려]$")


_KO_DESCRIBING = {"쓴", "둔", "준", "낸", "만든", "보낸", "남긴", "올린", "담긴", "담은", "나온", "찍힌", "쓰인", "이루어진"}  # a noun that ends in ㄴ ("원인", "진단") is no such word


# a noun of an action + "한" ("응답한", "출력한") or the past form of a verb ("받은", "읽은") describes a noun; an adjective ("정확한", "짧은") does not
_KO_ACTION = ("응답", "출력", "요청", "반환", "전송", "발송", "수신", "송신", "생성", "기록", "호출", "실행", "처리", "저장", "작성", "변환", "제공", "리턴", "로깅")
_KO_PAST = ("받은", "얻은", "읽은", "넣은", "모은", "묶은", "뽑은", "찍은", "닫은", "푼", "던진", "가져온", "불러온")


def _describing(word: str) -> bool:
    if word.endswith("한") and word[:-1].endswith(_KO_ACTION):
        return True
    return word.endswith(("는", "던", "된") + _KO_PAST) or word in _KO_DESCRIBING


_EN_C = re.compile(r"\b(?:your|the final|the whole) (?:(?:final|whole|full|entire|last) )?(?:answer|response|reply|output)\b[^.?!\n]{0,40}?"
                   r"\b(?:must|should|needs? to|has to|shall|will be|be|in|as|with|ends?|ending)\b[^.?!\n]{0,30}?" + _T, re.I)
_EN_E = re.compile(r"^(?:(?:please|then|and) )?(?:answer|respond|reply|return|output|give|provide|write|print|produce|end|finish|conclude) (?:me )?(?:with )?(?:(?:only|just|this|the following|exactly) )*"
                   + _T + r"(?= ?(?:$|[.:,;{]|with\b|like\b|in this\b|containing\b))|\bI (?:need|want|would like) [^.?!\n]{0,40}?\b(?:in|as) " + _T
                   + r"|\b(?:output|answer|response|reply) format ?(?:[:=]|is) ?" + _T + r"|(?:출력|답변?|응답) ?(?:형식|형태|포맷|양식)(?:은|는)? ?[:=]? ?" + _T, re.I)
_EN_D = re.compile(r"\b(?:only|just) " + _T + r"|" + _T + r" only\b", re.I)


def _blamed(clause: str, token: "re.Match[str]") -> bool:
    """Whether a failure word of the clause is about the JSON of the token (see _FAIL)."""
    for fail in _FAIL.finditer(clause):
        if fail.start() >= token.end():
            return True
        between = clause[fail.end():token.start()]
        words = [w for w in between.split() if w.lower().strip(",") not in _FILLER]
        if not words or _IF_EN.search(between) or any(_IF_KO.search(w) for w in between.split()):
            return True
    return False


def _ko_describes(clause: str, m: "re.Match[str]") -> bool:
    """Whether a Korean match has the JSON describe a noun (see _describing) instead of the form of what is asked."""
    if any(_describing(w) for w in m.group("gap").split()):
        return True
    if _KO_CONNECTING.search(m.group("req")):
        follow = re.match(r"\s*([가-힣]+)", clause[m.end():])
        return bool(follow) and _describing(follow.group(1))
    return False


def _en_led(clause: str, m: "re.Match[str]") -> bool:
    """Whether the match is led by a plain "and" or comma, in a clause that begins with a subject (see _SUBJECT)."""
    lead = m.group("lead")
    word = lead.strip(" .,;:!?").lower()
    plain = word in _PLAIN_LEAD if word else lead != ""  # a bare comma or dot leads as plainly as "and"
    if not plain or _SUBJECT.match(clause) is None:
        return False
    # with "is", "was", "has" or "got" before it, or "me" in it, the clause holds its subject's state and then asks ("The checkout is slow, answer in JSON")
    return re.search(r"\b(?:is|was|has|got)\b", m.string[:m.start()], re.I) is None and re.search(r"\bme\b", m.group(0), re.I) is None


_EN_NOUN_AFTER = re.compile(r" ?(?:body|bodies|encoding|logs?|config)\b", re.I)
_EN_FORM_AFTER = re.compile(r" ?(?:output|mode)\b", re.I)
_EN_OTHER_SUBJECT = re.compile(r"\b(?:the|a|an|my|our|its|their|this|that)\s+\w+\s+(?:writes|returns|emits|sends|produces|outputs|prints|generates|stores|saves|serves|responds|replies)\b"
                               r"(?P<mid>(?:\s+[^\s.?!]+){0,6}?)\s+(?:in|as|with|into|using|via)\s+(?:(?:a|an|the|valid|raw)\s+){0,2}json$", re.I)
_EN_CLAUSE_WORD = {"why", "how", "what", "when", "where", "whether", "if", "that", "because", "and", "but", "so", "while", "which", "who"}
# a word that joins or opens a clause: after the noun, the other subject's clause is over, and a verb that follows it is the one asked
_EN_CLAUSE_JOIN = {"and", "then", "or", "but", "also", "so", "plus", "while", "because", "if", "when", "whether", "which", "who", "why", "how", "what", "where"}
# words that put more than one noun phrase, or a clause, into the object of a verb ("the cause of the outage", "what happened", "the cause and the fix")
_EN_FUNCTION = _EN_CLAUSE_JOIN | {"of", "for", "in", "on", "at", "from", "during", "about", "per", "over", "by", "between", "after", "before", "than", "to", "with", "as", "into", "via", "using", "under", "through", "across"}
_EN_TAIL = re.compile(r"\b(?:in|as|with|into|using|via)\s+(?:(?:a|an|the|valid|strict|raw|plain|single|one|pure|only)\s+){0,3}json$", re.I)
_EN_PRONOUN = {"me", "to", "it", "that", "this", "them", "these", "those", "everything", "all", "of", "the", "a", "an", "your"}
# plural nouns that are the answer itself (a plural object is otherwise read as a list of things: "Show failed requests in JSON mode")
_EN_ANSWER_NOUN = {"answers", "replies", "results", "causes", "reasons", "summaries", "findings", "explanations", "verdicts", "conclusions", "reports", "diagnoses", "analyses", "assessments"}
_EN_ANSWER_SUFFIX = ("tions", "sions", "ings")


def _en_object(m: "re.Match[str]") -> list:
    """The words between the verb of the match and the "in JSON" that follows them."""
    verb = re.search(r"\b" + _EN_VERB + r"\b", m.group(0), re.I)
    rest = _EN_TAIL.sub("", m.group(0)[verb.end():]) if verb else ""
    return [w.lower() for w in re.findall(r"[\w'-]+", rest)]


def _en_listed(words: list) -> bool:
    """Whether the object words are one plain noun phrase that ends in a plural noun that is no answer, with at most a participle after it
    ("failed requests", "the exporters running"): any word that joins, opens a clause or takes another noun ("of", "and", "what") makes it a request."""
    if not words or any(w in _EN_FUNCTION for w in words):
        return False
    words = [w for w in words if w not in _EN_PRONOUN]
    if words and words[-1].endswith(("ed", "ing")) and len(words) > 1:
        words = words[:-1]
    if not words:
        return False
    head = words[-1]
    plural = len(head) > 3 and head.endswith("s") and not head.endswith(("ss", "us", "is"))
    return plural and head not in _EN_ANSWER_NOUN and not head.endswith(_EN_ANSWER_SUFFIX)


def _en_other_subject(m: "re.Match[str]") -> bool:
    """Whether the match holds what another subject writes ("the errors the app prints on startup in JSON"): its subject follows a noun
    phrase with no clause word or "of" in it ("print why the gateway returns 502 as JSON", "the number of bytes the service sends in JSON" ask),
    and no word that joins a clause or asks stands between its verb and the JSON ("... writes and answer in JSON" asks)."""
    text = m.group(0)
    for found in _EN_OTHER_SUBJECT.finditer(text):
        before = [w.lower() for w in re.findall(r"[\w'-]+", text[:found.start()])]
        if not before or before[-1] in _EN_CLAUSE_WORD or any(w in _EN_CLAUSE_JOIN or w == "of" for w in before[1:]):
            continue
        mid = found.group("mid").split()
        if any(w.endswith((",", ";")) or w.lower().strip(",;") in _EN_CLAUSE_JOIN or re.fullmatch(_EN_VERB, w.lower().strip(",;")) for w in mid):
            continue
        return True
    return False


def _en_describes(m: "re.Match[str]") -> bool:
    """Whether the JSON of the match is the form of another thing: a noun it is the body or config of, unless the verb is one of answering,
    the output or mode of a plain list of plural things ("Show failed requests with JSON output"; "Give me the cause of the outage in JSON
    output" asks), or what another subject writes ("Show failed requests with a JSON body", "Give me the errors the app writes in JSON")."""
    answering = re.search(r"\b(?:answer|respond|reply)\b", m.group(0), re.I) is not None
    noun = _EN_NOUN_AFTER.match(m.string, m.end()) is not None and not answering
    if not noun and not answering and _EN_FORM_AFTER.match(m.string, m.end()) is not None:
        noun = _en_listed(_en_object(m))
    return noun or _en_other_subject(m)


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
    """Whether the question is recognized as asking for its answer in JSON, which the note for an answer that ends with none says: the
    word JSON with words that set the form of an answer, in Korean or English ("JSON으로 답해줘", "answer in JSON", "end your answer
    with a JSON object", "JSON only", an array the same way). Not a question about JSON ("JSON 파싱 오류", "invalid JSON"), a name or
    code (nightly-report-json, JSON.parse(x), `x`), a refusal ("JSON 말고", "not JSON"), nor a clause where the JSON fails or errs in
    its words or a thing is only described in JSON. It goes by words, so a request worded another way is missed, and a question that
    is unclear is not a request. Reads at most _MAX_CHARS of the question, with runs of white space made one."""
    if not question or _WORD.search(question) is None:
        return False
    text = re.sub(r"([^\w\s])\1{3,}", r"\1\1\1", re.sub(r"[ \t\r\f\v]+", " ", question[:_MAX_CHARS * 4]))[:_MAX_CHARS]
    text = _CODE.sub(" ", text)
    seen = 0
    for clause in _SPLIT.split(text):
        clause = clause.strip()[:_CLAUSE_CHARS]
        found = list(_TOKEN.finditer(clause))
        if not found or _HARD.search(clause):
            continue
        seen += len(found)
        if seen > _MAX_TOKENS:
            return False
        for token in found:
            if _blamed(clause, token):
                continue
            window = clause[max(0, token.start() - _WINDOW):token.end() + _WINDOW]
            for pattern in (_KO, _EN_A, _EN_B, _EN_F, _EN_C, _EN_E):
                for m in pattern.finditer(window):
                    if _negated(window, m):
                        continue
                    if pattern is _KO and _ko_describes(window, m):
                        continue
                    if pattern in (_EN_A, _EN_B, _EN_F) and _en_led(clause, m):
                        continue
                    if pattern in (_EN_A, _EN_F) and _en_describes(m):
                        continue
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
