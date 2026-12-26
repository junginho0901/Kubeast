"""What an earlier message of a conversation was: when it was written, which cluster its answer read, whether it is
whole, and what became of the writes it asked to run.

The history gives the model the words alone, so an answer of last week about another cluster, or one an error cut off,
reads like a whole answer about this one. The notes go beside the messages the model reads, never into a saved message
or the system text, and stay the same from one question to the next. A message that records no cluster (saved before
this, or by the page) is said to record none: none is guessed."""
from __future__ import annotations

import logging
from datetime import timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from app.services.ai import facts

log = logging.getLogger(__name__)

# The key of messages.usage that holds the cluster an answer read; no column, so an older release reads the row as before.
CLUSTER_KEY = "cluster"
# The newest cards of the shown replies whose state is looked up.
CARDS = 5

OMITTED = ("[Console note, not from the user: earlier messages of this conversation are missing here and are not "
           "summarized. If the question depends on something said in them, say that you cannot see it and ask.]")


def _usage(msg: Any) -> dict:
    usage = getattr(msg, "usage", None)
    return usage if isinstance(usage, dict) else {}


def _cluster(msg: Any) -> str:
    name = _usage(msg).get(CLUSTER_KEY)
    return name if facts._plain(name) or (isinstance(name, str) and len(name) == 1 and name.isalnum()) else ""


def _written(msg: Any, zone: str) -> str:
    at = getattr(msg, "created_at", None)
    if at is None:
        return ""
    name = facts.zone_of(zone)
    info = ZoneInfo(name) if name and name.upper() != "UTC" else timezone.utc
    return at.replace(tzinfo=at.tzinfo or timezone.utc).astimezone(info).isoformat(timespec="minutes")


def _unfinished(msg: Any) -> str:
    usage = _usage(msg)
    if usage.get("failed"):
        return "an error cut it off"
    if usage.get("stopped"):
        return "the user stopped it"
    if usage.get("cut"):  # the finish reason that was not an end of its own (chat_steps.cut_note)
        return {"length": "it was cut at its length limit", "content_filter": "the provider's filter stopped it"}.get(
            usage["cut"], "the response was closed before its end was said")
    return ""


def label(msg: Any) -> str:
    """The same in a few words, for the summarizer's transcript."""
    if getattr(msg, "role", None) != "assistant":
        return ""
    parts = [_written(msg, "")[:10], f"cluster {_cluster(msg)}" if _cluster(msg) else "",
             "not finished" if _unfinished(msg) else ""]
    said = ", ".join(p for p in parts if p)
    return f" ({said})" if said else ""


def _note(msg: Any, zone: str, what: str) -> str:
    when, cluster, cut = _written(msg, zone), _cluster(msg), _unfinished(msg)
    said = f"{what} was written {when}" if when else f"{what} has no recorded time"
    said += f" on cluster <<<{cluster}>>>" if cluster else "; the cluster it read was not recorded"
    if cut:
        said += f". It is not a complete answer: {cut}"
    return f"[Console note, not the user's words: {said}.]"


def annotate(messages: List[Dict[str, Any]], shown: list, zone: str) -> None:
    """shown: (index in messages, saved message) of the history the model reads. An answer's note goes to the end of
    the question before it, so the model does not read it as words of its own; a message with no question before it
    (an approved run's report, the first of the window) gets the note in front."""
    asked: Optional[int] = None
    for index, msg in shown:
        if msg.role == "user":
            asked = index
            continue
        if asked is not None:
            _append(messages, asked, _note(msg, zone, "the reply to this"))
        else:
            content = messages[index].get("content") or ""
            messages[index] = {**messages[index], "content": f"{_note(msg, zone, 'the message below')}\n{content}"}
        asked = None


def _append(messages: List[Dict[str, Any]], index: int, note: str) -> None:
    content = messages[index].get("content")
    content = [*content, {"type": "text", "text": "\n\n" + note}] if isinstance(content, list) else f"{content or ''}\n\n{note}"
    messages[index] = {**messages[index], "content": content}


async def current_note(db: Any, shown: list, cluster: str) -> str:
    """The lines for the question being asked: that earlier replies read another cluster, and the approval cards of the
    shown replies that have not run."""
    lines = []
    others = sorted({c for _i, m in shown if m.role == "assistant" and (c := _cluster(m)) and c != cluster})
    if others:
        named = ", ".join(f"<<<{c}>>>" for c in others)
        now = f"<<<{cluster}>>>" if facts._plain(cluster) else "another one"
        lines.append(f"- Earlier replies here read cluster {named}; this question reads {now}. Do not give their values as "
                     "this cluster's: read again what the answer needs.")
    cards = await _cards(db, [m for _i, m in shown])
    if cards:
        lines.append("- Writes asked in earlier replies that have not run: " + "; ".join(cards) + ".")
    return "\n".join([facts.HEAD, *lines]) if lines else ""


async def _cards(db: Any, history: list) -> list:
    """"tool on cluster: state" for each card of these replies with no run to report: a rejected, executed or failed
    one has its own message in the conversation."""
    from app.database import SUPERSEDED_RESULT, utcnow

    get = getattr(db, "get_tool_approval", None)
    calls = [tc for m in history if isinstance(kept := getattr(m, "tool_calls", None), list) for tc in kept
             if isinstance(tc, dict) and tc.get("approval_id")]
    reported = {str(tc["approval_id"]) for tc in calls if tc.get("approval_status")}  # no look-up for a run that reported
    ids = [tc["approval_id"] for tc in calls if not tc.get("approval_status") and str(tc["approval_id"]) not in reported]
    said = []
    for approval_id in ids[-CARDS:] if get else []:
        try:
            card = await get(approval_id)
        except Exception as err:
            log.warning("history: could not read approval %s: %s", approval_id, err.__class__.__name__)
            continue
        if card is None:
            continue
        if card.status == "expired" and card.result == SUPERSEDED_RESULT:
            state = "replaced by a newer card"
        elif card.status == "expired" or (card.status == "pending" and card.expires_at and card.expires_at < utcnow()):
            state = "expired without approval"
        elif card.status == "pending":
            state = "still waiting for approval"
        elif card.status == "approved":
            state = "approved, its run has not reported yet"
        else:
            continue
        on = f" on <<<{card.cluster}>>>" if facts._plain(card.cluster) else ""
        said.append(f"{card.tool}{on}: {state}")
    return said
