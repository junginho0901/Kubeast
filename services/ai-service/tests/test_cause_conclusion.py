"""The cause conclusion (model_uses.CAUSE_CONCLUSION, app/services/ai/cause_conclusion.py), with stand-in model clients and
no model call: with no choice the chat and an investigation send and answer what they did to the byte; with one, the
reading model's last answer waits, one call of the chosen config writes the answer from the messages the reading model had
(no draft, no tool, the loop's last instruction), and the record names who wrote it, why, and each model's tokens; a choice
that cannot run, a failed or an empty call keeps the reading model's answer and says why; the route takes the new use with
the same permission as the others."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai.chat_steps import unread_note
from app.services import model_config_service as mcs, model_uses
from app.services.ai import cause_conclusion, cause_mode, chat_steps
from app.services.ai import tools as catalog
from tests.test_chat_turn_edges import parsed, stream, text_chunk

ALL_TOOLS = catalog.module_tools()
QUESTION = "Why does app-1 in ns-1 keep restarting?"
ACTOR = {"user_id": "u1", "email": "ann@example.com"}


def tool_chunk(cid, name, args):
    fn = SimpleNamespace(name=name, arguments=json.dumps(args))
    delta = SimpleNamespace(content=None, tool_calls=[SimpleNamespace(index=0, id=cid, function=fn)])
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


def tokens_chunk(prompt):
    """The usage-only last chunk of a streamed call (stream_options.include_usage)."""
    return SimpleNamespace(choices=[], usage=SimpleNamespace(prompt_tokens=prompt, completion_tokens=10, total_tokens=prompt + 10))


def answer(text, prompt=500, finish="stop"):
    """A non-streamed answer of the chosen config's model."""
    msg = SimpleNamespace(content=text, tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason=finish)],
                           usage={"prompt_tokens": prompt, "completion_tokens": 50, "total_tokens": prompt + 50})


class Chosen:
    """The chosen config's stand-in service: its answers in order, each request kept."""

    def __init__(self, *replies, provider="openai", model="strong-model"):
        self.replies, self.calls = list(replies), []
        self.service = SimpleNamespace(provider=provider, model=model, options=None,
                                       client=SimpleNamespace(chat=SimpleNamespace(completions=self)))

    async def create(self, **kw):
        self.calls.append(json.loads(json.dumps(kw, default=str)))
        reply = self.replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        return reply

    def resolver(self, name="strong"):
        async def resolve():
            return cause_conclusion.Choice(name, self.service)
        return resolve


def resolving(choice):
    async def resolve():
        return choice
    return resolve


# The reading model's turn: one read, then an answer (every axis of the one offered tool read, and its hypotheses closed
# by that call, cause_ledger, so no note is due; the block is not shown).
LEDGER = ('\n\n```hypotheses\n{"main": "not_determined", "hypotheses": ['
          '{"id": "h1", "statement": "s", "resource": "Pod/kube-system/coredns-1", "state": "symptom", "for": [1]}, '
          '{"id": "h2", "statement": "s", "resource": "Deployment/kube-system/coredns", "state": "symptom", "for": [1]}]}\n```')
READ = [[tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "coredns-1", "namespace": "kube-system"}), tokens_chunk(100)],
        [text_chunk("The reading model's answer." + LEDGER), tokens_chunk(200)]]
RESULTS = {"k8s_get_pod_logs": "no upstream"}


async def chat(monkeypatch, replies, *, question=QUESTION, resolver=None, provider="anthropic", offered=("k8s_get_pod_logs",),
               **attrs):
    """One AI Chat turn with ai.causeMode on: the reading model's replies stood in, the tools answering from RESULTS.
    `resolver`: the service's way to read the choice (as api._build_ai_service gives it), none when not given.
    (events, saved messages, every request of the reading model with all its arguments, audit rows)."""
    from app.services.ai import streaming

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    saved, sent, rows = [], [], []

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

    async def audit(**kw):
        rows.append(json.loads(json.dumps(kw, default=str)))
        return True

    async def ready():
        return True, None

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", audit)
    monkeypatch.setattr("app.services.audit_writer.audit_ready", ready)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    replies = [list(r) for r in replies]

    async def create(**kwargs):
        sent.append(json.loads(json.dumps(kwargs, default=str)))
        return stream(replies.pop(0))

    async def execute(tool, tool_args, ctx):
        return json.dumps(RESULTS[tool])

    tools = [t for t in ALL_TOOLS if t["function"]["name"] in offered]
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider=provider, user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
        **attrs,
    )
    if resolver is not None:
        service.cause_conclusion = resolver
    events = parsed([e async for e in streaming.session_chat_stream(service, "s1", question, audit_actor=ACTOR)])
    assert events[-1] == "[DONE]", events
    assert not replies, "every stand-in answer was asked for"
    return events, saved, sent, rows


