"""A write takes the arguments of its tool's definition and no other, and a value the run cannot use as written is
refused before the approval card, so the card and the run say the same. tool-server refuses the same for console's
writes (write_args.go, the last word also for MCP), and tests/fixtures/write_args_cases.json holds both.

An undo card is given the number of the revision it goes to."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, Tuple

from app.services.ai import module_ai_tools

# the spellings of one thing that tool-server reads, the definition's first: a call gives one
ALIASES: Dict[str, Tuple[Tuple[str, ...], ...]] = {
    "k8s_apply_manifest": (("yaml_content", "manifest"), ("resource_manifest", "manifest")),
    "k8s_create_resource": (("yaml_content", "manifest"), ("resource_manifest", "manifest")),
    "k8s_patch_resource": (("patch", "patch_content", "patch_body"),),
    "k8s_execute_command": (("command", "cmd"),),
}
_ONE_OF = (("yaml_content", "manifest", "resource_manifest"), ("patch", "patch_content", "patch_body"), ("command", "cmd"))

# api group -> the words kubectl takes for the built-in kinds that live in no namespace (builtinKinds in tool-server's
# write_namespace.go)
_CLUSTER_WIDE = {
    "": "nodes node no namespaces namespace ns persistentvolumes persistentvolume pv componentstatuses componentstatus cs",
    "rbac.authorization.k8s.io": "clusterroles clusterrole clusterrolebindings clusterrolebinding",
    "storage.k8s.io": "storageclasses storageclass sc csidrivers csidriver csinodes csinode volumeattachments volumeattachment",
    "apiextensions.k8s.io": "customresourcedefinitions customresourcedefinition crds crd",
    "apiregistration.k8s.io": "apiservices apiservice",
    "scheduling.k8s.io": "priorityclasses priorityclass pc",
    "node.k8s.io": "runtimeclasses runtimeclass",
    "networking.k8s.io": "ingressclasses ingressclass",
    "admissionregistration.k8s.io": "mutatingwebhookconfigurations mutatingwebhookconfiguration "
                                    "validatingwebhookconfigurations validatingwebhookconfiguration",
    "certificates.k8s.io": "certificatesigningrequests certificatesigningrequest csr",
    "flowcontrol.apiserver.k8s.io": "flowschemas flowschema prioritylevelconfigurations prioritylevelconfiguration",
}
CLUSTER_WIDE_WORDS = {word: group for group, words in _CLUSTER_WIDE.items() for word in words.split()}

# kubectl's own categories (screen_permissions._KUBECTL_CATEGORIES), which no write takes, each with the types to name
# instead. tool-server says the same (kind_names.go, the last word also for MCP).
CATEGORY_TYPES = {
    "all": "pods,services,deployments,statefulsets,daemonsets,replicasets,jobs,cronjobs,horizontalpodautoscalers",
    "api-extensions": "customresourcedefinitions,apiservices,mutatingwebhookconfigurations,validatingwebhookconfigurations",
    "gateway-api": "gateways.gateway.networking.k8s.io,httproutes.gateway.networking.k8s.io,grpcroutes.gateway.networking.k8s.io",
}

# on an undo card only: the workload's revision when the card was made. Not an argument of the run.
AT_CARD = "current_revision_at_card"


def refused(message: str) -> str:
    """The model's answer, and the failed outcome, of a write that is not run for its arguments."""
    return json.dumps({"status": "invalid_arguments", "message": message, "error": message}, ensure_ascii=False)


def _says_nothing(value: Any) -> bool:
    return value is None or value == "" or value == {}


def _parameters(tool: str) -> Optional[Dict[str, Any]]:
    from app.services.ai.tools import K8S_WRITE_TOOLS

    for entry in K8S_WRITE_TOOLS:
        if entry["function"]["name"] == tool:
            return entry["function"]["parameters"]["properties"]
    module_tool = module_ai_tools.get(tool)
    if module_tool is None:
        return None
    return module_tool.parameters.get("properties") or {}


def _category_refusal(resource_type: str) -> Optional[str]:
    for one in resource_type.split(","):
        word = one.strip().lower()
        if types := CATEGORY_TYPES.get(word):
            return (f"{word} is a kubectl category of several types, so a write cannot name it. Call again with the types meant "
                    f"by name, such as {types}, so that the approval shows them (a write by resource_name takes the one type "
                    "of that object)")
    return None


