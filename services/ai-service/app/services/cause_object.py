"""An rca block whose main cause is the workload the symptom shows on, while the results of the same answer's calls show an
object that workload reads changed (AI_CAUSE_NAMING, chart ai.causeNaming, off by default; how a cause is named is
app/services/cause_naming.py).

check() reads the block against what the calls already returned, with no read of its own. For a main cause that is a
Deployment, StatefulSet, DaemonSet, ReplicaSet, Pod, Job or CronJob it finds:

- what the workload reads: the ConfigMaps, Secrets and claims its own YAML, JSON or describe text names (envFrom, env from
  a key, volumes, projected sources) and the Services its env values call by host name, in a read of it or of its pods
  (a Deployment's ReplicaSets too);
- which of those changed near the symptom's start: written then (timeline's changes view), created then and at least NEWER
  after the workload itself (the changes view or the object's creationTimestamp; what one install made together is no
  change, and with no creation time of the workload given a creation does not count), fields that differ from what
  kubectl apply last set (k8s_get_resource_yaml's last line), or named by the workload's own fields in place of another
  (the same line of the workload's YAML);
- for a Pod or a ReplicaSet, an image its workload's template changed.

A block that already names one of those as a cause, wherever in its list, is not asked about; a change whose name is not a
Kubernetes object name is left out. ask() words the one question that follows: name the changed object or say why not. It quotes kinds, names, times and call numbers only, never
a value the cluster holds, since it goes to the model as the server's own words. The chat asks it once when its answer
holds a block (app/services/ai/cause_check.py); an alert investigation puts it in its block's one second ask
(investigation/runner.py settle).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Optional, Sequence

from app.services.owned_names import owned

# The cause a block names where the symptom shows: a workload or a part of one.
WORKLOADS = {"deployment": "Deployment", "statefulset": "StatefulSet", "daemonset": "DaemonSet", "replicaset": "ReplicaSet",
             "pod": "Pod", "job": "Job", "cronjob": "CronJob"}
# What a workload reads that can change apart from it.
READ_KINDS = {"configmap": "ConfigMap", "secret": "Secret", "persistentvolumeclaim": "PersistentVolumeClaim", "service": "Service"}
_KINDS = {**WORKLOADS, **READ_KINDS}
_ALIASES = {
    "deploy": "deployment", "deployments": "deployment", "sts": "statefulset", "statefulsets": "statefulset", "ds": "daemonset",
    "daemonsets": "daemonset", "rs": "replicaset", "replicasets": "replicaset", "po": "pod", "pods": "pod", "jobs": "job",
    "cj": "cronjob", "cronjobs": "cronjob", "cm": "configmap", "configmaps": "configmap", "secrets": "secret",
    "pvc": "persistentvolumeclaim", "persistentvolumeclaims": "persistentvolumeclaim", "svc": "service", "services": "service",
}
# Controllers whose pods (and a Deployment's ReplicaSets) are named after them with a dash.
_OWNERS = ("deployment", "statefulset", "daemonset", "replicaset", "job", "cronjob")

# A change counts from BEFORE the symptom's start to AFTER it (the start a block or an alert gives is near, not exact); with
# no start, from BEFORE the newest time the results hold. A change the results give no time for counts.
BEFORE = timedelta(hours=2)
AFTER = timedelta(minutes=15)
# An object made with the workload (one install, one apply) is no change of what it reads: one created counts only this long
# after the workload itself, and only when a result gives the workload's own creation time.
NEWER = timedelta(seconds=60)
MAX_LISTED = 5  # changed objects one ask names

_NAME = re.compile(r"[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?")
_STAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})")
DIFFERS = "# differs from last-applied: "  # tool-server yaml_last_applied.go differsLead


@dataclass
class Change:
    """One change the results show: of a ConfigMap, Secret, claim or Service, or a workload's image."""
    kind: str                   # as Kubernetes writes it: ConfigMap, Secret, PersistentVolumeClaim, Service, or the workload's
    namespace: str              # "" when the result does not say
    name: str
    what: str                   # created | written | differs | now_read | image
    when: Optional[datetime]    # UTC without a zone; None when the result gives no time
    call: int                   # the call whose result shows it, from 1
    instead_of: str = ""        # now_read: the object the workload read before, "" when it read none of that kind


