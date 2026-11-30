"""Requests to an OpenAI-compatible endpoint that is not a provider's own API, and how its answers are read.

`ProviderAdapter.compatible` says which endpoints these are: the ones reasoning_text.applies to. A provider reached at
its own API (openai with no base URL, azure, anthropic, google, gemini, ollama, claude-code) is not one, and its
requests and answers are as before.

Mistral's Chat Completion reference lets an assistant message's `content` be null and puts no rule on tool-call ids;
its function-calling example gives ids of nine letters and digits. `sent` gives such a request the form that meets any
of those readings: the calls the server made before the first model call (ids SERVER_CALL_ID and a number, the
investigator's step 0) get ids of nine letters and digits, `kstep` and four digits, in the call and in its tool
message, and an assistant message with tool calls and no text gets `content` null, as the chat sends it on every
provider. The loop's own messages keep their ids and text; only the request changes.

An answer's `content` may be a list of chunks (Mistral's reference: TextChunk, and ThinkChunk of type "thinking" from a
thinking model): `text` joins the text of the text chunks and leaves the rest out, so the thinking is not shown. A
string comes back as it is.

A model that writes its tool call in `content` as {"name": ..., "arguments": ...} instead of `tool_calls` (LiteLLM moves
such text to tool_calls for Fireworks AI; Fireworks' function-calling guide puts calls in tool_calls only): the text of
an answer may hold what a tool read, so no tool runs from text. On such an endpoint the chat holds back an answer that
opens a JSON object (`may_be_call`) until it has it whole, and both loops end the turn with ToolCallAsText when the
whole answer is one call to a tool the request offered (`call_in_text`), instead of showing or saving it as the answer.
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional, Sequence

from app.services.ai.thought_signatures import SERVER_CALL_ID

# A server-made call's id, whose number goes into an id of nine letters and digits in such a request.
_SERVER_ID = re.compile(re.escape(SERVER_CALL_ID) + r"(\d{1,4})")
# The keys of a call written as text (LiteLLM's reading of Fireworks' answers: "name" and "arguments").
_CALL_KEYS = frozenset({"name", "arguments", "parameters"})


class ToolCallAsText(Exception):
    """A model wrote a tool call in its answer's text: no tool ran."""

    def __init__(self):
        super().__init__("the model wrote a tool call as text instead of calling the tool, so no tool ran; "
                         "choose a model that returns its tool calls in tool_calls")


def is_compatible(client: Any) -> bool:
    return getattr(client, "compatible", False) is True


def _short_id(cid: Any) -> Any:
    m = _SERVER_ID.fullmatch(cid) if isinstance(cid, str) else None
    return f"kstep{int(m.group(1)):04d}" if m else cid


def sent(messages: Any) -> Any:
    """The messages of such a request: server-made calls with ids of nine letters and digits, and content null beside
    tool calls where it is "". The caller's list and messages stay as they are."""
    if not isinstance(messages, list):
        return messages
    out = None
    for i, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        changed = dict(message)
        if message.get("role") == "assistant" and isinstance(message.get("tool_calls"), list):
            changed["tool_calls"] = [{**c, "id": _short_id(c.get("id"))} if isinstance(c, dict) and "id" in c else c
                                     for c in message["tool_calls"]]
            if message.get("content") == "":
                changed["content"] = None
        elif message.get("role") == "tool" and "tool_call_id" in message:
            changed["tool_call_id"] = _short_id(message["tool_call_id"])
        if changed != message:
            out = out if out is not None else list(messages)
            out[i] = changed
    return out if out is not None else messages


def _part(chunk: Any, key: str) -> Any:
    return chunk.get(key) if isinstance(chunk, dict) else getattr(chunk, key, None)


def text(content: Any) -> str:
    """An answer's text: a string as it is, the text chunks of a list joined, else ""."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(t for c in content if _part(c, "type") == "text" and isinstance(t := _part(c, "text"), str))
    return ""


def may_be_call(written: str) -> bool:
    """Whether text streamed so far may still turn out to be a call written as text: it opens a JSON object."""
    return written.lstrip().startswith("{")


def call_in_text(written: Optional[str], tools: Optional[Sequence[dict]]) -> bool:
    """Whether a whole answer is one call to an offered tool written as a JSON object."""
    if not tools or not isinstance(written, str) or not may_be_call(written):
        return False
    try:
        call = json.loads(written.strip())
    except ValueError:
        return False
    names = {(t.get("function") or {}).get("name") for t in tools if isinstance(t, dict)}
    return (isinstance(call, dict) and set(call) <= _CALL_KEYS and call.get("name") in names
            and ("arguments" in call or "parameters" in call))
