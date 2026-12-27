"""A store the cluster list did not name because the list was not read, or whose names did not answer, is not one the
cluster does not have."""
import json
import time
from types import SimpleNamespace

import pytest

from app.services.ai import dashboard_builder as builder
from app.services.ai import dashboard_material as material
from app.services.ai import features
from app.services.investigation import prompt, runner
from tests.test_investigation_window import FakeService, cfg, completion, install_loop, row

UNREAD = {"traceStore": {"enabled": True, "clusters": [], "clustersUnread": True},
          "logSearch": {"enabled": True, "clusters": [], "clustersUnread": True}}
NONE = {"traceStore": {"enabled": True, "clusters": ["other"]}, "logSearch": {"enabled": True, "clusters": ["other"]}}


def _service(said):
    async def get_features():
        return said

    return SimpleNamespace(cluster_name="prod", token=None, k8s_service=SimpleNamespace(get_features=get_features))


@pytest.fixture(autouse=True)
def _clean():
    features._cache.clear()
    yield
    features._cache.clear()


@pytest.mark.parametrize("said,expected", [(UNREAD, "unread"), (NONE, "no_store")])
async def test_a_store_of_an_unread_cluster_list_is_not_said_to_be_absent(monkeypatch, said, expected):
    monkeypatch.setattr(features, "permitted", lambda *a, **k: True)
    for tool in (material.LOGS_TOOL, material.TAGS_TOOL):
        features._cache.clear()
        assert await builder._store_offered(_service(said), tool, "prod", time.monotonic() + 5) == expected
    got = await builder._stores(_service(said), None, "prod", "ok", time.monotonic() + 5)
    assert got == {"metrics": "ok", "logs": expected, "traces": expected}


@pytest.mark.parametrize("reason,expected", [
    ("trace search is not configured for this cluster", "no_store"),
    ("attribute lists not served by this trace store", "unread"),
    ("the trace store's Service obs/tempo is not installed", "unread"),
])
async def test_trace_names_a_store_does_not_give_are_unread_not_absent(reason, expected):
    async def traces():
        return json.dumps({"status": "unavailable", "feature": "traceStore", "reason": reason})

    state, _, _ = await material.read_trace_names(traces, time.monotonic() + 5)
    assert state == expected


def test_an_investigation_that_could_not_read_the_features_is_not_told_the_cluster_lacks_one():
    args = dict(cluster="prod", namespace="shop", language="English")
    assert "when they are not, the cluster has no such feature.\n" in prompt.system_prompt(**args)
    unread = prompt.system_prompt(**args, stores_unread=True)
    assert "the cluster has no such feature" not in unread and "do not write that it has no such feature" in unread


async def test_a_run_whose_features_did_not_answer_tells_the_model_so(monkeypatch):
    async def down():
        raise RuntimeError("k8s-service did not answer")

    service = FakeService([completion(content="## Summary\nok")])
    service.k8s_service, service.cluster_name = SimpleNamespace(get_features=down), "self"
    install_loop(monkeypatch, service, [])

    async def token(c, cluster, ns):
        return "investigator-token"

    monkeypatch.setattr(runner, "fetch_token", token)
    await runner.investigate(cfg(max_steps=2), row())
    assert "do not write that it has no such feature" in service.completions.calls[0]["messages"][0]["content"]


@pytest.mark.parametrize("fails", [1, 0])
async def test_a_run_reads_the_features_once_and_offers_the_tools_its_words_speak_of(monkeypatch, fails):
    calls = []

    async def get_features():
        calls.append(1)
        if len(calls) <= fails:
            raise RuntimeError("k8s-service did not answer")
        return {"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]}}

    service = FakeService([completion(content="## Summary\nok")])
    service.k8s_service, service.cluster_name = SimpleNamespace(get_features=get_features), "self"
    install_loop(monkeypatch, service, [])
    seen = []
    real = features.gate_tools

    async def gate(tools, svc):
        out = await real(tools, svc)
        seen.append(svc.read_features)
        return out

    async def token(c, cluster, ns):
        return "investigator-token"

    monkeypatch.setattr(features, "gate_tools", gate)
    monkeypatch.setattr(runner, "fetch_token", token)
    await runner.investigate(cfg(max_steps=2), row())
    assert len(calls) == 1
    said = None if fails else await features.fetch_features(service.k8s_service, "self")
    assert seen == [said]


async def test_tags_refused_for_the_whole_cluster_leave_the_namespace_read_named(monkeypatch):
    async def ok(*a, **k):
        return "not_offered", None, False

    async def refused(*a, **k):
        return "forbidden", None, False

    async def nothing(*a, **k):
        return "not_offered", None

    monkeypatch.setattr(material, "read_trace_names", refused)
    monkeypatch.setattr(material, "_get", nothing)
    monkeypatch.setattr(builder, "_names_reader", lambda *a: ok)

    async def traces():
        return "{}"

    out = await material.gather(None, None, "prod", "", traces, offered={material.TAGS_TOOL})
    assert "trace attributes: this user may not read them for the whole cluster; traces_tags with a namespace may still answer" in out.text
    assert "trace attributes: could not be read this time" not in out.text


def test_a_store_kubeast_does_not_read_is_not_said_to_be_missing_from_the_cluster():
    plan = {"checked": {"queries": 1}, "checklist": {"rows": [{"signal": "logs", "state": "no_store"}]}}
    assert builder.pending_fields(plan)["not_on_the_board"][0]["why"] == "Kubeast reads no such store for this cluster"
