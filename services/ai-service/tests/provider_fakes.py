"""Fake OpenAI-compatible endpoints of DeepSeek, Mistral AI and Fireworks AI, for tests that make no model call.

Each fake is an httpx handler (the transport the adapter's client is given in tests/test_reasoning_text.py `serve`), so
the OpenAI SDK builds the requests, parses the answers and streams and maps the refusals as it does against the real
service; the network, TLS and the address rule are not in the way. Each plays a model offered one tool: the first
request of a turn gets a call to it, the request after the call's result gets text. On top of that each enforces what
its vendor documents, or what LiteLLM v1.111.0 (litellm/llms/<vendor>/chat/transformation.py) changes in requests and
answers for it, as both read on 2026-11-27; where neither gives an answer's exact form (an error's text), the fake's
form is its own and says so.

What these fakes cannot show, and only the real service can: that the vendor enforces the rule today, the exact
refusal it sends, which models answer in the odd forms, and anything about keys, accounts, limits or latency.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional

import httpx

USAGE = {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18}


def error(status: int, message: Any, **fields) -> httpx.Response:
    return httpx.Response(status, json={"error": {"message": message, "type": "invalid_request_error", "param": None, "code": None, **fields}})


class FakeModel:
    """A model with tools behind an OpenAI-compatible endpoint; the vendors below add their rules and forms."""

    ids = ("call_%d",)
    model_list = ("m",)

    def __init__(self):
        self.requests: list[dict] = []
        self.refused: list[tuple[int, str]] = []
        self.made: set[str] = set()  # the tool-call ids this fake gave

    # --- what a vendor changes ---
    def refuse(self, body: dict) -> Optional[httpx.Response]:
        return None

    def extra(self, body: dict, n: int) -> dict:
        """Fields the answer's message carries besides content and tool calls."""
        return {}

    def call_id(self, n: int) -> str:
        return self.ids[0] % n

    def calls_in_content(self, body: dict) -> bool:
        return False

    # --- the endpoint ---
    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path.endswith("/models"):
            return httpx.Response(200, json={"object": "list", "data": [{"id": m, "object": "model", "owned_by": "fake"} for m in self.model_list]})
        body = json.loads(request.content)
        self.requests.append(body)
        refusal = self.refuse(body)
        if refusal is not None:
            self.refused.append((refusal.status_code, refusal.content.decode()))
            return refusal
        n = len(self.requests)
        call = self.wants_call(body)
        if call:
            cid = self.call_id(n)
            self.made.add(cid)
        return self.stream(body, n, call and cid) if body.get("stream") else self.answer(body, n, call and cid)

    def wants_call(self, body: dict) -> bool:
        """A call while the turn (the messages after the last user message) holds none of this fake's calls."""
        if not body.get("tools") or body.get("tool_choice") == "none":
            return False
        last_user = max((i for i, m in enumerate(body["messages"]) if m.get("role") == "user"), default=-1)
        for m in body["messages"][last_user + 1:]:
            if any(c.get("id") in self.made for c in m.get("tool_calls") or []):
                return False
        return True

    def tool_name(self, body: dict) -> str:
        return body["tools"][0]["function"]["name"]

    def text(self, n: int) -> str:
        return "Two clusters: self and default."

    def answer(self, body: dict, n: int, cid) -> httpx.Response:
        message: dict[str, Any] = {"role": "assistant", "content": self.text(n), **self.extra(body, n)}
        finish = "stop"
        if cid and self.calls_in_content(body):
            message["content"] = json.dumps({"name": self.tool_name(body), "arguments": "{}"})
        elif cid:
            message["content"] = ""
            message["tool_calls"] = [{"id": cid, "type": "function", "function": {"name": self.tool_name(body), "arguments": "{}"}}]
            finish = "tool_calls"
        return httpx.Response(200, json={"id": f"r{n}", "object": "chat.completion", "created": 0, "model": body["model"], "usage": USAGE,
                                         "choices": [{"index": 0, "message": message, "finish_reason": finish}]})

    def chunk(self, n: int, delta: dict, finish=None, usage=None) -> dict:
        c = {"id": f"r{n}", "object": "chat.completion.chunk", "created": 0, "model": "m", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage is not None:
            c["usage"] = usage
        return c

    def last_chunks(self, n: int, delta: dict, finish: str) -> list[dict]:
        """The end of a stream: the finishing chunk, then the usage in a chunk of no choices (OpenAI's include_usage)."""
        return [self.chunk(n, delta, finish), {"id": f"r{n}", "object": "chat.completion.chunk", "created": 0, "model": "m", "choices": [], "usage": USAGE}]

    def stream(self, body: dict, n: int, cid) -> httpx.Response:
        chunks = [self.chunk(n, {"role": "assistant", **self.extra(body, n)})]
        if cid and self.calls_in_content(body):
            chunks += self.last_chunks(n, {"content": json.dumps({"name": self.tool_name(body), "arguments": "{}"})}, "stop")
        elif cid:
            head = {"index": 0, "id": cid, "type": "function", "function": {"name": self.tool_name(body), "arguments": ""}}
            chunks.append(self.chunk(n, {"tool_calls": [head]}))
            chunks += self.last_chunks(n, {"tool_calls": [{"index": 0, "function": {"arguments": "{}"}}]}, "tool_calls")
        else:
            chunks += self.text_chunks(n)
        lines = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=lines.encode())

    def text_chunks(self, n: int) -> list[dict]:
        text = self.text(n)
        return [self.chunk(n, {"content": text[:9]}), *self.last_chunks(n, {"content": text[9:]}, "stop")]


