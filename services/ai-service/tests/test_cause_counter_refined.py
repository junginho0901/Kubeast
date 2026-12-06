"""ai.causeCounterCheck narrowed (SCOPE-9 C1~C9): the second check of a cause answer is asked less often, gives a turn only
for a read worth one, keeps the draft's main cause unless a call shows against it, reads a log the main cause stands on by
its error lines, reads no more than INPUT_CHARS and keeps in its record why it was asked and what followed. Each case is
of cause_counter alone: with ai.causeCounterCheck off none of it runs (test_cause_counter_check.py holds the bytes)."""
import json

import pytest

from app.services.ai import cause_counter, cause_mode, tool_turn
from tests.test_cause_conclusion import Chosen, answer
from tests.test_cause_counter_check import (BLOCKED, COUNTER_NOTE, LEDGER_DRAFT, LOG, MAIN, OFFERED, OPEN_DRAFT, SERVICE,
                                            SWITCH, api_service, block, new_usage, turn)
from tests.test_cause_conclusion_subscription import Sub
from tests.test_cause_conclusion_subscription import done as done_text
from tests.test_cause_mode_subscription import DESCRIBE, DESCRIBE_2, FINAL, ClaudeCode, api_replies, chat, kept

NEW_TEXT = "The Deployment ordering-api is the cause."
CHANGED_DRAFT = (f"## Root cause\n{NEW_TEXT}\n\n```hypotheses\n" + json.dumps({"main": "h2", "hypotheses": [
    {"id": "h1", "statement": "the key went missing", "resource": "ConfigMap/ordering/ordering-settings",
     "state": "symptom", "for": [1]},
    {"id": "h2", "statement": "the workload itself", "resource": "Deployment/ordering/ordering-api", "state": "cause",
     "for": [1]}]}) + "\n```\n")
REFUTED = '{"verdict": "refuted", "call": 1}'
READ_CART = '{"verdict":"needs_read","tool":"k8s_check_service_connectivity","object":"Service/shop/cart"}'
SYMPTOM_MAIN = dict(MAIN, state="symptom")
CART_CAUSE = {"id": "h2", "statement": "cart has no endpoints", "resource": "Service/shop/cart", "state": "cause", "for": [2]}
# the main cause changed with no call against the first one / with the refuted call under its "against"
CHANGED_UNGUARDED = block(SYMPTOM_MAIN, CART_CAUSE, main="h2")
CHANGED_GUARDED = block(dict(MAIN, state="ruled_out", against=[1], **{"for": []}), CART_CAUSE, main="h2")


async def asked(t, reply, draft=OPEN_DRAFT, steps_left=5):
    calls = []
    out = await cause_counter.ask(api_service(reply, calls), t, draft, steps_left=steps_left, usage=new_usage())
    return out, calls


# ---- C1: nothing is asked when its verdict could not be used -----------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("setup, why", [
    (lambda t: setattr(t, "notes", cause_mode.MAX_NOTES), "no_note_left"),
    (lambda t: t.called("k8s_get_pod_logs", {"pod_name": "web-5f6a7b8c9-zz1", "namespace": "shop"}, ok=False, step=2),
     "reads_failing"),
    (lambda t: setattr(t, "offered", frozenset()), "no_tools"),
])
async def test_c1_no_call_when_no_note_or_read_is_left_to_use_the_verdict(setup, why):
    t = turn()
    setup(t)
    (note, event), calls = await asked(t, REFUTED)
    assert (note, event, calls) == (None, None, []) and t.counter_record == {"asked": False, "why": why}


@pytest.mark.asyncio
async def test_c1_one_note_left_and_two_model_calls_left_is_enough():
    t = turn()
    t.notes = cause_mode.MAX_NOTES - 1
    (note, _event), calls = await asked(t, REFUTED, steps_left=2)
    assert note and len(calls) == 1 and t.notes == cause_mode.MAX_NOTES


# ---- C2 is in test_cause_counter_check.py (test_c2_*) ------------------------------------------------------------------


