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
    """A last s alone comes off down to three letters (pods, keys); any other ending stays where fewer than four would be
    left."""
    stem = _singular_stem(word)
    last_s = len(word) == len(stem) + 1 and word.endswith(("s", "S"))
    return stem if len(stem) >= 4 or (len(stem) == 3 and last_s) else word


def _singular_stem(word: str) -> str:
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
    return _shared_words(_parts(written), _parts(have)) + _shared_start(written, have)


def _shared_words(mine: List[str], theirs: List[str]) -> int:
    return sum(1000 for p in mine if p in theirs)


def _shared_start(written: str, have: str) -> int:
    a, b = written.lower().encode(), have.lower().encode()
    n = 0
    while n < len(a) and n < len(b) and a[n] == b[n]:
        n += 1
    return n


_DRESS = ("k8s", "kubernetes", "name")  # words that only dress a label up


def _label_parts(written: str, have: str) -> tuple:
    """The words of two label names that tell one label from another; all of them when the written name has no other."""
    mine, theirs = _parts(written), _parts(have)
    if any(p not in _DRESS for p in mine):
        mine, theirs = [p for p in mine if p not in _DRESS], [p for p in theirs if p not in _DRESS]
    return mine, theirs


def _one_slip(written: str, have: str) -> bool:
    """One letter added or left out, or two neighbours swapped, in a name of four letters or more; one letter changed
    counts from six letters on."""
    a, b = written.lower(), have.lower()
    if len(a) < 4 or a == b:
        return False
    while a and b and a[0] == b[0]:
        a, b = a[1:], b[1:]
    while a and b and a[-1] == b[-1]:
        a, b = a[:-1], b[:-1]
    if len(a) == 1 and len(b) == 1:
        return len(written) >= 6
    if len(a) + len(b) == 1:
        return True
    return len(a) == 2 and len(b) == 2 and a == b[::-1]


def closest_label(written: str, names: Sequence[str]) -> Optional[str]:
    """The label name a written one means (closestLabels and labelRelated), None when none shares a word with it or is one
    slip from it. A word the writer did not write counts against a name; equal names keep the store's order."""
    def score(have: str) -> int:
        mine, theirs = _label_parts(written, have)
        return (_shared_words(mine, theirs) + _shared_start(written, have) - 100 * sum(p not in mine for p in theirs)
                + (100000 if _one_slip(written, have) else 0))

    near = max(names, key=score, default=None)
    if near is None or not (_one_slip(written, near) or _shared_words(*_label_parts(written, near))):
        return None
    return near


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
