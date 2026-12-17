"""ai.causeEndedNote (AI_CAUSE_ENDED_NOTE, chart ai.causeEndedNote, off by default; it needs ai.causeNoNote, which gives no note
before an answer): the one note that stays. A draft whose main cause shows in the answer's calls only as ended is given
back once, with the server's own words, before it is kept.

What the calls mark: the rows of issues and anomaly_rank say `background: stopped` and `ended_because` (gone, superseded,
scaled_to_zero) of an object that no longer fails, and the event rows of timeline say `ended_because` of a Pod or a ReplicaSet
that is gone or replaced. A cause is marked ended when at least one row of it, of one of its pods or of one of its
ReplicaSets carries that mark and no unmarked row of the three tools shows it failing now (an issue or anomaly row of
warning, critical or anomalous, an event row of a Pod or a ReplicaSet). Nothing is read for it and no result is changed.

The main cause is the rca block's, else the chat's main hypothesis, else the object a closing JSON object names under a key
with "cause" in it, else the object the text states as the cause (cause_verify.stated). The note asks to name what fails now
or to say why an ended failure is the cause; the model keeps its answer when it can say so. At most one note, and only when
a note can still come (cause_mode.Turn.note_before_answer).
"""
from __future__ import annotations

import json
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


def closing_ref(text: str) -> Optional[cv.Ref]:
    """The object the last JSON object of `text` names under a key with "cause" in it ("Kind/namespace/name"), else None."""
    decoder = json.JSONDecoder()
    at, tries = len(text), 0
    while tries < _TRIES:
        at = text.rfind("{", 0, at)
        if at < 0:
            return None
        tries += 1
        try:
            value, _ = decoder.raw_decode(text, at)
        except ValueError:
            continue
        if not isinstance(value, dict):
            continue
        for key in sorted(value, key=lambda k: (k != "cause_object", str(k))):
            if "cause" in str(key).lower() and isinstance(value[key], str):
                ref = cv.parse_ref(value[key])
                if ref.kind and ref.name:
                    return ref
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
            if ref is None or not cv._same(ref, cause):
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
    line = (f"- Ended: {cause.said()} shows in {', '.join(c.said() for c in shown)} only as ended ({marks}): its pods or "
            "ReplicaSets are gone or replaced, and no row of those calls shows it failing now. Name what fails now with the "
            "tools, or say in one short line why an ended failure is the cause of what was asked.")
    return cv.Found(CHECK, line, [(cause.kind, cause.namespace, cause.name)])