# ---- C3: a needs_read gives a turn only for a read worth it ----------------------------------------------------------


@pytest.mark.parametrize("verdict, ok, why", [
    ({"verdict": "needs_read", "tool": "k8s_check_service_connectivity", "object": "Service/shop/cart"}, True, ""),
    ({"verdict": "needs_read", "tool": "k8s_check_service_connectivity"}, False, "no_object"),
    ({"verdict": "needs_read", "tool": "k8s_describe_resource", "object": "Service/shop/cart"}, False, "already_read"),
    ({"verdict": "needs_read", "tool": "k8s_get_pod_logs", "object": "Pod/shop/web-5f6a7b8c9-zz1"}, False, "already_read"),
    ({"verdict": "needs_read", "tool": "k8s_get_pod_logs", "object": "Pod/shop/billing-77c-q1"}, False, "not_in_ledger"),
])
def test_c3_the_turn_needs_an_object_not_read_with_that_tool_and_in_the_ledger(verdict, ok, why):
    t = turn()
    got = t._read_ledger(OPEN_DRAFT)
    main = next(h for h in got.hypotheses if h["id"] == "h1")
    assert cause_counter.turn_worth(t, got, main, verdict) == (ok, why)


def test_c3_an_object_the_answer_ruled_out_is_no_reason_for_a_turn():
    ruled = block(MAIN, {"id": "h2", "statement": "x", "resource": "Service/shop/cart", "state": "ruled_out", "against": [2]})
    t = turn()
    got = t._read_ledger(ruled)
    main = next(h for h in got.hypotheses if h["id"] == "h1")
    verdict = {"verdict": "needs_read", "tool": "k8s_check_service_connectivity", "object": "Service/shop/cart"}
    assert cause_counter.turn_worth(t, got, main, verdict) == (False, "not_in_ledger")


@pytest.mark.asyncio
async def test_c3_a_needs_read_without_a_turn_is_recorded_and_the_answer_is_kept():
    t = turn()
    t.called("k8s_check_service_connectivity", {"namespace": "shop", "service_name": "cart"}, ok=True, step=2, text="{}")
    (note, event), _calls = await asked(t, READ_CART)
    assert note is None and event is not None and t.notes == 0 and t.counter_flip is False
    assert t.counter_record["verdict"] == "needs_read" and t.counter_record["turn_given"] is False
    assert t.counter_record["turn_withheld"] == "already_read"


@pytest.mark.asyncio
async def test_c3_a_needs_read_of_an_open_hypotheses_object_is_a_note_and_a_turn():
    t = turn()
    (note, _event), _calls = await asked(t, READ_CART)
    assert note == cause_counter.note({"verdict": "needs_read", "tool": "k8s_check_service_connectivity",
                                       "object": "Service/shop/cart"}, "Deployment/shop/web")
    assert t.notes == 1 and t.counter_flip is True and t.counter_record["turn_given"] is True


# ---- C4: the turn after a note reads at most TURN_CALLS and the record counts what it read ---------------------------


def test_c4_both_notes_limit_the_turns_reads_and_say_so():
    assert cause_counter.TURN_CALLS == 2
    for verdict in ({"verdict": "refuted", "call": 1},
                    {"verdict": "needs_read", "tool": "k8s_get_pod_logs", "object": "Pod/shop/web-5f6a7b8c9-zz1"}):
        assert "(at most 2 calls)" in cause_counter.note(verdict, "Deployment/shop/web")


@pytest.mark.asyncio
async def test_c4_the_record_counts_the_calls_of_the_turn():
    t = turn()
    await asked(t, REFUTED)
    for n in range(3):
        t.called("k8s_get_pod_logs", {"pod_name": f"web-{n}", "namespace": "shop"}, ok=True, step=3, text=LOG)
    assert cause_counter.after_turn(t, OPEN_DRAFT, 5) is None
    assert t.counter_record["turn_calls"] == 3  # the loops do not cut a call: the measurement counts the ones over


# ---- C5: after the check the main cause changes only with a call against the first --------------------------------------