class FakeDeepSeek(FakeModel):
    """https://api.deepseek.com (api-docs.deepseek.com, "Thinking Mode"). Thinking is on by default and
    {"thinking": {"type": "disabled"}} turns it off. With it on an answer carries `reasoning_content`, and a request
    with tools must carry "the reasoning_content of all previous turns ... even for turns where the model did not
    perform a tool call", or "the API will return a 400 error"; in a request without tools it is ignored. Any string
    passes, the single space LiteLLM v1.111.0 puts in a turn that has none too. The 400's text is the fake's own: the
    page quotes none."""

    ids = ("call_00_%04dDsk",)
    model_list = ("deepseek-flash", "deepseek-v4-pro")
    MISSING = "The reasoning_content in the thinking mode must be passed back to the API."

    def __init__(self):
        super().__init__()
        self.lacking: list[list[int]] = []  # per refused request, the assistant messages it found without the field

    def thinking(self, body: dict) -> bool:
        return (body.get("thinking") or {}).get("type") != "disabled"

    def refuse(self, body):
        if not (self.thinking(body) and body.get("tools")):
            return None
        lacking = [i for i, m in enumerate(body["messages"]) if m.get("role") == "assistant" and not isinstance(m.get("reasoning_content"), str)]
        if lacking:
            self.lacking.append(lacking)
            return error(400, self.MISSING, code="invalid_request_error")
        return None

    def extra(self, body, n):
        return {"reasoning_content": f"Answer {n}: the clusters tool reads them."} if self.thinking(body) else {}


_NINE = re.compile(r"[A-Za-z0-9]{9}")
_ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"


class FakeMistral(FakeModel):
    """https://api.mistral.ai/v1 (docs.mistral.ai "Function calling" and the "Chat Completion" API reference). The
    reference names the body's fields (no `stream_options` among them), lets an assistant message's `content` be null
    and puts no rule on tool-call ids; its examples give ids of nine letters and digits (`D681PevKs`) and an answer with
    tool calls `"content": ""`. Each switch is one reading of what the documentation leaves open:
      ids            "any" (the reference) or "nine" — ids of nine letters and digits only, as older Mistral checked
                     (hearsay, not in today's reference; the refusal's text is the fake's own)
      empty_content  "taken" (the examples), "refused_without_calls" (LiteLLM v1.111.0: "Mistral API does not support
                     empty string in assistant content", and it drops such a turn unless it answers a tool call) or
                     "refused" (any assistant message with "" refused)
      fields         "ignored" or "422" — a field the reference does not name refused with 422 as a schema check would
                     (the body of that 422 is the fake's own)
      chunks         a thinking model's (magistral) content as a list of chunks, a thinking chunk first, in the stream
                     and in an answer (the chunk form is the fake's reading of Mistral's thinking models; no example of it
                     was at hand)"""

    model_list = ("mistral-small-latest", "magistral-small-latest")
    FIELDS = frozenset({"model", "messages", "temperature", "top_p", "max_tokens", "stream", "stop", "random_seed",
                        "response_format", "tools", "tool_choice", "presence_penalty", "frequency_penalty", "n",
                        "parallel_tool_calls", "reasoning_effort", "prompt_mode", "safe_prompt", "prediction"})

    def __init__(self, ids="any", empty_content="taken", fields="ignored", chunks=False):
        super().__init__()
        self.id_rule, self.empty_rule, self.field_rule, self.chunks = ids, empty_content, fields, chunks

    def call_id(self, n):
        return "".join(_ALNUM[(n * 7 + k * 13) % len(_ALNUM)] for k in range(9))

    def refuse(self, body):
        if self.field_rule == "422":
            extra = sorted(set(body) - self.FIELDS)
            if extra:
                return httpx.Response(422, json={"object": "error", "type": "invalid_request_error", "param": None, "code": None,
                                                 "message": {"detail": [{"type": "extra_forbidden", "loc": ["body", k], "msg": "Extra inputs are not permitted"} for k in extra]}})
        for m in body["messages"]:
            if self.id_rule == "nine":
                ids = [c.get("id", "") for c in m.get("tool_calls") or []] + ([m["tool_call_id"]] if m.get("role") == "tool" else [])
                bad = next((i for i in ids if not _NINE.fullmatch(i or "")), None)
                if bad is not None:
                    return error(400, f"Tool call id was {bad} but must be a-z, A-Z, 0-9, with a length of 9.")
            if m.get("role") == "assistant" and m.get("content") == "":
                if self.empty_rule == "refused" or (self.empty_rule == "refused_without_calls" and not m.get("tool_calls")):
                    return error(400, "Assistant message must have either content or tool_calls, but not empty content.")
        return None

    def text_chunks(self, n):
        if not self.chunks:
            return super().text_chunks(n)
        thought = [{"type": "thinking", "thinking": [{"type": "text", "text": "The tool said two."}]}]
        return [self.chunk(n, {"content": thought}), *self.last_chunks(n, {"content": [{"type": "text", "text": self.text(n)}]}, "stop")]

    def answer(self, body, n, cid):
        response = super().answer(body, n, cid)
        if not self.chunks or cid:
            return response
        data = json.loads(response.content)
        data["choices"][0]["message"]["content"] = [{"type": "thinking", "thinking": [{"type": "text", "text": "The tool said two."}]},
                                                    {"type": "text", "text": self.text(n)}]
        return httpx.Response(200, json=data)


