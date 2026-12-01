"""ai.causeMode's parts in one chat answer, with stand-in model clients and no model call: the incident brief (cause_brief)
is call 0 and the model's calls keep their numbers from 1 in what the model reads and in what the hypotheses name
(cause_ledger, which takes call 0 only when the brief was given); the notes stay two at most across the axes, the checks
and the hypotheses with the brief's reads counted; and the cause conclusion (cause_conclusion) is written from the
messages after the brief, the numbers and the notes, its answer's hypotheses read and shown as the reading model's are."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai import cause_brief, cause_conclusion, cause_ledger, cause_mode, cause_verify
from app.services.ai import tools as catalog
from tests import cause_brief_fixtures as fx
from tests.test_cause_conclusion import Chosen, answer as chosen_answer
from tests.test_chat_turn_edges import parsed, stream, text_chunk

ALL_TOOLS = catalog.module_tools()
OFFERED = ("issues", "timeline", "resource_graph", "k8s_get_pod_logs", "k8s_describe_resource")
CONFIG_KEY = next(s for s in fx.states() if s.name == "config-key")
QUESTION = "Why is ordering-api failing?"
BRIEF_READS = 5  # issues, the changes view, the Warning events, the named namespace's changes view, one graph


def block(main, *hyps):
    return "\n\n```hypotheses\n" + json.dumps({"main": main, "hypotheses": list(hyps)}) + "\n```"


def hyp(i, state, resource, **sides):
    return {"id": f"h{i}", "statement": f"statement {i}", "resource": resource, "state": state, **sides}


def tool_chunk(cid, name, args):
    fn = SimpleNamespace(name=name, arguments=json.dumps(args))
    delta = SimpleNamespace(content=None, tool_calls=[SimpleNamespace(index=0, id=cid, function=fn)])
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


def answers(tool, args):
    if tool in ("issues", "timeline", "resource_graph"):
        return fx.answer(CONFIG_KEY, "081", tool, args)
    return '"the pod log"'


async def chat(monkeypatch, replies, *, resolver=None, offered=OFFERED, refuse=frozenset()):
    """One AI Chat turn with ai.causeMode and the changes view on: the reading model's replies stood in, the tools
    answering from the config-key state. (events, saved messages, the reading model's requests)."""
    from app.services.ai import streaming

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    monkeypatch.setenv("AI_TIMELINE_CHANGES", "true")
    monkeypatch.delenv("AI_TOOL_RESULTS_JSON", raising=False)
    saved, sent = [], []

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append({"role": role, "content": content, **kw})

        async def get_messages(self, sid):
            return [SimpleNamespace(role="user", content=QUESTION)]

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

    async def same_tools(tools, service):
        return tools

    def refusal(service, name, args):
        return f"{name} needs a permission this role does not hold" if name in refuse else None

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", audit)
    monkeypatch.setattr("app.services.audit_writer.audit_ready", ready)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    monkeypatch.setattr("app.services.ai.permissions.tool_refusal", refusal)
    replies = list(replies)

    async def create(**kwargs):
        sent.append(json.loads(json.dumps(kwargs, default=str)))
        return stream(replies.pop(0))

    async def execute(tool, tool_args, ctx):
        return answers(tool, tool_args)

    tools = [t for t in ALL_TOOLS if t["function"]["name"] in offered]
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="anthropic", user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
        **({"cause_conclusion": resolver} if resolver is not None else {}),
    )
    events = parsed([e async for e in streaming.session_chat_stream(
        service, "s1", QUESTION, audit_actor={"user_id": "u1", "email": "u1@example.test"})])
    assert events[-1] == "[DONE]", events
    return events, saved, sent


def shown(events):
    return "".join(e["content"] for e in events if isinstance(e, dict) and isinstance(e.get("content"), str))


def kept(saved):
    (message,) = [m for m in saved if m["role"] == "assistant"]
    return message


def tool_messages(request):
    return [m for m in request["messages"] if m["role"] == "tool"]


def notes(request):
    return [m for m in request["messages"] if m["role"] == "user" and "Before you answer:" in str(m.get("content"))]


