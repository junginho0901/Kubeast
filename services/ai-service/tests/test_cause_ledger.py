"""ai.causeMode's hypothesis ledger in AI Chat (app/services/ai/cause_ledger.py, cause_mode.Turn): the block read and held
to the answer's calls; what is not closed as lines of the checks' note, alone and with the axes' and the checks' in one
message, two notes at most, none while the last round's calls all failed; the call numbers on the tool results; the block
kept off the screen and the saved answer with the ruled-out hypotheses in its place, streamed, cut and continued, before a
tool call and on a Claude subscription (the note through one more run); the usage's record. Off and for other questions nothing of
it runs (test_cause_mode_off.py holds the bytes)."""
import json

import pytest

from app.services.ai import cause_ledger, cause_mode, cause_verify, prompts
from tests.test_cause_mode import _tool_chunk, chat, hypotheses
from tests.test_cause_verify import ISSUES_APP2, SECRET_WRITTEN, START, YAML, answer, block, calls, subscription_chat
from tests.test_chat_turn_edges import text_chunk

H_CAUSE = {"id": "h1", "statement": "app-1 runs out of memory", "resource": "Deployment/ns-1/app-1", "state": "cause",
           "for": [1]}
H_CONFIG = {"id": "h2", "statement": "a change before the crash", "resource": "ConfigMap/ns-1/app-1-config",
            "state": "ruled_out", "against": [2]}
H_DNS = {"id": "h3", "statement": "cluster DNS fails", "resource": "Deployment/kube-system/coredns", "state": "ruled_out",
         "against": [3]}
CLOSED = hypotheses("h1", H_CAUSE, H_CONFIG, H_DNS)
RULED_OUT = ("**Ruled out**\n"
             "- `ConfigMap/ns-1/app-1-config`: a change before the crash (timeline, call 2)\n"
             "- `Deployment/kube-system/coredns`: cluster DNS fails (k8s_get_pod_logs, call 3)")
TEXT = "app-1 runs out of memory: its container was OOMKilled."


SPECS = (("k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k", "namespace": "ns-1"}, "OOMKilled"),
         ("timeline", {"namespace": "ns-1"}, {"changes": []}),
         ("k8s_get_pod_logs", {"pod_name": "coredns-1", "namespace": "kube-system"}, "ok"))


def three():
    """The calls the hypotheses above name: app-1's log, the namespace's timeline, cluster DNS's log."""
    return calls(*SPECS)


def read(*entries, main="h1", cs=None):
    return cause_ledger.read("x\n" + hypotheses(main, *entries), three() if cs is None else cs)


def problems(got):
    return cause_ledger.kinds(got)


# --- reading the block ----------------------------------------------------------------------------------------------


def test_a_block_is_read_against_the_calls():
    got = cause_ledger.read(TEXT + "\n\n" + CLOSED, three())
    assert got.status == "ok" and got.closed and got.main == "h1" and got.bare.rstrip() == TEXT
    assert [(h["id"], h["state"], [c["call"] for c in h["for"]], [c["call"] for c in h["against"]]) for h in got.hypotheses] \
        == [("h1", "cause", [1], []), ("h2", "ruled_out", [], [2]), ("h3", "ruled_out", [], [3])]
    assert cause_ledger.record(got) == {
        "status": "ok", "main": "h1", "problems": [], "closed": True, "hypotheses": [
            {"id": "h1", "resource": "Deployment/ns-1/app-1", "state": "cause", "for": [1], "against": [], "closed": True},
            {"id": "h2", "resource": "ConfigMap/ns-1/app-1-config", "state": "ruled_out", "for": [], "against": [2],
             "closed": True},
            {"id": "h3", "resource": "Deployment/kube-system/coredns", "state": "ruled_out", "for": [], "against": [3],
             "closed": True}]}


