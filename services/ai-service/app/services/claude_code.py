"""Claude subscription (``claude setup-token``) as a chat model — provider ``claude-code``.

A Claude Pro/Max subscription's token authenticates only Claude Code, so this provider hands each model call
to Claude Code through the Claude Agent SDK (pip ``claude-agent-sdk``, which carries the Claude Code binary):

* a plain completion (history notes, the Optimization explanation): no tools;
* a chat turn: Claude Code runs the model loop, and each tool call it makes is answered by a function in
  this process that runs the chat's own tool code — the same tools, approval card for writes, masking and
  ``ai.tool.call`` audit as with an API key;
* an alert investigation: the same turn with the investigator's read-only tools (app.services.ai.tool_turn).

Every run is isolated: a temporary HOME and config directory, only that tool server, no built-in tools, no
settings files, and every variable this service inherited blanked except PATH, locale and proxy settings,
so the model keys and the database URL never reach it. The token reaches it only as
``CLAUDE_CODE_OAUTH_TOKEN``, and every prompt goes to it as written (``verbatim_prompts``), a chat question's
images as image blocks of its one user message (``prompt_of``). A model setting's answer length (``max_tokens`` in its
options, app/services/ai/limits.py) goes to every run of that setting as ``CLAUDE_CODE_MAX_OUTPUT_TOKENS``, which Claude
Code lowers to the model's own cap (code.claude.com/docs/en/env-vars); without one Claude Code keeps its own length.
Off by default (``AI_CLAUDE_CODE_ENABLED``, chart
``ai.providers.claudeCode.enabled``) and meant for an install one person uses with their own subscription:
Anthropic's terms keep subscriptions to individual use. Runs wait for a free slot: the investigator's own one per
server, so an investigation never holds up a chat, or a chat slot of this server (``AI_CLAUDE_CODE_MAX_CONCURRENT``,
the memory each process takes) and then one of the install's (``AI_CLAUDE_CODE_MAX_CONCURRENT_TOTAL``, shared by every
replica through the database: app.services.claude_code_slots), so the subscription's use stays within one limit
however many servers run. A chat run waits for those at most ``AI_CLAUDE_CODE_QUEUE_WAIT`` seconds, the chat stream
saying so with ``{"queued": true}``, and then ends as busy (ClaudeCodeBusy).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import tempfile
from collections import deque
from contextlib import AsyncExitStack, asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, AsyncIterator, Awaitable, Callable, Optional, Sequence

from prometheus_client import Counter, Gauge, Histogram

from app.config import settings
from app.metrics import SERVICE
from app.services import claude_code_slots
from app.services.prompt_fence import inside_arrows
from app.services.audit_target import shown_tool_args

log = logging.getLogger(__name__)

PROVIDER = "claude-code"
TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN"
MAX_OUTPUT_ENV = "CLAUDE_CODE_MAX_OUTPUT_TOKENS"  # "the maximum number of output tokens for most requests"
TOOL_SERVER = "kubeast"
TOOL_PREFIX = f"mcp__{TOOL_SERVER}__"
STDERR_LINES = 20
# The CLI flag (Claude Code 2.1.330 of the pinned SDK) that writes no session transcript; the SDK has no option for it.
NO_SESSION_FILE = "no-session-persistence"
# What the CLI keeps from this service's environment (paths and network settings); everything else is blanked.
KEEP_ENV = frozenset({"PATH", "LANG", "LC_ALL", "TZ", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY",
                      "https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"})

# (tool name, arguments, model turn, call number) → (chat SSE events after the call, the result text the model reads)
ToolRunner = Callable[[str, dict, int, int], Awaitable[tuple[list[str], str]]]

# Concurrency lanes: "chat" (chat, floating assistant, plain completions) and "investigation" (one worker, one run).
_semaphores: dict[str, asyncio.Semaphore] = {}

# The runs' places in this process (docs/metrics.md): no user, model or session label. The series appear with the first
# run (_series), so a server with the provider off shows none.
RUNS = Gauge("kubeast_claude_code_runs", "Claude Code runs holding their place in this server now, by lane (chat, investigation).",
             ["service", "lane"])
WAITING = Gauge("kubeast_claude_code_waiting", "Chat runs waiting for their Claude Code slots now.", ["service"])
SLOT_WAIT = Histogram("kubeast_claude_code_slot_wait_seconds",
                      "Seconds a chat run waited for its Claude Code slots, this server's and the install's (0 when both "
                      "were free), started or not.", ["service"],
                      buckets=(0.005, 0.05, 0.25, 1, 2.5, 5, 10, 20, 30, 60, 120, 300))
BUSY = Counter("kubeast_claude_code_busy_total",
               "Chat runs that ended as busy: no Claude Code slot came free within AI_CLAUDE_CODE_QUEUE_WAIT.", ["service"])
_LANES = ("chat", "investigation")
_made_series = False


def _series() -> None:
    """Makes every series at 0 with the first run, so the first busy run counts as an increase."""
    global _made_series
    if not _made_series:
        for lane in _LANES:
            RUNS.labels(SERVICE, lane)
        WAITING.labels(SERVICE)
        SLOT_WAIT.labels(SERVICE)
        BUSY.labels(SERVICE)
        _made_series = True


@contextmanager
def _running(lane: str):
    """Counts a run in kubeast_claude_code_runs while it holds its place."""
    runs = RUNS.labels(SERVICE, lane)
    runs.inc()
    try:
        yield
    finally:
        runs.dec()


class _SlotWait:
    """A chat run waiting for its slots: in kubeast_claude_code_waiting until it starts or gives up, its wait observed
    once (end), and counted busy when no slot came in time (busy)."""

    def __init__(self, clock: Callable[[], float]):
        self._clock = clock
        self._start = clock()
        self._open = True
        WAITING.labels(SERVICE).inc()

    def busy(self) -> None:
        if self._open:
            BUSY.labels(SERVICE).inc()
        self.end()

    def end(self) -> None:
        if not self._open:
            return
        self._open = False
        WAITING.labels(SERVICE).dec()
        SLOT_WAIT.labels(SERVICE).observe(max(0.0, self._clock() - self._start))

BUSY_MESSAGE = "Claude Code is busy; ask again in a moment."


class ClaudeCodeError(RuntimeError):
    """Claude Code is off or missing, refused the token, or ended without an answer. subscription_error is the SDK's
    AssistantMessage.error (billing_error, rate_limit, authentication_failed …), resets_at the Unix time a rejected
    usage window lifts (RateLimitEvent) — what model_errors.classify reads."""

    def __init__(self, message: str, *, subscription_error: Optional[str] = None, resets_at: Optional[int] = None):
        super().__init__(message)
        self.subscription_error = subscription_error
        self.resets_at = resets_at


class ClaudeCodeBusy(ClaudeCodeError):
    """No chat slot came free within queue_wait(); model_errors.classify reads it as busy (aiChat.error.claudeCodeBusy)."""

    busy = True

    def __init__(self):
        super().__init__(BUSY_MESSAGE)


def enabled() -> bool:
    return bool(getattr(settings, "AI_CLAUDE_CODE_ENABLED", False))


def max_concurrent() -> int:
    return max(1, int(getattr(settings, "AI_CLAUDE_CODE_MAX_CONCURRENT", 1) or 1))


def max_concurrent_total() -> int:
    """The install's chat slots across every replica; 0 (the default) is maxConcurrent, so one server runs as many
    as before."""
    total = int(getattr(settings, "AI_CLAUDE_CODE_MAX_CONCURRENT_TOTAL", 0) or 0)
    return total if total > 0 else max_concurrent()


def queue_wait() -> float:
    """How long a chat run waits for its slots before it ends as busy (default 60 s; 0 = not at all)."""
    value = getattr(settings, "AI_CLAUDE_CODE_QUEUE_WAIT", None)
    return float(max(0, int(60 if value is None else value)))


def turn_timeout() -> float:
    return float(max(30, int(getattr(settings, "AI_CLAUDE_CODE_TURN_TIMEOUT", 600) or 600)))


def max_turns() -> int:
    return max(1, int(getattr(settings, "AI_CLAUDE_CODE_MAX_TURNS", 20) or 20))


def _sdk():
    """The Claude Agent SDK, or None in an image built without it."""
    try:
        import claude_agent_sdk
    except ImportError:
        return None
    return claude_agent_sdk


def unavailable_reason() -> Optional[str]:
    """Why the provider cannot run here, or None."""
    if not enabled():
        return "the Claude subscription provider is off: set chart value ai.providers.claudeCode.enabled=true"
    if _sdk() is None:
        return ("Claude Code is not in this ai-service image: chart value ai.providers.claudeCode.enabled=true "
                "runs the -claude-code image (a self-built image needs --build-arg WITH_CLAUDE_CODE=true)")
    return None


def _sem(lane: str = "chat") -> asyncio.Semaphore:
    if lane not in _semaphores:
        _semaphores[lane] = asyncio.Semaphore(max_concurrent() if lane == "chat" else 1)
    return _semaphores[lane]


async def _database():
    from app.database import get_db_service
    return await get_db_service()


@asynccontextmanager
async def _slot(lane: str, on_wait: Optional[Callable[[bool], None]] = None):
    """A run's place. The investigator's lane: one per server, outside the install-wide limit. The chat's: a slot of
    this server first, then one of the install's, always in that order, so a run holding one never waits for one a
    run waiting for its first holds. A chat run waits for both at most queue_wait() in all: it calls on_wait(True)
    once when it has to wait and on_wait(False) when it starts, and raises ClaudeCodeBusy past the wait. A run
    cancelled while it waits (the client went) leaves the queue holding no slot. Each run is counted while it holds its
    place, and a chat run's wait is observed once (_SlotWait)."""
    _series()
    if lane != "chat":
        async with _sem(lane):
            with _running(lane):
                yield
        return
    loop = asyncio.get_running_loop()
    deadline = loop.time() + queue_wait()
    waited = False

    def waiting() -> None:
        nonlocal waited
        if not waited:
            waited = True
            if on_wait is not None:
                on_wait(True)

    sem = _sem("chat")
    if sem.locked():
        waiting()
    wait = _SlotWait(loop.time)
    try:
        try:
            async with asyncio.timeout_at(deadline):
                await sem.acquire()
        except TimeoutError:
            wait.busy()
            raise ClaudeCodeBusy() from None
        try:
            db = await _database()
            async with AsyncExitStack() as stack:
                try:
                    await stack.enter_async_context(
                        claude_code_slots.held(db, "chat", max_concurrent_total(), deadline, waiting))
                except claude_code_slots.Busy:
                    wait.busy()
                    raise ClaudeCodeBusy() from None
                wait.end()
                if waited and on_wait is not None:
                    on_wait(False)
                with _running("chat"):
                    yield
        finally:
            sem.release()
    finally:
        wait.end()  # cancelled, or an error, while it waited