def _cluster_wide_type(resource_type: str) -> Optional[str]:
    """The first of a resource_type's types that lives in no namespace, or None. A namespace beside
    one is refused."""
    for one in resource_type.lower().split(","):
        word, _, group = one.strip().partition(".")
        own = CLUSTER_WIDE_WORDS.get(word)
        if own is not None and (not group or group == own or group.endswith("." + own)):
            return one.strip()
    return None


def _whole(value: Any) -> Optional[int]:
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < 2 ** 31:
        return None
    return value


def _wanted(name: str, kind: str, value: Any) -> Optional[str]:
    """What the value must be for the run to use it as written, or None when it is."""
    if kind == "string" and not isinstance(value, str):
        return "a string"
    if kind == "boolean" and not isinstance(value, bool) and str(value).lower() not in ("true", "false"):
        return "true or false"
    if kind == "integer" and _whole(value) is None:
        return "a whole number of 0 or more"
    if kind == "array":
        if isinstance(value, str):
            # tool-server splits it at commas when it has one, and never reads it as a shell would
            return "an array of words" if name != "keys" and any(c in value for c in "\"'\\,") else None
        if not isinstance(value, list) or any(isinstance(v, bool) or not isinstance(v, (str, int, float)) for v in value):
            return "an array of words"
        if any(isinstance(v, str) and not v.strip() for v in value):
            return "an array without empty words"
    if name in ("annotations", "labels"):
        if not isinstance(value, dict):
            return "an object of names and values"
        if any(not k or not isinstance(v, (str, bool, int, float)) for k, v in value.items()):
            return "an object whose names and values are not empty, null or nested"
    return None


def refusal(tool: str, args: Any, cluster: str, *, stored: bool = False) -> Optional[str]:
    """Why this write is not run as asked, or None. stored: the arguments of a card being approved."""
    args = args if isinstance(args, dict) else {}
    parameters = _parameters(tool)
    if parameters is None:
        return None
    module_tool = module_ai_tools.get(tool)
    console = module_tool is None
    takes: Dict[str, str] = {}
    for name, schema in parameters.items():
        takes[name] = str(schema.get("type") or "")
    for first, *others in ALIASES.get(tool, ()):
        for other in others:
            takes.setdefault(other, takes[first])
    if stored and tool == "k8s_rollout":
        takes[AT_CARD] = "integer"
    if not stored and tool == "dashboards_create":  # what the builder's check reads; the card never holds them
        from app.services.ai.dashboard_builder import CHECK_ONLY_ARGS

        takes.update(dict.fromkeys(CHECK_ONLY_ARGS, ""))
    given = {name: value for name, value in args.items() if not _says_nothing(value)}
    # A module's write that sends no cluster goes to the cluster of what its path names, so there "cluster" is unknown.
    if console or module_tool.cluster:
        place = "cluster" if console else module_tool.cluster[1:].replace("/", ".")
        for at, named in (("cluster", given.pop("cluster", None)),
                          (place, None if console else module_ai_tools.written_cluster(module_tool, args))):
            if not _says_nothing(named) and named != cluster:
                return (f"nothing was run: the call names cluster {named!r}, and it would run on {cluster!r}. A write goes "
                        f"to the chat's cluster only: leave {at} out")
    unknown = sorted(name for name in given if name not in takes)
    if unknown:
        hint = ""
        if "dry_run" in unknown:
            hint += ". It has no dry run: the call would change the cluster for real"
            hint += " (k8s_diff previews a manifest)" if console else ""
        if "namespace" in unknown and "yaml_content" in takes:
            hint += ". The namespace goes in metadata.namespace of the manifest"
        return (f"nothing was run: {tool} takes no argument {', '.join(unknown)} (it takes {', '.join(sorted(takes))}){hint}. "
                "Call again without it, or tell the user this cannot be done this way")
    if not console:
        return None
    for name in sorted(given):
        if (want := _wanted(name, takes[name], given[name])) is not None:
            return f"nothing was run: {name} must be {want}, got {json.dumps(given[name], ensure_ascii=False, default=str)}"
    for group in _ONE_OF:
        same = [name for name in group if name in given]
        if len(same) > 1:
            return f"nothing was run: {' and '.join(same)} say the same thing and only one would be used: give one"
    if "resource_type" in given and (said := _category_refusal(given["resource_type"])):
        return f"nothing was run: {said}"
    if "namespace" in given and "resource_type" in given and (one := _cluster_wide_type(given["resource_type"])):
        return (f"nothing was run: {one} is cluster-wide, so namespace {given['namespace']} would not limit the call to it: "
                f"leave namespace out, or name a type that lives in {given['namespace']}")
    if tool == "k8s_delete_resource" and str(given.get("all")).lower() == "true" and "resource_name" in given:
        return "nothing was run: all=true and resource_name cannot be given together"
    if tool == "k8s_rollout":
        action = given.get("action")
        revision = _whole(given.get("revision", 0))
        if revision and action not in ("undo", "history"):
            return f"nothing was run: revision goes with undo or history, not {action}"
        if "timeout" in given and action != "status":
            return f"nothing was run: timeout goes with status, not {action}"
        if stored and action == "undo" and not revision:
            return ("nothing was run: this card names no revision, so what it undoes to may have changed since it was made. "
                    "Ask for the undo again to get a card that names one")
    return None