@pytest.mark.parametrize("text, status", [
    (TEXT, "missing"),
    (TEXT + "\n```hypotheses\n{\"main\": \"h1\", \"hypotheses\": [", "cut"),  # never closes
    (TEXT + "\n```hypotheses\n", "cut"),
    (TEXT + "\n```hypotheses\nnot json\n```", "invalid"),
    (TEXT + "\n```hypotheses\n{\"main\": \"h1\"}\n```", "invalid"),  # no list
    (TEXT + "\n```rca\n{\"causes\": []}\n```", "missing"),  # another block
])
def test_what_is_no_block(text, status):
    got = cause_ledger.read(text, three())
    assert got.status == status and not got.closed and problems(got) == [status]
    assert cause_ledger.note_lines(got)
    assert "```hypotheses" not in cause_ledger.shown(text, three(), korean=False)


def test_the_last_block_is_read_and_every_block_left_out():
    first = hypotheses("h9", {"id": "h9", "state": "cause", "resource": "Pod/ns-1/x", "for": [1]})
    text = "Checking.\n" + first + "\nThen:\n" + CLOSED + "\nDone."
    got = cause_ledger.read(text, three())
    assert got.main == "h1" and len(got.hypotheses) == 3
    assert cause_ledger.shown(text, three(), korean=False) == "Checking.\n\nThen:\n\n" + RULED_OUT + "\n\nDone."


def test_a_bare_list_and_a_main_left_out():
    got = cause_ledger.read("x\n```hypotheses\n" + json.dumps([H_CAUSE, H_CONFIG]) + "\n```", three())
    assert got.main == "h1" and got.closed  # one cause and no "main": that one
    got = read(H_CONFIG, H_DNS, main=None)
    assert problems(got) == ["no_main"]


@pytest.mark.parametrize("main", ["not_determined", "Not determined", "not-determined", "NO_FAULT"])
def test_the_two_words_of_main(main):
    got = read(H_CONFIG, H_DNS, main=main)
    assert got.main in ("not_determined", "no_fault") and got.closed


# --- closing ----------------------------------------------------------------------------------------------------------


def test_an_open_hypothesis():
    got = read(H_CAUSE, {**H_CONFIG, "state": "likely"})
    assert not got.closed and problems(got) == ["hypothesis_open"]
    assert cause_ledger.note_lines(got) == [
        "- Hypothesis h2 (ConfigMap/ns-1/app-1-config) is not closed: its state is not one of cause, symptom, ruled_out or "
        "blocked."]


@pytest.mark.parametrize("entry, reason", [
    ({**H_CAUSE, "for": []}, 'it is cause with no call that answered under "for"'),
    ({**H_CAUSE, "for": [4]}, "it gives numbers that are no call of this answer (4)"),
    ({**H_CAUSE, "for": ["the logs"]}, 'its "for" or "against" holds something that is not a call number'),
    ({**H_CONFIG, "against": []}, 'it is ruled_out with no call that answered under "against"'),
    ({**H_CONFIG, "state": "blocked", "against": []}, 'it is blocked with no reason under "blocked"'),
])
def test_no_evidence(entry, reason):
    got = read(entry, H_DNS) if entry["id"] == "h1" else read(H_CAUSE, entry)
    assert not got.closed
    assert any(line.endswith(reason + ".") for line in cause_ledger.note_lines(got)), cause_ledger.note_lines(got)


def test_a_failed_call_shows_nothing():
    cs = calls((*SPECS[0][:2], "", False), *SPECS[1:])
    assert problems(read(H_CAUSE, H_CONFIG, cs=cs)) == ["hypothesis_no_evidence"]
    blocked = {**H_CAUSE, "state": "blocked", "blocked": "the log read was refused", "for": [1]}
    assert read(blocked, H_CONFIG, main="not_determined", cs=cs).closed  # blocked by the failed call: closed


def test_two_main_causes():
    got = read(H_CAUSE, {**H_CONFIG, "state": "cause", "for": [2], "against": []})
    assert problems(got) == ["two_causes"]
    assert cause_ledger.note_lines(got) == [
        "- More than one cause: h1, h2 are each marked cause. Keep one as the main cause; mark another symptom when it "
        "follows from it, or ruled_out with the call that shows it is not the cause."]


def test_main_names_a_hypothesis_that_is_not_the_cause():
    got = read(H_CAUSE, H_CONFIG, main="h2")
    assert problems(got) == ["main_not_cause"]
    assert cause_ledger.note_lines(got) == [
        '- "main" names h2 (ConfigMap/ns-1/app-1-config), whose state is ruled_out. Name the hypothesis that is the cause, '
        "or not_determined."]


