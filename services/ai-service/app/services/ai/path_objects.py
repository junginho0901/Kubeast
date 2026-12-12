"""ai.causePathObjects (AI_CAUSE_PATH_OBJECTS, chart ai.causePathObjects, off by default; nothing without ai.causeMode):
the objects on the symptom's way that the results of an answer name, and whether each was opened by name.

found() makes them from the calls the answer already has and from the incident brief's path section (brief_path), by the
rules below, with no read of its own; opened() says whether a call read one by name (a list of its kind, or a read of
another object of its kind, is no read of it). cause_mode counts an axis that holds such an object by it, and its note
before the answer names those not opened (note_part). The note holds kinds, names, call numbers, tool names and fixed
words only: the text of a log, an event or a message decides whether a rule applies and goes nowhere.

P1 the Services in front of the failing pods; P7 the objects issue rows mark; P2 the admission webhook configurations and
policies when a result shows admission changing or refusing an object; P3 the cluster DNS ConfigMap when names do not
resolve; P4 the failing workload's spec; P5 the Services it calls; P6 the logs of the workloads behind those; P8 the spec
of the other workloads on the way; P9 the ConfigMaps the failing workload's spec reads (never a Secret).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, replace
from typing import Any, Collection, Optional, Sequence

from app.services import cause_object, switch
from app.services.ai import cause_mode, cause_verify
from app.services.ai.cause_verify import Call, Ref

MAX_SHOWN = 4  # objects one note names
MAX_MARKED = 2  # P7
MAX_ADMISSION = 3  # P2
MAX_SPECS = 2  # P8
MAX_CONFIGMAPS = 3  # P9
_ROOT_CA = "kube-root-ca.crt"  # every namespace has it; no app's setting

_ADMISSION_EVIDENCE = re.compile(
    r"admission webhook|mutating ?webhook|validating ?webhook|failed calling webhook|denied the request|"
    r"admission (?:denied|rejected)", re.I)
_NAME_EVIDENCE = re.compile(
    r"no such host|could not resolve|name resolution|NXDOMAIN|SERVFAIL|EAI_AGAIN|UnknownHost|getaddrinfo|ENOTFOUND|"
    r"server misbehaving|Name or service not known|nodename nor servname|lookup \S+ on \S+:53", re.I)

# The admission kinds (cause_verify.KINDS has none of them), by the lower-case singular and the plural.
ADMISSION_KINDS = {k.lower(): k for k in (
    "MutatingWebhookConfiguration", "ValidatingWebhookConfiguration", "ValidatingAdmissionPolicy",
    "ValidatingAdmissionPolicyBinding", "MutatingAdmissionPolicy", "MutatingAdmissionPolicyBinding")}
_ADMISSION_ALIASES = {(k[:-1] + "ies" if k.endswith("policy") else k + "s"): k for k in ADMISSION_KINDS}
_WEBHOOKS = frozenset(("mutatingwebhookconfiguration", "validatingwebhookconfiguration"))
_DNS_CONFIGMAPS = ("coredns", "kube-dns")
_OWNED = frozenset(("deployment", "statefulset", "daemonset", "job", "cronjob"))
_CLUSTER_KINDS = frozenset(("node", "persistentvolume"))

_OBJECT_READS = ("k8s_get_resource_yaml", "k8s_describe_resource", "k8s_get_resources")
_SPEC_READS = ("k8s_get_resource_yaml", "k8s_describe_resource")
_CONNECTIVITY = "k8s_check_service_connectivity"
_NOTE_TOOLS = (("k8s_get_resource_yaml", ""), ("k8s_describe_resource", ""), (_CONNECTIVITY, " for a Service"),
               ("k8s_get_pod_logs", " for a log"))

WHY = {
    "P1": "in front of the failing pods",
    "P7": "an issue row marks it",
    "P2": "a result shows admission changing or refusing an object",
    "P3": "names did not resolve",
    "P4": "the failing workload's spec and environment",
    "P5": "a Service it calls",
    "P6": "a workload it calls",
    "P8": "a workload on the way, other than the failing one",
    "P9": "the failing workload's spec reads it",
}


def on() -> bool:
    """AI_CAUSE_PATH_OBJECTS beside AI_CAUSE_MODE, read with the one switch rule (app/services/switch.py)."""
    return switch.env_on("AI_CAUSE_PATH_OBJECTS") and cause_mode.on()


@dataclass(frozen=True)
class PathObject:
    """One object of the way: the rule that found it, the axis it stands in, the object, the call that named it. `form`:
    "" the object, "spec" a workload's spec, "log" its log, "kinds" the webhook configurations when no result names one
    (`of`: the kind their rules would match)."""
    rule: str
    axis: str
    ref: Ref
    call: int
    form: str = ""
    of: str = ""
    row: bool = False  # a Service an issue row names: it is marked, not shown to be in front of the failing pods

    @property
    def why(self) -> str:
        return WHY["P7"] if self.row else WHY[self.rule]

    def said(self) -> str:
        if self.form == "kinds":
            return ("the MutatingWebhookConfigurations and ValidatingWebhookConfigurations whose rules match "
                    + (self.of or "the failing object"))
        if self.ref.kind in ADMISSION_KINDS:
            return f"{ADMISSION_KINDS[self.ref.kind]}/{self.ref.name}"
        return ("the log of " if self.form == "log" else "") + self.ref.said()


# ---------------------------------------------------------------------------------------------------------------------
# What the results hold


def brief_path(text: Any) -> Optional[dict]:
    """The Services of the incident brief's path section as the model read it: {"in_front": [...], "calls": [...]}, each
    entry its `service` and `workloads` only; None when the brief has none or cannot be read."""
    try:
        data = json.loads(text) if isinstance(text, str) else None
    except (ValueError, RecursionError):
        return None
    path = next((d["path"] for d in cause_verify._walk(data) if isinstance(d.get("path"), dict)), None)
    if path is None:
        return None
    out = {}
    for side in ("in_front", "calls"):
        out[side] = [{"service": h["service"], "workloads": [w for w in cause_verify._list(h.get("workloads"))
                                                            if isinstance(w, str)]}
                     for h in cause_verify._list(path.get(side)) if isinstance(h, dict) and isinstance(h.get("service"), str)]
    return out


def _objects(call: Call) -> list[dict]:
    """The JSON objects of a result; none of a log's, whose lines are the app's own text."""
    return [] if call.tool in cause_verify._LOG_TOOLS else call.objects()


def _kind(word: Any) -> str:
    """The lower-case singular of a kind as written, the admission kinds too; "" when not one."""
    w = str(word or "").strip().lower().split("/")[0].split(".")[0]
    w = _ADMISSION_ALIASES.get(w, w)
    return w if w in ADMISSION_KINDS else cause_verify.kind_of(w)


def _call_kinds(call: Call) -> set[str]:
    return {_kind(k) for k in cause_mode._kinds(call.args)} - {""}


# The admission kinds' own names say "webhook" without any admission having happened.
_ADMISSION_KIND_NAME = re.compile(r"(?:Mutating|Validating)WebhookConfigurations?", re.I)


def _named_args(call: Call) -> list[Ref]:
    """The objects a call's name arguments give (not a label selector), with the kind the argument or the call says."""
    kinds = _call_kinds(call)
    out = []
    for key, value in call.args.items():
        if key not in cause_verify._NAME_KEYS or not isinstance(value, str):
            continue
        ref = cause_verify.parse_ref(value)
        if ref.name:
            kind = ref.kind or cause_verify._NAME_KEYS[key] or (next(iter(kinds)) if len(kinds) == 1 else "")
            out.append(Ref(kind, ref.namespace or call.ns(), ref.name))
    for key in ("resource_type", "kind"):  # kubectl's "service/svc-a"
        value = call.args.get(key)
        if isinstance(value, str) and "/" in value and "," not in value:
            word, _, name = value.partition("/")
            if _kind(word) and cause_verify._is_name(name):
                out.append(Ref(_kind(word), call.ns(), name))
    return out


