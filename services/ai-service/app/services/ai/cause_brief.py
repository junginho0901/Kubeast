"""ai.causeMode's incident brief: what the server reads for a cause question in AI Chat before the first model call.

A chat question in the cause question mode (cause_mode.chat_turn) gets, before its first model call, a fixed set of reads
made through the chat's own call path (streaming._call_tool): as the user, through the same permission tables, each with
its ai.tool.call audit row (iteration 0) and its tool block on screen, counted by the mode's axes and read by its checks
as call 0. Their answers are put together here as one tool result, call 0, which the model reads after the question as the
investigator's step 0 is read (tool_turn.server_calls):

1. the issue check's root-cause candidates and summary for the question's scope — the namespace or the workload the
   question names, else the cluster as the user may see it (the issues answer of the mode, tool-server issues_shape.go);
2. for each of the K first candidates, what changed near its start with the fields that changed (the timeline's changes
   view: template field names, the keys of env, labels and annotations, images, the manager; issues' changed_near; else
   the events view's rollouts, which give images only), each linked by how the changed object relates to the candidate
   (LINKS); a change in the same window that relates to none of them is listed apart, as time overlap only;
3. each candidate's objects: the workload that owns its pods, the Services and NetworkPolicies that select them, the
   ConfigMaps, Secrets and claims they use (names only), the nodes they run on and its recent Warning events
   (resource_graph and the events view);
4. what could not be read and why (a refusal, a time-out, a view or a tool that is off, the read budget).

Rules: at most MAX_READS reads within BRIEF_SECONDS, each within READ_SECONDS; the brief fits the call's tool result
length (limits.tool_result_chars, 12,000 in the mode) with or without ai.toolResultsJSON's object around it, cutting
from its least decisive end (fit); text a cluster wrote (a message, an event's, an error a read answered with) is only
in the fields the tools gave it in, inside this one tool result, and the server's own words (the header, the scope, the
links and their legend, from_start, the notes) hold none of it; a brief that cannot be built (issues not offered,
refused or failed) leaves the turn as without it. On a Claude subscription, where Claude Code fills tool results only for
its own calls, the same tool result follows the question in the request Claude Code starts from, between the markers of
tool_turn.tool_results_text (tool_turn.with_results).

With ai.causeBriefPath (AI_CAUSE_BRIEF_PATH, off by default) the brief also gives the request path of the workload the
question names, else of the first candidate (Plan._path): the Services in front of it, and the Services its environment
names as hosts it calls (scheme://host, host:port), each with the pods it selects and how many are ready, the
NetworkPolicies that select them, their recent Warning events and the changes near the start, and a DNS candidate when the
issue check has one. It reads PATH_READS more at most, within the same time: the workload's spec (k8s_get_resource_yaml,
else k8s_describe_resource) and the objects of one more namespace a host names when the brief knows that namespace. Only
names a read listed as a Service go into the path, never a value of the environment; the candidates given are then
K_WITH_PATH. Off, the brief is what it was to the byte.
"""
from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional, Sequence

from app.services.ai import cause_verify
from app.services.owned_names import owned

# The tool call 0 is given as: its first read's, which every brief has and the turn offers. The investigator's step 0
# names offered tools only too: a provider may hold a call in the history to the tools the request offers.
CALL_TOOL = "issues"

# How many candidates get their changes and objects. The issues answer of the mode puts the object at fault in its first
# three entries in 15 of 16 synthetic cluster states (W4's fixtures); one candidate with its linked changes and its
# objects takes about 1,500 to 2,500 characters, so three fit beside the summary, the time overlap list, the symptoms and
# the not-read list within 12,000, and two when the brief is cut to 6,000.
K = 3
# Reads: issues; the changes view and the events view (Warning events and rollouts) of the question's namespace, or of
# every namespace the user reads; the changes view once more in one named namespace, where it also lists NetworkPolicy
# and Service writes and replica counts (a webhook's backend, else the namespace the question is about, else the first
# candidate's); and the resource graph of at most NS_MAX namespaces of the candidates. Seven reads at most, about what
# the model reads itself in its first two or three rounds.
NS_MAX = 3
MAX_READS = 7
# Seconds: a read past READ_SECONDS waits on a slow API server, where the model's own reads would wait as long; the whole
# brief keeps within BRIEF_SECONDS so the first model call is not held longer than a few slow reads.
BRIEF_SECONDS = 15.0
READ_SECONDS = 8.0

NEAR_BEFORE = cause_verify.NEAR_BEFORE   # a change up to two hours before a candidate's start can be its cause
SLACK = cause_verify.SLACK               # a minute after the start still counts as at it
AT_START = timedelta(seconds=30)         # "at the start", as issues' changed_near says it (k8s-service nearSlack)
PROMOTE = timedelta(minutes=30)          # a linked change this close before the start puts its candidate first
WINDOW_DEFAULT = timedelta(hours=6)      # the window read when no start is known
WINDOW_MAX = timedelta(hours=24)         # the timeline reads no further back
CHANGES_PER_CANDIDATE = 4
OVERLAP_MAX = 8
SYMPTOMS_MAX = 8
FIELDS_PER_CHANGE = 5
KEYS_PER_FIELD = 4
MESSAGE_CHARS = 200
WARNING_REASONS = 3
NAMES_PER_LIST = 5
# ai.causeBriefPath: the reads the path adds (the workload's spec, one more namespace's objects), the candidates given
# beside it (the path takes about one candidate's room), the Services it lists on each side and its changes and warnings
# per Service.
PATH_READS = 2
K_WITH_PATH = 2
PATH_HOPS = 4
PATH_CHANGES = 2
PATH_HOSTS = 20
PATH_HEAD = (" path: the request path of the workload the question names (else of the first candidate): the Services in "
             "front of it and the Services its environment names as hosts it calls, each with the pods it selects, how many "
             "are ready, the NetworkPolicies that select them, recent Warning events and changes near the start. An error "
             "spreads back to the workload that calls: a Service it calls that fails is a lead to read, not a cause.")

HEAD = ("The server's incident brief for this question, call 0: read as the user before the first model call, from issues "
        "and the reads after it, each a call of its own in the audit log; issues called again answers in its own shape. "
        "candidates: the issue check's root-cause candidates for this question, most decisive first; under each, changes "
        "near its start with the fields that changed and how the changed object relates to it (link), and its objects. "
        "time_overlap_only: changes in the same window that relate to none of them. A candidate is a lead, not a cause: "
        "read it with the tools before you name it, and read wider where not_read says something could not be read.")

# How a changed object relates to a candidate.
LINKS = {
    "itself": "the candidate itself",
    "workload": "the workload that owns its pods",
    "config": "a ConfigMap, Secret or claim its pods use",
    "selects_it": "a Service that selects its pods",
    "policy": "a NetworkPolicy that selects its pods",
    "selected": "a workload whose pods it selects",
    "used_by": "a workload whose pods use it",
    "node": "a node its pods run on",
    "backend": "the Service its admission webhook calls, or that Service's workload",
    "pod_labels": "a workload of its namespace whose pod labels changed while it selects no pod",
}

_WORKLOAD_KINDS = ("Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob")
_CLUSTER_KINDS = ("Node", "PersistentVolume", "StorageClass", "ValidatingWebhookConfiguration",
                  "MutatingWebhookConfiguration", "Namespace", "PriorityClass", "ClusterRole")
_NAME = r"[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?"
_NAME_RE = re.compile(_NAME)
_WORDS = re.compile(r"[a-z0-9][-a-z0-9.]*[a-z0-9]|[a-z0-9]")
# A namespace the question names: "namespace shop", "ns: shop", "-n shop", "in the shop namespace", "shop 네임스페이스".
_NS_WORD = r"(?<![-a-z0-9])(?:namespace|ns)(?![-a-z0-9])"
_NS_SAID = (
    re.compile(_NS_WORD + r"\s*[:=]\s*[`'\"]?(" + _NAME + r")"),
    re.compile(_NS_WORD + r"\s+[`'\"]?(" + _NAME + r")[`'\"]?(?=$|[\s,.?!)])"),
    re.compile(r"(?:^|\s)-n\s+[`'\"]?(" + _NAME + r")"),
    re.compile(r"(?<![-a-z0-9])[`'\"]?(" + _NAME + r")[`'\"]?\s+" + _NS_WORD),
    re.compile(r"(?<![-a-z0-9])[`'\"]?(" + _NAME + r")[`'\"]?\s*(?:네임스페이스|네임 스페이스|이름공간)"),
)
_KIND_NS_NAME = re.compile(r"(?<![\w./-])([a-z]+)/(" + _NAME + r")/(" + _NAME + r")(?![\w-])")
# Words a pattern above can catch that name no namespace.
_NOT_NAMES = frozenset((
    "a", "an", "the", "is", "are", "was", "were", "be", "has", "have", "in", "of", "on", "at", "to", "for", "my", "our",
    "your", "this", "that", "these", "those", "which", "what", "every", "each", "all", "any", "some", "one", "it", "its",
    "and", "or", "but", "with", "from", "default-ish", "why", "how", "where", "when", "who", "same", "other", "another",
    "pod", "pods", "service", "services", "deployment", "deployments", "node", "nodes", "cluster", "namespace",
    "namespaces", "ns", "app", "apps", "not", "no", "yes", "please", "check", "look", "see", "find", "is-it",
    # verbs that follow "namespace" in a question ("the namespace keeps failing")
    "keep", "keeps", "kept", "crash", "crashes", "crashing", "fail", "fails", "failing", "failed", "restart", "restarts",
    "restarting", "seem", "seems", "looks", "got", "gets", "went", "goes", "stopped", "stops", "will", "would", "should",
    "can", "could", "did", "does", "do", "doesnt", "cant", "wont", "isnt", "arent", "has-no", "had", "says", "shows",
))
# The backend of an admission webhook in its failure message: https://<service>.<namespace>.svc[:port]/…
_WEBHOOK_SERVICE = re.compile(r"https?://(" + _NAME + r")\.(" + _NAME + r")\.svc(?:\.[a-z.]+)?(?::\d+)?/")
# The ConfigMap or Secret a kubelet message names.
_CONFIG_SAID = (
    re.compile(r"\bin ConfigMap (" + _NAME + r")/(" + _NAME + r")"),
    re.compile(r"\b(configmap|secret) \"(" + _NAME + r")\" not found", re.I),
)
_RESTART = "container restarted"


# ---------------------------------------------------------------------------------------------------------------------
# Small readers

def _time(value: Any) -> Optional[datetime]:
    return cause_verify._time(value)


