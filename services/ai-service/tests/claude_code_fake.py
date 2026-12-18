"""A stand-in Claude Agent SDK (claude_agent_sdk 0.2.187, which runs Claude Code 2.1.330) that sends each model response as
the SDK documents it (code.claude.com/docs/en/agent-sdk/streaming-output, "Message flow"): with include_partial_messages a
StreamEvent message_start (the response's id and usage), each block's start, its deltas, the block's AssistantMessage and
its stop, then message_delta (stop reason, output tokens) and message_stop; without it the AssistantMessages alone. Each
AssistantMessage carries the response's message_id and its usage (agent-sdk/cost-tracking: output_tokens is the placeholder
the API gave at message_start), and the ResultMessage its stop_reason and usage. A tool call is answered by the handler the
provider registered, as Claude Code asks the in-process tool server, and its answer comes back as a UserMessage of a
ToolResultBlock. No model is called.

Script items: Response(...) · Raw(message) (any message as it is) · Result(...) · Raise(exception) · ("sleep", seconds) ·
Stderr(line) (a line Claude Code writes to stderr, given to the options' stderr reader) · GoOn() and GiveUp(), what Claude Code 2.1.330 sends after a response cut at its length (probed against a stand-in API:
its word to go on, three times at most, then its message in place of the rest)."""
from __future__ import annotations

import asyncio
import json
import sys
import types
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Optional

from app.services import claude_code


@dataclass
class TextBlock:
    text: str


@dataclass
class ToolUseBlock:
    name: str
    input: dict
    id: str = "toolu_1"


@dataclass
class AssistantMessage:
    content: list
    model: str = "claude-haiku-5-5"
    parent_tool_use_id: Optional[str] = None
    error: Optional[str] = None
    usage: Optional[dict] = None
    message_id: Optional[str] = None
    stop_reason: Optional[str] = None


@dataclass
class ToolResultBlock:
    tool_use_id: str
    content: Any = None
    is_error: Optional[bool] = None


@dataclass
class UserMessage:
    content: Any
    uuid: str = "u"
    parent_tool_use_id: Optional[str] = None
    tool_use_result: Any = None


@dataclass
class StreamEvent:
    event: dict
    uuid: str = "u"
    session_id: str = "s"
    parent_tool_use_id: Optional[str] = None


@dataclass
class RateLimitEvent:
    rate_limit_info: SimpleNamespace
    uuid: str = "u"
    session_id: str = "s"


@dataclass
class ResultMessage:
    subtype: str
    is_error: bool
    num_turns: int
    result: Optional[str] = None
    usage: Optional[dict] = None
    errors: Optional[list] = None
    api_error_status: Optional[int] = None
    stop_reason: Optional[str] = None


@dataclass
class Response:
    """One model response: its text (as `pieces` of deltas, or one piece), its tool calls, how it stopped and its usage
    (input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens; None: the API gave none)."""
    text: str = ""
    calls: list = field(default_factory=list)
    stop: str = "end_turn"
    usage: Optional[dict] = None
    id: str = "msg_1"
    pieces: Optional[list] = None
    delta: bool = True  # message_delta comes (a cut stream can leave it out)


@dataclass
class Raw:
    message: Any


@dataclass
class Raise:
    error: BaseException


@dataclass
class Stderr:
    line: str


def Result(subtype="success", *, is_error=False, num_turns=1, result=None, usage=None, stop_reason=None, errors=None,
           status=None) -> ResultMessage:
    return ResultMessage(subtype=subtype, is_error=is_error, num_turns=num_turns, result=result, usage=usage,
                         errors=errors, api_error_status=status, stop_reason=stop_reason)


GO_ON = ("Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought "
         "if that is where the cut happened. Break remaining work into smaller pieces.")
GAVE_UP = ("API Error: Claude's response exceeded the 128000 output token maximum. To configure this behavior, set the "
           "CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.")


def GoOn() -> Raw:
    """Claude Code's word to go on after a response that stopped at max_tokens: a user message of one text block."""
    return Raw(UserMessage(content=[TextBlock(GO_ON)]))


def GiveUp() -> Raw:
    """Claude Code's message in place of the rest once it has gone on three times; its result is then
    Result(is_error=True, result=GAVE_UP, stop_reason="stop_sequence")."""
    return Raw(AssistantMessage(content=[TextBlock(GAVE_UP)], model="<synthetic>", error="max_output_tokens"))


