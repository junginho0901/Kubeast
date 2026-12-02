"""The cause conclusion (model_uses.CAUSE_CONCLUSION, Admin → AI Models → "Which model answers"): with a config chosen for
it, the answer of a cause question in AI Chat and the report of an alert investigation in the cause question mode
(cause_mode.py) are written by that config's model, in one call, while the reading stays with the model of the
conversation or of the investigation.

Why: in one harness a smaller model trails a larger one by 10 to 35 points at naming a cause, and a small model that may
ask a stronger one for help rarely does (Anthropic's measure of an advisor: Haiku 5.5 asked in none of 198 questions).
So code decides when the chosen model writes (TRIGGER), never the model that reads.

The call gets the messages the reading model had when it wrote its last answer: the system prompt, the question or the
alert, every call with its result as a tool message, the notes of the mode. What a cluster wrote reaches it only as a tool
result, as in the loops; after a chat's turn or an alert investigation's on a Claude subscription, whose tool results are
not in its messages, they are in the call's request between markers, as the closing call of such a turn has them
(tool_turn.tool_results_text).
That last answer is left out, so the conclusion is not drawn to it, and so are the fields a
provider binds to the reading model's own turn (a call's `extra_content`, Gemini's thought signature, and a thinking
model's reasoning on an assistant message). Then comes the loop's last instruction, that no tool can be called and the
answer is due, as a user message unless it is the last one already. No tool is offered (on Anthropic the loop's tools with
tool_choice "none", which it needs beside tool results): it is one call, one answer of the chosen model, and a model that
wants more reads says what is left to check, as the mode's rules tell it. A chosen Claude subscription writes it in one
plain completion of Claude Code, which reads no tool result it did not call itself: the calls leave its messages and their
results go between markers in front of that last instruction (for_subscription), as a subscription's closing call has them.

With no choice nothing here runs and the loops are as before to the byte. A choice that is disabled or cannot run, a call
that fails or answers nothing, or a reading model on a Claude subscription whose caller does not give the call the turn's
tool results (`results_apart`) keeps the reading model's own answer, and the record says why: never another config. A
later call
about the answer (the rca block's second ask of an investigation, ai.causeNaming's second look in the chat) goes to the
model that wrote it.

The record (Conclusion.record) goes with the chat answer's usage (`cause_conclusion`), its ai.chat.complete row, and an
investigation's ai.investigation.run row and result: the config, who wrote (`wrote`, `model`, `provider`), why it was
asked (`trigger`), why the reading model's answer was kept (`fallback`, `error`), the checks that answer failed
(`draft_checks`, cause_verify), and each model's share of the tokens (`tokens`), which the rows' own sums hold together.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Callable, Optional, Sequence

from app.services.ai import limits, openai_compatible, reasoning_text
from app.services.ai import usage as usage_acct
from app.services.ai.debug_dump import log, safe_error

# When the chosen model writes the answer, decided by code:
# - ALWAYS: at every answer of the cause question mode, a chat cause question's and every alert investigation's report;
# - AFTER_CHECKS: only when the checks' note was given (cause_verify found something in a draft);
# - AFTER_AXES: only when the axes' note was given (a draft left places unread).
# ALWAYS: the gap is in judging what was read, on every cause answer, and the checks find five shapes of a wrong cause
# only; a cause that was read and still fails passes them, and those are the answers the code cannot see. A note is also
# a fact about an earlier draft, which the reading model has since been told to correct. The cost is one call of the
# chosen model per cause answer, which an administrator opts into by choosing it, and the record keeps whether each note
# was given (cause_axes, cause_checks), so a narrower rule can be judged from the same runs.
ALWAYS = "cause_answer"
AFTER_CHECKS = "checks_noted"
AFTER_AXES = "axes_noted"
TRIGGER = ALWAYS

SECONDS = 120.0  # the chat's call, as its other calls without tools (cause_check.SECONDS); an investigation's is its own time
TEMPERATURE = 0.2  # an investigation step's: the call judges what was read
ERROR_CHARS = 300

# Why the reading model's answer was kept (`fallback`).
DISABLED = "disabled"  # the chosen config is disabled
UNUSABLE = "unusable"  # it cannot run (no key in ai-service, a refused address): `error` says why
UNREAD = "unread"  # the choice could not be read
SUBSCRIPTION = "subscription"  # the reading model is a Claude subscription's
NOT_DUE = "not_due"  # TRIGGER did not ask for it
FAILED = "failed"  # the call failed: `error`
EMPTY = "empty"  # the call answered no text


@dataclass(frozen=True)
class Choice:
    """The config chosen for the conclusion: its name and a service of it, or no service and why (`problem`)."""
    config: str
    service: Any = None
    problem: str = ""


async def choice(build: Callable[[Any], Any]) -> Optional[Choice]:
    """The config chosen for the conclusion, or None without a choice. `build` makes the service of the resolved config
    (the chat shares one, an investigation makes its own)."""
    from app.services import model_uses
    from app.services.model_config_service import resolve_use_choice

    chosen = await resolve_use_choice(model_uses.CAUSE_CONCLUSION)
    if chosen is None:
        return None
    if chosen.resolved is None:
        return Choice(chosen.name, problem=chosen.problem)
    refused = model_uses.refused_for(model_uses.CAUSE_CONCLUSION, chosen.resolved)
    if refused:
        return Choice(chosen.name, problem=refused)
    return Choice(chosen.name, build(chosen.resolved))


def due(turn: Any, trigger: Optional[str] = None) -> bool:
    """Whether the chosen model writes this answer, by `trigger` (TRIGGER), from what the mode's turn (cause_mode.Turn) noted."""
    trigger = trigger or TRIGGER
    if trigger == AFTER_CHECKS:
        return bool(turn.checked)
    if trigger == AFTER_AXES:
        return bool(turn.noted)
    return True