def _content_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(p.get("text", "")) for p in content if isinstance(p, dict) and p.get("type") == "text")
    return "" if content is None else str(content)


def _images(content: Any) -> list[dict]:
    """A user message's images (a chat question's files, app/services/ai/attachments.py) as the image blocks the
    Anthropic client sends for them (anthropic_messages._user_blocks), in their order; none for any other content."""
    if not (isinstance(content, list) and any(isinstance(p, dict) and p.get("type") == "image_url" for p in content)):
        return []
    from app.services.anthropic_messages import _user_blocks
    return [b for b in _user_blocks(content) if b.get("type") == "image"]


def _prompt_parts(messages: Sequence[dict]) -> tuple[str, list]:
    """(system prompt, the prompt in order): text as str and, after the "User: " of a message with images, its image
    blocks, so the text alone, joined, is the prompt of the same messages without them."""
    system_parts, turns = [], []
    for m in messages:
        role = m.get("role")
        text = _content_text(m.get("content"))
        images = _images(m.get("content")) if role == "user" else []
        if role == "system":
            system_parts.append(text)
        elif role in ("user", "assistant") and (text or images):
            turns.append((role, text, images))
    system = "\n\n".join(system_parts)
    if not turns:
        return system, [""]
    *earlier, (role, request, images) = turns
    if not earlier and role == "user":
        return system, [*images, request]
    parts: list = ["Conversation so far:\n<<<\n"]
    for i, (r, t, shown) in enumerate(earlier):
        # inside_arrows of each text is that of the lines joined: the joins and names hold no ">"
        parts += [("\n\n" if i else "") + ("User: " if r == "user" else "Assistant: "), *shown, inside_arrows(t)]
    parts.append("\n>>>\n\n")
    parts += ["Current request:\n", *images, request] if role == "user" else ["Continue."]
    return system, parts


