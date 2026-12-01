"""The incident brief on synthetic cluster states (tests/cause_brief_fixtures.py), no model: whether the object at fault
and the change that made it are in the brief, within the result's length, and whether an unrelated change is ever linked
to a candidate. UPDATE_CAUSE_BRIEF_TABLE=<path> writes the table of every state; UPDATE_CAUSE_BRIEF_VIEW_TABLE=<path> the
cells of its changes-view-off columns as the chat reads them with ai.causeMode, with and without ai.timelineChangesMore."""
import json
import os

import pytest

from app.services.ai import cause_brief
from tests import cause_brief_fixtures as fx

TOOLS = ["issues", "timeline", "resource_graph"]
CLUSTER_QUESTION = "What is wrong in the cluster? Find the root cause."


def run(state, switches, question, view, limit=12000, tools=TOOLS, more=True):
    """`more`: whether the changes view has its further sources, or a function of a read's arguments that says it."""
    plan = cause_brief.Plan(question, tools, changes_view=view, now=fx.NOW, clock=lambda: 0.0)
    reads = []
    while (step := plan.next_read()) is not None:
        reads.append(step)
        served = more(step[0], step[1]) if callable(more) else more
        plan.took(step[0], step[1], ok=True, text=fx.answer(state, switches, step[0], step[1], served))
    brief = plan.brief(limit)
    return brief, reads


def named(state):
    return f"why is {state.asks_about} failing?"


def cases():
    for state in fx.states():
        for switches in ("081", "causeDiscovery"):
            for view in (True, False):
                for question in (CLUSTER_QUESTION, named(state)):
                    yield state, switches, view, question


def test_every_brief_fits_its_length_with_or_without_the_json_object_and_links_no_unrelated_change():
    for state, switches, view, question in cases():
        for limit in (12000, 6000):
            issues = switches if limit == 12000 else switches + "@6000"
            brief, reads = run(state, issues, question, view, limit)
            assert brief.text, (state.name, switches, view, question)
            assert len(brief.text) + len('{"tool": "issues", "result": }') <= limit
            doc = json.loads(brief.text)
            m = fx.measure(state, doc)
            assert m["noise_linked"] == [], (state.name, switches, view, question, m)
            assert len(reads) <= cause_brief.MAX_READS
            assert brief.record["chars"] == len(brief.text)


# What the brief must hold in each state, at 12,000 with the changes view on (ai.timelineChanges and
# ai.timelineChangesMore), for the question about the cluster and the one that names what fails.
EXPECT = {
    # state: (object at fault in the first candidate?, decisive change linked for the cluster question, … for the named one)
    "config-key": (True, True, True),
    "selector-typo": (True, True, False),   # a Service write is listed in a named namespace only; 0.8.1's issues has no row for it (the table)
    "node-down": (True, True, True),
    "webhook-down": (True, True, True),
    "pvc-pending": (True, None, None),      # no source sees a StorageClass missing
    "dns-down": (True, True, True),
    "fresh-namespace": (True, True, True),
    "secret-missing": (True, None, None),   # no source sees a Secret deleted
    "env-keys": (True, True, True),
    "resources-lowered": (True, True, True),
    "image-bump": (True, True, True),
    "egress-policy": (True, True, True),    # a NetworkPolicy write is listed in a named namespace only: the follow read
}


@pytest.mark.parametrize("state", [s for s in fx.states() if s.name in EXPECT], ids=lambda s: s.name)
def test_the_object_at_fault_and_its_change_with_the_changes_view(state):
    first, cluster_linked, named_linked = EXPECT[state.name]
    for question, want in ((CLUSTER_QUESTION, cluster_linked), (named(state), named_linked)):
        brief, _ = run(state, "causeDiscovery", question, True)
        m = fx.measure(state, json.loads(brief.text))
        if first:
            assert m["found_rank"] == 1, (question, m)
        if want is True:
            assert m["linked"] is not None and m["linked"]["link"] != "time overlap only", (question, m)
        elif want is False:
            assert m["linked"] is None, (question, m)


def test_a_quiet_cluster_has_no_candidate_and_lists_the_changes_as_time_overlap_only():
    state = next(s for s in fx.states() if s.name == "quiet")
    brief, _ = run(state, "081", CLUSTER_QUESTION, True)
    doc = json.loads(brief.text)
    assert doc["candidates"] == []
    assert doc["note"] == "The issue check found nothing failing in this scope."


