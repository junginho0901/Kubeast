"""The AI tools of the turned-on modules besides console (docs/core-and-modules.md, rule 5).

A module lists its tools in the chart's part of its contract, aiTools of helm/kubeast/files/modules/<name>.yaml, and the
chart gives ai-service those of the modules turned on as MODULE_AI_TOOLS, {"<module>": [its tools]} (the ConfigMap,
kubeast.moduleAITools). A tool is offered while its module is named in MODULES_ON as well. Its call goes to the route of
the module's API through the gateway with the token of the person the chat is for, so the module checks it as it checks
a screen's request; nothing of it reaches tool-server. Without MODULE_AI_TOOLS nothing here is offered, and the tools,
the prompt and the model's requests are what they were.
"""
from __future__ import annotations

import copy
import json
import os
import re
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.services.ai.debug_dump import log

ENV = "MODULE_AI_TOOLS"
# The gateway's Service in the release's namespace (templates/gateway.yaml); the module's NetworkPolicy lets ai-service
# reach it while the module is on (templates/modules/<name>.yaml).
GATEWAY_URL = os.getenv("KUBEAST_GATEWAY_URL", "http://gateway:8000").rstrip("/")
TIMEOUT_SECONDS = 30.0
# Past this an answer is cut for the model and the saved message (a dashboard holds up to 1 MiB).
MAX_ANSWER_CHARS = 256 << 10

