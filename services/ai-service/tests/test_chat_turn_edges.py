"""What a chat turn says at its edges. A session that is gone is an error event the chat reads as one, and an answer no
table can be drawn from reaches the screen and the model as it came, so the turn goes on."""
import json
import logging
from pathlib import Path
from types import SimpleNamespace

import pytest

CATALOGS = Path(__file__).resolve().parents[3] / "frontend" / "src" / "i18n" / "locales"

# Each tool with a table, and an answer its table cannot be drawn from.
UNDRAWABLE = [
    ("get_pod_metrics", {}, ["x"]),
    ("get_pod_metrics", {}, [None]),
    ("get_node_metrics", {}, ["x"]),
    ("k8s_get_available_api_resources", {}, ["x"]),
    ("k8s_get_available_api_resources", {}, [{"name": "pods", "shortNames": 3}]),
    ("k8s_get_events", {}, ["x"]),
    ("k8s_get_events", {}, {"events": ["x"]}),
    ("k8s_get_events", {}, [{"object": "x", "last_timestamp": "2026-01-01T00:00:00Z"}]),
    ("k8s_check_service_connectivity", {"namespace": "n", "service_name": "s"}, {"ports": ["x"]}),
    ("k8s_check_service_connectivity", {"namespace": "n", "service_name": "s"}, {"port_check": "x"}),
    ("k8s_check_service_connectivity", {"namespace": "n", "service_name": "s"}, {"endpoints": {"ready": "many"}}),
    ("k8s_get_resources", {"resource_type": "pods"}, {"items": [{"metadata": {}, "status": "x"}]}),
    ("k8s_get_resources", {"resource_type": "deployments"}, {"items": [{"metadata": {}, "spec": {"replicas": "many"}}]}),
    ("k8s_get_resources", {"resource_type": "services"}, {"items": [{"metadata": {}, "spec": {"ports": ["x"]}}]}),
    ("k8s_get_resources", {"resource_type": "nodes"}, {"items": [{"metadata": {"labels": "x"}}]}),
    ("k8s_get_resources", {"resource_type": "namespaces"}, {"items": [{"metadata": {}, "status": "x"}]}),
]


def stream(chunks):
    async def gen():
        for c in chunks:
            yield c
    return gen()


def tool_call_chunk(name, arguments):
    fn = SimpleNamespace(name=name, arguments=arguments)
    tc = SimpleNamespace(index=0, id="call_1", function=fn)
    delta = SimpleNamespace(content=None, tool_calls=[tc])
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


def text_chunk(text, finish="stop"):
    delta = SimpleNamespace(content=text, tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason=finish)], usage=None)


def parsed(events):
    out = []
    for event in events:
        body = event.removeprefix("data: ").strip()
        out.append(body if body == "[DONE]" else json.loads(body))
    return out


async def one_turn(monkeypatch, name, args, answer, session=True, titles=None,
                   said=("well?",), directed=None, reply=None, finish=None, answered=None):
    """A turn whose model calls the tool once, gets `answer` and writes one sentence."""
    from app.services.ai import streaming

    saved, calls = [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1") if session else None

        async def add_message(self, sid, role, content, **kw):
            saved.append({"role": role, "content": content, **kw})

        async def get_messages(self, sid):
            history = [SimpleNamespace(role="user", content=text) for text in said]
            if answered is not None:  # the answer before the question
                history.insert(len(history) - 1, SimpleNamespace(role="assistant", content=answered))
            return history

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            pass

        async def update_session_title(self, sid, title):
            if titles is not None:
                titles.append(title)

    async def get_db_service():
        return DB()

    async def no_audit(**kw):
        return True

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", no_audit)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)

    replies = [stream([tool_call_chunk(name, json.dumps(args))]), stream([text_chunk("Read it.")])]
    if reply is not None:  # the model writes this and calls nothing
        replies = [stream([text_chunk(reply, finish or "stop")])]

    async def create(**kwargs):
        calls.append(json.loads(json.dumps(kwargs["messages"], default=str)))
        return replies.pop(0)

    async def execute(tool, tool_args, ctx):
        return json.dumps(answer)

    tools = [{"type": "function", "function": {"name": name, "parameters": {"type": "object", "properties": {}}}}]
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="anthropic", user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: (directed.append(message) if directed is not None else None) or "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
    )
    events = parsed([e async for e in streaming.session_chat_stream(service, "s1", said[-1])])
    return events, saved, calls


