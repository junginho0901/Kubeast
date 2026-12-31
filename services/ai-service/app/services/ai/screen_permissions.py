"""What a screen asks for the call a tool makes.

A tool reaches the cluster through kubectl, where a screen goes through a route that asks a permission first. This
table says, per tool, what that route asks: a role holding ai.tool.* does not get past it through the AI, however much
its group is bound in the cluster. A list or detail asks resource.objects.read, as k8s-service's read gate does; what
has no object in its answer asks nothing. tool-server keeps the same table (screen_permissions.go) and decides again;
its TestToolScreenCasesFixture writes the cases tests/test_tool_app_permissions.py runs here. A tool that is not in the
table is refused to everyone.
"""
from __future__ import annotations

import json
from typing import Any, Callable, Dict, List, Optional, Tuple

import yaml

# What k8s-service's lists and details ask (handler/read_gate.go).
LISTS_AND_DETAILS = "resource.objects.read"

_ASKS_NOTHING: Tuple[str, ...] = ("left",)


def _always(*permissions: str) -> Tuple[str, ...]:
    return ("always", *permissions)


_LISTS_AND_DETAILS = _always(LISTS_AND_DETAILS)


def _for_resource_type(verb: str) -> Tuple[str, str]:
    return ("resource_type", verb)


def _for_manifest(verb: str) -> Tuple[str, str]:
    return ("manifest", verb)


TOOL_SCREEN_TABLE: Dict[str, Tuple[str, ...]] = {
    "k8s_get_resources": _LISTS_AND_DETAILS,
    "k8s_get_resource_yaml": _LISTS_AND_DETAILS,
    "k8s_describe_resource": _LISTS_AND_DETAILS,
    "k8s_get_events": _LISTS_AND_DETAILS,
    "get_cluster_overview": _LISTS_AND_DETAILS,
    "get_node_metrics": _LISTS_AND_DETAILS,
    "get_pod_metrics": _LISTS_AND_DETAILS,
    "k8s_check_service_connectivity": _LISTS_AND_DETAILS,
    "k8s_find_resource": _LISTS_AND_DETAILS,
    "metrics_query": _LISTS_AND_DETAILS,
    "metrics_names": _LISTS_AND_DETAILS,
    "metrics_labels": _LISTS_AND_DETAILS,
    "metrics_rules": _LISTS_AND_DETAILS,
    "metrics_targets": _LISTS_AND_DETAILS,
    "traces_search": _LISTS_AND_DETAILS,
    "traces_get": _LISTS_AND_DETAILS,
    "traces_tags": _LISTS_AND_DETAILS,
    "traces_metrics": _LISTS_AND_DETAILS,
    "traces_compare": _LISTS_AND_DETAILS,
    "issues": _LISTS_AND_DETAILS,
    "anomaly_rank": _LISTS_AND_DETAILS,
    "gitops_status": _LISTS_AND_DETAILS,
    "optimization": _LISTS_AND_DETAILS,
    "resource_graph": _LISTS_AND_DETAILS,
    "applications": _LISTS_AND_DETAILS,
    "k8s_jq_query": _LISTS_AND_DETAILS,
    "k8s_tabular_query": _LISTS_AND_DETAILS,
    "k8s_count": _LISTS_AND_DETAILS,
    "pod_rbac": _LISTS_AND_DETAILS,
    "storage_summary": _LISTS_AND_DETAILS,
    "limit_range_violations": _LISTS_AND_DETAILS,
    "timeline": _LISTS_AND_DETAILS,
    "gpu": _LISTS_AND_DETAILS,
    # No object in the answer, as the routes that read none: the kinds a cluster serves, its version, can-i.
    "k8s_get_available_api_resources": _ASKS_NOTHING,
    "k8s_get_cluster_configuration": _ASKS_NOTHING,
    "k8s_explain": _ASKS_NOTHING,
    "can_i": _ASKS_NOTHING,
    # The picker asks for a sign-in only; auth-service answers the caller's own clusters.
    "clusters_list": _ASKS_NOTHING,
    "alert_investigate": _always("resource.alert.investigate", "resource.pod.read"),
    "k8s_get_pod_logs": _always("resource.pod.read"),
    "alerts_list": _always("resource.pod.read"),
    "alerts_inbox": _always("resource.pod.read"),
    "logfiles": _always("resource.pod.logfile"),
    "logsearch": _always("resource.pod.read"),
    "logs_query": _always("resource.pod.read"),
    "logs_labels": _always("resource.pod.read"),
    "logs_patterns": _always("resource.pod.read"),
    "policy_reports": _always("resource.policyreport.read"),
    "helm_read": _always("resource.helm.read"),
    "cost": _always("resource.cost.read"),
    "network_policy_check": _always("resource.networkpolicy.read"),
    "network_policy_effective": _always("resource.networkpolicy.read"),
    "network_flows": _always("resource.networkflow.read"),
    "network_drops": _always("resource.networkflow.read"),
    "network_top_flows": _always("resource.networkflow.read"),
    "hygiene": _always("resource.hygiene.scan"),
    "audit_search": _always("admin.audit.read"),
    "nodes_stats_summary": _always("admin.nodes.read"),
    "nodes_log": _always("admin.nodes.read"),
    "access_review": _always("admin.review.read"),
    "ai_usage": _always("admin.audit.read"),
    "access_requests": _always("admin.users.update"),
    "audit_integrity": _always("admin.audit.read"),
    "hygiene_history": _always("resource.hygiene.scan"),
    "investigations": _always("admin.investigations.read"),
    "ai_models": _always("admin.ai_models.*"),
    "session_recordings": _always("admin.sessions.read"),
    "k8s_delete_resource": _for_resource_type("delete"),
    "k8s_patch_resource": _for_resource_type("edit"),
    "k8s_annotate_resource": _for_resource_type("edit"),
    "k8s_remove_annotation": _for_resource_type("edit"),
    "k8s_label_resource": _for_resource_type("edit"),
    "k8s_remove_label": _for_resource_type("edit"),
    "k8s_scale": _for_resource_type("edit"),
    "k8s_rollout": ("rollout",),
    "k8s_execute_command": _always("resource.pod.exec"),
    "k8s_cordon_node": _always("resource.node.cordon"),
    "k8s_cronjob_suspend": _always("resource.cronjob.suspend"),
    "k8s_cronjob_trigger": _always("resource.cronjob.trigger"),
    "k8s_create_resource": _for_manifest("create"),
    # A screen's apply patches what exists; what kubectl apply would create is tool-server's applyCreateGate.
    "k8s_apply_manifest": _for_manifest("edit"),
    "k8s_diff": _for_manifest("edit"),
}

