"""The context size saved on a model setting reaches the service the chat runs on, so the context meter reads it."""
import dataclasses

import pytest

from app import api
from app.services import model_config_service as mcs
from app.services.ai import context_note


def resolved(**over):
    base = dict(
        provider="openai", model="m", base_url=None, api_key="sk-test-key-1234", extra_headers=None,
        tls_verify=True, ca_cert=None, options={}, installer_base_url=False,
    )
    base.update(over)
    return mcs.ResolvedModelConfig(**base) if dataclasses.is_dataclass(mcs.ResolvedModelConfig) else type("R", (), base)()


def test_saved_value_is_the_meter_limit():
    service = api._new_ai_service_plain(resolved(context_tokens=1000))
    assert service.context_tokens == 1000
    note = context_note.build(None, 250, service)
    assert note["limit_tokens"] == 1000 and note["used_tokens"] == 250


def test_no_value_is_as_before():
    service = api._new_ai_service_plain(resolved())
    assert service.context_tokens is None
    assert context_note.build(None, 250, service) is None


def test_options_value_still_counts_without_a_saved_one():
    service = api._new_ai_service_plain(resolved(options={"context_tokens": 2000}))
    assert context_note.build(None, 500, service)["limit_tokens"] == 2000


def test_mcp_read_tools_take_the_trace_insight_arguments_only_with_the_switch(monkeypatch):
    from app import mcp_server

    monkeypatch.delenv("AI_TRACE_INSIGHTS", raising=False)
    off = mcp_server._read_tools()
    assert "group" not in off["traces_search"].input_schema["properties"]
    assert "slow_trace_id" not in off["traces_compare"].input_schema["properties"]
    monkeypatch.setenv("AI_TRACE_INSIGHTS", "true")
    on = mcp_server._read_tools()
    assert "group" in on["traces_search"].input_schema["properties"]
    assert "slow_trace_id" in on["traces_compare"].input_schema["properties"]


def test_a_changed_value_changes_the_hash_and_none_keeps_it():
    assert api._config_hash(resolved(context_tokens=1000)) != api._config_hash(resolved(context_tokens=2000))
    assert api._config_hash(resolved(context_tokens=None)) == api._config_hash(resolved())


@pytest.mark.parametrize("before, after", [
    ({}, {"extra_headers": {"X-Tenant": "a"}}),
    ({"extra_headers": {"X-Tenant": "a"}}, {"extra_headers": {"X-Tenant": "b"}}),
    ({"ca_cert": "first"}, {"ca_cert": "second"}),
])
def test_a_changed_header_or_ca_rebuilds_the_client(before, after):
    """Another replica learns a change only from the stored config, by this hash."""
    assert api._config_hash(resolved(**before)) != api._config_hash(resolved(**after))
    assert "first" not in api._config_hash(resolved(ca_cert="first"))