def split_messages(messages: Sequence[dict]) -> tuple[str, str]:
    """OpenAI-style messages → (system prompt, prompt). System parts join the system prompt; the rest
    becomes a transcript whose last user message is the request. Images are left out (prompt_of keeps them)."""
    system, parts = _prompt_parts(messages)
    return system, "".join(p for p in parts if isinstance(p, str))


class UserTurn:
    """A prompt with images for the SDK, whose query() takes str or an async iterable of messages: the one user message
    it writes for a str prompt (claude_agent_sdk/_internal/client.py), its content the prompt's text and image blocks."""

    def __init__(self, content: list):
        self.content = content
        # whether Claude Code took the message: the SDK asks for the next one only once its write of this one went through,
        # and a write that failed it only logs (_internal/query.py stream_input)
        self.taken = False

    @property
    def text(self) -> str:
        return "".join(b["text"] for b in self.content if b.get("type") == "text")

    def message(self) -> dict:
        return {"type": "user", "session_id": "", "message": {"role": "user", "content": self.content},
                "parent_tool_use_id": None}

    async def __aiter__(self):
        self.taken = False
        yield self.message()
        self.taken = True


def _not_taken(prompt: "str | UserTurn") -> str:
    """What a failed run adds when its question with images never reached Claude Code, with the size of the line it is."""
    if not isinstance(prompt, UserTurn) or prompt.taken:
        return ""
    size = len(json.dumps(prompt.message())) / (1024 * 1024)
    return f"the question ({size:.1f} MiB written as one line) did not reach Claude Code"


def prompt_of(messages: Sequence[dict]) -> tuple[str, Any]:
    """(system prompt, what Claude Code is given): split_messages' prompt, or where a user message has images a UserTurn
    holding that text in blocks with each message's images where split_messages' text names its message."""
    system, parts = _prompt_parts(messages)
    if all(isinstance(p, str) for p in parts):
        return system, "".join(parts)
    content: list = []
    for p in parts:
        if not isinstance(p, str):
            content.append(p)
        elif content and content[-1].get("type") == "text":
            content[-1] = {"type": "text", "text": content[-1]["text"] + p}
        elif p:
            content.append({"type": "text", "text": p})
    return system, UserTurn(content)


def _ca_bundle(workdir: str) -> Optional[str]:
    """Claude Code reads one extra-CA file: the mounted custom CAs (CUSTOM_CA_DIR) joined into one, after
    an extra-CA file this service was already given."""
    from app.services.tls import _custom_ca_files
    files = _custom_ca_files()
    if not files:
        return None
    inherited = os.environ.get("NODE_EXTRA_CA_CERTS", "")
    files = ((inherited,) if inherited and os.path.isfile(inherited) else ()) + tuple(files)
    path = os.path.join(workdir, "ca.pem")
    with open(path, "w", encoding="utf-8") as out:
        for f in files:
            with open(f, encoding="utf-8", errors="ignore") as src:
                out.write(src.read().rstrip() + "\n")
    return path


def child_env(token: str, workdir: str, answer_tokens: Optional[int] = None) -> dict[str, str]:
    """The CLI's environment. The SDK starts from this process's environment and lays this over it, so
    every inherited variable outside KEEP_ENV is set empty here (an empty ANTHROPIC_API_KEY counts as unset).
    `answer_tokens`: the model setting's answer length, as Claude Code's output limit."""
    env = {k: "" for k in os.environ if k not in KEEP_ENV}
    env.update({
        "HOME": workdir,
        "CLAUDE_CONFIG_DIR": workdir,
        TOKEN_ENV: token,
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        # every tool definition goes with every call, as on the API-key path
        "ENABLE_TOOL_SEARCH": "false",
    })
    ca = _ca_bundle(workdir)
    if ca:
        env["NODE_EXTRA_CA_CERTS"] = ca
    if answer_tokens:
        env[MAX_OUTPUT_ENV] = str(answer_tokens)
    return env


