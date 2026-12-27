"""ai.causeBriefPath (AI_CAUSE_BRIEF_PATH, off by default, nothing without ai.causeMode): the incident brief gives the
request path of the workload the question names, else of the first candidate given that is a workload or a pod
(cause_brief.Plan._path), from at most PATH_READS reads more, with an API key and on a Claude subscription alike.

Off, the brief is what it was: every brief of the fixture states (both issue shapes, with and without the changes view,
a question of the cluster and one naming a workload, at 12,000 and 6,000 characters, with the spec tools offered) hashes
as the commit before wrote them (OFF_BRIEFS), and the turns of fixtures/cause_mode_subscription_before.json and
fixtures/subscription_batch_before.json hold their hashes with the switch set off (and on, without the cause mode)."""
import hashlib
import json
import time

import pytest

from app.services.ai import cause_brief
from tests import cause_brief_fixtures as fx
from tests.test_ask_once_more_subscription import ANNOUNCE, ANNOUNCE_2, ON
from tests.test_ask_once_more_subscription import held_to_before as held_batch
from tests.test_ask_once_more_subscription import turn_parts
from tests.test_cause_conclusion import Chosen, answer
from tests.test_cause_mode_subscription import DESCRIBE, DRAFT, FINAL, QUESTION, STATE, ClaudeCode, api_replies, chat, kept
from tests.test_cause_mode_subscription import held_to_before as held_cause

SWITCH = "AI_CAUSE_BRIEF_PATH"
OFF = {SWITCH: "false"}
TOOLS = ("issues", "timeline", "resource_graph", "k8s_get_resource_yaml", "k8s_describe_resource")
# sha256 of every fixture brief below (text, record without its seconds, the reads) as the commit before the switch writes them.
OFF_BRIEFS = "d223219b207d821fb8914d8991cdb3d892bc84b8bee320579c3dfba96f398ef2"


def spec_yaml(args):
    return ("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: %s\n  namespace: %s\nspec:\n  template:\n    spec:\n"
            "      containers:\n      - name: app\n        env:\n        - name: SELF_URL\n          value: http://%s:8080/x\n"
            "        - name: AUDIT\n          value: audit.example.com:443\n        - name: TOKEN\n          value: abc123secret\n"
            "        - name: INDEX\n          value: http://archive-indexer.archive.svc.cluster.local:8080/q\n"
            % (args.get("resource_name"), args.get("namespace"), args.get("resource_name")))


def run(state, switches, question, view, limit=12000, tools=TOOLS):
    plan = cause_brief.Plan(question, tools, changes_view=view, now=fx.NOW, clock=lambda: 0.0)
    reads = []
    while (step := plan.next_read()) is not None:
        reads.append(step)
        text = spec_yaml(step[1]) if step[0] == "k8s_get_resource_yaml" else fx.answer(state, switches, step[0], step[1], True)
        plan.took(step[0], step[1], ok=True, text=text)
    return plan.brief(limit), reads


def every_brief():
    out = {}
    for state in fx.states():
        for switches in ("081", "causeDiscovery"):
            for view in (True, False):
                for question in ("what is wrong in the cluster?", f"why is {state.asks_about} failing?"):
                    for limit in (12000, 6000):
                        brief, reads = run(state, switches, question, view, limit)
                        out[f"{state.name}|{switches}|{view}|{question}|{limit}"] = {
                            "text": brief.text, "record": {k: v for k, v in brief.record.items() if k not in ("seconds", "room", "current_pods") and not (k == "cut" and v == "")},
                            "reads": [r[0] for r in reads]}
    return out


# ---- off: the bytes they were ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", [None, "false"])
def test_off_every_fixture_brief_is_what_it_was(monkeypatch, value):
    monkeypatch.delenv(SWITCH, raising=False)
    if value is not None:
        monkeypatch.setenv(SWITCH, value)
    got = every_brief()
    assert len(got) == 208
    assert hashlib.sha256(json.dumps(got, ensure_ascii=False, sort_keys=True).encode()).hexdigest() == OFF_BRIEFS