@dataclass
class Finding:
    """A block's main cause and the changes of what it reads that the block does not name."""
    cause: str                                              # as the block gives it
    changes: list[Change]
    reads: dict[tuple[str, str], list[int]] = field(default_factory=dict)  # (Kind, name) → the calls that show it is read


@dataclass
class _Read:
    call: int
    tool: str
    kind: str        # lower case, singular, "" when not known
    namespace: str
    name: str
    text: str


def _kind(word: Any) -> str:
    w = str(word or "").strip().lower().split(".")[0]
    return _ALIASES.get(w, w)


def resource(text: Any) -> tuple[str, str, str]:
    """(kind, namespace, name) of "Kind/namespace/name", "Kind/name" or "name"; the kind lower case and singular, "" when
    not given."""
    parts = [p.strip() for p in str(text or "").split("/") if p.strip()]
    if len(parts) >= 3:
        return _kind(parts[0]), parts[1], "/".join(parts[2:])
    if len(parts) == 2:
        k = _kind(parts[0])
        return (k, "", parts[1]) if k in _KINDS else ("", parts[0], parts[1])
    return ("", "", parts[0]) if parts else ("", "", "")


def _time(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not _STAMP.fullmatch(value.strip().strip('"')):
        return None
    text = re.sub(r"\.\d+", "", value.strip().strip('"')).replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text).astimezone(timezone.utc).replace(tzinfo=None)
    except ValueError:
        return None


def _is_name(name: str) -> bool:
    return bool(_NAME.fullmatch(name or ""))


# --- what a read is of -----------------------------------------------------------------------------------------------

_YAML_KIND = re.compile(r"^kind:[ \t]*([A-Za-z]+)[ \t]*$", re.M)
_DESCRIBE_NAME = re.compile(r"^Name:[ \t]+(\S+)[ \t]*$", re.M)
_DESCRIBE_NAMESPACE = re.compile(r"^Namespace:[ \t]+(\S+)[ \t]*$", re.M)
_DESCRIBE_CREATED = re.compile(r"^CreationTimestamp:[ \t]+([^ \t\n](?:.*[^ \t\n])?|[ \t])", re.M)  # "Thu, 13 Oct 2026 11:00:00 +0000"


def _created(read: "_Read") -> Optional[datetime]:
    """When the object a YAML or describe read is of was created, in UTC without a zone; None when it does not say."""
    if read.tool == "k8s_get_resource_yaml":
        return _time(_metadata(read.text).get("creationTimestamp"))
    m = _DESCRIBE_CREATED.search(read.text) if read.tool == "k8s_describe_resource" else None
    try:
        t = parsedate_to_datetime(m.group(1)) if m is not None else None
    except (TypeError, ValueError):
        return None
    return t.astimezone(timezone.utc).replace(tzinfo=None) if t is not None and t.tzinfo else None


def _metadata(text: str) -> dict[str, str]:
    """name, namespace and creationTimestamp of the top-level metadata of kubectl's YAML, wherever that block is."""
    out, inside = {}, False
    for line in text.splitlines():
        if re.match(r"^[A-Za-z_][\w.\-]*:", line):
            inside = line.startswith("metadata:")
            continue
        if inside:
            m = re.match(r"^  (name|namespace|creationTimestamp):[ \t]*\"?([^\"\s]+)\"?[ \t]*$", line)
            if m:
                out.setdefault(m.group(1), m.group(2))
    return out


def _read(call: int, tool: str, args: dict, text: str) -> _Read:
    args = args if isinstance(args, dict) else {}
    kind = _kind(args.get("resource_type") or args.get("kind") or "")
    name = str(args.get("resource_name") or args.get("name") or args.get("pod_name") or "")
    namespace = str(args.get("namespace") or "")
    if tool == "k8s_get_resource_yaml":
        meta = _metadata(text)
        if (m := _YAML_KIND.search(text)) is not None:
            kind = _kind(m.group(1))
        name, namespace = meta.get("name") or name, meta.get("namespace") or namespace
    elif tool == "k8s_describe_resource":
        if (m := _DESCRIBE_NAME.search(text)) is not None:
            name = m.group(1)
        if (m := _DESCRIBE_NAMESPACE.search(text)) is not None:
            namespace = m.group(1)
    elif tool == "k8s_get_pod_logs":
        kind = "pod"
    return _Read(call, tool, kind, namespace, name, text)


# --- what a workload reads -------------------------------------------------------------------------------------------

