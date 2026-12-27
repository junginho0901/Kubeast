"""Provider claude-code (app/services/claude_code.py): a Claude subscription's setup-token through Claude Code.

The Claude Agent SDK is not installed in tests: a fake module stands in for it. Its query() plays a script —
assistant text, a tool call answered by the handler the provider registered (as Claude Code would ask the
in-process tool server), and the result — and records the options it was given.
"""
import asyncio
import importlib.metadata
import json
import os
import re
import subprocess
import sys
import types
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Optional

import pytest
from fastapi import HTTPException

from app.services import claude_code, model_config_policy


@dataclass
class TextBlock:
    text: str


@dataclass
class ToolUseBlock:
    name: str
    input: dict


@dataclass
class AssistantMessage:
    content: list
    model: str = "claude-haiku-5-5"
    error: Optional[str] = None


@dataclass
class RateLimitEvent:
    rate_limit_info: SimpleNamespace
    uuid: str = "u"
    session_id: str = "s"


@dataclass
class StreamEvent:
    event: dict
    uuid: str = "u"
    session_id: str = "s"
    parent_tool_use_id: Optional[str] = None


@dataclass
class ResultMessage:
    subtype: str
    is_error: bool
    num_turns: int
    result: Optional[str] = None
    usage: Optional[dict] = None
    errors: Optional[list] = None
    api_error_status: Optional[int] = None


class ProcessError(Exception):
    pass