def run_args(args: Dict[str, Any]) -> Dict[str, Any]:
    """The card's arguments as they are run and signed."""
    return {name: value for name, value in args.items() if name != AT_CARD}


_OWNERS = {
    **dict.fromkeys(("deployment", "deployments", "deploy"), ("replicasets", "Deployment")),
    **dict.fromkeys(("statefulset", "statefulsets", "sts"), ("controllerrevisions", "StatefulSet")),
    **dict.fromkeys(("daemonset", "daemonsets", "ds"), ("controllerrevisions", "DaemonSet")),
}


async def _revisions(service: Any, args: Dict[str, Any]) -> Optional[List[int]]:
    """The workload's last two revisions, oldest first, read as the person; None when they could not be read."""
    owned = _OWNERS.get(str(args.get("resource_type") or "").lower().partition(".")[0])
    name, namespace = args.get("resource_name"), args.get("namespace")
    if owned is None or not name or not namespace:
        return None
    objects, kind = owned

    async def read(resource_type: str, program: str, **narrow: str) -> Any:
        try:
            return json.loads(await service._call_tool_server("k8s_jq_query", {
                "resource_type": resource_type, "namespace": namespace, "jq": program, **narrow}))["results"][0]
        except Exception:  # refused, too large or not reached: the caller says it could not be read
            return None

    # a namespace's ReplicaSets can be more than the tool reads (1 MiB of JSON), so only those of the workload's labels
    labels = await read(kind.lower(), '[.items[0].spec.selector.matchLabels | to_entries[] | "\\(.key)=\\(.value)"] | join(",")',
                        field_selector=f"metadata.name={name}")
    number = '.metadata.annotations["deployment.kubernetes.io/revision"] | tonumber' if kind == "Deployment" else ".revision"
    program = (f"[.items[] | select(any(.metadata.ownerReferences[]?; .kind == {json.dumps(kind)} and .name == "
               f"{json.dumps(str(name))})) | {number}] | sort | .[-2:]")
    found = await read(objects, program, **({"label_selector": labels} if isinstance(labels, str) and labels else {}))
    return found if isinstance(found, list) and found and all(type(v) is int for v in found) else None


async def pin_undo(service: Any, args: Dict[str, Any]) -> Optional[str]:
    """Writes into an undo's arguments the revision it goes to and the one the workload is at, for the card to show.
    Returns why no card can be made, or None."""
    if args.get("action") != "undo":
        return None
    asked = _whole(args.get("revision", 0))
    found = await _revisions(service, args)
    if not asked:
        if found is None:
            return ("nothing was run: the revision this undo would go to could not be read, so no card can name it. "
                    "Read the rollout history and call again with revision")
        if len(found) < 2:
            return "nothing was run: there is no earlier revision to undo to"
        args["revision"] = found[0]
    if found is not None:
        args[AT_CARD] = found[-1]
    return None


async def moved_since(service: Any, args: Dict[str, Any]) -> Optional[str]:
    """What to say beside an approved undo's result when the workload was rolled out after its card was made."""
    then = args.get(AT_CARD)
    if then is None:
        return None
    found = await _revisions(service, args)
    if found is None:
        return "Whether the workload was rolled out again after the card was made could not be checked."
    if found[-1] == then:
        return None
    return (f"The workload was rolled out after the card was made: it was at revision {then} then and at {found[-1]} when "
            f"approved. The run asked for revision {args.get('revision')}, the one on the card.")