# Names kubectl expands to several kinds, some of them only known to the cluster: those need every kind.
# A cluster's key whose route also answers an all-cluster key (k8s-service hygieneReadAllowed; tool-server alsoGlobal).
ALSO_GLOBAL: Dict[str, str] = {"resource.hygiene.scan": "admin.hygiene.read"}

_KUBECTL_CATEGORIES = frozenset({"all", "api-extensions", "gateway-api"})

# The other names kubectl takes for a kind with a permission name of its own (auth.PermResource in services/pkg).
_SPELLINGS: Dict[str, Tuple[str, ...]] = {
    "pod": ("pods", "po"), "deployment": ("deployments", "deploy"), "statefulset": ("statefulsets", "sts"), "daemonset": ("daemonsets", "ds"),
    "replicaset": ("replicasets", "rs"), "job": ("jobs",), "cronjob": ("cronjobs", "cj"),
    "service": ("services", "svc"), "endpoints": ("ep",), "endpointslice": ("endpointslices",), "ingress": ("ingresses", "ing"),
    "ingressclass": ("ingressclasses",), "networkpolicy": ("networkpolicies", "netpol"),
    "configmap": ("configmaps", "cm"), "secret": ("secrets",), "serviceaccount": ("serviceaccounts", "sa"),
    "role": ("roles",), "rolebinding": ("rolebindings",), "clusterrole": ("clusterroles",), "clusterrolebinding": ("clusterrolebindings",),
    "namespace": ("namespaces", "ns"), "node": ("nodes", "no"), "storageclass": ("storageclasses", "sc"), "volumeattachment": ("volumeattachments",),
    "resourcequota": ("resourcequotas", "quota"), "limitrange": ("limitranges", "limits"), "priorityclass": ("priorityclasses", "pc"),
    "runtimeclass": ("runtimeclasses",), "lease": ("leases",),
    "mutatingwebhookconfiguration": ("mutatingwebhookconfigurations",), "validatingwebhookconfiguration": ("validatingwebhookconfigurations",),
    "validatingadmissionpolicy": ("validatingadmissionpolicies",), "validatingadmissionpolicybinding": ("validatingadmissionpolicybindings",),
    "mutatingadmissionpolicy": ("mutatingadmissionpolicies",), "mutatingadmissionpolicybinding": ("mutatingadmissionpolicybindings",),
    "gateway": ("gateways", "gtw", "gw"), "gatewayclass": ("gatewayclasses", "gc"), "httproute": ("httproutes",), "grpcroute": ("grpcroutes",),
    "referencegrant": ("referencegrants", "refgrant"), "backendtlspolicy": ("backendtlspolicies", "btlspolicy"),
    "deviceclass": ("deviceclasses",), "resourceclaim": ("resourceclaims",), "resourceclaimtemplate": ("resourceclaimtemplates",), "resourceslice": ("resourceslices",),
    "policyreport": ("policyreports", "polr"), "cost": (), "networkflow": (),
    "hpa": ("horizontalpodautoscaler", "horizontalpodautoscalers"), "vpa": ("verticalpodautoscaler", "verticalpodautoscalers"),
    "pdb": ("poddisruptionbudget", "poddisruptionbudgets"), "pv": ("persistentvolume", "persistentvolumes"),
    "pvc": ("persistentvolumeclaim", "persistentvolumeclaims"), "crd": ("crds", "customresourcedefinition", "customresourcedefinitions"),
}