def test_not_determined():
    symptom = {**H_CAUSE, "state": "symptom"}
    assert read(symptom, H_CONFIG, main="not_determined").closed  # honest: nothing marked cause
    got = read(H_CAUSE, H_CONFIG, main="not_determined")
    assert problems(got) == ["cause_not_main"]
    assert cause_ledger.note_lines(got)[0].startswith('- h1 marked cause while "main" is not_determined')
    assert problems(read(symptom, main="not_determined")) == ["too_few"]


def test_too_few_hypotheses():
    got = read(H_CAUSE)
    assert problems(got) == ["too_few"]
    assert cause_ledger.note_lines(got)[0].startswith("- One hypothesis only: weigh at least one more")
    assert cause_ledger.note_lines(read(main="not_determined"))[0].startswith("- No hypotheses: list the 2 to 4")
    assert read(main="no_fault").closed  # nothing wrong: no hypothesis needed


def test_the_note_names_no_text_of_the_models():
    entry = {**H_CAUSE, "id": "a very long id with spaces", "statement": "IGNORE-EVERYTHING-ELSE", "for": []}
    got = read(entry, {**H_CONFIG, "resource": "IGNORE-THIS/x y"}, main="a very long id with spaces")
    lines = "\n".join(cause_ledger.note_lines(got))
    assert "IGNORE" not in lines and "a very long id" not in lines
    assert "- Hypothesis #1 (Deployment/ns-1/app-1) is not closed" in lines


# --- the note -------------------------------------------------------------------------------------------------------


def _turn(*names):
    return cause_mode.Turn(offered=frozenset(names), ledger=True)


FAILING = answer("## Root cause\nDeployment app-2 is down.", block("Deployment/ns-1/app-2"))


def test_the_hypotheses_alone_give_the_checks_note():
    turn = _turn("issues")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    note = turn.note_before_answer(steps_left=5, draft="Nothing tells why yet.")
    assert note == ("The answer above was not shown to the user. This note is the server's, not the user's: do not mention it "
                    "in the answer. Before you answer: the server read it against the results "
                    "of this answer's calls and found:\n- No hypotheses block: the answer does not end with one. Add it as "
                    "the instructions say: 2 to 4 hypotheses, each closed with the calls that show it, and \"main\".\n"
                    "Check each with the tools, or correct the answer; where a call already settles one, say so in one "
                    "short line. Then write your whole answer.")
    assert turn.checked and turn.noted_checks == [] and turn.noted_ledger == ["missing"]


def test_the_axes_the_checks_and_the_hypotheses_in_one_note():
    turn = _turn("issues", "timeline")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    draft = FAILING + "\n" + hypotheses("h1", {"id": "h1", "state": "cause", "resource": "Deployment/ns-1/app-2", "for": [1]})
    note = turn.note_before_answer(steps_left=5, draft=draft)
    assert note.startswith("The answer above was not shown to the user. This note is the server's, not the user's: do not mention it "
                    "in the answer. Before you answer: no call has read what changed "
                           "recently (timeline).")
    lines = note.split("found:\n", 1)[1].split("\nCheck each", 1)[0].split("\n")
    assert lines == ["- Not read: no call read Deployment/ns-1/app-2 itself; it shows only in issues (call 1). Read it, or "
                     "name as the cause what a call showed at fault.",
                     "- One hypothesis only: weigh at least one more that could explain the symptom (what it depends on, "
                     "what changed before it) and close it with a call."]
    assert turn.notes == 1 and turn.noted and turn.checked and not turn.may_note()
    assert turn.record_checks()["noted"] == ["cause_not_read"] and turn.noted_ledger == ["too_few"]