@pytest.mark.asyncio
@pytest.mark.parametrize("with_choice", [False, True])
async def test_off_an_api_key_cause_turn_is_the_bytes_it_was(monkeypatch, with_choice):
    replies = api_replies(("Checking.", [DESCRIBE]), (DRAFT, []), (FINAL, []), (FINAL, []), (FINAL, []))
    chosen = Chosen(answer("The ConfigMap ordering-settings lost its key mode at 11:41.")) if with_choice else None
    turn = await chat(monkeypatch, provider="anthropic", replies=replies, chosen=chosen, env=OFF)
    held_cause(f"api-key choice={with_choice}", turn)


@pytest.mark.asyncio
async def test_off_a_subscriptions_cause_turn_with_its_notes_is_the_bytes_it_was(monkeypatch):
    cc = ClaudeCode([("Checking.", [DESCRIBE]), (DRAFT, [])], [(FINAL, [])], [(FINAL, [])])
    turn = await chat(monkeypatch, mode="true", cc=cc, env=OFF, limit=10)
    held_batch("once more: subscription off, cause mode notes", turn_parts(turn))


@pytest.mark.asyncio
async def test_off_an_api_key_cause_turn_asked_once_more_is_the_bytes_it_was(monkeypatch):
    replies = api_replies((ANNOUNCE, []), (ANNOUNCE_2, []), (ANNOUNCE, []), ("", [DESCRIBE]), (FINAL, []), (FINAL, []),
                          (FINAL, []))
    turn = await chat(monkeypatch, provider="anthropic", mode="true", replies=replies, env={**ON, **OFF}, limit=8)
    held_batch("once more: api-key mode=true", turn_parts(turn))


@pytest.mark.asyncio
async def test_on_without_the_cause_mode_a_subscriptions_turn_is_the_bytes_it_was(monkeypatch):
    cc = ClaudeCode([("Checking.", [DESCRIBE]), (FINAL, [])])
    turn = await chat(monkeypatch, mode="false", question=QUESTION, cc=cc, env={SWITCH: "true"})
    held_cause(f"subscription mode=false {QUESTION}", turn)


# ---- on: the path -----------------------------------------------------------------------------------------------------


def path_of(brief):
    return json.loads(brief.text).get("path")