@pytest.mark.asyncio
async def test_c5_a_changed_main_cause_with_no_call_against_the_first_keeps_the_first_draft_by_code():
    t = turn()
    await asked(t, REFUTED)
    assert t.counter_flip is True and t.notes == 1
    assert cause_counter.after_turn(t, CHANGED_UNGUARDED, 5) is None  # no note, no model call
    assert t.counter_keep == OPEN_DRAFT and t.notes == 1 and t.counter_flip is False
    record = t.counter_record
    assert record["main_changed"] is True and record["new_against"] is False and record["kept_main"] == "draft"
    assert record["blocked_main"] == {"id": "h2", "object": "Service/shop/cart"}
    assert record["draft_main"] == {"id": "h1", "object": "Deployment/shop/web"}
    t.counter_keep = None
    assert cause_counter.after_turn(t, CHANGED_UNGUARDED, 5) is None and t.counter_keep is None  # once per answer


@pytest.mark.asyncio
async def test_c5_the_refuted_call_or_a_call_of_the_turn_under_against_lets_the_main_cause_change():
    t = turn()
    await asked(t, REFUTED)
    assert cause_counter.after_turn(t, CHANGED_GUARDED, 5) is None
    assert t.counter_record["main_changed"] is True and t.counter_record["new_against"] is True
    assert "kept_main" not in t.counter_record and t.counter_keep is None
    t = turn()
    await asked(t, READ_CART)
    t.called("k8s_check_service_connectivity", {"namespace": "shop", "service_name": "cart"}, ok=True, step=3, text="{}")
    by_turn = block(dict(MAIN, state="ruled_out", against=[3], **{"for": []}), CART_CAUSE, main="h2")
    assert cause_counter.after_turn(t, by_turn, 5) is None and t.counter_record["new_against"] is True


@pytest.mark.asyncio
async def test_c5_a_call_made_before_the_check_is_not_new():
    t = turn()
    await asked(t, READ_CART)  # no call refuted anything: the calls 1 and 2 were there before
    before = block(dict(MAIN, state="ruled_out", against=[1], **{"for": []}), CART_CAUSE, main="h2")
    assert cause_counter.after_turn(t, before, 5) is None
    assert t.counter_record["new_against"] is False and t.counter_keep == OPEN_DRAFT


@pytest.mark.asyncio
async def test_c5_the_same_main_cause_leaves_the_new_draft_and_a_draft_without_a_block_is_not_trusted():
    t = turn()
    await asked(t, REFUTED)
    assert cause_counter.after_turn(t, OPEN_DRAFT, 5) is None and t.counter_keep is None
    assert t.counter_record["main_changed"] is False and t.counter_record["final_main"]["id"] == "h1"
    t = turn()
    await asked(t, REFUTED)  # no block: the main cause is not known, the first draft stands
    assert cause_counter.after_turn(t, "no block here", 5) is None and t.counter_keep == OPEN_DRAFT
    assert t.counter_record["main_changed"] is None and t.counter_record["kept_main"] == "draft"


@pytest.mark.asyncio
@pytest.mark.parametrize("notes, steps", [(cause_mode.MAX_NOTES, 5), (1, 1)])
async def test_c5_the_first_draft_stands_whatever_notes_and_calls_are_left(notes, steps):
    t = turn()
    await asked(t, REFUTED)
    t.notes = notes
    assert cause_counter.after_turn(t, CHANGED_UNGUARDED, steps) is None
    assert t.counter_keep == OPEN_DRAFT and t.notes == notes


@pytest.mark.asyncio
async def test_c5_the_answer_the_loop_ended_with_settles_the_record():
    t = turn()
    await asked(t, '{"verdict": "supported"}')
    t.keep(OPEN_DRAFT)
    assert t.counter_record["main_changed"] is False and "draft" not in t.counter_record
    t = turn()
    await asked(t, REFUTED)
    t.called("k8s_get_pod_logs", {"pod_name": "web-1", "namespace": "shop"}, ok=True, step=3, text=LOG)
    t.keep(CHANGED_GUARDED)
    record = t.counter_record
    assert record["main_changed"] is True and record["new_against"] is True and record["turn_calls"] == 1