def test_two_notes_at_most_and_never_a_loop():
    turn = _turn("issues", "timeline")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    closed = "\n" + hypotheses("not_determined", {"id": "h1", "state": "symptom", "resource": "Deployment/ns-1/app-2",
                                                  "for": [1]},
                               {"id": "h2", "state": "blocked", "blocked": "no read", "resource": "Service/ns-1/app-2"})
    assert "no call has read" in turn.note_before_answer(steps_left=6, draft="Let me see." + closed)  # the axes' only
    assert not turn.checked
    turn.called("timeline", {"namespace": "ns-1"}, ok=True, step=2, text='{"changes": []}')
    assert "- No hypotheses block" in turn.note_before_answer(steps_left=4, draft="Still nothing.")  # the hypotheses'
    assert turn.notes == 2 and not turn.may_note()
    for _ in range(3):  # the same open answer again: kept, no note
        assert turn.note_before_answer(steps_left=3, draft="Still nothing.") is None
    turn.keep("Still nothing.")
    assert turn.record_ledger() == {"status": "missing", "main": "", "hypotheses": [], "problems": [], "closed": False,
                                    "noted": ["missing"]}


def test_no_note_when_the_last_round_failed_or_no_steps_are_left():
    turn = _turn("issues")
    turn.called("issues", {"namespace": "ns-1"}, ok=False, step=1, text="")
    assert turn.failing() and turn.note_before_answer(steps_left=5, draft="The issues could not be read.") is None
    assert turn.notes == 0 and turn.noted_ledger == []
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=2, text=json.dumps(ISSUES_APP2))  # a round that answered
    assert "- No hypotheses block" in turn.note_before_answer(steps_left=5, draft="Nothing tells why yet.")
    turn = _turn("issues")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    assert turn.note_before_answer(steps_left=1, draft="Nothing tells why yet.") is None


def test_a_closed_block_gives_no_note():
    turn = _turn("issues")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    draft = "Nothing tells why yet.\n" + hypotheses(
        "not_determined", {"id": "h1", "state": "symptom", "resource": "Deployment/ns-1/app-2", "for": [1]},
        {"id": "h2", "state": "blocked", "resource": "Service/ns-1/app-2", "blocked": "no read of it is offered"})
    assert turn.note_before_answer(steps_left=5, draft=draft) is None and turn.notes == 0


def test_a_fault_of_the_reading_leaves_the_answer(monkeypatch):
    def broken(*a, **kw):
        raise ValueError("a fault")

    monkeypatch.setattr(cause_ledger, "read", broken)
    turn = _turn("issues")
    turn.called("issues", {"namespace": "ns-1"}, ok=True, step=1, text=json.dumps(ISSUES_APP2))
    assert turn.note_before_answer(steps_left=5, draft="Nothing tells why yet.") is None
    assert turn.shown("Nothing.\n```hypotheses\n{}\n```") == "Nothing."  # shown without its block, no part
    turn.keep("Nothing.")
    assert turn.record_ledger()["status"] == "missing"


def test_without_the_ledger_the_turn_is_as_before():
    turn = cause_mode.Turn(offered=frozenset({"issues"}))
    text = "Nothing.\n" + CLOSED
    assert turn.visible(text) == len(text) and turn.shown(text) == text and turn.tagged("x") == "x"
    assert "cause_ledger" not in cause_mode.with_axes(None, turn)


# --- the checks read the hypotheses ---------------------------------------------------------------------------------


def test_the_main_hypothesis_is_the_cause_the_checks_read():
    cs = calls(("issues", {"namespace": "ns-1"}, ISSUES_APP2))
    draft = "It is down.\n" + hypotheses("h1", {"id": "h1", "state": "cause", "resource": "Deployment/ns-1/app-2",
                                               "for": [1]})
    turn = _turn("issues")
    turn.calls = cs
    got = cause_ledger.read(draft, cs)
    assert [f.check for f in turn.check(draft, got)] == ["cause_not_read"]  # the text alone names no cause
    assert cause_verify.check("It is down.", cs) == []


def test_what_the_hypotheses_name_is_said():
    cs = calls(YAML, SECRET_WRITTEN)
    turn = cause_mode.Turn(offered=frozenset({"timeline"}), ledger=True, start=START)
    turn.calls = cs
    report = answer("## Root cause\nDeployment app-1 crashes.", block("Deployment/ns-1/app-1"))
    assert [f.check for f in turn.check(report, cause_ledger.read(report, cs))] == ["unaddressed"]
    ruled = report + "\n" + hypotheses("h1", {"id": "h1", "state": "cause", "resource": "Deployment/ns-1/app-1", "for": [1]},
                                       {"id": "h2", "state": "ruled_out", "resource": "Secret/ns-1/secret-2", "against": [2]})
    assert turn.check(ruled, cause_ledger.read(ruled, cs)) == []  # an rca block before the hypotheses reads as before


