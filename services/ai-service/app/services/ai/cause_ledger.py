"""ai.causeMode in AI Chat: the hypothesis ledger of a cause question.

The chat's prompt for a cause question (cause_mode.CHAT_SECTION, CHAT_RULES here) asks the model to weigh 2 to 4
hypotheses and to end its answer with one fenced block tagged hypotheses: the entries of the investigator's ledger
(investigation/ledger.py: id, statement, resource, state cause|symptom|ruled_out|blocked, the calls for and against it, why
it is blocked) under "hypotheses", and "main", the id of the one hypothesis that is the cause, or not_determined, or
no_fault. Each tool result the model reads starts with its call number ([call 3], investigation/numbers.py): the model's
calls from 1 (cause_verify.Call.number), and the incident brief (cause_brief), when one was given, as call 0, which a
hypothesis may name too: one call, answered when one of its reads answered.

Before the answer is kept, code holds the block to the answer's calls (read): each hypothesis closed by the investigator
ledger's rules (ledger.check: cause and symptom need a call that answered under "for", ruled_out one under "against",
blocked a reason, every number a call of the answer), and the block as a whole:

- missing, invalid, cut: no block, one that is not the JSON object asked for, one that never closes;
- too_few: fewer than MIN hypotheses while "main" is not no_fault;
- no_main: "main" is not the id of a hypothesis, not_determined or no_fault (with none given and exactly one hypothesis
  marked cause, that one is the main cause);
- main_not_cause: "main" names a hypothesis whose state is not cause;
- two_causes: more than one hypothesis is marked cause;
- cause_not_main: a hypothesis is marked cause while "main" is not_determined or no_fault.

What is not closed is one line each of the checks' note (cause_mode.Turn.note_before_answer): the server's own words with
ids that pass ID, Kubernetes names, states, call numbers and tool names, never the model's statements or a cluster's text.

The block reaches neither the screen nor the saved answer: the chat holds the text from its fence on (visible) and puts in
its place the hypotheses ruled out, one line each with the calls against it (shown); a block in text before a tool call is
left out. The answer's usage keeps what was read (record).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

from app.services.ai import cause_verify
from app.services.investigation import ledger as inv_ledger
from app.services.investigation import rca
from app.services.investigation import result as inv_result

TAG = "hypotheses"
MIN, MAX = 2, 4  # the hypotheses the prompt asks for; a cause or not_determined needs MIN
NOT_DETERMINED, NO_FAULT = "not_determined", "no_fault"
PROBLEMS = ("missing", "invalid", "cut", "too_few", "no_main", "main_not_cause", "two_causes", "cause_not_main")

# The chat's lines for a cause question, after the mode's rules (cause_mode.CHAT_SECTION).
CHAT_RULES = (
    f"- Weigh {MIN} to {MAX} hypotheses of what causes it, and test each with the calls, for and against; do not follow "
    "only the first.\n"
    "- Each tool result starts with its call number, as [call 3]; name a call by that number.\n"
    f"- After the answer, add one fenced code block tagged {TAG} holding one JSON object:\n"
    f"```{TAG}\n"
    '{"main": "h1", "hypotheses": [{"id": "h1", "statement": "one sentence", "resource": "Kind/namespace/name", '
    '"state": "cause|symptom|ruled_out|blocked", "for": [2], "against": [4], "blocked": "why it could not be checked"}]}\n'
    "```\n"
    f'"main" is the id of the one hypothesis that is the cause, "{NOT_DETERMINED}" when no call shows one, or "{NO_FAULT}" '
    "when the calls show nothing wrong. Close each hypothesis: cause or symptom with the calls whose results show it under "
    '"for", ruled_out with the calls that show it is not the cause under "against", blocked with why it could not be '
    'checked (a refused or failed call) under "blocked". One hypothesis at most is the cause. The server checks the block '
    "against this answer's calls and shows the ruled-out ones in its place, so do not list them again."
)

_OPEN = re.compile(r"```[ \t]*" + TAG + r"[ \t]*(?:\r?\n|\Z)", re.I)
_START = re.compile(r"```[ \t]*" + TAG, re.I)
_TAIL = re.compile(r"(`{1,3})([ \t]*)([A-Za-z]*)\Z")
ID = re.compile(r"[A-Za-z0-9_.-]{1,16}")
_LONG = 200  # a ruled-out line's statement at most

_HEAD = {False: "**Ruled out**", True: "**제외한 가설**"}
_CALL = {False: "{tool}, call {n}", True: "{tool} 호출 {n}"}
_JOIN = {False: "; ", True: " · "}
_NO_CALL = {False: "no call shows it", True: "보인 호출 없음"}


def visible(text: str) -> int:
    """How much of a text being written may be shown: up to a hypotheses fence (from its backticks), or up to backticks
    at its end that may still open one, and not the space before either (or at the end), which waits for what follows."""
    end = len(text)
    m = _START.search(text)
    if m is not None:
        end = m.start()
    elif (t := _TAIL.search(text)) is not None:
        ticks, space, letters = t.groups()
        if (len(ticks) == 3 and TAG.startswith(letters.lower())) or not (space or letters):
            end = t.start()
    return len(text[:end].rstrip())


@dataclass
class Read:
    """One answer's hypotheses block as the server read it against the answer's calls."""
    status: str = "missing"       # ok | missing | invalid | cut
    bare: str = ""                # the answer without its hypotheses blocks
    at: int = -1                  # where in `bare` the last block stood; -1 without one
    main: str = ""                # the id it names (an id of the block), not_determined or no_fault; "" otherwise
    hypotheses: list = field(default_factory=list)  # ledger.check's entries
    problems: list = field(default_factory=list)    # the block's own, {"reason": one of PROBLEMS, ...}

    @property
    def closed(self) -> bool:
        return self.status == "ok" and not self.problems and all(h["closed"] for h in self.hypotheses)

    def said(self) -> str:
        """What the block says of its objects, which the checks count as said (cause_verify.check's also_said)."""
        return "\n".join(f"{h['resource']} {h['statement']}".strip() for h in self.hypotheses)


def _blocks(text: str) -> tuple[list[tuple[int, int]], Optional[str], str]:
    """The hypotheses blocks of a text: their spans, the JSON of the last one (None when it never closes) and its status
    as far as the fences go (ok, cut, or missing without one)."""
    spans: list[tuple[int, int]] = []
    raw: Optional[str] = None
    status, pos = "missing", 0
    for m in _OPEN.finditer(text):
        if m.start() < pos:
            continue
        body = text[m.end():]
        close = rca._close(body)
        if close is None:
            spans.append((m.start(), len(text)))
            return spans, None, "cut"
        spans.append((m.start(), m.end() + close[1]))
        raw, status, pos = body[:close[0]], "ok", m.end() + close[1]
    return spans, raw, status


def _entry(tool: str, ok: bool) -> dict[str, Any]:
    return {"tool": tool, **({} if ok else {"error": "failed"})}


def _tool_log(calls: Sequence[cause_verify.Call]) -> tuple[list[dict[str, Any]], int]:
    """The calls as ledger.check reads them (place n - 1 holds call n) and how far the block's numbers move for that: the
    model's calls by their numbers, and with the incident brief's reads (number 0) the brief first, as one call answered
    when one of its reads answered, every number then one up. Without a brief, the calls as they come, nothing moved."""
    own = sorted((c for c in calls if c.number), key=lambda c: c.number)
    log = [_entry(c.tool, c.ok) for c in own]
    brief = [c for c in calls if not c.number]
    if not brief:
        return log, 0
    return [_entry(brief[0].tool, any(c.ok for c in brief))] + log, 1


def _moved(block: dict, by: int) -> dict:
    """The block with each number under "for" and "against" moved up `by` (what is not a number stays as given)."""
    hyps = []
    for h in block.get("hypotheses") or []:
        if isinstance(h, dict):
            h = dict(h)
            for side in ("for", "against"):
                if isinstance(h.get(side), list):
                    h[side] = [n + by if (n := inv_result.number(v)) is not None else v for v in h[side]]
        hyps.append(h)
    return {**block, "hypotheses": hyps}


def _moved_back(hyps: list[dict[str, Any]], by: int) -> list[dict[str, Any]]:
    """ledger.check's entries with their numbers back as the model gave them (the calls and the numbers that name none)."""
    for h in hyps:
        for side in ("for", "against"):
            h[side] = [{**c, "call": c["call"] - by} for c in h[side]]
        for p in h.get("problems") or []:
            if p.get("reason") == "bad_calls":
                p["calls"] = [str(int(v) - by) if v.isdecimal() else v for v in p.get("calls") or []]
    return hyps


def read(text: Optional[str], calls: Sequence[cause_verify.Call]) -> Read:
    """The answer's last hypotheses block held to the answer's calls (the model's numbered from 1, the brief's 0)."""
    text = text or ""
    spans, raw, status = _blocks(text)
    if not spans:
        return Read(status="missing", bare=text)
    parts, last = [], 0
    for start, end in spans:
        parts.append(text[last:start])
        last = end
    at = sum(len(p) for p in parts)
    out = Read(status=status, bare="".join(parts) + text[last:], at=at)
    if status != "ok":
        return out
    try:
        block = json.loads(raw or "")
    except (ValueError, RecursionError):
        block = None
    if isinstance(block, list):
        block = {"hypotheses": block}
    if not isinstance(block, dict) or not isinstance(block.get("hypotheses"), list):
        out.status = "invalid"
        return out
    log, by = _tool_log(calls)
    hyps = _moved_back(inv_ledger.check(_moved(block, by), log), by) if by else inv_ledger.check(block, log)
    out.hypotheses = hyps
    causes = [h for h in hyps if h["state"] == "cause"]
    given = block.get("main")
    main = str(given).strip() if isinstance(given, (str, int)) and not isinstance(given, bool) else ""
    word = main.lower().replace(" ", "_").replace("-", "_")
    ids = [h["id"] for h in hyps]
    if word in (NOT_DETERMINED, NO_FAULT):
        out.main = word
        if causes:
            out.problems.append({"reason": "cause_not_main", "ids": [h["id"] for h in causes]})
    elif main in ids:
        out.main = main
        state = next(h["state"] for h in hyps if h["id"] == main)
        if state != "cause":
            out.problems.append({"reason": "main_not_cause", "id": main, "state": state})
    elif not main and len(causes) == 1:
        out.main = causes[0]["id"]  # "main" left out, one cause: that one
    else:
        out.problems.append({"reason": "no_main"})
    if len(causes) > 1:
        out.problems.append({"reason": "two_causes", "ids": [h["id"] for h in causes]})
    if out.main != NO_FAULT and len(hyps) < MIN:
        out.problems.append({"reason": "too_few", "given": len(hyps)})
    return out


def kinds(got: Read) -> list[str]:
    """What is not closed, as kinds: the block's status, each hypothesis's reasons (hypothesis_<reason>), the block's own."""
    found = [] if got.status == "ok" else [got.status]
    found += [f"hypothesis_{p['reason']}" for h in got.hypotheses for p in h.get("problems") or []]
    found += [p["reason"] for p in got.problems]
    return list(dict.fromkeys(found))


# ---------------------------------------------------------------------------------------------------------------------
# The note's lines


def _id(h: dict, i: int) -> str:
    """A hypothesis as the server names it: its id when that is a short plain word, else its place."""
    return h["id"] if ID.fullmatch(str(h.get("id") or "")) else f"#{i}"


def _object(h: dict) -> str:
    ref = cause_verify.parse_ref(h.get("resource"))
    return ref.said() if ref.name else ""


def _label(h: dict, i: int) -> str:
    said = _object(h)
    return f"{_id(h, i)} ({said})" if said else _id(h, i)


def _ids(got: Read, ids: Sequence[str]) -> str:
    return ", ".join(_id(h, i) for i, h in enumerate(got.hypotheses, 1) if h["id"] in ids)


def _bad_calls(problem: dict) -> str:
    numbers = [v for v in problem.get("calls") or [] if v.lstrip("#").isdecimal()]
    if numbers:
        return f"it gives numbers that are no call of this answer ({', '.join(numbers[:5])})"
    return 'its "for" or "against" holds something that is not a call number'


def _reason(h: dict, problem: dict) -> str:
    reason = problem["reason"]
    if reason == "open":
        return "its state is not one of cause, symptom, ruled_out or blocked"
    if reason == "no_evidence":
        side = problem.get("side")
        return (f'it is {h["state"]} with no call that answered under "{side}"' if side == "for"
                else 'it is ruled_out with no call that answered under "against"')
    if reason == "no_reason":
        return 'it is blocked with no reason under "blocked"'
    return _bad_calls(problem)


MAIN_KINDS = ("no_main", "main_not_cause", "two_causes", "cause_not_main")  # the block's problems that doubt the main cause


def main_kinds(got: Read) -> list[str]:
    """Of kinds(got), the ones that doubt the main cause (MAIN_KINDS), in the order kinds has them."""
    return [k for k in kinds(got) if k in MAIN_KINDS]


def main_note_lines(got: Read) -> list[str]:
    """note_lines(got) of the problems in MAIN_KINDS only (ai.causeNoteTargetOnly); [] for a block of another shape."""
    if got.status != "ok":
        return []
    only = Read(status=got.status, bare=got.bare, at=got.at, main=got.main, problems=[p for p in got.problems if p["reason"] in MAIN_KINDS],
                hypotheses=[{**h, "closed": True} for h in got.hypotheses])
    return note_lines(only)


def note_lines(got: Read) -> list[str]:
    """The lines of the checks' note for a block that is not closed; [] for one that is."""
    if got.status == "missing":
        return [f"- No {TAG} block: the answer does not end with one. Add it as the instructions say: {MIN} to {MAX} "
                'hypotheses, each closed with the calls that show it, and "main".']
    if got.status == "cut":
        return [f"- The {TAG} block has no closing fence. Close it with ``` on a line of its own."]
    if got.status == "invalid":
        return [f'- The {TAG} block is not one JSON object with "main" and a list "hypotheses".']
    lines = []
    for i, h in enumerate(got.hypotheses, 1):
        if not h["closed"]:
            lines.append(f"- Hypothesis {_label(h, i)} is not closed: "
                         + "; ".join(_reason(h, p) for p in h.get("problems") or []) + ".")
    for p in got.problems:
        reason = p["reason"]
        if reason == "too_few":
            lines.append(f"- No hypotheses: list the {MIN} to {MAX} you weighed, each closed with the calls that show it."
                         if not p.get("given") else
                         "- One hypothesis only: weigh at least one more that could explain the symptom (what it depends "
                         "on, what changed before it) and close it with a call.")
        elif reason == "no_main":
            lines.append(f'- No main cause: "main" is not the id of a hypothesis. Give the id of the one that is the cause, '
                         f"or {NOT_DETERMINED}, or {NO_FAULT}.")
        elif reason == "main_not_cause":
            h, i = next((h, i) for i, h in enumerate(got.hypotheses, 1) if h["id"] == p["id"])
            lines.append(f'- "main" names {_label(h, i)}, whose state is {p["state"]}. Name the hypothesis that is the '
                         f"cause, or {NOT_DETERMINED}.")
        elif reason == "two_causes":
            lines.append(f"- More than one cause: {_ids(got, p['ids'])} are each marked cause. Keep one as the main cause; "
                         "mark another symptom when it follows from it, or ruled_out with the call that shows it is not "
                         "the cause.")
        elif reason == "cause_not_main":
            lines.append(f'- {_ids(got, p["ids"])} marked cause while "main" is {got.main}: give its id as "main", or '
                         "mark it as the calls show.")
    return lines


# ---------------------------------------------------------------------------------------------------------------------
# What the chat shows and keeps


def _one_line(text: Any) -> str:
    words = " ".join(str(text or "").split())
    words = re.sub(r"`{3,}", "", words).lstrip("#>*- ").strip()
    return words if len(words) <= _LONG else words[:_LONG - 1].rstrip() + "…"


def ruled_out(got: Read, calls: Sequence[cause_verify.Call], *, korean: bool) -> str:
    """The ruled-out hypotheses, one line each with the calls against it that answered; "" with none."""
    tools: dict = {}
    for c in calls:
        tools.setdefault(c.number, c.tool)  # call 0, the brief: its first read's tool, the name the model reads it under
    lines = []
    for i, h in enumerate(got.hypotheses, 1):
        if h["state"] != "ruled_out":
            continue
        said, what = _object(h), _one_line(h.get("statement"))
        head = (f"`{said}`" + (f": {what}" if what else "")) if said else (what or _id(h, i))
        shown = [_CALL[korean].format(tool=cause_verify._tool(tools.get(c["call"], "")), n=c["call"])
                 for c in h["against"] if not c.get("failed")]
        lines.append(f"- {head} ({_JOIN[korean].join(shown) if shown else _NO_CALL[korean]})")
    return _HEAD[korean] + "\n" + "\n".join(lines) + "\n" if lines else ""


def shown(text: Optional[str], calls: Sequence[cause_verify.Call], *, korean: bool, final: bool = True, json_ending: bool = False) -> str:
    """The text as the chat shows and keeps it: without its hypotheses blocks and, for the answer (`final`), the ruled-out
    hypotheses where the last one stood. Up to the space before the first block it is the text as written (visible).
    With `json_ending` (the question asked for a closing JSON object) the ruled-out part goes in front of that object, which stays
    the end of the answer; the text is then not shown before its end (Turn.visible)."""
    text = text or ""
    got = read(text, calls)
    if got.at < 0:
        return text
    part = ruled_out(got, calls, korean=korean) if final and got.status == "ok" else ""
    head = got.bare[:got.at].rstrip()
    if json_ending and part:
        from app.services.ai import cause_closing_json

        start = cause_closing_json.closing_start(head)
        if start >= 0:
            return "\n\n".join(p for p in (head[:start].rstrip(), part.rstrip(), head[start:].strip(), got.bare[got.at:].strip()) if p)
    return "\n\n".join(p for p in (head, part.rstrip(), got.bare[got.at:].strip()) if p)


def record(got: Read) -> dict:
    """What the answer's usage keeps of its block: ids, objects, states and call numbers (no statement), and what is not
    closed."""
    hypotheses = []
    for i, h in enumerate(got.hypotheses, 1):
        entry = {"id": _id(h, i), "resource": _object(h), "state": h["state"], "for": [c["call"] for c in h["for"]],
                 "against": [c["call"] for c in h["against"]], "closed": h["closed"]}
        if not h["closed"]:
            entry["problems"] = [p["reason"] for p in h.get("problems") or []]
        hypotheses.append(entry)
    main = next((_id(h, i) for i, h in enumerate(got.hypotheses, 1) if h["id"] == got.main), got.main)
    return {"status": got.status, "main": main, "hypotheses": hypotheses,
            "problems": [p["reason"] for p in got.problems], "closed": got.closed}