def _rows(calls: Sequence[Call]) -> list[tuple[Call, dict, Ref]]:
    """The rows of issues and anomaly_rank that are about an object."""
    out = []
    for call in calls:
        if call.ok and call.tool in cause_verify._ROW_TOOLS:
            for d in call.objects():
                ref = cause_verify._ref_of(d, call.ns())
                if ref is not None and ref.kind and cause_verify._is_name(ref.name):
                    out.append((call, d, ref))
    return out


def _owner(d: dict) -> Ref:
    """The workload a row says its object belongs to."""
    ref = cause_verify.parse_ref(d.get("owner")) if isinstance(d.get("owner"), str) else Ref()
    return ref if ref.kind in _OWNED else Ref()


def _is_of(ref: Ref, workload: Ref) -> bool:
    """Whether an object is the workload, or one of its pods or ReplicaSets."""
    if ref.namespace and workload.namespace and ref.namespace != workload.namespace:
        return False
    if ref.kind == workload.kind:
        return ref.name == workload.name
    return ref.kind in ("pod", "replicaset") and ref.name.startswith(workload.name + "-")


def _reads_of_workload(call: Call, workload: Ref) -> bool:
    return call.tool in _SPEC_READS and cause_object.read_is_of(call.tool, call.args, call.text, workload.said())


