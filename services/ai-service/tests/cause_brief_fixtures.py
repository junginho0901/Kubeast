"""Synthetic cluster states for the incident brief (app/services/ai/cause_brief.py), with no model and no cluster.

The issues answers of the eight states of the mode's issues shape are tool-server's own (fixtures/cause_brief_issues.json,
written by issues_shape.go's fixture test); five more states are built here in the same shape: a pod template's env
keys changed, its resources lowered, its image bumped beside an unrelated rollout of the same namespace, an egress
NetworkPolicy created, and a cluster with nothing failing. The other answers — the timeline's changes view, the events
view, the resource graph — are made from each state's objects as k8s-service and tool-server give them: the changes
view's sources (rollouts with their fields, ConfigMap and Secret writes, node conditions; NetworkPolicy and Service
writes and replica counts in a named namespace only), the Warning events of the failing objects, and a graph of the
workloads, their ReplicaSets and pods, the Services that select them and the ConfigMaps they mount.

Every state has the same unrelated changes in the window (a rollout of a healthy workload, a ConfigMap written, an HPA
scale) that the brief must list as time overlap only, never as a candidate's change.
"""
from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

NOW = datetime(2026, 11, 30, 12, 0, 0)
ISSUES = json.loads((Path(__file__).parent / "fixtures" / "cause_brief_issues.json").read_text())["answers"]

NOISE_CHANGES = [
    {"when": "2026-11-30T11:41:00Z", "kind": "Deployment", "namespace": "tills", "name": "tills-batch", "what": "rollout",
     "to": 12, "changed": [{"field": "image", "container": "batch", "from": "registry.example.internal/tills-batch:5.1",
                            "to": "registry.example.internal/tills-batch:5.2"}]},
    {"when": "2026-11-30T11:40:00Z", "kind": "ConfigMap", "namespace": "mailer", "name": "mailer-templates",
     "what": "written", "by": "kubectl-edit"},
    {"when": "2026-11-30T11:43:00Z", "kind": "HorizontalPodAutoscaler", "namespace": "gallery", "name": "gallery-api",
     "what": "scaled", "to": 4},
]
NOISE_KEYS = {("Deployment", "tills", "tills-batch"), ("ConfigMap", "mailer", "mailer-templates"),
              ("HorizontalPodAutoscaler", "gallery", "gallery-api")}


@dataclass
class State:
    name: str
    title: str
    fault: tuple                         # (kind, namespace, name) of the object at fault
    decisive: Optional[tuple] = None     # (kind, namespace, name, what) of the change that made it, None: no source sees it
    asks_about: str = ""                 # the workload a user sees failing, for the question that names it
    changes: list = field(default_factory=list)       # in the changes view's form; "more": True for a named namespace's
    rollouts: list = field(default_factory=list)      # the events view's rollout_history rows
    extra_nodes: list = field(default_factory=list)   # graph nodes beyond the issue entries' workloads
    extra_edges: list = field(default_factory=list)
    no_service: set = field(default_factory=set)      # workloads with no Service of their own
    selects_none: set = field(default_factory=set)    # Services (namespace, name) whose selector matches no pod
    issues: dict = field(default_factory=dict)        # switches → issues answer, for the built states
    starts: dict = field(default_factory=dict)        # entry id → when it began (the events' first_seen)


def _w4(name: str) -> dict:
    return {"081": ISSUES[f"{name}-081-after-12000"], "causeDiscovery": ISSUES[f"{name}-causeDiscovery-after-12000"],
            "081@6000": ISSUES[f"{name}-081-after-6000"], "causeDiscovery@6000": ISSUES[f"{name}-causeDiscovery-after-6000"]}


def _starts(issues: dict) -> dict:
    out = {}
    for section in ("candidates", "symptoms"):
        for e in issues.get(section) or []:
            first = (e.get("timing") or {}).get("first")
            if first:
                out[e["id"]] = first
    return out