# ---- C9: the draft's text, for the count of answers turned the wrong way -------------------------------------------------


@pytest.mark.asyncio
async def test_c9_a_changed_or_unknown_main_cause_keeps_the_drafts_text_as_the_chat_saves_it(monkeypatch):
    t = turn()
    await asked(t, REFUTED)
    t.keep(CHANGED_GUARDED)  # changed, with a call against: the new answer stands and the draft is kept for the count
    record = t.counter_record
    assert record["draft"] == t.shown(OPEN_DRAFT, final=True) and "```hypotheses" not in record["draft"]
    assert record["draft"].startswith("## Root cause\n") and record["draft_cut"] is False
    t = turn()
    await asked(t, REFUTED)
    t.keep("an answer with no block")  # not known
    assert t.counter_record["main_changed"] is None and t.counter_record["draft"] == t.shown(OPEN_DRAFT, final=True)
    monkeypatch.setattr(cause_counter, "DRAFT_CHARS", 20)
    t = turn()
    await asked(t, REFUTED)
    t.keep(CHANGED_GUARDED)
    assert len(t.counter_record["draft"]) == 20 and t.counter_record["draft_cut"] is True


@pytest.mark.asyncio
async def test_c9_an_answer_that_kept_the_drafts_main_cause_keeps_no_text():
    t = turn()
    await asked(t, REFUTED)
    t.keep(OPEN_DRAFT)
    assert t.counter_record["main_changed"] is False and "draft" not in t.counter_record and "draft_cut" not in t.counter_record


# ---- C6: a log the main cause stands on is read by its error lines ----------------------------------------------------

WARNINGS = "".join(f"W ×3 L{i}→L{i + 1} 11:00:00 +1s still: slow response {i}\n" for i in range(4))
ERRORS = "".join(f"E ×{i + 2} L{i}→L{i + 50} 11:50:00 +4s still: error {i} on web connection refused\n" for i in range(30))
MANY = "# Pod log of shop/web-5f6a7b8c9-zz1 (the run now): 500 lines read\n" + WARNINGS + ERRORS


def test_c6_the_error_shape_lines_come_first_up_to_twenty_lines_and_two_thousand_characters():
    picked = cause_counter.part(MANY, ["web"], errors=True).split("\n")
    assert len(picked) == cause_counter.LOG_LINES and all(line.startswith("E ×") for line in picked)
    assert len("\n".join(picked)) <= cause_counter.LOG_CHARS
    plain = cause_counter.part(MANY, ["web"]).split("\n")
    assert len(plain) == cause_counter.PART_LINES and plain[0].startswith("W ×")  # a call the main cause does not stand on


def test_c6_a_log_without_error_shapes_or_shapes_is_read_as_before():
    only_warnings = "# Pod log of shop/web-5f6a7b8c9-zz1 (the run now)\n" + WARNINGS
    assert cause_counter.part(only_warnings, ["web"], errors=True).split("\n")[0].startswith("W ×")
    assert cause_counter.part(LOG.split("\n", 1)[0] + "\nplain line of web\n", ["web"], errors=True) == \
        cause_counter.part(LOG.split("\n", 1)[0] + "\nplain line of web\n", ["web"])


def test_c6_the_request_carries_the_error_lines_of_the_log_the_main_cause_stands_on():
    t = cause_mode.Turn(offered=OFFERED, ledger=True, asked=("shop", ["web"]), counter=True)
    t.called("k8s_get_pod_logs", {"pod_name": "web-5f6a7b8c9-zz1", "namespace": "shop"}, ok=True, step=1, text=MANY)
    t.called("k8s_describe_resource", {"resource_type": "service", "resource_name": "cart", "namespace": "shop"}, ok=True,
             step=1, text=SERVICE)
    got = t._read_ledger(OPEN_DRAFT)
    (_system, user), _numbers, _known = cause_counter.build(t, got, next(h for h in got.hypotheses if h["id"] == "h1"))
    assert sum(1 for line in user["content"].split("\n") if line.startswith("| E ×")) == cause_counter.LOG_LINES