def _failing_call(workload: Ref, calls: Sequence[Call]) -> Optional[int]:
    """The first call that shows the workload failing: a failing row of it or of its pods, or a state that says a
    container fails now in its own entry, in its own read, or on a line that names one of its pods."""
    pod_of_it = re.compile(r"(?<![A-Za-z0-9_-])" + re.escape(workload.name) + r"-[a-z0-9]")
    for call in calls:
        if not call.ok:
            continue
        objects = _objects(call)
        for d in objects:
            ref = cause_verify._ref_of(d, call.ns())
            if not ((ref is not None and _is_of(ref, workload)) or _owner(d).key() == workload.key()):
                continue
            if cause_verify._failing(d) or cause_verify._ONGOING.search(json.dumps(d)):
                return call.number
        if _reads_of_workload(call, workload) and cause_verify._ONGOING.search(call.text):
            return call.number
        if not objects and any(pod_of_it.search(line) and cause_verify._ONGOING.search(line)
                               for line in call.text.splitlines()):
            return call.number
    return None


def _asked_workloads(asked: tuple, calls: Sequence[Call], path: Optional[dict]) -> list[Ref]:
    """The workloads the calls or the brief name whose name the question holds, in the namespace it names if any."""
    namespace, words = asked
    seen: dict[tuple, Ref] = {}

    def add(ref: Ref) -> None:
        if ref.kind in _OWNED and ref.name in words and (not namespace or ref.namespace == namespace):
            seen.setdefault(ref.key(), ref)

    for call in calls:
        if not call.ok:
            continue
        for ref in _named_args(call):
            add(ref)
        for d in _objects(call):
            add(cause_verify._ref_of(d, call.ns()) or Ref())
            add(_owner(d))
    for side in ("in_front", "calls"):
        for hop in (path or {}).get(side, []):
            for w in hop["workloads"]:
                add(cause_verify.parse_ref(w))
    return list(seen.values())


def _subject(asked: tuple, calls: Sequence[Call], path: Optional[dict]) -> tuple[Ref, Optional[int]]:
    """(the failing workload, the call that shows it failing): in AI Chat the workload the question names (`asked`), the
    call None while no result shows it failing; in an investigation the first workload a failing row marks."""
    if asked:
        named = _asked_workloads(asked, calls, path)
        for w in named:
            number = _failing_call(w, calls)
            if number is not None:
                return w, number
        return (named[0] if named else Ref()), None
    for call, d, ref in _rows(calls):
        if cause_verify._failing(d):
            w = ref if ref.kind in _OWNED else _owner(d)
            if w.name:
                return w, call.number
    return Ref(), None