def test_the_changed_fields_and_the_unrelated_rollout_beside_it():
    state = next(s for s in fx.states() if s.name == "image-bump")
    brief, _ = run(state, "081", named(state), True)
    doc = json.loads(brief.text)
    first = doc["candidates"][0]
    assert first["id"] == "Deployment/quill/quill-api" and first["why"] == "changed before it started"
    change = first["changes"][0]
    assert change["link"] == "itself" and change["from_start"] == "1m before"
    assert change["fields"] == ["image (api): registry.example.internal/quill-api:2.3.0 → registry.example.internal/quill-api:2.4.0"]
    overlap = {c["object"]: c for c in doc["time_overlap_only"]}
    assert overlap["Deployment/quill/quill-worker"]["link"] == "time overlap only"
    env = next(s for s in fx.states() if s.name == "env-keys")
    doc = json.loads(run(env, "081", CLUSTER_QUESTION, True)[0].text)
    assert doc["candidates"][0]["changes"][0]["fields"] == ["env (api): added DB_ADDR; removed DB_URL"]


def test_without_the_changes_view_rollouts_give_images_and_say_so():
    state = next(s for s in fx.states() if s.name == "image-bump")
    doc = json.loads(run(state, "081", named(state), False)[0].text)
    change = doc["candidates"][0]["changes"][0]
    assert change["what"] == "rollout" and change["link"] == "itself"
    assert change["fields"] == ["image: registry.example.internal/quill-api:2.3.0 → registry.example.internal/quill-api:2.4.0"]
    assert any(n["what"].startswith("changes with their fields") and "ai.timelineChanges" in n["why"] for n in doc["not_read"])
    env = next(s for s in fx.states() if s.name == "env-keys")
    change = json.loads(run(env, "081", named(env), False)[0].text)["candidates"][0]["changes"][0]
    assert change["fields"] == ["pod template, not the image"]


def test_the_entity_context_of_a_candidate():
    state = next(s for s in fx.states() if s.name == "egress-policy")
    doc = json.loads(run(state, "081", named(state), True)[0].text)
    first = doc["candidates"][0]
    assert first["id"] == "Deployment/relay/relay-api"
    ctx = first["context"]
    assert ctx["owner"] == "Deployment/relay/relay-api"
    assert ctx["services"] == ["relay-api"] and ctx["network_policies"] == ["relay-egress-lock"]
    assert ctx["config_maps"] == ["relay-api-config"] and ctx["nodes"] == ["worker-1"]
    assert first["changes"][0] == {"when": "2026-11-30T11:46:00Z", "object": "NetworkPolicy/relay/relay-egress-lock",
                                   "what": "created", "by": "kubectl-client-side-apply", "link": "policy",
                                   "from_start": "1m before"}
    assert first["warnings"][0]["reason"] == "Ready 0/1"


def test_a_webhooks_backend_is_followed_to_its_namespace():
    state = next(s for s in fx.states() if s.name == "webhook-down")
    brief, reads = run(state, "081", CLUSTER_QUESTION, True)
    since = reads[1][1]["since_time"]
    assert reads == [("issues", {}), ("timeline", {"view": "changes", "since_time": since}),
                     ("timeline", {"event_type": "Warning", "since_time": since}),
                     ("timeline", {"namespace": "security", "view": "changes", "since_time": since}),
                     ("resource_graph", {"namespace": "parcels"}), ("resource_graph", {"namespace": "security"}),
                     ("resource_graph", {"namespace": "remittance"})]
    doc = json.loads(brief.text)
    # the third candidate's namespace is past the three graphs; the symptoms' namespaces are not said
    assert doc["not_read"] == [{"what": "the objects around the candidates of namespace rosters",
                                "why": "the brief reads the objects of 3 namespaces at most"}]
    first = doc["candidates"][0]
    change = first["changes"][0]
    assert change["object"] == "Deployment/security/policy-guard" and change["link"] == "backend" and change["what"] == "scaled"
    assert first["context"]["admission_backend"] == {"service": "security/policy-guard", "selects_pods": 0,
                                                     "workload": "Deployment/security/policy-guard, 0 pods"}
    # without the changes view the backend is still named, with its pods
    first = json.loads(run(state, "081", CLUSTER_QUESTION, False)[0].text)["candidates"][0]
    assert first["context"]["admission_backend"]["service"] == "security/policy-guard"


def issues_alone(state, switches) -> str:
    """Where a first issues call of the mode names the object at fault, as W4 measured it: among its first three entries."""
    entries = [e for section in ("candidates", "symptoms") for e in state.issues[switches].get(section) or []]
    for n, e in enumerate(entries[:3], 1):
        if fx.measure(state, {"candidates": [{**e, "rank": n}]})["found_rank"]:
            return f"#{n}"
    return "no"