def test_on_the_brief_gives_the_named_workloads_path_with_two_candidates(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    brief, reads = run(STATE, "causeDiscovery", "why is ordering-api failing?", True)
    assert [t for t, _a in reads] == ["issues", "timeline", "timeline", "timeline", "resource_graph",
                                      "k8s_get_resource_yaml", "resource_graph"]
    assert reads[5][1] == {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"}
    assert reads[6][1] == {"namespace": "archive"}  # the namespace a host names, which the issue check named
    doc = json.loads(brief.text)
    assert list(doc).index("path") == list(doc).index("candidates") + 1 and len(doc["candidates"]) <= cause_brief.K_WITH_PATH
    assert doc["brief"] == cause_brief.HEAD + cause_brief.PATH_HEAD
    path = doc["path"]
    assert path["of"] == "Deployment/ordering/ordering-api" and path["from"] == "the workload the question names"
    assert [h["service"] for h in path["in_front"]] == ["Service/ordering/ordering-api"]
    (callee,) = path["calls"]
    assert callee["service"] == "Service/archive/archive-indexer" and callee["workloads"] == ["Deployment/archive/archive-indexer"]
    assert callee["pods_selected"] == 1 and callee["ready_pods"] == 0
    assert path["hosts_not_listed"] == 1  # audit.example.com: counted, never named
    assert brief.record["path"] == {"of": "Deployment/ordering/ordering-api", "in_front": 1, "calls": 1}


@pytest.mark.parametrize("forbidden", [[], ["Service"]], ids=["no such Service", "Services not listed for this role"])
def test_on_a_called_service_that_only_a_route_names_is_not_given_with_no_pods(monkeypatch, forbidden):
    monkeypatch.setenv(SWITCH, "true")
    service = "Service/archive/archive-indexer"
    plan = cause_brief.Plan("why is ordering-api failing?", TOOLS, changes_view=True, now=fx.NOW, clock=lambda: 0.0)
    while (step := plan.next_read()) is not None:
        text = spec_yaml(step[1]) if step[0] == "k8s_get_resource_yaml" else fx.answer(STATE, "causeDiscovery", step[0], step[1], True)
        if step == ("resource_graph", {"namespace": "archive"}):
            data = json.loads(text)
            assert any(n["id"] == service for n in data["nodes"])
            data["nodes"] = [n for n in data["nodes"] if n["id"] != service]
            data["edges"] = [e for e in data["edges"] if service not in (e["source"], e["target"])]
            data["edges"].append({"type": "routes", "source": "Ingress/archive/web", "target": service})
            data["forbidden_kinds"] = forbidden
            text = json.dumps(data)
        plan.took(step[0], step[1], ok=True, text=text)
    path = path_of(plan.brief(12000))
    assert path["calls"] == [] and path["hosts_not_listed"] == 2


def test_on_no_value_of_the_environment_reaches_the_brief(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    for state in fx.states():
        for question in ("what is wrong in the cluster?", f"why is {state.asks_about} failing?"):
            brief, _reads = run(state, "causeDiscovery", question, True)
            for value in ("abc123secret", "audit.example", "SELF_URL", "TOKEN", "INDEX", ":8080/"):
                assert value not in brief.text, (state.name, question, value)


def test_on_every_brief_fits_its_length_and_reads_at_most_two_more(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    for state in fx.states():
        for limit in (12000, 6000):
            brief, reads = run(state, "causeDiscovery", f"why is {state.asks_about} failing?", True, limit)
            assert len(brief.text) <= limit
            assert len(reads) <= cause_brief.MAX_READS + cause_brief.PATH_READS


def test_on_a_namespace_no_read_named_is_not_read(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    plan = cause_brief.Plan("why is ordering-api failing?", TOOLS, changes_view=True, now=fx.NOW, clock=lambda: 0.0)
    while (step := plan.next_read()) is not None:
        if step[0] == "k8s_get_resource_yaml":
            text = "spec:\n  env:\n  - name: X\n    value: http://lookup.unknownns:80\n"
        else:
            text = fx.answer(STATE, "causeDiscovery", step[0], step[1], True)
        plan.took(step[0], step[1], ok=True, text=text)
        assert not (step[0] == "resource_graph" and step[1] == {"namespace": "unknownns"})
    assert path_of(plan.brief(12000))["hosts_not_listed"] == 1


def test_on_without_a_spec_tool_the_path_says_its_calls_were_not_read(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    brief, reads = run(STATE, "causeDiscovery", "why is ordering-api failing?", True,
                       tools=("issues", "timeline", "resource_graph"))
    assert "k8s_get_resource_yaml" not in [t for t, _a in reads]
    path = path_of(brief)
    assert path["calls"] == "not read" and path["in_front"]
    assert any(n["what"] == "the request path's workload spec of namespace ordering" for n in json.loads(brief.text)["not_read"])


def test_on_a_spent_budget_says_the_spec_was_not_read(monkeypatch):
    monkeypatch.setenv(SWITCH, "true")
    plan = cause_brief.Plan("why is ordering-api failing?", TOOLS, changes_view=True, now=fx.NOW, clock=lambda: 0.0,
                            max_reads=2)
    while (step := plan.next_read()) is not None:
        plan.took(step[0], step[1], ok=True, text=fx.answer(STATE, "causeDiscovery", step[0], step[1], True))
    doc = json.loads(plan.brief(12000).text)
    assert any(n["what"] == "the request path's workload spec" for n in doc["not_read"])
    assert doc["path"]["calls"] == "not read"


# ---- the environment's hosts ------------------------------------------------------------------------------------------


def test_the_hosts_of_yaml_json_and_describe_environments():
    yaml = ("        - name: A\n          value: http://cart:8080/items\n        - name: B\n          value: billing.pay.svc:9000\n"
            "        - name: C\n          value: plain text, no host\n        - name: D\n          value: 10.0.0.1:5432\n"
            "        - name: E\n          value: redis://cache-0.cache.store:6379\n")
    assert cause_brief.env_hosts("k8s_get_resource_yaml", yaml) == [("cart", ""), ("billing", "pay"), ("cache-0", "cache")]
    assert cause_brief.env_hosts("k8s_get_resources", json.dumps({"env": [{"name": "A", "value": "grpc://pricing:50051"}]})) \
        == [("pricing", "")]
    describe = ("Containers:\n  app:\n    Environment:\n      CART_URL:  http://cart:8080\n      MODE:      fast\n"
                "    Mounts:\n      /x from y\n")
    assert cause_brief.env_hosts("k8s_describe_resource", describe) == [("cart", "")]


def test_hosts_are_read_in_time_linear_in_the_value():
    text = "".join(f"        - name: V\n          value: {v}\n" for v in ("a" * 1500 + ":80", "x://" + "a." * 900, "b-" * 900 + ":1"))
    started = time.monotonic()
    cause_brief.env_hosts("k8s_get_resource_yaml", text * 50)
    assert time.monotonic() - started < 1.0


# ---- an API key and a subscription alike ------------------------------------------------------------------------------

DESCRIBE_TEXT = ("Name:         ordering-api\nNamespace:    ordering\nPod Template:\n  Containers:\n   app:\n    Environment:\n"
                 "      INDEX_URL:  http://archive-indexer.archive:8080/q\n    Mounts:  <none>\n")


def answers_with_an_environment(tool, args):
    if tool in ("issues", "timeline", "resource_graph"):
        return fx.answer(STATE, "081", tool, args)
    if tool == "k8s_describe_resource" and args.get("resource_name") == "ordering-api":
        return DESCRIBE_TEXT
    return json.dumps({"kind": args.get("resource_type"), "name": args.get("resource_name")})


@pytest.mark.asyncio
async def test_a_subscription_reads_and_gets_the_same_path_as_an_api_key(monkeypatch):
    api = await chat(monkeypatch, provider="anthropic", replies=api_replies((FINAL, []), (FINAL, []), (FINAL, [])),
                     answer_of=answers_with_an_environment, env={SWITCH: "true"})
    cc = ClaudeCode([(FINAL, [])], [(FINAL, [])], [(FINAL, [])])
    sub = await chat(monkeypatch, cc=cc, answer_of=answers_with_an_environment, env={SWITCH: "true"})
    brief_reads = [r for r in api.ran if r[0] in ("issues", "timeline", "resource_graph", "k8s_describe_resource")]
    assert brief_reads == [r for r in sub.ran if r[0] in ("issues", "timeline", "resource_graph", "k8s_describe_resource")]
    assert ("k8s_describe_resource", {"resource_type": "deployment", "resource_name": "ordering-api",
                                      "namespace": "ordering"}) in brief_reads
    assert ("resource_graph", {"namespace": "archive"}) in brief_reads
    (tool_message,) = [m for m in api.sent[0]["messages"] if m.get("role") == "tool"]
    api_brief = json.loads(tool_message["content"].split("\n", 1)[1])  # after [call 0]
    question = [m for m in cc.requests[0]["messages"] if m["role"] == "user"][-1]["content"]
    body = question.split("<<<RESULTS\n", 1)[1].split("\nRESULTS>>>", 1)[0]
    sub_brief = json.loads("\n".join(line[2:] for line in body.split("\n")[2:]))  # after "issues {...}" and [call 0]
    assert api_brief["path"] == sub_brief["path"]
    assert [h["service"] for h in api_brief["path"]["calls"]] == ["Service/archive/archive-indexer"]
    assert kept(api)["usage"]["cause_brief"]["path"] == kept(sub)["usage"]["cause_brief"]["path"]


# ---- on and off side by side: what the switch changes is the brief's reads and nothing the server adds ----------------------


def calls_of_the_model(turn):
    from tests.test_cause_mode_subscription import tool_rows

    return [(tool, it) for tool, it, _ in tool_rows(turn) if it != 0]


def brief_reads_of(turn):
    from tests.test_cause_mode_subscription import tool_rows

    return [tool for tool, it, _ in tool_rows(turn) if it == 0]


@pytest.mark.asyncio
@pytest.mark.parametrize("counter", [False, True])
async def test_on_and_off_the_requests_the_notes_and_the_models_calls_are_the_same_and_the_brief_reads_up_to_two_more(
        monkeypatch, counter):
    from tests.test_cause_mode_subscription import notes_of

    extra = {"AI_CAUSE_COUNTER_CHECK": "true"} if counter else {}
    turns = {}
    for name, value in (("off", "false"), ("on", "true")):
        replies = api_replies(("Checking.", [DESCRIBE]), (DRAFT, []), (FINAL, []), (FINAL, []), (FINAL, []), (FINAL, []))
        turns[name] = await chat(monkeypatch, provider="anthropic", replies=replies, env={SWITCH: value, **extra})
    off, on = turns["off"], turns["on"]
    assert len(on.sent) == len(off.sent)
    assert [notes_of(r["messages"]) for r in on.sent] == [notes_of(r["messages"]) for r in off.sent]
    assert notes_of(off.sent[-1]["messages"])  # the draft had no hypotheses block: a note came, in both
    assert calls_of_the_model(on) == calls_of_the_model(off)
    more = len(brief_reads_of(on)) - len(brief_reads_of(off))
    assert 0 <= more <= 2
    assert "path" in kept(on)["usage"]["cause_brief"] and "path" not in kept(off)["usage"]["cause_brief"]


# ---- both switches, one turn: ai.causeBriefPath and ai.causeCounterCheck ----------------------------------------------------

COUNTER = "AI_CAUSE_COUNTER_CHECK"
FIRST_DRAFT = "The ConfigMap ordering-settings lost its key."
NEW_TEXT = "The Deployment ordering-api is the cause."


def hypotheses_answer(hypotheses, main="h1", lead=FIRST_DRAFT):
    return f"## Root cause\n{lead}\n\n```hypotheses\n" + json.dumps({"main": main, "hypotheses": hypotheses}) + "\n```\n"


H1 = {"id": "h1", "statement": "the key went missing", "resource": "ConfigMap/ordering/ordering-settings", "state": "cause",
      "for": [1]}
H2_BLOCKED = {"id": "h2", "statement": "the workload itself", "resource": "Deployment/ordering/ordering-api",
              "state": "blocked", "blocked": "not read"}
H3_PATH = {"id": "h3", "statement": "the indexer behind it", "resource": "Service/archive/archive-indexer",
           "state": "ruled_out", "for": [], "against": [0]}
SETTLED = hypotheses_answer([H1, H3_PATH])
OPEN = hypotheses_answer([H1, H2_BLOCKED, H3_PATH])
CHANGED = hypotheses_answer([dict(H1, state="symptom"), dict(H2_BLOCKED, state="cause", **{"for": [1]}), H3_PATH], main="h2",
                            lead=NEW_TEXT)
COUNTER_KEPT = {"asked": True, "called_for": "both", "calls": [1, 0], "verdict": "refuted", "kept_main": "draft",
                "main_changed": False}
SEEN_COUNTERS: dict = {}


@pytest.mark.asyncio
@pytest.mark.parametrize("loop", ["api", "subscription"])
@pytest.mark.parametrize("path", ["false", "true"])
async def test_with_the_second_check_a_service_closed_by_call_0_is_not_open_and_the_first_draft_stands_with_its_path_count(
        monkeypatch, path, loop):
    from app.services.ai import tool_turn

    async def answer_once(service, messages, **kw):
        return '{"verdict": "refuted", "call": 1}', ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    env = {SWITCH: path, COUNTER: "true"}
    if loop == "api":
        replies = api_replies(("", [DESCRIBE]), (OPEN, []), (OPEN, []), *[(CHANGED, [])] * 3)
        turn = await chat(monkeypatch, provider="anthropic", replies=replies, answer_of=answers_with_an_environment, env=env)
        assert len(turn.sent) == 4
    else:
        cc = ClaudeCode([("", [DESCRIBE]), (OPEN, [])], [(OPEN, [])], *[[(CHANGED, [])]] * 3)
        turn = await chat(monkeypatch, cc=cc, answer_of=answers_with_an_environment, env=env)
        assert len(cc.requests) == 3
    row = kept(turn)
    assert FIRST_DRAFT in row["content"] and NEW_TEXT not in row["content"]
    assert NEW_TEXT not in json.dumps(turn.events)
    counter = row["usage"]["cause_counter"]
    assert {k: counter.get(k) for k in COUNTER_KEPT} == COUNTER_KEPT
    assert "draft" not in counter
    shown = {k: v for k, v in counter.items() if k not in ("tokens", "prompt_chars")}
    assert SEEN_COUNTERS.setdefault(loop, shown) == shown  # the same with the path on and off
    ledger = row["usage"]["cause_ledger"]
    if path == "true":
        assert ledger["path"] == {"service_hypotheses": 1, "closed_by_brief": 1}
    else:
        assert "path" not in ledger


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["false", "true"])
async def test_a_service_closed_by_call_0_does_not_make_the_second_check_ask_for_an_open_hypothesis(monkeypatch, path):
    from app.services.ai import tool_turn

    async def answer_once(service, messages, **kw):
        return '{"verdict": "supported"}', ""

    monkeypatch.setattr(tool_turn, "answer_once", answer_once)
    replies = api_replies(("", [DESCRIBE]), *[(SETTLED, [])] * 4)
    turn = await chat(monkeypatch, provider="anthropic", replies=replies, answer_of=answers_with_an_environment,
                      env={SWITCH: path, COUNTER: "true"})
    assert kept(turn)["usage"]["cause_counter"].get("called_for") == "checks"


YAML_SPEC = ("spec:\n  template:\n    spec:\n      containers:\n      - name: app\n        env:\n"
             "        - name: INDEX_URL\n          value: http://archive-indexer.archive:8080/q\n")


LEAKING_SPECS = [
    ("k8s_describe_resource", DESCRIBE_TEXT),
    ("k8s_get_resource_yaml", YAML_SPEC),
    ("k8s_get_resource_yaml", json.dumps({"env": [{"name": "INDEX_URL", "value": "http://archive-indexer.archive:8080/q"}]})),
    ("k8s_describe_resource", "Environment:\n  INDEX_URL:  {\n  \"url\": \"http://archive-indexer.archive:8080/q\"\n}\n"),
    ("k8s_describe_resource", "Environment:\n  spring.datasource.url:  http://archive-indexer.archive:8080/q\n"
                              "  MY-VAR:  http://archive-indexer.archive:8080/q\n"),
    ("k8s_get_resource_yaml", "env:\n- name: INDEX_URL\n  value: |\n    http://archive-indexer.archive:8080/q\n"),
    ("k8s_get_resource_yaml", "env:\n- value: http://archive-indexer.archive:8080/q\n  name: INDEX_URL\n"),
    ("k8s_get_resource_yaml", json.dumps({"yaml": YAML_SPEC})),
]
ISSUES_TEXT = "issue: ordering-api pods not ready\n"


def counter_input(monkeypatch, path, tool, text):
    from app.services.ai import cause_counter, cause_mode

    monkeypatch.setenv(SWITCH, path)
    turn = cause_mode.Turn(offered=frozenset({"k8s_describe_resource", "k8s_get_pod_logs"}), ledger=True, counter=True)
    turn.brief = {"given": True}
    turn.brief_read("issues", {}, ok=True, text=ISSUES_TEXT)
    turn.brief_read(tool, {"resource_type": "deployment", "resource_name": "ordering-api", "namespace": "ordering"},
                    ok=True, text=text)
    turn.called("k8s_describe_resource", {"resource_type": "configmap", "resource_name": "ordering-settings",
                                          "namespace": "ordering"}, ok=True, step=1, text='{"kind": "configmap"}')
    got = turn._read_ledger(OPEN)
    main = next(h for h in got.hypotheses if h["id"] == "h1")
    messages, numbers, _known = cause_counter.build(turn, got, main)
    return messages[-1]["content"], numbers, cause_counter._names([main, *[h for h in got.hypotheses if h is not main]])


@pytest.mark.parametrize("spec", LEAKING_SPECS)
def test_with_the_path_on_the_second_checks_input_has_no_spec_read_of_call_0_so_no_environment_value(monkeypatch, spec):
    tool, text = spec
    user, _numbers, _names = counter_input(monkeypatch, "true", tool, text)
    assert "ordering-api pods not ready" in user  # the brief's issues read stays
    for value in ("INDEX_URL", "archive-indexer.archive", ":8080/q", "MY-VAR", "spring.datasource"):
        assert value not in user


@pytest.mark.parametrize("spec", LEAKING_SPECS)
def test_with_the_path_off_the_second_checks_input_is_what_it_was_before(monkeypatch, spec):
    from app.services.ai import cause_counter

    tool, text = spec
    user, numbers, names = counter_input(monkeypatch, "false", tool, text)
    assert 0 in numbers
    expected = cause_counter.part("\n".join([ISSUES_TEXT, text]), names)
    assert "\n".join("| " + line for line in expected.splitlines()) in user