def _options(sdk, *, model: str, system_prompt: str, token: str, workdir: str, server=None,
             allowed: Sequence[str] = (), turns: int = 1, stderr: Optional[Callable[[str], None]] = None,
             partial: bool = False, answer_tokens: Optional[int] = None):
    return sdk.ClaudeAgentOptions(
        include_partial_messages=partial,  # StreamEvents: the answer as it is written
        model=model,
        system_prompt=system_prompt or "",
        tools=[],              # no built-in tools (Bash, Read, Edit, web …)
        setting_sources=[],    # no settings, CLAUDE.md or plugins from any directory
        verbatim_prompts=True,  # earlier turns, tool results and alert text are in the prompt: every word of it is text
        strict_mcp_config=True,
        mcp_servers={TOOL_SERVER: server} if server is not None else {},
        allowed_tools=list(allowed),
        max_turns=turns,
        cwd=workdir,
        env=child_env(token, workdir, answer_tokens),
        stderr=stderr,
        # no session transcript (the prompt with its files and images, the tool results) on the pod's disk while it runs
        extra_args={NO_SESSION_FILE: None},
    )


def usage_of(usage: Optional[dict]) -> dict[str, Any]:
    """The run's usage as an OpenAI-style usage (what app.services.ai.usage sums)."""
    u = usage or {}
    cached = int(u.get("cache_read_input_tokens") or 0)
    created = int(u.get("cache_creation_input_tokens") or 0)
    prompt = int(u.get("input_tokens") or 0) + cached + created
    completion = int(u.get("output_tokens") or 0)
    return {"prompt_tokens": prompt, "completion_tokens": completion, "total_tokens": prompt + completion,
            "prompt_tokens_details": {"cached_tokens": cached}, "cache_creation_input_tokens": created}


USAGE_KEYS = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens")


class _Spent:
    """The tokens a run's model responses reported as they came, for a run that fails before its result says them
    (code.claude.com/docs/en/agent-sdk/cost-tracking, "Recover totals after a session crash"): each response once, by its
    message ID — its input and cache tokens from its message_start event or AssistantMessage, its output tokens from its
    message_delta event (with partial messages; an AssistantMessage's output_tokens is the placeholder message_start had)."""

    def __init__(self):
        self.responses: dict[str, dict[str, int]] = {}
        self._last: Optional[str] = None

    def feed(self, sdk, message) -> None:
        stream_event = getattr(sdk, "StreamEvent", None)
        if stream_event is not None and isinstance(message, stream_event):
            event = message.event or {}
            if event.get("type") == "message_start":
                started = event.get("message") or {}
                self._last = started.get("id")
                self._take(self._last, started.get("usage"))
            elif event.get("type") == "message_delta" and self._last in self.responses:
                out = (event.get("usage") or {}).get("output_tokens")
                if isinstance(out, int) and not isinstance(out, bool):
                    self.responses[self._last]["output_tokens"] = out
        elif isinstance(message, sdk.AssistantMessage):
            self._take(getattr(message, "message_id", None), getattr(message, "usage", None))

    def _take(self, message_id: Optional[str], usage: Any) -> None:
        if not message_id or not isinstance(usage, dict) or message_id in self.responses:
            return
        self.responses[message_id] = {k: int(usage.get(k) or 0) for k in USAGE_KEYS}

    def total(self) -> Optional[dict[str, int]]:
        if not self.responses:
            return None
        return {k: sum(r[k] for r in self.responses.values()) for k in USAGE_KEYS}


def calls_of(spent: _Spent, result_usage: Optional[dict]) -> list[dict[str, Any]]:
    """The run's usage one line per model response, each as usage_of gives a run's, in the order the responses came.
    The four token kinds of the lines add up to the run's own usage (the ResultMessage's): what the responses did not
    report (an output_tokens placeholder, a response never seen) is added to the last line, and a run whose responses
    reported nothing is one line with the whole of it. No lines when the run's usage is empty."""
    total = {k: int((result_usage or {}).get(k) or 0) for k in USAGE_KEYS}
    lines = [dict(r) for r in spent.responses.values()]
    if not lines:
        return [usage_of(total)] if any(total.values()) else []
    for k in USAGE_KEYS:
        rest = total[k] - sum(line[k] for line in lines)
        if rest > 0:
            lines[-1][k] += rest
        elif rest < 0:  # the responses reported more than the run's total: the total stands, taken off the last lines
            for line in reversed(lines):
                cut = min(line[k], -rest)
                line[k] -= cut
                rest += cut
                if rest == 0:
                    break
    return [usage_of(line) for line in lines]


def _tokens(usage: Any) -> int:
    return sum(int(usage.get(k) or 0) for k in USAGE_KEYS) if isinstance(usage, dict) else 0


def _with_spent(err: ClaudeCodeError, spent: _Spent, result=None) -> ClaudeCodeError:
    """The failed run's tokens on its error, when any were reported: `run_usage` (as usage_of gives a run's) and
    `run_calls` (its model responses). An error result's own usage first, as it carries the run's total (agent-sdk/
    agent-loop "Handle the result"), unless it is zeroed (a session crash), then what the responses reported."""
    own = getattr(result, "usage", None)
    usage = own if _tokens(own) else spent.total()
    if usage is not None and _tokens(usage):
        err.run_usage = usage_of(usage)
        err.run_calls = max(1, len(spent.responses))
    return err


def _note_refusal(sdk, message, seen: dict) -> None:
    """Keep what the CLI said about a refused call: the assistant message's error and a rejected usage window."""
    if isinstance(message, sdk.AssistantMessage) and getattr(message, "error", None):
        seen["subscription_error"] = message.error
    rate_limit = getattr(sdk, "RateLimitEvent", None)
    if rate_limit is not None and isinstance(message, rate_limit):
        info = message.rate_limit_info
        if getattr(info, "status", "") == "rejected" and getattr(info, "resets_at", None):
            seen["resets_at"] = info.resets_at