class FakeFireworks(FakeModel):
    """https://api.fireworks.ai/inference/v1 (docs.fireworks.ai "OpenAI compatibility": in a stream the usage comes on
    the last chunk, the one with finish_reason) and LiteLLM v1.111.0's fireworks_ai transformation, which drops
    `strict` from the tool definitions and moves a call written in `content` to `tool_calls` ("Fireworks AI sends tool
    calls in the content field instead of tool_calls"; the content it parses is {"name": ..., "arguments": ...}).
      calls_in_content  the model writes its call that way
      no_tool_choice    the model refuses `tool_choice` with a 400 (the text is the fake's own)
    A tool definition with `strict` is refused with a 400 (the fake's reading of why LiteLLM drops it)."""

    model_list = ("accounts/fireworks/models/qwen3-coder-480b-a35b-instruct",)

    def __init__(self, calls_in_content=False, no_tool_choice=False):
        super().__init__()
        self.in_content, self.no_tool_choice = calls_in_content, no_tool_choice

    def refuse(self, body):
        if any("strict" in t.get("function", {}) for t in body.get("tools") or []):
            return error(400, "Unsupported field in tool definition: strict")
        if self.no_tool_choice and "tool_choice" in body:
            return error(400, "This model does not support the tool_choice parameter.")
        return None

    def calls_in_content(self, body):
        return self.in_content

    def last_chunks(self, n, delta, finish):
        return [self.chunk(n, delta, finish, usage=USAGE)]


# --- driving Kubeast's loops against a fake -----------------------------------------------------------------------------

HISTORY_OF_ONE_TURN = ("user", "clusters?"), ("assistant", "Two clusters: self and default.")


def investigator(provider: str, base_url: str, model: str, options: Optional[dict] = None):
    """What run_tool_turn reads of the investigator's service: the adapter with the model setting's options."""
    from types import SimpleNamespace

    from app.services.provider_adapter import ProviderAdapter
    return SimpleNamespace(provider=provider, model=model, options=options or {},
                           client=ProviderAdapter(provider=provider, model=model, api_key="k", base_url=base_url, options=options))


def chatter(monkeypatch, provider: str, base_url: str, model: str, kept, history=(), options: Optional[dict] = None):
    """The chat's service (tests/test_reasoning_text.py chat_service) with the setting's options; `history` is
    (role, content) pairs the next turn's history holds."""
    from types import SimpleNamespace

    from app.services.provider_adapter import ProviderAdapter
    from tests.test_reasoning_text import chat_service
    service = chat_service(monkeypatch, provider, base_url, model, kept, history=[SimpleNamespace(role=r, content=c) for r, c in history])
    service.options = options or {}
    service.client = ProviderAdapter(provider=provider, model=model, api_key="k", base_url=base_url, options=options)
    return service


def answered(fake: FakeModel, i: int) -> list[str]:
    """The tool-call ids request i of the fake answers with a tool message (the tool's result went back)."""
    return [m["tool_call_id"] for m in fake.requests[i]["messages"] if m.get("role") == "tool"]


async def chat_events(service) -> list[dict]:
    """One chat turn's events as the screen reads them (the data of each SSE event but [DONE])."""
    from app.services.ai import streaming
    out = []
    async for e in streaming.session_chat_stream(service, "s1", "clusters?", audit_actor={"user_id": "u1", "email": "u1@example.com"}):
        data = e.removeprefix("data: ").strip()
        if data.startswith("{"):
            out.append(json.loads(data))
    return out


def shown_text(events: list[dict]) -> str:
    return "".join(e["content"] for e in events if isinstance(e.get("content"), str))


def errors(events: list[dict]) -> list[str]:
    return [e["error"] for e in events if "error" in e]
