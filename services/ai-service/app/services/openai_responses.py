"""OpenAI's Responses API (POST /v1/responses) behind the chat.completions.create(...) interface every caller uses, for
the OpenAI models that take function tools only there (`only_here`): their 400 in Chat Completions says so whatever
reasoning_effort is. provider_adapter sends those models here, at OpenAI's own address only; every other model and
address keeps Chat Completions.

Nothing is stored at OpenAI (`store: false`). A reasoning model's items come back encrypted and belong in front of the
calls they led to, so an answer's output is kept by its first call's id and sent back whole in that message's place
while the calls are the same; the callers keep only the text and the calls.
"""

from __future__ import annotations

import re
from collections import OrderedDict
from types import SimpleNamespace as NS
from typing import Any, AsyncIterator, Optional
from urllib.parse import urlsplit

# The models whose 400 for tools in Chat Completions names no effort that would do, since they refuse "none" (each asked on
# 2026-12-23; developers.openai.com/api/docs/guides/reasoning).
_ONLY_HERE = re.compile(r"gpt-6(?:\.[123])?-astra|gpt-6\.[12]-sol")
_DATED = r"(?:-\d{4}-\d{2}-\d{2})?"
_OPENAI_HOST = "api.openai.com"
# Reasoning counts toward max_output_tokens; a caller's limit is sized for the answer (as anthropic_messages).
REASONING_HEADROOM = 4096
OUTPUTS_KEPT = 512
FINISH = {"max_output_tokens": "length", "content_filter": "content_filter"}


def only_here(provider: str, base_url: str, model: Any) -> bool:
    try:
        parts = urlsplit(base_url or f"https://{_OPENAI_HOST}/v1")
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    return (provider == "openai" and (host == _OPENAI_HOST or host.endswith("." + _OPENAI_HOST))
            and re.fullmatch(f"(?:{_ONLY_HERE.pattern}){_DATED}", str(model or "")) is not None)


def _text(content: Any) -> str:
    if isinstance(content, list):
        return "".join(p.get("text", "") for p in content if isinstance(p, dict) and p.get("type") == "text")
    return "" if content is None else str(content)


def _user_content(content: Any) -> Any:
    if not isinstance(content, list):
        return _text(content)
    parts = []
    for p in content:
        if p.get("type") == "text":
            parts.append({"type": "input_text", "text": p.get("text") or ""})
        elif p.get("type") == "image_url":
            image = p.get("image_url") or {}
            parts.append({"type": "input_image", "image_url": image.get("url"), "detail": image.get("detail") or "auto"})
    return parts


def _usage(u: Any) -> Optional[NS]:
    if u is None:
        return None
    return NS(prompt_tokens=u.input_tokens, completion_tokens=u.output_tokens, total_tokens=u.total_tokens,
              prompt_tokens_details=NS(cached_tokens=getattr(u.input_tokens_details, "cached_tokens", 0) or 0))


def _call(index: int, call_id: Optional[str], name: Optional[str], arguments: str) -> NS:
    return NS(index=index, id=call_id, type="function" if call_id else None, function=NS(name=name, arguments=arguments))