def _differs_call(workload: Ref, calls: Sequence[Call]) -> Optional[int]:
    """The first YAML read of the workload or one of its pods whose last line lists fields that differ from what kubectl
    apply last set; the brief's read (call 0) shows the model no such line."""
    if not workload.name:
        return None
    return next((c.number for c in calls if c.number > 0 and c.ok and c.tool == "k8s_get_resource_yaml"
                 and _reads_of_workload(c, workload) and cause_object.differs_entries(c.text)), None)


def _top_objects(call: Call) -> list[dict]:
    """The objects a kubectl read answers (its one object, or its list's items), not what is nested in them: a name a
    metric, a trace or an event holds is the app's or the user's text."""
    if call.tool not in cause_verify._LIST_TOOLS or call.tool == "k8s_get_events" or not call.text.lstrip().startswith("{"):
        return []
    try:
        data = json.loads(call.text)
    except (ValueError, RecursionError):
        return []
    items = data.get("items") if isinstance(data, dict) else None
    return [d for d in (items if isinstance(items, list) else [data]) if isinstance(d, dict)]


def _admission_names(calls: Sequence[Call]) -> list[tuple[Ref, int]]:
    """The webhook configurations and admission policies a result's JSON or a call's name arguments give."""
    out: dict[tuple, tuple[Ref, int]] = {}
    for call in calls:
        if not call.ok:
            continue
        refs = [r for r in _named_args(call) if r.kind in ADMISSION_KINDS]
        for d in _top_objects(call):
            kind = _kind(d.get("kind")) if isinstance(d.get("kind"), str) else ""
            if kind in ADMISSION_KINDS:
                meta = d.get("metadata") if isinstance(d.get("metadata"), dict) else {}
                name = meta.get("name") or d.get("name")
                if cause_verify._is_name(name):
                    refs.append(Ref(kind, "", name))
        for ref in refs:
            out.setdefault((ref.kind, ref.name), (Ref(ref.kind, "", ref.name), call.number))
    return list(out.values())


def _service_namespaces(calls: Sequence[Call]) -> dict[str, list[str]]:
    """The namespaces each Service the results or the calls name was shown in."""
    out: dict[str, list[str]] = {}
    for call in calls:
        if not call.ok:
            continue
        refs = _named_args(call) + [cause_verify._ref_of(d, call.ns()) or Ref() for d in _objects(call)]
        for ref in refs:
            if ref.kind == "service" and ref.namespace:
                out.setdefault(ref.name, []).append(ref.namespace)
    return out