# ---- C7: one call per answer and a ceiling on what it reads -----------------------------------------------------------


def test_c7_what_the_call_reads_stays_within_the_ceiling_whatever_the_calls_hold():
    t = cause_mode.Turn(offered=OFFERED, ledger=True, asked=("shop", ["web"]), counter=True)
    for n in range(6):
        t.called("k8s_get_pod_logs", {"pod_name": f"web-5f6a7b8c9-zz{n}", "namespace": "shop"}, ok=True, step=1, text=MANY)
    draft = block(dict(MAIN, **{"for": [1, 2, 3, 4, 5, 6]}), BLOCKED)
    got = t._read_ledger(draft)
    (_system, user), numbers, _known = cause_counter.build(t, got, next(h for h in got.hypotheses if h["id"] == "h1"))
    inside = user["content"].split("<<<RESULTS\n", 1)[1].split("\nRESULTS>>>", 1)[0]
    lines = inside.split("\n")  # the markers' prefix "| " on each line and the blank lines between the parts are not the parts'
    assert sum(len(line) - 2 for line in lines if line.startswith("| ")) <= cause_counter.INPUT_CHARS + len(lines)
    assert 1 <= len(numbers) < 6 and numbers == sorted(numbers)  # the calls it did not read are not ones it may name


@pytest.mark.asyncio
async def test_c7_it_is_asked_once_in_an_answer_and_the_turn_after_its_note_is_not_asked_again():
    t = turn()
    (_note, _event), calls = await asked(t, REFUTED)
    again, more = await asked(t, REFUTED, draft=CHANGED_UNGUARDED)
    assert len(calls) == 1 and more == [] and again[1] is None  # only after_turn's note may come, no second call


# ---- C8 and C9: the record -------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_c8_c9_the_record_keeps_the_tokens_as_a_models_share_and_why_what_followed_and_the_drafts_main():
    t = turn()
    await asked(t, READ_CART)
    record = t.counter_record
    assert record["called_for"] in ("open", "both", "checks")
    assert record["tokens"]["model"] == "claude-haiku-5-5" and record["tokens"]["prompt_tokens"] == 900
    assert record["prompt_chars"] > 0
    assert record["draft_main"] == {"id": "h1", "object": "Deployment/shop/web"}
    assert record["verdict"] == "needs_read" and record["turn_given"] is True
    assert "main_changed" not in record  # not known until the next draft or the kept answer
    assert cause_mode.with_axes({}, t)["cause_counter"] is record


@pytest.mark.asyncio
async def test_c9_a_check_that_was_not_asked_keeps_why_not_and_nothing_else():
    t = turn()
    (note, event), calls = await asked(t, REFUTED, draft="## Root cause\nweb crashes.")
    assert (note, event, calls) == (None, None, []) and t.counter_record == {"asked": False, "why": "no_block"}
    t.keep("## Root cause\nweb crashes.")  # no draft main: nothing to settle
    assert "main_changed" not in t.counter_record


# ---- with the cause conclusion (D) ------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_second_check_and_the_cause_conclusion_together_check_first_and_the_conclusion_reads_its_note(monkeypatch):
    order = []

    async def answer_once(service, messages, **kw):
        order.append("counter")
        return REFUTED, ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    chosen = Chosen(answer("The ConfigMap ordering-settings lost its key mode at 11:41."))
    real = chosen.create

    async def create(**kw):
        order.append("conclusion")
        return await real(**kw)

    chosen.create = create
    turn_ = await chat(monkeypatch, provider="anthropic", env={SWITCH: "true"}, chosen=chosen,
                       replies=api_replies(("", [DESCRIBE]), (LEDGER_DRAFT, []), (LEDGER_DRAFT, []), (FINAL, []), (FINAL, [])))
    assert order == ["counter", "conclusion"]
    usage = kept(turn_)["usage"]
    # the answer after the note has no hypotheses block here (FINAL): the main cause is not known to have changed or not
    assert usage["cause_counter"]["verdict"] == "refuted" and usage["cause_counter"]["main_changed"] is None
    assert usage["cause_conclusion"]["wrote"] == "conclusion"
    (call,) = chosen.calls
    assert COUNTER_NOTE in json.dumps(call["messages"])  # the conclusion reads the note the check gave
    assert any(e.get("usage_phase") == "cause_counter" for e in turn_.events if isinstance(e, dict))