@pytest.mark.asyncio
async def test_the_title_is_masked_off_the_event_loop_and_stored_before_the_answer_ends(monkeypatch):
    import threading

    from app.services.ai import streaming
    from app.services.redact import redact_text

    loop_thread = threading.get_ident()
    seen = []

    def masking(text, *a):
        seen.append(threading.get_ident())
        return redact_text(text + " password=fake-pass-1", *a)

    monkeypatch.setattr(streaming, "redact_text", masking)
    titles = []
    events, _, _ = await one_turn(monkeypatch, "get_pod_metrics", {}, [], titles=titles)
    assert seen and all(thread != loop_thread for thread in seen), seen
    assert titles == ["well? password=<REDACTED:password>"]
    assert events[-1] == "[DONE]"


@pytest.mark.asyncio
async def test_a_session_that_is_gone_is_an_error_event_with_no_letters(monkeypatch):
    events, saved, calls = await one_turn(monkeypatch, "get_pod_metrics", {}, [], session=False)
    assert events == [{"error": "Session not found", "error_key": "sessionNotFound"}]
    assert saved == [] and calls == []


@pytest.mark.parametrize("language", ["en", "ko"])
def test_the_words_for_a_session_that_is_gone_are_in_each_catalog(language):
    catalog = json.loads((CATALOGS / f"{language}.json").read_text(encoding="utf-8"))
    assert catalog["aiChat"]["error"]["sessionNotFound"]


@pytest.mark.asyncio
@pytest.mark.parametrize("name,args,answer", UNDRAWABLE, ids=[f"{n}-{json.dumps(a)}" for n, _, a in UNDRAWABLE])
async def test_an_answer_no_table_can_be_drawn_from_is_shown_as_it_came(monkeypatch, caplog, name, args, answer):
    logger = logging.getLogger("kubeast.ai")
    logger.addHandler(caplog.handler)
    try:
        events, saved, calls = await one_turn(monkeypatch, name, args, answer)
    finally:
        logger.removeHandler(caplog.handler)

    assert events[-1] == "[DONE]", events
    assert not [e for e in events if isinstance(e, dict) and "error" in e], events
    result = next(e for e in events if isinstance(e, dict) and "function_result" in e)
    pretty = json.dumps(answer, ensure_ascii=False, indent=2)
    assert (result["result"], result["is_json"], "display" in result) == (pretty, True, False)
    # the model read it and went on, and the saved message holds it with no table
    assert any(m.get("role") == "tool" and json.loads(m["content"]) == answer for m in calls[1])
    assert saved[-1]["content"].endswith("Read it.")
    assert saved[-1]["tool_calls"][0]["result"] == pretty and saved[-1]["tool_calls"][0]["display"] is None
    # and the log says which table failed, so it gets fixed
    assert any(name in r.getMessage() and r.levelno == logging.WARNING for r in caplog.records), [r.getMessage() for r in caplog.records]


@pytest.mark.asyncio
async def test_an_answer_a_table_can_be_drawn_from_keeps_its_table(monkeypatch, caplog):
    logger = logging.getLogger("kubeast.ai")
    logger.addHandler(caplog.handler)
    try:
        events, saved, _ = await one_turn(monkeypatch, "get_node_metrics", {}, [{"name": "n1", "cpu": "1m", "memory": "2Mi"}])
    finally:
        logger.removeHandler(caplog.handler)

    assert events[-1] == "[DONE]"
    result = next(e for e in events if isinstance(e, dict) and "function_result" in e)
    assert result["display"].split("\n")[1].split() == ["n1", "1m", "2Mi"]
    assert result["display_format"] == "kubectl"
    assert saved[-1]["tool_calls"][0]["display"] == result["display"]
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING and "get_node_metrics" in r.getMessage()]


