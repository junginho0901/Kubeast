"""A write that names no namespace would run in "default": tool-server's kubeconfig names no other. So no approval
card is made and nothing is run until the call names one; the model is told to ask. tool-server decides the same
(write_namespace.go, the last word also for MCP), and tests/fixtures/write_namespace_cases.json holds both.

A custom kind's scope would take a read of the cluster to know, so it passes here: tool-server runs it where it can
change only a cluster-wide object, or asks the cluster's discovery what scope it has."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

import yaml

# api group -> the words kubectl takes (plural, singular, short names) for the built-in kinds that live in a namespace
_NAMESPACED = {
    "": "pods pod po services service svc configmaps configmap cm secrets secret serviceaccounts serviceaccount sa "
        "endpoints ep events event ev podtemplates podtemplate persistentvolumeclaims persistentvolumeclaim pvc "
        "replicationcontrollers replicationcontroller rc limitranges limitrange limits resourcequotas resourcequota quota all",
    "apps": "deployments deployment deploy statefulsets statefulset sts daemonsets daemonset ds replicasets replicaset rs "
            "controllerrevisions controllerrevision",
    "batch": "jobs job cronjobs cronjob cj",
    "autoscaling": "horizontalpodautoscalers horizontalpodautoscaler hpa",
    "networking.k8s.io": "ingresses ingress ing networkpolicies networkpolicy netpol",
    "policy": "poddisruptionbudgets poddisruptionbudget pdb",
    "rbac.authorization.k8s.io": "roles role rolebindings rolebinding",
    "discovery.k8s.io": "endpointslices endpointslice",
    "coordination.k8s.io": "leases lease",
    "storage.k8s.io": "csistoragecapacities csistoragecapacity",
    "resource.k8s.io": "resourceclaims resourceclaim resourceclaimtemplates resourceclaimtemplate",
}
_BY_WORD = {word: group for group, words in _NAMESPACED.items() for word in words.split()}

# the writes by a name, or of every object of a type, and the argument that names the object
_BY_NAME = frozenset({"k8s_delete_resource", "k8s_patch_resource", "k8s_annotate_resource", "k8s_remove_annotation",
                      "k8s_label_resource", "k8s_remove_label", "k8s_scale", "k8s_rollout"})
_BY_MANIFEST = frozenset({"k8s_apply_manifest", "k8s_create_resource"})

def _namespaced_type(resource_type: str) -> bool:
    for one in resource_type.lower().split(","):
        word, _, group = one.strip().partition(".")
        own = _BY_WORD.get(word)
        # a built-in word under another group is a custom kind (services.serving.knative.dev)
        if own is not None and (not group or group == own or (own and group.endswith("." + own))):
            return True
    return False


def _custom_group(word: str) -> bool:
    """A type word that names a group no built-in kind has (kind.group, kind.version.group)."""
    group = word.strip().lower().partition(".")[2]
    head, _, rest = group.partition(".")
    if rest and head[:1] == "v" and head[1:2].isdigit():
        group = rest
    return "." in group and not group.endswith(".k8s.io")


def _documents(args: Dict[str, Any]) -> List[dict]:
    """The objects of a manifest, the items of a List too. A text that does not parse is kubectl's to refuse."""
    raw = args.get("yaml_content") or args.get("manifest") or args.get("resource_manifest")
    try:
        parsed = list(yaml.safe_load_all(raw)) if isinstance(raw, str) else [raw]
    except yaml.YAMLError:
        return []
    out: List[dict] = []
    while parsed:
        doc = parsed.pop(0)
        if not isinstance(doc, dict):
            continue
        if isinstance(doc.get("items"), list):
            parsed[:0] = doc["items"]
        else:
            out.append(doc)
    return out


def _manifest_missing(args: Dict[str, Any]) -> List[str]:
    missing = []
    for doc in _documents(args):
        kind = str(doc.get("kind") or "")
        meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
        group = str(doc.get("apiVersion") or "").rpartition("/")[0]
        if _BY_WORD.get(kind.lower()) == group and not meta.get("namespace"):
            missing.append(f"{kind} {meta.get('name') or ''}".strip())
    return missing


def refusal(function_name: str, args: Any) -> Optional[str]:
    """Why this write is not run yet, for the model, or None."""
    args = args if isinstance(args, dict) else {}
    named = str(args.get("namespace") or "").strip()
    if function_name in _BY_MANIFEST:
        missing = _manifest_missing(args)
        if not missing:
            return None
        what = "metadata.namespace of " + ", ".join(missing)
    elif function_name == "k8s_execute_command" and not named:
        what = f"pod {args.get('pod_name') or ''}".strip()
    elif function_name in _BY_NAME and not named and _namespaced_type(str(args.get("resource_type") or "")):
        kind = str(args.get("resource_type"))
        what = f"{kind} {args['resource_name']}" if args.get("resource_name") else f"every {kind}"
    elif function_name in _BY_NAME and not named and "," in str(args.get("resource_type") or "") \
            and any(_custom_group(word) for word in str(args.get("resource_type")).split(",")):
        # tool-server refuses one run over several types of unknown scope; only a custom group is known here to be one
        return (f"no namespace was given, so nothing was changed: one run over {args['resource_type']} could change some of these "
                "types and leave the others without saying so. Call one type at a time, or give the namespace the user named")
    else:
        return None
    return (f"no namespace was given, so nothing was changed: {what} lives in a namespace (or may), and none is picked for you. "
            "Ask the user which namespace it is in, without choosing one yourself (k8s_find_resource lists where objects of a "
            "name are), then call again with it. If the user said default, give default")