def _built(base: str, entry: dict, start: str) -> dict:
    """A shaped issues answer of the noise of a W4 state with `entry` first among the symptoms, for both switch sets."""
    out = {}
    for switches in ("081", "causeDiscovery"):
        answer = copy.deepcopy(ISSUES[f"{base}-{switches}-after-12000"])
        answer["candidates"] = []
        answer["symptoms"] = [s for s in answer["symptoms"] if s["namespace"] != "ordering"]
        e = copy.deepcopy(entry)
        if switches == "causeDiscovery":
            e["timing"] = {"first": start, "still": "yes"}
        answer["symptoms"].insert(0, e)
        answer["summary"]["follow"] = f"0 root-cause candidates, then {len(answer['symptoms'])} symptom entries"
        out[switches] = answer
        out[switches + "@6000"] = answer
    return out


def _quiet() -> dict:
    answer = {"summary": {"by_kind": {}, "by_severity": {}, "follow": "nothing failing", "namespace": "all namespaces",
                          "namespaces": {}, "rows": 0, "window_minutes": 60},
              "candidates": [], "symptoms": [], "other": [], "generated_at": "2026-11-30T12:00:00Z",
              "hint": "Nothing is failing in the namespaces read."}
    return {k: answer for k in ("081", "causeDiscovery", "081@6000", "causeDiscovery@6000")}