class ResponsesCompletions:
    def __init__(self, responses: Any):
        self._responses = responses
        self._outputs: "OrderedDict[str, list[dict]]" = OrderedDict()

    def _remember(self, output: list) -> None:
        items = [o.model_dump(mode="json", exclude_none=True) for o in output]
        first = next((i["call_id"] for i in items if i["type"] == "function_call"), None)
        if first is None:
            return
        self._outputs[first] = items
        self._outputs.move_to_end(first)
        while len(self._outputs) > OUTPUTS_KEPT:
            self._outputs.popitem(last=False)

    def _recall(self, calls: list[dict]) -> Optional[list[dict]]:
        ids = [c.get("id") for c in calls]
        kept = self._outputs.get(ids[0])
        if kept is None or [i["call_id"] for i in kept if i["type"] == "function_call"] != ids:
            return None
        self._outputs.move_to_end(ids[0])
        return kept

    def request(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        items: list[dict[str, Any]] = []
        for m in kwargs.get("messages") or []:
            role, calls = m.get("role"), m.get("tool_calls") or []
            if role == "tool":
                items.append({"type": "function_call_output", "call_id": m.get("tool_call_id"), "output": _text(m.get("content"))})
            elif role == "assistant":
                kept = self._recall(calls) if calls else None
                if kept is not None:
                    items.extend(kept)
                    continue
                if _text(m.get("content")):
                    items.append({"role": "assistant", "content": _text(m.get("content"))})
                items.extend({"type": "function_call", "call_id": c.get("id"), "name": c["function"]["name"],
                              "arguments": c["function"].get("arguments") or "{}"} for c in calls)
            else:
                items.append({"role": role, "content": _user_content(m.get("content"))})
        body: dict[str, Any] = {"model": kwargs.get("model"), "input": items, "store": False}
        tools = [t["function"] for t in kwargs.get("tools") or []]
        if tools:
            body["tools"] = [{"type": "function", "name": f["name"], "description": f.get("description") or "", "strict": False,
                              "parameters": f.get("parameters") or {"type": "object", "properties": {}}} for f in tools]
            choice = kwargs.get("tool_choice")
            if choice is not None:
                body["tool_choice"] = {"type": "function", "name": choice["function"]["name"]} if isinstance(choice, dict) else choice
        length = kwargs.get("max_completion_tokens") or kwargs.get("max_tokens")
        if length:
            body["max_output_tokens"] = int(length) + REASONING_HEADROOM
        effort = kwargs.get("reasoning_effort") or (kwargs.get("extra_body") or {}).get("reasoning_effort")
        if effort:
            body["reasoning"] = {"effort": effort}
        # temperature and the other sampling values are left out: these models refuse them
        for key in ("parallel_tool_calls", "prompt_cache_key", "timeout"):
            if kwargs.get(key) is not None:
                body[key] = kwargs[key]
        return body

    async def create(self, **kwargs: Any) -> Any:
        body = self.request(kwargs)
        if kwargs.get("stream"):
            return self._stream(await self._responses.create(**body, stream=True), body["model"])
        return self._completion(await self._responses.create(**body))

    @staticmethod
    def _finish(response: Any, called: bool) -> str:
        if response.status == "incomplete":
            return FINISH.get(getattr(response.incomplete_details, "reason", None) or "", "length")
        return "tool_calls" if called else "stop"

    @staticmethod
    def _raise_failed(response: Any) -> None:
        if response.status == "failed":
            from openai import APIError

            err = response.error
            raise APIError(getattr(err, "message", None) or "the response failed", request=None,
                           body={"code": getattr(err, "code", None), "message": getattr(err, "message", None)})

    def _completion(self, response: Any) -> NS:
        self._raise_failed(response)
        text, calls = "", []
        for item in response.output:
            if item.type == "message":
                text += "".join(getattr(p, "text", None) or getattr(p, "refusal", None) or "" for p in item.content)
            elif item.type == "function_call":
                calls.append(NS(id=item.call_id, type="function", function=NS(name=item.name, arguments=item.arguments)))
        self._remember(response.output)
        return NS(id=response.id, object="chat.completion", model=response.model, created=int(response.created_at),
                  choices=[NS(index=0, message=NS(role="assistant", content=text, tool_calls=calls or None),
                              finish_reason=self._finish(response, bool(calls)))], usage=_usage(response.usage))

    async def _stream(self, events: Any, model: str) -> AsyncIterator[NS]:
        def chunk(*, content: Optional[str] = None, calls: Optional[list] = None, finish: Optional[str] = None) -> NS:
            return NS(id="", object="chat.completion.chunk", model=model, usage=None,
                      choices=[NS(index=0, delta=NS(role=None, content=content, tool_calls=calls), finish_reason=finish)])

        places: dict[int, int] = {}  # an output item's index → its place among the calls
        output: list[Any] = []
        ended = None
        try:
            async for ev in events:
                kind = ev.type
                if kind in ("response.output_text.delta", "response.refusal.delta"):
                    yield chunk(content=ev.delta)
                elif kind == "response.output_item.added" and ev.item.type == "function_call":
                    places[ev.output_index] = len(places)
                    yield chunk(calls=[_call(places[ev.output_index], ev.item.call_id, ev.item.name, "")])
                elif kind == "response.function_call_arguments.delta":
                    yield chunk(calls=[_call(places[ev.output_index], None, None, ev.delta)])
                elif kind == "response.output_item.done":
                    output.append(ev.item)
                elif kind in ("response.completed", "response.incomplete", "response.failed"):
                    ended = ev.response
                    break
                elif kind == "error":
                    from openai import APIError

                    raise APIError(ev.message, request=None, body={"code": ev.code, "message": ev.message})
        finally:
            await events.close()
        if ended is None:
            from openai import APIError

            raise APIError("the connection closed before the response ended", request=None, body=None)
        self._raise_failed(ended)
        self._remember(output)
        yield chunk(finish=self._finish(ended, bool(places)))
        yield NS(id=ended.id, object="chat.completion.chunk", model=model, choices=[], usage=_usage(ended.usage))
