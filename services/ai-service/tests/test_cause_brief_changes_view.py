"""The incident brief reads the timeline's changes view with ai.causeMode itself (tools.brief_changes_view_on), as an
alert investigation's step 0 reads it with changesFirst: with ai.timelineChanges off (the chart's default) the brief's own
reads keep `view: changes` through dispatch (tools.brief_reads), while the model is still not offered the view, its
prompt does not name it, and a call of the model naming it reaches tool-server without it. With the mode off nothing
changes. Through the chat's real dispatch (tool_dispatch.execute_function_with_context), tool-server stood in."""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.ai import features, prompts, tools
from app.services.ai.tool_dispatch import execute_function_with_context
from tests import cause_brief_fixtures as fx
from tests.test_chat_turn_edges import parsed, stream, text_chunk

ALL_TOOLS = tools.module_tools()
OFFERED = ("issues", "timeline", "resource_graph", "k8s_get_pod_logs", "k8s_describe_resource")
CONFIG_KEY = next(s for s in fx.states() if s.name == "config-key")
QUESTION = "Why is ordering-api failing?"
MODEL_CALL = {"namespace": "ordering", "view": "changes", "since_time": "2026-11-30T10:00:00Z"}


@pytest.fixture(autouse=True)
def _clear_cache():
    features.clear_cache()
    yield
    features.clear_cache()


def tool_chunk(cid, name, args):
    fn = SimpleNamespace(name=name, arguments=json.dumps(args))
    delta = SimpleNamespace(content=None, tool_calls=[SimpleNamespace(index=0, id=cid, function=fn)])
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


async def chat(monkeypatch, *, timeline_changes, cause_mode, question=QUESTION):
    """One chat turn whose model calls timeline with the changes view, then answers: every tool call goes through the
    real dispatch to a tool-server stand-in that answers from the config-key state. (the tool-server calls, the model's
    requests)."""
    from app.services.ai import streaming

    monkeypatch.setenv("AI_TIMELINE_CHANGES", timeline_changes)
    monkeypatch.setenv("AI_CAUSE_MODE", cause_mode)
    for name in ("ALERT_INVESTIGATION_CHANGES_FIRST", "AI_TOOL_RESULTS_JSON", "AI_QUIET_CHANGES"):
        monkeypatch.delenv(name, raising=False)
    reached, sent = [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            pass

        async def get_messages(self, sid):
            return [SimpleNamespace(role="user", content=question)]

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            pass

        async def update_session_title(self, sid, title):
            pass

    async def get_db_service():
        return DB()

    async def audit(**kw):
        return True

    async def ready():
        return True, None

    async def no_budget(*a, **kw):
        return None

    async def same_tools(ts, service):
        return ts

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", audit)
    monkeypatch.setattr("app.services.audit_writer.audit_ready", ready)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    replies = [[tool_chunk("c1", "timeline", MODEL_CALL)], [text_chunk("The ConfigMap lost its key.")],
               [text_chunk("The ConfigMap lost its key.")], [text_chunk("The ConfigMap lost its key.")]]

    async def create(**kwargs):
        sent.append(json.loads(json.dumps(kwargs, default=str)))
        return stream(replies.pop(0))

    async def tool_server(name, args):
        reached.append((name, dict(args)))
        return fx.answer(CONFIG_KEY, "081", name, args)

    # the model is offered timeline as the switches leave it (features.gate_tools, stood in above, applies them)
    offered = tools.offer_timeline_changes([t for t in ALL_TOOLS if t["function"]["name"] in OFFERED])
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="anthropic", user_role="admin", tier="default", cluster_name="self",
        token=None, k8s_service=MagicMock(),
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: offered,
        _filter_tools_for_output_preference=lambda ts, message: ts,
        _is_tool_allowed=MagicMock(return_value=True),
        _call_tool_server=tool_server,
    )

    async def execute(name, args, ctx):
        return await execute_function_with_context(service, name, args, ctx)

    service._execute_function_with_context = execute
    events = parsed([e async for e in streaming.session_chat_stream(
        service, "s1", question, audit_actor={"user_id": "u1", "email": "u1@example.test"})])
    assert events[-1] == "[DONE]", events
    return reached, sent


def views(reached):
    return [(name, args.get("view")) for name, args in reached if name == "timeline"]


def offered_timeline(request):
    (timeline,) = [t for t in request.get("tools") or [] if t["function"]["name"] == "timeline"]
    return timeline