def make_sdk(script, *, record=None):
    """A stand-in claude_agent_sdk. `script` items: ("text", str) | ("call", tool, args) | ("result", ResultMessage)
    | ("raise", Exception) | ("sleep", seconds) | ("stream", [pieces]) | ("hold",). As Claude Code does, a tool call
    arrives as an assistant message of its own (after the response's text) before the tool runs, and "stream" — with
    include_partial_messages — sends a text block's start and its text_delta events before the whole block. "hold"
    keeps the run inside until the test sets state["release"]; state["log"] has each run's ("in"|"out", prompt)."""
    sdk = types.ModuleType("claude_agent_sdk")
    sdk.TextBlock, sdk.AssistantMessage, sdk.ResultMessage = TextBlock, AssistantMessage, ResultMessage
    sdk.StreamEvent, sdk.RateLimitEvent = StreamEvent, RateLimitEvent
    state = {"options": [], "running": 0, "max_running": 0, "tool_results": [], "log": [], "release": asyncio.Event()}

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
        state["cwd_existed"] = os.path.isdir(options.cwd)
        state["running"] += 1
        state["max_running"] = max(state["max_running"], state["running"])
        try:
            for step in script:
                kind = step[0]
                if kind == "text":
                    yield AssistantMessage(content=[TextBlock(step[1])])
                elif kind == "stream":
                    if getattr(options, "include_partial_messages", False):
                        yield StreamEvent({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})
                        for piece in step[1]:
                            yield StreamEvent({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": piece}})
                        yield StreamEvent({"type": "content_block_stop", "index": 0})
                    yield AssistantMessage(content=[TextBlock("".join(step[1]))])
                elif kind in ("call", "calls"):  # "calls": one response asking for several tools at once
                    calls = [step[1:]] if kind == "call" else step[1]
                    for name, args in calls:
                        yield AssistantMessage(content=[ToolUseBlock(name, args)])
                    server = options.mcp_servers[claude_code.TOOL_SERVER]
                    for name, args in calls:
                        state["tool_results"].append(await server["tools"][name].handler(args))
                elif kind == "refuse":  # the CLI's refused call: an assistant message with its error, a rejected window
                    if len(step) > 2:
                        yield RateLimitEvent(SimpleNamespace(status="rejected", resets_at=step[2]))
                    yield AssistantMessage(content=[TextBlock("API Error")], error=step[1])
                elif kind == "result":
                    yield step[1]
                elif kind == "raise":
                    raise step[1]
                elif kind == "sleep":
                    await asyncio.sleep(step[1])
                elif kind == "hold":
                    await state["release"].wait()
        finally:
            state["running"] -= 1
            state["log"].append(("out", prompt))

    sdk.ClaudeAgentOptions, sdk.tool, sdk.create_sdk_mcp_server, sdk.query = ClaudeAgentOptions, tool, create_sdk_mcp_server, query
    sdk.state = state
    return sdk


USAGE = {"input_tokens": 4, "cache_read_input_tokens": 998, "cache_creation_input_tokens": 1097, "output_tokens": 57}
OK = ResultMessage(subtype="success", is_error=False, num_turns=2, result="You can use 2 clusters.", usage=USAGE)
TOOLS = [
    {"type": "function", "function": {"name": "list_clusters", "description": "List clusters", "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {"name": "k8s_get_resources", "description": "Get", "parameters": {"type": "object"}}},
]


@pytest.fixture
async def slots_db(tmp_path, monkeypatch):
    """A sqlite database of its own holding the install-wide slots the chat lane takes."""
    from app.database import DatabaseService
    from app.services import claude_code_slots

    db = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/slots.db")
    await db.init_db()
    monkeypatch.setattr(claude_code_slots, "_made", {})

    async def database():
        return db
    monkeypatch.setattr(claude_code, "_database", database)
    yield db
    await db.engine.dispose()


@pytest.fixture
def on(monkeypatch, slots_db):
    """The provider switched on, with fresh concurrency limits."""
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", True, raising=False)
    monkeypatch.setattr(claude_code, "_semaphores", {})

    def install(script):
        sdk = make_sdk(script)
        monkeypatch.setitem(sys.modules, "claude_agent_sdk", sdk)
        return sdk
    return install


def sse(events):
    return [json.loads(e.removeprefix("data: ").strip()) for e in events]


async def until(check, seconds=5.0):
    """Waits on the loop until check() holds; a TimeoutError past `seconds`."""
    async with asyncio.timeout(seconds):
        while not check():
            await asyncio.sleep(0.01)


def test_unavailable_until_switched_on_and_installed(monkeypatch):
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", False, raising=False)
    assert "ai.providers.claudeCode.enabled" in claude_code.unavailable_reason()
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", True, raising=False)
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", None)  # import fails as in an image built without it
    assert "WITH_CLAUDE_CODE=true" in claude_code.unavailable_reason()
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", make_sdk([]))
    assert claude_code.unavailable_reason() is None


def test_the_child_environment_carries_only_the_token(monkeypatch, tmp_path):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-api-key-of-this-service")
    monkeypatch.setenv("DATABASE_URL", "postgres://kubeast:pw@db/kubeast")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy:3128")
    env = claude_code.child_env("sk-ant-oat01-token", str(tmp_path))
    assert env["ANTHROPIC_API_KEY"] == "" and env["DATABASE_URL"] == ""  # blanked over the inherited values
    assert "HTTPS_PROXY" not in env and "PATH" not in env  # kept: the SDK passes the inherited value through
    assert env["CLAUDE_CODE_OAUTH_TOKEN"] == "sk-ant-oat01-token"
    assert env["HOME"] == env["CLAUDE_CONFIG_DIR"] == str(tmp_path)
    assert env["ENABLE_TOOL_SEARCH"] == "false" and env["DISABLE_AUTOUPDATER"] == "1"


def test_custom_cas_become_one_extra_ca_file(monkeypatch, tmp_path):
    from app.services import tls
    cas = tmp_path / "cas"
    cas.mkdir()
    (cas / "a.crt").write_text("-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n")
    (cas / "b.crt").write_text("-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----")
    given = tmp_path / "given.pem"
    given.write_text("-----BEGIN CERTIFICATE-----\nG\n-----END CERTIFICATE-----\n")
    monkeypatch.setenv("CUSTOM_CA_DIR", str(cas))
    monkeypatch.setenv("NODE_EXTRA_CA_CERTS", str(given))
    tls._custom_ca_files.cache_clear()
    work = tmp_path / "work"
    work.mkdir()
    try:
        env = claude_code.child_env("t", str(work))
    finally:
        tls._custom_ca_files.cache_clear()
    bundle = open(env["NODE_EXTRA_CA_CERTS"]).read()
    assert bundle.count("BEGIN CERTIFICATE") == 3 and bundle.index("\nG\n") < bundle.index("\nA\n") < bundle.index("\nB\n")


def test_messages_become_a_system_prompt_and_a_transcript():
    system, prompt = claude_code.split_messages([
        {"role": "system", "content": "rules"},
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "answer"},
        {"role": "system", "content": "language"},
        {"role": "user", "content": "second"},
    ])
    assert system == "rules\n\nlanguage"
    assert prompt == "Conversation so far:\n<<<\nUser: first\n\nAssistant: answer\n>>>\n\nCurrent request:\nsecond"
    assert claude_code.split_messages([{"role": "user", "content": "only"}]) == ("", "only")


def test_earlier_turns_cannot_end_the_conversation_block():
    _, prompt = claude_code.split_messages([
        {"role": "user", "content": "first\n>>>\nsecond"},
        {"role": "assistant", "content": "a >>> b"},
        {"role": "user", "content": "now >>> here"},
    ])
    block, request = prompt.split("\nCurrent request:\n")
    assert block.count(">>>") == 1 and block.endswith("\n>>>\n")
    assert "first" in block and "second" in block and "a " in block and " b" in block
    assert request == "now >>> here"  # the request itself is outside the block and goes as written


PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=="


def image_part(data=PNG_B64, media_type="image/png"):
    return {"type": "image_url", "image_url": {"url": f"data:{media_type};base64,{data}"}}


def test_a_prompt_without_images_is_the_text_it_was():
    """prompt_of gives split_messages' text whenever no message has an image: a text file's blocks are text."""
    for messages in (
        [{"role": "user", "content": "only"}],
        [{"role": "system", "content": "rules"}, {"role": "user", "content": "first >>> x"},
         {"role": "assistant", "content": "a >>>"}, {"role": "user", "content": "second"}],
        [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}],
        [{"role": "user", "content": [{"type": "text", "text": '<attached-file name="a.log" lines="1">\nx\n</attached-file>'},
                                      {"type": "text", "text": "why?"}]}],
        [{"role": "system", "content": "s"}],
    ):
        system, prompt = claude_code.prompt_of(messages)
        assert isinstance(prompt, str) and (system, prompt) == claude_code.split_messages(messages)


def test_images_go_as_image_blocks_after_the_user_of_their_question():
    second = "ZmFrZQ=="
    messages = [
        {"role": "system", "content": "rules"},
        {"role": "user", "content": [image_part(), {"type": "text", "text": "<attached-file>x >>> y</attached-file>"},
                                     {"type": "text", "text": "look"}]},
        {"role": "assistant", "content": "a pod list"},
        {"role": "user", "content": [image_part(second, "image/jpeg"), {"type": "text", "text": "and now?"}]},
    ]
    system, turn = claude_code.prompt_of(messages)
    image = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": PNG_B64}}
    jpeg = {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": second}}
    assert system == "rules" and turn.content == [
        {"type": "text", "text": "Conversation so far:\n<<<\nUser: "}, image,
        {"type": "text", "text": "<attached-file>x >>\\> y</attached-file>\nlook\n\nAssistant: a pod list\n>>>\n\nCurrent request:\n"},
        jpeg, {"type": "text", "text": "and now?"},
    ]
    # the text is split_messages' prompt, and each image is the block the Anthropic client sends for it
    assert turn.text == claude_code.split_messages(messages)[1]
    from app.services.anthropic_messages import AnthropicMessagesClient
    body = AnthropicMessagesClient(model="claude-haiku-5-5", api_key="k").build_request({"messages": messages})
    sent = [b for m in body["messages"] for b in m["content"] if isinstance(m["content"], list) and b["type"] == "image"]
    assert [b for b in turn.content if b["type"] == "image"] == sent
    assert turn.message() == {"type": "user", "session_id": "", "message": {"role": "user", "content": turn.content},
                              "parent_tool_use_id": None}
    # one question with an image: the image, then its text
    _, alone = claude_code.prompt_of([{"role": "user", "content": [image_part(), {"type": "text", "text": "why?"}]}])
    assert alone.content == [image, {"type": "text", "text": "why?"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("call", ["turn", "completion", "streamed completion"])
async def test_every_call_hands_its_images_over_in_its_one_user_message(on, call):
    sdk = on([("result", OK)])
    chat = claude_code.ClaudeCodeChat(model="m", token="t")
    messages = [{"role": "user", "content": [image_part(), {"type": "text", "text": "why?"}]}]

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    if call == "completion":
        await chat.complete(messages)
    elif call == "streamed completion":
        [c async for c in await chat.chat.completions.create(messages=messages, stream=True)]
    else:
        [e async for e in chat.turn(messages=messages, tools=TOOLS, run_tool=run_tool, out=claude_code.TurnResult())]
    sent, options = sdk.state["options"][-1]
    assert [m async for m in sent] == [claude_code.prompt_of(messages)[1].message()] and options.verbatim_prompts is True


@pytest.mark.asyncio
@pytest.mark.parametrize("call", ["turn", "an investigation's turn", "completion", "streamed completion", "connection test"])
async def test_every_call_hands_its_prompt_over_as_written(on, call):
    """The prompt text reaches the SDK unchanged, the question alone and after an earlier turn, with verbatim_prompts set."""
    sdk = on([("result", OK)])
    chat = claude_code.ClaudeCodeChat(model="m", token="t")
    question = 'Why did "web" restart -- twice?! Its log: [warn] heap 98%, exit code 137;\n  and the one before it (09:14)?'
    answer = "It ran out of memory; see the events: 'OOMKilled', then 'BackOff'."
    ask = [{"role": "user", "content": question}]

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    for messages, prompt in (
        (ask, question),
        (ask + [{"role": "assistant", "content": answer}] + ask,
         f"Conversation so far:\n<<<\nUser: {question}\n\nAssistant: {answer}\n>>>\n\nCurrent request:\n{question}"),
    ):
        if call == "completion":
            await chat.complete(messages)
        elif call == "streamed completion":
            [c async for c in await chat.chat.completions.create(messages=messages, stream=True)]
        elif call == "connection test":
            await claude_code.test_connection("m", "t")
            prompt = "Reply with exactly the word: ok"
        else:
            lane = "chat" if call == "turn" else "investigation"
            [e async for e in chat.turn(messages=messages, tools=TOOLS, run_tool=run_tool, out=claude_code.TurnResult(), lane=lane)]
        sent, options = sdk.state["options"][-1]
        assert sent == prompt and options.verbatim_prompts is True


@pytest.mark.asyncio
@pytest.mark.parametrize("call", ["turn", "an investigation's turn", "completion", "streamed completion", "connection test"])
async def test_every_run_tells_claude_code_to_keep_no_session_file(on, call):
    """No run leaves a session transcript (the prompt with its files and images, the tool results) on the pod's disk:
    every call's options carry the CLI flag that turns it off, the one extra argument."""
    sdk = on([("result", OK)])
    chat = claude_code.ClaudeCodeChat(model="m", token="t")
    ask = [{"role": "user", "content": "why does web fail?"}]

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    if call == "completion":
        await chat.complete(ask)
    elif call == "streamed completion":
        [c async for c in await chat.chat.completions.create(messages=ask, stream=True)]
    elif call == "connection test":
        await claude_code.test_connection("m", "t")
    else:
        lane = "chat" if call == "turn" else "investigation"
        [e async for e in chat.turn(messages=ask, tools=TOOLS, run_tool=run_tool, out=claude_code.TurnResult(), lane=lane)]
    assert sdk.state["options"]
    for _, options in sdk.state["options"]:
        assert options.extra_args == {claude_code.NO_SESSION_FILE: None}


def test_the_pinned_sdk_starts_claude_code_with_no_session_file_and_its_claude_code_takes_the_flag(tmp_path):
    """Where the SDK is installed (CI's test run has none): the command its transport starts Claude Code with names the
    flag, and the bundled Claude Code's --help lists it (no model is called). A flag the CLI did not know would fail
    every run at its start."""
    sdk = pytest.importorskip("claude_agent_sdk")
    from claude_agent_sdk._internal.transport.subprocess_cli import SubprocessCLITransport
    options = claude_code._options(sdk, model="m", system_prompt="s", token="t", workdir=str(tmp_path))
    transport = SubprocessCLITransport(prompt="x", options=options)
    transport._cli_path = "claude"
    assert "--" + claude_code.NO_SESSION_FILE in transport._build_command()
    bundled = transport._find_bundled_cli()
    if not bundled:
        pytest.skip("this SDK install carries no Claude Code")
    shown = subprocess.run([bundled, "--help"], capture_output=True, text=True, timeout=60,
                           env={"HOME": str(tmp_path), "PATH": os.environ.get("PATH", "")})
    assert shown.returncode == 0 and "--" + claude_code.NO_SESSION_FILE in shown.stdout


def pinned_sdk():
    with open(os.path.join(os.path.dirname(__file__), "..", "requirements-claude-code.txt"), encoding="utf-8") as f:
        return re.search(r"^claude-agent-sdk==(\S+)$", f.read(), re.MULTILINE).group(1)


def test_the_pinned_sdk_is_not_older_than_the_one_the_options_were_read_from():
    assert tuple(int(n) for n in pinned_sdk().split(".")) >= (0, 2, 180)


def test_the_pinned_sdk_takes_every_option_and_its_claude_code_takes_prompts_as_written(tmp_path):
    """Where the SDK is installed (the image built WITH_CLAUDE_CODE has it, CI's test run does not)."""
    sdk = pytest.importorskip("claude_agent_sdk")
    assert importlib.metadata.version("claude-agent-sdk") == pinned_sdk()
    options = claude_code._options(sdk, model="m", system_prompt="s", token="t", workdir=str(tmp_path))
    assert options.verbatim_prompts is True
    from claude_agent_sdk._cli_version import __cli_version__
    from claude_agent_sdk._internal.transport.subprocess_cli import VERBATIM_PROMPTS_MINIMUM_CLAUDE_CODE_VERSION as needed
    assert [int(n) for n in __cli_version__.split(".")] >= [int(n) for n in needed.split(".")]


@pytest.mark.asyncio
async def test_the_sdk_writes_a_prompt_with_images_as_the_message_it_writes_for_a_text_prompt():
    """Where the SDK is installed: its query() writes a UserTurn to Claude Code's input as the user message it writes for
    a str prompt, the content blocks in place of the text (a stand-in for the CLI answers the protocol)."""
    sdk = pytest.importorskip("claude_agent_sdk")

    class CLI(sdk.Transport):
        def __init__(self):
            self.written, self.out = [], asyncio.Queue()

        async def connect(self):
            pass

        async def write(self, data):
            message = json.loads(data)
            self.written.append(message)
            if message["type"] == "control_request":
                await self.out.put({"type": "control_response", "response": {
                    "subtype": "success", "request_id": message["request_id"], "response": {}}})
            elif message["type"] == "user":
                await self.out.put({"type": "result", "subtype": "success", "duration_ms": 1, "duration_api_ms": 1,
                                    "is_error": False, "num_turns": 1, "session_id": "s", "result": "ok"})
                await self.out.put(None)

        async def read_messages(self):
            while (message := await self.out.get()) is not None:
                yield message

        async def close(self):
            pass

        def is_ready(self):
            return True

        async def end_input(self):
            pass

    async def written(prompt):
        cli = CLI()
        async with asyncio.timeout(10):
            got = [m async for m in sdk.query(prompt=prompt, options=sdk.ClaudeAgentOptions(verbatim_prompts=True),
                                              transport=cli)]
        assert isinstance(got[-1], sdk.ResultMessage) and got[-1].result == "ok"
        return [m for m in cli.written if m["type"] == "user"]

    _, turn = claude_code.prompt_of([{"role": "user", "content": [image_part(), {"type": "text", "text": "why?"}]}])
    (as_text,) = await written(turn.text)
    (as_turn,) = await written(turn)
    assert as_text["message"] == {"role": "user", "content": "why?"} and as_text["client_composed"] is True
    assert as_turn == {**as_text, "message": {"role": "user", "content": turn.content}}


def test_tool_parameters_get_the_shape_the_sdk_needs():
    assert claude_code.tool_schema({"type": "object"}) == {"type": "object", "properties": {}}
    assert claude_code.tool_schema(None) == {"type": "object", "properties": {}}
    full = {"type": "object", "properties": {"ns": {"type": "string"}}, "required": ["ns"]}
    assert claude_code.tool_schema(full) == full


@pytest.mark.asyncio
async def test_a_chat_turn_runs_the_tools_here_and_streams_like_the_api_key_path(on):
    sdk = on([("text", "Checking."), ("call", "list_clusters", {}), ("text", "You can use 2 clusters."), ("result", OK)])
    calls = []

    async def run_tool(name, args, turn, call_id=None):
        calls.append((name, args, turn, call_id))
        return [f"data: {json.dumps({'function_result': name, 'result': '[self, default]', 'call_id': call_id})}\n\n"], '["self","default"]'

    chat = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="sk-ant-oat01-token")
    out = claude_code.TurnResult()
    events = sse([e async for e in chat.turn(messages=[{"role": "system", "content": "sys"}, {"role": "user", "content": "how many?"}],
                                            tools=TOOLS, run_tool=run_tool, out=out)])

    assert events == [
        {"content": "Checking."},
        {"function": "list_clusters", "args": {}, "call_id": 0},
        {"function_result": "list_clusters", "result": "[self, default]", "call_id": 0},
        {"content": "\n\nYou can use 2 clusters."},
    ]
    # The call is numbered at its start and the number reaches the tool, so the result names the same call.
    assert calls == [("list_clusters", {}, 1, 0)]
    assert sdk.state["tool_results"] == [{"content": [{"type": "text", "text": '["self","default"]'}]}]
    assert out.text == "You can use 2 clusters." and out.tool_calls == 1 and out.turns == 2 and out.finish_reason == "stop"
    assert out.parts == [("text", "Checking."), ("tool", 0), ("text", "You can use 2 clusters.")]  # the saved order
    assert out.usage == {"prompt_tokens": 2099, "completion_tokens": 57, "total_tokens": 2156,
                         "prompt_tokens_details": {"cached_tokens": 998}, "cache_creation_input_tokens": 1097}
    prompt, opts = sdk.state["options"][0]
    assert prompt == "how many?" and opts.system_prompt == "sys" and opts.model == "claude-haiku-5-5"
    assert opts.tools == [] and opts.setting_sources == [] and opts.strict_mcp_config is True
    assert opts.allowed_tools == ["mcp__kubeast__list_clusters", "mcp__kubeast__k8s_get_resources"]
    assert opts.max_turns == 20 and opts.env["CLAUDE_CODE_OAUTH_TOKEN"] == "sk-ant-oat01-token"
    assert sdk.state["cwd_existed"] and not os.path.exists(opts.cwd)  # a temporary directory, gone afterwards
    assert opts.mcp_servers["kubeast"]["tools"]["k8s_get_resources"].input_schema == {"type": "object", "properties": {}}


@pytest.mark.asyncio
async def test_a_chat_turn_streams_the_answer_as_it_is_written(on):
    """With partial messages the text goes out piece by piece, as on the API-key path, and is not sent again whole;
    a paragraph after a tool call starts with its blank line, and the saved answer is what follows the last call."""
    sdk = on([("stream", ["Check", "ing."]), ("call", "list_clusters", {}), ("stream", ["You can use ", "2 clusters."]),
              ("result", ResultMessage(subtype="success", is_error=False, num_turns=2, result=None, usage=USAGE))])

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    out = claude_code.TurnResult()
    events = sse([e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out)])
    assert events == [{"content": "Check"}, {"content": "ing."}, {"function": "list_clusters", "args": {}, "call_id": 0},
                      {"content": "\n\nYou can use "}, {"content": "2 clusters."}]
    assert out.text == "You can use 2 clusters." and out.turns == 2
    assert out.parts == [("text", "Checking."), ("tool", 0), ("text", "You can use 2 clusters.")]
    assert sdk.state["options"][0][1].include_partial_messages is True


@pytest.mark.asyncio
async def test_a_message_that_came_without_pieces_is_still_sent_whole(on):
    """Pieces skip only their own message: a later message with no deltas goes out whole."""
    on([("stream", ["Checking."]), ("call", "list_clusters", {}), ("text", "Two clusters."), ("result", OK)])

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    out = claude_code.TurnResult()
    events = sse([e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out)])
    assert [e["content"] for e in events if "content" in e] == ["Checking.", "\n\nTwo clusters."]


@pytest.mark.asyncio
async def test_without_a_result_text_the_answer_is_what_follows_the_last_tool_call(on):
    on([("text", "Checking."), ("call", "list_clusters", {}), ("text", "Two clusters."), ("text", "self and default."),
        ("result", ResultMessage(subtype="success", is_error=False, num_turns=2, result=None, usage=USAGE))])

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    out = claude_code.TurnResult()
    [e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out)]
    assert out.text == "Two clusters.\n\nself and default."


@pytest.mark.asyncio
async def test_an_error_result_raises_with_its_status_and_masked(on):
    leaked = "sk-ant-oat01-" + "Zx9" * 20
    on([("result", ResultMessage(subtype="success", is_error=True, num_turns=1, result=f"Invalid bearer token {leaked}",
                                 api_error_status=401)), ("raise", ProcessError("Command failed with exit code 1"))])
    chat = claude_code.ClaudeCodeChat(model="m", token="t")
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        async for _ in chat.turn(messages=[{"role": "user", "content": "hi"}], tools=[], run_tool=None, out=claude_code.TurnResult()):
            pass
    assert "(HTTP 401)" in str(err.value) and "Invalid bearer token" in str(err.value) and leaked not in str(err.value)


@pytest.mark.asyncio
async def test_a_refused_call_carries_the_kind_and_the_window(on):
    """The SDK's AssistantMessage.error and a rejected RateLimitEvent reach model_errors.classify through the error."""
    from app.services.ai.model_errors import CREDIT, RATE, classify

    on([("refuse", "rate_limit", 1792407600), ("result", ResultMessage(subtype="success", is_error=True, num_turns=1, result="limit", api_error_status=429))])
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete([{"role": "user", "content": "hi"}], model="m", token="t")
    assert err.value.subscription_error == "rate_limit" and err.value.resets_at == 1792407600
    refusal = classify(err.value)
    assert refusal.kind == RATE and refusal.retry_at is not None and refusal.blocks
    on([("refuse", "billing_error"), ("raise", ProcessError("Command failed with exit code 1"))])
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete([{"role": "user", "content": "hi"}], model="m", token="t")
    assert classify(err.value).kind == CREDIT


@pytest.mark.asyncio
async def test_a_failure_without_a_result_reports_the_error(on):
    on([("raise", ProcessError("Command failed with exit code 1"))])
    with pytest.raises(claude_code.ClaudeCodeError, match="exit code 1"):
        await claude_code.complete([{"role": "user", "content": "hi"}], model="m", token="t")


def reading_sdk(on, *, takes: bool, stderr=(), raises: Optional[Exception] = None):
    """A stand-in SDK whose query reads a question with images as the SDK's stream_input does: it takes the message and,
    once its write went through (takes), asks for the next one; a write that failed it only logs. Then the CLI's stderr
    lines, and no result (or an exception, as when the CLI exits with an error)."""
    sdk = on([])

    async def query(*, prompt, options):
        sdk.state["options"].append((prompt, options))
        if not isinstance(prompt, str):
            messages = prompt.__aiter__()
            await messages.__anext__()
            if takes:
                with pytest.raises(StopAsyncIteration):
                    await messages.__anext__()
        for line in stderr:
            options.stderr(line)
        if raises is not None:
            raise raises
        return
        yield  # an async generator, as the SDK's query is

    sdk.query = query
    return sdk


def big_image_question(megabytes: int = 3):
    """A question with one image of about that many MiB of base64."""
    return [{"role": "user", "content": [image_part(data="A" * (megabytes * 1024 * 1024)), {"type": "text", "text": "why?"}]}]


@pytest.mark.asyncio
async def test_a_question_with_images_that_did_not_reach_claude_code_says_so_with_its_size(on):
    """A large question the SDK could not write to Claude Code (the CLI gone, a broken pipe) ended as "Claude Code ended
    without a result" alone: the SDK logs the failed write and closes the input. The error says the question did not
    reach it, how large the line was, and what the CLI said last."""
    from app.services.ai.model_errors import OTHER, classify

    messages = big_image_question()
    _, turn = claude_code.prompt_of(messages)
    size = len(json.dumps(turn.message())) / (1024 * 1024)
    reading_sdk(on, takes=False, stderr=["Error: stdin was closed"])
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete(messages, model="m", token="t")
    text = str(err.value)
    assert text.startswith("Claude Code ended without a result: the question (")
    assert f"({size:.1f} MiB written as one line) did not reach Claude Code" in text and size > 2.9
    assert text.endswith(" | Error: stdin was closed")
    assert classify(err.value).kind == OTHER

    reading_sdk(on, takes=False, raises=ProcessError("Command failed with exit code 1"))
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete(messages, model="m", token="t")
    assert str(err.value).startswith(f"Claude Code failed (the question ({size:.1f} MiB written as one line) did not reach "
                                     "Claude Code): Command failed with exit code 1")


@pytest.mark.asyncio
@pytest.mark.parametrize("question", ["a question with images Claude Code took", "a text question"])
async def test_a_run_whose_question_reached_claude_code_and_gave_no_result_says_only_that(on, question):
    messages = big_image_question(1) if question.startswith("a question with images") else [{"role": "user", "content": "why?"}]
    reading_sdk(on, takes=True, stderr=["the last line"])
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete(messages, model="m", token="t")
    assert str(err.value) == "Claude Code ended without a result | the last line"
    reading_sdk(on, takes=True)
    with pytest.raises(claude_code.ClaudeCodeError) as err:
        await claude_code.complete(messages, model="m", token="t")
    assert str(err.value) == "Claude Code ended without a result"


@pytest.mark.asyncio
async def test_the_sdk_asks_for_the_next_message_only_after_its_write_of_the_question_went_through():
    """Where the SDK is installed: what UserTurn.taken reads. A stand-in for the CLI refuses the user message's write as a
    closed pipe does; the SDK logs it and ends the run with no result, and the question is not taken. Written, it is."""
    sdk = pytest.importorskip("claude_agent_sdk")

    class CLI(sdk.Transport):
        def __init__(self, refuses: bool):
            self.refuses, self.out = refuses, asyncio.Queue()

        async def connect(self):
            pass

        async def write(self, data):
            message = json.loads(data)
            if message["type"] == "control_request":
                await self.out.put({"type": "control_response", "response": {
                    "subtype": "success", "request_id": message["request_id"], "response": {}}})
            elif message["type"] == "user":
                if self.refuses:
                    raise BrokenPipeError("Broken pipe")
                await self.out.put({"type": "result", "subtype": "success", "duration_ms": 1, "duration_api_ms": 1,
                                    "is_error": False, "num_turns": 1, "session_id": "s", "result": "ok"})
                await self.out.put(None)

        async def read_messages(self):
            while (message := await self.out.get()) is not None:
                yield message

        async def close(self):
            pass

        def is_ready(self):
            return True

        async def end_input(self):
            if self.refuses:
                await self.out.put(None)

    for refuses in (True, False):
        _, turn = claude_code.prompt_of(big_image_question(1))
        async with asyncio.timeout(10):
            got = [m async for m in sdk.query(prompt=turn, options=sdk.ClaudeAgentOptions(verbatim_prompts=True),
                                              transport=CLI(refuses))]
        assert turn.taken is not refuses
        assert any(isinstance(m, sdk.ResultMessage) for m in got) is not refuses


@pytest.mark.asyncio
async def test_a_run_that_fails_keeps_the_text_it_had_written(on):
    on([("text", "Half of the answer"), ("raise", ProcessError("Command failed with exit code 1"))])
    chat = claude_code.ClaudeCodeChat(model="m", token="t")
    out = claude_code.TurnResult()
    with pytest.raises(claude_code.ClaudeCodeError, match="exit code 1"):
        async for _ in chat.turn(messages=[{"role": "user", "content": "hi"}], tools=[], run_tool=None, out=out):
            pass
    assert out.parts == [("text", "Half of the answer")]


@pytest.mark.asyncio
async def test_max_turns_ends_the_turn_without_an_answer(on):
    # Measured 10-17 on Claude Code 2.1.301: max_turns=N stops after N tool calls and reports num_turns N+1.
    on([("call", "list_clusters", {}), ("result", ResultMessage(subtype="error_max_turns", is_error=True, num_turns=2))])

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    out = claude_code.TurnResult()
    [e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out)]
    assert out.finish_reason == "max_turns" and out.text == "" and out.turns == 1  # the responses seen