def table() -> str:
    rows = []
    totals = {}
    small = [0, 0, 0, 0]
    alone = {"081": 0, "causeDiscovery": 0}
    for state in fx.states():
        if state.name == "quiet":
            continue
        line = [state.title, "`" + "/".join(p for p in state.fault if p) + "`",
                "`" + state.decisive[3] + "`" if state.decisive else "none a source sees"]
        for switches in ("081", "causeDiscovery"):
            got = issues_alone(state, switches)
            alone[switches] += got != "no"
            line.append(got)
        brief, _ = run(state, "081@6000", CLUSTER_QUESTION, True, 6000)
        m = fx.measure(state, json.loads(brief.text))
        small[0] += m["found_rank"] is not None and m["found_rank"] <= cause_brief.K
        small[1] += 1
        if state.decisive:
            small[2] += m["linked"] is not None
            small[3] += 1
        for switches in ("081", "causeDiscovery"):
            for view in (True, False):
                for question in (CLUSTER_QUESTION, named(state)):
                    brief, _ = run(state, switches, question, view)
                    m = fx.measure(state, json.loads(brief.text))
                    got = f"#{m['found_rank']}" if m["found_rank"] else "no"
                    if state.decisive:
                        got += " / " + (f"{m['linked']['link']}" if m["linked"] else "no")
                    key = (switches, view, question == CLUSTER_QUESTION)
                    t = totals.setdefault(key, [0, 0, 0, 0])
                    t[0] += m["found_rank"] is not None and m["found_rank"] <= cause_brief.K
                    t[1] += 1
                    if state.decisive:
                        t[2] += m["linked"] is not None
                        t[3] += 1
                    line.append(got)
        rows.append(line)
    head = ["state", "object at fault", "decisive change", "issues alone, 0.8.1 defaults", "issues alone, causeDiscovery"]
    for switches in ("0.8.1 defaults", "causeDiscovery"):
        for view in ("changes view on", "off"):
            for q in ("cluster", "named"):
                head.append(f"{switches}, {view}, {q}")
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(r) + " |" for r in rows]
    n = len(rows)
    total = ["**object in the first 3 / decisive change linked**", "", "", f"**{alone['081']}/{n} · 0/10**",
             f"**{alone['causeDiscovery']}/{n} · 0/10**"]
    for switches in ("081", "causeDiscovery"):
        for view in (True, False):
            for cluster in (True, False):
                t = totals[(switches, view, cluster)]
                total.append(f"**{t[0]}/{t[1]} · {t[2]}/{t[3]}**")
    out.append("| " + " | ".join(total) + " |")
    out.append("")
    out.append(f"At 6,000 characters (0.8.1 defaults' issues answer cut to 6,000, the changes view on, the cluster question): "
               f"object in the first 3 **{small[0]}/{small[1]}**, decisive change linked **{small[2]}/{small[3]}**.")
    return "\n".join(out) + "\n"


def test_the_table():
    text = table()
    if path := os.environ.get("UPDATE_CAUSE_BRIEF_TABLE"):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
    assert "**" in text


# ai.timelineChanges off (the chart's default) with ai.causeMode on: the brief reads the changes view all the same
# (tools.brief_changes_view_on), so its briefs are those of the view on; and its reads of a named namespace ask for the
# view's further sources (tools.brief_more_on, k8s-service's with_more), so with ai.timelineChangesMore off too.
def chart_view(monkeypatch, timeline_changes):
    from app.services.ai import tools as catalog

    monkeypatch.setenv("AI_TIMELINE_CHANGES", timeline_changes)
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    return catalog.brief_changes_view_on()


def test_with_the_changes_view_off_the_mode_gives_the_brief_of_the_view_on(monkeypatch):
    assert chart_view(monkeypatch, "false") is True
    for state, switches, view, question in cases():
        if view:
            assert run(state, switches, question, chart_view(monkeypatch, "false"))[0].text == \
                run(state, switches, question, True)[0].text, (state.name, switches, question)