def shown(events):
    return "".join(e.get("content", "") for e in events if isinstance(e, dict))


def kept(saved):
    (answer_row,) = [m for m in saved if m["role"] == "assistant"]
    return answer_row


def complete(rows):
    (row,) = [r for r in rows if r["action"] == "ai.chat.complete"]
    return row["after"]


def without_times(rows):
    return [{**r, "after": {k: v for k, v in (r.get("after") or {}).items() if k != "duration_ms"}} for r in rows]


# ---- no choice: as before -------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_with_no_choice_the_chat_sends_and_answers_the_same_bytes(monkeypatch):
    """A service with no way to read a choice, and one whose choice reads as none, give the same requests, events, saved
    answer and rows; the answer streams as it is written, as before."""
    before = await chat(monkeypatch, READ)
    after = await chat(monkeypatch, READ, resolver=resolving(None))
    assert before[0] == after[0] and before[1] == after[1] and before[2] == after[2]
    assert without_times(before[3]) == without_times(after[3])
    assert "cause_conclusion" not in kept(after[1])["usage"] and "cause_conclusion" not in complete(after[3])
    assert shown(after[0]) == "The reading model's answer."


@pytest.mark.asyncio
async def test_another_question_never_reads_the_choice(monkeypatch):
    async def never():
        raise AssertionError("read for a question that is not a cause question")

    events, saved, sent, _ = await chat(monkeypatch, [[text_chunk("Here they are."), tokens_chunk(50)]],
                                        question="Show me the logs of app-1.", resolver=never)
    assert shown(events) == f"Here they are.\n\n{unread_note('Show')}" and len(sent) == 1 and kept(saved).get("usage", {}).get("cause_conclusion") is None


@pytest.mark.asyncio
async def test_with_no_choice_an_investigation_sends_and_reports_the_same(monkeypatch):
    first = await _investigation(monkeypatch, None)
    second = await _investigation(monkeypatch, resolving(None))
    assert first[0] == second[0] and first[1] == second[1] and "cause_conclusion" not in first[1]


# ---- a choice: the chosen model writes --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_chosen_model_writes_the_answer_from_the_reading_models_messages(monkeypatch):
    chosen = Chosen(answer("The upstream DNS server is not reachable from the cluster.", prompt=900))
    events, saved, sent, rows = await chat(monkeypatch, READ, resolver=chosen.resolver())
    (call,) = chosen.calls
    # the same messages the reading model wrote its answer from, then the loop's last instruction; not its answer
    assert call["messages"] == sent[-1]["messages"] + [{"role": "user", "content": chat_steps.final_message(QUESTION)}]
    assert "The reading model's answer." not in json.dumps(call)
    tool_messages = [m for m in call["messages"] if m["role"] == "tool"]
    assert len(tool_messages) == 1 and "no upstream" in tool_messages[0]["content"]  # cluster text only as a tool result
    assert "tools" not in call and "tool_choice" not in call  # one call, nothing to call
    assert (call["model"], call["temperature"], call["max_tokens"]) == ("strong-model", cause_conclusion.TEMPERATURE, 4096)
    # the screen and the saved answer: the conclusion only, the reading model's answer never shown
    assert "The reading model's answer." not in shown(events)
    assert shown(events) == "The upstream DNS server is not reachable from the cluster."
    assert kept(saved)["content"].endswith("The upstream DNS server is not reachable from the cluster.")
    assert "The reading model's answer." not in kept(saved)["content"]
    assert {"usage_phase": "cause_conclusion", "usage": {"prompt_tokens": 900, "completion_tokens": 50, "total_tokens": 950,
                                                          "cached_tokens": 0, "prompt_chars": len(json.dumps(call["messages"], ensure_ascii=False))}} in events


