"""kubeast_ai_tool_calls_total (app/services/ai/tool_calls.py, docs/metrics.md): one count per tool call of the chat and of
an alert investigation, by tool and outcome, the tool "other" for a name Kubeast has no tool of."""
import json

import pytest

from app.services.ai import repeats, tool_calls
from app.services.investigation import runner
from app.services.tool_whitelists import ACTION_TOOL_NAMES, READONLY_TOOL_NAMES, WRITE_TOOL_NAMES
from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row, tool_call
from tests.test_repeated_reads import ACTOR, PODS, POD_LIST, _call, _patch_audit, _Service

LOGS = {"namespace": "apps", "pod_name": "p"}


def counts():
    """{(tool, outcome): value} of every series the counter has."""
    from prometheus_client import REGISTRY

    out = {}
    for metric in REGISTRY.collect():
        if metric.name != "kubeast_ai_tool_calls":
            continue
        for s in metric.samples:
            if s.name == "kubeast_ai_tool_calls_total":
                assert set(s.labels) == {"service", "tool", "outcome"} and s.labels["service"] == "ai"
                out[(s.labels["tool"], s.labels["outcome"])] = s.value
    return out


def added(before):
    return {k: v - before.get(k, 0.0) for k, v in counts().items() if v != before.get(k, 0.0)}


@pytest.fixture
def refuse(monkeypatch):
    monkeypatch.setenv("AI_REFUSE_REPEATED_READS", "true")


@pytest.mark.parametrize("answer, outcome", [
    (POD_LIST, "ok"),
    ("NAME READY\npod-1 0/1", "ok"),
    ('{"status": "not_found", "message": "no pod p"}', "ok"),
    ('{"status": "pending_approval", "approval_id": "a1"}', "ok"),
    ('{"error": "Error in k8s_get_resources: timeout"}', "error"),
    ('{"status": "forbidden", "message": "no"}', "refused"),
    ('{"status": "not_permitted", "message": "no"}', "refused"),
    ('{"status": "audit_unavailable"}', "refused"),
    ('{"status": "rate_limited"}', "refused"),
    ('{"status": "busy", "message": "the log store is busy"}', "refused"),
])
def test_an_answer_reads_as_its_audit_row_reads_it(answer, outcome):
    assert tool_calls.outcome_of(answer) == outcome


def test_every_tool_of_the_lists_is_its_own_label_and_any_other_name_is_other():
    for name in READONLY_TOOL_NAMES | WRITE_TOOL_NAMES | ACTION_TOOL_NAMES | {"anomaly_rank", "resource_graph", "timeline", "k8s_diff", "hygiene"}:
        assert tool_calls.tool_label(name) == name
    for name in ("made_up", "", None, 3, "K8S_GET_RESOURCES"):
        assert tool_calls.tool_label(name) == "other"


def test_nothing_is_made_before_a_call_and_an_unknown_outcome_counts_nothing():
    before = counts()
    tool_calls.counted("k8s_get_resources", "queued")
    assert added(before) == {}
    assert tool_calls.REFUSAL_STATUSES == frozenset({"forbidden", "not_permitted", "audit_unavailable", "rate_limited", "busy", "namespace_required"})


@pytest.mark.asyncio
async def test_each_chat_call_counts_once_by_its_outcome(monkeypatch):
    _patch_audit(monkeypatch)
    service = _Service([POD_LIST, '{"error": "timeout"}', '{"status": "forbidden", "message": "no"}'])
    guard = repeats.RepeatGuard(clock=lambda: 50.0)
    before = counts()
    await _call(service, guard, PODS, 1, 0)
    await _call(service, guard, dict(PODS), 2, 1)  # the same read again: held
    await _call(service, guard, {**PODS, "namespace": "shop"}, 3, 2)
    await _call(service, guard, {**PODS, "namespace": "web"}, 4, 3)
    assert service.executed == ["k8s_get_resources"] * 3
    assert added(before) == {("k8s_get_resources", "ok"): 1, ("k8s_get_resources", "repeated"): 1,
                             ("k8s_get_resources", "error"): 1, ("k8s_get_resources", "refused"): 1}


@pytest.mark.asyncio
async def test_a_chat_call_of_a_tool_kubeast_has_not_counts_as_other(monkeypatch):
    from app.services.ai import streaming

    _patch_audit(monkeypatch)
    service = _Service(['{"error": "Unknown function: made_up"}'])  # what tool_dispatch answers a name it has no branch for
    before = counts()
    await streaming._call_tool(service, None, None, "s1", [], None, "made_up", {}, iteration=1, audit_actor=ACTOR,
                               audit_http=None, call_id=0, repeats=None)
    assert added(before) == {("other", "error"): 1}


@pytest.mark.asyncio
async def test_each_investigation_call_counts_once_by_its_outcome(monkeypatch, refuse):
    service = FakeService([
        completion(calls=[tool_call("c1", "k8s_get_pod_logs", LOGS),
                          tool_call("c2", "k8s_delete_resource", {"resource_type": "pod", "resource_name": "p"})]),
        completion(calls=[tool_call("c3", "k8s_get_pod_logs", dict(LOGS)), tool_call("c4", "made_up", {})]),
        completion(content="## Summary\nok"),
    ])
    install_loop(monkeypatch, service, [])
    before = counts()
    out = await runner.investigate(cfg(max_steps=5), row())
    assert service.executed == [("k8s_get_pod_logs", LOGS)]
    assert [c["tool"] for c in out["tool_calls"]] == ["k8s_get_pod_logs", "k8s_delete_resource", "k8s_get_pod_logs", "made_up"]
    assert added(before) == {("k8s_get_pod_logs", "ok"): 1, ("k8s_delete_resource", "refused"): 1,
                             ("k8s_get_pod_logs", "repeated"): 1, ("other", "refused"): 1}


@pytest.mark.asyncio
async def test_an_investigation_tool_that_fails_counts_error(monkeypatch):
    class Failing(FakeService):
        async def _execute_function_with_context(self, name, args, ctx):
            self.executed.append((name, args))
            raise RuntimeError("tool-server did not answer")

    service = Failing([completion(calls=[tool_call("c1", "k8s_get_resources", PODS)]), completion(content="## Summary\nok")])
    install_loop(monkeypatch, service, [])
    before = counts()
    out = await runner.investigate(cfg(max_steps=5), row())
    assert json.dumps(out["tool_calls"][0]).count("tool-server did not answer") == 1
    assert added(before) == {("k8s_get_resources", "error"): 1}