def request(messages: Sequence[Any], closing: str) -> list:
    """The call's messages: `messages` without the fields a provider binds to the reading model's own turn
    (reasoning_text.KEYS on a message, `extra_content` on a call), then `closing` as a user message unless it is the last
    one already. The caller's list and messages stay as they are."""
    out: list = []
    for message in messages:
        if not isinstance(message, dict):
            out.append(message)
            continue
        kept = {k: v for k, v in message.items() if k not in reasoning_text.KEYS}
        calls = kept.get("tool_calls")
        if isinstance(calls, list):
            kept["tool_calls"] = [{k: v for k, v in c.items() if k != "extra_content"} if isinstance(c, dict) else c
                                  for c in calls]
        out.append(kept)
    last = out[-1] if out else None
    if not (isinstance(last, dict) and last.get("role") == "user" and last.get("content") == closing):
        out.append({"role": "user", "content": closing})
    return out


def on_subscription(service: Any) -> bool:
    """Whether the service's model is a Claude subscription's (provider claude-code)."""
    from app.services.model_config_policy import SUBSCRIPTION_PROVIDER, provider_id

    return provider_id(getattr(service, "provider", None) or "") == SUBSCRIPTION_PROVIDER


def for_subscription(sent: Sequence[Any]) -> list:
    """The call's messages (request) for a Claude subscription's model, which reads no tool result it did not call itself:
    each assistant message's calls and their tool messages leave them, the text such a message carried stays as the
    assistant's, and the results, in their order, go between tool_turn.tool_results_text's markers in front of the last
    message, the loop's last instruction, as a subscription's closing call has them (with ai.toolResultsJSON each the object
    the model read). Messages without a call are as they were."""
    import json

    from app.services.ai import tool_results
    from app.services.ai.tool_turn import result_text, tool_results_text

    calls: dict = {}
    results: list[str] = []
    out: list = []
    for message in sent:
        role = message.get("role") if isinstance(message, dict) else None
        if role == "assistant" and message.get("tool_calls"):
            for call in message["tool_calls"]:
                fn = (call or {}).get("function") or {}
                calls[(call or {}).get("id")] = (fn.get("name") or "", fn.get("arguments") or "{}")
            if message.get("content"):
                out.append({"role": "assistant", "content": message["content"]})
            continue
        if role == "tool":
            name, raw = calls.get(message.get("tool_call_id"), (message.get("name") or "", "{}"))
            text = message.get("content") if isinstance(message.get("content"), str) else json.dumps(message.get("content"))
            if tool_results.enabled():
                results.append(text)  # already the object the model read (tool_results.for_model)
            else:
                try:
                    args = json.loads(raw)
                except (TypeError, ValueError):
                    args = {}
                results.append(result_text(name, args if isinstance(args, dict) else {}, text))
            continue
        out.append(message)
    if results and out and isinstance(out[-1], dict) and isinstance(out[-1].get("content"), str):
        out[-1] = {**out[-1], "content": tool_results_text(results) + "\n\n" + out[-1]["content"]}
    return out