LOG_CALL = ("c1", "k8s_get_pod_logs", {"pod_name": "ordering-api-6d4f9b7c5-a4m2t", "namespace": "ordering"})
CLOSED = block("h1", hyp(1, "cause", "ConfigMap/ordering/ordering-settings", **{"for": [0, 1]}),
               hyp(2, "ruled_out", "Deployment/kube-system/coredns", against=[1]))


# ---- the numbers: the brief is call 0, the model's calls from 1 --------------------------------------------------------


@pytest.mark.asyncio
async def test_the_brief_is_call_0_and_the_models_first_call_is_call_1_in_what_it_reads_and_in_its_hypotheses(monkeypatch):
    # the first answer gets the note of the places and the checks (the ConfigMap was read by no call of its own),
    # with its hypotheses closed; the second stands
    answer = [text_chunk("The ConfigMap ordering-settings lost its key DB_HOST." + CLOSED)]
    replies = [[tool_chunk(*LOG_CALL)], list(answer), list(answer)]
    events, saved, sent = await chat(monkeypatch, replies)
    assert len(sent) == 3
    brief, log = tool_messages(sent[1])
    assert brief["content"].startswith("[call 0]\n") and json.loads(brief["content"][len("[call 0]\n"):])["candidates"]
    assert log["content"].startswith("[call 1]\n")  # not [call 6]: the brief's five reads keep their number 0
    (note,) = notes(sent[2])
    assert "ConfigMap/ordering/ordering-settings" in note["content"] and "issues (call 0)" in note["content"]
    assert "Hypothesis" not in note["content"]  # the block was closed: no line of it
    usage = kept(saved)["usage"]
    assert usage["cause_brief"]["given"] is True and usage["cause_brief"]["reads"] == BRIEF_READS
    ledger = usage["cause_ledger"]
    assert ledger["closed"] is True and ledger["status"] == "ok" and ledger["noted"] == []
    assert [(h["id"], h["for"], h["against"]) for h in ledger["hypotheses"]] == [("h1", [0, 1], []), ("h2", [], [1])]
    # the block's place: the ruled-out hypothesis with the call that ruled it out, by its own number and tool
    assert shown(events).endswith("**Ruled out**\n- `Deployment/kube-system/coredns`: statement 2 (k8s_get_pod_logs, call 1)")
    assert "```hypotheses" not in shown(events) and "```hypotheses" not in kept(saved)["content"]


def test_the_ledger_reads_the_brief_as_one_call_0_and_the_models_calls_by_their_numbers():
    calls = [cause_verify.Call(0, "issues", {}, True, "{}"), cause_verify.Call(0, "timeline", {}, False, ""),
             cause_verify.Call(1, "k8s_get_pod_logs", {}, True, "x"), cause_verify.Call(2, "timeline", {}, False, "")]
    text = "x" + block("h1", hyp(1, "cause", "Deployment/ns-1/app-1", **{"for": [0]}),
                       hyp(2, "ruled_out", "Service/ns-1/app-1", against=[1]),
                       hyp(3, "symptom", "Pod/ns-1/app-1-0", **{"for": [2]}),
                       hyp(4, "symptom", "Pod/ns-1/app-1-1", **{"for": [1, 3, "#7", "x"]}))
    got = cause_ledger.read(text, calls)
    by = {h["id"]: h for h in got.hypotheses}
    assert by["h1"]["closed"] and by["h1"]["for"] == [{"call": 0, "tool": "issues"}]  # one answered read is enough
    assert by["h2"]["closed"] and by["h2"]["against"] == [{"call": 1, "tool": "k8s_get_pod_logs"}]
    assert [p["reason"] for p in by["h3"]["problems"]] == ["no_evidence"]  # call 2 failed
    # the numbers that name no call as the model gave them, not moved ("#7" read as 7, as ledger.check reads it)
    assert by["h4"]["for"] == [{"call": 1, "tool": "k8s_get_pod_logs"}]
    assert by["h4"]["problems"] == [{"reason": "bad_calls", "calls": ["3", "7", "x"]}]
    assert cause_ledger.note_lines(got)[-1] == (
        "- Hypothesis h4 (Pod/ns-1/app-1-1) is not closed: it gives numbers that are no call of this answer (3, 7).")
    assert cause_ledger.ruled_out(got, calls, korean=False) == (
        "**Ruled out**\n- `Service/ns-1/app-1`: statement 2 (k8s_get_pod_logs, call 1)\n")
    # the same block without the brief's reads: 0 names no call
    alone = cause_ledger.read(text, [c for c in calls if c.number])
    assert alone.hypotheses[0]["problems"] == [{"reason": "no_evidence", "side": "for"},
                                               {"reason": "bad_calls", "calls": ["0"]}]


