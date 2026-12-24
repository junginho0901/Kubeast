"""The new-dashboard screen asks once more about an answer that called tools, read no names and made no draft
(dashboard_draft.ask_once_more), on the API-key loop and on Claude Code; AI Chat is not asked."""
from types import SimpleNamespace

import pytest

from app.services.ai import dashboard_draft as draft
from app.services.ai import once_more, streaming
from app.config import settings
from app.services.ai_service import AIService
from app.services.floating_ai_service import FloatingAIService
from tests import test_dashboard_builder as builder
from tests.module_tools_on import modules_on  # noqa: F401 - a module's tools are offered while it is on
from tests.test_cause_mode_subscription import ClaudeCode
from tests.test_dashboard_builder import DOC, call, cards_of, chat, gateway, say  # noqa: F401
from tests.test_module_ai_tools import db  # noqa: F401

QUERY = ("prometheus_query", {"query": "up"})
NAMES = ("prometheus_metrics", {"pattern": "http"})
CREATE = ("dashboards_create", {"dashboard": DOC})
SUMMARY = "There is one firing series."
DONE = "It waits for your approval."


QUESTION = "Show the CPU of my pods"


def told(language="English"):
    return f"{draft.READ_NAMES_TEXT} Write the answer in {language}, the language of the question."


def before(*answers):
    """The history of a turn: earlier answers, then this question."""
    return [*[SimpleNamespace(role="assistant", content=a) for a in answers], SimpleNamespace(role="user", content=QUESTION)]


@pytest.mark.parametrize("called", [["k8s_tabular_query"], ["prometheus_query"], ["traces_search"],
                                    ["alerts_list", "prometheus_rules"], ["can_i", "prometheus_query"]])
def test_an_answer_that_read_data_but_no_names_and_made_no_draft_is_asked(called):
    assert draft.ask_once_more(called, 3, QUESTION, before()) == told()


@pytest.mark.parametrize("called, steps_left", [
    ([], 9),  # refused with no tool
    (["prometheus_metrics"], 9),  # read names, then said no
    (["prometheus_query", "prometheus_labels"], 9),
    (["loki_labels"], 9),
    (["traces_tags"], 9),
    (["prometheus_query", "dashboards_create"], 9),
    (["clusters_list"], 9),
    (["can_i"], 9),
    (["k8s_explain", "k8s_get_available_api_resources", "k8s_get_cluster_configuration"], 9),
    (["dashboards_search", "dashboards_get", "dashboards_panel_query"], 9),
    (["prometheus_query"], 2),
    (["prometheus_query"], 0),
])
def test_an_answer_that_is_left_as_it_is(called, steps_left):
    assert draft.ask_once_more(called, steps_left, QUESTION, before()) is None


def test_after_an_answer_that_made_a_draft_nothing_is_asked():
    ask = lambda history: draft.ask_once_more(["prometheus_query"], 9, QUESTION, history)  # noqa: E731
    assert ask(before("<summary>dashboards_create</summary>")) is None
    assert ask(before("No dashboard yet.")) == told()
    assert ask(before("dashboards_create", "One pod.")) is None  # any answer of the history, not the last alone


def test_the_answer_stays_in_the_questions_language():
    assert draft.ask_once_more(["prometheus_query"], 9, "지금 CPU 제일 많이 쓰는 파드가 뭐야?", []) == told("Korean")


@pytest.mark.asyncio
async def test_the_chat_service_passes_the_rule_on(monkeypatch):
    got = {}

    async def stream(service, session_id, message, **kw):
        got.update(kw)
        yield "data: [DONE]\n\n"

    monkeypatch.setattr(streaming, "session_chat_stream", stream)
    assert [e async for e in AIService.session_chat_stream(object(), "s1", "x", ask_if=draft.ask_once_more)]
    assert got["ask_if"] is draft.ask_once_more


def on_the_draft_screen(monkeypatch):
    """The turn as the draft route runs it, with a data query among the offered tools."""
    run, offered = streaming.session_chat_stream, builder.offered
    query = [t for t in builder.catalog.module_tools(modules=builder.catalog.CONSOLE) if t["function"]["name"] == QUERY[0]]
    monkeypatch.setattr(builder, "offered", lambda token: offered(token) + query)
    monkeypatch.setattr(streaming, "session_chat_stream", lambda *a, **kw: run(
        *a, **kw, system_prompt_override=draft.SYSTEM, tool_filter=draft.tool_filter, ask_if=draft.ask_once_more))


