"""A write's approval card shows every argument of the call, and the run reads the ones it knows: an argument nothing
reads would be dropped without a word (a delete "by label" deleting every object, a "dry run" that is real). So a write
takes the arguments of its definition and no other, and a value it cannot use as written is refused before the card.
tool-server refuses the same for console's writes (write_args.go, the last word also for MCP), and
tests/fixtures/write_args_cases.json holds both.

An undo that names no revision goes to "the previous one" of the moment it runs, so its card is given the number."""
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
    console = module_ai_tools.get(tool) is None
    takes: Dict[str, str] = {}
    for name, schema in parameters.items():
        takes[name] = str(schema.get("type") or "")
    for first, *others in ALIASES.get(tool, ()):
        for other in others:
            takes.setdefault(other, takes[first])
    if stored and tool == "k8s_rollout":
        takes[AT_CARD] = "integer"
    given = {name: value for name, value in args.items() if not _says_nothing(value)}
    named = given.pop("cluster", None)
    if named is not None and named != cluster and "cluster" not in takes:
        return (f"nothing was run: the call names cluster {named!r}, and it would run on {cluster!r}. A write goes to the "
                "chat's cluster only: leave cluster out")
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
    number = '.metadata.annotations["deployment.kubernetes.io/revision"] | tonumber' if kind == "Deployment" else ".revision"
    program = (f"[.items[] | select(any(.metadata.ownerReferences[]?; .kind == {json.dumps(kind)} and .name == "
               f"{json.dumps(str(name))})) | {number}] | sort | .[-2:]")
    try:
        answer = json.loads(await service._call_tool_server(
            "k8s_jq_query", {"resource_type": objects, "namespace": namespace, "jq": program}))
        found = answer["results"][0]
    except Exception:  # refused, too large or not reached: the caller says it could not be read
        return None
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