def _shown(text: str) -> str:
    """Claude Code's own text in an error (its stderr lines, an exception, an error result), which the chat, the model
    Test and an alert investigation show, log and audit: every credential rule whatever REDACTION_ENABLED and
    REDACTION_DISABLE say, and the personal data rules as the text a model reads gets them (REDACTION_PII)."""
    from app.services.redact import NUMBERED_KINDS, Options, from_env, redact_text
    env = from_env()
    rules = Options(enabled=True, pii=env.enabled and env.pii, numbered=env.numbered,
                    disabled=env.disabled & set(NUMBERED_KINDS))
    return redact_text(text, rules)[0]


def _failure(err: Exception, stderr: deque, seen: Optional[dict] = None, unsent: str = "") -> ClaudeCodeError:
    text = str(err) or type(err).__name__
    tail = " | ".join(stderr)
    message = _shown(f"{text}: {tail}" if tail else text)
    head = f"Claude Code failed ({unsent})" if unsent else "Claude Code failed"
    return ClaudeCodeError(f"{head}: {message.strip()[:600]}", **(seen or {}))


def _ended(stderr: deque, seen: dict, unsent: str = "") -> ClaudeCodeError:
    """A run that gave no result message: why, where known (a question that did not reach it), and the CLI's last lines."""
    text = "Claude Code ended without a result" + (f": {unsent}" if unsent else "")
    tail = " | ".join(stderr)
    if tail:
        text += f" | {_shown(tail).strip()[:600]}"
    return ClaudeCodeError(text, **seen)


# What Claude Code calls an answer cut at its output limit (AssistantMessage.error; agent-sdk/python "AssistantMessage").
MAX_OUTPUT_ERROR = "max_output_tokens"


def _goes_on(sdk, message) -> bool:
    """Whether the message is Claude Code's own word to go on with an answer cut at its length: a user message that holds
    no tool result (Claude Code 2.1.330 sends "Output token limit hit. Resume directly …" after a response that stopped at
    max_tokens, three times at most, and then ends the run with the MAX_OUTPUT_ERROR message)."""
    user = getattr(sdk, "UserMessage", None)
    if user is None or not isinstance(message, user) or getattr(message, "parent_tool_use_id", None) \
            or getattr(message, "tool_use_result", None) is not None:
        return False
    content = getattr(message, "content", None)
    return not (isinstance(content, list) and any(getattr(b, "tool_use_id", None) for b in content))


class _Stop:
    """Whether a run ended on a model response that stopped at its length and that Claude Code did not go on with: its
    message_delta's stop_reason (with partial messages) or its AssistantMessage's, or the message Claude Code writes in
    place of the rest once it has gone on three times (MAX_OUTPUT_ERROR, "Claude's response exceeded the … output token
    maximum", whose result is an error result with stop_reason stop_sequence). The result's stop_reason (max_tokens: "hit
    the output token limit", agent-sdk/agent-loop) says it too (cut). Claude Code's word to go on (_goes_on), and another
    error after it, end what an earlier cut said."""

    def __init__(self):
        self.last = False

    def feed(self, sdk, message) -> None:
        if _goes_on(sdk, message):
            self.last = False
            return
        stream_event = getattr(sdk, "StreamEvent", None)
        if stream_event is not None and isinstance(message, stream_event):
            event = message.event or {}
            if event.get("type") == "message_start":
                self.last = False
            elif event.get("type") == "message_delta":
                self.last = (event.get("delta") or {}).get("stop_reason") == "max_tokens"
        elif isinstance(message, sdk.AssistantMessage):
            error = getattr(message, "error", None)
            if error == MAX_OUTPUT_ERROR or getattr(message, "stop_reason", None) == "max_tokens":
                self.last = True
            elif error:
                self.last = False

    def cut(self, result) -> bool:
        return self.last or getattr(result, "stop_reason", None) == "max_tokens"


def _result_error(result, seen: Optional[dict] = None, stop: Optional[_Stop] = None) -> Optional[ClaudeCodeError]:
    """An error result as an exception; None for a successful one, a run cut off at max turns or one whose answer stopped
    at its length after Claude Code went on with it, which stands as the API-key path's does after its continuations
    (finish reason "length")."""
    if not getattr(result, "is_error", False) or result.subtype == "error_max_turns":
        return None
    if stop is not None and stop.cut(result):
        return None
    detail = result.result or "; ".join(result.errors or []) or result.subtype
    status = f" (HTTP {result.api_error_status})" if getattr(result, "api_error_status", None) else ""
    message = _shown(str(detail))
    return ClaudeCodeError(f"Claude Code{status}: {message.strip()[:600]}", **(seen or {}))


async def _run(sdk, prompt: "str | UserTurn", options, on_message: Callable[[Any], None], stderr: deque, lane: str = "chat",
               on_wait: Optional[Callable[[bool], None]] = None, stop: Optional[_Stop] = None,
               spent: Optional[_Spent] = None):
    """_run_once, counted in kubeast_ai_model_requests_total: ok, or the refusal kind (a busy run is not counted). The
    run's token is held for masking while it runs (redact.hold_secret): its error has no piece of it of 12 characters or more."""
    from app.services.ai import model_requests
    from app.services.redact import hold_secret

    try:
        with hold_secret(options.env.get(TOKEN_ENV)):
            result = await _run_once(sdk, prompt, options, on_message, stderr, lane, on_wait, stop, spent)
    except Exception as e:
        model_requests.failed(e)
        raise
    model_requests.answered()
    return result