def test_without_the_brief_the_ledger_reads_as_before():
    calls = [cause_verify.Call(1, "issues", {}, True, "{}"), cause_verify.Call(2, "timeline", {}, False, "")]
    text = block("not_determined", hyp(1, "symptom", "Deployment/ns-1/app-1", **{"for": [1]}),
                 hyp(2, "symptom", "Service/ns-1/app-1", **{"for": [2, 5]}))
    got = cause_ledger.read(text, calls)
    assert [h["closed"] for h in got.hypotheses] == [True, False]
    assert got.hypotheses[1]["problems"] == [{"reason": "no_evidence", "side": "for"},
                                             {"reason": "bad_calls", "calls": ["5"]}]


def test_call_0_counts_only_when_the_brief_was_given():
    turn = cause_mode.Turn(offered=frozenset({"issues"}), ledger=True)
    turn.brief_read("issues", {}, ok=True, text="{}")
    turn.called("k8s_get_pod_logs", {"pod_name": "p", "namespace": "n"}, ok=True, step=1, text="x")
    text = block("not_determined", hyp(1, "symptom", "Deployment/n/a", **{"for": [0]}),
                 hyp(2, "symptom", "Pod/n/p", **{"for": [1]}))
    turn.brief = {"given": False, "why": "issues was not read", "reads": 1}
    assert not turn._read_ledger(text).closed  # the model never read a call 0
    turn.brief = {"given": True, "chars": 10, "reads": 1}
    assert turn._read_ledger(text).closed
    assert turn.tagged("result") == "[call 1]\nresult" and turn.tagged("brief", number=0) == "[call 0]\nbrief"


# ---- the notes: two at most, the brief's reads counted ------------------------------------------------------------------


UNSURE = "I could not find the cause yet." + block(
    "not_determined", hyp(1, "symptom", "Deployment/ordering/ordering-api", **{"for": [0]}),
    hyp(2, "symptom", "Pod/ordering/ordering-api-6d4f9b7c5-a4m2t", **{"for": [0]}))
UNREAD_CAUSE = "The cause is Deployment/payments/ledger-writer, which ran out of memory."


@pytest.mark.asyncio
async def test_with_the_brief_the_axes_the_checks_and_the_hypotheses_give_two_notes_at_most(monkeypatch):
    """The first answer leaves places unread (the axes' note); the next names a cause no call read and has no block (the
    checks' note, with the hypotheses' line in it); the third does the same and stands: two notes, none for the
    hypotheses alone."""
    replies = [[text_chunk(UNSURE)]] + [[text_chunk(UNREAD_CAUSE)] for _ in range(cause_mode.MAX_NOTES + 1)]
    events, saved, sent = await chat(monkeypatch, replies)
    assert len(sent) == 1 + cause_mode.MAX_NOTES
    first, second = (n["content"] for n in notes(sent[-1]))
    assert "no call has read" in first and "found:" not in first  # the axes' note alone: the block was closed by call 0
    assert "found:" in second and "no call has read" not in second
    assert "- Not read: no result of this answer's calls names Deployment/payments/ledger-writer." in second
    assert "- No hypotheses block: the answer does not end with one." in second
    usage = kept(saved)["usage"]
    assert usage["cause_checks"] == {"noted": ["cause_not_read", "logs_not_read"], "kept": ["cause_not_read", "logs_not_read"],
                                     "notes": cause_mode.MAX_NOTES}
    assert usage["cause_ledger"]["status"] == "missing" and usage["cause_ledger"]["noted"] == ["missing"]
    assert usage["cause_axes"]["noted"] is True and {"workload_state", "changes"} <= set(usage["cause_axes"]["read"])
    assert shown(events).endswith(UNREAD_CAUSE)