def found(calls: Sequence[Call], *, asked: tuple, limited: bool, outside: Collection[str],
          brief_path: Optional[dict] = None) -> list[PathObject]:
    """The objects of the way the results so far name, in the order a note names them (P1, P7, P2, P3, P4, P5, P6), each
    once. `asked`: the question's namespace and words (AI Chat; () in an investigation); `limited`: a grant limited to
    namespaces, which gets no object of the cluster; `outside`: the axes outside it; `brief_path`: brief_path()."""
    out: dict[tuple, PathObject] = {}
    namespace = asked[0] if asked else ""

    def add(rule: str, axis: str, ref: Ref, call: int, form: str = "", of: str = "", row: bool = False) -> None:
        if form != "kinds" and not (cause_verify._is_name(ref.name)
                                    and (not ref.namespace or cause_verify._is_name(ref.namespace))):
            return
        out.setdefault((form, ref.key()), PathObject(rule, axis, ref, call, form, of, row))

    def hops(side: str) -> list[tuple[Ref, list]]:
        return [(r, h["workloads"]) for h in (brief_path or {}).get(side, [])
                if (r := cause_verify.parse_ref(h["service"])).kind == "service"]

    rows = _rows(calls)
    # P1
    for ref, _workloads in hops("in_front"):
        add("P1", cause_mode.SERVICE, ref, 0)
    marked_services = 0
    for call, _d, ref in rows:
        if (ref.kind == "service" and (not namespace or ref.namespace == namespace) and marked_services < MAX_MARKED
                and ("", ref.key()) not in out):
            marked_services += 1
            add("P1", cause_mode.SERVICE, ref, call.number, row=True)
    for call in calls:
        if call.ok and call.tool == _CONNECTIVITY:
            for ref in _named_args(call):
                add("P1", cause_mode.SERVICE, ref, call.number)
    # P7
    marked: set = set()
    for call, d, ref in rows:
        axis = next((a for a in cause_mode.AXES if a in cause_mode.KIND_AXES.get(ref.kind, ())), None)
        if (len(marked) >= MAX_MARKED or not cause_verify._failing(d) or axis is None or ref.kind == "secret"
                or (namespace and ref.namespace != namespace) or (limited and ref.kind in _CLUSTER_KINDS)
                or ref.key() in marked):
            continue
        marked.add(ref.key())
        add("P7", axis, ref, call.number)
    subject, failing = _subject(asked, calls, brief_path)
    # P2
    if not limited:
        evidence = next((c.number for c in calls if c.ok and _ADMISSION_EVIDENCE.search(
            _ADMISSION_KIND_NAME.sub(" ", c.text or ""))), None)
        if evidence is None:
            evidence = _differs_call(subject, calls)
        if evidence is not None:
            names = _admission_names(calls)[:MAX_ADMISSION]
            for ref, number in names:
                add("P2", cause_mode.ADMISSION, ref, number)
            if not names:
                add("P2", cause_mode.ADMISSION, Ref(), evidence, "kinds", cause_verify.KINDS.get(subject.kind, ""))
    # P3
    if cause_mode.DNS not in outside:
        evidence = next((c.number for c in calls if c.ok and _NAME_EVIDENCE.search(c.text or "")), None)
        if evidence is not None:
            add("P3", cause_mode.DNS, Ref("configmap", "kube-system", _DNS_CONFIGMAPS[0]), evidence)
    if failing is not None:
        # P4
        add("P4", cause_mode.CONFIG, subject, failing, "spec")
    # P5
    called: list[tuple[Ref, list]] = []
    for ref, workloads in hops("calls"):
        called.append((ref, workloads))
        add("P5", cause_mode.SERVICE, ref, 0)
    if failing is not None:
        shown = cause_verify.known_names(calls)
        namespaces = _service_namespaces(calls)
        for call in calls:
            if not call.ok or not _reads_of_workload(call, subject):
                continue
            for kind, name in cause_object.refs_of(call.tool, call.args, call.text):
                if kind != "Service" or "service" not in shown.get(name, ()):
                    continue
                seen = namespaces.get(name, [])
                where = subject.namespace if subject.namespace in seen or not seen else seen[0]
                add("P5", cause_mode.SERVICE, Ref("service", where, name), call.number)
    # P6
    for _ref, workloads in called:
        for said in workloads:
            workload = cause_verify.parse_ref(said)
            if workload.kind in _OWNED or workload.kind == "pod":
                add("P6", cause_mode.LOGS, workload, 0, "log")
    if failing is not None:
        # P8: the spec of the other workloads on the way (the ones behind a Service in front or called, not the failing one)
        specs = 0
        for _ref, workloads in [h for side in ("in_front", "calls") for h in hops(side)]:
            for said in workloads:
                workload = cause_verify.parse_ref(said)
                if workload.kind in _OWNED and workload.key() != subject.key() and specs < MAX_SPECS:
                    specs += 1
                    add("P8", cause_mode.CONFIG, workload, 0, "spec")
        # P9: the ConfigMaps the failing workload's spec reads (a Secret is never named)
        configs = 0
        for call in calls:
            if not call.ok or not _reads_of_workload(call, subject):
                continue
            for kind, name in cause_object.refs_of(call.tool, call.args, call.text):
                if kind == "ConfigMap" and name != _ROOT_CA and configs < MAX_CONFIGMAPS:
                    if ("", ("configmap", subject.namespace or call.ns(), name)) not in out:
                        configs += 1
                    add("P9", cause_mode.CONFIG, Ref("configmap", subject.namespace or call.ns(), name), call.number)
    return list(out.values())