_REF_KEYS = {"configMapRef": ("ConfigMap", "name"), "configMapKeyRef": ("ConfigMap", "name"), "configMap": ("ConfigMap", "name"),
             "secretRef": ("Secret", "name"), "secretKeyRef": ("Secret", "name"), "secret": ("Secret", "secretName"),
             "persistentVolumeClaim": ("PersistentVolumeClaim", "claimName")}
_YAML_REF = re.compile(r"^( *)(- )?(" + "|".join(_REF_KEYS) + r"):[ \t]*$")
_JSON_REF = re.compile(r'"(' + "|".join(_REF_KEYS) + r')"\s*:\s*\{[^{}\[\]]*?"(name|secretName|claimName)"\s*:\s*"([^"]+)"')
_DESCRIBE_REFS = (
    (re.compile(r"^[ \t]+(\S+)[ \t]+(ConfigMap|Secret)[ \t]+Optional:", re.M), None),
    (re.compile(r"of config map '([^']+)'"), "ConfigMap"),
    (re.compile(r"in secret '([^']+)'"), "Secret"),
    (re.compile(r"Type:[ \t]+ConfigMap \(a volume populated by a ConfigMap\)[ \t]*\n[ \t]+Name:[ \t]+(\S+)"), "ConfigMap"),
    (re.compile(r"^[ \t]+ConfigMapName:[ \t]+(\S+)", re.M), "ConfigMap"),
    (re.compile(r"^[ \t]+SecretName:[ \t]+(\S+)", re.M), "Secret"),
    (re.compile(r"^[ \t]+ClaimName:[ \t]+(\S+)", re.M), "PersistentVolumeClaim"),
)
# An env value that calls a host: "http://catalog:8080/x", "catalog.shop:8080", "redis://cache". Of YAML and JSON the env
# entries' values; of describe text the lines of its Environment sections.
_YAML_VALUE = re.compile(r"^[ \t]*(?:- )?value:[ \t]*(.+)$", re.M)
_JSON_VALUE = re.compile(r'"value"\s*:\s*"([^"]*)"')
_DESCRIBE_ENV = re.compile(r"^([ \t]*)Environment:[ \t]*$")
_DESCRIBE_VARIABLE = re.compile(r"^[ \t]+[A-Za-z_][A-Za-z0-9_]*:[ \t]+(\S.*)$")
_HOST = re.compile(r"(?:://|^|[\s\"'=@])([a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?)(?:\.[a-z0-9-]+)*(?::\d{2,5}\b|(?=/)|$)")


def _yaml_refs(text: str) -> list[tuple[str, str]]:
    lines, out = text.splitlines(), []
    for i, line in enumerate(lines):
        m = _YAML_REF.match(line)
        if m is None:
            continue
        kind, field_name = _REF_KEYS[m.group(3)]
        key_at = len(m.group(1)) + (2 if m.group(2) else 0)
        for below in lines[i + 1:]:
            body = below.lstrip(" ")
            if not body:
                continue
            indent = len(below) - len(body)
            if indent <= key_at:
                break
            # a projected volume's source names its Secret by `name`, a secret volume by `secretName`
            f = re.match(rf"^(?:{'name|secretName' if m.group(3) == 'secret' else field_name}):[ \t]*\"?([^\"\s]+)\"?[ \t]*$", body)
            if indent == key_at + 2 and f is not None:
                out.append((kind, f.group(1)))
                break
    return out


def _describe_env(text: str) -> list[str]:
    """The values of the variables under each Environment heading of kubectl describe's text."""
    out, under = [], None
    for line in text.splitlines():
        if (m := _DESCRIBE_ENV.match(line)) is not None:
            under = len(m.group(1))
            continue
        if under is None or not line.strip():
            continue
        if len(line) - len(line.lstrip()) <= under:
            under = None
        elif (v := _DESCRIBE_VARIABLE.match(line)) is not None:
            out.append(v.group(1))
    return out


