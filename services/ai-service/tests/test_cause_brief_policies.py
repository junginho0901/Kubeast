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
