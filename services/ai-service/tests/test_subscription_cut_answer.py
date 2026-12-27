"""A Claude subscription's answer cut at its length (claude-agent-sdk 0.2.187, Claude Code 2.1.330). Claude Code goes on with
it itself, as the API-key loop does: after a response that stopped at max_tokens it sends a user message, "Output token
limit hit. Resume directly …", and asks again, three times at most; after a fourth cut it writes "API Error: Claude's
response exceeded the … output token maximum" (an AssistantMessage whose error is max_output_tokens) and ends with an error
result whose stop_reason is stop_sequence. Its result holds the last response's text alone. (Probed against a stand-in API on
the loopback with the pinned SDK; tests/claude_code_fake.py sends the same messages.)

So Kubeast takes the answer whole: the part Claude Code went on with follows the part before it with no blank line, as the
API-key loop's continuation does, on screen, saved and in the investigator's report; a run Claude Code gave up on is no
failure but a turn whose finish reason is "length", with all it wrote and never those error words; Kubeast does not go on
again (not after the closing call either), and a cut answer of the cause question mode gets no note. An answer not cut is
what it was (test_subscription_parity_bytes.py)."""
import json
from types import SimpleNamespace

import pytest

from app.services import claude_code
from app.services.ai import tool_turn
from tests import claude_code_fake as fake
from tests.test_chat_turn_edges import tool_call_chunk
from tests.test_cause_mode_subscription import chat as cause_chat
from tests.test_claude_code import slots_db  # noqa: F401 - the install's slots the chat lane takes

DESCRIBE = ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"})
LIST = ("list_clusters", {})
TOOLS = [{"type": "function", "function": {"name": "list_clusters", "description": "List clusters",
                                           "parameters": {"type": "object", "properties": {}}}}]

CUT_LINE = "\n\nNote: the answer was cut at its length limit. Ask it to go on, or ask something narrower."


def went_on(*texts):
    """Responses Claude Code went on with: each text but the last cut at its length and followed by its word to go on, then
    the result, which holds the last text alone."""
    steps = []
    for n, text in enumerate(texts):
        last = n == len(texts) - 1
        steps.append(fake.Response(text, stop="end_turn" if last else "max_tokens", id=f"c{n}"))
        if not last:
            steps.append(fake.GoOn())
    return steps + [fake.Result(num_turns=len(texts), result=texts[-1], stop_reason="end_turn")]


def gave_up(*texts):
    """Four responses cut at their length, Claude Code's word to go on after each of the first three, its message in place
    of the rest after the fourth and its error result."""
    assert len(texts) == 4
    steps = []
    for n, text in enumerate(texts):
        steps += [fake.Response(text, stop="max_tokens", id=f"c{n}"), fake.GoOn() if n < 3 else fake.GiveUp()]
    return steps + [fake.Result(is_error=True, num_turns=4, result=fake.GAVE_UP, stop_reason="stop_sequence")]


async def run_tool(name, args, turn, call_id=None):
    return [], json.dumps({"ok": name})


async def turn_of(monkeypatch, script):
    fake.install(monkeypatch, script)
    out = claude_code.TurnResult()
    events = [e async for e in claude_code.ClaudeCodeChat(model="m", token="t").turn(
        messages=[{"role": "user", "content": "how many?"}], tools=TOOLS, run_tool=run_tool, out=out)]
    return out, "".join(json.loads(e[6:])["content"] for e in events if '"content"' in e)


def calling(call, id="m1"):
    return fake.Response("Checking.", calls=[call], stop="tool_use", id=id)


# ---- claude_code: the turn and the completions ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_answer_claude_code_went_on_with_reads_as_one(monkeypatch, slots_db):
    out, shown = await turn_of(monkeypatch, [calling(LIST), *went_on("Two clusters and", " one is ready.")])
    assert (out.finish_reason, out.text, out.turns) == ("stop", "Two clusters and one is ready.", 3)
    assert out.parts == [("text", "Checking."), ("tool", 0), ("text", "Two clusters and one is ready.")]
    assert shown == "Checking.\n\nTwo clusters and one is ready."  # the tool's answer is no word to go on: a paragraph


