"""ai.askOnceMore and ai.causeNaming on together: one AI Chat answer is asked once more at most. An answer that ai.askOnceMore
asked to go on reading is not asked about its rca block as well; an answer it did not ask about gets ai.causeNaming's one
look as it does alone."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai import cause_check, once_more
from tests.test_ask_once_more import ONE_SENTENCE
from tests.test_cause_object import CHAT_FIRST, CHAT_SECOND, NS, _chat, _piece

ANNOUNCE = [_piece(ONE_SENTENCE[2]), _piece(finish_reason="stop")]
READS = [_piece(calls=[SimpleNamespace(index=i, id=f"call_{i}", function=SimpleNamespace(
    name="k8s_get_resource_yaml", arguments=json.dumps({"resource_type": kind, "resource_name": name, "namespace": NS})))
    for i, (kind, name) in enumerate((("statefulset", "search"), ("configmap", "search-indexes-2")))], finish_reason="tool_calls")]
ANSWER = [_piece(CHAT_FIRST), _piece(finish_reason="stop")]


class Script:
    """Streams the next reply for each streamed request; a request without streaming (the rca look) gets CHAT_SECOND.
    Each request is kept as it was sent."""

    def __init__(self, *streamed):
        self.streamed, self.requests = list(streamed), []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

    async def create(self, **kw):
        self.requests.append(json.loads(json.dumps(kw, ensure_ascii=False, default=str)))
        if not kw.get("stream"):
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=CHAT_SECOND), finish_reason="stop")],
                                   usage={"prompt_tokens": 300, "completion_tokens": 20, "total_tokens": 320})
        reply = self.streamed.pop(0)

        async def chunks():
            for p in reply:
                yield p
        return chunks()


def both_on(monkeypatch):
    monkeypatch.setenv("AI_ASK_ONCE_MORE", "true")
    monkeypatch.setenv("AI_CAUSE_NAMING", "true")


@pytest.mark.asyncio
async def test_an_answer_asked_to_go_on_reading_is_not_asked_about_its_block_too(monkeypatch):
    both_on(monkeypatch)
    model = Script(ANNOUNCE, READS, ANSWER)
    shown, saved = await _chat(monkeypatch, model)
    assert not model.streamed and len(model.requests) == 3 and all(r.get("stream") for r in model.requests)
    assert model.requests[1]["messages"][-1] == {"role": "user", "content": once_more.READ_TEXT}
    assert shown == ONE_SENTENCE[2] + once_more.PARAGRAPH + CHAT_FIRST
    assert cause_check.SEPARATOR not in shown and saved["content"].endswith(CHAT_FIRST)
    assert saved["usage"]["model_calls"] == 3


@pytest.mark.asyncio
async def test_an_answer_not_asked_to_go_on_gets_the_rca_look_once(monkeypatch):
    both_on(monkeypatch)
    model = Script(READS, ANSWER)
    shown, saved = await _chat(monkeypatch, model)
    assert len(model.requests) == 3 and not model.requests[-1].get("stream") and "tools" not in model.requests[-1]
    assert shown == CHAT_FIRST + cause_check.SEPARATOR + CHAT_SECOND
    assert saved["content"].endswith(CHAT_FIRST + cause_check.SEPARATOR + CHAT_SECOND)


@pytest.mark.parametrize("once, cause, requests", [("true", "false", 3), ("false", "true", 1), ("false", "false", 1)])
@pytest.mark.asyncio
async def test_one_switch_alone_asks_as_it_does_alone(monkeypatch, once, cause, requests):
    monkeypatch.setenv("AI_ASK_ONCE_MORE", once)
    monkeypatch.setenv("AI_CAUSE_NAMING", cause)
    model = Script(ANNOUNCE, READS, ANSWER)
    shown, _ = await _chat(monkeypatch, model)
    assert len(model.requests) == requests and all(r.get("stream") for r in model.requests)
    assert shown == (ONE_SENTENCE[2] + once_more.PARAGRAPH + CHAT_FIRST if once == "true" else ONE_SENTENCE[2])