PERMISSION_NAMES: Tuple[str, ...] = (*_SPELLINGS, "customresource")


def spellings() -> Dict[str, str]:
    """Every spelling, a permission name's own too → the permission name."""
    out: Dict[str, str] = {}
    for name, forms in _SPELLINGS.items():
        out[name] = name
        for form in forms:
            out[form] = name
    return out


_NAME_OF_SPELLING = spellings()

# Past these a manifest counts as unreadable, which asks for every kind.
_MANIFEST_MAX_BYTES = 256 << 10
_MANIFEST_MAX_DEPTH = 8
_MANIFEST_MAX_OBJECTS = 2000


def _kind_permissions(names: List[str], verb: str) -> List[str]:
    """resource.<name>.<verb> for each name, once each, sorted. "*" is resource.*.<verb>, every kind."""
    return sorted({f"resource.{name}.{verb}" for name in names})


# Permissions any one of which a call may hold are one entry joined by OR (a restart: the kind's edit or the Restart key).
OR = "|"
# The role editor's Restart key, which k8s-service's restart route takes for a workload's edit (tool-server restartKey).
RESTART_KEY = "resource.workload.restart"
_RESTART_KINDS = frozenset({"deployment", "statefulset", "daemonset"})


def _or_restart_key(permission: str) -> str:
    name = permission[len("resource."):-len(".edit")] if permission.startswith("resource.") and permission.endswith(".edit") else ""
    return permission + OR + RESTART_KEY if name in _RESTART_KINDS else permission


def any_of(permission: str) -> List[str]:
    """The permissions an entry stands for, any one of which holds it."""
    return permission.split(OR)


def _arg_string(args: Dict[str, Any], key: str) -> str:
    value = args.get(key)
    if value is None:
        return ""
    return value if isinstance(value, str) else str(value)


def _resource_type_names(resource_type: str) -> List[str]:
    """The permission name of every kind a kubectl resource argument names: any case, the singular, plural or short
    form, with a version or group behind it, several separated by commas. As on the screens the kind decides, not the
    group. What cannot be read is every kind."""
    names: List[str] = []
    for one in resource_type.split(","):
        name = one.strip().lower().split(".", 1)[0]
        if not name or name in _KUBECTL_CATEGORIES:
            return ["*"]
        names.append(_NAME_OF_SPELLING.get(name, "customresource"))
    return names


def _manifest_text(args: Dict[str, Any]) -> Optional[str]:
    """The manifest in the order tool-server's manifestFromArgs reads the arguments."""
    for key in ("yaml_content", "manifest"):
        value = args.get(key)
        if value is None:
            continue
        if not isinstance(value, str):
            return None
        if value.strip():
            return value.strip()
    value = args.get("resource_manifest")
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    try:
        return json.dumps(value)
    except (TypeError, ValueError):
        return None


def _json_stream(text: str) -> Optional[List[Any]]:
    decoder = json.JSONDecoder()
    docs: List[Any] = []
    index, end = 0, len(text)
    while True:
        while index < end and text[index].isspace():
            index += 1
        if index >= end:
            return docs
        try:
            doc, index = decoder.raw_decode(text, index)
        except ValueError:
            return None
        docs.append(doc)


def _yaml_chunks(text: str) -> Optional[List[str]]:
    """Documents as kubectl's YAML reader splits them: at a line that starts with ---, with nothing but a comment after."""
    chunks: List[str] = []
    current: List[str] = []
    for line in text.split("\n"):
        if line.startswith("---"):
            rest = line[3:].strip()
            if rest and not rest.startswith("#"):
                return None
            if any(part.strip() for part in current):
                chunks.append("\n".join(current))
                current = []
        current.append(line)
    chunks.append("\n".join(current))
    return chunks


