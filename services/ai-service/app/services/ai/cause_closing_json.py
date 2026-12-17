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


def asked(question: Optional[str]) -> bool:
    """Whether the question names JSON."""
    return bool(question) and _WORD.search(question) is not None


def state(text: Optional[str]) -> tuple[str, str]:
    """("ok", "") when `text`, its hypotheses block left out, ends with one JSON object that parses (what follows it is white
    space or a closing fence), ("broken", where) when it ends with a closing brace but no object that ends it parses (where: the
    parser's own words about the last brace that was tried), ("missing", "") otherwise."""
    rest = _BLOCK.sub("", text or "").rstrip()
    rest = rest.rstrip("`").rstrip()
    if not rest.endswith("}"):
        return "missing", ""
    decoder = json.JSONDecoder()
    at, tries, where = len(rest), 0, ""
    while tries < _TRIES:
        at = rest.rfind("{", 0, at)
        if at < 0:
            break
        tries += 1
        try:
            value, end = decoder.raw_decode(rest, at)
        except ValueError as e:
            where = f"{e.msg} at character {e.pos - at}" if isinstance(e, json.JSONDecodeError) else ""
            continue
        if isinstance(value, dict) and not rest[end:].strip():
            return "ok", ""
    return "broken", where


LINES = {
    "broken": ("- Closing JSON: the object that ends your answer does not parse{where}. Write the answer again, ending with one "
               "JSON object that parses: a double quote or a backslash inside one of its strings is escaped, and a line copied from "
               "a result keeps its words."),
    "missing": ("- Closing JSON: your answer does not end with the JSON object the question asks for. Write the answer again, "
                "ending with that one JSON object."),
}


def line(kind: str, where: str = "") -> str:
    """The note's line for a state `broken` or `missing`."""
    return LINES[kind].format(where=f" ({where})" if where else "")