_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE"})
_PERMISSION = re.compile(r"^[a-z]+(\.[a-z0-9_]+)+$")
_PATH_PARAMETER = re.compile(r"\{([a-z_][a-z0-9_]*)\}")
# The shape of each path parameter a module's route may take, and the words that name it. The gateway decodes %2F and
# resolves "." and ".." before it picks a location (nginx, "location"), so an escaped value is not kept to one segment:
# a value of any other shape is refused before a request, and a route whose parameter has no shape here is not offered.
_PATH_SHAPES = {
    "id": (re.compile(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}"), "a UUID"),
    "version": (re.compile(r"[0-9]{1,9}"), "a version number"),
}

# An answer's status for each refusal or failure of a module's route; a not_found is the tool answering.
_STATUS_OF = {400: "invalid", 401: "forbidden", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "too_large",
              429: "rate_limited", 503: "unavailable"}


class ToolInputError(ValueError):
    """The model's arguments make no call of the tool's route."""


@dataclass(frozen=True)
class ModuleTool:
    module: str
    name: str
    description: str
    parameters: Dict[str, Any]
    method: str
    path: str
    permission: str
    writes: bool
    # Where the chat's cluster goes: in the body (a JSON Pointer), or for a GET or a DELETE in the query (?<name>); or None.
    cluster: Optional[str] = None
    # What of an answer the model does not read (JSON Pointers).
    omit: Tuple[str, ...] = ()
    definition: Dict[str, Any] = field(default_factory=dict, compare=False)


def modules_on() -> Tuple[str, ...]:
    """The modules MODULES_ON names besides console, once each, in its order (k8s-service's config reads it alike)."""
    names = [m.strip() for m in os.getenv("MODULES_ON", "").split(",")]
    return tuple(dict.fromkeys(m for m in names if m and m != "console"))


def _pointer(value: Any) -> bool:
    return isinstance(value, str) and value.startswith("/")


_QUERY_PLACE = re.compile(r"\?[a-z][A-Za-z0-9_]*")


def _cluster_place(value: Any, method: str) -> bool:
    """Where a tool's call takes the chat's cluster: a JSON Pointer into the body of a method with one, the query
    parameter ?<name> of a GET or a DELETE."""
    if method in ("GET", "DELETE"):
        return isinstance(value, str) and _QUERY_PLACE.fullmatch(value) is not None
    return _pointer(value)


def _tool(module: str, entry: Any) -> Optional[ModuleTool]:
    """One entry of a contract's aiTools, or None (and a warning) when it is not a tool this service can offer."""
    if not isinstance(entry, dict):
        return None
    name = entry.get("name")
    route = entry.get("route") if isinstance(entry.get("route"), dict) else {}
    method, path = str(route.get("method", "")), route.get("path")
    parameters = entry.get("input")
    omit = entry.get("omit", [])
    problem = None
    if not (isinstance(name, str) and re.fullmatch(rf"{re.escape(module)}_[a-z][a-z0-9_]{{0,55}}", name)):
        problem = f"its name is not {module}_ and lowercase letters, digits and underscores"
    elif not (isinstance(entry.get("description"), str) and entry["description"].strip()):
        problem = "it has no description"
    elif not (isinstance(parameters, dict) and parameters.get("type") == "object"):
        problem = "its input is not a JSON Schema of an object"
    elif method not in _METHODS or not (isinstance(path, str) and path.startswith("/api/")):
        problem = "its route is not a method and a path of the API"
    elif not (isinstance(entry.get("permission"), str) and _PERMISSION.fullmatch(entry["permission"])):
        problem = "its permission is not a permission key"
    elif not isinstance(entry.get("writes"), bool) or (entry["writes"] and method == "GET"):
        problem = "writes is not true or false, or a write's route is a GET"
    elif entry.get("cluster") is not None and not _cluster_place(entry["cluster"], method):
        problem = "cluster is not a JSON Pointer into a body, or ?<a query parameter> of a GET or a DELETE"
    elif not (isinstance(omit, list) and all(_pointer(p) for p in omit)):
        problem = "omit is not a list of JSON Pointers"
    else:
        properties = parameters.get("properties") if isinstance(parameters.get("properties"), dict) else {}
        required = parameters.get("required") if isinstance(parameters.get("required"), list) else []
        missing = [p for p in _PATH_PARAMETER.findall(path) if p not in properties or p not in required]
        unshaped = [p for p in _PATH_PARAMETER.findall(path) if p not in _PATH_SHAPES]
        if missing:
            problem = f"its path takes {', '.join(missing)}, which its input does not require"
        elif unshaped:
            problem = f"its path takes {', '.join(unshaped)}, whose shape this service does not know"
    if problem:
        log.warning("%s: aiTools %r of module %s is not offered: %s", ENV, name, module, problem)
        return None
    definition = {"type": "function", "function": {"name": name, "description": entry["description"], "parameters": parameters}}
    return ModuleTool(module=module, name=name, description=entry["description"], parameters=parameters, method=method,
                      path=path, permission=entry["permission"], writes=entry["writes"], cluster=entry.get("cluster"),
                      omit=tuple(omit), definition=definition)


@lru_cache(maxsize=1)
def _declared() -> Tuple[Tuple[str, Tuple[ModuleTool, ...]], ...]:
    raw = os.getenv(ENV, "").strip()
    if not raw:
        return ()
    try:
        data = json.loads(raw)
    except ValueError:
        log.warning("%s is not JSON: no module tool is offered", ENV)
        return ()
    if not isinstance(data, dict):
        log.warning("%s is not an object of modules: no module tool is offered", ENV)
        return ()
    from app.services.ai.tools import MODULE_TOOLS

    taken = {t["function"]["name"] for kinds in MODULE_TOOLS.values() for listed in kinds for t in listed}
    out = []
    for module in modules_on():
        entries = data.get(module)
        tools = []
        for entry in entries if isinstance(entries, list) else []:
            tool = _tool(module, entry)
            if tool is not None and tool.name not in taken:
                taken.add(tool.name)
                tools.append(tool)
        if tools:
            out.append((module, tuple(tools)))
    return tuple(out)


def clear() -> None:
    """Forget what was read of the environment (tests)."""
    _declared.cache_clear()


def turned_on() -> Tuple[str, ...]:
    """The modules besides console whose tools are offered, in MODULES_ON's order."""
    return tuple(module for module, _ in _declared())


def tools_of(module: str) -> Tuple[ModuleTool, ...]:
    return next((tools for name, tools in _declared() if name == module), ())


def get(name: Any) -> Optional[ModuleTool]:
    """The turned-on module tool of this name, or None."""
    if not isinstance(name, str):
        return None
    return next((t for _, tools in _declared() for t in tools if t.name == name), None)


def is_write(name: Any) -> bool:
    tool = get(name)
    return tool is not None and tool.writes


def write_names() -> Tuple[str, ...]:
    """The names of the turned-on modules' writes, module by module."""
    return tuple(t.name for _, tools in _declared() for t in tools if t.writes)


def definitions(module: str, writes: bool) -> List[Dict[str, Any]]:
    """The model's definitions of a module's reads or writes, the same objects each time."""
    return [t.definition for t in tools_of(module) if t.writes == writes]


def _set(body: Dict[str, Any], pointer: str, value: Any) -> Dict[str, Any]:
    """body with value at pointer, the objects on the way made where they are missing."""
    tokens = [t.replace("~1", "/").replace("~0", "~") for t in pointer[1:].split("/")]
    node = body
    for i, token in enumerate(tokens[:-1]):
        child = node.get(token)
        if child is None:
            child = node[token] = {}
        if not isinstance(child, dict):
            raise ToolInputError(f"{'.'.join(tokens[:i + 1])} is not an object")
        node = child
    node[tokens[-1]] = value
    return body


def written_cluster(tool: ModuleTool, args: Any) -> Any:
    """What the call's own arguments hold where request_of puts the chat's cluster, or None."""
    node = args
    for token in (tool.cluster or "")[1:].split("/"):
        node = node.get(token.replace("~1", "/").replace("~0", "~")) if isinstance(node, dict) else None
    return node


def _segment(name: str, value: Any) -> str:
    """A path parameter: its value when it has the parameter's shape (_PATH_SHAPES), whose letters a URL takes as they
    are, so no value from the model turns into another route; else ToolInputError."""
    pattern, words = _PATH_SHAPES[name]
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ToolInputError(f"{name} is required: {words}")
    text = str(value).strip()
    if not pattern.fullmatch(text):
        raise ToolInputError(f"{name} is not {words}")
    return text


def _query_value(value: Any) -> Any:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return [_query_value(v) for v in value if v is not None and not isinstance(v, (dict, list))]
    return str(value)


def request_of(tool: ModuleTool, args: Any, cluster: str) -> Tuple[str, Dict[str, Any], Optional[Dict[str, Any]]]:
    """(the path, the query, the JSON body) of a call: the path's parameters from the arguments of the same names, the
    other arguments the input declares as the query of a GET or a DELETE and as the body of any other method, and the
    chat's cluster at the tool's cluster place (a body's JSON Pointer, a query's ?<name>). An argument the input does
    not declare, the cluster the model wrote among them, is dropped. The arguments are not changed."""
    rest = copy.deepcopy(args) if isinstance(args, dict) else {}
    path = _PATH_PARAMETER.sub(lambda m: _segment(m.group(1), rest.pop(m.group(1), None)), tool.path)
    declared = tool.parameters.get("properties") if isinstance(tool.parameters.get("properties"), dict) else {}
    rest = {k: v for k, v in rest.items() if k in declared and v is not None}
    if tool.method in ("GET", "DELETE"):
        query = {k: _query_value(v) for k, v in rest.items() if not isinstance(v, dict) and v != ""}
        query = {k: v for k, v in query.items() if v != []}
        if tool.cluster:
            query[tool.cluster[1:]] = cluster
        return path, query, None
    if tool.cluster:
        rest = _set(rest, tool.cluster, cluster)
    return path, {}, rest


def _without(value: Any, pointers: Tuple[str, ...]) -> Any:
    for pointer in pointers:
        tokens = [t.replace("~1", "/").replace("~0", "~") for t in pointer[1:].split("/")]
        node = value
        for token in tokens[:-1]:
            node = node.get(token) if isinstance(node, dict) else None
        if isinstance(node, dict):
            node.pop(tokens[-1], None)
    return value


def _data(text: str) -> Any:
    try:
        return json.loads(text) if text and text.strip() else None
    except ValueError:
        return None


def _failure(status: int, text: str, data: Any) -> Dict[str, Any]:
    """A refusal or a failure of a route: {status, message}, the route's problems, and an error beside them unless the
    route said the thing is not there."""
    word = _STATUS_OF.get(status, "error")
    detail = data.get("detail") if isinstance(data, dict) and isinstance(data.get("detail"), str) else (text or "").strip()[:300]
    value: Dict[str, Any] = {"status": word, "message": detail or f"the module answered {status}"}
    if isinstance(data, dict) and isinstance(data.get("problems"), list):
        value["problems"] = data["problems"]
    if word not in ("not_found", "forbidden", "rate_limited"):
        value["error"] = value["message"]
    return value


def answer_of(tool: ModuleTool, status: int, text: str, numbers: Any = None) -> Tuple[str, Optional[Dict[str, Any]]]:
    """The model's answer of a route's response and what was masked in it: the JSON as the route answered, without
    what the tool omits, or for a refusal or a failure {status, message} (an error beside them unless the route said
    the thing is not there), each masked by the rules every tool answer goes through."""
    from app.services import redact

    data = _data(text)
    if 200 <= status < 300:
        value: Any = _without(data, tool.omit) if data is not None else {"status": "done"}
    else:
        value = _failure(status, text, data)
    masked, stats = redact.redact_object(value, redact.from_env(), numbers=numbers)
    answer = json.dumps(masked, ensure_ascii=False, separators=(",", ":"))
    if len(answer) > MAX_ANSWER_CHARS:
        answer = answer[:MAX_ANSWER_CHARS] + f"\n... (cut: the answer was {len(answer)} characters)"
    return answer, stats.as_dict()


# What an approved write's outcome keeps: at most this many changed paths, each text cut to this many characters.
_OUTCOME_PATHS = 100
_OUTCOME_CHARS = 200


def document_of(data: Any) -> Optional[Dict[str, Any]]:
    """The document a module's answer names: the answer when it has metadata, else its first member that is an object
    with metadata (a dashboard's envelope, {"dashboard": {...}, ...})."""
    if not isinstance(data, dict):
        return None
    if isinstance(data.get("metadata"), dict):
        return data
    return next((v for v in data.values() if isinstance(v, dict) and isinstance(v.get("metadata"), dict)), None)


LOCKED_MESSAGE = ("The dashboard is locked (spec.ext.editable is false), so the server refuses every change to it. "
                  "Nothing was changed and the user got no card: tell the user to unlock it first: while a dashboard is locked its page shows an Unlock button.")


# can_edit false of a dashboard that is view only for others: said before the lock, which the person could not take off
VIEW_ONLY_MESSAGE = ("The dashboard is view only for others: only its owner or an administrator changes it, so the server refuses this change. "
                     "Nothing was changed and the user got no card: tell the user to ask the owner or an administrator, or to save a copy of their own.")


def is_view_only(envelope: Any) -> bool:
    """True when the dashboards service said this person may not edit the dashboard because of its edit_access (a
    service without the field says nothing)."""
    return (isinstance(envelope, dict) and envelope.get("can_edit") is False
            and envelope.get("edit_access") not in (None, "inherit"))


# the writes the lock holds back: the server answers 409 dashboard_locked for each, a restore of a version that is more than the unlock included
LOCKED_WRITES = ("dashboards_patch", "dashboards_restore")


def is_locked(document: Optional[Dict[str, Any]]) -> bool:
    """True when the document holds spec.ext.editable: false, the lock the dashboards service answers 409 dashboard_locked for."""
    spec = document.get("spec") if isinstance(document, dict) else None
    ext = spec.get("ext") if isinstance(spec, dict) else None
    return isinstance(ext, dict) and ext.get("editable") is False


def _short(value: Any) -> Any:
    return value[:_OUTCOME_CHARS] if isinstance(value, str) else value


def outcome_of(tool: ModuleTool, args: Any, status: int, text: str, numbers: Any = None) -> Tuple[str, Optional[Dict[str, Any]]]:
    """What an approved write did, as answer_of answers: the message the conversation keeps of the run and later turns
    read as history, and the card's result. It holds the document's id, title, version and cluster, the paths the call's
    operations named, the numbers of what else the route reported (an import's report), and done, or the refusal or the
    failure as answer_of gives it; never the document, whose other text people wrote (docs/ai-alerts.md "Planted
    instructions")."""
    from app.services import redact

    data = _data(text)
    if not 200 <= status < 300:
        value: Dict[str, Any] = _failure(status, text, data)
    else:
        value = {"status": "done"}
        document = document_of(data)
        metadata = document["metadata"] if document is not None else {}
        for key in ("id", "title", "version"):
            if isinstance(metadata.get(key), (str, int)) and not isinstance(metadata.get(key), bool):
                value[key] = _short(metadata[key])
        scope = metadata.get("scope")
        if isinstance(scope, dict) and isinstance(scope.get("cluster"), str):
            value["cluster"] = _short(scope["cluster"])
        operations = args.get("operations") if isinstance(args, dict) else None
        changed = [{k: _short(op[k]) for k in ("op", "from", "path") if isinstance(op.get(k), str)}
                   for op in operations if isinstance(op, dict)] if isinstance(operations, list) else []
        if changed:
            value["changed"] = changed[:_OUTCOME_PATHS]
            if len(changed) > _OUTCOME_PATHS:
                value["changed_total"] = len(changed)
        for name, member in (data.items() if isinstance(data, dict) else ()):
            if member is document or not isinstance(member, dict):
                continue
            counts = {k: (len(v) if isinstance(v, list) else v) for k, v in member.items()
                      if isinstance(v, list) or (isinstance(v, int) and not isinstance(v, bool))}
            if counts:
                value[_short(name)] = counts
    masked, stats = redact.redact_object(value, redact.from_env(), numbers=numbers)
    return json.dumps(masked, ensure_ascii=False, separators=(",", ":")), stats.as_dict()


def changed_cluster(outcome: Any) -> Optional[str]:
    """The cluster of the document an approved write's outcome (outcome_of) names, or None."""
    data = _data(outcome) if isinstance(outcome, str) else None
    cluster = data.get("cluster") if isinstance(data, dict) and data.get("status") == "done" else None
    return cluster if isinstance(cluster, str) and cluster else None


PROVISIONED_MESSAGE = ("The dashboard is kept from files, so the server refuses every change to it. Nothing was "
                       "changed and the user got no card: tell the user to change the file it comes from, or offer to "
                       "save a copy and change that.")


def is_provisioned(answer: Any) -> bool:
    """True when the read's answer (the envelope round the document) says it is kept from files."""
    return isinstance(answer, dict) and isinstance(answer.get("provisioned"), dict)


def read_of(tool: ModuleTool) -> Optional[ModuleTool]:
    """The module's read of what a write changes, for a write whose body does not carry the chat's cluster: its tool
    that GETs the same path (dashboards_get for dashboards_patch), or None."""
    if tool.cluster or not _PATH_PARAMETER.search(tool.path):
        return None
    # A restore changes the dashboard its path names before /versions/{version}/restore.
    paths = (tool.path, tool.path.removesuffix("/versions/{version}/restore"))
    return next((t for p in paths for t in tools_of(tool.module) if t.method == "GET" and t.path == p), None)


async def changed_document(tool: ModuleTool, args: Any, *, authorization: Optional[str], cluster: str,
                           numbers: Any = None) -> Tuple[str, Optional[str], Optional[Dict[str, Any]]]:
    """card_cluster's answer and, for a write whose path names what it changes, what the module's read of that path
    answered, a dashboard's envelope with its owner (None for a write whose body carries the chat's cluster, and when no
    card is made); document_of reads its document."""
    from app.services.http_shared import ScopedClient

    try:
        request_of(tool, args, cluster)
        read = read_of(tool)
        if read is None:
            return cluster, None, None
        path, _query, _body = request_of(read, args, cluster)
    except ToolInputError as e:
        return cluster, json.dumps({"error": str(e)}, ensure_ascii=False), None
    headers = {"Authorization": authorization.strip()} if authorization and authorization.strip() else {}
    try:
        response = await ScopedClient(GATEWAY_URL, timeout=TIMEOUT_SECONDS, headers=headers).request("GET", path)
    except Exception as e:  # the gateway did not answer: the write would not either
        return cluster, json.dumps({"error": f"could not read what the write changes ({type(e).__name__})"}, ensure_ascii=False), None
    if not 200 <= response.status_code < 300:
        return cluster, answer_of(read, response.status_code, response.text, numbers)[0], None
    data = _data(response.text)
    document = document_of(data)
    if tool.name in LOCKED_WRITES and is_view_only(data):
        return cluster, json.dumps({"status": "view_only", "message": VIEW_ONLY_MESSAGE}, ensure_ascii=False), None
    if tool.name in LOCKED_WRITES and is_provisioned(data):
        return cluster, json.dumps({"status": "provisioned", "message": PROVISIONED_MESSAGE}, ensure_ascii=False), None
    if tool.name in LOCKED_WRITES and is_locked(document):
        return cluster, json.dumps({"status": "locked", "message": LOCKED_MESSAGE}, ensure_ascii=False), None
    scope = document["metadata"].get("scope") if document is not None else None
    named = scope.get("cluster") if isinstance(scope, dict) else None
    return (named if isinstance(named, str) and named else cluster), None, (data if document is not None else None)


async def card_cluster(tool: ModuleTool, args: Any, *, authorization: Optional[str], cluster: str,
                       numbers: Any = None) -> Tuple[str, Optional[str]]:
    """(the cluster the approval card of a write names, None), or (the chat's cluster, the answer for the model) when
    no card is made. A write whose body carries the chat's cluster changes that cluster's; another changes what its path
    names, and the module's read of that path, as the person, answers its cluster (a dashboard's scope; the chat's for a
    dashboard of every cluster). Arguments that make no call of the route, and a read the module refuses or that fails,
    make no card."""
    named, answer, _document_read = await changed_document(tool, args, authorization=authorization, cluster=cluster,
                                                           numbers=numbers)
    return named, answer


NOT_FOUND = "No dashboard has this id"  # dashboards-service's words for a dashboard the person does not read
# the reads of a dashboard's history: they answer no scope of the dashboard, so it is asked for first
HISTORY_READS = ("dashboards_versions", "dashboards_version_get")


def not_readable(scope: Any, readable: Optional[Callable[[str], bool]]) -> bool:
    """A dashboard scoped to a cluster the caller's way in does not reach (`readable`, the MCP server's: ai.mcp.use
    there). A dashboard of no one cluster ("", "*") is not held to it."""
    named = scope.get("cluster") if isinstance(scope, dict) else None
    return readable is not None and isinstance(named, str) and named not in ("", "*") and not readable(named)


def refused(scope: Any, readable: Optional[Callable[[str], bool]]) -> bool:
    """not_readable, for a read that is then answered as not found: the cluster goes on `readable.refused` where it has
    one, so the caller can tell this refusal from the module's own 404, whose words are the same."""
    if not not_readable(scope, readable):
        return False
    getattr(readable, "refused", []).append(scope["cluster"])
    return True


def hide_panels(document: Any, readable: Optional[Callable[[str], bool]]) -> bool:
    """Leaves of each panel that shows a library panel of a cluster not readable only that it is missing: no name, no
    query. The module names the cluster where it filled the panel in (a dashboard of every cluster). True when one was."""
    spec = document.get("spec") if isinstance(document, dict) else None
    panels = spec.get("panels") if isinstance(spec, dict) else None
    hidden = False
    for key, panel in list(panels.items()) if isinstance(panels, dict) else []:
        ref = panel.get("libraryPanel") if isinstance(panel, dict) else None
        if isinstance(ref, dict) and not_readable(ref, readable):
            panels[key] = {**{k: panel[k] for k in ("kind", "repeat", "show") if k in panel},
                           "libraryPanel": {"id": ref.get("id"), "missing": True}}
            hidden = True
    return hidden


def _hidden(statuses: Optional[List[int]]) -> Tuple[str, None]:
    """The answer of a dashboard not_readable: not found, as the module answers a read it refuses."""
    if statuses is not None:
        statuses.append(404)
    return json.dumps({"status": "not_found", "message": NOT_FOUND}, ensure_ascii=False, separators=(",", ":")), None


def _readable_hits(data: Dict[str, Any], readable: Callable[[str], bool]) -> Dict[str, Any]:
    """A search's answer without the dashboards, saved searches, library panels and library variables of a cluster that is
    not readable."""
    out = dict(data)
    for key, scope_of in (("items", lambda r: r.get("scope")), ("saved_views", lambda r: r), ("library_panels", lambda r: r),
                          ("library_variables", lambda r: r)):
        if isinstance(out.get(key), list):
            out[key] = [r for r in out[key] if isinstance(r, dict) and not not_readable(scope_of(r), readable)]
    if out.get("library_variables") == []:  # named only when there is one, as the module answers
        del out["library_variables"]
    if "total" in out and isinstance(out.get("items"), list):
        out["total"] = len(out["items"])
    return out


async def call(tool: ModuleTool, args: Any, *, authorization: Optional[str], cluster: str,
               numbers: Any = None, approved: bool = False, statuses: Optional[List[int]] = None,
               readable: Optional[Callable[[str], bool]] = None) -> Tuple[str, Optional[Dict[str, Any]]]:
    """Calls the tool's route through the gateway as the person whose Authorization this is: the answer for the model
    and what was masked in it, or for a write the person approved what it did (outcome_of), which the conversation keeps
    in place of the answer. `statuses`, when given, gets the route's status code (400 for an input the route was never
    sent), so a caller that audits the call can tell a refusal from an answer. `readable`, when given, holds a read of
    a dashboard to the clusters it answers yes for (not_readable): one more read, of the dashboard's scope, for the
    history reads."""
    from app.services.http_shared import ScopedClient

    if tool.name == "dashboards_panel_query":
        # Reads the dashboard through its route, then runs the panel's queries through the query pool, both as the person.
        import time

        from app.services.ai import dashboard_panel_query

        return await dashboard_panel_query.run(tool, args, authorization=authorization, cluster=cluster, now=time.time(),
                                               numbers=numbers, statuses=statuses, readable=readable)
    if tool.name in ("dashboards_panel_state", "dashboards_analysis"):
        # Worked out by code from the dashboard and the query pool's reads, both as the person (dashboard_panel_state).
        import time

        from app.services.ai import dashboard_panel_state

        run = dashboard_panel_state.run_state if tool.name == "dashboards_panel_state" else dashboard_panel_state.run_analysis
        return await run(tool, args, authorization=authorization, cluster=cluster, now=time.time(), numbers=numbers,
                         statuses=statuses, readable=readable)
    try:
        path, query, body = request_of(tool, args, cluster)
    except ToolInputError as e:
        if statuses is not None:
            statuses.append(400)
        return json.dumps({"error": str(e)}, ensure_ascii=False), None
    headers = {"Authorization": authorization.strip()} if authorization and authorization.strip() else {}
    client = ScopedClient(GATEWAY_URL, timeout=TIMEOUT_SECONDS, headers=headers)
    kwargs: Dict[str, Any] = {}
    if query:
        kwargs["params"] = query
    if body is not None:
        kwargs["json"] = body
    if readable is not None and tool.name == "dashboards_versions":
        kwargs["params"] = {**kwargs.get("params", {}), "with_cluster": "1"}  # the module names each version's cluster
    if readable is not None and tool.name in HISTORY_READS:
        head = await client.request("GET", path.split("/versions")[0] + "/scope")
        if not 200 <= head.status_code < 300:
            if statuses is not None:
                statuses.append(head.status_code)
            return answer_of(tool, head.status_code, head.text, numbers)
        data = _data(head.text)
        if not isinstance(data, dict) or not isinstance(data.get("scope"), dict) or refused(data["scope"], readable):
            return _hidden(statuses)
    response = await client.request(tool.method, path, **kwargs)
    text = response.text
    if readable is not None and 200 <= response.status_code < 300:
        if tool.name in ("dashboards_get", "dashboards_version_get"):
            data = _data(text)
            document = document_of(data)
            if document is None or refused(document["metadata"].get("scope"), readable):
                return _hidden(statuses)
            if hide_panels(document, readable):
                text = json.dumps(data, ensure_ascii=False)
        elif tool.name == "dashboards_search":
            data = _data(text)
            if not isinstance(data, dict):
                return _hidden(statuses)
            text = json.dumps(_readable_hits(data, readable), ensure_ascii=False)
        elif tool.name == "dashboards_versions":
            # as the module's own list does by the person's read permission: a version of a cluster that is not
            # readable is left out whole. A version that names no cluster at all is left out too.
            data = _data(text)
            if not isinstance(data, dict) or not isinstance(data.get("items"), list):
                return _hidden(statuses)
            data["items"] = [v for v in data["items"] if isinstance(v, dict) and "cluster" in v and not not_readable(v, readable)]
            text = json.dumps(data, ensure_ascii=False)
    if statuses is not None:
        statuses.append(response.status_code)
    if approved:
        return outcome_of(tool, args, response.status_code, text, numbers)
    return answer_of(tool, response.status_code, text, numbers)