@pytest.mark.asyncio
async def test_a_bare_name_is_told_the_language_of_the_question_before(monkeypatch):
    directed = []
    await one_turn(monkeypatch, "k8s_get_resources", {"resource_type": "pods"}, {"items": []},
                   said=("depot 파드 봐줘", "quartz"), directed=directed)
    assert directed == ["depot 파드 봐줘"]


@pytest.mark.asyncio
@pytest.mark.parametrize("said,told", [(("well?",), False), (("is anything wrong in depot?", "quartz"), True)])
async def test_the_rule_about_earlier_turns_is_told_when_there_are_some(monkeypatch, said, told):
    from app.services.ai.language import EARLIER_TURNS_RULE, NAME_RULE, build_language_directive

    _, _, calls = await one_turn(monkeypatch, "k8s_get_resources", {"resource_type": "pods"}, {"items": []}, said=said)
    asked = json.dumps(calls[0], ensure_ascii=False)
    assert NAME_RULE in build_language_directive(said[-1])  # in the first question too
    assert (EARLIER_TURNS_RULE in asked) is told


# A turn that had a read tool and called none: the line says so whatever the answer says
@pytest.mark.asyncio
@pytest.mark.parametrize("said,reply,line", [
    ("depot 파드 봐줘", "depot 파드를 확인하겠습니다.", "※ 이번 답은 클러스터를 새로 읽지 않고 쓴 것입니다."),
    ("파드 봐줘", "어느 네임스페이스인지 알려 주세요.", "※ 이번 답은 클러스터를 새로 읽지 않고 쓴 것입니다."),
    ("look at depot", "The depot namespace has two pods.", "Note: this answer was written without a new read of the cluster."),
    ("look at the pod", "Which namespace is it in?", "Note: this answer was written without a new read of the cluster."),
])
async def test_an_answer_of_a_turn_that_read_nothing_says_so_under_it(monkeypatch, said, reply, line):
    events, saved, calls = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=(said,), reply=reply)

    shown = "".join(e.get("content", "") for e in events if isinstance(e, dict))
    stored = [row["content"] for row in saved if row["role"] == "assistant"][-1]
    assert len(calls) == 1  # no second model call
    assert shown.strip() == stored.strip() == f"{reply}\n\n{line}"


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [{"items": []}, {"error": "forbidden"}, {"status": "failed"}])
async def test_a_turn_that_called_a_tool_has_no_line_however_the_call_went(monkeypatch, answer):
    events, saved, _ = await one_turn(monkeypatch, "k8s_get_resources", {}, answer)

    assert "new read of the cluster" not in "".join(e.get("content", "") for e in events if isinstance(e, dict))


@pytest.mark.asyncio
@pytest.mark.parametrize("tool,kwargs", [
    ("k8s_get_resources", {"system_prompt_override": "You answer from what the screen shows."}),  # the floating chat
    ("k8s_get_resources", {"tool_filter": lambda tools: []}),  # no tool is given
    ("k8s_delete_resource", {}),  # no read tool is given
])
async def test_a_turn_that_could_not_read_has_no_line(monkeypatch, tool, kwargs):
    from app.services.ai import streaming

    whole = streaming.session_chat_stream
    monkeypatch.setattr(streaming, "session_chat_stream", lambda *a, **k: whole(*a, **k, **kwargs))
    events, _, _ = await one_turn(monkeypatch, tool, {}, {}, reply="Two pods.")

    assert "".join(e.get("content", "") for e in events if isinstance(e, dict)).strip() == "Two pods."


def test_the_last_call_names_no_language_the_model_is_to_choose():
    from app.services.ai.chat_steps import final_message
    from app.services.ai.language import spoken

    assert "LANGUAGE OVERRIDE above" in final_message(spoken("ledger-worker", ["파드 봐줘"]))
    assert "Write the answer in Korean" in final_message("파드 봐줘")


@pytest.mark.asyncio
@pytest.mark.parametrize("reply,line", [("Two pods.", "Note: this answer was written without a new read of the cluster."),
                                        ("파드가 둘입니다.", "※ 이번 답은 클러스터를 새로 읽지 않고 쓴 것입니다.")])