def _refs(read: _Read) -> list[tuple[str, str]]:
    """The (Kind, name) of the ConfigMaps, Secrets, claims and Services a read of a workload or pod shows it reads."""
    text = read.text
    out = _yaml_refs(text) + [(_REF_KEYS[k][0], n) for k, _f, n in _JSON_REF.findall(text)]
    values = [m.group(1) for m in _YAML_VALUE.finditer(text)] + _JSON_VALUE.findall(text)
    if read.tool == "k8s_describe_resource":
        for pattern, kind in _DESCRIBE_REFS:
            for m in pattern.finditer(text):
                out.append((m.group(2), m.group(1)) if kind is None else (kind, m.group(1)))
        values = _describe_env(text)
    for value in values:
        value = value.strip().strip("\"'")
        if "://" in value or re.search(r":\d{2,5}\b", value):
            out += [("Service", host) for host in _HOST.findall(value)]
    return [(k, n) for k, n in out if _is_name(n)]


def refs_of(tool: str, args: Any, text: str) -> list[tuple[str, str]]:
    """The (Kind, name) one read shows a workload or pod reads (_refs), for ai.causeMode's checks (ai/cause_verify.py)."""
    return _refs(_read(0, str(tool or ""), args if isinstance(args, dict) else {}, text or ""))


def read_is_of(tool: str, args: Any, text: str, cause: str) -> bool:
    """Whether one read is of the workload `cause` ("Kind/namespace/name"), a part of it or, for a Pod or a ReplicaSet, the
    workload it is part of (_of)."""
    kind, namespace, name = resource(cause)
    read = _read(0, str(tool or ""), args if isinstance(args, dict) else {}, text or "")
    return bool(name) and read.kind in WORKLOADS and _of(read, kind, namespace, name)


# --- what changed ----------------------------------------------------------------------------------------------------

_REF_PATHS = ((re.compile(r"(?:configMapRef|configMapKeyRef)\.name$"), "ConfigMap"),
              (re.compile(r"(?:^|\.)configMap\.name$"), "ConfigMap"),
              (re.compile(r"(?:secretRef|secretKeyRef)\.name$"), "Secret"),
              (re.compile(r"(?:^|\.)secret\.secretName$"), "Secret"),
              (re.compile(r"persistentVolumeClaim\.claimName$"), "PersistentVolumeClaim"))
_IMAGE_PATH = re.compile(r"(?:^|\.)(?:initContainers|containers)\[[^\]]*\]\.image$")
_ENTRY = re.compile(r"^(\S+): (.*) → (.*)$")


def differs_entries(text: str) -> list[str]:
    """The entries of the last line k8s_get_resource_yaml ends with when what kubectl apply last set differs now; [] when
    there is none or it says nothing differs."""
    tail = text.rstrip().rpartition("\n")[2]
    if not tail.startswith(DIFFERS):
        return []
    rest = tail[len(DIFFERS):]
    if rest.startswith(("nothing", "not compared")):
        return []
    return [e for e in rest.split("; ") if e and not re.fullmatch(r"and \d+ more", e)]


def _plain(value: str) -> str:
    value = value.strip()
    try:
        loaded = json.loads(value)
    except (ValueError, RecursionError):
        return ""
    return loaded if isinstance(loaded, str) else ""


def _changes_entries(text: str) -> list[dict]:
    """The entries of the "changes" list of a JSON answer (timeline's changes view), as many as can be read: of an answer
    cut short, the ones before the cut."""
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):
        data = None
    if isinstance(data, dict):
        found = data.get("changes")
        return [c for c in found if isinstance(c, dict)] if isinstance(found, list) else []
    m = re.search(r'"changes"\s*:\s*\[', text)
    out: list[dict] = []
    if m is None:
        return out
    at, decoder = m.end(), json.JSONDecoder()
    while True:
        while at < len(text) and text[at] in " \t\r\n,":
            at += 1
        if at >= len(text) or text[at] != "{":
            return out
        try:
            entry, at = decoder.raw_decode(text, at)
        except (ValueError, RecursionError):
            return out
        if isinstance(entry, dict):
            out.append(entry)


def _items(text: str) -> list[dict]:
    """The objects of a JSON answer: a list's items, or the one object."""
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):
        return []
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return [i for i in data["items"] if isinstance(i, dict)]
    return [data] if isinstance(data, dict) and isinstance(data.get("metadata"), dict) else []