def shown(turn):
    return "".join(e.get("content", "") for e in turn.events if isinstance(e, dict))


async def saved(db):
    (row,) = [m for m in await db.get_messages("s1") if m.role == "assistant"]
    return row.content


def asked(requests):
    """The requests whose last message is the rule's question."""
    return [r for r in requests if draft.READ_NAMES_TEXT in (r["messages"][-1]["content"] or "")]


@pytest.mark.asyncio
async def test_with_an_api_key_it_is_asked_once_and_the_card_follows(monkeypatch, modules_on, gateway, db):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    turn = await chat(monkeypatch, replies=[call(*QUERY), say(SUMMARY), call(*NAMES, "c1"), call(*CREATE, "c2"), say(DONE)])
    assert len(turn.sent) == 5 and len(asked(turn.sent)) == 1
    again = asked(turn.sent)[0]
    assert again["messages"][-2] == {"role": "assistant", "content": SUMMARY} and again["tools"]
    assert len(cards_of(turn)) == 1
    assert shown(turn) == SUMMARY + once_more.PARAGRAPH + DONE
    text = await saved(db)
    assert text.startswith("<details>") and SUMMARY in text and text.index(SUMMARY) < text.index("dashboards_create") < text.index(DONE)


@pytest.mark.asyncio
async def test_on_a_subscription_it_is_asked_once_and_the_card_follows(monkeypatch, modules_on, gateway, db):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [("", [NAMES]), ("", [CREATE]), (DONE, [])])
    turn = await chat(monkeypatch, provider="claude-code", cc=cc)
    assert len(cc.requests) == 2 and asked(cc.requests) == [cc.requests[1]]
    assert cc.requests[1]["messages"][-2] == {"role": "assistant", "content": SUMMARY}
    assert cc.requests[1]["messages"][-1]["content"].startswith("Tool results so far")
    assert cc.requests[1]["tools"] == cc.requests[0]["tools"] and len(cards_of(turn)) == 1
    assert shown(turn) == SUMMARY + once_more.PARAGRAPH + DONE
    text = await saved(db)
    assert text.index(SUMMARY) < text.index("dashboards_create") < text.index(DONE)


@pytest.mark.asyncio
async def test_with_an_api_key_a_second_text_answer_ends_the_turn(monkeypatch, modules_on, gateway, db):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    turn = await chat(monkeypatch, replies=[call(*QUERY), say(SUMMARY), say(DONE)])
    assert len(turn.sent) == 3 and cards_of(turn) == []
    assert shown(turn) == SUMMARY + once_more.PARAGRAPH + DONE


@pytest.mark.asyncio
async def test_on_a_subscription_a_second_text_answer_ends_the_turn(monkeypatch, modules_on, gateway, db):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [(DONE, [])], [("", [CREATE])])
    turn = await chat(monkeypatch, provider="claude-code", cc=cc)
    assert len(cc.requests) == 2 and cards_of(turn) == []
    assert shown(turn) == SUMMARY + once_more.PARAGRAPH + DONE


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
async def test_ai_chat_is_not_asked(monkeypatch, modules_on, gateway, db, provider):  # noqa: F811
    monkeypatch.setattr(builder, "offered", lambda token, offered=builder.offered: offered(token) + [
        t for t in builder.catalog.module_tools(modules=builder.catalog.CONSOLE) if t["function"]["name"] == QUERY[0]])
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [(DONE, [])])
    turn = await chat(monkeypatch, provider=provider, cc=cc, replies=[call(*QUERY), say(SUMMARY), say(DONE)])
    assert len(cc.requests if provider == "claude-code" else turn.sent) == (1 if provider == "claude-code" else 2)
    assert shown(turn) == SUMMARY