@pytest.mark.asyncio
async def test_an_answer_claude_code_gave_up_on_ends_with_length_and_all_it_wrote(monkeypatch, slots_db):
    out, shown = await turn_of(monkeypatch, [calling(LIST), *gave_up("Two", " clusters", " and one", " is")])
    assert (out.finish_reason, out.text, out.turns) == ("length", "Two clusters and one is", 5)
    assert out.parts == [("text", "Checking."), ("tool", 0), ("text", "Two clusters and one is")]
    assert shown == "Checking.\n\nTwo clusters and one is" and "API Error" not in shown


@pytest.mark.asyncio
async def test_an_error_after_claude_code_went_on_is_a_failure(monkeypatch, slots_db):
    error = "API Error: 400 the request was refused"
    with pytest.raises(claude_code.ClaudeCodeError, match="400"):
        await turn_of(monkeypatch, [
            calling(LIST), fake.Response("Two clusters and", stop="max_tokens", id="c0"), fake.GoOn(),
            fake.Raw(fake.AssistantMessage([fake.TextBlock(error)], model="<synthetic>", error="unknown")),
            fake.Result(is_error=True, num_turns=2, result=error, stop_reason="stop_sequence")])


@pytest.mark.asyncio
@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("ending", ["went on", "gave up"])
async def test_a_completion_is_all_claude_code_wrote(monkeypatch, slots_db, streamed, ending):
    script, whole, finish = {"went on": (went_on("A long summ", "ary."), "A long summary.", "stop"),
                             "gave up": (gave_up("A", " long", " summ", "ary"), "A long summary", "length")}[ending]
    fake.install(monkeypatch, script)
    chat = claude_code.ClaudeCodeChat(model="m", token="t")
    if streamed:
        chunks = [c async for c in await chat.chat.completions.create(messages=[{"role": "user", "content": "x"}], stream=True)]
        text = "".join(c.choices[0].delta.content or "" for c in chunks if c.choices)
        assert (text, [c.choices[0].finish_reason for c in chunks if c.choices][-1]) == (whole, finish)
    else:
        done = await chat.complete([{"role": "user", "content": "x"}])
        assert (done.text, done.finish_reason) == (whole, finish)
        resp = await chat.chat.completions.create(messages=[{"role": "user", "content": "x"}])
        assert (resp.choices[0].message.content, resp.choices[0].finish_reason) == (whole, finish)


# ---- the chat ------------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_chat_shows_and_keeps_an_answer_claude_code_went_on_with_as_one(monkeypatch, slots_db):
    turn = await fake.chat(monkeypatch, [calling(DESCRIBE), *went_on("ordering-api runs", " 1 pod and is ready.")])
    answer = "ordering-api runs 1 pod and is ready."
    assert fake.shown(turn).endswith(answer) and fake.answer_row(turn)["content"].endswith(answer)
    assert len(fake.prompts_of(turn.sdk)) == 1  # Kubeast asks nothing more
    row = fake.complete_row(turn)["after"]
    assert (row["finish_reason"], row["model_calls"]) == ("stop", 3)  # the run's three responses
    # the API-key loop, given the same answers, shows and keeps the same answer
    cut = SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content="ordering-api runs", tool_calls=None),
                                                   finish_reason="length")], usage=None)
    more = SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content=" 1 pod and is ready.", tool_calls=None),
                                                    finish_reason="stop")], usage=None)
    api = await cause_chat(monkeypatch, provider="anthropic", mode="false", question=fake.QUESTION, replies=[
        [tool_call_chunk(*[DESCRIBE[0], json.dumps(DESCRIBE[1])])], [cut], [more]])
    assert "".join(e.get("content", "") for e in api.events if isinstance(e, dict)).endswith(answer)
    assert [m for m in api.saved if m["role"] == "assistant"][0]["content"].endswith(answer)