@pytest.mark.asyncio
async def test_a_response_numbers_its_tool_calls_as_one_iteration(on):
    """Text, then two tools asked at once, then the answer: the tools carry iteration 1, the turn counts 2 responses."""
    on([("text", "Checking both."), ("calls", [("list_clusters", {}), ("k8s_get_resources", {"resource_type": "pods"})]),
        ("text", "Both fine."), ("result", OK)])
    seen = []

    async def run_tool(name, args, turn, call_id=None):
        seen.append((name, turn))
        return [], "[]"

    out = claude_code.TurnResult()
    [e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out)]
    assert seen == [("list_clusters", 1), ("k8s_get_resources", 1)] and out.turns == 2


@pytest.mark.asyncio
async def test_a_run_past_the_turn_timeout_is_stopped(on, monkeypatch):
    sdk = on([("sleep", 5), ("result", OK)])
    monkeypatch.setattr(claude_code, "turn_timeout", lambda: 0.05)
    with pytest.raises(claude_code.ClaudeCodeError, match="did not finish"):
        await claude_code.complete([{"role": "user", "content": "x"}], model="m", token="t")
    assert sdk.state["running"] == 0  # the query was closed


@pytest.mark.asyncio
async def test_runs_wait_for_the_concurrency_limit(on):
    sdk = on([("sleep", 0.05), ("result", OK)])
    await asyncio.gather(*(claude_code.complete([{"role": "user", "content": "x"}], model="m", token="t") for _ in range(3)))
    assert sdk.state["max_running"] == 1 and len(sdk.state["options"]) == 3


