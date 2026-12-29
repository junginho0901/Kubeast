"""The tool-server's words about metric names and label values, for the dashboard draft: a word without the ending that
tells one from many (eitherNumber), and which value of an empty query is not one of its label's (empty_why_values.go).
tests/fixtures/store_words_cases.json holds the two languages to the same answers."""
from __future__ import annotations

import re
import unicodedata
from typing import List, Optional, Sequence

from app.services.ai import plain_names

VALUES_ALL = 8  # a label with no more values than this is listed whole
VALUES_NEAR = 5  # of a longer one, the values closest to what was written
VALUE_LENGTH = 80
_LITERALS = re.compile(r"[\w.:/@+=-]+(?:\|[\w.:/@+=-]+)*")


def either_number(word: str) -> str:
    lower = word.lower()
    if len(word) <= 3 or len(lower) != len(word):
        return word
    if len(word) > 4 and lower.endswith("ies"):
        return word[:-3]
    if lower.endswith(("sses", "uses", "xes", "ches", "shes")):
        return word[:-2]
    if lower.endswith(("ss", "us", "is")):
        return word
    if lower.endswith("s") or (lower.endswith("y") and lower[-2] not in "aeiou"):
        return word[:-1]
    return word


def _parts(text: str) -> List[str]:
    return "".join(c if unicodedata.category(c)[0] == "L" or unicodedata.category(c) == "Nd" else " " for c in text.lower()).split()


def _closeness(written: str, have: str) -> int:
    theirs = _parts(have)
    score = sum(1000 for p in _parts(written) if p in theirs)
    a, b = written.lower(), have.lower()
    n = 0
    while n < len(a) and n < len(b) and a[n] == b[n]:
        n += 1
    return score + n


def _plain(value: str) -> bool:
    # written like a name, with no "//" (an address is none) and nothing that shows as nothing: plain_names' rule
    return bool(value) and "//" not in value and all(
        c in "_.:/@+=-" or (unicodedata.category(c)[0] in "LMN" and c not in plain_names.INVISIBLE) for c in value)


def values_said(written: str, values: Sequence[str], cut: bool) -> str:
    """The values of a label as a sentence's end: all of a short list, else those closest to written, with how many."""
    count = f"more than {len(values)}" if cut else str(len(values))
    show = sorted(values, key=lambda v: -_closeness(written, v)) if len(values) > VALUES_ALL else list(values)
    shown: List[str] = []
    hidden = 0
    for v in show:
        if len(values) > VALUES_ALL and len(shown) == VALUES_NEAR:
            break
        if len(v.encode()) > VALUE_LENGTH or not _plain(v):
            hidden += 1
            continue
        shown.append(v)
    said = f"{count} values"
    if len(shown) < len(values) or cut:
        said += f", {len(shown)} shown"
    if hidden:
        said += f" ({hidden} left out, not written like a name)"
    return f"{said}: {', '.join(shown)}"


def holds(op: str, value: str, values: Sequence[str]) -> Optional[bool]:
    """Whether the matcher matches one of the values; None where that is not told here (a pattern beyond a list of
    literals, which tool-server reads with a linear-time engine)."""
    if op == "=":
        return value in values
    if not _LITERALS.fullmatch(value) or "." in value:
        return None
    return any(part in values for part in value.split("|"))


def wrong_value(label: str, op: str, value: str, values: Sequence[str], cut: bool) -> str:
    """The sentence of one matcher that matches none of the values read of its label; "" when one does or it is not told."""
    if holds(op, value, values) is not False:
        return ""
    clipped = value if len(value) <= VALUE_LENGTH else value[:VALUE_LENGTH] + "…"
    written = f'{label}{op}"{clipped}"'
    if cut:
        return f" {written} is not among the values read of {label}, which may hold it: {values_said(value, values, cut)}."
    return f" {written} matches no value of {label}: {values_said(value, values, cut)}."
