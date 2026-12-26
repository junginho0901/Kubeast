"""ai.causeMode: a request that looks for a cause (a cause question in AI Chat, an alert investigation) reads a tool result
up to limits.CAUSE_TOOL_RESULT_CHARS unless its model sets its own tool_result_chars, and its issues call tells tool-server
that length (result_chars), so tool-server answers in the cause mode's shape within what the model reads. Other requests
are as before (test_issues_dispatch_off.py)."""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.security import TokenPayload
from app.services.ai import limits
from app.services.ai.tool_dispatch import execute_function_with_context
from tests.test_cause_mode import _tool_chunk, chat, hypotheses
from tests.test_chat_turn_edges import text_chunk


def service(options=None, cause=None):
    s = SimpleNamespace(user_role="admin", token=TokenPayload(user_id="u", role="admin", permissions=("*",)),
                        options=options or {}, _is_tool_allowed=MagicMock(return_value=True),
                        _call_tool_server=AsyncMock(return_value='{"summary": {}}'), k8s_service=MagicMock())
    if cause is not None:
        limits.mark_cause(s, cause)
    return s


def test_the_cause_default_and_the_models_own_length():
    assert limits.CAUSE_TOOL_RESULT_CHARS == 12000 and limits.TOOL_RESULT_CHARS == 6000
    assert limits.tool_result_chars(service()) == 6000
    assert limits.tool_result_chars(service(cause=True)) == 12000
    assert limits.tool_result_chars(service(cause=False)) == 6000
    # a model's own length stands in both, also when it is shorter
    for cause in (True, False):
        assert limits.tool_result_chars(service({"tool_result_chars": 9000}, cause=cause)) == 9000
        assert limits.tool_result_chars(service({"tool_result_chars": 3000}, cause=cause)) == 3000
    # a value out of range or of another type is read as none
    assert limits.tool_result_chars(service({"tool_result_chars": "20000"}, cause=True)) == 12000
    assert limits.tool_result_chars(service({"tool_result_chars": 500}, cause=True)) == 12000
    # a stand-in whose every attribute exists is not marked
    assert not limits.in_cause_call(MagicMock()) and limits.tool_result_chars(MagicMock(options={})) == 6000
    marked = service(cause=True)
    limits.mark_cause(marked, False)
    assert not limits.in_cause_call(marked)


@pytest.mark.asyncio
@pytest.mark.parametrize("options, chars", [({}, 12000), ({"tool_result_chars": 9000}, 9000)])
async def test_issues_in_a_cause_call_is_told_the_length_and_kept_apart(options, chars):
    s = service(options, cause=True)
    ctx = SimpleNamespace(state={}, cache={})
    await execute_function_with_context(s, "issues", {"namespace": "shop", "result_chars": 1}, ctx)
    (name, sent), _ = s._call_tool_server.await_args
    assert name == "issues" and sent == {"namespace": "shop", "result_chars": chars}
    assert [key.split("|grant=")[0] for key in ctx.cache] == [f'default|issues_{{"namespace": "shop", "result_chars": 1}}|result_chars={chars}']
    # the same call outside a cause call is another answer: not given from the cache
    plain = service(options)
    await execute_function_with_context(plain, "issues", {"namespace": "shop", "result_chars": 1}, ctx)
    assert plain._call_tool_server.await_args.args == ("issues", {"namespace": "shop"}) and len(ctx.cache) == 2


@pytest.mark.asyncio
async def test_other_tools_are_not_told_the_length():
    s = service(cause=True)
    await execute_function_with_context(s, "storage_summary", {"namespace": "shop"}, SimpleNamespace(state={}, cache={}))
    assert s._call_tool_server.await_args.args == ("storage_summary", {"namespace": "shop"})


def _tool_result(sent):
    (message,) = [m for m in sent[1]["messages"] if m["role"] == "tool"]
    return message["content"]


@pytest.mark.asyncio
async def test_a_cause_question_in_the_chat_reads_a_result_to_the_cause_length(monkeypatch):
    shown, _saved, sent = await chat(monkeypatch, "app-1이 왜 계속 죽어?", [
        [_tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "coredns-7d9f8-x2x4k", "namespace": "kube-system"})],
        [_tool_chunk("c2", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k", "namespace": "default"})],  # the symptom's own log
        [text_chunk("DNS answers nothing.\n" + hypotheses(
            "h1", {"id": "h1", "state": "cause", "resource": "Deployment/kube-system/coredns", "for": [1]},
            {"id": "h2", "state": "symptom", "resource": "Deployment/app-1", "for": [2]}))],
    ], {"k8s_get_pod_logs": "line\n" * 4000}, offered=("k8s_get_pod_logs",))
    assert shown == "DNS answers nothing."
    # a log is cut keeping its end, under the log cut's mark, after its call number (cause_ledger)
    result = _tool_result(sent)
    assert result.startswith("[call 1]\n... (earlier lines truncated for LLM) ...")
    assert 11000 < len(result) - len("[call 1]\n") <= 12000 + 50