@pytest.mark.asyncio
async def test_on_anthropic_the_call_carries_the_loops_tools_with_none_to_choose(monkeypatch):
    chosen = Chosen(answer("written"), provider="anthropic", model="claude-strong")
    await chat(monkeypatch, READ, resolver=chosen.resolver())
    (call,) = chosen.calls
    assert call["tool_choice"] == "none" and [t["function"]["name"] for t in call["tools"]] == ["k8s_get_pod_logs"]


@pytest.mark.asyncio
async def test_the_record_names_who_wrote_why_and_each_models_tokens(monkeypatch):
    chosen = Chosen(answer("written", prompt=900))
    _, saved, _, rows = await chat(monkeypatch, READ, resolver=chosen.resolver())
    record = kept(saved)["usage"]["cause_conclusion"]
    assert {k: record[k] for k in ("config", "trigger", "wrote", "provider", "model")} == {
        "config": "strong", "trigger": "cause_answer", "wrote": "conclusion", "provider": "openai", "model": "strong-model"}
    assert "fallback" not in record and record["finish_reason"] == "stop" and record["draft_checks"] == []
    assert record["tokens"] == {
        "gathering": {"provider": "anthropic", "model": "claude-haiku-5-5", "prompt_tokens": 300, "completion_tokens": 20,
                      "total_tokens": 320, "cached_tokens": 0, "model_calls": 2},
        "conclusion": {"provider": "openai", "model": "strong-model", "prompt_tokens": 900, "completion_tokens": 50,
                       "total_tokens": 950, "cached_tokens": 0, "model_calls": 1},
    }
    after = complete(rows)
    # the row's sums hold both models, the model is the conversation's, and the record is the answer's
    assert (after["prompt_tokens"], after["completion_tokens"], after["total_tokens"], after["model_calls"]) == (1200, 70, 1270, 3)
    assert (after["model"], after["iterations"]) == ("claude-haiku-5-5", 3)
    assert after["cause_conclusion"] == record
    usage = kept(saved)["usage"]
    assert (usage["prompt_tokens"], usage["completion_tokens"], usage["model_calls"], usage["model"]) == (
        1200, 70, 3, "claude-haiku-5-5")