def limit(monkeypatch, calls):
    monkeypatch.setenv("AI_CHAT_MAX_STEPS", str(calls))
    monkeypatch.setattr(settings, "AI_CLAUDE_CODE_MAX_TURNS", calls)


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
@pytest.mark.parametrize("calls, times", [(4, 0), (5, 1)])
async def test_it_is_asked_only_with_three_model_calls_left(monkeypatch, modules_on, gateway, db, provider, calls, times):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    limit(monkeypatch, calls)
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [("", [NAMES]), ("", [CREATE]), (DONE, [])])
    turn = await chat(monkeypatch, provider=provider, cc=cc,
                      replies=[call(*QUERY), say(SUMMARY), call(*NAMES, "c1"), call(*CREATE, "c2"), say(DONE)])
    assert len(asked(cc.requests if provider == "claude-code" else turn.sent)) == times
    assert len(cards_of(turn)) == times


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
@pytest.mark.parametrize("window", [2, 10])
async def test_a_question_after_a_draft_is_not_asked(monkeypatch, modules_on, gateway, db, provider, window):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    monkeypatch.setattr(settings, "AI_CHAT_HISTORY_MESSAGES", window)
    monkeypatch.setattr(settings, "AI_CHAT_SUMMARY_ENABLED", False)
    first = await chat(monkeypatch, replies=[call(*NAMES), call(*CREATE, "c1"), say(DONE)])
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [("", [CREATE])])
    second = await chat(monkeypatch, provider=provider, cc=cc, replies=[call(*QUERY, "c2"), say(SUMMARY)])
    assert len(cards_of(first)) == 1 and cards_of(second) == []
    assert asked(cc.requests if provider == "claude-code" else second.sent) == []
    assert not [e for e in second.events if isinstance(e, dict) and "approvals_superseded" in e]


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
@pytest.mark.parametrize("window", [2, 10])
async def test_the_second_question_after_a_draft_is_not_asked_either(monkeypatch, modules_on, gateway, db, provider, window):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    monkeypatch.setattr(settings, "AI_CHAT_HISTORY_MESSAGES", window)
    monkeypatch.setattr(settings, "AI_CHAT_SUMMARY_ENABLED", False)
    first = await chat(monkeypatch, replies=[call(*NAMES), call(*CREATE, "c1"), say(DONE)])
    (card,) = cards_of(first)
    for turn_no in (2, 3, 4):
        cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [("", [CREATE])])
        later = await chat(monkeypatch, provider=provider, cc=cc, replies=[call(*QUERY, f"c{turn_no}"), say(SUMMARY)])
        assert asked(cc.requests if provider == "claude-code" else later.sent) == [] and cards_of(later) == []
        assert not [e for e in later.events if isinstance(e, dict) and "approvals_superseded" in e]
    assert (await db.get_tool_approval(card["approval_required"])).status == "pending"


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
@pytest.mark.parametrize("first", [("clusters_list", {}), ("can_i", {"verb": "get", "resource": "pods"}),
                                   ("dashboards_search", {"query": "web"}), NAMES])
async def test_a_lookup_only_answer_and_a_no_after_reading_names_are_not_asked(monkeypatch, modules_on, gateway, db,  # noqa: F811
                                                                              provider, first):
    on_the_draft_screen(monkeypatch)
    cc = ClaudeCode([("", [first]), (SUMMARY, [])], [(DONE, [])])
    turn = await chat(monkeypatch, provider=provider, cc=cc, replies=[call(*first), say(SUMMARY), say(DONE)])
    assert len(cc.requests if provider == "claude-code" else turn.sent) == (1 if provider == "claude-code" else 2)
    assert shown(turn) == SUMMARY


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
async def test_a_korean_question_is_asked_to_be_answered_in_korean(monkeypatch, modules_on, gateway, db, provider):  # noqa: F811
    on_the_draft_screen(monkeypatch)
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [(DONE, [])])
    turn = await chat(monkeypatch, provider=provider, cc=cc, ask="파드 CPU 보여줘", replies=[call(*QUERY), say(SUMMARY), say(DONE)])
    (again,) = asked(cc.requests if provider == "claude-code" else turn.sent)
    assert again["messages"][-1]["content"].endswith(told("Korean"))


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "claude-code"])
async def test_the_floating_chat_is_not_asked(monkeypatch, modules_on, gateway, db, provider):  # noqa: F811
    run = streaming.session_chat_stream
    offered = builder.offered
    monkeypatch.setattr(builder, "offered", lambda token: offered(token) + [
        t for t in builder.catalog.module_tools(modules=builder.catalog.CONSOLE) if t["function"]["name"] == QUERY[0]])

    def floating(service, session_id, message, **kw):
        service.session_chat_stream = lambda **more: run(service, **more)
        return FloatingAIService(service).session_chat_stream(session_id, message, cluster_name="c1", **kw)

    monkeypatch.setattr(streaming, "session_chat_stream", floating)
    cc = ClaudeCode([("", [QUERY]), (SUMMARY, [])], [(DONE, [])])
    turn = await chat(monkeypatch, provider=provider, cc=cc, replies=[call(*QUERY), say(SUMMARY), say(DONE)])
    assert turn.ran and len(cc.requests if provider == "claude-code" else turn.sent) == (1 if provider == "claude-code" else 2)
    assert shown(turn) == SUMMARY