def _changes(read: _Read) -> list[Change]:
    out: list[Change] = []
    for entry in _changes_entries(read.text) if read.tool == "timeline" else ():
        kind, name, when = _kind(entry.get("kind")), str(entry.get("name") or ""), _time(entry.get("when"))
        namespace = str(entry.get("namespace") or "")
        if kind in READ_KINDS:
            what = "created" if entry.get("what") == "created" else "written"
            out.append(Change(READ_KINDS[kind], namespace, name, what, when, read.call))
        elif kind in WORKLOADS and entry.get("what") == "rollout" and any(
                isinstance(c, dict) and c.get("field") == "image" for c in entry.get("changed") or []):
            out.append(Change(WORKLOADS[kind], namespace, name, "image", when, read.call))
    if read.tool == "k8s_get_resources":
        for item in _items(read.text):
            meta = item.get("metadata") or {}
            kind = _kind(item.get("kind") or read.kind)
            if kind in READ_KINDS and isinstance(meta, dict) and (when := _time(meta.get("creationTimestamp"))) is not None:
                out.append(Change(READ_KINDS[kind], str(meta.get("namespace") or read.namespace), str(meta.get("name") or ""),
                                  "created", when, read.call))
    if read.tool != "k8s_get_resource_yaml":
        return out
    if read.kind in READ_KINDS:
        kind = READ_KINDS[read.kind]
        if (when := _time(_metadata(read.text).get("creationTimestamp"))) is not None:
            out.append(Change(kind, read.namespace, read.name, "created", when, read.call))
        if differs_entries(read.text):
            out.append(Change(kind, read.namespace, read.name, "differs", None, read.call))
    elif read.kind in WORKLOADS:
        for entry in differs_entries(read.text):
            m = _ENTRY.match(entry)
            if m is None:
                continue
            path, was, now = m.group(1), _plain(m.group(2)), _plain(m.group(3))
            if _IMAGE_PATH.search(path):
                out.append(Change(WORKLOADS[read.kind], read.namespace, read.name, "image", None, read.call))
                continue
            for pattern, kind in _REF_PATHS:
                if pattern.search(path) and now:
                    out.append(Change(kind, read.namespace, now, "now_read", None, read.call, instead_of=was))
                    break
    return [c for c in out if _is_name(c.name) and (not c.instead_of or _is_name(c.instead_of))]


# --- the check -------------------------------------------------------------------------------------------------------


def _of(read: _Read, kind: str, namespace: str, name: str) -> bool:
    """Whether a read is of the cause, of a part of it (its pods, a Deployment's ReplicaSets and their pods) or, for a Pod
    or a ReplicaSet, of the workload it is part of."""
    if namespace and read.namespace and namespace != read.namespace:
        return False
    if read.name == name and (not read.kind or read.kind == kind or read.kind not in _KINDS):
        return True
    if kind in _OWNERS and read.kind in ("pod", "replicaset") and owned(read.name, name, kind):
        return True
    return kind in ("pod", "replicaset") and read.kind in _OWNERS and owned(name, read.name, read.kind)


def _main(block: Any) -> Optional[dict]:
    causes = block.get("causes") if isinstance(block, dict) else None
    for c in causes if isinstance(causes, list) else []:
        if isinstance(c, dict) and not (isinstance(c.get("kind"), str) and c["kind"].strip().lower() == "none"):
            return c
    return None


def _named(block: Any) -> set[tuple[str, str]]:
    """(kind, name) of every cause of the block, the kind lower case; a name with a key after it ("cm/settings/KEY") gives
    the object's name."""
    causes = block.get("causes") if isinstance(block, dict) else None
    out = set()
    for c in causes if isinstance(causes, list) else []:
        if isinstance(c, dict):
            kind, _ns, name = resource(c.get("resource"))
            out.add((kind, name.split("/")[0]))
    return out


def _is_named(c: Change, named: set[tuple[str, str]]) -> bool:
    return (c.kind.lower(), c.name) in named or ("", c.name) in named


def names_one(block: Any, finding: Finding) -> bool:
    """Whether a block names one of the finding's changed objects as a cause."""
    named = _named(block)
    return any(_is_named(c, named) for c in finding.changes)


def _near(when: Optional[datetime], start: Optional[datetime], latest: Optional[datetime]) -> bool:
    if when is None:
        return True
    if start is not None:
        return start - BEFORE <= when <= start + AFTER
    return latest is None or when >= latest - BEFORE