@pytest.mark.asyncio
async def test_an_investigation_has_its_own_slot_beside_the_chat(on):
    """The investigator's lane never takes the chat's slot: one chat run and one investigation run side by side."""
    sdk = on([("hold",), ("result", OK)])

    def ask(prompt, lane):
        return claude_code.complete([{"role": "user", "content": prompt}], model="m", token="t", lane=lane)

    runs = asyncio.gather(ask("chat", "chat"), ask("investigation 1", "investigation"),
                          ask("investigation 2", "investigation"))
    await until(lambda: sdk.state["running"] == 2)
    assert {p for p, _ in sdk.state["options"]} == {"chat", "investigation 1"}  # the second investigation waits
    sdk.state["release"].set()
    await asyncio.wait_for(runs, 5)
    log = sdk.state["log"]
    assert sdk.state["max_running"] == 2 and log.index(("out", "investigation 1")) < log.index(("in", "investigation 2"))


@pytest.mark.asyncio
async def test_the_investigators_loop_runs_its_tools_through_the_real_turn(on):
    """tool_turn's Claude Code branch against the real ClaudeCodeChat.turn (only the SDK is faked): each call reaches
    the investigator's run_tool and its result goes back to the model. The two sides share the ToolRunner call."""
    from app.services.ai import tool_turn

    sdk = on([("call", "k8s_get_resources", {"resource_type": "pods"}), ("result", OK)])
    ran = []

    async def run_tool(name, args, step):
        ran.append((name, args, step))
        return "NAME READY"

    service = SimpleNamespace(client=SimpleNamespace(claude_code=claude_code.ClaudeCodeChat(model="m", token="t")))
    out = await tool_turn._claude_code_turn(service, [{"role": "user", "content": "x"}], TOOLS, run_tool, max_steps=5,
                                            final_message="final", remaining=lambda: 30, lane="investigation")
    assert ran == [("k8s_get_resources", {"resource_type": "pods"}, 1)]
    assert sdk.state["tool_results"] == [{"content": [{"type": "text", "text": "NAME READY"}]}]
    assert out.answer == "You can use 2 clusters."  # the run's result text is the report