def states() -> list[State]:
    out = [
        State("config-key", "a key removed from a ConfigMap", ("ConfigMap", "ordering", "ordering-settings"),
              ("ConfigMap", "ordering", "ordering-settings", "written"), "ordering-api",
              changes=[{"when": "2026-11-30T11:41:00Z", "kind": "ConfigMap", "namespace": "ordering", "name": "ordering-settings",
                        "what": "written", "by": "kubectl-edit"}],
              extra_nodes=[("ConfigMap", "ordering", "ordering-settings")],
              extra_edges=[("mounts", ("Deployment", "ordering", "ordering-api"), ("ConfigMap", "ordering", "ordering-settings"))]),
        State("selector-typo", "a Service whose selector matches no pod", ("Service", "listings", "lookup-index"),
              ("Service", "listings", "lookup-index", "written"), "portal",
              changes=[{"when": "2026-11-30T11:34:00Z", "kind": "Service", "namespace": "listings", "name": "lookup-index",
                        "what": "written", "by": "kubectl-client-side-apply",
                        "note": "its manager sets selector, ports; what it changed is not kept", "more": True}],
              extra_nodes=[("Deployment", "listings", "lookup-index-api"), ("Service", "listings", "lookup-index")],
              selects_none={("listings", "lookup-index")}),
        State("node-down", "a node that stopped reporting", ("Node", "", "worker-3"),
              ("Node", "", "worker-3", "condition Ready"), "basket-api",
              changes=[{"when": "2026-11-30T11:38:00Z", "kind": "Node", "name": "worker-3", "what": "condition Ready",
                        "from": "True", "to": "Unknown", "reason": "NodeStatusUnknown"}]),
        State("webhook-down", "a validating webhook whose backend is down", ("Deployment", "security", "policy-guard"),
              ("Deployment", "security", "policy-guard", "scaled"), "parcels-api",
              changes=[{"when": "2026-11-30T11:46:00Z", "kind": "Deployment", "namespace": "security", "name": "policy-guard",
                        "what": "scaled", "to": 0, "by": "kubectl", "more": True}],
              extra_nodes=[("Deployment", "security", "policy-guard"), ("Service", "security", "policy-guard")],
              selects_none={("security", "policy-guard")}),
        State("pvc-pending", "a claim whose StorageClass does not exist", ("PersistentVolumeClaim", "data", "pg-data"),
              None, "api",
              changes=[{"when": "2026-11-30T11:43:00Z", "kind": "StatefulSet", "namespace": "data", "name": "pg",
                        "what": "rollout", "to": 1, "note": "no earlier revision is kept"}],
              extra_nodes=[("PersistentVolumeClaim", "data", "pg-data")],
              extra_edges=[("mounts", ("StatefulSet", "data", "pg"), ("PersistentVolumeClaim", "data", "pg-data"))]),
        State("dns-down", "the cluster DNS crashing", ("ConfigMap", "kube-system", "coredns"),
              ("ConfigMap", "kube-system", "coredns", "written"), "invoicing-api",
              changes=[{"when": "2026-11-30T11:48:00Z", "kind": "ConfigMap", "namespace": "kube-system", "name": "coredns",
                        "what": "written", "by": "kubectl-edit"}],
              extra_nodes=[("ConfigMap", "kube-system", "coredns")],
              extra_edges=[("mounts", ("Deployment", "kube-system", "coredns"), ("ConfigMap", "kube-system", "coredns"))]),
        State("fresh-namespace", "a namespace deployed minutes ago, one image tag wrong", ("Deployment", "ledger", "ledger-worker"),
              ("Deployment", "ledger", "ledger-worker", "rollout"), "ledger-api",
              changes=[{"when": "2026-11-30T11:54:00Z", "kind": "Deployment", "namespace": "ledger", "name": name,
                        "what": "rollout", "to": 1, "note": "no earlier revision is kept"}
                       for name in ("ledger-worker", "ledger-api", "ledger-web")],
              rollouts=[{"kind": "Deployment", "namespace": "ledger", "name": "ledger-worker", "revision": 1,
                         "created_at": "2026-11-30T11:54:00Z",
                         "images": ["registry.example.internal/ledger-worker:v1.4.0-rc"]}]),
        State("secret-missing", "a Secret a gateway mounts that is gone", ("Secret", "edge", "gateway-tls"), None, "gateway"),
        # built in the same shape
        State("env-keys", "a pod template's env keys changed", ("Deployment", "billing", "billing-api"),
              ("Deployment", "billing", "billing-api", "rollout"), "billing-api",
              changes=[{"when": "2026-11-30T11:49:00Z", "kind": "Deployment", "namespace": "billing", "name": "billing-api",
                        "what": "rollout", "to": 7, "by": "kubectl-client-side-apply",
                        "changed": [{"field": "env", "container": "api", "keys_added": ["DB_ADDR"], "keys_removed": ["DB_URL"]}]}],
              rollouts=[{"kind": "Deployment", "namespace": "billing", "name": "billing-api", "revision": r, "created_at": t,
                         "images": ["registry.example.internal/billing-api:3.2.0"]}
                        for r, t in ((6, "2026-11-30T09:10:00Z"), (7, "2026-11-30T11:49:00Z"))],
              issues=_built("config-key", {
                  "events": 41, "id": "Deployment/billing/billing-api", "kind": "Deployment", "last_seen": "2026-11-30T11:59:00Z",
                  "message": "BackOff: Back-off restarting failed container api in pod billing-api-58c7d9f6b-k2x9q_billing",
                  "name": "billing-api", "namespace": "billing", "other_message": "available 0/2",
                  "pod_names": ["billing-api-58c7d9f6b-k2x9q", "billing-api-58c7d9f6b-m4t7w"], "pods": 2,
                  "reasons": {"CrashLoopBackOff": 2, "Unavailable": 1}, "restarts": 14, "rows": 3, "severity": "critical"},
                  "2026-11-30T11:50:00Z")),
        State("resources-lowered", "a container's memory limit lowered", ("Deployment", "atlas", "atlas-indexer"),
              ("Deployment", "atlas", "atlas-indexer", "rollout"), "atlas-indexer",
              changes=[{"when": "2026-11-30T11:44:00Z", "kind": "Deployment", "namespace": "atlas", "name": "atlas-indexer",
                        "what": "rollout", "to": 3, "by": "helm",
                        "changed": [{"field": "resources", "container": "indexer"}]}],
              rollouts=[{"kind": "Deployment", "namespace": "atlas", "name": "atlas-indexer", "revision": r, "created_at": t,
                         "images": ["registry.example.internal/atlas-indexer:1.9.4"]}
                        for r, t in ((2, "2026-11-29T16:00:00Z"), (3, "2026-11-30T11:44:00Z"))],
              issues=_built("config-key", {
                  "id": "Deployment/atlas/atlas-indexer", "kind": "Deployment", "message": "available 1/3",
                  "name": "atlas-indexer", "namespace": "atlas",
                  "pod_names": ["atlas-indexer-6f9d8c7b5-a1b2c", "atlas-indexer-6f9d8c7b5-d3e4f"], "pods": 2,
                  "reasons": {"Restarted: OOMKilled": 2, "Unavailable": 1}, "restarts": 9, "rows": 3, "severity": "warning"},
                  "2026-11-30T11:46:00Z")),
        State("image-bump", "an image bumped beside an unrelated rollout", ("Deployment", "quill", "quill-api"),
              ("Deployment", "quill", "quill-api", "rollout"), "quill-api",
              changes=[{"when": "2026-11-30T11:51:00Z", "kind": "Deployment", "namespace": "quill", "name": name,
                        "what": "rollout", "to": 18, "by": "argocd-controller",
                        "changed": [{"field": "image", "container": name.split("-")[1],
                                     "from": f"registry.example.internal/{name}:2.3.0",
                                     "to": f"registry.example.internal/{name}:2.4.0"}]}
                       for name in ("quill-api", "quill-worker")],
              rollouts=[{"kind": "Deployment", "namespace": "quill", "name": name, "revision": r, "created_at": t,
                         "images": [f"registry.example.internal/{name}:{v}"]}
                        for name in ("quill-api", "quill-worker")
                        for r, t, v in ((17, "2026-11-28T10:00:00Z", "2.3.0"), (18, "2026-11-30T11:51:00Z", "2.4.0"))],
              extra_nodes=[("Deployment", "quill", "quill-worker")],
              issues=_built("config-key", {
                  "events": 22, "id": "Deployment/quill/quill-api", "kind": "Deployment", "last_seen": "2026-11-30T11:59:00Z",
                  "message": "BackOff: Back-off restarting failed container api in pod quill-api-7d6c5b4a3-p9q8r_quill",
                  "name": "quill-api", "namespace": "quill", "other_message": "available 0/2",
                  "pod_names": ["quill-api-7d6c5b4a3-p9q8r", "quill-api-7d6c5b4a3-s7t6u"], "pods": 2,
                  "reasons": {"CrashLoopBackOff": 2, "Unavailable": 1}, "restarts": 8, "rows": 3, "severity": "critical"},
                  "2026-11-30T11:52:00Z")),
        State("egress-policy", "an egress NetworkPolicy created over a workload", ("NetworkPolicy", "relay", "relay-egress-lock"),
              ("NetworkPolicy", "relay", "relay-egress-lock", "created"), "relay-api",
              changes=[{"when": "2026-11-30T11:46:00Z", "kind": "NetworkPolicy", "namespace": "relay", "name": "relay-egress-lock",
                        "what": "created", "by": "kubectl-client-side-apply", "more": True}],
              extra_nodes=[("NetworkPolicy", "relay", "relay-egress-lock")],
              extra_edges=[("network_policy", ("NetworkPolicy", "relay", "relay-egress-lock"), ("Deployment", "relay", "relay-api"))],
              issues=_built("config-key", {
                  "id": "Deployment/relay/relay-api", "kind": "Deployment", "message": "available 0/2",
                  "name": "relay-api", "namespace": "relay",
                  "pod_names": ["relay-api-5b4c3d2e1-v1w2x", "relay-api-5b4c3d2e1-y3z4a"], "pods": 2,
                  "reasons": {"Ready 0/1": 2, "Unavailable": 1}, "rows": 3, "severity": "warning"},
                  "2026-11-30T11:47:00Z")),
        State("quiet", "nothing failing, unrelated changes only", ("", "", ""), None, "tills-batch", issues=_quiet()),
    ]
    for s in out:
        if not s.issues:
            s.issues = _w4(s.name)
        s.starts = _starts(s.issues["causeDiscovery"])
        for k, v in list(s.starts.items()):
            s.starts[k] = v
        if s.name in ("env-keys", "resources-lowered", "image-bump", "egress-policy"):
            first = s.issues["causeDiscovery"]["symptoms"][0]
            s.starts[first["id"]] = first["timing"]["first"]
    return out