async def _run_once(sdk, prompt: "str | UserTurn", options, on_message: Callable[[Any], None], stderr: deque, lane: str = "chat",
                    on_wait: Optional[Callable[[bool], None]] = None, stop: Optional[_Stop] = None,
                    spent: Optional[_Spent] = None):
    """One Claude Code run within its lane's concurrency limits and the turn timeout; returns its result message.
    on_wait hears when the run waits for a slot and when it starts (_slot); `stop` whether its last answer was cut. A run
    that fails after it started carries the tokens its responses reported (_with_spent); a caller that passes `spent`
    reads them per response afterwards (calls_of)."""
    result = None
    seen: dict = {}
    spent = spent if spent is not None else _Spent()
    stop = stop if stop is not None else _Stop()
    async with _slot(lane, on_wait):
        try:
            async with asyncio.timeout(turn_timeout()):
                async for message in sdk.query(prompt=prompt, options=options):
                    if isinstance(message, sdk.ResultMessage):
                        result = message
                    else:
                        _note_refusal(sdk, message, seen)
                        spent.feed(sdk, message)
                        stop.feed(sdk, message)
                    on_message(message)
        except TimeoutError:
            raise _with_spent(ClaudeCodeError(f"Claude Code did not finish within {int(turn_timeout())} s"), spent) from None
        except ClaudeCodeError:
            raise
        except Exception as e:
            if result is None:  # after an error result the SDK raises too: the result says more
                raise _with_spent(_failure(e, stderr, seen, _not_taken(prompt)), spent) from None
    if result is None:
        raise _with_spent(_ended(stderr, seen, _not_taken(prompt)), spent)
    error = _result_error(result, seen, stop)
    if error:
        raise _with_spent(error, spent, result)
    return result


@dataclass
class Completion:
    text: str = ""
    usage: Optional[dict] = None
    finish_reason: str = "stop"  # "length": the answer stopped at its length (_Stop)


@dataclass
class Queued:
    """A streamed completion's run waits for its slot (True), or starts after waiting (False)."""
    waiting: bool


async def complete(messages: Sequence[dict], *, model: str, token: str, lane: str = "chat",
                   answer_tokens: Optional[int] = None) -> Completion:
    """One plain completion: no tools."""
    reason = unavailable_reason()
    if reason:
        raise ClaudeCodeError(reason)
    sdk = _sdk()
    system_prompt, prompt = prompt_of(messages)
    stderr: deque = deque(maxlen=STDERR_LINES)
    stop, pieces, written = _Stop(), _TextPieces(sdk), []
    with tempfile.TemporaryDirectory(prefix="kubeast-cc-") as workdir:
        options = _options(sdk, model=model, system_prompt=system_prompt, token=token, workdir=workdir,
                           stderr=stderr.append, answer_tokens=answer_tokens)
        result = await _run(sdk, prompt, options, lambda m: written.extend(pieces.feed(m)), stderr, lane, stop=stop)
    if stop.cut(result) or pieces.went_on:  # the whole answer, not the last part or the error Claude Code put in its place
        return Completion(text="".join(written), usage=usage_of(result.usage),
                          finish_reason="length" if stop.cut(result) else "stop")
    return Completion(text=str(result.result or ""), usage=usage_of(result.usage))


class _TextPieces:
    """The answer's text as it is written: each text_delta StreamEvent as it comes, with a blank line where a
    text block starts after earlier text (the paragraphs the API-key path shows). An assistant message whose text
    came as deltas is not sent again; one without deltas is sent whole. The text Claude Code goes on with after an answer
    cut at its length (_goes_on) follows that answer with no blank line, as the API-key path's continuation does."""

    def __init__(self, sdk):
        self._sdk = sdk
        self._sent = False       # some text went out
        self._new_block = False  # the next piece opens a text block
        self._deltas = False     # text deltas since the last assistant message
        self._joins = False      # the next piece goes on with the text before it
        self.went_on = 0         # the times Claude Code went on with a cut answer

    def feed(self, message) -> list[str]:
        sdk = self._sdk
        if _goes_on(sdk, message):
            self._joins = True
            self.went_on += 1
            return []
        if isinstance(message, sdk.StreamEvent):
            event = message.event or {}
            kind = event.get("type")
            if kind == "content_block_start" and (event.get("content_block") or {}).get("type") == "text":
                self._new_block = True
            elif kind == "content_block_delta" and (event.get("delta") or {}).get("type") == "text_delta":
                text = event["delta"].get("text") or ""
                if text:
                    self._deltas = True
                    return [self._piece(text)]
            return []
        if not isinstance(message, sdk.AssistantMessage) or getattr(message, "error", None) == MAX_OUTPUT_ERROR:
            return []  # Claude Code's words in place of the rest of an answer cut at its length are no part of it
        pieces = []
        if not self._deltas:
            for block in message.content:
                if isinstance(block, sdk.TextBlock) and block.text:
                    self._new_block = True
                    pieces.append(self._piece(block.text))
        self._deltas = False
        return pieces

    def _piece(self, text: str) -> str:
        sep = "\n\n" if self._new_block and self._sent and not self._joins else ""
        self._new_block, self._sent, self._joins = False, True, False
        return sep + text