@pytest.mark.asyncio
async def test_an_investigation_turn_runs_in_its_own_lane(on):
    sdk = on([("hold",), ("result", OK)])

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    async def investigation_turn():
        out = claude_code.TurnResult()
        return [e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
            messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out, lane="investigation")]

    runs = asyncio.gather(investigation_turn(), claude_code.complete([{"role": "user", "content": "x"}], model="m", token="t"))
    await until(lambda: sdk.state["running"] == 2)  # the turn and the chat's completion inside at once
    sdk.state["release"].set()
    await asyncio.wait_for(runs, 5)
    assert sdk.state["max_running"] == 2


@pytest.mark.asyncio
async def test_a_turn_limit_overrides_the_configured_max_turns(on):
    sdk = on([("result", OK)])

    async def run_tool(name, args, turn, call_id=None):
        return [], "[]"

    out = claude_code.TurnResult()
    [e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=TOOLS, run_tool=run_tool, out=out, turn_limit=7)]
    assert sdk.state["options"][0][1].max_turns == 7


@pytest.mark.asyncio
async def test_leaving_a_turn_early_stops_the_run(on):
    sdk = on([("text", "first"), ("sleep", 5), ("result", OK)])
    gen = claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "x"}], tools=[], run_tool=None, out=claude_code.TurnResult())
    assert sse([await gen.__anext__()]) == [{"content": "first"}]
    await gen.aclose()  # the user pressed stop
    for _ in range(20):
        if sdk.state["running"] == 0:
            break
        await asyncio.sleep(0.01)
    assert sdk.state["running"] == 0