@pytest.mark.asyncio
async def test_with_the_changes_view_off_the_brief_reads_it_and_the_model_neither_gets_nor_keeps_it(monkeypatch):
    reached, sent = await chat(monkeypatch, timeline_changes="false", cause_mode="true")
    *brief, model = views(reached)
    # the brief: the changes view of every namespace, the Warning events, the named namespace's changes view
    assert brief == [("timeline", "changes"), ("timeline", None), ("timeline", "changes")]
    assert model == ("timeline", None)  # the model's call: dispatch dropped the view
    assert reached[-1][1] == {k: v for k, v in MODEL_CALL.items() if k != "view"}
    # the model is not offered the view and its prompt does not name it
    for request in sent:
        timeline = offered_timeline(request)
        assert tools.TIMELINE_CHANGES_PARAM not in timeline["function"]["parameters"]["properties"]
        assert "changes" not in json.dumps(timeline)
        assert 'view: "changes"' not in request["messages"][0]["content"]
    # the brief has the changes with their fields: the ConfigMap write linked to the candidate, and no "view is off"
    brief_text = next(m["content"] for m in sent[0]["messages"] if m["role"] == "tool")
    doc = json.loads(brief_text[len("[call 0]\n"):])
    change = doc["candidates"][0]["changes"][0]
    assert (change["object"], change["what"], change["link"]) == ("ConfigMap/ordering/ordering-settings", "written", "config")
    assert not any("ai.timelineChanges" in n.get("why", "") for n in doc["not_read"])


@pytest.mark.asyncio
async def test_with_the_changes_view_on_the_brief_and_the_model_both_keep_it(monkeypatch):
    reached, sent = await chat(monkeypatch, timeline_changes="true", cause_mode="true")
    assert views(reached) == [("timeline", "changes"), ("timeline", None), ("timeline", "changes"), ("timeline", "changes")]
    assert tools.TIMELINE_CHANGES_PARAM in offered_timeline(sent[0])["function"]["parameters"]["properties"]


@pytest.mark.asyncio
async def test_with_the_mode_off_no_brief_and_the_models_call_is_sent_as_before(monkeypatch):
    reached, sent = await chat(monkeypatch, timeline_changes="false", cause_mode="false")
    assert reached == [("timeline", {k: v for k, v in MODEL_CALL.items() if k != "view"})]
    assert not any(m["role"] == "tool" for m in sent[0]["messages"])


@pytest.mark.asyncio
@pytest.mark.parametrize("timeline_changes, cause_mode, in_brief, keeps", [
    ("false", "false", False, False), ("false", "false", True, False),  # the mode off: as before, in a brief's read too
    ("false", "true", False, False),  # the mode on, the model's call: dropped
    ("false", "true", True, True),    # the mode on, the brief's read: kept
    ("true", "false", False, True), ("true", "true", False, True),
])
async def test_dispatch_keeps_the_view_for_the_briefs_reads_only(monkeypatch, timeline_changes, cause_mode, in_brief,
                                                                  keeps):
    monkeypatch.setenv("AI_TIMELINE_CHANGES", timeline_changes)
    monkeypatch.setenv("AI_CAUSE_MODE", cause_mode)
    monkeypatch.delenv("ALERT_INVESTIGATION_CHANGES_FIRST", raising=False)
    service = SimpleNamespace(user_role="admin", _is_tool_allowed=MagicMock(return_value=True),
                              _call_tool_server=AsyncMock(return_value='{"ok": true}'), k8s_service=MagicMock())
    ctx = SimpleNamespace(session_id="s1", state={}, cache={})
    args = {"view": "changes", "namespace": "shop", "since_time": "4h"}
    if in_brief:
        with tools.brief_reads():
            await execute_function_with_context(service, "timeline", dict(args), ctx)
    else:
        await execute_function_with_context(service, "timeline", dict(args), ctx)
    sent = {"namespace": "shop", "since_time": "4h"} | ({"view": "changes"} if keeps else {})
    service._call_tool_server.assert_awaited_once_with("timeline", sent)
    assert tools.changes_view_on("s1") is (timeline_changes == "true")  # outside the brief's read: as the switch says


def test_the_briefs_view_follows_either_switch_and_the_model_is_offered_it_only_with_its_own(monkeypatch):
    for timeline_changes, cause_mode, brief, offered in (("false", "false", False, False), ("false", "true", True, False),
                                                          ("true", "false", True, True), ("true", "true", True, True)):
        monkeypatch.setenv("AI_TIMELINE_CHANGES", timeline_changes)
        monkeypatch.setenv("AI_CAUSE_MODE", cause_mode)
        assert tools.brief_changes_view_on() is brief
        (timeline,) = tools.offer_timeline_changes([t for t in ALL_TOOLS if t["function"]["name"] == "timeline"])
        assert (tools.TIMELINE_CHANGES_PARAM in timeline["function"]["parameters"]["properties"]) is offered
        assert ('view: "changes"' in prompts.system_message()) is offered