# ---------------------------------------------------------------------------------------------------------------------
# Whether a call opened one


def _empty_list(text: str) -> bool:
    """A list that came back with nothing: kubectl's sentence (tool-server parse.go noResourcesFound), or no items."""
    body = re.sub(r"^\[call \d+\]\n", "", text or "").lstrip()
    if body.startswith("No resources found"):
        return True
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        return False
    return isinstance(data, dict) and data.get("items") == []


def _kubectl_names(call: Call, obj: PathObject) -> bool:
    """Whether a kubectl read, or a Service's connectivity check, names the object."""
    ref = obj.ref
    if call.tool not in _OBJECT_READS and not (call.tool == _CONNECTIVITY and ref.kind == "service"):
        return False
    names = (_DNS_CONFIGMAPS if obj.rule == "P3" else (ref.name,))
    kinds = _call_kinds(call)
    for got in _named_args(call):
        if got.name not in names or (got.namespace and ref.namespace and got.namespace != ref.namespace):
            continue
        if got.kind == ref.kind or (not got.kind and (not kinds or ref.kind in kinds)):
            return True
    return False


def _opens(call: Call, obj: PathObject) -> bool:
    """Whether a call reads the object by name (it may have failed)."""
    if obj.form == "log":  # the head of a log answer is its first line: a line of the app's own is no head
        return cause_verify._reads_logs_of(replace(call, text=(call.text or "").partition("\n")[0]), obj.ref)
    if obj.form == "spec" or obj.ref.kind in _OWNED or obj.ref.kind in ("pod", "replicaset"):
        return call.number > 0 and _reads_of_workload(call, obj.ref)  # the brief's read of it shows no env value
    if obj.form == "kinds":
        if call.tool not in _OBJECT_READS or not _call_kinds(call) & _WEBHOOKS:
            return False
        named = any(r.kind in _WEBHOOKS for r in _named_args(call))
        return named or not call.ok or (call.tool == "k8s_get_resources" and _empty_list(call.text))
    return _kubectl_names(call, obj)


def opened(obj: PathObject, calls: Sequence[Call]) -> Optional[str]:
    """"read" when a call that answered read the object by name, "tried" when only a failed one did, else None."""
    tried = False
    for call in calls:
        if _opens(call, obj):
            if call.ok:
                return "read"
            tried = True
    return "tried" if tried else None


# ---------------------------------------------------------------------------------------------------------------------
# The note's words


def grouped(objects: Sequence[PathObject]) -> list[list[PathObject]]:
    """The objects by what the note says of them: an object two rules found (a workload marked by a row and its spec) is
    named once, with both reasons."""
    out: dict[str, list[PathObject]] = {}
    for o in objects:
        out.setdefault(o.said(), []).append(o)
    return list(out.values())


def note_part(objects: Sequence[PathObject], offered: Collection[str]) -> str:
    """The note's part on the objects not opened: at most MAX_SHOWN by name, with the tools offered to read them."""
    if not objects:
        return ""
    groups = grouped(objects)
    named = "; ".join(f"{g[0].said()} (" + "; ".join(f"{o.why}, call {o.call}" for o in g) + ")" for g in groups[:MAX_SHOWN])
    if len(groups) > MAX_SHOWN:
        named += f"; … and {len(groups) - MAX_SHOWN} more"
    tools = ", ".join(tool + use for tool, use in _NOTE_TOOLS if tool in offered)
    return ("these objects on the symptom's way were not opened by name: " + named + ". Read each by name"
            + (f" ({tools})" if tools else "") + ", or say in one short line why it cannot matter; a list of its kind, or "
            "a read of another object of its kind, is not a read of it. If a read is refused, say so.")
