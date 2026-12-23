"""The calls 0.9.0 added beside AI Chat go through the model setting's client, so the OpenAI models that need the
Responses API or reasoning_effort "none" get them there too (no model is called: the SDK methods are replaced)."""
import asyncio
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest

from app.services.ai import screen_assist
from app.services.provider_adapter import ProviderAdapter

MESSAGES = [{"role": "user", "content": "ping"}]


def _service(model):
    adapter = ProviderAdapter(provider="openai", model=model, api_key="not-a-key")
    return NS(client=adapter, model=model), adapter._openai_client


def test_the_screen_assist_call_of_a_responses_only_model_goes_to_responses():
    service, sdk = _service("gpt-6.1-sol")
    sdk.responses.create = AsyncMock(return_value=NS(
        id="r1", model="gpt-6.1-sol", created_at=0, status="completed", usage=None,
        output=[NS(type="message", content=[NS(text="made")], model_dump=lambda **_: {"type": "message"})]))
    sdk.chat.completions.create = AsyncMock()
    text, _ = asyncio.run(screen_assist.ask_model(service, MESSAGES))
    assert text == "made"
    assert sdk.responses.create.await_args.kwargs["store"] is False
    assert not sdk.chat.completions.create.await_count


@pytest.mark.parametrize("model", ["gpt-5.6-sol", "gpt-6.1-terra"])
def test_the_screen_assist_call_of_a_model_that_takes_tools_without_reasoning_says_none(model):
    service, sdk = _service(model)
    sdk.chat.completions.create = AsyncMock(return_value=NS(
        choices=[NS(message=NS(content="made"))], usage=None))
    text, _ = asyncio.run(screen_assist.ask_model(service, MESSAGES))
    assert text == "made"
    assert sdk.chat.completions.create.await_args.kwargs["reasoning_effort"] == "none"
