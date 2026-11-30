"""ai.askOnceMore (AI_ASK_ONCE_MORE, off by default): AI Chat asks once more about an answer that called no tool and only
said what it would read: the model is told once that nothing has been read yet and the answer's own tool loop goes on.
The floating chat is not asked, and off every request and the saved answer are as before."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai import once_more, streaming
from app.services.ai.language import build_language_directive
from tests.test_chat_steps import piece
from tests.test_switch_cases import CASES
from tests.test_tool_results_json import TOOL

QUESTION = "default 클러스터 shop-20에서 사이트가 다운됐다는 말이 있어. 원인 찾아줘."
# Answers that end after one sentence saying what they will read, with no tool call.
ONE_SENTENCE = (
    "먼저 클러스터에서 지금 실패하는 것을 확인하고, 이름 `shop-20-h56o`가 어디에 있는지도 찾아보겠습니다.",
    "먼저 `shop-21-wo09` 네임스페이스에서 지금 실패하는 것이 있는지 확인하겠습니다.",
    "Let me check what is failing in shop-12 first.",
)


# --- what is read from the answer -----------------------------------------------------------------------------------


@pytest.mark.parametrize("answer", ONE_SENTENCE)
def test_an_answer_that_only_says_what_it_will_read(answer):
    assert once_more.announces(answer)


@pytest.mark.parametrize("answer", [
    "알겠습니다.",  # an answer to an instruction, not a read put off
    "Hello! How can I help you with your cluster?",
    "web 파드는 메모리 한도를 넘어 OOMKilled로 재시작했습니다. 한도를 512Mi로 올리세요.",
    "먼저 확인하겠습니다.\n\n```yaml\nkind: Pod\n```",  # a code block
    "확인하겠습니다. " * 40,  # not one short paragraph
    "",
])
def test_an_answer_that_is_not_only_that(answer):
    assert not once_more.announces(answer)


def test_what_to_ask_once_more():
    def ask(answer, calls=0, tools=True, left=19):
        return once_more.unfinished(answer, calls=calls, tools_offered=tools, steps_left=left)

    assert all(ask(answer) == once_more.READ_TEXT for answer in ONE_SENTENCE)
    assert ask("The cause is X.") is None and ask("Hello! How can I help?") is None
    assert ask(ONE_SENTENCE[1], calls=3) is None  # it read something
    # a read needs a model call with tools and one to answer; with no tools there is nothing to read
    assert ask(ONE_SENTENCE[0], left=1) is None and ask(ONE_SENTENCE[0], tools=False) is None


@pytest.mark.parametrize("case", CASES, ids=lambda c: repr(c["value"]))
def test_the_switch_reads_the_one_switch_rule(monkeypatch, case):
    monkeypatch.setenv("AI_ASK_ONCE_MORE", case["value"])
    assert once_more.enabled() is case["on"]


def test_the_switch_is_off_by_default(monkeypatch):
    monkeypatch.delenv("AI_ASK_ONCE_MORE", raising=False)
    assert once_more.enabled() is False


# --- one chat turn -------------------------------------------------------------------------------------------------


class Scripted:
    """A model that answers each streamed request with the next list of stream pieces; each request is kept as sent."""

    def __init__(self, *replies):
        self.replies, self.requests = list(replies), []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

    async def create(self, **kw):
        self.requests.append(json.loads(json.dumps(kw, ensure_ascii=False, default=str)))
        assert kw.get("stream")
        reply = self.replies.pop(0)
        usage = SimpleNamespace(prompt_tokens=100, completion_tokens=10, total_tokens=110)

        async def chunks():
            for p in reply:
                yield p
            yield piece(finish_reason="stop", usage=usage)
        return chunks()


def says(*texts):
    return [piece(t) for t in texts]


def calls(n):
    return [piece("Reading. "), piece(call=n, finish_reason="tool_calls")]


async def turn(monkeypatch, client, question=QUESTION, override=None, switch="true"):
    """One AI Chat turn (or the floating chat's, with `override`): the streamed letters, the saved answer, the audit row."""
    monkeypatch.setenv("AI_ASK_ONCE_MORE", switch)
    saved, audits = [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append({"role": role, "content": content, **kw})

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

    async def write_audit(**kw):
        audits.append(kw)
        return True

    async def audit_up():
        return True, None

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    async def execute(name, args, ctx):
        return f"log of {args.get('pod_name')}"

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", write_audit)
    monkeypatch.setattr("app.services.audit_writer.audit_ready", audit_up)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="openai", user_role="admin", tier="default", cluster_name="self",
        client=client, tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=build_language_directive,
        _get_tools_definition=lambda: [TOOL],
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
    )
    events = [e async for e in streaming.session_chat_stream(
        service, "s1", question, system_prompt_override=override, audit_actor={"user_id": "u1", "email": "a@b"})]
    assert events[-1] == "data: [DONE]\n\n"
    payloads = [json.loads(e.removeprefix("data: ")) for e in events[:-1] if e.startswith("data: {")]
    return SimpleNamespace(
        letters="".join(p["content"] for p in payloads if "content" in p),
        saved=[s for s in saved if s["role"] == "assistant"][-1]["content"],
        complete=[a for a in audits if a["action"] == "ai.chat.complete"][-1])


def last_user(request):
    return [m for m in request["messages"] if m["role"] == "user"][-1]["content"]


@pytest.mark.asyncio
async def test_off_an_answer_that_read_nothing_stays_as_it_came(monkeypatch):
    for switch in ("", "false", "0"):
        client = Scripted(says(ONE_SENTENCE[0]))
        out = await turn(monkeypatch, client, switch=switch)
        assert len(client.requests) == 1 and out.saved == out.letters == ONE_SENTENCE[0]
        assert out.complete["after"]["iterations"] == 1


@pytest.mark.asyncio
async def test_an_answer_that_read_nothing_goes_on_reading_once(monkeypatch):
    client = Scripted(says(ONE_SENTENCE[0]), calls(2), says("Web fails to boot: asset_host is missing."))
    out = await turn(monkeypatch, client)
    assert len(client.requests) == 3
    second = client.requests[1]
    assert last_user(second) == once_more.READ_TEXT and second["tools"]  # told once, with the tools
    assert second["messages"][-2] == {"role": "assistant", "content": ONE_SENTENCE[0]}
    assert out.letters.startswith(ONE_SENTENCE[0] + once_more.PARAGRAPH) and out.letters.endswith("asset_host is missing.")
    assert out.saved.startswith(ONE_SENTENCE[0]) and "k8s_get_pod_logs" in out.saved and out.saved.endswith("asset_host is missing.")
    assert out.complete["after"]["iterations"] == 3 and out.complete["after"]["tool_calls"] == 1


@pytest.mark.asyncio
async def test_a_second_answer_that_reads_nothing_again_is_not_asked_again(monkeypatch):
    client = Scripted(says(ONE_SENTENCE[1]), says(ONE_SENTENCE[0]))
    out = await turn(monkeypatch, client)
    assert len(client.requests) == 2
    assert out.saved == out.letters == ONE_SENTENCE[1] + once_more.PARAGRAPH + ONE_SENTENCE[0]


@pytest.mark.asyncio
async def test_nothing_more_is_asked_of_a_finished_answer(monkeypatch):
    cases = [
        ("why does web restart?", (calls(1), says("OOMKilled."))),  # it read something
        ("hello", (says("Hello! How can I help?"),)),  # no tool, nothing put off
    ]
    for question, replies in cases:
        client = Scripted(*replies)
        out = await turn(monkeypatch, client, question=question)
        assert len(client.requests) == len(replies) and not client.replies, question
        assert out.complete["after"]["iterations"] == len(replies)


@pytest.mark.asyncio
async def test_the_floating_chat_is_not_asked(monkeypatch):
    client = Scripted(says(ONE_SENTENCE[0]))
    out = await turn(monkeypatch, client, override="You are Kubeast.")
    assert len(client.requests) == 1 and out.saved == ONE_SENTENCE[0]
