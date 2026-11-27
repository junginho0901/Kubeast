"""The forms of a request to an OpenAI-compatible endpoint that is not a provider's own API, and the reading of its
answers (app/services/ai/openai_compatible.py): step 0's ids of nine letters and digits, content null beside calls, a
list of chunks read for its text, a call written as text told apart, a schema check's 422 read as a 400; the providers'
own APIs get the bytes they got."""
import copy
import json
from types import SimpleNamespace

import pytest

from app.services import provider_adapter
from app.services.ai import openai_compatible
from app.services.ai.thought_signatures import SERVER_CALL_ID
from tests.test_reasoning_text import OWN_API, TOOLS, answer, investigate, loads, serve, service_for


def call(cid, name="timeline"):
    return {"id": cid, "type": "function", "function": {"name": name, "arguments": "{}"}}


def history():
    return [{"role": "user", "content": "Pod web-1 restarts."},
            {"role": "assistant", "content": "", "tool_calls": [call(f"{SERVER_CALL_ID}1"), call(f"{SERVER_CALL_ID}12", "events")]},
            {"role": "tool", "tool_call_id": f"{SERVER_CALL_ID}1", "content": "no changes"},
            {"role": "tool", "tool_call_id": f"{SERVER_CALL_ID}12", "content": "none"},
            {"role": "assistant", "content": "", "tool_calls": [call("D681PevKs", "logs")]},
            {"role": "tool", "tool_call_id": "D681PevKs", "content": "OOMKilled"},
            {"role": "assistant", "content": "Reading the logs.", "tool_calls": [call("call_abc_1", "logs")]},
            {"role": "tool", "tool_call_id": "call_abc_1", "content": "OOMKilled"}]


def test_sent_gives_server_made_calls_nine_letters_and_digits_and_null_beside_calls():
    messages = history()
    kept = copy.deepcopy(messages)
    out = openai_compatible.sent(messages)
    assert [c["id"] for c in out[1]["tool_calls"]] == ["kstep0001", "kstep0012"]
    assert [m["tool_call_id"] for m in out[2:4]] == ["kstep0001", "kstep0012"]
    assert all(len(c["id"]) == 9 and c["id"].isalnum() for c in out[1]["tool_calls"])
    assert out[1]["content"] is None and out[4]["content"] is None
    # the model's own ids and a step with text go as they are
    assert out[4]["tool_calls"][0]["id"] == "D681PevKs" and out[5]["tool_call_id"] == "D681PevKs"
    assert out[6] == kept[6] and out[7] == kept[7] and out[0] == kept[0]
    assert messages == kept  # the loop's own messages keep their ids and text


def test_sent_leaves_a_request_with_nothing_to_change_as_it_is():
    plain = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "Two."}, {"role": "tool", "tool_call_id": "x", "content": ""}]
    assert openai_compatible.sent(plain) is plain
    assert openai_compatible.sent(None) is None
    odd = [{"role": "assistant", "content": "", "tool_calls": [f"{SERVER_CALL_ID}1"]}]  # not a call dict: kept, content null
    assert openai_compatible.sent(odd)[0] == {"role": "assistant", "content": None, "tool_calls": [f"{SERVER_CALL_ID}1"]}
    long = [{"role": "tool", "tool_call_id": f"{SERVER_CALL_ID}12345", "content": ""}]  # past four digits: kept
    assert openai_compatible.sent(long) is long


def test_text_reads_a_string_or_the_text_chunks_of_a_list():
    assert openai_compatible.text("Two.") == "Two." and openai_compatible.text("") == ""
    assert openai_compatible.text(None) == "" and openai_compatible.text(7) == ""
    chunks = [{"type": "thinking", "thinking": [{"type": "text", "text": "hidden"}]}, {"type": "text", "text": "Two "},
              SimpleNamespace(type="text", text="clusters."), {"type": "image_url", "image_url": "x"}, {"type": "text", "text": None}]
    assert openai_compatible.text(chunks) == "Two clusters."


def test_call_in_text_is_one_call_to_an_offered_tool_written_as_a_json_object():
    call_in_text = openai_compatible.call_in_text
    assert call_in_text('{"name": "list_clusters", "arguments": "{}"}', TOOLS)
    assert call_in_text(' \n{"name": "list_clusters", "parameters": {}}\n', TOOLS)
    assert not call_in_text('{"name": "k8s_scale", "arguments": "{}"}', TOOLS)  # a tool the request did not offer
    assert not call_in_text('{"name": "list_clusters", "arguments": "{}", "note": "x"}', TOOLS)
    assert not call_in_text('{"name": "list_clusters"}', TOOLS)
    assert not call_in_text('Two clusters: {"name": "list_clusters", "arguments": "{}"}', TOOLS)
    assert not call_in_text('{"name": "list_clusters", "arguments": "{}"', TOOLS)  # not whole
    assert not call_in_text('[{"name": "list_clusters", "arguments": "{}"}]', TOOLS)
    assert not call_in_text('{"name": "list_clusters", "arguments": "{}"}', [])
    assert not call_in_text(None, TOOLS)
    assert openai_compatible.may_be_call("  {") and not openai_compatible.may_be_call("Two {")
    assert "no tool ran" in str(openai_compatible.ToolCallAsText())


def schema_422(*fields):
    e = Exception("Error code: 422")
    e.status_code, e.param = 422, None
    e.body = {"object": "error", "message": {"detail": [{"type": "extra_forbidden", "loc": ["body", f], "msg": "Extra inputs are not permitted"}
                                                       for f in fields]}}
    return e


def test_a_schema_checks_422_names_the_option_to_leave_out_only_at_such_an_endpoint():
    assert provider_adapter._refused_param(schema_422("stream_options", "logit_bias"), True) == "logit_bias"
    assert provider_adapter._refused_param(schema_422("logit_bias"), False) is None  # a provider's own API: as before
    assert provider_adapter._refused_param(schema_422("stream_options"), True) is None  # not one to leave out
    top = schema_422()
    top.body = {"detail": [{"loc": ["body", "top_p"]}, {"loc": ["query", "seed"]}, {"loc": ["body", "messages", 1, "role"]}]}
    assert provider_adapter._refused_param(top, True) == "top_p"
    as_400 = schema_422("logit_bias")
    as_400.status_code = 400
    assert provider_adapter._refused_param(as_400, True) is None  # a 400 is read as before: param or the message


@pytest.mark.asyncio
async def test_an_openai_compatible_endpoint_gets_the_forms_and_a_providers_own_api_the_bytes_it_got(monkeypatch):
    bodies = serve(monkeypatch, [answer((), 1, "fc-1"), answer((), 2, content="Done.")])
    _, messages = await investigate(service_for("custom", "https://api.mistral.ai/v1", "mistral-small-latest"))
    first = loads(bodies)[0]["messages"]
    assert first[2]["tool_calls"][0]["id"] == "kstep0001" and first[2]["content"] is None and first[3]["tool_call_id"] == "kstep0001"
    assert messages[2]["tool_calls"][0]["id"] == f"{SERVER_CALL_ID}1" and messages[2]["content"] == ""
    for provider, base_url, model in OWN_API:
        bodies = serve(monkeypatch, [answer((), 1, "fc-1"), answer((), 2, content="Done.")])
        await investigate(service_for(provider, base_url, model))
        sent = loads(bodies)
        assert sent[0]["messages"][2]["tool_calls"][0]["id"] == f"{SERVER_CALL_ID}1", provider
        steps = [m for b in sent for m in b["messages"] if m.get("tool_calls")]
        assert steps and all(m["content"] == "" for m in steps), provider
        assert json.dumps(sent).count("kstep") == 0