def _stamp(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def path_on() -> bool:
    """AI_CAUSE_BRIEF_PATH (chart ai.causeBriefPath, off by default, nothing without ai.causeMode), read with the one switch
    rule (app/services/switch.py)."""
    from app.services import switch

    return switch.env_on("AI_CAUSE_BRIEF_PATH")


def current_state_on() -> bool:
    """AI_CAUSE_CURRENT_STATE_FIRST (chart ai.causeCurrentStateFirst, nothing without ai.causeMode): each candidate's pods in the
    brief are a table of how they are now (ready, status, node; a group of pods its count and how many restarted), up to
    CURRENT_PODS_MAX of them, read from the resource graph the brief already holds."""
    from app.services import switch
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_CURRENT_STATE_FIRST") and cause_mode.on()


# How many pods of a candidate the table of current state names.
CURRENT_PODS_MAX = 6


def _current_pod(n: dict) -> str:
    """One row of the table: a pod as "name ready status on node", a group of pods as "N pods status, M restarted"."""
    if n.get("group"):
        row = f"{n.get('count')} pods {n.get('status') or ''}".strip()
        return row + (f", {n['restarted']} restarted" if n.get("restarted") else "")
    row = " ".join(str(x) for x in (n.get("name"), n.get("ready"), n.get("status")) if x)
    return row + (f" on {n['nodeName']}" if n.get("nodeName") else "")


# A host an environment value calls: scheme://host or host:port (cause_object reads the same values for its checks), each
# label as DNS writes it, so a value is read in time linear in its length.
_HOST_LABEL = r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?"
_ENV_HOST = re.compile(r"(?:(?<=://)|(?<![-\w.@:/]))(" + _HOST_LABEL + r"(?:\." + _HOST_LABEL + r")*)(?::\d{2,5}(?!\d)|(?=/))",
                       re.I)
_CALLS_OUT = re.compile(r"://|:\d{2,5}(?!\d)")


def env_hosts(tool: str, text: str) -> list[tuple[str, str]]:
    """The hosts a workload's spec read (a YAML or JSON read, or describe's Environment sections) calls in its environment
    values, each (its first label, its second label but svc or ""), at most PATH_HOSTS, in the order they come."""
    from app.services import cause_object

    if tool == "k8s_describe_resource":
        values = cause_object._describe_env(text or "")
    else:
        values = [m.group(1) for m in cause_object._YAML_VALUE.finditer(text or "")] + \
            cause_object._JSON_VALUE.findall(text or "")
    out: list[tuple[str, str]] = []
    for value in values:
        value = value.strip().strip("\"'")[:2000]
        if not _CALLS_OUT.search(value):
            continue
        for m in _ENV_HOST.finditer(value):
            labels = m.group(1).lower().split(".")
            host = (labels[0], labels[1] if len(labels) > 1 and labels[1] != "svc" else "")
            if host[0].isdigit() or host[0] == "localhost" or host in out:
                continue
            out.append(host)
            if len(out) >= PATH_HOSTS:
                return out
    return out


def _is_name(value: Any) -> bool:
    return isinstance(value, str) and bool(_NAME_RE.fullmatch(value))


def _short(value: Any, chars: int = MESSAGE_CHARS) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= chars else text[: chars - 1] + "…"


def _span(delta: timedelta) -> str:
    seconds = int(abs(delta.total_seconds()))
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    if hours:
        return f"{hours}h{minutes}m" if minutes else f"{hours}h"
    if minutes:
        return f"{minutes}m{secs}s" if secs else f"{minutes}m"
    return f"{secs}s"


def from_start(when: Optional[datetime], start: Optional[datetime]) -> str:
    """How far a change is from a candidate's start, in the words of issues' changed_near."""
    if when is None or start is None:
        return "start not known"
    delta = start - when
    if abs(delta) <= AT_START:
        return "at the start"
    return f"{_span(delta)} before" if delta > timedelta(0) else f"{_span(delta)} after"


def _key(kind: Any, namespace: Any, name: Any) -> tuple[str, str, str]:
    kind = str(kind or "")
    return (kind, "" if kind in _CLUSTER_KINDS else str(namespace or ""), str(name or ""))


def _said(key: tuple[str, str, str]) -> str:
    return "/".join(p for p in key if p)


def _parse(text: Any) -> Any:
    if isinstance(text, (dict, list)):
        return text
    try:
        return json.loads(text) if isinstance(text, str) else None
    except ValueError:
        return None


# ---------------------------------------------------------------------------------------------------------------------
# The question's scope

def question_names(question: str) -> tuple[str, list[str]]:
    """The namespace the question names by a word that says so ("" when none) and the words that may be object names."""
    text = (question or "").lower()
    namespace = ""
    for pattern in _NS_SAID:
        for m in pattern.finditer(text):
            if m.group(1) not in _NOT_NAMES and _is_name(m.group(1)):
                namespace = m.group(1)
                break
        if namespace:
            break
    if not namespace:
        for m in _KIND_NS_NAME.finditer(text):
            if cause_verify.kind_of(m.group(1)):
                namespace = m.group(2)
                break
    words = []
    for w in _WORDS.findall(text):
        if len(w) >= 3 and w not in _NOT_NAMES and _is_name(w) and w not in words:
            words.append(w)
    return namespace, words


# ---------------------------------------------------------------------------------------------------------------------
# The issues answer

@dataclass
class Entry:
    """One entry of the issues answer: a root-cause candidate (why) or a symptom, as the mode's answer groups its rows."""
    data: dict
    order: int
    candidate: bool

    @property
    def key(self) -> tuple[str, str, str]:
        d = self.data
        if d.get("kind") and d.get("name"):
            return _key(d.get("kind"), d.get("namespace"), d.get("name"))
        ref = cause_verify.parse_ref(d.get("id"))
        return _key(cause_verify.KINDS.get(ref.kind, ""), ref.namespace, ref.name)

    @property
    def id(self) -> str:
        return str(self.data.get("id") or _said(self.key))

    def pods(self) -> list[str]:
        d = self.data
        names = [p for p in d.get("pod_names") or [] if _is_name(p)]
        if self.key[0] == "Pod":
            names.insert(0, self.key[2])
        return names

    def owner(self) -> Optional[tuple[str, str, str]]:
        owner = self.data.get("owner")
        if isinstance(owner, str) and owner:
            ref = cause_verify.parse_ref(owner)
            if ref.name and ref.kind:
                return _key(cause_verify.KINDS[ref.kind], ref.namespace or self.key[1], ref.name)
        return None

    def start(self) -> Optional[datetime]:
        return cause_verify._row_start(self.data)


def entries_of(issues: Any) -> tuple[list[Entry], dict]:
    """The candidates, then the symptoms, of an issues answer, and its summary; an answer of the old form (a tool-server
    without the mode's shape) gives its critical and warning rows as candidates in their order."""
    if not isinstance(issues, dict):
        return [], {}
    out: list[Entry] = []
    if isinstance(issues.get("candidates"), list) or isinstance(issues.get("symptoms"), list):
        for d in issues.get("candidates") or []:
            if isinstance(d, dict):
                out.append(Entry(d, len(out), True))
        for d in issues.get("symptoms") or []:
            if isinstance(d, dict):
                out.append(Entry(d, len(out), False))
        summary = issues.get("summary") if isinstance(issues.get("summary"), dict) else {}
        return out, summary
    for d in issues.get("issues") or []:
        if isinstance(d, dict) and d.get("severity") in ("critical", "warning") and d.get("kind") != "Collector":
            out.append(Entry(d, len(out), True))
    return out, {"counts": issues.get("counts")} if issues.get("counts") else {}


# ---------------------------------------------------------------------------------------------------------------------
# The resource graph

class Graph:
    """One namespace's resource_graph answer, by its edges: owns, selects, mounts, network_policy, routes."""

    def __init__(self, data: Any, around: Sequence[str] = ()):
        """around = the objects ("Kind/name") the read named, whose mounts lines a cut answer keeps first."""
        data = data if isinstance(data, dict) else {}
        self.asked = tuple(around)
        self.nodes: dict[str, dict] = {}
        for n in data.get("nodes") or []:
            if isinstance(n, dict) and isinstance(n.get("id"), str):
                self.nodes[n["id"]] = n
        self.out: dict[tuple[str, str], list[str]] = {}
        self.into: dict[tuple[str, str], list[str]] = {}
        for e in data.get("edges") or []:
            if not isinstance(e, dict):
                continue
            s, t, kind = str(e.get("source") or ""), str(e.get("target") or ""), str(e.get("type") or "")
            self.out.setdefault((kind, s), []).append(t)
            self.into.setdefault((kind, t), []).append(s)
        # a cut answer drops nodes apart from lines: an object only a line's end names is read from its id
        self.ends = {i for index in (self.out, self.into) for _kind, i in index
                     if i not in self.nodes and i.count("/") >= 2 and not i.startswith("group:")}
        # of those, the lines that say the object is there: a route, a scale target or a slice may name one that is not
        proven = {("owns", True), ("owns", False), ("selects", True), ("selects", False), ("mounts", False), ("mounts", True)}
        self.proven = {i for index, as_source in ((self.out, True), (self.into, False)) for kind, i in index
                       if (kind, as_source) in proven and i in self.ends}
        self.truncated = bool(data.get("truncated"))
        total = data.get("edges_total")  # tool-server cuts objects and lines apart
        self.lines_cut = isinstance(total, int) and total > len(data.get("edges") or [])
        self.forbidden = [k for k in data.get("forbidden_kinds") or [] if isinstance(k, str)]
        self._listed = data.get("counts_by_kind") if isinstance(data.get("counts_by_kind"), dict) else None  # before the cut
        # a cut answer drops mounts and policy lines after what a Service selects: one of them left, the selects are whole
        self.selects_whole = not self.truncated or any(kind in ("mounts", "network_policy") for kind, _ in self.out)

    def holds_all(self, kind: str) -> bool:
        """Whether every object of a kind is among the nodes: it was listed, and none of it was cut (a cut answer still
        counts each kind)."""
        if any(k.split(" (")[0] == kind for k in self.forbidden):
            return False
        here = sum(1 for n in self.nodes.values() if n.get("kind") == kind)
        return not self.truncated or self._listed is not None and self._listed.get(kind, 0) <= here

    def node(self, node_id: str) -> dict:
        if node_id in self.nodes or node_id not in self.ends:
            return self.nodes.get(node_id) or {}
        kind, ns, name = node_id.split("/", 2)
        return {"id": node_id, "kind": kind, "namespace": ns, "name": name}

    def only_asked(self, mounted: Sequence[str]) -> bool:
        """Whether every object the pods of an answer with lines cut mount is one the read named: the others may be cut."""
        said = [self.node(i) for i in mounted]
        return self.lines_cut and bool(said) and all(f"{n.get('kind')}/{n.get('name')}" in self.asked for n in said)

    def id_of(self, key: tuple[str, str, str]) -> Optional[str]:
        kind, ns, name = key
        for candidate in (f"{kind}/{ns}/{name}", f"{kind}//{name}"):
            if candidate in self.nodes or candidate in self.proven:
                return candidate
        return None

    def key_of(self, node_id: str) -> tuple[str, str, str]:
        n = self.node(node_id)
        return _key(n.get("kind"), n.get("namespace"), n.get("name"))

    def pods_of(self, node_id: str, depth: int = 0) -> list[str]:
        out = []
        for t in self.out.get(("owns", node_id), []):
            kind = self.node(t).get("kind")
            if kind == "Pod":
                out.append(t)
            elif depth < 2:
                out.extend(self.pods_of(t, depth + 1))
        return out

    def owner_of(self, node_id: str) -> Optional[str]:
        seen = node_id
        for _ in range(3):
            up = self.into.get(("owns", seen), [])
            if not up:
                break
            seen = up[0]
        return seen if seen != node_id else None

    def sources(self, edge: str, targets: Sequence[str]) -> list[str]:
        out: list[str] = []
        for t in targets:
            for s in self.into.get((edge, t), []):
                if s not in out:
                    out.append(s)
        return out

    def targets(self, edge: str, sources: Sequence[str]) -> list[str]:
        out: list[str] = []
        for s in sources:
            for t in self.out.get((edge, s), []):
                if t not in out:
                    out.append(t)
        return out


# ---------------------------------------------------------------------------------------------------------------------
# Changes

@dataclass
class Change:
    """One change as the brief gives it: from the changes view, from issues' changed_near or from a rollout."""
    key: tuple[str, str, str]
    what: str
    when: Optional[datetime]
    by: str = ""
    fields: list = field(default_factory=list)
    note: str = ""
    source: str = ""          # changes | changed_near | rollouts
    relation: str = ""        # changed_near's own relation to its row
    old: Optional[str] = None  # the view's `from` and `to` of a change that names no field (a scale, a condition)
    new: Optional[str] = None
    again: Optional[datetime] = None  # ai.causeReverted: when the same object's same field was changed next (mark_changed_again)
    reverted: bool = False            # ai.causeReverted: a later change of that field put the value before this change back

    def shown(self, start: Optional[datetime], link: str = "") -> dict:
        out: dict[str, Any] = {"when": _stamp(self.when) if self.when else None, "object": _said(self.key), "what": self.what}
        if self.again is not None:
            out["changed_again"] = _stamp(self.again)
            if self.reverted:
                out["reverted"] = True
        if self.by:
            out["by"] = self.by
        if self.fields:
            out["fields"] = _capped(self.fields, FIELDS_PER_CHANGE)
        if self.note:
            out["note"] = _short(self.note, 160)
        if link:
            out["link"] = link
        out["from_start"] = from_start(self.when, start)
        return out


_KEY_STOP = frozenset(("added", "removed", "changed", "and", "more"))


def _entries_of(ch: Change) -> list[tuple[str, Optional[str], Optional[str], Optional[frozenset]]]:
    """What a change set, as (field, from, to, keys): a line of `fields` ("name: a → b", or "name: changed KEY, KEY" for keys
    only), else, for a change that names no field but has a `to` (a scale), (what, from, to, None); else nothing: a write
    that says nothing of what it set (a ConfigMap's) is not told apart from another write of the same object."""
    out = []
    for line in ch.fields:
        name, _, rest = line.partition(":")
        rest = rest.strip()
        if " → " in rest:
            a, _, b = rest.partition(" → ")
            out.append((name, None if a.strip() in ("", "?") else a.strip(), None if b.strip() in ("", "?") else b.strip(), None))
            continue
        words = frozenset(w for w in re.findall(r"[A-Za-z0-9_./-]+", rest) if w not in _KEY_STOP and not w.isdigit())
        out.append((name, None, None, words or None))
    if not out and ch.new is not None:
        out.append((ch.what, ch.old, ch.new, None))
    return out


def _same_field(a: tuple, b: tuple) -> bool:
    if a[0] != b[0]:
        return False
    if a[3] is not None and b[3] is not None:
        return bool(a[3] & b[3])  # keys only: the same field when a key is in both
    return True


def mark_changed_again(changes: Sequence[Change]) -> None:
    """ai.causeReverted: sets `again` on each change that a later change of the same object's same field followed, to the
    time of the next such change, and `reverted` when the last later change of that field left the value that was there
    before this one (v1 → v2, v2 → v1, v1 → v2 leaves the first as it was, not reverted). A change of several fields is
    reverted only when every field it changed is seen put back; a field whose `from` is not known, or that no later change
    touched, or that holds another value, keeps the change from being reverted (it is only changed again). A write that names no field and no value is never marked; a change with no time is not marked."""
    entries = {id(ch): _entries_of(ch) for ch in changes}
    for ch in changes:
        ch.again, ch.reverted = None, False
        if ch.when is None or not entries[id(ch)]:
            continue
        later = sorted((o for o in changes if o is not ch and o.key == ch.key and o.when is not None and o.when > ch.when),
                       key=lambda o: o.when)
        back = []  # for each field: whether the last later change of it is known to have put the value back
        for mine in entries[id(ch)]:
            last = None
            for o in later:
                for theirs in entries[id(o)]:
                    if _same_field(mine, theirs):
                        ch.again = o.when if ch.again is None else min(ch.again, o.when)  # the earliest of all its fields
                        last = theirs
            back.append(mine[1] is not None and last is not None and last[2] is not None and last[2] == mine[1])
        ch.reverted = all(back)  # a change of several fields is reverted only when each of its fields is seen put back


def _keys(label: str, keys: Any) -> str:
    keys = [k for k in keys or [] if isinstance(k, str)]
    if not keys:
        return ""
    more = f" and {len(keys) - KEYS_PER_FIELD} more" if len(keys) > KEYS_PER_FIELD else ""
    return f"{label} " + ", ".join(keys[:KEYS_PER_FIELD]) + more


def field_lines(changed: Any) -> list[str]:
    """The fields of a changes view entry, one line each: an image with both, env, label and annotation keys, else the name."""
    out = []
    for f in changed or []:
        if not isinstance(f, dict) or not f.get("field"):
            continue
        name = str(f["field"]) + (f" ({f['container']})" if f.get("container") else "")
        if f.get("from") or f.get("to"):
            out.append(f"{name}: {f.get('from') or '?'} → {f.get('to') or '?'}")
            continue
        parts = [p for p in (_keys("added", f.get("keys_added")), _keys("removed", f.get("keys_removed")),
                             _keys("changed", f.get("keys_changed"))) if p]
        out.append(f"{name}: " + "; ".join(parts) if parts else name)
    return out


def changes_of_view(data: Any) -> list[Change]:
    out = []
    if not isinstance(data, dict):
        return out
    for d in data.get("changes") or []:
        if not isinstance(d, dict) or not d.get("kind") or not d.get("name"):
            continue
        what = str(d.get("what") or "")
        fields = field_lines(d.get("changed"))
        if not fields and d.get("to") is not None and what.startswith("condition "):
            fields = [f"{what[len('condition '):]}: {d.get('from', '?') if d.get('from') is not None else '?'} → {d['to']}"]
        out.append(Change(_key(d["kind"], d.get("namespace"), d["name"]), what, _time(d.get("when")), str(d.get("by") or ""),
                          fields, str(d.get("note") or ""), "changes",
                          old=None if d.get("from") is None else str(d["from"]), new=None if d.get("to") is None else str(d["to"])))
    return out


def changes_of_rows(entries: Sequence[Entry]) -> list[tuple[Entry, Change]]:
    """issues' changed_near (ai.causeDiscovery): each with the relation k8s-service found to its entry."""
    out = []
    for e in entries:
        for d in e.data.get("changed_near") or []:
            if not isinstance(d, dict) or not d.get("kind") or not d.get("name"):
                continue
            ns = e.key[1]
            out.append((e, Change(_key(d["kind"], ns, d["name"]), str(d.get("what") or ""), _time(d.get("when")),
                                  str(d.get("by") or ""), [str(f) for f in d.get("fields") or [] if isinstance(f, str)],
                                  str(d.get("note") or ""), "changed_near", str(d.get("relation") or ""))))
    return out


def changes_of_rollouts(data: Any) -> list[Change]:
    """The events view's rollouts: a revision's images against the revision before it in the window."""
    if not isinstance(data, dict):
        return []
    by: dict[tuple[str, str, str], list[dict]] = {}
    for d in data.get("rollout_history") or []:
        if isinstance(d, dict) and d.get("kind") and d.get("name"):
            by.setdefault(_key(d["kind"], d.get("namespace"), d["name"]), []).append(d)
    out = []
    for key, rows in by.items():
        rows.sort(key=lambda r: (r.get("revision") if isinstance(r.get("revision"), int) else 0))
        before = None
        for r in rows:
            images = [i for i in r.get("images") or [] if isinstance(i, str)]
            if before is None:
                fields = [f"revision {r.get('revision')}: images " + ", ".join(images[:3])] if images else []
                note = "the revision before it is outside the window: what changed is not known"
            else:
                old = [i for i in before.get("images") or [] if isinstance(i, str)]
                if old != images:
                    fields = [f"image: {', '.join(old[:3]) or '?'} → {', '.join(images[:3]) or '?'}"]
                    note = ""
                else:
                    fields = ["pod template, not the image"]
                    note = "the changes view (ai.timelineChanges) names the field"
            out.append(Change(key, "rollout", _time(r.get("created_at")), "", fields, note, "rollouts"))
            before = r
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Events

@dataclass
class WarningEvent:
    key: tuple[str, str, str]
    reason: str
    count: int
    first: Optional[datetime]
    last: Optional[datetime]
    message: str


def warnings_of(data: Any) -> list[WarningEvent]:
    out = []
    if not isinstance(data, dict):
        return out
    for d in data.get("events") or []:
        if not isinstance(d, dict) or d.get("type") not in (None, "Warning"):
            continue
        obj = d.get("involved_object") if isinstance(d.get("involved_object"), dict) else {}
        if not obj.get("kind") or not obj.get("name"):
            continue
        count = d.get("count") if isinstance(d.get("count"), int) else 1
        out.append(WarningEvent(_key(obj["kind"], obj.get("namespace"), obj["name"]), str(d.get("reason") or ""), count,
                           _time(d.get("first_seen")) or _time(d.get("timestamp")),
                           _time(d.get("last_seen")) or _time(d.get("timestamp")), str(d.get("message") or "")))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# One candidate

@dataclass
class Candidate:
    entry: Entry
    start: Optional[datetime] = None
    related: dict = field(default_factory=dict)       # key → link
    pods: list = field(default_factory=list)          # pod keys
    context: dict = field(default_factory=dict)
    changes: list = field(default_factory=list)       # (Change, link)
    warnings: list = field(default_factory=list)
    graph_read: bool = False
    no_pods_selected: bool = False

    @property
    def key(self) -> tuple[str, str, str]:
        return self.entry.key

    def linked_before(self, within: timedelta, skip_reverted: bool = False) -> bool:
        """`skip_reverted` (ai.causeReverted, at the tier that promotes): a change a later change of the same field put back
        does not count."""
        if self.start is None:
            return False
        from app.services.ai import cause_prompt_lines

        skip = skip_reverted and cause_prompt_lines.reverted_on()
        return any(ch.when is not None and self.start - within <= ch.when <= self.start + SLACK
                   and not (skip and ch.reverted) for ch, _ in self.changes)


def _owns_pod(key: tuple[str, str, str], pod: str) -> bool:
    kind, _ns, name = key
    return kind in _WORKLOAD_KINDS and owned(pod, name, kind.lower())


DEPENDS = frozenset(("config", "selects_it", "policy", "node", "backend"))


def dependencies_first(cands: Sequence[Candidate]) -> list[Candidate]:
    """An issue check candidate a candidate depends on (DEPENDS: its ConfigMap or claim, its Service, its policy, its
    node, its webhook's backend) moved before it, as the issue check puts a failing object before what waits on it."""
    out = list(cands)
    i = 0
    while i < len(out):
        c = out[i]
        deps = [d for d in out[i + 1:] if d.entry.candidate and c.related.get(d.key) in DEPENDS]
        for d in deps:
            out.remove(d)
            out.insert(i, d)
        i += 1 + len(deps)
    return out


def relate(c: Candidate, graph_of: Callable[[str], Optional[Graph]]) -> None:
    """The objects around a candidate and how each relates to it; its context from its namespace's graph when it was
    read (graph_of: a namespace's Graph, None when not read)."""
    kind, ns, name = c.key
    graph = graph_of(ns) if ns else None
    rel: dict[tuple[str, str, str], str] = {c.key: "itself"}
    entry = c.entry
    pod_ids: list[str] = []
    workloads: list[tuple[str, str, str]] = []
    if (owner := entry.owner()) is not None:
        rel.setdefault(owner, "workload")
        workloads.append(owner)
    if graph is not None:
        c.graph_read = True
        node = graph.id_of(c.key)
        if kind == "Pod" and node:
            pod_ids = [node]
            if (up := graph.owner_of(node)) is not None:
                workloads.append(graph.key_of(up))
                rel.setdefault(graph.key_of(up), "workload")
        elif kind in _WORKLOAD_KINDS and node:
            pod_ids = graph.pods_of(node)
            workloads.append(c.key)
        elif kind == "Service" and node:
            pod_ids = graph.targets("selects", [node])
            c.no_pods_selected = not pod_ids and graph.selects_whole
            for p in pod_ids:
                if (up := graph.owner_of(p)) is not None:
                    rel.setdefault(graph.key_of(up), "selected")
        elif kind in ("ConfigMap", "Secret", "PersistentVolumeClaim") and node:
            pod_ids = graph.sources("mounts", [node])
            for p in pod_ids:
                if (up := graph.owner_of(p)) is not None:
                    rel.setdefault(graph.key_of(up), "used_by")
        if not pod_ids and entry.pods():
            pod_ids = [i for p in entry.pods() if (i := graph.id_of(("Pod", ns, p)))]
        for s in graph.sources("selects", pod_ids):
            rel.setdefault(graph.key_of(s), "selects_it")
        for p in graph.sources("network_policy", pod_ids):
            rel.setdefault(graph.key_of(p), "policy")
        for m in graph.targets("mounts", pod_ids):
            rel.setdefault(graph.key_of(m), "config")
        nodes = []
        for p in pod_ids:
            host = (graph.nodes.get(p) or {}).get("nodeName")
            if isinstance(host, str) and host and host not in nodes:
                nodes.append(host)
                rel.setdefault(("Node", "", host), "node")
        c.pods = [graph.key_of(p) for p in pod_ids]
        c.context = _context(graph, c, pod_ids, workloads, nodes)
    # what the issue's own message names: the ConfigMap or Secret a kubelet could not read, an admission webhook's Service
    message = " ".join(str(entry.data.get(k) or "") for k in ("message", "other_message"))
    for pattern in _CONFIG_SAID:
        for m in pattern.finditer(message):
            if m.lastindex == 2 and m.group(1).lower() in ("configmap", "secret"):
                rel.setdefault(_key("ConfigMap" if m.group(1).lower() == "configmap" else "Secret", ns, m.group(2)), "config")
            elif m.lastindex == 2:
                rel.setdefault(_key("ConfigMap", m.group(1), m.group(2)), "config")
    if entry.data.get("why") == "admission":
        for m in _WEBHOOK_SERVICE.finditer(message):
            svc, svc_ns = m.group(1), m.group(2)
            rel.setdefault(_key("Service", svc_ns, svc), "backend")
            for wk in ("Deployment", "StatefulSet", "DaemonSet"):
                rel.setdefault(_key(wk, svc_ns, svc), "backend")
            backend: dict[str, Any] = {"service": f"{svc_ns}/{svc}"}
            if (g := graph_of(svc_ns)) is not None:
                sid = g.id_of(("Service", svc_ns, svc))
                if sid:
                    backend["selects_pods"] = _counted(g, len(g.targets("selects", [sid])))
                else:  # a cut graph, or one whose Services were not listed, cannot say there is none
                    backend["selects_pods"] = "no such Service" if g.holds_all("Service") else "not read"
                wid = next((i for wk in ("Deployment", "StatefulSet", "DaemonSet") if (i := g.id_of((wk, svc_ns, svc)))), None)
                if wid:
                    backend["workload"] = _said(g.key_of(wid)) + f", {len(g.pods_of(wid))} pods"
            else:
                backend["objects"] = "not read"
            if not c.graph_read:
                c.context = {"objects": "not read"}
            c.context["admission_backend"] = backend
            break
    if entry.data.get("why") == "dns" and ns:
        rel.setdefault(_key("ConfigMap", ns, "coredns"), "config")
    c.related = rel


def _names(graph: Graph, ids: Sequence[str], kind: Optional[str] = None) -> list[str]:
    out = []
    for i in ids:
        n = graph.node(i)
        if kind and n.get("kind") != kind:
            continue
        if n.get("name") and n["name"] not in out:
            out.append(n["name"])
    return out


def _counted(graph: Graph, found: Any) -> Any:
    """A count or a list read off the selects edges. Nothing is not "none" when those edges may be what was cut."""
    return "not read" if not found and not graph.selects_whole else found


# Said after the users of an object a cut graph gives: the cut may have dropped others (tool-server keeps one pod's line of
# each owner of a candidate object, twenty owners at most).
MORE_MAY_USE = "the graph was cut: others may use it"


def _capped(items: list, most: int) -> list:
    """The first `most` of a list, and how many more there are."""
    return items if len(items) <= most else [*items[:most], f"and {len(items) - most} more"]


# said after names a cut graph may not give all of
MAY_BE_MORE = "the graph was cut: there may be more"


# said after the policy names when a selected pod is on its node's network
HOST_NETWORK_POLICIES = "a pod here uses the host network: whether a policy applies to it depends on the network plugin"


def _policies(graph: Graph, pod_ids: list[str]) -> Any:
    """The NetworkPolicies that select the pods. An empty list says none does, so a graph without its NetworkPolicies
    (not listed, or cut) says "not read" instead."""
    names = _capped(_names(graph, graph.sources("network_policy", pod_ids), "NetworkPolicy"), NAMES_PER_LIST)
    if not names and (graph.truncated or any(k.split(" (")[0] == "NetworkPolicy" for k in graph.forbidden)):
        return "not read"
    if names and graph.truncated:  # some of them: the rest may be among the edges cut
        names = names + [MAY_BE_MORE]
    if names and any((graph.nodes.get(p) or {}).get("hostNetwork") for p in pod_ids):
        names = names + [HOST_NETWORK_POLICIES]
    return names


def _context(graph: Graph, c: Candidate, pod_ids: list[str], workloads: list, nodes: list[str]) -> dict:
    out: dict[str, Any] = {}
    if workloads:
        out["owner"] = _said(workloads[0])
    drawn = [p for p in pod_ids if p in graph.nodes]  # a pod whose node was cut has no state to give
    if pod_ids and not drawn:
        out["pods"] = "not read"
    elif pod_ids:
        pods = []
        if current_state_on():
            for p in drawn[:CURRENT_PODS_MAX]:
                pods.append(_current_pod(graph.nodes[p]))
            out["pods"] = pods + ([f"and {len(pod_ids) - len(pods)} more"] if len(pod_ids) > len(pods) else [])
        else:
            for p in drawn[:3]:
                n = graph.nodes.get(p) or {}
                if n.get("group"):
                    pods.append(f"{n.get('count')} pods {n.get('status') or ''}".strip())
                else:
                    pods.append(" ".join(str(x) for x in (n.get("name"), n.get("status"), n.get("ready")) if x))
            out["pods"] = pods + ([f"and {len(pod_ids) - len(pods)} more"] if len(pod_ids) > len(pods) else [])
    services = _counted(graph, _capped(_names(graph, graph.sources("selects", pod_ids), "Service"), NAMES_PER_LIST))
    if services and (pod_ids or c.key[0] in _WORKLOAD_KINDS):
        out["services"] = services
    if c.key[0] == "Service" and c.graph_read:
        out["selects_pods"] = _counted(graph, len(pod_ids))
    if pod_ids:
        out["network_policies"] = _policies(graph, pod_ids)
    mounts = graph.targets("mounts", pod_ids)
    partial = graph.only_asked(mounts)
    for kind, label in (("ConfigMap", "config_maps"), ("Secret", "secrets"), ("PersistentVolumeClaim", "claims")):
        names = _names(graph, mounts, kind)
        if names:
            out[label] = _capped(names, NAMES_PER_LIST) + ([MAY_BE_MORE] if partial else [])
        elif pod_ids and (not mounts or partial) and graph.truncated:  # the pods' mounts may be among the edges cut
            out[label] = "not read"
    if c.key[0] in ("ConfigMap", "Secret", "PersistentVolumeClaim"):
        users = [_said(graph.key_of(u)) for p in pod_ids if (u := graph.owner_of(p))]
        if users:
            out["used_by"] = _capped(list(dict.fromkeys(users)), NAMES_PER_LIST) + ([MORE_MAY_USE] if graph.truncated else [])
        elif graph.truncated:
            out["used_by"] = "not read"
    if nodes:
        out["nodes"] = _capped(nodes, 3)
    return out


def _texts(value: Any, depth: int = 0) -> list[str]:
    """The strings of a JSON value, its nested ones too (six levels at most)."""
    if isinstance(value, str):
        return [value]
    if depth > 6:
        return []
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
    return [s for v in items for s in _texts(v, depth + 1)]


def _ready(node: dict) -> bool:
    """Whether a resource graph's pod reads ready: READY n/n with n above 0, else Running where it gives no READY."""
    m = re.fullmatch(r"(\d+)/(\d+)", str(node.get("ready") or ""))
    if m:
        return m.group(1) == m.group(2) and int(m.group(2)) > 0
    return node.get("status") == "Running"


def _pod_of(c: Candidate, key: tuple[str, str, str]) -> bool:
    if key[0] != "Pod" or (c.key[1] and key[1] != c.key[1]):
        return False
    return key in c.pods or _owns_pod(c.key, key[2]) or key[2] in c.entry.pods()


def link_of(c: Candidate, ch: Change) -> str:
    """How a change relates to a candidate, or "" when it does not."""
    if ch.key in c.related:
        return c.related[ch.key]
    kind, ns, name = ch.key
    if kind in ("ReplicaSet",) and _owns_pod(c.key, name):
        return "itself"
    if c.key[0] == "Service" and c.no_pods_selected and kind in _WORKLOAD_KINDS and ns == c.key[1] and \
            any(f.startswith("labels") or "label" in f for f in ch.fields):
        return "pod_labels"
    return ""


# ---------------------------------------------------------------------------------------------------------------------
# The plan: which read comes next, and the brief

@dataclass
class Read:
    tool: str
    args: dict
    purpose: str
    namespace: str = ""
    ok: bool = False
    data: Any = None
    why: str = ""


@dataclass
class Brief:
    text: str = ""
    record: dict = field(default_factory=dict)


class Plan:
    """The brief of one cause question. next_read() gives the next read (tool, arguments) or None, took() takes its answer,
    brief() puts the answers together. `offered`: the tools of the answer; `changes_view`: the timeline's changes view is
    reachable (tools.brief_changes_view_on: with ai.causeMode itself in the chat); `clock`: seconds, for the budget;
    `max_reads`: MAX_READS when not given, PATH_READS more with ai.causeBriefPath (path_on)."""

    def __init__(self, question: str, offered: Sequence[str], *, changes_view: bool,
                 clock: Callable[[], float] = time.monotonic, now: Optional[datetime] = None,
                 max_reads: Optional[int] = None, seconds: float = BRIEF_SECONDS):
        self.question = question or ""
        self.offered = frozenset(offered)
        self.changes_view = changes_view
        self.clock = clock
        self.now = now or _now()
        self.path = path_on()      # ai.causeBriefPath: the request path's reads and section (_plan_path, _path)
        self.max_reads = max_reads if max_reads is not None else MAX_READS + (PATH_READS if self.path else 0)
        self.seconds = seconds
        self.started = clock()
        self.reads: list[Read] = []
        self.not_read: list[dict] = []
        self.namespace, self.words = question_names(self.question)
        self.explicit = bool(self.namespace)  # named in so many words: every read keeps to it
        self.scope_from = "the question names the namespace" if self.namespace else ""
        self.focus: Optional[Entry] = None
        self.same_name: list[str] = []  # entries of the focus's name in other namespaces, the question naming none
        self.entries: list[Entry] = []
        self.summary: dict = {}
        self.issues: Optional[dict] = None
        self.queue: list[tuple[str, dict, str, str]] = []
        self.stopped = ""          # why no brief: issues not offered, refused or failed
        self.phase = 0
        self.follow_ns = ""        # the namespace whose changes are read once more (_plan_follow)
        self.candidates: list[Candidate] = []
        self.symptoms: list[Candidate] = []
        self.window_start: Optional[datetime] = None

    # -- budget

    def left(self) -> float:
        return self.seconds - (self.clock() - self.started)

    def timeout(self) -> float:
        return max(0.1, min(READ_SECONDS, self.left()))

    def _spent(self) -> str:
        if len(self.reads) >= self.max_reads:
            return f"the brief reads at most {self.max_reads} times"
        if self.left() <= 0.5:
            return f"the brief's {self.seconds:g} seconds were spent"
        return ""

    # -- the reads

    def next_read(self) -> Optional[tuple[str, dict]]:
        """The next read, in four steps: issues; the changes and events views; the changes view once more in one named
        namespace; the resource graphs. With ai.causeBriefPath two more: the path's workload's spec; the objects of a
        namespace its environment names. Each step is planned from what the steps before it read."""
        last = 6 if self.path else 4
        while not self.stopped and not self.queue and self.phase < last:
            self.phase += 1
            self._plan(self.phase)
        if self.stopped or not self.queue:
            return None
        tool, args, purpose, ns = self.queue[0]
        if purpose != "issues" and (why := self._spent()):
            for _tool, _args, p, n in self.queue:
                self.not_read.append({"what": self._what(p, n), "why": why})
            self.queue = []
            if self.phase < 4:
                self.phase = 4
                self._skip_graphs(why)
            if self.path and self.phase < last:
                if self.phase < 5:
                    self.not_read.append({"what": self._what("spec", ""), "why": why})
                self.phase = last
            return None
        return tool, dict(args)

    def _plan(self, phase: int) -> None:
        if phase == 1:
            if "issues" not in self.offered:
                self.stopped = "issues is not offered in this answer"
                return
            self.queue = [("issues", {"namespace": self.namespace} if self.namespace else {}, "issues", self.namespace)]
        elif phase == 2:
            self._plan_after_issues()
        elif phase == 3:
            self._plan_follow()
        elif phase == 4:
            self._plan_graphs()
        elif phase == 5:
            self._plan_path()
        else:
            self._plan_path_graph()

    def took(self, tool: str, args: dict, *, ok: bool, text: Any, why: str = "") -> None:
        """The answer of the read next_read gave: `ok` as the chat's call keeps it (cause_mode.answered), `text` the answer
        as the call kept it (a JSON string), `why` what failed."""
        if not self.queue:
            return
        q_tool, _q_args, purpose, ns = self.queue.pop(0)
        read = Read(tool, args, purpose, ns, ok=bool(ok))
        data = _parse(text)
        if purpose == "spec" and data is None and isinstance(text, str):
            data = text  # ai.causeBriefPath: a YAML or describe read answers text
        if ok and data is None:
            read.ok, why = False, why or "its answer was not JSON"
        read.data = data if read.ok else None
        read.why = "" if read.ok else (why or _why_of(data) or "it failed")
        self.reads.append(read)
        if not read.ok:
            if purpose == "issues":
                self.stopped = f"issues answered: {read.why}"
            else:
                self.not_read.append({"what": self._what(purpose, ns), "why": read.why})
            return
        if purpose == "issues":
            self.issues = data if isinstance(data, dict) else {}
            self.entries, self.summary = entries_of(self.issues)
            for k in ("not_read", "not_read_note"):
                if self.issues.get(k):
                    self.not_read.append({"what": "parts of the issue check", "why": _short(json.dumps(self.issues[k], ensure_ascii=False), 300)})
            left = (self.summary or {}).get("left_out")
            if left:
                self.not_read.append({"what": "issue rows past the answer's length", "why": _short(left, 300)})
        elif purpose in ("changes", "events"):
            summary = data.get("summary") if isinstance(data, dict) and isinstance(data.get("summary"), dict) else {}
            for k in ("not_read", "skipped", "not_read_in"):
                if summary.get(k):
                    self.not_read.append({"what": self._what(purpose, ns) + f" ({k.replace('_', ' ')})",
                                          "why": _short(json.dumps(summary[k], ensure_ascii=False), 240)})
            if isinstance(data, dict) and data.get("rollouts_note"):
                self.not_read.append({"what": "rollouts", "why": _short(data["rollouts_note"], 240)})
        elif purpose == "graph":
            g = Graph(data, self.around_of("resource_graph", {"namespace": ns}))
            if g.forbidden:
                self.not_read.append({"what": f"objects of namespace {ns}", "why": "not permitted to list " + ", ".join(_capped(g.forbidden, 6))})
            if g.truncated:
                self.not_read.append({"what": f"objects of namespace {ns}", "why": "the resource graph was cut at its node or edge cap"})

    def _what(self, purpose: str, ns: str) -> str:
        where = f" of namespace {ns}" if ns else ""
        return {"issues": "the issue check", "changes": "changes with their fields" + where,
                "events": "Warning events and rollouts" + where, "graph": f"the objects around the candidates{where}",
                "spec": "the request path's workload spec" + where}.get(purpose, purpose)

    def _plan_after_issues(self) -> None:
        """The changes and events views of the namespace the question names in so many words, else of every namespace
        the user reads: a workload the question names may fail because of an object of another namespace."""
        self._scope()
        self._rank()
        starts = [c.start for c in self.candidates if c.start is not None]
        earliest = min(starts) if starts else None
        since = (earliest - NEAR_BEFORE) if earliest else (self.now - WINDOW_DEFAULT)
        since = max(since, self.now - WINDOW_MAX)
        self.window_start = since
        ns = self.namespace if self.explicit else ""
        base = {"namespace": ns} if ns else {}
        if "timeline" not in self.offered:
            self.not_read.append({"what": "changes, Warning events and rollouts", "why": "timeline is not offered in this answer"})
        else:
            if self.changes_view:
                self.queue.append(("timeline", {**base, "view": "changes", "since_time": _stamp(since)}, "changes", ns))
            else:
                self.not_read.append({"what": "changes with their fields (env, label and annotation keys, managers)",
                                      "why": "the timeline's changes view is off (ai.timelineChanges): rollouts give images only"})
            self.queue.append(("timeline", {**base, "event_type": "Warning", "since_time": _stamp(since)}, "events", ns))

    def _backend_namespaces(self) -> list[str]:
        """The namespaces of the Services the candidates' admission webhooks call (followed: one webhook can fail the
        workloads of many namespaces, and what changed is where its backend runs)."""
        out: list[str] = []
        for c in self.candidates[:K]:
            for key, link in c.related.items():
                if link == "backend" and key[1] and key[1] not in out:
                    out.append(key[1])
        return out

    def _graph_namespaces(self) -> tuple[list[str], list[str]]:
        """The namespaces whose objects the brief wants: the candidates' in their order, a webhook's backend second; and
        those that fill what is left of NS_MAX: the namespace whose changes were read once more, then the symptoms' (a
        symptom's link to a policy or a Service shows only in its graph), never said as not read."""
        out: list[str] = []
        pool = self.candidates[:K] + ([self._focus_candidate()] if self.focus is not None else [])
        for c in pool:
            if c is not None and c.key[1] and c.key[1] not in out:
                out.append(c.key[1])
        for ns in reversed(self._backend_namespaces()):
            if ns in out:
                out.remove(ns)
            out.insert(min(1, len(out)), ns)
        more: list[str] = []
        for ns in (self.follow_ns, *(c.key[1] for c in self.symptoms)):
            if ns and ns not in out and ns not in more:
                more.append(ns)
        return out, more

    def _plan_follow(self) -> None:
        """The changes view once more in one named namespace, where it also lists NetworkPolicy and Service writes and
        replica counts (with ai.timelineChangesMore): a webhook's backend, else the namespace the question is about, else
        the first entry's."""
        if not self.changes_view or "timeline" not in self.offered or self.window_start is None:
            return
        self._rank()
        read = {r.namespace for r in self.reads if r.purpose == "changes"}
        first = next((c.key[1] for c in self.candidates + self.symptoms if c.key[1]), "")
        for ns in (*self._backend_namespaces()[:1], self.namespace, first):
            if ns:
                self.follow_ns = ns
                if ns not in read:
                    self.queue.append(("timeline", {"namespace": ns, "view": "changes",
                                                    "since_time": _stamp(self.window_start)}, "changes", ns))
                return

    def around_of(self, tool: str, args: dict) -> list[str]:
        """The candidate objects ("Kind/name") of a resource_graph read's namespace, whose mounts lines a cut answer is to
        keep (tool-server aroundAhead); [] for another read."""
        if tool != "resource_graph":
            return []
        pool = self.candidates[:K] + ([self._focus_candidate()] if self.focus is not None else [])
        return list(dict.fromkeys(f"{c.key[0]}/{c.key[2]}" for c in pool if c is not None and c.key[1] == args.get("namespace")
                                  and c.key[0] in ("ConfigMap", "Secret", "PersistentVolumeClaim")))

    def _plan_graphs(self) -> None:
        self._rank()
        wanted, more = self._graph_namespaces()
        if "resource_graph" not in self.offered:
            if wanted or more:
                self.not_read.append({"what": "the objects around the candidates", "why": "resource_graph is not offered in this answer"})
            return
        for ns in (wanted + more)[:NS_MAX]:
            self.queue.append(("resource_graph", {"namespace": ns}, "graph", ns))
        for ns in wanted[NS_MAX:]:
            self.not_read.append({"what": f"the objects around the candidates of namespace {ns}",
                                  "why": f"the brief reads the objects of {NS_MAX} namespaces at most"})

    def _skip_graphs(self, why: str) -> None:
        self._rank()
        for ns in self._graph_namespaces()[0]:
            self.not_read.append({"what": f"the objects around the candidates of namespace {ns}", "why": why})

    # -- ai.causeBriefPath: the request path

    def _path_subject(self) -> Optional[Candidate]:
        """The candidate whose request path the brief gives: the one the question names, else the first of the candidates
        given that is a workload or a pod of a namespace."""
        self._rank()
        for c in [self._focus_candidate(), *self.candidates[:K_WITH_PATH]]:
            if c is not None and c.key[1] and (c.key[0] in _WORKLOAD_KINDS or c.key[0] == "Pod"):
                return c
        return None

    def _plan_path(self) -> None:
        """The path's workload's spec, whose environment names the hosts it calls."""
        subject = self._path_subject()
        if subject is None:
            return
        kind, ns, name = subject.key
        tool = next((t for t in ("k8s_get_resource_yaml", "k8s_describe_resource") if t in self.offered), "")
        if not tool:
            self.not_read.append({"what": self._what("spec", ns),
                                  "why": "k8s_get_resource_yaml and k8s_describe_resource are not offered in this answer"})
            return
        self.queue.append((tool, {"resource_type": kind.lower(), "resource_name": name, "namespace": ns}, "spec", ns))

    def _spec(self) -> Optional[Read]:
        return next((r for r in self.reads if r.purpose == "spec"), None)

    def _callee_hosts(self) -> list[tuple[str, str]]:
        """The hosts the path's workload's environment calls (env_hosts of its spec read; [] without one)."""
        spec = self._spec()
        if spec is None or not spec.ok:
            return []
        if isinstance(spec.data, str):
            return env_hosts(spec.tool, spec.data)
        # a JSON answer: the object itself ("value": "..."), and the texts it carries (a YAML or describe text in a field)
        texts = [s for s in _texts(spec.data) if "\n" in s]
        return env_hosts(spec.tool, "\n".join([json.dumps(spec.data, ensure_ascii=False), *texts]))

    def _known_namespaces(self) -> set[str]:
        """The namespaces the brief's reads named: the issue entries', the summary's and those whose objects it read."""
        known = {e.key[1] for e in self.entries if e.key[1]}
        known |= set((self.summary or {}).get("namespaces") or {})
        known |= {r.namespace for r in self.reads if r.purpose == "graph" and r.namespace}
        return known

    def _plan_path_graph(self) -> None:
        """The objects of one namespace a host of the environment names (service.namespace) that the graphs did not read,
        when the brief's reads named that namespace (a host's label alone is never a namespace to read)."""
        if "resource_graph" not in self.offered:
            return
        read = {r.namespace for r in self.reads if r.purpose == "graph"}
        known = self._known_namespaces()
        for _name, ns in self._callee_hosts():
            if ns and ns in known and ns not in read:
                self.queue.append(("resource_graph", {"namespace": ns}, "graph", ns))
                return

    def _hop(self, graph: Graph, sid: str, start: Optional[datetime], changes: Sequence[Change],
             warnings: Sequence[WarningEvent]) -> dict:
        """One Service of the path: the pods it selects and how many are ready, the workloads they belong to, the
        NetworkPolicies that select them, their recent Warning events (reason, count, last) and the changes near the
        start of the objects around it (names only)."""
        key = graph.key_of(sid)
        pods = graph.targets("selects", [sid])
        total = ready = 0
        for p in pods:
            n = graph.nodes.get(p) or {}
            count = n.get("count") if n.get("group") and isinstance(n.get("count"), int) else 1
            total += count
            ready += count if n.get("group") or _ready(n) else 0
        if any(p not in graph.nodes for p in pods):  # a pod whose node was cut: not read, not "not ready"
            ready = "not read"
        out: dict[str, Any] = {"service": _said(key), "pods_selected": total, "ready_pods": ready}
        owners = list(dict.fromkeys(_said(graph.key_of(o)) for p in pods if (o := graph.owner_of(p))))
        if owners:
            out["workloads"] = owners[:2]
            if len(owners) > 2:
                out["workloads_more"] = len(owners) - 2
        if pods:
            out["network_policies"] = _policies(graph, pods)
        pod_keys = {graph.key_of(p) for p in pods}
        around = {key, *pod_keys, *(graph.key_of(o) for p in pods if (o := graph.owner_of(p))),
                  *(graph.key_of(m) for m in graph.targets("mounts", pods)),
                  *(graph.key_of(x) for x in graph.sources("network_policy", pods))}
        mine = [w for w in warnings if w.key in around]
        if mine:
            out["warnings"] = [{k: v for k, v in w.items() if k != "message"} for w in _warning_lines(mine)][:2]
            reasons = len({w.reason or "Warning" for w in mine})
            if reasons > 2:
                out["warnings_more"] = reasons - 2
        near = [ch for ch in changes if ch.key in around and ch.what != _RESTART and ch.when is not None
                and (start is None or start - NEAR_BEFORE <= ch.when <= start + SLACK)]
        near.sort(key=lambda ch: abs((start - ch.when).total_seconds()) if start else 0)
        if near:
            out["changes"] = [{k: v for k, v in ch.shown(start).items() if k != "note"} for ch in near[:PATH_CHANGES]]
            if len(near) > PATH_CHANGES:
                out["changes_more"] = len(near) - PATH_CHANGES
        return out

    def _path(self) -> Optional[dict]:
        """The path section (the module's doc), or None when the switch is off or no candidate is a workload or pod."""
        if not self.path:
            return None
        subject = self._path_subject()
        if subject is None:
            return None
        kind, ns, name = subject.key
        out: dict[str, Any] = {"of": _said(subject.key),
                               "from": "the workload the question names" if subject.entry is self.focus else "the first candidate"}
        graph = self._graph(ns)
        changes, _near = self._changes()
        warnings = self._warnings()
        start = subject.start
        if graph is None:
            out["in_front"] = "not read"
        else:
            node = graph.id_of(subject.key)
            pods = [node] if kind == "Pod" and node else (graph.pods_of(node) if node else [])
            fronts = graph.sources("selects", pods)
            out["in_front"] = _counted(graph, [self._hop(graph, s, start, changes, warnings) for s in fronts[:PATH_HOPS]])
            if len(fronts) > PATH_HOPS:
                out["in_front_more"] = len(fronts) - PATH_HOPS
            if pods:
                out["network_policies"] = _policies(graph, pods)
        spec = self._spec()
        if spec is None or not spec.ok:
            out["calls"] = "not read"
        else:
            calls, unlisted, more = [], 0, set()
            front = {h["service"] for h in out["in_front"]} if isinstance(out["in_front"], list) else set()
            for host, hint in self._callee_hosts():
                where = hint if hint else ns
                g = self._graph(where)
                sid = g.id_of(("Service", where, host)) if g is not None else None
                if sid is None:
                    unlisted += 1
                    continue
                if _said(("Service", where, host)) in front:
                    continue
                if len(calls) >= PATH_HOPS:
                    more.add((where, host))
                    continue
                hop = self._hop(g, sid, start, changes, warnings)
                keys = {("Service", where, host)} | {g.key_of(o) for p in g.targets("selects", [sid]) if (o := g.owner_of(p))}
                rank = next((i for i, c in enumerate(self.candidates[:K_WITH_PATH], 1) if c.key in keys), None)
                if rank:
                    hop["candidate"] = rank  # the rank of a candidate given above that is this Service or its workload
                calls.append(hop)
            out["calls"] = calls
            if more:
                out["calls_more"] = len(more)
            if unlisted:
                out["hosts_not_listed"] = unlisted  # hosts its environment names that no read listed as a Service
        dns = [c.entry.id for c in self.candidates + self.symptoms if c.entry.data.get("why") == "dns"]
        if dns:
            out["dns"] = dns[:2]
            if len(dns) > 2:
                out["dns_more"] = len(dns) - 2
        return out

    # -- scope and ranking

    def _scope(self) -> None:
        namespaces = set()
        for e in self.entries:
            if e.key[1]:
                namespaces.add(e.key[1])
        for ns in (self.summary or {}).get("namespaces") or {}:
            namespaces.add(ns)
        if not self.namespace:
            named = [w for w in self.words if w in namespaces]
            if len(named) == 1:
                self.namespace, self.scope_from = named[0], "the question names the namespace"
        asked: set[str] = set()  # the words of the question the focus is named by
        for e in self.entries:
            names = {e.key[2], *e.pods()}
            if (owner := e.owner()) is not None:
                names.add(owner[2])
            hit = names.intersection(self.words)
            if not hit or (self.namespace and e.key[1] not in ("", self.namespace)):
                continue
            if self.focus is None:
                self.focus, asked = e, hit
            elif hit & asked and e.key[1] and self.focus.key[1] and e.key[1] != self.focus.key[1]:
                self.same_name.append(e.id)
        if self.focus is not None and not self.namespace and self.focus.key[1]:
            self.namespace, self.scope_from = self.focus.key[1], "the question names the workload"

    def _in_scope(self, e: Entry) -> bool:
        """An entry of the question's scope: its namespace, cluster objects and the cluster's DNS and nodes."""
        if not self.namespace:
            return True
        return e.key[1] in ("", self.namespace) or e.data.get("why") in ("dns", "node")

    def _kept(self, e: Entry) -> bool:
        """An entry the brief ranks: one of the scope, or another namespace's root-cause candidate, after them (what a
        named workload fails of may be in another namespace)."""
        return self._in_scope(e) or e.candidate

    def _graph(self, ns: str) -> Optional[Graph]:
        for r in self.reads:
            if r.purpose == "graph" and r.ok and r.namespace == ns:
                return Graph(r.data, self.around_of("resource_graph", {"namespace": ns}))
        return None

    def _changes(self) -> tuple[list[Change], list[tuple[Entry, Change]]]:
        """The changes read: the changes view's (each read's, once), else the events view's rollouts; and changed_near."""
        view: list[Change] = []
        rollouts: list[Change] = []
        seen = set()
        for r in self.reads:
            if not r.ok:
                continue
            if r.purpose == "changes":
                for ch in changes_of_view(r.data):
                    if (ch.key, ch.when, ch.what) not in seen:
                        seen.add((ch.key, ch.when, ch.what))
                        view.append(ch)
            elif r.purpose == "events":
                rollouts = changes_of_rollouts(r.data)
        near = changes_of_rows(self.entries)
        chosen = view or rollouts
        from app.services.ai import cause_prompt_lines

        if cause_prompt_lines.reverted_on():  # ai.causeReverted: mark a change the same object's same field followed
            mark_changed_again([*chosen, *(ch for _, ch in near)])
        return chosen, near

    def _warnings(self) -> list[WarningEvent]:
        for r in self.reads:
            if r.ok and r.purpose == "events":
                return warnings_of(r.data)
        return []

    def _focus_candidate(self) -> Optional[Candidate]:
        if self.focus is None:
            return None
        for c in self.candidates:
            if c.entry is self.focus:
                return c
        return None

    def _rank(self) -> None:
        """Candidates, most decisive first: a linked change at most PROMOTE before the start, then the issue check's
        candidates in its order, then an entry with a linked change up to NEAR_BEFORE before; the scope's before other
        namespaces'; an object a candidate depends on (its config, Service, policy, node, webhook backend) before it, as
        the issue check orders them. The rest are symptoms."""
        pool = [e for e in self.entries if self._kept(e)]
        changes, near = self._changes()
        warnings = self._warnings()
        cands: list[Candidate] = []
        for e in pool:
            c = Candidate(e)
            relate(c, self._graph)
            mine = [w for w in warnings if w.key == c.key or _pod_of(c, w.key) or
                    (w.key[0] == "ReplicaSet" and w.key[1] == c.key[1] and _owns_pod(c.key, w.key[2]))]
            firsts = [w.first for w in mine if w.first is not None]
            c.start = min([t for t in (e.start(), *firsts) if t is not None], default=None)
            c.warnings = mine
            seen = set()
            for ch in changes:
                if ch.what == _RESTART:
                    continue
                if (link := link_of(c, ch)):
                    c.changes.append((ch, link))
                    seen.add((ch.key, ch.when))
            for owner, ch in near:
                if owner is e and (ch.key, ch.when) not in seen:
                    c.changes.append((ch, ch.relation or link_of(c, ch) or "itself"))
            c.changes.sort(key=lambda p: (abs((c.start - p[0].when).total_seconds()) if c.start and p[0].when else 1e12))
            cands.append(c)

        def tier(c: Candidate) -> int:
            if c.linked_before(PROMOTE, skip_reverted=True):
                return 0
            if c.entry.candidate:
                return 1
            if c.linked_before(NEAR_BEFORE):
                return 2
            return 3

        ranked = sorted(cands, key=lambda c: (not self._in_scope(c.entry), tier(c), c.entry.order))
        self.candidates = dependencies_first([c for c in ranked if tier(c) < 3])
        self.symptoms = [c for c in ranked if tier(c) == 3 and self._in_scope(c.entry)]
        if self.focus is not None and self._focus_candidate() is None:
            focus = next((c for c in cands if c.entry is self.focus), None)
            if focus is not None:
                self.symptoms = [c for c in self.symptoms if c is not focus]
                self.candidates.append(focus)

    # -- the brief

    def call_args(self) -> dict:
        """The arguments call 0 is given with: its issues read's."""
        return dict(self.reads[0].args) if self.reads else {}

    def brief(self, limit: int) -> Brief:
        """The tool result (empty when there is none) and what the answer's metadata keeps of it."""
        elapsed = round(self.clock() - self.started, 2)
        if self.stopped or self.issues is None:
            why = self.stopped or "issues was not read"
            return Brief("", {"given": False, "why": why, "reads": len(self.reads), "seconds": elapsed})
        self._rank()
        path = self._path()  # ai.causeBriefPath: None when off, then the brief is what it was
        shown = self.candidates[:K if path is None else K_WITH_PATH]
        focus = self._focus_candidate()
        if focus is not None and focus not in shown:
            shown.append(focus)
        doc = self._doc(shown)
        if path is not None:
            doc = _with_path(doc, path)
        text, cut = fit(doc, limit)
        names = [c.entry.id for c in shown[: len(doc.get("candidates") or [])]]
        record = {"given": True, "chars": len(text), "reads": len(self.reads), "candidates": names,
                  "not_read": [n["what"] for n in doc.get("not_read") or []], "seconds": elapsed}
        # the record says what was cut or that nothing was (an empty string), the room the text had, and with
        # ai.causeCurrentStateFirst the tables of current pods that stayed; none of it reaches the model
        record["cut"] = cut
        record["room"] = _room(limit)
        if current_state_on():
            record["current_pods"] = _current_pods_record(doc, cut)
        if path is not None:
            kept = doc.get("path") if isinstance(doc.get("path"), dict) else {}
            record["path"] = {"of": path["of"], **{side: len(kept[side]) if isinstance(kept.get(side), list) else kept.get(side)
                                                   for side in ("in_front", "calls")}}
        return Brief(text, record)

    def _doc(self, shown: Sequence[Candidate]) -> dict:
        doc: dict[str, Any] = {"brief": HEAD}
        scope: dict[str, Any] = {"namespace": self.namespace or "every namespace the user may read"}
        if self.focus is not None:
            scope["asked_about"] = self.focus.id
        if self.scope_from:
            scope["from"] = self.scope_from
        if self.same_name:
            scope["same_name_in"] = _capped(list(dict.fromkeys(self.same_name)), NAMES_PER_LIST)
            scope["taken"] = "asked_about is the first the issue check lists; the question names no namespace"
        doc["scope"] = scope
        summary = {k: v for k, v in (self.summary or {}).items() if k in ("rows", "by_severity", "follow", "namespaces", "counts", "window_minutes", "fresh")}
        if self.namespace:
            outside = len([e for e in self.entries if not self._in_scope(e)])
            if outside:
                summary["entries_outside_scope"] = outside
            if isinstance(summary.get("namespaces"), dict):
                summary["namespaces"] = {k: v for k, v in summary["namespaces"].items() if k == self.namespace}
        doc["summary"] = summary
        changes_read = any(r.ok and r.purpose in ("changes", "events") for r in self.reads) or any(e.data.get("changed_near") for e in self.entries)
        out = []
        for rank, c in enumerate(shown, 1):
            d = c.entry.data
            item: dict[str, Any] = {"rank": rank, "id": c.entry.id}
            if d.get("why"):
                item["why"] = d["why"]
            elif c.entry is self.focus and not c.linked_before(NEAR_BEFORE):
                item["why"] = "asked about"
            else:
                item["why"] = "changed before it started"
            for k in ("severity", "reason", "reasons", "restarts", "pods", "events", "last_seen"):
                if d.get(k) not in (None, "", {}, []):
                    item[k] = d[k]
            if d.get("message"):
                item["message"] = _short(d["message"])
            if d.get("other_message"):
                item["other_message"] = _short(d["other_message"], 120)
            item["start"] = _stamp(c.start) if c.start else "not known"
            if isinstance(d.get("timing"), dict) and d["timing"].get("still"):
                item["still"] = d["timing"]["still"]
            if changes_read:
                item["changes"] = [ch.shown(c.start, link) for ch, link in c.changes[:CHANGES_PER_CANDIDATE]]
                if len(c.changes) > CHANGES_PER_CANDIDATE:
                    item["changes_more"] = len(c.changes) - CHANGES_PER_CANDIDATE
            else:
                item["changes"] = "not read"
            if c.graph_read or c.context:
                item["context"] = dict(c.context)
            elif c.key[1]:
                item["context"] = "not read"
            if c.warnings:
                item["warnings"] = _warning_lines(c.warnings)
            out.append(item)
        doc["candidates"] = out
        used = {ch.get("link") for c in out for ch in (c["changes"] if isinstance(c.get("changes"), list) else [])}
        if used & set(LINKS):
            doc["links"] = {k: v for k, v in LINKS.items() if k in used}
        overlap = self._overlap(shown)
        if overlap:
            doc["time_overlap_only"] = overlap[:OVERLAP_MAX]
            if len(overlap) > OVERLAP_MAX:
                doc["time_overlap_more"] = len(overlap) - OVERLAP_MAX
        symptoms = [c for c in self.symptoms if c not in shown]
        if symptoms:
            doc["symptoms"] = [_symptom(c) for c in symptoms[:SYMPTOMS_MAX]]
            if len(symptoms) > SYMPTOMS_MAX:
                doc["symptoms_more"] = len(symptoms) - SYMPTOMS_MAX
        if not out:
            doc["note"] = "The issue check found nothing failing in this scope."
        doc["not_read"] = _unique(self.not_read)
        return doc

    def _overlap(self, shown: Sequence[Candidate]) -> list[dict]:
        changes, _near = self._changes()
        starts = [c.start for c in shown if c.start is not None]
        if starts:
            lo, hi, ref = min(starts) - NEAR_BEFORE, max(starts) + SLACK, min(starts)
        else:
            window = (self.summary or {}).get("window_minutes")
            minutes = window if isinstance(window, int) and window > 0 else 60
            lo, hi, ref = self.now - timedelta(minutes=minutes) - NEAR_BEFORE, self.now, None
        linked = {(ch.key, ch.when) for c in shown for ch, _ in c.changes}
        out = []
        for ch in sorted(changes, key=lambda x: (abs((ref - x.when).total_seconds()) if ref and x.when else 0)):
            if ch.what == _RESTART or (ch.key, ch.when) in linked or ch.when is None or not lo <= ch.when <= hi:
                continue
            if self.namespace and ch.key[1] not in ("", self.namespace):
                continue
            out.append(ch.shown(ref, "time overlap only"))
        return out


def _with_path(doc: dict, path: dict) -> dict:
    """The brief with the path section after its candidates and the header's words on it (ai.causeBriefPath)."""
    out: dict[str, Any] = {}
    for key, value in doc.items():
        out[key] = HEAD + PATH_HEAD if key == "brief" else value
        if key == "candidates":
            out["path"] = path
    return out


def _why_of(data: Any) -> str:
    if isinstance(data, dict):
        if data.get("status") in ("not_permitted",):
            return "not permitted: " + _short(data.get("message"), 160)
        for k in ("error", "status", "message"):
            if data.get(k):
                return _short(data[k], 200)
    return ""


def _warning_lines(warnings: Sequence[WarningEvent]) -> list[dict]:
    by: dict[str, dict] = {}
    for w in warnings:
        e = by.setdefault(w.reason or "Warning", {"reason": w.reason or "Warning", "count": 0, "last": None, "message": w.message})
        e["count"] += max(1, w.count)
        if w.last and (e["last"] is None or w.last > e["last"]):
            e["last"], e["message"] = w.last, w.message
    out = sorted(by.values(), key=lambda e: e["last"] or datetime.min, reverse=True)[:WARNING_REASONS]
    return [{"reason": e["reason"], "count": e["count"], "last": _stamp(e["last"]) if e["last"] else None,
             "message": _short(e["message"], 160)} for e in out]


def _symptom(c: Candidate) -> dict:
    d = c.entry.data
    out: dict[str, Any] = {"id": c.entry.id}
    reasons = d.get("reasons") or ({d["reason"]: 1} if d.get("reason") else None)
    if reasons:
        out["reasons"] = reasons
    if c.start:
        out["start"] = _stamp(c.start)
    return out


def _unique(items: Sequence[dict]) -> list[dict]:
    out, seen = [], set()
    for i in items:
        key = (i.get("what"), i.get("why"))
        if key not in seen:
            seen.add(key)
            out.append(i)
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Fitting the limit

def _dump(doc: dict) -> str:
    # json.dumps' own separators: the same text ai.toolResultsJSON writes back inside its object
    return json.dumps(doc, ensure_ascii=False)


# What the switch's object adds around the brief: {"tool": "issues", "result": …}
_WRAP = len(json.dumps({"tool": CALL_TOOL, "result": None})) - len("null")


def _room(limit: int) -> int:
    """The characters the brief's text may take of `limit`: what is left after the object around it and a few more."""
    return max(200, limit - _WRAP - 8)


def fit(doc: dict, limit: int) -> tuple[str, str]:
    """The brief within `limit` characters with ai.toolResultsJSON's object around it or without, cut from its least
    decisive end: the symptoms, the time overlap list, then each candidate's warnings, context and older changes, then
    the last candidates. The not_read list stays. (text, what was cut, "" when nothing)."""
    room = _room(limit)
    cut: list[str] = []
    text = _dump(doc)
    steps: list[tuple[str, Callable[[dict], bool]]] = [
        *([("candidates' current pods beyond three", lambda d: _shorten_pods(d))] if current_state_on() else []),
        ("symptoms", lambda d: _pop_tail(d, "symptoms")),
        ("the links' words", lambda d: d.pop("links", None) is not None),
        ("time overlap entries", lambda d: _pop_overlap(d)),
        ("warning messages", lambda d: _strip(d, "warnings", "message")),
        ("candidates' pods and nodes", lambda d: _strip_context(d, ("pods", "nodes"))),
        ("change notes", lambda d: _strip_changes(d, "note")),
        ("older changes", lambda d: _pop_changes(d, 2)),
        ("the path's warnings", lambda d: _strip_path(d, "warnings")),
        ("the path's changes", lambda d: _strip_path(d, "changes")),
        ("warnings", lambda d: _strip_key(d, "warnings")),
        ("the summary's namespaces", lambda d: _strip_summary(d, "namespaces")),
        ("candidates' messages", lambda d: _strip_key(d, "other_message") or _shorten(d, "message", 80)),
        ("candidates' context", lambda d: _strip_context(d, ("services", "config_maps", "secrets", "claims", "used_by"))),
        ("changes", lambda d: _pop_changes(d, 1)),
        ("the path's Services", lambda d: _pop_path(d)),
        ("candidates", lambda d: _pop_candidate(d)),
        ("the header", lambda d: _set(d, "brief", "Read by the server as the user before the first model call (call 0). "
                                                  "A candidate is a lead, not a cause.")),
    ]
    for label, step in steps:
        while len(text) > room and step(doc):
            if label not in cut:
                cut.append(label)
            text = _dump(doc)
        if len(text) <= room:
            break
    if len(text) > room:  # the not_read list alone does not fit: keep its first entries
        while len(text) > room and doc.get("not_read"):
            doc["not_read"].pop()
            text = _dump(doc)
            if "not_read entries" not in cut:
                cut.append("not_read entries")
    if cut:
        doc["cut"] = "to fit the result's length, left out: " + ", ".join(cut)
        text = _dump(doc)
        if len(text) > room:
            doc["cut"] = "to fit the result's length, parts were left out"
            text = _dump(doc)
        while len(text) > room and (_pop_candidate(doc) or _pop_tail(doc, "not_read")):
            text = _dump(doc)
    return text, ", ".join(cut)


def _current_pods_record(doc: dict, cut: str) -> dict:
    """How many candidates of the brief hold a table of pods, how many rows those tables hold in all (the "and N more"
    row is not one), and whether fit shortened the tables to three rows."""
    candidates = rows = 0
    for c in _candidates(doc):
        ctx = c.get("context")
        table = ctx.get("pods") if isinstance(ctx, dict) else None
        if isinstance(table, list):
            candidates += 1
            rows += sum(1 for r in table if not (isinstance(r, str) and _MORE.fullmatch(r)))
    return {"candidates": candidates, "rows": rows, "shortened": "candidates' current pods beyond three" in cut}


def _pop_tail(d: dict, key: str) -> bool:
    items = d.get(key)
    if isinstance(items, list) and items:
        items.pop()
        if not items:
            d.pop(key, None)
            d.pop(key.rstrip("s") + "s_more", None)
        return True
    return False


def _pop_overlap(d: dict) -> bool:
    """The last time overlap entry, counted with those the list left out."""
    items = d.get("time_overlap_only")
    if not (isinstance(items, list) and items):
        return False
    items.pop()
    d["time_overlap_more"] = d.get("time_overlap_more", 0) + 1
    if not items:
        d.pop("time_overlap_only")
    return True


def _candidates(d: dict) -> list[dict]:
    return [c for c in d.get("candidates") or [] if isinstance(c, dict)]


def _strip(d: dict, list_key: str, key: str) -> bool:
    done = False
    for c in reversed(_candidates(d)):
        for w in c.get(list_key) or []:
            if isinstance(w, dict) and key in w:
                w.pop(key)
                return True
    return done


def _strip_key(d: dict, key: str) -> bool:
    for c in reversed(_candidates(d)):
        if key in c:
            c.pop(key)
            return True
    return False


def _shorten(d: dict, key: str, chars: int) -> bool:
    for c in reversed(_candidates(d)):
        if isinstance(c.get(key), str) and len(c[key]) > chars:
            c[key] = _short(c[key], chars)
            return True
    return False


_MORE = re.compile(r"and (\d+) more")


def _shorten_pods(d: dict) -> bool:
    """With ai.causeCurrentStateFirst, a candidate's table of pods back to the three rows the brief has without it, each without its
    node, so that the table never costs the brief a part it keeps with the switch off (the last candidate first)."""
    for c in reversed(_candidates(d)):
        ctx = c.get("context")
        rows = ctx.get("pods") if isinstance(ctx, dict) else None
        if not isinstance(rows, list):
            continue
        pods = [r for r in rows if not (isinstance(r, str) and _MORE.fullmatch(r))]
        more = sum(int(m.group(1)) for r in rows if isinstance(r, str) and (m := _MORE.fullmatch(r)))
        short = [re.sub(r" on \S+$", "", r) if isinstance(r, str) else r for r in pods[:3]]
        left = more + len(pods) - 3 if len(pods) > 3 else more
        short = short + ([f"and {left} more"] if left else [])
        if short != rows:
            ctx["pods"] = short
            return True
    return False


def _strip_context(d: dict, keys: Sequence[str]) -> bool:
    for c in reversed(_candidates(d)):
        ctx = c.get("context")
        if isinstance(ctx, dict):
            for k in keys:
                if k in ctx:
                    ctx.pop(k)
                    return True
    return False


def _strip_changes(d: dict, key: str) -> bool:
    for c in reversed(_candidates(d)):
        for ch in c.get("changes") if isinstance(c.get("changes"), list) else []:
            if key in ch:
                ch.pop(key)
                return True
    return False


def _pop_changes(d: dict, keep: int) -> bool:
    for c in reversed(_candidates(d)):
        changes = c.get("changes")
        if isinstance(changes, list) and len(changes) > keep:
            changes.pop()
            c["changes_more"] = c.get("changes_more", 0) + 1
            return True
    return False


def _strip_summary(d: dict, key: str) -> bool:
    if isinstance(d.get("summary"), dict) and key in d["summary"]:
        d["summary"].pop(key)
        return True
    return False


def _path_hops(d: dict) -> list[dict]:
    """The Services of the path section, those it calls first (False for a brief without one)."""
    path = d.get("path")
    if not isinstance(path, dict):
        return []
    return [h for side in ("calls", "in_front") for h in (path.get(side) if isinstance(path.get(side), list) else [])
            if isinstance(h, dict)]


def _strip_path(d: dict, key: str) -> bool:
    for h in reversed(_path_hops(d)):
        if key in h:
            h.pop(key)
            h.pop(key + "_more", None)
            return True
    return False


def _pop_path(d: dict) -> bool:
    """The last Service of the path section (in front first, then those it calls), keeping one."""
    path = d.get("path")
    if not isinstance(path, dict) or len(_path_hops(d)) <= 1:
        return False
    for side in ("in_front", "calls"):
        hops = path.get(side)
        if isinstance(hops, list) and hops:
            hops.pop()
            path[side + "_more"] = path.get(side + "_more", 0) + 1
            return True
    return False


def _pop_candidate(d: dict) -> bool:
    cands = d.get("candidates")
    if isinstance(cands, list) and len(cands) > 1:
        cands.pop()
        return True
    return False


def _set(d: dict, key: str, value: Any) -> bool:
    if d.get(key) != value:
        d[key] = value
        return True
    return False