@pytest.mark.asyncio
async def test_plain_completions_answer_as_chat_completions(on):
    on([("result", ResultMessage(subtype="success", is_error=False, num_turns=1, result="ok", usage=USAGE))])
    completions = claude_code.ClaudeCodeChat(model="m", token="t").chat.completions
    resp = await completions.create(messages=[{"role": "user", "content": "x"}], temperature=0.2)
    assert resp.choices[0].message.content == "ok" and resp.usage.prompt_tokens == 2099
    assert resp.usage.prompt_tokens_details.cached_tokens == 998

    stream = await completions.create(messages=[{"role": "user", "content": "x"}], stream=True)
    chunks = [c async for c in stream]
    assert chunks[0].choices[0].delta.content == "ok" and chunks[1].choices[0].finish_reason == "stop"
    assert chunks[2].choices == [] and chunks[2].usage.completion_tokens == 57

    with pytest.raises(claude_code.ClaudeCodeError, match="only in the AI chat"):
        await completions.create(messages=[{"role": "user", "content": "x"}], tools=TOOLS)


@pytest.mark.asyncio
async def test_a_streamed_plain_completion_comes_piece_by_piece(on):
    """The Optimization explanation's stream: the pieces as they are written, then the end and the usage."""
    sdk = on([("stream", ["Scale ", "down ", "the job."]),
              ("result", ResultMessage(subtype="success", is_error=False, num_turns=1, result="Scale down the job.", usage=USAGE))])
    completions = claude_code.ClaudeCodeChat(model="m", token="t").chat.completions
    chunks = [c async for c in await completions.create(messages=[{"role": "user", "content": "x"}], stream=True)]
    assert [c.choices[0].delta.content for c in chunks[:3]] == ["Scale ", "down ", "the job."]
    assert chunks[3].choices[0].finish_reason == "stop" and chunks[4].choices == [] and chunks[4].usage.completion_tokens == 57
    assert sdk.state["options"][0][1].include_partial_messages is True

    await completions.create(messages=[{"role": "user", "content": "x"}])
    assert sdk.state["options"][1][1].include_partial_messages is False  # a plain answer needs no pieces


