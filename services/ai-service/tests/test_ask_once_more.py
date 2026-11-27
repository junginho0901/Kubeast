"""ai.askOnceMore (AI_ASK_ONCE_MORE, off by default): AI Chat asks once more about an answer that called no tool and only
said what it would read, or that lacks the fenced block its question asked for. A read goes on in the answer's own tool
loop; a block is asked for with one model call that may call no tool (tool_turn.answer_once). At most one of the two per
answer; the floating chat is not asked, and off every request and the saved answer are as before."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai import once_more, streaming
from app.services.ai.language import build_language_directive
from tests.test_chat_steps import piece
from tests.test_switch_cases import CASES
from tests.test_tool_results_json import TOOL

# How the AI evaluation's hard cases ask for their block (scripts/ai_eval_rca.py RCA_BLOCK_V0, its first line).
BLOCK_ASK = "At the very end of your answer, add one fenced code block tagged rca holding one JSON object:"
QUESTION = "default 클러스터 shop-20에서 사이트가 다운됐다는 말이 있어. 원인 찾아줘.\n\n" + BLOCK_ASK
BLOCK = '```rca\n{"no_fault": false, "causes": []}\n```'
# Three answers that ended after one sentence with no tool call (AI evaluation, 11-25 and 11-26).
ONE_SENTENCE = (
    "먼저 클러스터에서 지금 실패하는 것을 확인하고, 이름 `shop-20-h56o`가 어디에 있는지도 찾아보겠습니다.",
    "먼저 `shop-21-wo09` 네임스페이스에서 지금 실패하는 것이 있는지 확인하겠습니다.",
    "Let me check what is failing in shop-12 first.",
)


# --- what is read from the question and the answer ---------------------------------------------------------------


@pytest.mark.parametrize("question,tag", [
    (QUESTION, "rca"),
    ("Answer with a code block labelled `json` at the end.", "json"),
    ("End with a ```yaml block of the Deployment.", "yaml"),
    ("Why does this fail?\n```yaml\napiVersion: v1\nkind: Pod\n```", None),  # a block pasted in is not asked for
    ("why does web restart?", None),
    ("", None),
])
def test_the_block_a_question_asks_for(question, tag):
    assert once_more.asked_tag(question) == tag


@pytest.mark.parametrize("answer,held", [
    ("The cause is X.\n\n" + BLOCK, True),
    ("x\n```RCA\n{}\n```", True),
    ("x\n```json rca\n{}\n```", True),
    ("x\n```json\n{\"causes\": []}\n```", False),
    ("the rca is below: none", False),
    ("", False),
])
def test_an_answer_holds_the_block(answer, held):
    assert once_more.has_block(answer, "rca") is held


@pytest.mark.parametrize("answer", ONE_SENTENCE)
def test_an_answer_that_only_says_what_it_will_read(answer):
    assert once_more.announces(answer)


@pytest.mark.parametrize("answer", [
    "알겠습니다.",  # an answer to an instruction, not a read put off
    "Hello! How can I help you with your cluster?",
    "web 파드는 메모리 한도를 넘어 OOMKilled로 재시작했습니다. 한도를 512Mi로 올리세요.",
    "먼저 확인하겠습니다.\n\n" + BLOCK,  # a block
    "확인하겠습니다. " * 40,  # not one short paragraph
    "",
])
def test_an_answer_that_is_not_only_that(answer):
    assert not once_more.announces(answer)


def test_what_to_ask_once_more():
    def ask(question, answer, calls=0, tools=True, left=19):
        return once_more.unfinished(question, answer, calls=calls, tools_offered=tools, steps_left=left)

    read = ask("why is web down?", ONE_SENTENCE[1])
    assert read == once_more.Again(True, None, once_more.read_text(None)) and "{" not in read.text
    assert ask(QUESTION, ONE_SENTENCE[0]) == once_more.Again(True, "rca", once_more.read_text("rca"))
    assert ask(QUESTION, "No fault: everything runs.") == once_more.Again(True, "rca", once_more.read_text("rca"))
    assert ask(QUESTION, "The cause is X.", calls=4) == once_more.Again(False, "rca", once_more.block_text("rca"))
    assert ask(QUESTION, "The cause is X.\n\n" + BLOCK, calls=4) is None
    assert ask("why is web down?", "The cause is X.", calls=4) is None
    assert ask("hello", "Hello! How can I help?") is None
    # a read needs a model call with tools and one to answer; with no tools there is nothing to read
    assert ask(QUESTION, ONE_SENTENCE[0], left=1) is None and ask(QUESTION, ONE_SENTENCE[0], tools=False) is None
    assert "tagged rca" in once_more.block_text("rca") and "tagged rca" in once_more.read_text("rca")


@pytest.mark.parametrize("case", CASES, ids=lambda c: repr(c["value"]))
def test_the_switch_reads_the_one_switch_rule(monkeypatch, case):
    monkeypatch.setenv("AI_ASK_ONCE_MORE", case["value"])
    assert once_more.enabled() is case["on"]


def test_the_switch_is_off_by_default(monkeypatch):
    monkeypatch.delenv("AI_ASK_ONCE_MORE", raising=False)
    assert once_more.enabled() is False


# --- one chat turn -------------------------------------------------------------------------------------------------


class Scripted:
    """A model that answers each request with the next of `replies`: a list of stream pieces, or the text of an answer
    that is not streamed (tool_turn.answer_once). Each request is kept as it was sent."""

    def __init__(self, *replies):
        self.replies, self.requests = list(replies), []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

    async def create(self, **kw):
        self.requests.append(json.loads(json.dumps(kw, ensure_ascii=False, default=str)))
        reply = self.replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        usage = SimpleNamespace(prompt_tokens=100, completion_tokens=10, total_tokens=110)
        if isinstance(reply, str):
            assert not kw.get("stream") and "tools" not in kw, "the block's call may call no tool and is not streamed"
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=reply), finish_reason="stop")], usage=usage)
        assert kw.get("stream")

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
    client = Scripted(says(ONE_SENTENCE[0]), calls(2), says("Web fails to boot.\n\n", BLOCK))
    out = await turn(monkeypatch, client)
    assert len(client.requests) == 3
    second = client.requests[1]
    assert last_user(second) == once_more.read_text("rca") and second["tools"]  # told once, with the tools
    assert second["messages"][-2] == {"role": "assistant", "content": ONE_SENTENCE[0]}
    assert out.letters.startswith(ONE_SENTENCE[0]) and out.letters.endswith(BLOCK)
    assert out.saved.startswith(ONE_SENTENCE[0]) and "k8s_get_pod_logs" in out.saved and out.saved.endswith(BLOCK)
    assert out.complete["after"]["iterations"] == 3 and out.complete["after"]["tool_calls"] == 1


@pytest.mark.asyncio
async def test_a_second_answer_that_reads_nothing_again_is_not_asked_again(monkeypatch):
    client = Scripted(says(ONE_SENTENCE[1]), says(ONE_SENTENCE[0]))
    out = await turn(monkeypatch, client)
    assert len(client.requests) == 2
    assert out.saved == out.letters == ONE_SENTENCE[1] + once_more.PARAGRAPH + ONE_SENTENCE[0]


@pytest.mark.asyncio
async def test_after_a_read_the_block_is_asked_for_with_one_call_that_may_call_no_tool(monkeypatch):
    client = Scripted(calls(1), says("Web's new config has no asset_host."), BLOCK)
    out = await turn(monkeypatch, client)
    assert len(client.requests) == 3
    ask = client.requests[2]
    assert last_user(ask) == once_more.block_text("rca") and "tools" not in ask and not ask.get("stream")
    assert ask["messages"][-2] == {"role": "assistant", "content": "Web's new config has no asset_host."}
    assert out.letters.endswith("asset_host.\n\n" + BLOCK) and out.saved.endswith("asset_host.\n\n" + BLOCK)
    assert out.complete["after"]["iterations"] == 3


@pytest.mark.asyncio
async def test_a_block_answer_without_the_block_or_a_failed_call_leaves_the_answer(monkeypatch):
    for third in ("I cannot tell.", RuntimeError("provider down")):
        client = Scripted(calls(1), says("Web's new config has no asset_host."), third)
        out = await turn(monkeypatch, client)
        assert len(client.requests) == 3
        assert out.letters.endswith("asset_host.") and out.saved.endswith("asset_host.")
        assert out.complete["after"]["iterations"] == 2


@pytest.mark.asyncio
async def test_nothing_more_is_asked_of_a_finished_answer(monkeypatch):
    cases = [
        (QUESTION, (calls(1), says("Web fails.\n\n", BLOCK))),  # the block is there
        ("why does web restart?", (calls(1), says("OOMKilled."))),  # no block asked for
        ("hello", (says("Hello! How can I help?"),)),  # no tool, nothing put off
    ]
    for question, replies in cases:
        client = Scripted(*replies)
        out = await turn(monkeypatch, client, question=question)
        assert len(client.requests) == len(replies) and not client.replies, question


@pytest.mark.asyncio
async def test_the_floating_chat_is_not_asked(monkeypatch):
    client = Scripted(says(ONE_SENTENCE[0]))
    out = await turn(monkeypatch, client, override="You are Kubeast.")
    assert len(client.requests) == 1 and out.saved == ONE_SENTENCE[0]
    client = Scripted(calls(1), says("Web fails."))
    out = await turn(monkeypatch, client, override="You are Kubeast.")
    assert len(client.requests) == 2 and out.saved.endswith("Web fails.")
