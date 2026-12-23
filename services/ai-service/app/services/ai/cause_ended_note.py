"""ai.causeEndedNote (AI_CAUSE_ENDED_NOTE, chart ai.causeEndedNote, off by default; it needs ai.causeNoNote, which gives no note
before an answer): the one note that stays. A draft whose main cause shows in the answer's calls only as ended is given
back once, with the server's own words, before it is kept.

What the calls mark: the rows of issues and anomaly_rank say `background: stopped` and `ended_because` (gone, superseded,
scaled_to_zero) of an object that no longer fails, and the event rows of timeline say `ended_because` of a Pod or a ReplicaSet
that is gone or replaced. A cause is marked ended when at least one row of it, of one of its pods or of one of its
ReplicaSets carries that mark and no unmarked row of the three tools shows it failing now (an issue or anomaly row of
warning, critical or anomalous, an event row of a Pod or a ReplicaSet). Nothing is read for it and no result is changed.

The main cause is the rca block's, else the chat's main hypothesis, else the object a closing JSON object names under a key
with "cause" in it (the JSON object that ends the answer, under its first such key), else the object the text states as the
cause (cause_verify.stated). A row is of the cause when its object is the cause or its ReplicaSet or pod by how those names are
made (the name, a dash and a hash, an ordinal or five letters), not any name that starts with it. An event row of a Pod or a
ReplicaSet with no mark means the object is still there, which is read as failing now (the safe side). The note asks to check
whether it fails now and keep the answer with that call, or to name what fails now, or to say why an ended failure is the
cause. At most one note, and only when a note can still come (cause_mode.Turn.note_before_answer); it goes to AI Chat and to
alert investigations, and the note switches that shape a note's text (causeNoteKeepDraft, causeNoteKeepsForm,
causeNoteDraftAtLimit, causeNoteTurns) apply to it.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional, Sequence

from app.services import switch
from app.services.ai import cause_verify as cv
from app.services.investigation import rca

CHECK = "cause_marked_ended"
_TOOLS = frozenset(("issues", "anomaly_rank", "timeline"))
# An event row carries the mark only for these kinds (k8s-service timeline_ended.go).
_EVENT_KINDS = frozenset(("pod", "replicaset"))
_REASONS = ("gone", "superseded", "scaled_to_zero")
_TRIES = 40  # the "{" of the text that are tried from its end for the closing object


def on() -> bool:
    """AI_CAUSE_ENDED_NOTE with ai.causeNoNote and the cause mode, read with the one switch rule, at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_ENDED_NOTE") and cause_mode.no_note_on()


def first_on() -> bool:
    """AI_CAUSE_ENDED_FIRST (chart ai.causeEndedFirst, off by default) while the ended note is on, at each use: the ended check
    runs before the conditions that give no note (too few model calls, no tool offered, the last calls failed), so the record's
    gate names an ended main cause only when one was found, and on a Claude subscription the first run leaves the model calls
    its note takes (noise_guard.reserve)."""
    return switch.env_on("AI_CAUSE_ENDED_FIRST") and on()


def said_on() -> bool:
    """AI_CAUSE_ENDED_SAID (chart ai.causeEndedSaid, off by default) while the ended note is on, at each use: a draft whose sentence
    on the main cause already says it ended gets no ended note (said_ended)."""
    return switch.env_on("AI_CAUSE_ENDED_SAID") and on()


_SENTENCE = re.compile(r"(?<=[.!?\u3002])\s+|\n+")
_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
# One fixed list of words that say a failure is over, and of words that make a sentence say it is not (a negation, a
# progress or a need): no object, log text or outcome of any question is in them. "stopped" before an -ing word ("stopped
# responding") is a failure going on, not one over.
_ENDED_WORDS = re.compile(
    r"\b(?:ended|stopped(?!\s+\w+ing\b)|rolled back|reverted|recovered|resolved|is over|healthy now)\b|끝났|롤백|되돌|회복|복구", re.I)