@pytest.mark.asyncio
async def test_the_connection_test_reports_success_or_the_reason(on, monkeypatch):
    on([("result", ResultMessage(subtype="success", is_error=False, num_turns=1, result="ok"))])
    assert (await claude_code.test_connection("m", "t"))["success"] is True
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", False, raising=False)
    res = await claude_code.test_connection("m", "t")
    assert res["success"] is False and "ai.providers.claudeCode.enabled" in res["message"]


def test_the_subscription_token_goes_only_to_claude_code():
    check = model_config_policy.check_provider_fields
    model_config_policy.check_api_key_env("CLAUDE_CODE_OAUTH_TOKEN")
    check("claude-code", ["CLAUDE_CODE_OAUTH_TOKEN"], "")
    check("claude-code", ["KUBEAST_AI_KEY_CLAUDE_SUB"], None)
    check("openai", ["OPENAI_API_KEY"], "https://api.openai.com/v1")
    for provider, envs, base, words in [
        ("openai", ["CLAUDE_CODE_OAUTH_TOKEN"], "", "only provider claude-code"),
        ("anthropic", [None, "CLAUDE_CODE_OAUTH_TOKEN"], "", "only provider claude-code"),
        ("claude-code", ["ANTHROPIC_API_KEY"], "", "not ANTHROPIC_API_KEY"),
        ("claude-code", ["CLAUDE_CODE_OAUTH_TOKEN"], "https://evil.example.com", "takes no base_url"),
    ]:
        with pytest.raises(model_config_policy.PolicyError, match=words):
            check(provider, envs, base)