@pytest.mark.asyncio
async def test_another_question_in_the_chat_reads_a_result_to_the_default(monkeypatch):
    _shown, _saved, sent = await chat(monkeypatch, "Show me the logs of app-1.", [
        [_tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k"})],
        [text_chunk("Here they are.")],
    ], {"k8s_get_pod_logs": "line\n" * 4000})
    assert 5000 < len(_tool_result(sent)) <= 6000 + 50


def _shaped(rows=0, candidates=(), symptoms=(), other=(), **more):
    """tool-server's issues answer in the cause mode's shape (issues_shape.go)."""
    summary = {"namespace": more.pop("namespace", "apps"), "rows": rows, "follow": "…"}
    if "left_out" in more:
        summary["left_out"] = more.pop("left_out")
    return json.dumps({"summary": summary, "candidates": list(candidates), "symptoms": list(symptoms), "other": list(other),
                       "generated_at": "2026-11-30T12:00:00Z", "shape_note": "…", **more})


@pytest.mark.parametrize("args, raw, normal, held_none", [
    ({"namespace": "apps"}, _shaped(), ["issues"], "empty"),
    ({"namespace": "apps", "severity": "critical"}, _shaped(), [], "empty"),  # the other severities were not read
    ({"namespace": "apps"}, _shaped(rows=4, candidates=[{"id": "Deployment/apps/web", "rows": 4}]), [], ""),
    ({"namespace": "apps"}, _shaped(rows=40, left_out="to fit 5625 characters, left out: 3 of 3 other rows (3 rows)."), [], ""),
    ({"namespace": "apps"}, _shaped(rows=0, left_out="to fit 700 characters, left out: the notes."), [], "empty"),
    ({}, _shaped(namespace=["apps", "web"]), ["issues"], "empty"),
])
def test_an_investigations_verdict_reads_the_shaped_issue_check(args, raw, normal, held_none):
    """The verdict's facts (investigation/verdict.py) read the cause mode's answer as the one before it."""
    from tests.test_investigation_verdict import facts_of
    from app.services.investigation import verdict

    facts, log = facts_of(("issues", args, raw))
    assert [i["check"] for i in verdict.lists(log, facts, [])["checked_normal"]] == normal
    assert facts.held_none(1) == held_none


def test_a_shaped_answer_is_empty_only_when_it_counts_no_row():
    from app.services.investigation import answers

    assert answers.empty("issues", _shaped())
    assert not answers.empty("issues", _shaped(rows=3, symptoms=[{"id": "Pod/apps/web-1"}]))
    assert not answers.empty("issues", _shaped(rows=40, left_out="to fit 700 characters, left out: 1 of 1 candidates (40 rows)."))
    # another tool's summary counts nothing
    assert answers.empty("timeline", json.dumps({"summary": {"rows": 3}, "results": []}))


def test_an_investigations_verdict_takes_the_shaped_answers_unread_lists():
    from tests.test_investigation_verdict import facts_of
    from app.services.investigation import verdict

    facts, log = facts_of(("issues", {"namespace": "apps"}, _shaped(not_read={"deployments": "deployments.apps is forbidden"}, not_read_note="n")))
    got = verdict.lists(log, facts, [])
    assert got["checked_normal"] == [] and facts.held_none(1) == "unread"
    assert [(i["check"], i["detail"], i["namespace"]) for i in got["not_looked_at"] if "check" in i] == [
        ("issues/deployments", "deployments.apps is forbidden", "apps")]
    # a grant limited to namespaces reads no nodes: the summary names them as the answer before named them
    facts, log = facts_of(("issues", {}, _shaped(namespace=["apps"], not_read={"nodes": "nodes is forbidden"})))
    assert [i["check"] for i in verdict.lists(log, facts, [])["not_looked_at"] if "check" in i] == ["issues/nodes"]


@pytest.mark.asyncio
@pytest.mark.parametrize("cause_mode, chars", [(True, 12000), (False, 6000)])
async def test_an_investigation_reads_a_result_to_the_cause_length(monkeypatch, cause_mode, chars):
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row, tool_call

    class Long(FakeService):
        async def _execute_function_with_context(self, name, args, ctx):
            self.executed.append((name, args))
            return "pod-1 0/1 CrashLoopBackOff\n" * 1000

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    s = Long([
        completion(calls=[tool_call("c1", "k8s_get_resources", {"resource_type": "pods", "namespace": "apps"})]),
        completion(content="## Summary\nCrash looping."),
        completion(content="## Summary\nCrash looping."),
    ])
    install_loop(monkeypatch, s, [])
    await runner.investigate(cfg(max_steps=4, cause_mode=cause_mode), row())
    assert limits.in_cause_call(s) is cause_mode
    tool_messages = [m for m in s.completions.calls[1]["messages"] if m["role"] == "tool"]
    assert tool_messages and all(len(m["content"]) <= chars + 200 for m in tool_messages)
    assert any(len(m["content"]) > chars - 1000 for m in tool_messages)