# ---------------------------------------------------------------------------------------------------------------------
# The answers

def _entries(issues: dict) -> list[dict]:
    return [e for section in ("candidates", "symptoms") for e in issues.get(section) or []]


def _pods(e: dict) -> list[str]:
    names = list(e.get("pod_names") or [])
    if not names and e.get("kind") in ("Deployment", "StatefulSet", "DaemonSet"):
        names = [f"{e['name']}-5f6a7b8c9-zz1"]
    return names


def _node_id(kind: str, ns: str, name: str) -> str:
    return f"{kind}/{ns}/{name}" if ns else f"{kind}//{name}"


def graph(state: State, issues: dict, namespace: str) -> dict:
    nodes: dict[str, dict] = {}
    edges: list[dict] = []

    def node(kind, ns, name, **more):
        i = _node_id(kind, ns, name)
        nodes.setdefault(i, {"id": i, "kind": kind, "name": name, "namespace": ns, "status": more.pop("status", "")} | more)
        return i

    workloads = [(e["kind"], e["namespace"], e["name"], _pods(e)) for e in _entries(issues)
                 if e.get("namespace") == namespace and e.get("kind") in ("Deployment", "StatefulSet", "DaemonSet")]
    for kind, ns, name in state.extra_nodes:
        if ns == namespace and kind in ("Deployment", "StatefulSet", "DaemonSet") and not any(w[2] == name for w in workloads):
            workloads.append((kind, ns, name, [] if (ns, name) in state.selects_none or name == "policy-guard"
                              else [f"{name}-4c3b2a1d0-ok1"]))
    for kind, ns, name, pods in workloads:
        w = node(kind, ns, name)
        parent = w
        if kind == "Deployment":
            rs = pods[0].rsplit("-", 1)[0] if pods else f"{name}-4c3b2a1d0"
            parent = node("ReplicaSet", ns, rs)
            edges.append({"source": w, "target": parent, "type": "owns"})
        for p in pods:
            pid = node("Pod", ns, p, status="Running", ready="0/1", nodeName="worker-1")
            edges.append({"source": parent, "target": pid, "type": "owns"})
            cm = node("ConfigMap", ns, f"{name}-config")
            edges.append({"source": pid, "target": cm, "type": "mounts"})
        if name not in state.no_service and (ns, name) not in state.selects_none:
            svc = node("Service", ns, name)
            for p in pods:
                edges.append({"source": svc, "target": _node_id("Pod", ns, p), "type": "selects"})
    for kind, ns, name in state.extra_nodes:
        if ns == namespace and kind not in ("Deployment", "StatefulSet", "DaemonSet"):
            node(kind, ns, name)
    for edge, (sk, sns, sname), (tk, tns, tname) in state.extra_edges:
        if sns != namespace:
            continue
        sources = [_node_id(sk, sns, sname)]
        targets = [_node_id(tk, tns, tname)]
        if tk in ("Deployment", "StatefulSet", "DaemonSet"):
            targets = [e["target"] for e in edges if e["type"] == "owns" and nodes.get(e["target"], {}).get("kind") == "Pod"
                       and e["target"].startswith(f"Pod/{tns}/{tname}-")]
        if sk in ("Deployment", "StatefulSet", "DaemonSet"):
            sources = [e["target"] for e in edges if e["type"] == "owns" and nodes.get(e["target"], {}).get("kind") == "Pod"
                       and e["target"].startswith(f"Pod/{sns}/{sname}-")]
        for s in sources:
            for t in targets:
                edges.append({"source": s, "target": t, "type": edge})
    return {"namespace": namespace, "counts_by_kind": {}, "nodes": list(nodes.values()), "edges": edges}


