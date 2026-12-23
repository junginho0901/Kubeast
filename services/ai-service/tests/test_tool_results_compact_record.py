"""ai.toolResultsCompact keeps the indented text on the screen and in what is saved: only the text the model reads is on one
line. Two paths, each asked with the switch off and on and the two compared: a chat's tool call (the result event and the
saved tool call) and an alert investigation's step (the saved tool call). Names here are written for this test."""
import json

import pytest

from app.services.ai import streaming, tool_result_compact
from app.services.investigation import runner
from tests.test_alert_investigation import FakeService, completion, cfg, install_loop, row, tool_call
from tests.test_repeated_reads import ACTOR, _patch_audit, _Service

ENV = "AI_TOOL_RESULTS_COMPACT"
PODS = {"resource_type": "pods", "namespace": "apps"}
ANSWER = {"items": [{"name": "web-0", "phase": "Running"}, {"name": "web-1", "phase": "Pending"}], "count": 2}
SENT = json.dumps(ANSWER)  # what the tool server hands over: one line
INDENTED = json.dumps(ANSWER, ensure_ascii=False, indent=2)  # what the screen and the saved record keep


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.delenv(ENV, raising=False)


async def _chat_call(monkeypatch, value):
    if value is None:
        monkeypatch.delenv(ENV, raising=False)
    else:
        monkeypatch.setenv(ENV, value)
    _patch_audit(monkeypatch)
    events, entry, for_model = await streaming._call_tool(
        _Service([SENT]), None, None, "s1", [], None, "k8s_get_resources", dict(PODS),
        iteration=1, audit_actor=ACTOR, audit_http=None, call_id=0,
    )
    return json.loads(events[0].removeprefix("data: ")), entry, for_model


@pytest.mark.asyncio
async def test_a_chats_screen_and_saved_call_are_the_same_bytes_with_the_switch_on(monkeypatch):
    off_payload, off_entry, off_text = await _chat_call(monkeypatch, None)
    on_payload, on_entry, on_text = await _chat_call(monkeypatch, "true")
    assert off_payload["result"] == INDENTED and off_entry["result"] == INDENTED  # the baseline is the indented text
    assert on_payload == off_payload  # the result event the screen draws from
    assert on_entry == off_entry  # the tool call the saved message keeps
    assert off_text == INDENTED
    assert on_text == json.dumps(ANSWER, ensure_ascii=False) and "\n" not in on_text  # only the model's text changed
    assert tool_result_compact.compact_json(INDENTED) == on_text


def _investigation_service():
    class JsonService(FakeService):
        async def _execute_function_with_context(self, name, args, ctx):
            self.executed.append((name, args))
            return SENT

    return JsonService([
        completion(calls=[tool_call("c1", "k8s_get_resources", dict(PODS))]),
        completion(content="## Summary\nok"),
    ])


async def _investigate(monkeypatch, value):
    if value is None:
        monkeypatch.delenv(ENV, raising=False)
    else:
        monkeypatch.setenv(ENV, value)
    service = _investigation_service()
    audits = []
    install_loop(monkeypatch, service, audits)
    out = await runner.investigate(cfg(max_steps=5), row())
    told = [m["content"] for m in service.completions.calls[1]["messages"] if m["role"] == "tool"]
    return out, audits, told


@pytest.mark.asyncio
async def test_an_investigations_saved_call_is_the_same_with_the_switch_on_and_only_the_models_text_is_one_line(monkeypatch):
    off_out, off_audits, off_told = await _investigate(monkeypatch, None)
    on_out, on_audits, on_told = await _investigate(monkeypatch, "true")
    assert off_told == [INDENTED]  # off: the model reads the indented text, as before
    assert on_told == [json.dumps(ANSWER, ensure_ascii=False)]  # on: the same keys in the same order, one line
    assert on_out["tool_calls"] == off_out["tool_calls"]  # what the record keeps, result_chars of the indented text included
    assert off_out["tool_calls"][0]["result_chars"] == len(INDENTED)
    assert on_audits == off_audits  # the audit row of the call
    assert on_out["report"] == off_out["report"]