def _short(err: Exception) -> str:
    from app.services.investigation.runner import clean_error  # a provider's error can echo a key

    return clean_error(err)[:ERROR_CHARS]


@dataclass
class Conclusion:
    """The conclusion of one answer: the choice, the service that read (`gathering`), and what happened."""
    choice: Choice
    gathering: Any
    fallback: str = ""
    error: str = ""
    asked: bool = False  # its call was made
    wrote: bool = False  # its answer is the one kept
    finish_reason: str = ""
    sent: list = field(default_factory=list)  # the call's messages, for a later call about its answer
    used: dict = field(default_factory=usage_acct.new_turn_usage)  # the chosen model's share of the turn
    draft_checks: Optional[list] = None  # the checks the reading model's answer failed

    @property
    def runs(self) -> bool:
        """Whether its call is to be made: a choice that can run, for a loop whose messages hold the tool results."""
        return self.choice.service is not None and not self.fallback

    @property
    def writer(self) -> Any:
        """The service of the answer kept: the chosen config's when it wrote, else the one that read."""
        return self.choice.service if self.wrote else self.gathering

    async def write(self, messages: Sequence[Any], *, closing: str, tools: Sequence[dict], usage: dict,
                    answer_tokens: int, remaining: Callable[[], float], draft: Optional[str] = None,
                    turn: Any = None, lane: str = "chat") -> str:
        """The chosen model's answer, or "" with `fallback` said: one call from `messages` (what the reading model had when
        it wrote `draft`). Its tokens go to `usage` (the turn's totals) and to its share. `turn` (cause_mode.Turn) reads
        `draft` for the record. `lane`: a chosen subscription's Claude Code run's (claude_code._slot), the caller's."""
        from app.services.ai.tool_turn import no_more_calls

        self.asked = True
        if turn is not None and draft is not None:
            self.draft_checks = turn.checks_of(draft)  # with the chat's hypotheses, as the note reads a draft
        service = self.choice.service
        self.sent = request(messages, closing)
        if on_subscription(service):
            return await self._write_on_subscription(service, usage, remaining, lane)
        kwargs = dict(model=service.model, messages=self.sent, temperature=TEMPERATURE,
                      max_tokens=limits.answer_tokens(service, answer_tokens))
        before = dict(usage)
        try:
            resp, sent_tools = await self._call(service, kwargs, no_more_calls(service, tools), tools, remaining)
        except Exception as e:  # the model or the clock: the reading model's answer stands
            log.warning("the cause conclusion's call to %s failed; the answer of the model that read stands: %s",
                        getattr(service, "model", "?"), safe_error(e))
            self.fallback, self.error = FAILED, _short(e)
            return ""
        usage_acct.add_usage(usage, getattr(resp, "usage", None), prompt_chars=usage_acct.prompt_chars(self.sent, sent_tools))
        self.took(before, usage)
        answers = getattr(resp, "choices", None) or []
        text = openai_compatible.text(answers[0].message.content).strip() if answers else ""
        self.finish_reason = str(getattr(answers[0], "finish_reason", None) or "") if answers else ""
        if not text:
            self.fallback = EMPTY
            return ""
        self.wrote = True
        return text

    async def _write_on_subscription(self, service: Any, usage: dict, remaining: Callable[[], float], lane: str) -> str:
        """A chosen Claude subscription's answer: one plain completion of Claude Code (no tool, its own length unless the
        setting names one) from the messages with the results between markers (for_subscription)."""
        self.sent = for_subscription(self.sent)
        before = dict(usage)
        try:
            done = await asyncio.wait_for(service.client.claude_code.complete(self.sent, lane=lane),
                                          timeout=min(SECONDS, remaining()))
        except Exception as e:  # Claude Code busy, refused or out of time: the reading model's answer stands
            if usage_acct.add_failed_run(usage, e, prompt_chars=usage_acct.prompt_chars(self.sent, None)):
                self.took(before, usage)  # what the failed run's responses had used (claude_code._with_spent)
            log.warning("the cause conclusion's Claude Code run (%s) failed; the answer of the model that read stands: %s",
                        getattr(service, "model", "?"), safe_error(e))
            self.fallback, self.error = FAILED, _short(e)
            return ""
        usage_acct.add_usage(usage, done.usage, prompt_chars=usage_acct.prompt_chars(self.sent, None))
        self.took(before, usage)
        text = (done.text or "").strip()
        self.finish_reason = str(getattr(done, "finish_reason", None) or "stop")
        if not text:
            self.fallback = EMPTY
            return ""
        self.wrote = True
        return text

    async def _call(self, service: Any, kwargs: dict, kept: dict, tools: Sequence[dict], remaining: Callable[[], float]):
        """(the answer, the tools it was sent). As the chat's last call: a refusal of its form from an endpoint that takes
        tool messages only beside the tools is sent again once with them and tool_choice "none"."""
        from app.services.ai.model_errors import refused_form

        async def once(extra: dict):
            return await asyncio.wait_for(
                service.client.chat.completions.create(**kwargs, **extra, timeout=min(SECONDS, remaining())),
                timeout=remaining())

        try:
            return await once(kept), kept.get("tools")
        except Exception as err:
            if kept or not tools or not refused_form(err) or not any(
                    isinstance(m, dict) and m.get("role") == "tool" for m in self.sent):
                raise
            log.warning("the cause conclusion was refused without tools (%s), sending them with tool_choice='none'",
                        safe_error(err))
            return await once(dict(tools=list(tools), tool_choice="none")), tools

    def took(self, before: dict, usage: dict) -> None:
        """Counts as the chosen model's what `usage` (the turn's totals) gained since `before`, a copy taken before a call
        of that model."""
        usage_acct.add_share(self.used, usage_acct.since(usage, before))

    def record(self, totals: dict) -> dict:
        """What the answer and its rows keep (the module's doc); `totals`: the turn's, both models' calls."""
        writer, chosen = self.writer, self.choice.service
        out: dict = {
            "config": self.choice.config,
            "trigger": TRIGGER,
            "wrote": "conclusion" if self.wrote else "gathering",
            "provider": getattr(writer, "provider", None),
            "model": getattr(writer, "model", None),
        }
        if not self.wrote:
            out["fallback"] = self.fallback or NOT_DUE
            if self.error:
                out["error"] = self.error
        if self.finish_reason:
            out["finish_reason"] = self.finish_reason
        if self.draft_checks is not None:
            out["draft_checks"] = list(self.draft_checks)
        out["tokens"] = {
            "gathering": usage_acct.share_of(usage_acct.since(totals, self.used), provider=getattr(self.gathering, "provider", None),
                                             model=getattr(self.gathering, "model", None)),
            "conclusion": usage_acct.share_of(self.used, provider=getattr(chosen, "provider", None),
                                              model=getattr(chosen, "model", None)),
        }
        return out