_NOT_ENDED = re.compile(
    r"\b(?:not|never|no longer|cannot|can't|could not|couldn't|unable|yet|still|fails?|failing|failed|need(?:s|ed)?|must|should|"
    r"without|nor|neither)\b|n't\b|않|못|아직|필요|해야|안\s|지\s*않|없", re.I)


def _prose(text: str) -> str:
    """`text` without the JSON object that ends it (its values are labels the question lists, not the draft's own words)."""
    decoder = json.JSONDecoder()
    at, tries = len(text), 0
    while tries < _TRIES:
        at = text.rfind("{", 0, at)
        if at < 0:
            return text
        tries += 1
        try:
            _value, end = decoder.raw_decode(text, at)
        except ValueError:
            continue
        if not text[end:].strip(" \t\r\n`"):
            return text[:at]
    return text


def said_ended(text: str, cause: tuple) -> bool:
    """Whether a sentence of the prose of `text` (its ending JSON object left out) that names the main cause `cause` (kind,
    namespace, name) - its name, or a ReplicaSet or pod of it by how those names are made - says it is over: a word of
    _ENDED_WORDS in it and none of _NOT_ENDED."""
    kind, _ns, name = cause
    if not text or not name:
        return False
    for sentence in _SENTENCE.split(_prose(text)):
        if not _ENDED_WORDS.search(sentence) or _NOT_ENDED.search(sentence):
            continue
        for token in _TOKEN.findall(sentence):
            token = token.rstrip(".-_")
            if token == name or _owned(token, name, kind or "any"):
                return True
    return False


def closing_ref(text: str) -> Optional[cv.Ref]:
    """The object the JSON object that ends `text` (what follows it is white space or a closing fence) names under its first
    key with "cause" in it ("Kind/namespace/name"), else None; an object quoted earlier in the text is not read."""
    decoder = json.JSONDecoder()
    at, tries = len(text), 0
    while tries < _TRIES:
        at = text.rfind("{", 0, at)
        if at < 0:
            return None
        tries += 1
        try:
            value, end = decoder.raw_decode(text, at)
        except ValueError:
            continue
        if not isinstance(value, dict) or text[end:].strip(" \t\r\n`"):
            continue
        for key in value:
            if "cause" in str(key).lower() and isinstance(value[key], str):
                ref = cv.parse_ref(value[key])
                if ref.kind and ref.name:
                    return ref
        return None
    return None


def main_cause(answer: str, calls: Sequence[cv.Call], ledger_main: Optional[dict] = None) -> Optional[cv.Ref]:
    """The answer's main cause: the rca block's, the chat's main hypothesis, the closing object's, the text's."""
    report, block, status = rca.split(answer or "")
    given = cv._main_of(block if status == "ok" else None)
    if given is None and isinstance(ledger_main, dict):
        given = ledger_main
    if given is not None:
        ref = cv.parse_ref(given.get("resource"))
        if ref.name:
            return ref
    closing = closing_ref(answer or "")
    if closing is not None:
        return closing
    ref = cv.stated(report, cv.known_names(calls)).main
    return ref if ref is not None and ref.name else None


def _row_ref(d: dict, call: cv.Call) -> Optional[cv.Ref]:
    ref = cv._ref_of(d, call.ns())
    if ref is not None:
        return ref
    obj = d.get("involved_object")
    if isinstance(obj, dict) and cv._is_name(obj.get("name")) and cv.kind_of(obj.get("kind")):
        ns = obj.get("namespace")
        return cv.Ref(cv.kind_of(obj["kind"]), ns if cv._is_name(ns) else call.ns(), obj["name"])
    return None


# What follows a workload's name in the name of its ReplicaSet (the template hash), of its pod (that and five letters, a
# StatefulSet's ordinal, a DaemonSet's or Job's five letters, a CronJob's Job's number). The hash and the five letters are made
# of Kubernetes' safe alphabet (no vowel, no 0, 1 or 3), so a name with a word in it ("migrate") is no ReplicaSet or pod of an
# object whose name it starts with.
_SAFE = "[bcdfghjklmnpqrstvwxz2456789]"
_HASH = re.compile(rf"{_SAFE}{{6,10}}(?:-{_SAFE}{{5}})?")
_FIVE = re.compile(rf"{_SAFE}{{5}}")
_ORDINAL = re.compile(r"\d+")
_CRON = re.compile(rf"\d{{6,10}}(?:-{_SAFE}{{5}})?")