async def test_the_line_is_in_the_language_the_model_chose(monkeypatch, reply, line):
    events, _, _ = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=("파드 봐줘", "why is it so"), reply=reply)

    assert "".join(e.get("content", "") for e in events if isinstance(e, dict)).strip() == f"{reply}\n\n{line}"


def asked(calls):
    return [m for m in calls[0] if m["role"] == "user"][-1]["content"]


# the line beside the question is sent only where the model chooses the language; every other turn sends the question alone
@pytest.mark.asyncio
@pytest.mark.parametrize("earlier,answered,message,left", [
    ("파드 봐줘", None, "ledger-worker", True),
    ("파드 봐줘", "파드가 둘입니다.", "why is it so", True),
    ("파드 봐줘", "", "ledger-worker", True),
    ("파드 봐줘", "Two pods.", "ledger-worker", False),
    ("show the pods", "Two pods.", "ledger-worker", False),
    ("파드 봐줘", "Two pods.", "왜 그래", False),
])
async def test_the_line_beside_the_question_is_sent_only_where_the_model_chooses(monkeypatch, earlier, answered, message, left):
    from app.services.ai.language import UNDECIDED_LINE

    events, saved, calls = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=(earlier, message),
                                          answered=answered, reply="Two pods.")

    assert asked(calls).startswith(message) and asked(calls).endswith(f"\n\n{UNDECIDED_LINE}") is left
    assert json.dumps(calls[0], ensure_ascii=False).count("[Answer language, not written by the user]") == int(left)
    for words in (json.dumps(events, ensure_ascii=False), json.dumps(saved, ensure_ascii=False, default=str)):
        assert "Answer language, not written by the user" not in words


@pytest.mark.asyncio
async def test_the_floating_chat_is_told_the_language_the_same_way(monkeypatch):
    from app.services.ai import streaming
    from app.services.ai.language import UNDECIDED_LINE

    whole = streaming.session_chat_stream
    monkeypatch.setattr(streaming, "session_chat_stream",
                        lambda *a, **k: whole(*a, **k, system_prompt_override="You answer from what the screen shows."))
    for answered, left in ((None, True), ("Two pods.", False)):
        _, _, calls = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=("파드 봐줘", "ledger-worker"),
                                     answered=answered, reply="Two pods.")
        assert asked(calls).startswith("ledger-worker") and asked(calls).endswith(f"\n\n{UNDECIDED_LINE}") is left


def test_the_model_reads_no_line_of_an_earlier_answer():
    from app.services.ai.chat_steps import unread_note
    from app.services.ai_service import AIService

    for question in ("파드 봐줘", "look"):
        saved = f"Two pods.\n\n{unread_note(question)}"
        assert AIService._sanitize_history_content(None, "assistant", saved) == "Two pods."
        assert AIService._sanitize_history_content(None, "user", saved) == saved
    cut = "Note: cut."
    assert AIService._sanitize_history_content(None, "assistant", f"Two.\n\n{cut}\n\n{unread_note('x')}") == f"Two.\n\n{cut}"


@pytest.mark.asyncio
async def test_the_line_is_under_a_subscriptions_answer_too(monkeypatch):
    from tests.test_ask_once_more_subscription import ANNOUNCE, ClaudeCode, chat, kept, shown

    turn = await chat(monkeypatch, mode="false", cc=ClaudeCode([(ANNOUNCE, [])]), env={}, limit=20)

    assert "new read of the cluster" in shown(turn) and "new read of the cluster" in kept(turn)["content"]
    assert len(turn.cc.requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("answered", ["| deploy | state |\n|---|---|\n| checkout | waiting |", "checkout-api\ncart-api",
                                      "```\ncheckout-api 0/1 Pending\n```"])
async def test_the_line_sent_after_an_answer_with_no_sentence_names_the_last_sentence(monkeypatch, answered):
    from app.services.ai.language import LAST_SAID

    _, _, calls = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=("checkout 상태 알려줘", "cart-api"),
                                 answered=answered, reply="Two pods.")

    assert asked(calls).endswith(f"go on in {LAST_SAID}.")