async def start(service: Any, turn: Any, *, results_apart: bool = False) -> Optional[Conclusion]:
    """The conclusion of one answer of the mode, or None: no turn of the mode (`turn` None), a service whose builder gave
    it no way to read the choice (`cause_conclusion`, set by api._build_ai_service and runner.build_service), or no
    choice. `results_apart`: on a Claude subscription the caller keeps the turn's tool results and gives them to the call
    (the chat and an alert investigation); without it such a reading model keeps its answer (SUBSCRIPTION)."""
    from app.services.model_config_policy import SUBSCRIPTION_PROVIDER, provider_id
    from app.services.model_config_service import DISABLED as STORED_DISABLED

    resolve = getattr(service, "cause_conclusion", None)
    if turn is None or resolve is None:
        return None
    try:
        chosen = await resolve()
    except Exception as e:  # the model that read answers, and the record says so
        log.warning("the config chosen for the cause conclusion could not be read: %s", safe_error(e))
        return Conclusion(Choice(""), service, fallback=UNREAD, error=_short(e))
    if chosen is None:
        return None
    out = Conclusion(chosen, service)
    if chosen.service is None:
        out.fallback, out.error = (DISABLED, "") if chosen.problem == STORED_DISABLED else (UNUSABLE, chosen.problem)
    elif provider_id(getattr(service, "provider", None)) == SUBSCRIPTION_PROVIDER and not results_apart:
        out.fallback = SUBSCRIPTION
    return out