def _documents(text: str) -> Optional[List[Any]]:
    if text.lstrip().startswith("{"):
        docs = _json_stream(text)
        if docs is not None:
            return docs
    chunks = _yaml_chunks(text)
    if chunks is None:
        return None
    docs = []
    try:
        for chunk in chunks:
            docs.extend(yaml.safe_load_all(chunk))
    except yaml.YAMLError:
        return None
    return docs


def _append_kinds(kinds: List[str], doc: Dict[Any, Any], depth: int) -> bool:
    """Flattens a document as kubectl does: anything with items is a list (kubectl's detector reads the key in any
    case), and an item without a kind takes its list's. False when it cannot be read."""
    if depth > _MANIFEST_MAX_DEPTH or len(kinds) > _MANIFEST_MAX_OBJECTS:
        return False
    kind = doc.get("kind") if isinstance(doc.get("kind"), str) else ""
    is_list = False
    for key, value in doc.items():
        if not isinstance(key, str) or key.casefold() != "items" or value is None:
            continue
        if not isinstance(value, list):
            return False
        is_list = True
        for item in value:
            if not isinstance(item, dict):
                return False
            item_kind = item.get("kind")
            if not (isinstance(item_kind, str) and item_kind):
                item = {**item, "kind": kind[:-4] if kind.endswith("List") else kind}
            if not _append_kinds(kinds, item, depth + 1):
                return False
    if is_list and kind.endswith("List"):
        return True
    if not kind:
        return False
    kinds.append(kind)
    return True


def _manifest_kinds(text: Optional[str]) -> Optional[List[str]]:
    """The kind of every object of a manifest; None when any of it cannot be read, or nothing is there."""
    if not text or len(text.encode("utf-8", "surrogatepass")) > _MANIFEST_MAX_BYTES:
        return None
    docs = _documents(text)
    if docs is None:
        return None
    kinds: List[str] = []
    for doc in docs:
        if doc is None:
            continue
        if not isinstance(doc, dict) or not _append_kinds(kinds, doc, 0):
            return None
    return kinds or None


def app_permissions(tool: str, args: Any = None) -> Optional[List[str]]:
    """What a screen asks for this call; None for a tool nobody decided. Arguments that are not an object read as none."""
    rule = TOOL_SCREEN_TABLE.get(tool)
    if rule is None:
        return None
    args = args if isinstance(args, dict) else {}
    how = rule[0]
    if how == "left":
        return []
    if how == "always":
        return list(rule[1:])
    if how == "rollout":
        action = _arg_string(args, "action").strip().lower()
        if action == "undo":
            return ["resource.workload.rollback"]
        if action in ("status", "history"):
            return [LISTS_AND_DETAILS]
        if action == "restart":
            return [_or_restart_key(p) for p in _kind_permissions(_resource_type_names(_arg_string(args, "resource_type")), "edit")]
        how, rule = "resource_type", _for_resource_type("edit")
    verb = rule[1]
    if how == "resource_type":
        return _kind_permissions(_resource_type_names(_arg_string(args, "resource_type")), verb)
    kinds = _manifest_kinds(_manifest_text(args))
    if kinds is None:
        return _kind_permissions(["*"], verb)
    return _kind_permissions([_NAME_OF_SPELLING.get(kind.lower(), "customresource") for kind in kinds], verb)


def may_be_called(holds: Callable[[str], bool], tool: str) -> bool:
    """For a list, where the arguments are not known yet: could some call of this tool pass for a holder of these
    permissions. A tool that names a kind passes with its verb on any kind; rollout has status and history."""
    rule = TOOL_SCREEN_TABLE.get(tool)
    if rule is None:
        return False
    if rule[0] == "left":
        return True
    if rule[0] == "rollout":
        return (holds(LISTS_AND_DETAILS) or holds("resource.workload.rollback") or holds(RESTART_KEY)
                or holds_verb_on_some_kind(holds, "edit"))
    if rule[0] == "always":
        return all(holds(permission) for permission in rule[1:])
    return holds_verb_on_some_kind(holds, rule[1])


def holds_verb_on_some_kind(holds: Callable[[str], bool], verb: str) -> bool:
    return any(holds(f"resource.{name}.{verb}") for name in PERMISSION_NAMES)


def fixed_permissions() -> Dict[str, str]:
    """The tools that ask the same whatever the call: tool → the permission that decides whether to list it, the first."""
    return {tool: rule[1] for tool, rule in TOOL_SCREEN_TABLE.items() if rule[0] == "always"}
