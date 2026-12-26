"""ai.causeMode's brief and NetworkPolicies: an empty list says no policy selects the pods, so it is given only when
the resource graph had its NetworkPolicies to say it with."""
from types import SimpleNamespace

import pytest

from app.services.ai import cause_brief

POD = "Pod/shop/web-1"
POLICY = "NetworkPolicy/shop/default-deny"


def graph(*, policy=False, **extra):
    nodes = [{"id": POD, "kind": "Pod", "namespace": "shop", "name": "web-1"},
             {"id": POLICY, "kind": "NetworkPolicy", "namespace": "shop", "name": "default-deny"}]
    edges = [{"source": POLICY, "target": POD, "type": "network_policy"}] if policy else []
    return cause_brief.Graph({"nodes": nodes, "edges": edges, **extra})


@pytest.mark.parametrize("extra", [{"forbidden_kinds": ["NetworkPolicy"]}, {"forbidden_kinds": ["NetworkPolicy (shop)"]},
                                   {"truncated": True}])
def test_policies_the_graph_did_not_have_are_not_none(extra):
    assert cause_brief._policies(graph(**extra), [POD]) == "not read"


def test_none_and_some():
    assert cause_brief._policies(graph(), [POD]) == []
    assert cause_brief._policies(graph(forbidden_kinds=["Secret"]), [POD]) == []
    assert cause_brief._policies(graph(policy=True), [POD]) == ["default-deny"]
    assert cause_brief._policies(graph(policy=True, truncated=True), [POD]) == \
        ["default-deny", "the graph was cut: there may be more"]


def test_the_candidates_context_says_not_read():
    c = SimpleNamespace(key=("Deployment", "shop", "web"), graph_read=True)
    assert cause_brief._context(graph(forbidden_kinds=["NetworkPolicy"]), c, [POD], [], [])["network_policies"] == "not read"


@pytest.mark.parametrize("kind", ["Deployment", "Service"])
def test_a_cut_graph_without_the_selecting_edges_does_not_say_none(kind):
    c = SimpleNamespace(key=(kind, "shop", "web"), graph_read=True)
    out = cause_brief._context(graph(truncated=True), c, [POD] if kind == "Deployment" else [], [], [])
    assert out["services"] == "not read" if kind == "Deployment" else out["selects_pods"] == "not read"
    whole = cause_brief._context(graph(), c, [POD] if kind == "Deployment" else [], [], [])
    assert "services" not in whole and whole.get("selects_pods", 0) == 0


def test_counted():
    assert cause_brief._counted(graph(truncated=True), []) == "not read"
    assert cause_brief._counted(graph(truncated=True), 0) == "not read"
    assert cause_brief._counted(graph(truncated=True), 2) == 2
    assert cause_brief._counted(graph(), []) == []


@pytest.mark.parametrize("edge", ["mounts", "network_policy"])
def test_a_cut_graph_with_later_edges_left_has_whole_selects(edge):
    cut = cause_brief.Graph({"nodes": [], "edges": [{"source": "a", "target": "b", "type": edge}], "truncated": True})
    assert cause_brief._counted(cut, 0) == 0
    c = SimpleNamespace(key=("Service", "shop", "web"), graph_read=True)
    assert cause_brief._context(cut, c, [], [], [])["selects_pods"] == 0


def test_a_cut_graph_without_the_pods_mounts_says_not_read():
    c = SimpleNamespace(key=("Deployment", "shop", "web"), graph_read=True)
    out = cause_brief._context(graph(truncated=True), c, [POD], [], [])
    assert [out[k] for k in ("config_maps", "secrets", "claims")] == ["not read"] * 3
    assert "config_maps" not in cause_brief._context(graph(), c, [POD], [], [])
    c = SimpleNamespace(key=("ConfigMap", "shop", "web"), graph_read=True)
    assert cause_brief._context(graph(truncated=True), c, [], [], [])["used_by"] == "not read"


# --- what was cut is counted, what was not read is not "none" -------------------------------------------------------


def _many(kind: str, n: int, edge: str, *, to_pod: bool = False) -> tuple[list, list]:
    nodes = [{"id": f"{kind}/shop/o-{i}", "kind": kind, "namespace": "shop", "name": f"o-{i}"} for i in range(n)]
    edges = [{"source": x["id"] if to_pod else POD, "target": POD if to_pod else x["id"], "type": edge} for x in nodes]
    return nodes, edges


def test_a_cut_list_says_how_many_more_there_are():
    services, selects = _many("Service", 7, "selects", to_pod=True)
    maps, mounts = _many("ConfigMap", 6, "mounts")
    policies, applies = _many("NetworkPolicy", 8, "network_policy", to_pod=True)
    data = {"nodes": [{"id": POD, "kind": "Pod", "namespace": "shop", "name": "web-1"}, *services, *maps, *policies],
            "edges": [*selects, *mounts, *applies]}
    c = cause_brief.Candidate(None)
    c.entry = type("E", (), {"key": ("Pod", "shop", "web-1")})()
    out = cause_brief._context(cause_brief.Graph(data), c, [POD], [], [f"n-{i}" for i in range(4)])
    assert out["services"][-1] == "and 2 more" and len(out["services"]) == cause_brief.NAMES_PER_LIST + 1
    assert out["config_maps"][-1] == "and 1 more"
    assert out["network_policies"][-1] == "and 3 more"
    assert out["nodes"] == ["n-0", "n-1", "n-2", "and 1 more"]


def test_a_list_that_fits_says_nothing_more():
    services, selects = _many("Service", cause_brief.NAMES_PER_LIST, "selects", to_pod=True)
    data = {"nodes": [{"id": POD, "kind": "Pod", "namespace": "shop", "name": "web-1"}, *services], "edges": selects}
    c = cause_brief.Candidate(None)
    c.entry = type("E", (), {"key": ("Pod", "shop", "web-1")})()
    out = cause_brief._context(cause_brief.Graph(data), c, [POD], [], ["n-0", "n-1", "n-2"])
    assert len(out["services"]) == cause_brief.NAMES_PER_LIST and out["nodes"] == ["n-0", "n-1", "n-2"]


@pytest.mark.parametrize("more, said", [
    ({"truncated": True}, "not read"),
    ({"forbidden_kinds": ["Service (forbidden)"]}, "not read"),
    ({}, "no such Service"),
])
def test_a_webhooks_service_that_the_graph_does_not_hold_is_not_called_absent_from_a_partial_graph(more, said):
    entry = cause_brief.Entry({"id": "Deployment/shop/web", "kind": "Deployment", "namespace": "shop", "name": "web",
                               "why": "admission",
                               "message": 'failed calling webhook: Post "https://hook.guard.svc:443/x": no endpoints'}, 0, True)
    c = cause_brief.Candidate(entry)
    cause_brief.relate(c, lambda ns: graph(**more))
    assert c.context["admission_backend"]["selects_pods"] == said