async def stream_complete(messages: Sequence[dict], *, model: str, token: str, lane: str = "chat",
                          answer_tokens: Optional[int] = None) -> AsyncIterator[Any]:
    """One plain completion as it is written: yields the text pieces (str) and, while its run has no slot, Queued; then the
    Completion. A run's error says in `started` whether Claude Code had sent anything."""
    reason = unavailable_reason()
    if reason:
        raise ClaudeCodeError(reason)
    sdk = _sdk()
    system_prompt, prompt = prompt_of(messages)
    pieces = _TextPieces(sdk)
    stop = _Stop()
    queue: asyncio.Queue = asyncio.Queue()
    done = object()
    started = False

    def on_message(message) -> None:
        nonlocal started
        started = True
        for piece in pieces.feed(message):
            queue.put_nowait(("text", piece))

    def on_wait(waiting: bool) -> None:
        queue.put_nowait(("queued", Queued(waiting)))

    async def pump() -> None:
        stderr: deque = deque(maxlen=STDERR_LINES)
        try:
            with tempfile.TemporaryDirectory(prefix="kubeast-cc-") as workdir:
                options = _options(sdk, model=model, system_prompt=system_prompt, token=token, workdir=workdir,
                                   stderr=stderr.append, partial=True, answer_tokens=answer_tokens)
                queue.put_nowait((done, await _run(sdk, prompt, options, on_message, stderr, lane, on_wait, stop)))
        except Exception as e:  # handed to the consumer; cancellation is not caught
            queue.put_nowait((done, e))

    task = asyncio.create_task(pump())
    sent: list[str] = []
    try:
        while True:
            kind, value = await queue.get()
            if kind is done:
                if isinstance(value, Exception):
                    value.started = started
                    raise value
                if stop.cut(value) or pieces.went_on:  # the whole answer as it was sent (Completion.finish_reason)
                    yield Completion(text="".join(sent), usage=usage_of(value.usage),
                                     finish_reason="length" if stop.cut(value) else "stop")
                    return
                text = str(value.result or "".join(sent))
                if not sent and text:
                    yield text  # nothing came in pieces
                yield Completion(text=text, usage=usage_of(value.usage))
                return
            if kind == "text":
                sent.append(value)
            yield value
    finally:
        if not task.done():
            task.cancel()  # the SDK stops the CLI when its query is cancelled


def _usage_ns(usage: Optional[dict]):
    u = dict(usage or {})
    details = SimpleNamespace(**u.pop("prompt_tokens_details", {}))
    return SimpleNamespace(**u, prompt_tokens_details=details)


class _Completions:
    """chat.completions for the provider adapter: plain completions only. A turn with tools goes through
    ClaudeCodeChat.turn (the chat, app.services.ai.tool_turn); a caller that sends tools here is refused."""

    def __init__(self, model: str, token: str, answer_tokens: Optional[int] = None):
        self._model, self._token, self._answer_tokens = model, token, answer_tokens

    async def create(self, *, messages, model: Optional[str] = None, tools=None, stream: bool = False, **_ignored):
        """A call's own max_tokens is the chat's default when the setting names none (limits.answer_tokens): the
        setting's answer length, given at construction, is what reaches Claude Code."""
        if tools:
            raise ClaudeCodeError("the Claude subscription provider runs tools only in the AI chat")
        if not stream:
            done = await complete(messages, model=model or self._model, token=self._token, answer_tokens=self._answer_tokens)
            message = SimpleNamespace(content=done.text, tool_calls=None, role="assistant")
            return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason=done.finish_reason, index=0)],
                                   usage=_usage_ns(done.usage), model=model or self._model)

        async def chunks():  # the text as it is written, then the end and the usage, as an API stream ends
            async for item in stream_complete(messages, model=model or self._model, token=self._token,
                                              answer_tokens=self._answer_tokens):
                if isinstance(item, Queued):
                    yield SimpleNamespace(choices=[], usage=None, queued=item.waiting)
                    continue
                if isinstance(item, Completion):  # "length": cut after Claude Code went on with it (_Stop)
                    end = SimpleNamespace(content=None, tool_calls=None, role=None)
                    yield SimpleNamespace(choices=[SimpleNamespace(delta=end, finish_reason=item.finish_reason, index=0)],
                                          usage=None)
                    yield SimpleNamespace(choices=[], usage=_usage_ns(item.usage))
                    return
                delta = SimpleNamespace(content=item, tool_calls=None, role="assistant")
                yield SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason=None, index=0)], usage=None)
        return chunks()


@dataclass
class TurnResult:
    text: str = ""                 # the text after the last tool call (the investigator's report)
    parts: list = field(default_factory=list)  # the turn in order: ("text", str) / ("tool", call_id) — the saved answer
    tool_calls: int = 0
    turns: int = 0                 # the model responses seen: a response's tool calls share its number
    finish_reason: Optional[str] = None  # stop, max_turns, or length: the last answer stopped at its length (_Stop)
    cc_turns: int = 0              # Claude Code's own turn count: its result's num_turns, which the dev-r8 record shows runs past a run's max_turns without a cut (its limit is assumed to count model responses, not read from its source) (the usage lines when it gives none), one less on a run cut at max_turns
    usage: Optional[dict] = None
    calls: list = field(default_factory=list)  # the run's usage one line per model response (calls_of); their sum is `usage`


def tool_schema(parameters: Any) -> dict:
    """A chat tool's parameters as the SDK takes a JSON Schema (it needs type and properties)."""
    schema = dict(parameters) if isinstance(parameters, dict) else {}
    schema.setdefault("type", "object")
    if not isinstance(schema.get("properties"), dict):
        schema["properties"] = {}
    return schema


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