@pytest.mark.asyncio
async def test_text_before_a_call_is_shown_and_a_note_still_comes_before_the_conclusion(monkeypatch):
    """The axes' note goes to the reading model first; the conclusion is written from what it had at its last answer."""
    chosen = Chosen(answer("The limit was lowered at 10:02."))
    replies = [
        [text_chunk("Let me look."), tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-0", "namespace": "ns-1"})],
        [text_chunk("It runs out of memory.")],  # a draft: the note comes for it
        [tool_chunk("c2", "timeline", {"namespace": "ns-1", "view": "changes"})],
        [text_chunk("The reading model's last answer.")],
    ]
    monkeypatch.setitem(RESULTS, "timeline", {"changes": []})
    events, saved, sent, _ = await chat(monkeypatch, replies, resolver=chosen.resolver(), offered=("k8s_get_pod_logs", "timeline"))
    assert shown(events) == "Let me look.The limit was lowered at 10:02."
    (call,) = chosen.calls
    notes = [m for m in call["messages"] if m["role"] == "user" and "Before you answer:" in m["content"]]
    assert len(notes) == 1 and call["messages"][:-1] == sent[-1]["messages"]
    record = kept(saved)["usage"]["cause_conclusion"]
    assert record["wrote"] == "conclusion" and kept(saved)["usage"]["cause_axes"]["noted"] is True


@pytest.mark.asyncio
async def test_an_answer_asked_once_more_is_shown_as_it_stays_in_the_answer(monkeypatch):
    """ai.askOnceMore: an answer that only said what it would read stays in the saved answer, so it is shown when asked
    again, before the paragraph; the later answer waits for the conclusion."""
    monkeypatch.setenv("AI_ASK_ONCE_MORE", "true")
    chosen = Chosen(answer("written"))
    replies = [
        [text_chunk("Let me check the logs.")],  # the axes' note comes for it: not shown
        [text_chunk("I'll check the logs.")],  # asked once more
        READ[0], READ[1],
    ]
    events, saved, _, _ = await chat(monkeypatch, replies, resolver=chosen.resolver())
    assert shown(events) == "I'll check the logs.\n\nwritten" and len(chosen.calls) == 1
    assert kept(saved)["content"].startswith("I'll check the logs.") and kept(saved)["content"].endswith("written")


@pytest.mark.asyncio
async def test_at_the_last_step_the_closing_message_is_not_given_twice(monkeypatch):
    monkeypatch.setenv("AI_CHAT_MAX_STEPS", "2")
    chosen = Chosen(answer("written"))
    _, _, sent, _ = await chat(monkeypatch, READ, resolver=chosen.resolver())
    (call,) = chosen.calls
    assert sent[-1]["messages"][-1]["content"].startswith("You cannot call any more tools")
    assert call["messages"] == sent[-1]["messages"]


# ---- the reading model's answer stands ---------------------------------------------------------------------------------


@pytest.mark.parametrize("reply, fallback", [
    (RuntimeError("Incorrect API key provided: sk-proj-abcdefghijklmnopqrstuvwxyz0123"), "failed"),
    (answer("   "), "empty"),
])
@pytest.mark.asyncio
async def test_a_call_that_fails_or_answers_nothing_keeps_the_reading_models_answer(monkeypatch, reply, fallback):
    chosen = Chosen(reply)
    events, saved, _, rows = await chat(monkeypatch, READ, resolver=chosen.resolver())
    assert len(chosen.calls) == 1
    assert shown(events) == "The reading model's answer." and kept(saved)["content"].endswith("The reading model's answer.")
    record = kept(saved)["usage"]["cause_conclusion"]
    assert (record["wrote"], record["model"], record["fallback"]) == ("gathering", "claude-haiku-5-5", fallback)
    assert complete(rows)["cause_conclusion"] == record
    if fallback == "failed":
        assert "sk-proj" not in json.dumps(record) and record["error"].startswith("Incorrect API key provided")


@pytest.mark.parametrize("choice, fallback, error", [
    (cause_conclusion.Choice("strong", problem=mcs.DISABLED), "disabled", None),
    (cause_conclusion.Choice("strong", problem='API key is missing for model config "strong" (provider=anthropic)'), "unusable",
     'API key is missing for model config "strong" (provider=anthropic)'),
])
@pytest.mark.asyncio
async def test_a_choice_that_cannot_run_keeps_the_answer_as_it_streamed_and_says_why(monkeypatch, choice, fallback, error):
    """No call, nothing held back: the turn is the one with no choice but for the record."""
    events, saved, sent, _ = await chat(monkeypatch, READ, resolver=resolving(choice))
    plain = await chat(monkeypatch, READ)
    assert events == plain[0] and sent == plain[2] and kept(saved)["content"] == kept(plain[1])["content"]
    record = kept(saved)["usage"]["cause_conclusion"]
    assert (record["config"], record["wrote"], record["fallback"], record.get("error")) == ("strong", "gathering", fallback, error)
    assert record["tokens"]["conclusion"]["model_calls"] == 0 and record["tokens"]["gathering"]["model_calls"] == 2


@pytest.mark.asyncio
async def test_a_choice_that_cannot_be_read_keeps_the_answer_and_says_so(monkeypatch):
    async def broken():
        raise RuntimeError("database unavailable")

    events, saved, _, _ = await chat(monkeypatch, READ, resolver=broken)
    assert shown(events) == "The reading model's answer."
    record = kept(saved)["usage"]["cause_conclusion"]
    assert (record["config"], record["wrote"], record["fallback"], record["error"]) == ("", "gathering", "unread", "database unavailable")


@pytest.mark.asyncio
async def test_a_reading_model_on_a_subscription_is_not_concluded(monkeypatch):
    conclusion = await cause_conclusion.start(SimpleNamespace(provider="claude-code", cause_conclusion=Chosen().resolver()),
                                              SimpleNamespace())
    assert not conclusion.runs and conclusion.record(_usage())["fallback"] == "subscription"


@pytest.mark.asyncio
async def test_the_chats_second_look_asks_the_model_that_wrote_the_answer(monkeypatch):
    """ai.causeNaming's one more ask about an answer's rca block goes to the writer, from the messages it wrote from."""
    from app.services import cause_object
    from app.services.ai import cause_check
    from app.services.investigation import rca

    monkeypatch.setenv("AI_CAUSE_NAMING", "true")
    monkeypatch.setattr(rca, "split", lambda text: ("report", {"causes": []}, "ok"))
    monkeypatch.setattr(cause_object, "check", lambda block, results: object())
    monkeypatch.setattr(cause_object, "ask", lambda finding: "Name what it reads.")
    writer = Chosen(answer("```rca\n{}\n```"))
    reader = Chosen()  # asked nothing
    usage = _usage()
    sent = [{"role": "user", "content": "q"}, {"role": "user", "content": "now"}]
    more = await cause_check.second_look(reader.service, sent, "the answer", [], [], usage, writer=writer.service)
    assert more.startswith(cause_check.SEPARATOR) and reader.calls == [] and len(writer.calls) == 1
    assert writer.calls[0]["messages"][:3] == sent + [{"role": "assistant", "content": "the answer"}]


# ---- the trigger -------------------------------------------------------------------------------------------------------


def test_the_trigger_is_every_answer_of_the_mode():
    assert cause_conclusion.TRIGGER == cause_conclusion.ALWAYS == "cause_answer"
    quiet, noted, checked = (SimpleNamespace(noted=n, checked=c) for n, c in ((False, False), (True, False), (False, True)))
    assert all(cause_conclusion.due(t) for t in (quiet, noted, checked))
    assert [cause_conclusion.due(t, cause_conclusion.AFTER_CHECKS) for t in (quiet, noted, checked)] == [False, False, True]
    assert [cause_conclusion.due(t, cause_conclusion.AFTER_AXES) for t in (quiet, noted, checked)] == [False, True, False]


@pytest.mark.asyncio
async def test_a_narrower_trigger_that_does_not_fire_shows_the_held_answer(monkeypatch):
    monkeypatch.setattr(cause_conclusion, "TRIGGER", cause_conclusion.AFTER_CHECKS)
    chosen = Chosen()
    events, saved, _, _ = await chat(monkeypatch, READ, resolver=chosen.resolver())
    assert chosen.calls == [] and shown(events) == "The reading model's answer."
    assert kept(saved)["usage"]["cause_conclusion"]["fallback"] == "not_due"


# ---- the request -------------------------------------------------------------------------------------------------------


def test_the_request_leaves_out_what_binds_to_the_reading_model_and_ends_with_the_closing_message():
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "q"},
        {"role": "assistant", "content": "", "reasoning_content": "thinking", "tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": "f", "arguments": "{}"},
             "extra_content": {"google": {"thought_signature": "sig"}}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "result"},
    ]
    copy = json.loads(json.dumps(messages))
    out = cause_conclusion.request(messages, "answer now")
    assert messages == copy  # the caller's list and messages stay as they were
    assert out == [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "q"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "f", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "result"},
        {"role": "user", "content": "answer now"},
    ]
    assert cause_conclusion.request(out, "answer now") == out