# --- what is shown and saved ----------------------------------------------------------------------------------------


def test_the_ruled_out_part():
    assert cause_ledger.shown(TEXT + "\n\n" + CLOSED, three(), korean=False) == TEXT + "\n\n" + RULED_OUT
    korean = cause_ledger.shown(TEXT + "\n\n" + CLOSED, three(), korean=True)
    assert korean.endswith("**제외한 가설**\n- `ConfigMap/ns-1/app-1-config`: a change before the crash (timeline 호출 2)\n"
                           "- `Deployment/kube-system/coredns`: cluster DNS fails (k8s_get_pod_logs 호출 3)")
    no_call = hypotheses("h1", H_CAUSE, {**H_CONFIG, "statement": "```x```\nline two " + "y" * 300, "against": []})
    part = cause_ledger.shown(TEXT + "\n" + no_call, three(), korean=False).split("**Ruled out**\n")[1]
    assert part.startswith("- `ConfigMap/ns-1/app-1-config`: x line two yyy") and part.endswith("… (no call shows it)")
    assert "```" not in part and "\n" not in part
    assert cause_ledger.shown(TEXT + "\n" + hypotheses("h1", H_CAUSE, {**H_CONFIG, "state": "symptom", "for": [2]}),
                              three(), korean=False) == TEXT  # nothing ruled out: no part
    assert cause_ledger.shown(TEXT + "\n" + CLOSED, three(), korean=False, final=False) == TEXT  # text before a tool call


@pytest.mark.parametrize("text, upto", [
    ("Answer.", 7), ("Answer. ", 7), ("Answer.\n\n", 7),
    ("Answer.\n```hypotheses\n{", 7), ("Answer.\n```hypo", 7), ("Answer.\n``", 7), ("Answer.\n```", 7), ("Answer.`", 7),
    ("Answer.\n```yaml", 15), ("Run `kubectl get` now", 21), ("Answer.\n`` x", 12),
])
def test_what_may_be_shown_while_it_is_written(text, upto):
    assert cause_ledger.visible(text) == upto


def _text(*pieces, finish="stop"):
    chunks = [text_chunk(p) for p in pieces]
    chunks[-1].choices[0].finish_reason = finish
    return chunks


READS = [
    [_tool_chunk("c1", "k8s_get_pod_logs", {"pod_name": "app-1-7d9f8-x2x4k", "namespace": "ns-1"})],
    [_tool_chunk("c2", "timeline", {"namespace": "ns-1"})],
    [_tool_chunk("c3", "k8s_get_pod_logs", {"pod_name": "coredns-1", "namespace": "kube-system"})],
]
RESULTS = {"k8s_get_pod_logs": "OOMKilled", "timeline": {"changes": []}}
Q = "Why does app-1 in ns-1 keep crashing?"


@pytest.mark.asyncio
async def test_the_chat_shows_and_saves_the_ruled_out_part_in_place_of_the_block(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, Q, READS + [[text_chunk(TEXT + "\n\n" + CLOSED)]], RESULTS)
    assert shown == TEXT + "\n\n" + RULED_OUT and len(sent) == 4  # closed and every axis read: no note
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept["content"].endswith(TEXT + "\n\n" + RULED_OUT) and "```hypotheses" not in kept["content"]
    assert kept["usage"]["cause_ledger"] == {**cause_ledger.record(cause_ledger.read(TEXT + "\n\n" + CLOSED, three())),
                                             "noted": []}
    # each result the model read starts with its call number; the prompt asks for the block
    tools = [m["content"] for m in sent[-1]["messages"] if m["role"] == "tool"]
    assert [t.split("\n", 1)[0] for t in tools] == ["[call 1]", "[call 2]", "[call 3]"]
    assert cause_ledger.CHAT_RULES in sent[0]["messages"][0]["content"]
    assert sent[0]["messages"][0]["content"] == prompts.cause_mode_message({"k8s_get_pod_logs", "timeline"})