@pytest.mark.asyncio
async def test_the_chat_keeps_an_answer_claude_code_gave_up_on_without_its_error_words(monkeypatch, slots_db):
    turn = await fake.chat(monkeypatch, [calling(DESCRIBE), *gave_up("ordering-api runs", " 1 pod", " and is", " ready")])
    assert not [e for e in turn.events if isinstance(e, dict) and e.get("error")]
    assert "API Error" not in fake.shown(turn) and "API Error" not in json.dumps(turn.saved)
    assert fake.shown(turn).endswith("ordering-api runs 1 pod and is ready" + CUT_LINE)
    assert fake.answer_row(turn)["content"].endswith("ordering-api runs 1 pod and is ready" + CUT_LINE)
    assert len(fake.prompts_of(turn.sdk)) == 1
    row = fake.complete_row(turn)
    assert (row["result"], row["after"]["finish_reason"], row["after"]["model_calls"]) == ("success", "length", 5)


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["went on", "gave up"])
async def test_a_closing_answer_is_not_gone_on_with_again(monkeypatch, slots_db, ending):
    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_MAX_TURNS", 1, raising=False)
    closing = {"went on": went_on("From what was read:", " 1 pod is ready."),
               "gave up": gave_up("From what was read:", " 1 pod", " is", " ready")}[ending]
    turn = await fake.chat(monkeypatch, [
        [calling(DESCRIBE), fake.Result("error_max_turns", is_error=True, num_turns=2, stop_reason="tool_use")], closing])
    assert len(fake.prompts_of(turn.sdk)) == 2 and not [e for e in turn.events if isinstance(e, dict) and e.get("error")]
    whole = "From what was read: 1 pod is ready." if ending == "went on" else "From what was read: 1 pod is ready"
    whole += "" if ending == "went on" else CUT_LINE  # it gave up: the answer is still cut, and says so
    assert fake.shown(turn).endswith(whole) and fake.answer_row(turn)["content"].endswith(whole)
    assert "API Error" not in json.dumps(turn.saved)


@pytest.mark.asyncio
async def test_a_cut_answer_of_a_cause_question_gets_no_note_and_is_shown_once(monkeypatch, slots_db):
    env = {"AI_CAUSE_MODE": "true", "AI_TIMELINE_CHANGES": "true"}
    turn = await fake.chat(monkeypatch, [calling(DESCRIBE), *gave_up("ordering-api runs", " out of", " a ConfigMap", " key")],
                           question="Why is ordering-api failing?", offered=("k8s_describe_resource", "k8s_get_pod_logs"), env=env)
    prompts = fake.prompts_of(turn.sdk)
    assert len(prompts) == 1 and not any("Before you answer:" in p for p in prompts)
    assert fake.shown(turn).count("ordering-api runs out of a ConfigMap key") == 1
    assert fake.answer_row(turn)["content"].endswith("ordering-api runs out of a ConfigMap key" + CUT_LINE)
    assert "API Error" not in fake.shown(turn)


# ---- an investigation ----------------------------------------------------------------------------------------------------


def investigation_service():
    real = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
    return SimpleNamespace(provider="claude-code", model="claude-haiku-5-5", options={},
                           client=SimpleNamespace(chat=real.chat, claude_code=real))


async def investigate(name, args, step):
    return "[]"


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["went on", "gave up"])
async def test_an_investigations_report_is_whole_and_one_given_up_on_says_length(monkeypatch, ending):
    report = {"went on": went_on("## Likely cause\nThe pod", " restarts."),
              "gave up": gave_up("## Likely cause\nThe pod", " restarts", " on", " OOM")}[ending]
    fake.install(monkeypatch, [[fake.Response("Reading.", calls=[LIST], stop="tool_use", id="m1"), *report]])
    out = await tool_turn.run_tool_turn(investigation_service(), [{"role": "user", "content": "alert"}], TOOLS, investigate,
                                        max_steps=8, final_message="Answer now.", remaining=lambda: 60.0, lane="investigation")
    assert (out.answer, out.finish_reason) == {"went on": ("## Likely cause\nThe pod restarts.", ""),
                                               "gave up": ("## Likely cause\nThe pod restarts on OOM", "length")}[ending]


@pytest.mark.asyncio
async def test_an_investigations_second_ask_given_up_on_says_length(monkeypatch):
    fake.install(monkeypatch, gave_up("Again", " cut", " at", " length"))
    assert await tool_turn.answer_once(investigation_service(), [{"role": "user", "content": "again"}], remaining=lambda: 60.0,
                                       lane="investigation") == ("Again cut at length", "length")