@pytest.mark.asyncio
async def test_a_gateway_that_takes_tool_messages_only_beside_tools_gets_them_once_with_none_to_choose():
    class Refused(Exception):
        status_code = 400

    chosen = Chosen(Refused("tool messages need tools"), answer("written"))
    conclusion = cause_conclusion.Conclusion(cause_conclusion.Choice("strong", chosen.service), SimpleNamespace())
    messages = [{"role": "user", "content": "q"}, {"role": "tool", "tool_call_id": "c1", "content": "r"}]
    usage = _usage()
    tools = [t for t in ALL_TOOLS if t["function"]["name"] == "timeline"]
    assert await conclusion.write(messages, closing="now", tools=tools, usage=usage, answer_tokens=4096,
                                  remaining=lambda: 60.0) == "written"
    assert "tools" not in chosen.calls[0] and chosen.calls[1]["tool_choice"] == "none"
    assert usage["model_calls"] == 1 and conclusion.used["model_calls"] == 1


def _usage():
    from app.services.ai import usage as usage_acct
    return usage_acct.new_turn_usage()


# ---- an investigation ----------------------------------------------------------------------------------------------------


async def _investigation(monkeypatch, resolver, conclusion_service=None, **cfg_kw):
    """One investigation with ai.causeMode and its rca block (ledger), two model calls of its own: (the reading model's
    requests, the fields to store, progress)."""
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row, tool_call

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = FakeService([
        completion(calls=[tool_call("c1", "k8s_get_resources", {"resource_type": "pods", "namespace": "apps"})], tokens=10),
        completion(content="## Summary\nthe reading model's report", tokens=20),
        *([completion(content="## Summary\nasked again")] if conclusion_service is None else []),
    ])
    if resolver is not None:
        service.cause_conclusion = resolver
    install_loop(monkeypatch, service, [])
    progress = {}
    out = await runner.investigate(cfg(max_steps=2, cause_mode=True, ledger=True, **cfg_kw), row(), progress)
    calls = json.loads(json.dumps(service.completions.calls, default=str))
    return calls, out, progress