@pytest.mark.asyncio
async def test_the_second_check_and_a_chosen_subscription_conclusion_together(monkeypatch):
    """The conclusion on a Claude subscription (cause_conclusion.for_subscription): after the closing run, the second
    check and the run after its note, one plain run writes it from the results and the notes, the check's among them."""
    order = []

    async def answer_once(service, messages, **kw):
        order.append("counter")
        return REFUTED, ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    sub = Sub(done_text("The ConfigMap ordering-settings lost its key mode at 11:41."))
    real = sub.complete

    async def complete(messages, *, lane="chat"):
        order.append("conclusion")
        return await real(messages, lane=lane)

    sub.complete = complete
    cc = ClaudeCode([("", [DESCRIBE]), (LEDGER_DRAFT, [])], [(LEDGER_DRAFT, [])], [(FINAL, [])], [(FINAL, [])])
    turn_ = await chat(monkeypatch, env={SWITCH: "true"}, cc=cc, chosen=sub)
    # the run order: the first run, the run after the axes' note, the run after the check's note, then the conclusion
    assert order == ["counter", "conclusion"] and len(cc.requests) == 3
    assert "no call has read" in cc.requests[1]["messages"][-1]["content"]
    assert COUNTER_NOTE in cc.requests[2]["messages"][-1]["content"]
    usage = kept(turn_)["usage"]
    assert usage["cause_counter"]["verdict"] == "refuted" and usage["cause_conclusion"]["wrote"] == "conclusion"
    assert usage["cause_conclusion"]["provider"] == "claude-code"
    (call,) = sub.calls
    assert COUNTER_NOTE in json.dumps(call["messages"])
    assert not any(m["role"] == "tool" or m.get("tool_calls") for m in call["messages"])


# ---- F1: the first draft is the answer in both loops, and the check's turn is the one turn after its note -----------------


def saved_text(turn_):
    return kept(turn_)["content"]


@pytest.mark.asyncio
async def test_f1_an_api_keys_changed_main_cause_with_no_call_against_the_first_leaves_the_first_draft_as_the_answer(monkeypatch):
    async def answer_once(service, messages, **kw):
        return REFUTED, ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    # the first draft gets the axes' note, the second the check's (the notes' two), the third is the one after it
    replies = api_replies(("", [DESCRIBE]), (LEDGER_DRAFT, []), (LEDGER_DRAFT, []), *[(CHANGED_DRAFT, [])] * 3)
    turn_ = await chat(monkeypatch, provider="anthropic", env={SWITCH: "true"}, replies=replies)
    text = saved_text(turn_)
    assert "The ConfigMap ordering-settings lost its key." in text and NEW_TEXT not in text
    record = kept(turn_)["usage"]["cause_counter"]
    assert record["kept_main"] == "draft" and record["main_changed"] is False
    assert record["blocked_main"] == {"id": "h2", "object": "Deployment/ordering/ordering-api"}
    assert "draft" not in record  # the draft is the answer: no answer turned the wrong way
    assert not any(NEW_TEXT in json.dumps(e) for e in turn_.events if isinstance(e, (dict, str)))  # never shown
    assert len(turn_.sent) == 4  # the describe's, the two drafts', the one after the check's note: none more (C7)