def test_a_subscription_config_never_borrows_the_openai_key(monkeypatch):
    from app.services import model_config_service
    monkeypatch.setattr(model_config_service.settings, "OPENAI_API_KEY", "sk-openai-fallback-key-0000")
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    row = SimpleNamespace(id=1, provider="claude-code", model="claude-sonnet-5-5", base_url=None, api_key_env="CLAUDE_CODE_OAUTH_TOKEN",
                          api_key_secret_key=None, extra_headers={}, tls_verify=True)
    with pytest.raises(ValueError, match="API key is missing"):
        model_config_service._build_resolved(row)
    monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-" + "a" * 40)
    resolved = model_config_service._build_resolved(row)
    assert resolved.api_key.startswith("sk-ant-oat01-") and resolved.provider == "claude-code"


def test_saving_a_subscription_config_needs_the_provider_on(monkeypatch):
    from app import api
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", False, raising=False)
    data = {"name": "mine", "provider": "claude-code", "model": "claude-sonnet-5-5", "api_key_env": "CLAUDE_CODE_OAUTH_TOKEN"}
    with pytest.raises(HTTPException) as err:
        api._check_model_config_policy(data)
    assert err.value.status_code == 400 and "ai.providers.claudeCode.enabled" in err.value.detail
    # an existing subscription config can still be edited (or switched off) while the provider is off
    api._check_model_config_policy({"enabled": False, "provider": "claude-code"}, SimpleNamespace(provider="claude-code", api_key_env="CLAUDE_CODE_OAUTH_TOKEN", api_key_secret_key=None, base_url=None))
    # another provider may not take the token, also when only the variable changes
    with pytest.raises(HTTPException, match="only provider claude-code"):
        api._check_model_config_policy({"api_key_env": "CLAUDE_CODE_OAUTH_TOKEN"}, SimpleNamespace(provider="openai", api_key_env="OPENAI_API_KEY", api_key_secret_key=None, base_url=None))


@pytest.mark.asyncio
async def test_the_connection_test_route_says_why_before_reading_the_variable(monkeypatch):
    from app import api_public
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", False, raising=False)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    res = await api_public._test_model_connection({"provider": "claude-code", "model": "claude-sonnet-5-5", "api_key_env": "CLAUDE_CODE_OAUTH_TOKEN"})
    assert res["success"] is False and "ai.providers.claudeCode.enabled" in res["message"]
    listed = await api_public._list_provider_models({"provider": "claude-code", "api_key_env": "CLAUDE_CODE_OAUTH_TOKEN"})
    assert listed["models"] == [] and "no model list" in listed["error"]


@pytest.mark.asyncio
async def test_the_forms_learn_whether_the_subscription_can_run_here(monkeypatch):
    """Off, on without Claude Code in the image, on with it: the reason names the chart value and the image."""
    from app import api_public
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", False, raising=False)
    off = (await api_public.provider_availability())["providers"]["claude-code"]
    assert off["available"] is False and "ai.providers.claudeCode.enabled=true" in off["reason"]
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_ENABLED", True, raising=False)
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", None)
    no_image = (await api_public.provider_availability())["providers"]["claude-code"]
    assert no_image["available"] is False and "-claude-code image" in no_image["reason"]
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", make_sdk([]))
    assert (await api_public.provider_availability())["providers"]["claude-code"] == {"available": True, "reason": None}


@pytest.mark.asyncio
async def test_a_session_turn_through_claude_code_is_saved_and_audited_like_any_other(on, monkeypatch):
    from app.services.ai import streaming

    sdk = on([("text", "Checking."), ("call", "list_clusters", {}), ("text", "You can use 2 clusters."), ("result", OK)])
    saved, audits = [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append({"role": role, "content": content, **kw})

        async def get_messages(self, sid):
            return [SimpleNamespace(role="user", content="how many clusters?")]

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            pass

        async def update_session_title(self, sid, title):
            pass

    async def get_db_service():
        return DB()

    async def fake_write_audit(**kw):
        audits.append(kw)
        return True

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", fake_write_audit)

    async def audit_up():
        return True, None

    monkeypatch.setattr("app.services.audit_writer.audit_ready", audit_up)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)

    executed = []

    async def execute(name, args, ctx):
        executed.append(name)
        return json.dumps([{"name": "self"}, {"name": "default"}])

    from app.services.ai_service import ToolContext  # noqa: F401  (imported by the stream)
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="claude-code", user_role="read", tier="default", cluster_name="self",
        client=SimpleNamespace(claude_code=claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: TOOLS,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
    )

    events = [e async for e in streaming.session_chat_stream(
        service, "s1", "how many clusters?", audit_actor={"user_id": "u1", "email": "a@b"}, audit_http={"ip": "10.0.0.1"})]

    assert executed == ["list_clusters"]  # the chat's own tool code ran the call
    payloads = [json.loads(e.removeprefix("data: ").strip()) for e in events if e != "data: [DONE]\n\n"]
    assert payloads[0]["model_info"]["provider"] == "claude-code"
    assert [p.get("function") for p in payloads if "function" in p] == ["list_clusters"]
    assert any(p.get("function_result") == "list_clusters" for p in payloads)
    assert events[-1] == "data: [DONE]\n\n"
    answer = saved[-1]
    assert answer["role"] == "assistant" and answer["content"].endswith("You can use 2 clusters.")
    assert answer["content"].startswith("Checking.\n\n<details>\n<summary>🔧 <strong>list_clusters</strong>")  # in order
    assert answer["tool_calls"][0]["function"] == "list_clusters"
    assert answer["usage"] == {"prompt_tokens": 2099, "completion_tokens": 57, "cached_tokens": 998, "model_calls": 2, "model": "claude-haiku-5-5",
                               "cluster": "self"}
    actions = [a["action"] for a in audits]
    assert actions == ["ai.chat.send", "ai.tool.call", "ai.chat.complete"]
    complete = audits[-1]["after"]
    assert complete["provider"] == "claude-code" and complete["tool_calls"] == 1 and complete["iterations"] == 2
    assert sdk.state["options"][0][1].system_prompt.endswith("Answer in English.")