@pytest.mark.asyncio
async def test_the_chosen_model_writes_the_report_and_is_asked_about_its_block(monkeypatch):
    from tests.test_alert_investigation import completion

    replies = [completion(content="## Summary\nthe chosen model's report", tokens=900), completion(content="## Summary\nagain", tokens=950)]

    class Strong:
        provider, model, options = "openai", "strong-model", None

        def __init__(self):
            self.calls = []
            self.client = SimpleNamespace(chat=SimpleNamespace(completions=self))

        async def create(self, **kw):
            self.calls.append(json.loads(json.dumps(kw, default=str)))
            return replies.pop(0)

    strong = Strong()
    calls, out, progress = await _investigation(monkeypatch, resolving(cause_conclusion.Choice("strong", strong)), strong)
    assert len(calls) == 2 and len(strong.calls) == 2  # the reading model reads; the chosen one writes and is asked again
    conclusion_call, second_ask = strong.calls
    assert conclusion_call["messages"] == calls[-1]["messages"]  # the last step's messages end with the closing message
    assert "tools" not in conclusion_call and "the reading model's report" not in json.dumps(conclusion_call)
    assert second_ask["messages"][:len(conclusion_call["messages"]) + 1] == conclusion_call["messages"] + [
        {"role": "assistant", "content": "## Summary\nthe chosen model's report"}]
    assert "the chosen model's report" in out["report"] and "the reading model's report" not in out["report"]
    record = progress["cause_conclusion"]
    assert (record["wrote"], record["model"], record["trigger"]) == ("conclusion", "strong-model", "cause_answer")
    assert record["tokens"]["conclusion"]["model_calls"] == 2 and record["tokens"]["gathering"]["model_calls"] == 2
    assert out["result"]["cause_conclusion"] == record
    assert out["model"] == "granite4.1:8b" and out["iterations"] == 4
    assert out["total_tokens"] == record["tokens"]["gathering"]["total_tokens"] + record["tokens"]["conclusion"]["total_tokens"]


@pytest.mark.asyncio
async def test_an_investigations_conclusion_that_fails_keeps_its_report_and_the_audit_row_says_why(monkeypatch):
    from app.services.investigation import runner
    from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row, tool_call

    async def same_tools(tools, service):
        return tools

    async def finish(db, inv_id, **f):
        return None

    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    service = FakeService([
        completion(calls=[tool_call("c1", "k8s_get_resources", {"resource_type": "pods", "namespace": "apps"})]),
        completion(content="## Summary\nthe reading model's report"),
        completion(content="## Summary\nasked again"),  # the block's second ask, of the model that wrote the report
    ])
    chosen = Chosen(RuntimeError("overloaded"))
    service.cause_conclusion = chosen.resolver()
    audits = []
    install_loop(monkeypatch, service, audits)
    monkeypatch.setattr(runner.store, "finish", finish)
    assert await runner.run_one(cfg(max_steps=2, cause_mode=True, ledger=True), None, row()) == "done"
    (run,) = [a for a in audits if a["action"] == "ai.investigation.run"]
    record = run["after"]["cause_conclusion"]
    assert (record["wrote"], record["fallback"], record["error"]) == ("gathering", "failed", "overloaded")
    assert "the reading model's report" in run["after"]["summary"]
    assert len(chosen.calls) == 1 and len(service.completions.calls) == 3