# ---- the conclusion: after the brief, the numbers and the notes; its hypotheses read and shown -------------------------


@pytest.mark.asyncio
async def test_the_conclusion_is_written_from_the_brief_the_numbers_and_the_notes_and_its_block_is_read_and_shown(monkeypatch):
    draft = "It runs out of memory."  # no block: the note comes for it, with the hypotheses' line
    final_draft = "The reading model's answer." + CLOSED
    conclusion = ("The key DB_HOST was removed from ConfigMap ordering-settings at 11:41."
                  + block("h1", hyp(1, "cause", "ConfigMap/ordering/ordering-settings", **{"for": [0]}),
                          hyp(2, "ruled_out", "Node/worker-1", against=[1])))
    chosen = Chosen(chosen_answer(conclusion, prompt=900))
    replies = [[tool_chunk(*LOG_CALL)], [text_chunk(draft)], [text_chunk(final_draft)]]
    events, saved, sent = await chat(monkeypatch, replies, resolver=chosen.resolver())
    (call,) = chosen.calls
    # what the reading model had when it wrote its last answer, then the closing line: the brief as call 0, its own call
    # as call 1, the note with the hypotheses' line; not that last answer
    assert call["messages"][:-1] == sent[-1]["messages"]
    results = tool_messages(call)
    assert results[0]["content"].startswith("[call 0]\n") and results[1]["content"].startswith("[call 1]\n")
    (note,) = notes(call)
    assert "hypotheses" in note["content"]
    assert "The reading model's answer." not in json.dumps(call)
    # the conclusion's answer as the chat shows and keeps an answer with the ledger: its block's place holds the
    # ruled-out hypothesis, and the record is of its hypotheses
    text = shown(events)
    assert text.startswith("The key DB_HOST was removed")
    assert "```hypotheses" not in text
    assert text.endswith("\n\n**Ruled out**\n- `Node/worker-1`: statement 2 (k8s_get_pod_logs, call 1)")
    message = kept(saved)
    assert "```hypotheses" not in message["content"] and "Node/worker-1" in message["content"]
    usage = message["usage"]
    assert usage["cause_conclusion"]["wrote"] == "conclusion"
    assert usage["cause_ledger"]["closed"] is True and usage["cause_ledger"]["main"] == "h1"
    assert [h["resource"] for h in usage["cause_ledger"]["hypotheses"]] == ["ConfigMap/ordering/ordering-settings",
                                                                            "Node/worker-1"]
    assert usage["cause_ledger"]["noted"] == ["missing"]  # what the note named of the reading model's draft


@pytest.mark.asyncio
async def test_the_draft_checks_read_the_drafts_hypotheses_as_the_note_does(monkeypatch):
    """The record's draft_checks of the reading model's answer: its main hypothesis is the cause the checks read."""
    final_draft = "Something is off." + block("h1", hyp(1, "cause", "Deployment/payments/ledger-writer", **{"for": [1]}),
                                              hyp(2, "symptom", "Pod/ordering/ordering-api-6d4f9b7c5-a4m2t",
                                                  **{"for": [1]}))
    chosen = Chosen(chosen_answer("written"))
    replies = [[tool_chunk(*LOG_CALL)], [text_chunk(final_draft)], [text_chunk(final_draft)], [text_chunk(final_draft)]]
    _events, saved, _sent = await chat(monkeypatch, replies, resolver=chosen.resolver())
    record = kept(saved)["usage"]["cause_conclusion"]
    assert "cause_not_read" in record["draft_checks"]  # the hypothesis's object was never read; the text names none


def test_the_conclusion_counts_as_no_note():
    assert cause_conclusion.TRIGGER == cause_conclusion.ALWAYS and cause_mode.MAX_NOTES == 2
    assert cause_brief.CALL_TOOL == "issues"