def _owned(name: str, owner: str, kind: str) -> bool:
    """Whether `name` is `owner`'s ReplicaSet or pod by how such names are made, not any name that starts with it."""
    if not name.startswith(owner + "-"):
        return False
    rest = name[len(owner) + 1:]
    if kind == "statefulset":
        return bool(_ORDINAL.fullmatch(rest))
    if kind == "replicaset":
        return bool(_FIVE.fullmatch(rest))
    if kind in ("daemonset", "job"):
        return bool(_FIVE.fullmatch(rest) or _HASH.fullmatch(rest))
    if kind == "cronjob":
        return bool(_FIVE.fullmatch(rest) or _HASH.fullmatch(rest) or _CRON.fullmatch(rest))
    if kind == "any":
        return bool(_ORDINAL.fullmatch(rest) or _FIVE.fullmatch(rest) or _HASH.fullmatch(rest) or _CRON.fullmatch(rest))
    return bool(_HASH.fullmatch(rest))


def _related(ref: cv.Ref, cause: cv.Ref) -> bool:
    """Whether a row's object is the cause, one of its pods or ReplicaSets, or (for a pod or ReplicaSet cause) its owner."""
    if cause.namespace and ref.namespace and cause.namespace != ref.namespace:
        return False
    if ref.name == cause.name:
        return True
    # a pod or ReplicaSet of it: a row of another kind with such a name is not
    below = ref.kind in ("pod", "replicaset", "") and _owned(ref.name, cause.name, cause.kind)
    # a pod or ReplicaSet cause: its owner, judged by the owner row's kind (no kind: any way owned names are made)
    above = cause.kind in ("pod", "replicaset") and (not ref.kind or ref.kind in cv._OWNERS) and \
        _owned(cause.name, ref.name, ref.kind or "any")
    if cause.kind in cv._OWNERS or not cause.kind:  # a ReplicaSet is both: it has pods and a Deployment
        return below or above if cause.kind == "replicaset" else below
    return above


def _ended(d: dict) -> bool:
    return bool(d.get("ended_because")) or d.get("background") == "stopped"


def _failing_row(d: dict, ref: cv.Ref) -> bool:
    if "involved_object" in d:
        return ref.kind in _EVENT_KINDS
    return d.get("severity") in ("warning", "critical") or d.get("verdict") == "anomalous"


def find(answer: str, calls: Sequence[cv.Call], ledger_main: Optional[dict] = None) -> Optional[cv.Found]:
    """The finding when the main cause is marked ended by the calls and no row of them shows it failing now, else None."""
    cause = main_cause(answer, calls, ledger_main)
    if cause is None or not cause.name:
        return None
    ended: dict[int, Any] = {}
    reasons: list[str] = []
    for c in calls:
        if not c.ok or c.tool not in _TOOLS:
            continue
        for d in c.objects():
            ref = _row_ref(d, c)
            if ref is None or not _related(ref, cause):
                continue
            if _ended(d):
                ended.setdefault(c.number, c)
                why = d.get("ended_because")
                if why in _REASONS and why not in reasons:
                    reasons.append(why)
            elif _failing_row(d, ref):
                return None
    if not ended:
        return None
    shown = list(ended.values())[:cv.MAX_NAMED]
    marks = f"ended_because {', '.join(reasons)}" if reasons else "background stopped"
    line = (f"- Ended: {cause.said()} shows in {', '.join(c.said() for c in shown)} only as ended ({marks}): what those rows "
            "say of it has ended, and none of them shows it failing now. Check with the tools whether it fails now: if it "
            "does, name that call and keep your answer; if not, name what fails now, or say in one short line why an ended "
            "failure is the cause of what was asked.")
    return cv.Found(CHECK, line, [(cause.kind, cause.namespace, cause.name)])