def _placeholder(usage: Optional[dict]) -> Optional[dict]:
    """The usage an AssistantMessage carries: the response's input and cache tokens, output_tokens as at message_start."""
    if usage is None:
        return None
    return {**usage, "output_tokens": 1}


def make_sdk(script):
    """The module; state["options"] holds each run's (prompt, options), state["log"] each run's ("in"|"out", prompt),
    state["tool_results"] what each handler answered."""
    sdk = types.ModuleType("claude_agent_sdk")
    sdk.TextBlock, sdk.ToolUseBlock, sdk.AssistantMessage, sdk.ResultMessage = TextBlock, ToolUseBlock, AssistantMessage, ResultMessage
    sdk.StreamEvent, sdk.RateLimitEvent, sdk.UserMessage, sdk.ToolResultBlock = StreamEvent, RateLimitEvent, UserMessage, ToolResultBlock
    state = {"options": [], "log": [], "tool_results": []}
    runs = [list(script)] if not script or not isinstance(script[0], list) else [list(s) for s in script]

    class ClaudeAgentOptions:
        def __init__(self, **kw):
            self.__dict__.update(kw)

    def tool(name, description, schema):
        def deco(fn):
            return SimpleNamespace(name=name, description=description, input_schema=schema, handler=fn)
        return deco

    def create_sdk_mcp_server(name, version, tools):
        return {"type": "sdk", "name": name, "tools": {t.name: t for t in tools}}

    async def query(*, prompt, options):
        state["options"].append((prompt, options))
        state["log"].append(("in", prompt))
        partial = getattr(options, "include_partial_messages", False)
        steps = runs.pop(0) if len(runs) > 1 else runs[0]
        try:
            for step in steps:
                if isinstance(step, Response):
                    if partial:
                        yield StreamEvent({"type": "message_start", "message": {"id": step.id, "usage": _placeholder(step.usage)}})
                    index = 0
                    if step.text:
                        if partial:
                            yield StreamEvent({"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}})
                            for piece in step.pieces or [step.text]:
                                yield StreamEvent({"type": "content_block_delta", "index": index,
                                                   "delta": {"type": "text_delta", "text": piece}})
                        yield AssistantMessage(content=[TextBlock(step.text)], usage=_placeholder(step.usage), message_id=step.id)
                        if partial:
                            yield StreamEvent({"type": "content_block_stop", "index": index})
                        index += 1
                    for n, (name, args) in enumerate(step.calls):
                        if partial:
                            yield StreamEvent({"type": "content_block_start", "index": index,
                                               "content_block": {"type": "tool_use", "name": name, "id": f"toolu_{n}"}})
                        yield AssistantMessage(content=[ToolUseBlock(name, args, f"toolu_{n}")], usage=_placeholder(step.usage),
                                               message_id=step.id)
                        if partial:
                            yield StreamEvent({"type": "content_block_stop", "index": index})
                        index += 1
                    if partial and step.delta:
                        out = {"output_tokens": step.usage["output_tokens"]} if step.usage else {}
                        yield StreamEvent({"type": "message_delta", "delta": {"stop_reason": step.stop}, "usage": out})
                    if partial:
                        yield StreamEvent({"type": "message_stop"})
                    server = options.mcp_servers.get(claude_code.TOOL_SERVER) if step.calls else None
                    for n, (name, args) in enumerate(step.calls):
                        answer = await server["tools"][name].handler(args)
                        state["tool_results"].append(answer)
                        yield UserMessage(content=[ToolResultBlock(f"toolu_{n}", answer.get("content"))], tool_use_result=answer)
                elif isinstance(step, Raw):
                    yield step.message
                elif isinstance(step, ResultMessage):
                    yield step
                elif isinstance(step, Raise):
                    raise step.error
                elif isinstance(step, Stderr):
                    options.stderr(step.line)
                elif isinstance(step, tuple) and step[0] == "sleep":
                    await asyncio.sleep(step[1])
        finally:
            state["log"].append(("out", prompt))

    sdk.ClaudeAgentOptions, sdk.tool, sdk.create_sdk_mcp_server, sdk.query = ClaudeAgentOptions, tool, create_sdk_mcp_server, query
    sdk.state = state
    return sdk


def install(monkeypatch, script):
    """The stand-in as claude_agent_sdk, the provider on with fresh lanes (the install's slots: test_claude_code.slots_db)."""
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", True, raising=False)
    monkeypatch.setattr(claude_code, "_semaphores", {})
    sdk = make_sdk(script)
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", sdk)
    return sdk


def options_of(sdk) -> list:
    """Each run's options as JSON-able values: the run's own folder as <workdir>, the env without the inherited values it
    blanks (they are this machine's), the tool server as its tools' names, the stderr reader as a flag."""
    out = []
    for prompt, options in sdk.state["options"]:
        kw = dict(vars(options))
        work = kw.get("cwd")
        env = {k: ("<workdir>" if v == work else v) for k, v in (kw.pop("env") or {}).items() if v}
        servers = {name: sorted(server["tools"]) for name, server in (kw.pop("mcp_servers") or {}).items()}
        kw["cwd"] = "<workdir>" if work else work
        kw["stderr"] = kw.get("stderr") is not None
        sent = prompt if isinstance(prompt, str) else prompt.message()
        out.append({"prompt": sent, "options": kw, "env": env, "servers": servers})
    return json.loads(json.dumps(out, default=str))


def prompts_of(sdk) -> list:
    return [p if isinstance(p, str) else p.message() for kind, p in sdk.state["log"] if kind == "in"]


QUESTION = "Show me the pods of ordering."
OFFERED = ("k8s_get_resources", "k8s_describe_resource", "k8s_get_pod_logs")


def answers(tool, args):
    return json.dumps({"tool": tool, "args": args, "items": ["ordering-api-1"]})


async def chat(monkeypatch, sdk_script, *, question=QUESTION, offered=OFFERED, model_options=None, env=None,
               answer_tokens=None):
    """One AI Chat turn on a Claude subscription: the real ClaudeCodeChat over the stand-in SDK, the real chat stream, the
    tools answering from `answers`; every AI switch off unless `env` sets it. (events, saved messages, audit rows, the
    tools run, the stand-in sdk)."""
    from app.services.ai import streaming
    from app.services.ai import tools as catalog
    from tests.test_chat_turn_edges import parsed
    from tests.test_v079_switches_off import V079_SWITCHES

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("AI_DEBUG_DUMP", raising=False)
    for name, value in (env or {}).items():
        monkeypatch.setenv(name, value)
    sdk = install(monkeypatch, sdk_script)
    saved, rows, ran = [], [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append(json.loads(json.dumps({"role": role, "content": content, **kw}, default=str)))

        async def get_messages(self, sid):
            return [SimpleNamespace(role="user", content=question)]

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            pass

        async def update_session_title(self, sid, title):
            pass

    async def get_db_service():
        return DB()

    async def audit(**kw):
        rows.append(json.loads(json.dumps(kw, default=str)))
        return True

    async def ready():
        return True, None

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    async def execute(tool, tool_args, ctx):
        ran.append((tool, dict(tool_args)))
        return answers(tool, tool_args)

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", audit)
    monkeypatch.setattr("app.services.audit_writer.audit_ready", ready)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    tools = [t for t in catalog.module_tools() if t["function"]["name"] in offered]
    real = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t",
                                      **({} if answer_tokens is None else {"answer_tokens": answer_tokens}))
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="claude-code", user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=real.chat, claude_code=real), options=dict(model_options or {}),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
    )
    out = SimpleNamespace(events=[], saved=saved, rows=rows, ran=ran, sdk=sdk)
    async for event in streaming.session_chat_stream(service, "s1", question, audit_actor={"user_id": "u1", "email": "u1@example.test"}):
        out.events += parsed([event])
    assert out.events[-1] == "[DONE]", out.events
    return out


def without_times(value):
    if isinstance(value, dict):
        # the incident brief's record (it holds `given`) also leaves out what the thirteenth bundle added to it: `room`,
        # `current_pods`, and an empty `cut` (the brief's text is held apart, by `sent` and the requests)
        brief_record = "given" in value and "reads" in value
        skip = ("duration_ms", "seconds") + (("room", "current_pods") if brief_record else ())
        return {k: without_times(v) for k, v in value.items() if k not in skip and not (brief_record and k == "cut" and v == "")}
    if isinstance(value, list):
        return [without_times(v) for v in value]
    return value


def complete_row(turn) -> dict:
    (row,) = [r for r in turn.rows if r["action"] == "ai.chat.complete"]
    return row


def answer_row(turn) -> dict:
    (row,) = [m for m in turn.saved if m["role"] == "assistant"]
    return row


def shown(turn) -> str:
    return "".join(e.get("content", "") for e in turn.events if isinstance(e, dict))


def env_of(sdk, run=-1) -> dict:
    return dict(vars(sdk.state["options"][run][1])["env"])