def check(block: Any, results: Sequence[tuple[str, Any, str]], start: Optional[datetime] = None) -> Optional[Finding]:
    """`results`: each call of the answer as (tool, arguments, the text its result gave the model), the call numbers from 1;
    a call that failed or read nothing has "". `start`: the symptom's start in UTC without a zone (an alert's); without it,
    the main cause's started_at. None when the main cause is not a workload or no change of what it reads is left."""
    main = _main(block)
    if main is None:
        return None
    kind, namespace, name = resource(main.get("resource"))
    if kind not in WORKLOADS or not name:
        return None
    start = start or _time(main.get("started_at"))
    reads = [_read(i, str(tool or ""), args or {}, text or "") for i, (tool, args, text) in enumerate(results, 1) if text]
    stamps = [t for r in reads for t in map(_time, _STAMP.findall(r.text)) if t is not None]
    latest = max(stamps) if stamps else None
    named = _named(block)
    read_by: dict[tuple[str, str], list[int]] = {}

    def note(ref: tuple[str, str], call: int) -> None:
        calls = read_by.setdefault(ref, [])
        if call not in calls:
            calls.append(call)

    related = {r.call for r in reads if r.kind in WORKLOADS and _of(r, kind, namespace, name)}
    for r in reads:
        if r.call in related:
            for ref in _refs(r):
                note(ref, r.call)
    changes = [c for r in reads for c in _changes(r)]
    for c in changes:
        if c.what == "now_read" and c.call in related:  # the workload's own line names what it reads now
            note((c.kind, c.name), c.call)
    # when the cause itself, or for a Pod or a ReplicaSet the workload it is part of, was created (the earliest given)
    births = [t for r in reads if r.call in related and (t := _created(r)) is not None
              and (r.name == name and r.kind == kind or kind in ("pod", "replicaset") and r.kind in _OWNERS)]
    born = min(births) if births else None
    found: list[Change] = []
    for c in changes:
        if namespace and c.namespace and c.namespace != namespace or not _near(c.when, start, latest):
            continue
        if c.what == "created" and (born is None or c.when is None or c.when < born + NEWER):
            continue  # made with the workload, or the workload's age is not known
        if c.what == "image":
            # a Pod or a ReplicaSet named while its workload's template changed the image
            if kind in ("pod", "replicaset") and owned(name, c.name, "deployment" if c.kind == "Deployment" else c.kind.lower()):
                found.append(c)
        elif (c.kind, c.name) in read_by and (c.what != "now_read" or c.call in related):
            found.append(c)
    # a block that names one of them as a cause, wherever in its list, is not asked about the others
    if not found or any(_is_named(c, named) for c in found):
        return None
    return Finding(str(main.get("resource") or ""), found, read_by)


def _stamp(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _said(c: Change) -> str:
    if c.what == "created":
        return f"created at {_stamp(c.when)}" if c.when else "created"
    if c.what == "written":
        return f"written at {_stamp(c.when)}" if c.when else "written"
    if c.what == "differs":
        return "its fields differ from what kubectl apply last set"
    if c.what == "now_read":
        return f"read now in place of {c.instead_of}" if c.instead_of else "read now, added to what it reads"
    return f"its image changed at {_stamp(c.when)}" if c.when else "its image changed"


def ask(finding: Finding) -> str:
    """The server's question about the block: the changed objects with the calls that show them, and what to do. Kinds,
    names, times and call numbers only."""
    cause = finding.cause
    by_object: dict[tuple[str, str, str], list[Change]] = {}
    for c in finding.changes:
        by_object.setdefault((c.kind, c.namespace, c.name), []).append(c)
    lines = []
    for (kind, namespace, name), changes in list(by_object.items())[:MAX_LISTED]:
        said = "; ".join(f"{_said(c)} (call {c.call})" for c in changes)
        where = f"{kind}/{namespace}/{name}" if namespace else f"{kind}/{name}"
        reads = finding.reads.get((kind, name))
        if changes[0].what == "image":
            lines.append(f"- {where}: {said}. {cause} is part of it.")
        else:
            lines.append(f"- {where}: {said}. {cause} reads it" + (f" (call {', '.join(map(str, reads))})." if reads else "."))
    return (
        f"The server read your rca block against the results of this answer's calls. Its main cause, {cause}, is a workload, "
        "and these results show that something it reads, or its own template, changed near the symptom's start:\n"
        + "\n".join(lines) + "\n"
        "Name the object that holds what is wrong. If it is one of these, put it first in \"causes\", with the kind whose meaning "
        f"names what changed and the calls that show it, and {cause} after it in \"path\". If the workload's own template (its "
        "image, command, env, requests or limits) or something else the results show is what is wrong, keep your cause. Either "
        "way, say why in one sentence."
    )