# ---- the choice ----------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_choice_is_read_as_stored_and_cached(monkeypatch):
    configs = {}
    reads = []

    class DB:
        async def get_model_uses(self):
            reads.append(1)
            return dict(configs)

    async def get():
        return DB()

    monkeypatch.setattr(mcs, "get_db_service", get)
    monkeypatch.setenv("KUBEAST_AI_KEY_STRONG", "k")
    mcs.invalidate_model_config_cache()
    assert await mcs.resolve_use_choice(model_uses.CAUSE_CONCLUSION) is None
    assert await mcs.resolve_use_choice(model_uses.CAUSE_CONCLUSION) is None and len(reads) == 1  # "none" is cached too

    def config(**kw):
        base = dict(name="strong", provider="anthropic", model="claude-strong", enabled=True, api_key_env="KUBEAST_AI_KEY_STRONG",
                    api_key_secret_key=None, base_url=None, extra_headers={}, tls_verify=True, ca_cert=None, options=None)
        return SimpleNamespace(**{**base, **kw})

    for stored, name, has, problem in (
        (config(), "strong", True, ""),
        (config(enabled=False), "strong", False, mcs.DISABLED),
        (config(api_key_env="KUBEAST_AI_KEY_NONE"), "strong", False, 'API key is missing for model config "strong" (provider=anthropic)'),
    ):
        configs[model_uses.CAUSE_CONCLUSION] = stored
        mcs.invalidate_model_config_cache()
        choice = await mcs.resolve_use_choice(model_uses.CAUSE_CONCLUSION)
        assert (choice.name, choice.resolved is not None, choice.problem) == (name, has, problem)
    mcs.invalidate_model_config_cache()


@pytest.mark.asyncio
async def test_a_subscription_config_is_a_conclusion_as_any_config_is(monkeypatch):
    """Its service is made and runs (test_cause_conclusion_subscription.py: how it writes)."""
    resolved = SimpleNamespace(provider="claude-code", model="m")
    made = SimpleNamespace(provider="claude-code", model="m")

    async def stored(use):
        return mcs.UseChoice("sub", resolved)

    monkeypatch.setattr(mcs, "resolve_use_choice", stored)
    choice = await cause_conclusion.choice(lambda r: made if r is resolved else pytest.fail("another config"))
    assert (choice.config, choice.service, choice.problem) == ("sub", made, "")
    conclusion = await cause_conclusion.start(SimpleNamespace(provider="anthropic", cause_conclusion=resolving(choice)), object())
    assert (conclusion.runs, conclusion.fallback, conclusion.error) == (True, "", "")


@pytest.mark.asyncio
async def test_the_builders_give_the_way_to_read_the_choice(monkeypatch):
    from app import api
    from app.services.investigation import runner

    class Resolved:
        provider, model, base_url, api_key, extra_headers, tls_verify, ca_cert, options, installer_base_url = (
            "openai", "strong-model", None, "sk-x", {}, True, None, None, False)

    async def stored(use):
        assert use == model_uses.CAUSE_CONCLUSION
        return mcs.UseChoice("strong", Resolved())

    monkeypatch.setattr(mcs, "resolve_use_choice", stored)
    api._invalidate_caches()
    first, second = await api._cause_conclusion(), await api._cause_conclusion()
    assert first.config == "strong" and first.service is second.service and first.service.model == "strong-model"
    own = await runner._cause_conclusion()
    assert own.service is not first.service and own.service.model == "strong-model"  # an investigation's is its own
    api._invalidate_caches()