def changes(state: State, args: dict, more: bool = True) -> dict:
    """The changes view's answer; `more`: with ai.timelineChangesMore, whose sources a named namespace's read adds."""
    ns = args.get("namespace") or ""
    since = args.get("since_time") or ""
    out = []
    for c in state.changes + NOISE_CHANGES:
        if c.get("more") and not (ns and more):
            continue  # NetworkPolicy and Service writes and replica counts: a named namespace's only, with the switch
        if ns and c.get("namespace") and c["namespace"] != ns:
            continue  # a node's conditions are in every read (k8s-service nodeChanges), a namespace's objects in its own
        if since and c["when"] < since:
            continue
        out.append({k: v for k, v in c.items() if k != "more"})
    out.sort(key=lambda c: c["when"], reverse=True)
    return {"view": "changes", "namespace": ns or "all namespaces", "changes": out,
            "summary": {"changes_total": len(out), "by_source": {}}}


def events(state: State, issues: dict, args: dict) -> dict:
    ns = args.get("namespace") or ""
    rows = []
    for e in _entries(issues):
        if ns and e.get("namespace") != ns:
            continue
        first = state.starts.get(e["id"]) or "2026-11-30T11:30:00Z"
        reason = next(iter(e.get("reasons") or {e.get("reason") or "Warning": 1}))
        if e["kind"] == "Service":
            continue  # a Service with no ready endpoint has no Warning event of its own
        targets = [("Pod", p) for p in _pods(e)] or [(e["kind"], e["name"])]
        for kind, name in targets[:2]:
            rows.append({"timestamp": "2026-11-30T11:59:00Z", "type": "Warning", "reason": reason,
                         "message": e.get("message") or reason, "source": "kubelet",
                         "involved_object": {"kind": kind, "name": name, "namespace": e.get("namespace", "")},
                         "count": 5, "first_seen": first, "last_seen": "2026-11-30T11:59:00Z"})
    rollouts = [r for r in state.rollouts if not ns or r["namespace"] == ns]
    return {"namespace": ns or "all namespaces", "summary": {"events_matching": len(rows)}, "rollouts_total": len(rollouts),
            "rollout_history": rollouts, "events": rows}