def test_with_the_further_sources_off_the_briefs_reads_ask_for_them_and_give_the_brief_of_them_on(monkeypatch):
    view = chart_view(monkeypatch, "false")
    asked = dispatched_more(monkeypatch, False)
    for state, switches, view_on, question in cases():
        if view_on:
            assert run(state, switches, question, view, more=asked)[0].text == \
                run(state, switches, question, view, more=True)[0].text, (state.name, switches, question)
    # the reads that ask: the changes view of a named namespace, not every namespace's, not the events view
    assert asked("timeline", {"namespace": "relay", "view": "changes", "since_time": "2026-11-30T11:00:00Z"}) is True
    assert asked("timeline", {"view": "changes", "since_time": "2026-11-30T11:00:00Z"}) is False
    assert asked("timeline", {"namespace": "relay", "event_type": "Warning"}) is False
    monkeypatch.setenv("AI_CAUSE_MODE", "false")
    assert asked("timeline", {"namespace": "relay", "view": "changes"}) is False


def dispatched_more(monkeypatch, more_switch):
    """What k8s-service serves a read of the brief: the further sources with ai.timelineChangesMore, or when the read
    reaches tool-server asking for them through the chat's real dispatch (tool_dispatch.execute_function_with_context,
    inside tools.brief_reads as streaming._incident_brief makes it), tool-server stood in."""
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock

    from app.services.ai import tools as catalog
    from app.services.ai.tool_dispatch import execute_function_with_context

    def served(tool, args):
        monkeypatch.setenv("AI_TIMELINE_CHANGES_MORE", "true" if more_switch else "false")
        if tool != "timeline":
            return more_switch
        service = SimpleNamespace(user_role="admin", _is_tool_allowed=MagicMock(return_value=True),
                                  _call_tool_server=AsyncMock(return_value='{"ok": true}'), k8s_service=MagicMock())

        async def read():
            with catalog.brief_reads():
                await execute_function_with_context(service, tool, dict(args), SimpleNamespace(session_id="s1", state={}, cache={}))

        asyncio.run(read())
        return more_switch or service._call_tool_server.await_args.args[1].get("more") is True

    return served


# The view table's columns: ai.timelineChangesMore on; off, as the chart's default, the brief asking (tools.brief_more_on);
# off and not asked, as the brief read before it asked.
MORE_COLUMNS = (("more on", True), ("more off", False), ("more off, not asked", None))


def view_table(monkeypatch) -> str:
    """The cells of the table's "off" columns, read as the chat now reads them (ai.timelineChanges off, ai.causeMode on),
    with ai.timelineChangesMore on as the fixtures' named-namespace reads have it, off as the chart's default, and off
    with reads that do not ask for the further sources."""
    head = ["state", "decisive change"]
    for more, _ in MORE_COLUMNS:
        for switches in ("0.8.1 defaults", "causeDiscovery"):
            for q in ("cluster", "named"):
                head.append(f"{switches}, {q}, {more}")
    rows, totals = [], {}
    view = chart_view(monkeypatch, "false")
    served = {name: dispatched_more(monkeypatch, switch) if switch is not None else False for name, switch in MORE_COLUMNS}
    for state in fx.states():
        if state.name == "quiet":
            continue
        line = [state.title, "`" + state.decisive[3] + "`" if state.decisive else "none a source sees"]
        for more, _ in MORE_COLUMNS:
            for switches in ("081", "causeDiscovery"):
                for question in (CLUSTER_QUESTION, named(state)):
                    m = fx.measure(state, json.loads(run(state, switches, question, view, more=served[more])[0].text))
                    got = f"#{m['found_rank']}" if m["found_rank"] else "no"
                    t = totals.setdefault((more, switches, question == CLUSTER_QUESTION), [0, 0, 0, 0])
                    t[0] += m["found_rank"] is not None and m["found_rank"] <= cause_brief.K
                    t[1] += 1
                    if state.decisive:
                        got += " / " + (m["linked"]["link"] if m["linked"] else "no")
                        t[2] += m["linked"] is not None
                        t[3] += 1
                    line.append(got)
        rows.append(line)
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)] + ["| " + " | ".join(r) + " |" for r in rows]
    total = ["**object in the first 3 / decisive change linked**", ""]
    for more, _ in MORE_COLUMNS:
        for switches in ("081", "causeDiscovery"):
            for cluster in (True, False):
                t = totals[(more, switches, cluster)]
                total.append(f"**{t[0]}/{t[1]} · {t[2]}/{t[3]}**")
    out.append("| " + " | ".join(total) + " |")
    return "\n".join(out) + "\n"


def test_the_view_table(monkeypatch):
    text = view_table(monkeypatch)
    if path := os.environ.get("UPDATE_CAUSE_BRIEF_VIEW_TABLE"):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
    assert "**" in text