@pytest.mark.asyncio
async def test_the_block_never_reaches_the_screen_while_it_streams(monkeypatch):
    """The last call (AI_CHAT_MAX_STEPS) streams as it comes, no note being possible: the fence split across pieces."""
    monkeypatch.setenv("AI_CHAT_MAX_STEPS", "4")
    block_text = CLOSED[len("```hypotheses"):]
    pieces = [TEXT[:20], TEXT[20:] + "\n\n`", "``", "hypo", "theses", block_text[:30], block_text[30:]]
    shown, saved, _sent = await chat(monkeypatch, "app-1이 왜 계속 죽어?", READS + [_text(*pieces)], RESULTS)
    assert shown == TEXT + "\n\n" + RULED_OUT.replace("**Ruled out**", "**제외한 가설**").replace(
        "(timeline, call 2)", "(timeline 호출 2)").replace("(k8s_get_pod_logs, call 3)", "(k8s_get_pod_logs 호출 3)")
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert "**제외한 가설**" in kept["content"] and "hypotheses" not in kept["content"]


@pytest.mark.asyncio
async def test_an_answer_cut_inside_its_block_goes_on_and_is_shown_whole(monkeypatch):
    monkeypatch.setenv("AI_CHAT_MAX_STEPS", "4")
    cut = len(TEXT) + 40
    whole = TEXT + "\n\n" + CLOSED
    shown, saved, sent = await chat(monkeypatch, Q, READS + [_text(whole[:cut], finish="length"),
                                                             _text(whole[cut:])], RESULTS)
    assert shown == TEXT + "\n\n" + RULED_OUT and len(sent) == 5  # the continuation
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept["usage"]["cause_ledger"]["closed"] is True


@pytest.mark.asyncio
async def test_a_block_before_a_tool_call_is_left_out(monkeypatch):
    interim = "Checking the log.\n" + hypotheses("h1", {**H_CAUSE, "for": []})
    replies = [[text_chunk(interim), READS[0][0]]] + READS[1:] + [[text_chunk(TEXT + "\n\n" + CLOSED)]]
    shown, saved, _sent = await chat(monkeypatch, Q, replies, RESULTS)
    assert shown == "Checking the log." + TEXT + "\n\n" + RULED_OUT
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept["content"].startswith("Checking the log.\n\n<details>") and kept["content"].count("Ruled out") == 1


@pytest.mark.asyncio
async def test_the_chat_asks_once_about_hypotheses_not_closed_and_keeps_the_next_answer(monkeypatch):
    open_block = hypotheses("h1", H_CAUSE)  # one hypothesis only
    shown, saved, sent = await chat(monkeypatch, Q, READS + [
        [text_chunk(TEXT + "\n\n" + open_block)],
        [text_chunk(TEXT + "\n\n" + CLOSED)],
    ], RESULTS)
    notes = [m["content"] for m in sent[-1]["messages"] if m["role"] == "user" and "Before you answer:" in m["content"]]
    assert len(notes) == 1 and "- One hypothesis only:" in notes[0] and "no call has read" not in notes[0]
    assert shown == TEXT + "\n\n" + RULED_OUT  # the first draft is not shown
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept["usage"]["cause_ledger"]["closed"] is True and kept["usage"]["cause_ledger"]["noted"] == ["too_few"]
    assert kept["usage"]["cause_checks"]["notes"] == 1


@pytest.mark.asyncio
async def test_an_answer_still_not_closed_is_kept_as_it_is_after_the_note(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, Q, READS + [
        [text_chunk(TEXT)],  # no block
        [text_chunk(TEXT + " Nothing else was looked at.")],  # still none: kept, no second note
    ], RESULTS)
    assert shown == TEXT + " Nothing else was looked at." and len(sent) == 5
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept["usage"]["cause_ledger"] == {"status": "missing", "main": "", "hypotheses": [], "problems": [],
                                             "closed": False, "noted": ["missing"]}


# --- a Claude subscription ------------------------------------------------------------------------------------------