def answer(state: State, switches: str, tool: str, args: dict, more: bool = True) -> str:
    """tool-server's answer of one read of the brief in a state (a JSON string, as the chat keeps it); `more`: the changes
    view with ai.timelineChangesMore."""
    issues = state.issues[switches]
    if tool == "issues":
        if args.get("namespace"):
            scoped = copy.deepcopy(issues)
            for section in ("candidates", "symptoms"):
                scoped[section] = [e for e in scoped.get(section) or [] if e.get("namespace") == args["namespace"]]
            return json.dumps(scoped)
        return json.dumps(issues)
    if tool == "timeline" and args.get("view") == "changes":
        return json.dumps(changes(state, args, more))
    if tool == "timeline":
        return json.dumps(events(state, issues, args))
    if tool == "resource_graph":
        return json.dumps(graph(state, issues, args["namespace"]))
    return json.dumps({"error": f"unexpected read {tool}"})


# ---------------------------------------------------------------------------------------------------------------------
# What a brief holds

def _strings(value: Any):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)


def measure(state: State, brief: dict) -> dict:
    """Whether the object at fault is in the brief (and in which candidate), whether its decisive change is linked under
    a candidate (with its link and fields), and whether an unrelated change was linked to any candidate."""
    fault_kind, fault_ns, fault_name = state.fault
    found_rank = None
    word = re.compile(r"(?<![A-Za-z0-9_-])" + re.escape(fault_name) + r"(?![A-Za-z0-9_-])") if fault_name else None
    for c in brief.get("candidates") or []:
        if word is not None and any(word.search(s) for s in _strings(c)):
            found_rank = c["rank"]
            break
    linked = None
    for c in brief.get("candidates") or []:
        for ch in c.get("changes") if isinstance(c.get("changes"), list) else []:
            if state.decisive and ch["object"] == "/".join(p for p in state.decisive[:3] if p) and ch["what"] == state.decisive[3]:
                linked = {"rank": c["rank"], "link": ch.get("link"), "fields": ch.get("fields") or [], "from_start": ch.get("from_start")}
                break
        if linked:
            break
    wrong = []
    for c in brief.get("candidates") or []:
        for ch in c.get("changes") if isinstance(c.get("changes"), list) else []:
            parts = ch["object"].split("/")
            if len(parts) == 3 and tuple(parts) in NOISE_KEYS:
                wrong.append(ch["object"])
    overlap = [ch["object"] for ch in brief.get("time_overlap_only") or []]
    return {"found_rank": found_rank, "linked": linked, "noise_linked": wrong, "overlap": overlap,
            "candidates": [c["id"] for c in brief.get("candidates") or []]}
