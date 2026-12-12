"""The same read twice in one chat answer or one alert investigation (AI_REFUSE_REPEATED_READS, chart
ai.refuseRepeatedReads, on in the chart, off without the env).

A read tool called again with the same arguments less than REPEAT_SECONDS after the first call of that turn (chat) or
run (investigation) answered is not run: the model is told where it already has the answer and that other arguments
would run, as HolmesGPT does. Past REPEAT_SECONDS it goes on as any call, which the dispatch still answers from what the
conversation or run keeps of it (ToolContext.cache, five minutes). After a write that ran in the turn (ai.writeApproval
off), or one approved from its card in this pod while the turn runs, nothing is held, what the conversation keeps
included, so the read reaches the cluster; a read that the write overtook is not held either. A call that failed or was
refused is not kept, so it can be tried again. The check sits where the tool calls arrive (streaming._call_tool for the
chat, the investigator's run_tool), which both loops reach: the API-key loop and Claude Code's calls on a Claude
subscription.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional

from app.services import switch

REPEAT_SECONDS = 60.0
STATUS = "repeated"


def enabled() -> bool:
    return switch.env_on("AI_REFUSE_REPEATED_READS")


def key(name: str, args: Any) -> str:
    """Same tool, same arguments: an argument given as null is one not given (the tools read them with .get)."""
    given = {k: v for k, v in args.items() if v is not None} if isinstance(args, dict) else {}
    return json.dumps([name, given], sort_keys=True, ensure_ascii=False, default=str)


@dataclass(frozen=True)
class Seen:
    step: int                    # the iteration of the call that answered
    call: Optional[int]          # its number: the chat's call_id, the investigation's place in its call log (from 1)
    at: float                    # time.monotonic() when it answered


class RepeatGuard:
    """One per chat turn or investigation run."""

    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self._clock = clock
        self._seen: dict[str, Seen] = {}
        self.writes = 0  # the writes that ran
        self._conversation_writes = 0  # what its ToolContext counted at the last call

    def earlier(self, name: str, args: Any) -> Optional[Seen]:
        """The call this one repeats, when it is a read that answered less than REPEAT_SECONDS ago."""
        from app.services.tool_whitelists import READONLY_TOOL_NAMES

        if name not in READONLY_TOOL_NAMES:
            return None
        seen = self._seen.get(key(name, args))
        if seen is None or self._clock() - seen.at >= REPEAT_SECONDS:
            return None
        return seen

    def note(self, name: str, args: Any, *, step: int, call: Optional[int] = None, writes: Optional[int] = None) -> None:
        """A read that answered: the next same call within REPEAT_SECONDS is refused. `writes`: what the guard counted when
        the read began; a write since then may have made its answer old, so it is not held."""
        from app.services.tool_whitelists import READONLY_TOOL_NAMES

        if name in READONLY_TOOL_NAMES and writes in (None, self.writes):
            self._seen[key(name, args)] = Seen(step=step, call=call, at=self._clock())

    def changed(self, name: str) -> None:
        """A tool that ran: after a write, also one that failed part of the way, every answer held may be old."""
        from app.services.tool_whitelists import WRITE_TOOL_NAMES

        if name in WRITE_TOOL_NAMES:
            self.writes += 1
            self._seen.clear()

    def conversation_wrote(self, tool_context: Any) -> None:
        """Before each call of a chat: a write approved from its card counts on the ToolContext only (tool_dispatch.wrote_in)."""
        count = getattr(tool_context, "writes", 0)
        if count != self._conversation_writes:
            self._conversation_writes = count
            self.writes += 1
            self._seen.clear()

    def age(self, seen: Seen) -> int:
        return int(self._clock() - seen.at)


def refusal(seen: Seen, age: int, *, scope: str, numbered: bool = False) -> str:
    """What the model reads instead of a result. `scope`: "answer" (chat) or "investigation". `numbered`: the model
    reads each result under its call number (an investigation with investigation/numbers.py on), so the earlier call
    is named by that number, `repeat_of_call`, and not by its step."""
    told: dict[str, Any] = {"status": STATUS}
    if numbered and seen.call is not None:
        n = seen.call
        if seen.step == 0:
            where = f"by the server before the investigation started (call {n}); its answer is the one under [call {n}] above"
        else:
            where = f"as call {n} of this {scope}, {age} seconds ago; its result is the one under [call {n}] above"
        told["repeat_of_call"] = n
    else:
        if seen.step == 0:
            where = "by the server before the investigation started (step 0); its answer is above, before your first call"
        else:
            where = f"at step {seen.step} of this {scope}, {age} seconds ago; its result is above"
        told["repeat_of"] = seen.step
    told["message"] = (f"This read, the same tool with the same arguments, was already made {where}. It was not run again. "
                       "Use that result, or call with other arguments (another name, namespace, time range or filter) "
                       "to read something new.")
    return json.dumps(told, ensure_ascii=False)