@pytest.mark.asyncio
async def test_f1_a_claude_subscriptions_changed_main_cause_with_no_call_against_the_first_leaves_the_first_draft(monkeypatch):
    async def answer_once(service, messages, **kw):
        return REFUTED, ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    cc = ClaudeCode([("", [DESCRIBE]), (LEDGER_DRAFT, [])], [(LEDGER_DRAFT, [])], *[[(CHANGED_DRAFT, [])]] * 3)
    turn_ = await chat(monkeypatch, env={SWITCH: "true"}, cc=cc)
    text = saved_text(turn_)
    assert "The ConfigMap ordering-settings lost its key." in text and NEW_TEXT not in text
    record = kept(turn_)["usage"]["cause_counter"]
    assert record["kept_main"] == "draft" and record["main_changed"] is False
    assert len(cc.requests) == 3 and len(cc.runs) == 2  # the first run, the two drafts' notes' runs: none after the third
    assert not any(NEW_TEXT in json.dumps(e) for e in turn_.events if isinstance(e, (dict, str)))  # never on the screen


@pytest.mark.asyncio
async def test_f1_the_last_step_of_an_api_keys_loop_keeps_the_first_draft_too(monkeypatch):
    async def answer_once(service, messages, **kw):
        return REFUTED, ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    # the turn after the check's note reads once more (step 4), so its answer is the last step's (5 of 5): no tools, no hold
    replies = api_replies(("", [DESCRIBE]), (LEDGER_DRAFT, []), (LEDGER_DRAFT, []), ("", [DESCRIBE_2]), (CHANGED_DRAFT, []))
    turn_ = await chat(monkeypatch, provider="anthropic", env={SWITCH: "true"}, replies=replies, limit=5)
    text = saved_text(turn_)
    assert "The ConfigMap ordering-settings lost its key." in text and NEW_TEXT not in text
    record = kept(turn_)["usage"]["cause_counter"]
    assert record["kept_main"] == "draft" and record["main_changed"] is False and len(turn_.sent) == 5
    assert not any(NEW_TEXT in json.dumps(e) for e in turn_.events if isinstance(e, (dict, str)))


@pytest.mark.asyncio
async def test_f1_a_subscriptions_run_after_the_note_that_stops_at_its_limit_hands_the_closing_step_the_same_rule(monkeypatch):
    async def answer_once(service, messages, **kw):
        return REFUTED, ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    cc = ClaudeCode([("", [DESCRIBE]), (LEDGER_DRAFT, [])], [(LEDGER_DRAFT, [])], [("Reading more.", [DESCRIBE_2]), "max_turns"])
    turn_ = await chat(monkeypatch, env={SWITCH: "true"}, cc=cc, replies=api_replies((CHANGED_DRAFT, [])), limit=8)
    text = saved_text(turn_)
    assert "The ConfigMap ordering-settings lost its key." in text and NEW_TEXT not in text
    record = kept(turn_)["usage"]["cause_counter"]
    assert record["kept_main"] == "draft" and record["main_changed"] is False and len(cc.requests) == 3
    assert not any(NEW_TEXT in json.dumps(e) for e in turn_.events if isinstance(e, (dict, str)))


@pytest.mark.asyncio
async def test_f1_a_change_with_a_call_against_the_first_main_cause_is_the_new_answer(monkeypatch):
    async def answer_once(service, messages, **kw):
        return '{"verdict": "refuted", "call": 1}', ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    guarded = CHANGED_DRAFT.replace('"state": "symptom", "for": [1]', '"state": "ruled_out", "against": [1]')
    replies = api_replies(("", [DESCRIBE]), (LEDGER_DRAFT, []), (LEDGER_DRAFT, []), *[(guarded, [])] * 3)
    turn_ = await chat(monkeypatch, provider="anthropic", env={SWITCH: "true"}, replies=replies)
    assert NEW_TEXT in saved_text(turn_)
    record = kept(turn_)["usage"]["cause_counter"]
    assert record["main_changed"] is True and record["new_against"] is True and "kept_main" not in record
    assert record["draft"].startswith("## Root cause\nThe ConfigMap ordering-settings lost its key.")  # for the count
    assert record["draft_cut"] is False