class ClaudeCodeChat:
    def __init__(self, model: str, token: str, answer_tokens: Optional[int] = None):
        """`answer_tokens`: the model setting's own answer length (limits.own_answer_tokens), for every run."""
        self.model, self._token, self._answer_tokens = model, token, answer_tokens
        self.chat = SimpleNamespace(completions=_Completions(model, token, answer_tokens))

    async def complete(self, messages: Sequence[dict], *, lane: str = "chat") -> Completion:
        return await complete(messages, model=self.model, token=self._token, lane=lane, answer_tokens=self._answer_tokens)

    async def turn(self, *, messages: Sequence[dict], tools: Sequence[dict], run_tool: ToolRunner,
                   out: TurnResult, model: Optional[str] = None, turn_limit: Optional[int] = None,
                   lane: str = "chat") -> AsyncIterator[str]:
        """One chat turn: yields the chat's SSE events (answer text; for each tool call a `function` event,
        then whatever run_tool returns) and fills `out`. Raises ClaudeCodeError when the run fails.
        turn_limit caps the model turns (default AI_CLAUDE_CODE_MAX_TURNS)."""
        reason = unavailable_reason()
        if reason:
            raise ClaudeCodeError(reason)
        sdk = _sdk()
        system_prompt, prompt = prompt_of(messages)
        queue: asyncio.Queue = asyncio.Queue()
        done = object()
        # A response arrives as several assistant messages (text, each tool call); the next response starts
        # with the first one after a tool result. Its number is what the API-key path calls the iteration.
        state = {"turn": 0, "fresh": True}

        def handler_for(name: str):
            async def handler(args: dict) -> dict:
                call_id = out.tool_calls  # numbered at the start, so calls made at once keep their own number
                out.tool_calls += 1
                args = args if isinstance(args, dict) else {}
                queue.put_nowait(("call", call_id))  # where the call stands among the text, for the saved answer
                # the chat shows the call at once, and saves a stopped answer from this event
                queue.put_nowait(("sse", _sse({"function": name, "args": shown_tool_args(name, args), "call_id": call_id})))
                events, text = await run_tool(name, args, max(1, state["turn"]), call_id)
                state["fresh"] = True
                for event in events:
                    queue.put_nowait(("sse", event))
                queue.put_nowait(("tool", None))
                return {"content": [{"type": "text", "text": text}]}
            return handler

        sdk_tools, names = [], []
        for entry in tools:
            fn = entry.get("function") or {}
            name = fn.get("name")
            if not name or name in names:
                continue
            names.append(name)
            sdk_tools.append(sdk.tool(name, fn.get("description") or "", tool_schema(fn.get("parameters")))(handler_for(name)))
        server = sdk.create_sdk_mcp_server(TOOL_SERVER, "1.0.0", sdk_tools) if sdk_tools else None
        pieces = _TextPieces(sdk)
        stop = _Stop()
        spent = _Spent()

        def on_message(message) -> None:
            if _goes_on(sdk, message):
                state["fresh"] = True  # the response that goes on with a cut answer is a model call, as num_turns counts it
            elif isinstance(message, sdk.AssistantMessage) and state["fresh"]:
                state["turn"], state["fresh"] = state["turn"] + 1, False
            for piece in pieces.feed(message):
                queue.put_nowait(("text", piece))

        def on_wait(waiting: bool) -> None:  # both chats show a waiting line from true to false
            queue.put_nowait(("sse", _sse({"queued": waiting})))

        async def pump() -> None:
            stderr: deque = deque(maxlen=STDERR_LINES)
            try:
                with tempfile.TemporaryDirectory(prefix="kubeast-cc-") as workdir:
                    options = _options(sdk, model=model or self.model, system_prompt=system_prompt, token=self._token,
                                       workdir=workdir, server=server, allowed=[TOOL_PREFIX + n for n in names],
                                       turns=turn_limit or max_turns(), stderr=stderr.append, partial=True,
                                       answer_tokens=self._answer_tokens)
                    queue.put_nowait((done, await _run(sdk, prompt, options, on_message, stderr, lane, on_wait, stop, spent)))
            except Exception as e:  # handed to the consumer; cancellation is not caught
                queue.put_nowait((done, e))

        task = asyncio.create_task(pump())
        answer = ""
        segment = ""  # text since the last tool call
        try:
            while True:
                kind, value = await queue.get()
                if kind is done:
                    if segment.strip():
                        out.parts.append(("text", segment))
                    if isinstance(value, Exception):
                        raise value
                    out.usage = usage_of(value.usage)
                    out.calls = calls_of(spent, value.usage)
                    out.turns = state["turn"]  # Claude Code's num_turns counts one more on a run cut at max_turns
                    counted = getattr(value, "num_turns", None)
                    counted = counted if isinstance(counted, int) and not isinstance(counted, bool) else len(out.calls)
                    out.cc_turns = max(0, counted - 1) if value.subtype == "error_max_turns" else max(0, counted)
                    if value.subtype == "error_max_turns":
                        out.finish_reason, out.text = "max_turns", ""
                    elif stop.cut(value):  # what it wrote after its last call, not the error Claude Code put after it
                        out.finish_reason, out.text = "length", answer
                    else:  # the result holds the last response's text alone: an answer Claude Code went on with is `answer`
                        out.finish_reason = "stop"
                        out.text = answer if pieces.went_on else str(value.result or answer)
                    return
                if kind == "text":  # a piece carries its paragraph break; the saved answer starts without one
                    answer = answer + value if answer else value.lstrip("\n")
                    segment = segment + value if segment else value.lstrip("\n")
                    yield _sse({"content": value})
                elif kind == "call":
                    if segment.strip():
                        out.parts.append(("text", segment))
                    segment = ""
                    out.parts.append(("tool", value))
                elif kind == "tool":
                    answer = ""  # out.text is what comes after the last tool call
                else:
                    yield value
        finally:
            if not task.done():
                task.cancel()  # the SDK stops the CLI when its query is cancelled


async def test_connection(model: str, token: str, answer_tokens: Optional[int] = None) -> dict:
    """Admin → AI Models "Test": one tiny completion through Claude Code, with the answer length the setting would save."""
    try:
        done = await complete([{"role": "user", "content": "Reply with exactly the word: ok"}], model=model, token=token,
                              answer_tokens=answer_tokens)
    except ClaudeCodeError as e:
        return {"success": False, "message": str(e)}
    return {"success": True, "model": model, "message": f"Connection successful ({done.text.strip()[:20]})"}