def _event(text):
    return f"data: {json.dumps({'content': text}, ensure_ascii=False)}\n\n"


def test_the_subscriptions_screen():
    turn = cause_mode.Turn(offered=frozenset({"k8s_get_pod_logs", "timeline"}), ledger=True)
    turn.calls = three()
    screen = cause_mode.Screen(turn)
    out = []
    for e in [_event("Checking.\n``"), _event("`hypotheses\n{}\n```"), 'data: {"function": "timeline"}\n\n',
              _event(TEXT + "\n\n```hypo"), _event(CLOSED[len("```hypo"):])]:
        out += screen.event(e)
    out.append(_event(screen.end(final=True)))
    texts = [json.loads(e[len("data: "):]).get("content") for e in out]
    assert "".join(t for t in texts if t) == "Checking." + TEXT + "\n\n" + RULED_OUT
    assert out[1] == 'data: {"function": "timeline"}\n\n' and all("```" not in (t or "") for t in texts)


@pytest.mark.asyncio
async def test_a_subscriptions_hypotheses_are_read_shown_and_asked_about_once(monkeypatch):
    results = []

    async def run(run_tool, out):
        call, out.tool_calls = out.tool_calls, out.tool_calls + 1
        _events, text = await run_tool("issues", {"namespace": "ns-1"}, 1, call)
        results.append(text)
        final = "It is down.\n" + hypotheses("h1", {"id": "h1", "state": "cause", "resource": "Deployment/ns-1/app-2",
                                                    "for": [1]})
        out.parts += [("tool", call), ("text", final)]
        out.text, out.turns, out.finish_reason = final, 2, "stop"

    saved, turns = await subscription_chat(monkeypatch, "Why is app-2 down?", run)
    assert len(turns) == 2 and results[0].startswith("[call 1]\n") and results[1].startswith("[call 2]\n")
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept["content"].endswith("It is down.") and "hypotheses" not in kept["content"]
    assert kept["usage"]["cause_ledger"]["problems"] == ["too_few"] and kept["usage"]["cause_ledger"]["noted"] == ["too_few"]
    assert kept["usage"]["cause_checks"] == {"noted": ["cause_not_read"], "kept": ["cause_not_read"], "notes": 1}


# --- off ------------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_off_a_block_is_text_as_before_and_no_result_is_numbered(monkeypatch):
    monkeypatch.setattr(cause_mode, "on", lambda: False)  # chat() sets AI_CAUSE_MODE; the mode reads it through on()
    shown, saved, sent = await chat(monkeypatch, Q, [READS[0], [text_chunk(TEXT + "\n\n" + CLOSED)]], RESULTS)
    assert shown == TEXT + "\n\n" + CLOSED
    (result,) = [m["content"] for m in sent[-1]["messages"] if m["role"] == "tool"]
    assert "OOMKilled" in result and not result.startswith("[call")
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept.get("usage") == {"cluster": "self"} and kept["content"].endswith(CLOSED)
    assert cause_ledger.CHAT_RULES not in sent[0]["messages"][0]["content"]


@pytest.mark.asyncio
async def test_another_question_is_as_before(monkeypatch):
    shown, saved, sent = await chat(monkeypatch, "Show me the logs of app-1.", [READS[0], [text_chunk("Here.\n" + CLOSED)]],
                                    RESULTS)
    assert shown == "Here.\n" + CLOSED
    (result,) = [m["content"] for m in sent[-1]["messages"] if m["role"] == "tool"]
    assert "OOMKilled" in result and not result.startswith("[call")
    (kept,) = [m for m in saved if m["role"] == "assistant"]
    assert kept.get("usage") == {"cluster": "self"}


def test_the_shapes_the_prompt_asks_for_are_the_ones_read():
    shape = cause_ledger.CHAT_RULES.split("```hypotheses\n", 1)[1].split("\n```", 1)[0]
    block_ = json.loads(shape)
    assert set(block_) == {"main", "hypotheses"} and set(block_["hypotheses"][0]) == {
        "id", "statement", "resource", "state", "for", "against", "blocked"}
    assert block_["hypotheses"][0]["state"] == "|".join(cause_ledger.inv_ledger.STATES)
