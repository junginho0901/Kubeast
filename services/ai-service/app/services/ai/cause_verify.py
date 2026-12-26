"""ai.causeMode: the checks of an answer before it is kept (cause_mode.Turn.note_before_answer).

The answer's main cause is the rca block's first cause, or without a block the object of the chat's main hypothesis
(cause_ledger) or the object the text states as the cause (under a heading or after a label that names the cause, else in
the first sentence that does). The code reads it against the
results of the same answer's calls, with no read of its own, and finds:

- cause_not_read: no call read the object. No call names it, one of its pods or the workload of a pod in its arguments,
  no list of its kind names it and no list of pods names one of a workload's: it shows only in other results (an issue
  list, the changes), or in none;
- start_up_only: what the cause's calls show failing is an error at its container's start that ended (a pod log's
  `start-up … ended` shape, `at_start_only`), and none of them shows it going on;
- cause_ended (ai.causeTimeMatch): every failing the results show of the cause ended and none shows it going on, and a
  newer revision of its workload (or a rollback) came after it began while its pods read Ready now, or the last sign of it
  is more than ENDED_GAP before the latest read any call states;
- victim: the cause is a workload, and the results show what it depends on failing or changed before it: a ConfigMap,
  Secret or claim it reads written or created near the start (cause_object.check), its config, a Service that selects it or
  a NetworkPolicy changed before its issue began (`changed_near`), a Service its env calls with no ready endpoint or
  failing, the Service of its name miswired or with no ready endpoint while its pods show nothing failing, a NetworkPolicy
  check that denies its traffic, cluster DNS changed near the start or failing;
- report_block_differ: the rca block's main cause is not what the report states as the cause, or the report never names it;
- unaddressed: another object the results show failing or changed at or before the start (the alert's, else when the
  cause began) that the answer does not name; not one created with more than BURST others (one install), nor a failure
  marked as a start-up's;
- log_errors_unweighed (AI Chat, with the hypotheses block read; whether or not the answer names a cause): a log read of
  the model's own shows error lines (a whole-log read's E shapes, not only a start-up's that ended), and neither a
  hypothesis nor the answer's text names that call;
- log_read_once (the same): the model read a pod's log only as a whole-log read's shapes, which show an error or a
  warning, while its newest lines did not show the whole log, and no call read further in it (around_line, grep,
  head_lines or a time range);
- ruled_out_against_log (AI Chat, with the hypotheses read): a hypothesis ruled out while a log read of the model's own
  that shows error lines is under its "for", or ruled out with reads of Kubernetes state alone while such a log read is
  of its workload's pods;
- logs_not_read (with a log tool offered and a cause named): no call read, or tried to read, the container logs of the
  cause when it is a workload or a pod, of a hypothesis's workload marked cause or symptom, or of a workload the issue
  rows show failing that the answer names — unless what shows of it is only that its containers never started (an image,
  its config, scheduling, a volume, the sandbox);
- previous_not_read (the same): a whole-log read of the run now of such a workload's pod says its container ran before
  and shows no error line, and no call read the run before (previous=true, or a read of the run now that gave the run
  before's end whole; one that read it in part or could not read it does not count).

What a check finds is one line of the note, naming its evidence: the tool and call, the object and the time. The note goes
to the model as the server's own words, so it holds kinds, Kubernetes names, times, call numbers and tool names only, never
text a cluster wrote.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Collection, Iterable, Optional, Sequence

from app.services import cause_object
from app.services.investigation import rca
from app.services.owned_names import names_owned, owned

CHECKS = ("cause_not_read", "start_up_only", "cause_ended", "victim", "report_block_differ", "unaddressed", "log_errors_unweighed",
          "log_read_once", "ruled_out_against_log", "logs_not_read", "previous_not_read")

NEAR_BEFORE = timedelta(hours=2)  # how long before the start a change or a failure is a candidate (cause_object.BEFORE)
SLACK = timedelta(seconds=60)     # how long after the start a time still counts as at it
MAX_NAMED = 3                     # objects one line names
BURST, BURST_SPAN = 3, timedelta(minutes=2)  # more than BURST creations within BURST_SPAN of one (it too) are one install
ENDED_GAP = timedelta(minutes=5)  # a failing whose last sign is this much before the latest read has ended (CrashLoopBackOff's longest wait)

# Kinds as Kubernetes writes them, by the lower-case singular the checks use.
KINDS = {
    "deployment": "Deployment", "statefulset": "StatefulSet", "daemonset": "DaemonSet", "replicaset": "ReplicaSet",
    "pod": "Pod", "job": "Job", "cronjob": "CronJob", "configmap": "ConfigMap", "secret": "Secret",
    "persistentvolumeclaim": "PersistentVolumeClaim", "persistentvolume": "PersistentVolume", "service": "Service",
    "endpoints": "Endpoints", "node": "Node", "networkpolicy": "NetworkPolicy", "ingress": "Ingress",
    "horizontalpodautoscaler": "HorizontalPodAutoscaler", "resourcequota": "ResourceQuota", "limitrange": "LimitRange",
}
_ALIASES = {
    "deploy": "deployment", "deployments": "deployment", "sts": "statefulset", "statefulsets": "statefulset",
    "ds": "daemonset", "daemonsets": "daemonset", "rs": "replicaset", "replicasets": "replicaset", "po": "pod",
    "pods": "pod", "jobs": "job", "cj": "cronjob", "cronjobs": "cronjob", "cm": "configmap", "configmaps": "configmap",
    "secrets": "secret", "pvc": "persistentvolumeclaim", "persistentvolumeclaims": "persistentvolumeclaim",
    "pv": "persistentvolume", "persistentvolumes": "persistentvolume", "svc": "service", "services": "service",
    "ep": "endpoints", "no": "node", "nodes": "node", "netpol": "networkpolicy", "networkpolicies": "networkpolicy",
    "ing": "ingress", "ingresses": "ingress", "hpa": "horizontalpodautoscaler",
    "horizontalpodautoscalers": "horizontalpodautoscaler", "quota": "resourcequota", "resourcequotas": "resourcequota",
    "limitranges": "limitrange",
}
_CLUSTER_SCOPED = frozenset(("node", "persistentvolume"))
# A kind written in Korean next to a name ("web 디플로이먼트", "web-config 컨피그맵의").
_KO_KINDS = (("디플로이먼트", "deployment"), ("스테이트풀셋", "statefulset"), ("데몬셋", "daemonset"),
             ("레플리카셋", "replicaset"), ("크론잡", "cronjob"), ("컨피그맵", "configmap"), ("시크릿", "secret"),
             ("서비스", "service"), ("네트워크 폴리시", "networkpolicy"), ("네트워크폴리시", "networkpolicy"),
             ("노드", "node"), ("파드", "pod"), ("포드", "pod"), ("인그레스", "ingress"))
WORKLOADS = frozenset(cause_object.WORKLOADS)
_OWNERS = frozenset(("deployment", "statefulset", "daemonset", "replicaset", "job", "cronjob"))

# The arguments that name the object a call reads, with the kind the argument itself says ("" for the call's kind).
_NAME_KEYS = {"name": "", "resource_name": "", "pod_name": "pod", "pod": "pod", "service": "service",
              "service_name": "service", "node": "node", "destination": "", "dst": "", "source": "", "src": "",
              "resource": "", "release": "", "workload_name": "", "policy": "networkpolicy", "job": "job"}
# The tools whose calls list objects of the kinds they name (cause_mode.Reads(kinds=True)).
_LIST_TOOLS = frozenset(("k8s_get_resources", "k8s_describe_resource", "k8s_get_resource_yaml", "k8s_jq_query",
                         "k8s_tabular_query", "k8s_get_events"))
_LOG_TOOLS = frozenset(("k8s_get_pod_logs", "logsearch", "loki_query", "loki_patterns", "logfiles", "nodes_log"))
# The tools that read what a workload's containers wrote (not a node's journal), and those a line may name, in order.
_CONTAINER_LOG_TOOLS = _LOG_TOOLS - {"nodes_log"}
LOG_READERS = ("k8s_get_pod_logs", "logsearch", "loki_query")
_ROW_TOOLS = frozenset(("issues", "anomaly_rank"))
_CONNECTIVITY = "k8s_check_service_connectivity"
# The tools whose answers are Kubernetes state, which show no app's own lines.
_STATE_TOOLS = _LIST_TOOLS | _ROW_TOOLS | {"limit_range_violations", "policy_reports"}
_SAFE_ID = re.compile(r"[A-Za-z0-9_.-]{1,16}")

_TOKEN = r"[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?"
_NAME = re.compile(_TOKEN)
_EXPLICIT = re.compile(r"(?<![\w./-])([A-Za-z]+(?:\.[a-z0-9.]+)?)/(" + _TOKEN + r")(?:/(" + _TOKEN + r"))?(?![\w-])")
_BACKTICK = re.compile(r"`([^`\n]{1,300})`")
_WORD_AFTER = re.compile(r"^[`'\"*\s]{0,3}([A-Za-z]+|[가-힣][가-힣 ]{0,8})")
_WORD_BEFORE = re.compile(r"([A-Za-z]+)[`'\"*\s]{1,3}$")

# A pod log answer's head and the line of one shape of its lines (tool-server pod_log_answer.go shapeLine): its first
# line is L<n>, or end-<n> among the newest lines read again after a read stopped at its budget, then →its last line's
# where it has more than one, and after still or ended the numbers its first and last line differ in, in brackets; a
# search without a match lists the shapes as comment lines (whole_log_cause_answers.json,
# test_cause_verify_log_answers.py).
_LOG_HEAD = re.compile(r"^# Pod log of (" + _TOKEN + r")/(" + _TOKEN + r")", re.M)
_SHAPE = re.compile(r"^(?:# )?([EW]) ×\d+ (?:L|end-)\d+(?:→(?:L|end-)\d+)? (\S+)(?: \+(-?\d+)s)?( start-up)? (still|ended)"
                    r"(?: \[[^\]\n]*\])?:", re.M)
_CLOCK = re.compile(r"\d{2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z?")
# States that say a container fails now, as kubectl and the kubelet write them.
_ONGOING = re.compile(r"\b(?:CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|CreateContainerError|"
                      r"RunContainerError|InvalidImageName|FailedScheduling)\b|Back-off restarting failed container")
_ERRORISH = re.compile(r"error|exception|fail|refused|timeout|timed out|fatal|panic|denied|unavailable|cannot|can't|"
                       r"could not|unable", re.I)
_LIST_KEY = re.compile(r'"(issues|changes|findings|items|shapes)"\s*:\s*\[')
# What the kubelet, kubectl and the issue rows write of a container that ran (restarts, probes, a run state), and of
# containers that never started (an image, their config, scheduling, a volume, the sandbox).
_RAN = re.compile(r"CrashLoopBackOff|Back-off restarting|OOMKilled|\bRestarted\b|(?:Liveness|Readiness|Startup) probe failed|"
                  r"\bUnhealthy\b|\bNotReady\b|Last State:\s+Terminated|Exit Code:\s+[1-9]|Restart Count:\s+[1-9]|"
                  r'"restarts"\s*:\s*[1-9]|\b[1-9]\d* Running\b|\b(?:State|Status):\s+Running\b|"phase"\s*:\s*"Running"')
_NOT_STARTED = re.compile(r"ImagePullBackOff|ErrImagePull|InvalidImageName|CreateContainerConfigError|CreateContainerError|"
                          r"RunContainerError|ContainerCreating|PodInitializing|FailedScheduling|Unschedulable|FailedMount|"
                          r"FailedAttachVolume|FailedCreatePodSandBox|\bPending\b")
# A whole-log read of the run now of a container that ran before (tool-server pod_log_answer.go runsLine).
_RAN_BEFORE = re.compile(r"^# Container \S+ started \S+; it ran before, and that run ended \S+ \(previous=true reads it\)\.",
                         re.M)
# Such a read that gave the run before's end, or found it without a line (tool-server pod_log_before.go beforeTitle); a
# read of it in part or one that failed says otherwise. A run now without a line starts with its own head.
_BEFORE_READ = re.compile(r"^# The run before \(previous=true\)(?:, its (?:last )?\d+ lines? read again:| holds no line\.$)", re.M)
_NO_LINE_HEAD = re.compile(r"^# No line was read: the log of (" + _TOKEN + r")/(" + _TOKEN + r") \(the run now\)", re.M)
# A whole-log read whose newest lines are every line read, and the arguments that read a part of a log.
_NEWEST = re.compile(r"^# The newest (\d+) of the (\d+) lines read", re.M)
_NARROWING = ("around_line", "grep", "head_lines", "since", "since_time", "until_time")
# A call the answer's text names: "call 5", "calls 3 and 5", "[call 5]", "call #5", or the Korean word for a call before
# or after its number.
_CALL_SAID = re.compile(r"\bcalls?\s+#?((?:\d+(?:\s*(?:,|and|&)\s*#?)?)+)|\ud638\ucd9c\s*#?(\d+)|(?<!\d)(\d+)\s*\ubc88\s*\ud638\ucd9c",
                        re.I)

# The report's statement of the cause.
_HEADING = re.compile(r"^[ \t]{0,3}(?:#{1,6}[ \t]+([^\n]*[^ \t#\n]|[^\n])[ \t#]*|(?:\*\*|__)([^*_\n]{1,80}?)(?:\*\*|__)[ \t]*(?::[ \t]*)?)$",
                      re.M)
_CAUSE_WORD = re.compile(r"root[ -]?causes?|\bcauses?\b|원인", re.I)
_NOT_THE_CAUSE = re.compile(r"possible|candidate|other|ruled|hypothes|alternative|가능|후보|배제|가설|다른", re.I)
_LABEL = re.compile(r"^[ \t]*(?:[-*][ \t]+)?(?:(?:\*\*|__)[ \t]*)?((?:the |main |likely |probable )?root[ -]?cause|"
                    r"(?:the |main |likely |probable )?cause|근본[ \t]?원인|주[ \t]?원인|원인)[ \t]*(?:(?:\*\*|__)[ \t]*)?[:：]"
                    r"[ \t]*(?:\*\*|__)?(.*)$", re.I | re.M)
_SENTENCES = re.compile(r"(?<=[.!?。])\s+|\n+")
_SENTENCE_CAUSE = re.compile(r"root[ -]?cause|caused by|the cause (?:is|was)|원인은|원인이|때문", re.I)
# A connector before the cause (the first object after it is the cause) or after it (the last object before it).
_AFTER_IT = re.compile(r"\b(?:because(?: of)?|due to|caused by|as a result of|stems from|comes from|results from)\b|"
                       r"원인은|원인이", re.I)
_BEFORE_IT = re.compile(r"때문|(?:으)?로 인해|탓|에 의해")
_DNS_NAMES = ("coredns", "kube-dns")
_DNS_SAID = re.compile(r"(?<![A-Za-z0-9])(?:dns|coredns|kube-dns)(?![A-Za-z0-9])", re.I)
_POLICY_SAID = re.compile(r"network ?polic|networkpolic|netpol|네트워크 ?폴리시", re.I)


def kind_of(word: Any) -> str:
    """The lower-case singular of a kind as written ("Deployment", "deploy", "deployment.apps"); "" when not one."""
    w = str(word or "").strip().lower().split(".")[0]
    w = _ALIASES.get(w, w)
    return w if w in KINDS else ""


def _is_name(name: Any) -> bool:
    return isinstance(name, str) and bool(_NAME.fullmatch(name))


def _list(value: Any) -> list:
    return value if isinstance(value, list) else []


@dataclass(frozen=True)
class Ref:
    """An object: its kind lower case and singular ("" not known), namespace ("" not known) and name."""
    kind: str = ""
    namespace: str = ""
    name: str = ""

    def said(self) -> str:
        return "/".join(p for p in (KINDS.get(self.kind, ""), self.namespace, self.name) if p)

    def key(self) -> tuple[str, str, str]:
        return (self.kind, self.namespace, self.name)


def parse_ref(text: Any) -> Ref:
    """"Kind/namespace/name", "Kind/name", "namespace/name" or "name" (a key after it, "cm/ns/x/KEY", is left out); an
    empty Ref when a part is not a Kubernetes name."""
    parts = [p.strip() for p in str(text or "").strip().strip("`").split("/") if p.strip()]
    kind = kind_of(parts[0]) if len(parts) >= 2 else ""
    if kind:
        parts = parts[1:]
    if len(parts) == 1 or (kind in _CLUSTER_SCOPED and parts):
        return Ref(kind, "", parts[0]) if _is_name(parts[0]) else Ref()
    if (len(parts) == 2 or (kind and len(parts) >= 2)) and _is_name(parts[0]) and _is_name(parts[1]):
        return Ref(kind, parts[0], parts[1])
    return Ref()


def _part(name: str, cause: Ref, kind: str = "") -> bool:
    """Whether an object named `name` is the cause, one of its pods or ReplicaSets, or the workload of a Pod or ReplicaSet.
    `kind` is the object's, "" when not said (then it is judged as a workload's object by its name)."""
    if not name or not cause.name:
        return False
    if name == cause.name:
        return True
    if kind and kind not in _OWNERS and kind != "pod":
        # a ConfigMap, a Service: how its name begins says nothing of whose it is; only the workload's own name is taken
        return cause.kind in ("pod", "replicaset") and owned(cause.name, name, "any")
    if kind in _OWNERS and kind != "replicaset" and not (kind == "job" and cause.kind in ("cronjob", "")):
        # another workload is no part of this one, though it may own the pod or ReplicaSet that is the cause
        return cause.kind in ("pod", "replicaset") and owned(cause.name, name, "any")
    if (cause.kind in _OWNERS or not cause.kind) and owned(name, cause.name, cause.kind):
        return True
    return cause.kind in ("pod", "replicaset") and owned(cause.name, name, "any")


def _same(ref: Ref, cause: Ref) -> bool:
    if cause.namespace and ref.namespace and cause.namespace != ref.namespace:
        return False
    return _part(ref.name, cause, ref.kind)


_TIES = frozenset(("mounts", "selects", "network_policy"))  # resource_graph's edges between a pod and what it uses or is selected by


def uses(workload: Ref, obj: Ref, calls: Sequence["Call"]) -> Optional[bool]:
    """Whether the results tie a ConfigMap, Secret, claim, Service or NetworkPolicy to the workload: a read of its spec
    names it (cause_object.refs_of), an edge of the resource graph or an issue's changed_near joins them. False when its
    spec was read whole and names no such ConfigMap, Secret or claim; None when no result says."""
    if workload.namespace and obj.namespace and workload.namespace != obj.namespace:
        return False
    from app.services.ai import tool_result_compact

    spec = False
    for call in calls:
        if not call.ok:
            continue
        if call.tool in ("k8s_get_resource_yaml", "k8s_describe_resource") and \
                cause_object.read_is_of(call.tool, call.args, call.text, workload.said()):
            if (KINDS.get(obj.kind, ""), obj.name) in cause_object.refs_of(call.tool, call.args, call.text):
                return True
            spec = spec or not (call.recut or tool_result_compact.was_cut(call.text))
        for d in call.objects():
            if d.get("type") in _TIES:
                ends = [parse_ref(d.get("source")), parse_ref(d.get("target"))]
                if any(e.kind == obj.kind and e.name == obj.name for e in ends) and any(_same(e, workload) for e in ends):
                    return True
            elif isinstance(d.get("changed_near"), list):
                ref = _ref_of(d, call.ns())
                if ref is not None and _same(ref, workload) and any(
                        isinstance(n, dict) and n.get("relation") in ("config", "selects_it", "policy")
                        and kind_of(n.get("kind")) == obj.kind and n.get("name") == obj.name for n in d["changed_near"]):
                    return True
    return False if spec and obj.kind in ("configmap", "secret", "persistentvolumeclaim") else None


def may_use(workload: Ref, obj: Ref, calls: Sequence["Call"]) -> bool:
    """uses(), and where no result says, a name that begins with the workload's: enough to read the object or to keep a
    note back, never to count it as the workload's own."""
    if obj.kind in _OWNERS or obj.kind in ("", "pod") or workload.kind not in WORKLOADS:
        return False
    tied = uses(workload, obj, calls)
    return bool(tied) or tied is None and obj.name.startswith(workload.name + "-")


def _word(name: str, text: str) -> bool:
    """Whether a text names `name` on its own (not inside a longer name)."""
    return bool(name) and re.search(r"(?<![A-Za-z0-9_-])" + re.escape(name) + r"(?![A-Za-z0-9_-])", text or "",
                                    re.I) is not None


def _stamp(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _time(value: Any) -> Optional[datetime]:
    return cause_object._time(value)


def _tool(name: str) -> str:
    """A call's tool as the note names it: a tool of the catalogue only."""
    from app.services.ai.cause_mode import TOOL_AXES

    return name if name in TOOL_AXES else "a tool"


# ---------------------------------------------------------------------------------------------------------------------
# The calls


@dataclass
class Call:
    """One call of the answer as the checks read it: its number from 1 (the rca block's), tool, arguments, whether it
    answered, and the text the model read of its result ("" for one that failed)."""
    number: int
    tool: str
    args: dict
    ok: bool
    text: str = ""
    _objects: Optional[list] = field(default=None, repr=False, compare=False)
    recut: bool = field(default=False, repr=False, compare=False)  # ai.toolResultsJSON cut the result again for the model

    def ns(self) -> str:
        value = self.args.get("namespace")
        return value if _is_name(value) else ""

    def objects(self) -> list[dict]:
        """The JSON objects of the result (cut short: of its lists' entries before the cut)."""
        if self._objects is None:
            self._objects = _objects(self.text) if self.ok and self.text else []
        return self._objects

    def said(self) -> str:
        return f"{_tool(self.tool)} (call {self.number})"


def _walk(value: Any, depth: int = 0) -> Iterable[dict]:
    if depth > 6:
        return
    if isinstance(value, dict):
        yield value
        for v in value.values():
            yield from _walk(v, depth + 1)
    elif isinstance(value, list):
        for v in value:
            yield from _walk(v, depth + 1)


def _objects(text: str) -> list[dict]:
    if not text.lstrip().startswith(("{", "[")):
        return []
    try:
        return list(_walk(json.loads(text)))
    except (ValueError, RecursionError):
        pass
    out: list[dict] = []
    decoder = json.JSONDecoder()
    for m in _LIST_KEY.finditer(text):
        at = m.end()
        while True:
            while at < len(text) and text[at] in " \t\r\n,":
                at += 1
            if at >= len(text) or text[at] != "{":
                break
            try:
                entry, at = decoder.raw_decode(text, at)
            except (ValueError, RecursionError):
                break
            out.extend(_walk(entry))
    return out


def _ref_of(d: dict, namespace: str = "") -> Optional[Ref]:
    """The object one JSON object of a result is about: its kind and name, its metadata, or an anomaly finding's target."""
    meta = d.get("metadata") if isinstance(d.get("metadata"), dict) else None
    if meta is not None and _is_name(meta.get("name")):
        ns = meta.get("namespace")
        return Ref(kind_of(d.get("kind")), ns if _is_name(ns) else namespace, meta["name"])
    if _is_name(d.get("name")) and kind_of(d.get("kind")):
        ns = d.get("namespace")
        return Ref(kind_of(d["kind"]), ns if _is_name(ns) else namespace, d["name"])
    if isinstance(d.get("target"), str) and "verdict" in d:
        ref = parse_ref(d["target"])
        if ref.name and ref.kind:
            return ref if ref.namespace or ref.kind in _CLUSTER_SCOPED else Ref(ref.kind, namespace, ref.name)
    return None


def _row_start(d: dict) -> Optional[datetime]:
    """When a failure row (issues, anomaly_rank) began: its since, first_seen or timing's first, the earliest given."""
    timing = d.get("timing") if isinstance(d.get("timing"), dict) else {}
    times = [t for t in (_time(d.get("since")), _time(d.get("first_seen")), _time(timing.get("first"))) if t is not None]
    return min(times) if times else None


def _failing(d: dict) -> bool:
    """Whether a JSON object is a row of something failing: a critical issue or an anomalous finding."""
    return d.get("kind") != "Collector" and (d.get("severity") == "critical" or d.get("verdict") == "anomalous")


def _arg_refs(call: Call) -> Iterable[Ref]:
    """The objects a call's arguments name, each with the kind its argument or the call says when that is one."""
    kinds = _call_kinds(call)
    for key, value in call.args.items():
        if not isinstance(value, str):
            continue
        if key in _NAME_KEYS:
            ref = parse_ref(value)
            kind = ref.kind or _NAME_KEYS[key] or (next(iter(kinds)) if len(kinds) == 1 else "")
        elif key == "label_selector":  # app=web: the pods of web
            for part in value.split(","):
                ref = parse_ref(part.partition("=")[2].strip())
                if ref.name:
                    yield ref
            continue
        else:
            continue
        if ref.name:
            yield Ref(kind, ref.namespace, ref.name)


def _call_kinds(call: Call) -> set[str]:
    out = set()
    for key in ("resource_type", "kind", "workload_kind"):
        value = call.args.get(key)
        if isinstance(value, str):
            out |= {kind_of(p.split("/")[0]) for p in value.split(",")} - {""}
    return out


def _targets(call: Call, cause: Ref) -> bool:
    """Whether a call's arguments name the cause or a part of it (not another kind's object of the same name)."""
    if cause.namespace and call.ns() and call.ns() != cause.namespace:
        return False
    for ref in _arg_refs(call):
        if (ref.namespace and cause.namespace and ref.namespace != cause.namespace) or not _part(ref.name, cause, ref.kind):
            continue
        if not ref.kind or not cause.kind or ref.kind == cause.kind or ref.name != cause.name:
            return True
    return False


def _names_a_part(cause: Ref, text: str) -> bool:
    """Whether a text names one of the workload's pods or ReplicaSets."""
    return names_owned(cause.name, cause.kind, text)


def reads_of(cause: Ref, calls: Sequence[Call]) -> list[int]:
    """The calls that read the cause: their arguments name it or a part of it, or they list its kind and name it, or
    list pods and name one of a workload's."""
    out = []
    for call in calls:
        if not call.ok:
            continue
        kinds = _call_kinds(call)
        in_namespace = not cause.namespace or not call.ns() or call.ns() == cause.namespace
        if _targets(call, cause):
            out.append(call.number)
        elif call.tool in _LIST_TOOLS and in_namespace and (not cause.kind or cause.kind in kinds) and \
                _word(cause.name, call.text):
            out.append(call.number)
        elif call.tool in _LIST_TOOLS and in_namespace and cause.kind in _OWNERS and kinds & {"pod", "replicaset"} and \
                _names_a_part(cause, call.text):
            out.append(call.number)
    return out


def _pods_of(call: Call) -> list[str]:
    out = [m.group(2) for m in _LOG_HEAD.finditer(call.text)]
    for key in ("pod_name", "pod"):
        if _is_name(call.args.get(key)):
            out.append(call.args[key])
    return out


def known_names(calls: Sequence[Call]) -> dict[str, set[str]]:
    """The names the calls read or their results list, each with the kinds it was read as ("" when not known)."""
    out: dict[str, set[str]] = {}
    for call in calls:
        if not call.ok:
            continue
        for ref in _arg_refs(call):
            out.setdefault(ref.name, set()).add(ref.kind)
        for d in call.objects():
            ref = _ref_of(d, call.ns())
            if ref is not None:
                out.setdefault(ref.name, set()).add(ref.kind)
        for m in _LOG_HEAD.finditer(call.text):
            out.setdefault(m.group(2), set()).add("pod")
    return out


def _changes(call: Call) -> list[tuple[Ref, str, datetime]]:
    """The changes a result shows (the changes view's, changed_near's), each (object, what in fixed words, when)."""
    out = []
    for d in call.objects():
        if "when" not in d or "what" not in d:
            continue
        ref, when, what = _ref_of(d, call.ns()), _time(d.get("when")), str(d.get("what") or "")
        if ref is None or when is None:
            continue
        if what in ("written", "created"):
            said = what
        elif what == "rollout":
            said = "rolled out"
        elif what == "release revision":
            said = "released"
        elif what.startswith("sync"):
            said = "synced"
        elif what == "condition Ready" and d.get("to") in ("False", "Unknown"):
            said = "not ready"
        elif what.startswith("condition ") and what.endswith("Pressure") and d.get("to") == "True":
            said = "under pressure"
        else:
            continue  # a restart or a scale follows a cause
        out.append((ref, said, when))
    return out


def _window(at: Optional[datetime], when: Optional[datetime]) -> bool:
    return at is not None and when is not None and at - NEAR_BEFORE <= when <= at + SLACK


# ---------------------------------------------------------------------------------------------------------------------
# The answer


@dataclass
class Stated:
    """What the report states as the cause: the text that says it, the objects that text names, in order, and its main one."""
    text: str = ""
    refs: list = field(default_factory=list)
    main: Optional[Ref] = None


def _section(report: str) -> str:
    """The part of the report that states the cause: under a heading or after a label that names it, the earlier of the
    two, else the first sentence that does; "" when none does."""
    found: list[tuple[int, str]] = []
    for m in _HEADING.finditer(report):
        title = m.group(1) or m.group(2) or ""
        if _CAUSE_WORD.search(title) and not _NOT_THE_CAUSE.search(title):
            rest = report[m.end():]
            nxt = _HEADING.search(rest)
            found.append((m.start(), rest[:nxt.start() if nxt else len(rest)].strip()[:800]))
            break
    for m in _LABEL.finditer(report):
        if not _NOT_THE_CAUSE.search(m.group(1)):
            rest = report[m.start(2):]
            end = re.search(r"\n[ \t]*\n|\n[ \t]*(?:#|[-*][ \t])", rest)
            found.append((m.start(), rest[:end.start() if end else len(rest)].strip()[:600]))
            break
    found = [f for f in found if f[1]]
    if found:
        return min(found)[1]
    for sentence in _SENTENCES.split(report):
        if _SENTENCE_CAUSE.search(sentence):
            return sentence.strip()[:600]
    return ""


def _kind_near(text: str, start: int, end: int) -> str:
    after = _WORD_AFTER.match(text[end:end + 16])
    if after:
        word = after.group(1).strip()
        kind = kind_of(word) or next((k for ko, k in _KO_KINDS if word.startswith(ko)), "")
        if kind:
            return kind
    before = _WORD_BEFORE.search(text[max(0, start - 30):start])
    return kind_of(before.group(1)) if before else ""


def _refs_in(text: str, known: dict[str, set[str]]) -> list[tuple[int, Ref]]:
    """The objects a text names, by where: Kind/namespace/name and Kind/name, a name in backticks or next to a kind word,
    and a name the calls read; without a kind written, the kind the calls read it as when that is one (a workload first)."""
    found: dict[str, tuple[int, Ref]] = {}

    def add(at: int, ref: Ref) -> None:
        if not ref.name:
            return
        kinds = known.get(ref.name, set()) - {""}
        if not ref.kind and len(kinds) == 1:
            ref = Ref(next(iter(kinds)), ref.namespace, ref.name)
        elif (not ref.kind or (ref.kind == "pod" and "pod" not in kinds)) and (kinds - {"pod"}) & WORKLOADS:
            # "the web pods": the workload web, which the calls read
            ref = Ref(sorted((kinds - {"pod"}) & WORKLOADS)[0], ref.namespace, ref.name)
        if ref.name not in found or at < found[ref.name][0]:
            found[ref.name] = (at, ref)

    for m in _EXPLICIT.finditer(text):
        kind = kind_of(m.group(1))
        if kind:
            add(m.start(), Ref(kind, m.group(2), m.group(3)) if m.group(3) else Ref(kind, "", m.group(2)))
    for m in _BACKTICK.finditer(text):
        ref = parse_ref(m.group(1))
        near = _kind_near(text, m.start(), m.end())
        if ref.name and (ref.kind or near or ref.name in known):
            add(m.start(), ref if ref.kind else Ref(near, ref.namespace, ref.name))
    for name in known:
        m = re.search(r"(?<![A-Za-z0-9_./-])" + re.escape(name) + r"(?![A-Za-z0-9_/-])", text)
        if m is not None:
            add(m.start(), Ref(_kind_near(text, m.start(), m.end()), "", name))
    return sorted(found.values(), key=lambda f: f[0])


def stated(report: str, known: dict[str, set[str]]) -> Stated:
    """What the report states as the cause, and its main object: after a connector that leads to it ("because", "due to",
    "caused by") the first object named, before one that follows it ("때문", "로 인해") the last, else the first."""
    text = _section(report or "")
    if not text:
        return Stated()
    refs = _refs_in(text, known)
    out = Stated(text, [r for _, r in refs])
    if not refs:
        return out
    after, before = _AFTER_IT.search(text), _BEFORE_IT.search(text)
    if after and (before is None or after.start() <= before.start()):
        out.main = next((r for at, r in refs if at >= after.end()), refs[0][1])
    elif before:
        prior = [r for at, r in refs if at < before.start()]
        out.main = prior[-1] if prior else refs[0][1]
    else:
        out.main = refs[0][1]
    return out


def _main_of(block: Optional[dict]) -> Optional[dict]:
    causes = block.get("causes") if isinstance(block, dict) else None
    for c in causes if isinstance(causes, list) else []:
        if isinstance(c, dict) and rca.is_cause(c) and isinstance(c.get("resource"), str):
            return c
    return None


# ---------------------------------------------------------------------------------------------------------------------
# The checks


@dataclass
class Found:
    """One check that failed: its name (CHECKS), its line of the note, and the objects it names (kind, namespace, name)."""
    check: str
    line: str
    objects: list = field(default_factory=list)


def _not_read(cause: Ref, calls: Sequence[Call], reads: Sequence[int], offered: Iterable[str]) -> Optional[Found]:
    if reads:
        return None
    shown = [c for c in calls if c.ok and (_word(cause.name, c.text) or
                                           (cause.kind in _OWNERS and _names_a_part(cause, c.text)))][:MAX_NAMED]
    tools = [t for t in ("k8s_describe_resource", "k8s_get_resource_yaml") if t in set(offered)]
    read = f" ({', '.join(tools)})" if tools else ""
    if shown:
        return Found("cause_not_read", f"- Not read: no call read {cause.said()} itself; it shows only in "
                                       f"{', '.join(c.said() for c in shown)}. Read it{read}, or name as the cause what a "
                                       "call showed at fault.")
    return Found("cause_not_read", f"- Not read: no result of this answer's calls names {cause.said()}. Read it{read}, or "
                                   "name as the cause only what a call showed at fault.")


def _about(d: dict, call: Call, cause: Ref) -> bool:
    ref = _ref_of(d, call.ns())
    if ref is not None:
        return _same(ref, cause)
    pods = d.get("pods")
    return isinstance(pods, list) and any(isinstance(p, str) and _part(p.split("/")[-1], cause) for p in pods)


@dataclass
class _Seen:
    """What the calls that read a cause show of its failing: the errors that were at its container's start only (`once`),
    whether one goes on (`going`), a log error that ended and was not a start-up's (`text_ended`), a call of a kind not
    judged here (`other`), and, for each failing that ended, the call and when it first and last was (`ended`); `unknown`:
    a failing whose row or shape does not say whether it goes on."""
    once: list = field(default_factory=list)
    going: bool = False
    text_ended: bool = False
    other: bool = False
    ended: list = field(default_factory=list)  # (call, first, last, how many times) of each
    unknown: bool = False
    other_tools: list = field(default_factory=list)  # the tools of the calls counted in `other`


_DATE_OF_CLOCKS = re.compile(r"times are UTC on (\d{4}-\d{2}-\d{2})")


def _clock_times(call: Call, clocks: str) -> tuple[Optional[datetime], Optional[datetime]]:
    """The first and last time of a whole-log read's shape from its clocks ("07:00:00→07:00:36"), on the date its head
    names; None for each that cannot be read."""
    day = _DATE_OF_CLOCKS.search(call.text)
    first, _, last = clocks.partition("→")
    if day is None or not _CLOCK.fullmatch(first):
        return None, None
    return _time(f"{day.group(1)}T{first}Z"), _time(f"{day.group(1)}T{last or first}Z") if (not last or _CLOCK.fullmatch(last)) else None


def _seen(cause: Ref, calls: Sequence[Call], reads: Sequence[int], evidence: Sequence[int]) -> _Seen:
    by_number = {c.number: c for c in calls}
    cited = [by_number[n] for n in evidence if n in by_number and by_number[n].ok]
    if not cited:
        cited = [c for c in calls if c.ok and (c.number in reads or
                                               (c.tool in _LOG_TOOLS and any(_part(p, cause) for p in _pods_of(c))))]
    seen = _Seen()
    for call in cited:
        if call.tool in _LOG_TOOLS:
            for m in _SHAPE.finditer(call.text):
                if m.group(1) != "E":
                    continue
                if m.group(4) and m.group(5) == "ended":
                    first = m.group(2).split("→")[0]
                    when = first if _CLOCK.fullmatch(first) else ""
                    after = f"+{m.group(3)}s after the start" if m.group(3) else ""
                    seen.once.append((call, ", ".join(p for p in (when, after) if p) or "at the start"))
                    seen.ended.append((call, *_clock_times(call, m.group(2)), _times_of(m.group(0))))
                elif m.group(5) == "ended":
                    seen.text_ended = True
                    seen.ended.append((call, *_clock_times(call, m.group(2)), _times_of(m.group(0))))
                else:
                    seen.going = True
            for d in call.objects():
                if not _ERRORISH.search(str(d.get("shape") or "")):
                    continue
                if d.get("at_start_only") is True:
                    seen.once.append((call, "at_start_only"))
                    seen.ended.append((call, _time(d.get("first")), _time(d.get("last")), _count_of(d.get("count"))))
                elif d.get("still") == "yes":
                    seen.going = True
                elif d.get("still") == "no":
                    seen.ended.append((call, _time(d.get("first")), _time(d.get("last")), _count_of(d.get("count"))))
                else:
                    seen.unknown = True
        elif call.tool in _ROW_TOOLS or call.tool in _LIST_TOOLS:
            for d in call.objects():
                if not _about(d, call, cause):
                    # a Service that selects its pods and fails now shows the failing goes on
                    ref = _ref_of(d, call.ns())
                    now = d.get("timing") if isinstance(d.get("timing"), dict) else {}
                    if ref is not None and ref.kind == "service" and (now.get("still") == "yes" or _failing(d) and not now) \
                            and may_use(cause, ref, calls):
                        seen.going = True
                    continue
                timing = d.get("timing") if isinstance(d.get("timing"), dict) else {}
                if timing.get("at_start_only") is True:
                    seen.once.append((call, "at_start_only"))
                    seen.ended.append((call, _time(timing.get("first")), _time(timing.get("last")), _count_of(timing.get("count"))))
                elif timing.get("still") == "yes" or (_failing(d) and not timing):
                    seen.going = True
                elif timing.get("still") == "no":
                    seen.ended.append((call, _time(timing.get("first")), _time(timing.get("last")), _count_of(timing.get("count"))))
                elif _failing(d):
                    seen.unknown = True
            if call.tool in _LIST_TOOLS and _ONGOING.search(call.text):
                seen.going = True
        else:
            seen.other = True  # a change, a metric, a trace or a flow: not judged here
            seen.other_tools.append(call.tool)
    return seen


def _count_of(value: Any) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _times_of(line: str) -> Optional[int]:
    """The count of a whole-log shape line ("E ×6 L10→L590 …")."""
    m = re.search(r"×(\d+)", line)
    return int(m.group(1)) if m else None


def _start_up_only(cause: Ref, calls: Sequence[Call], reads: Sequence[int], evidence: Sequence[int]) -> Optional[Found]:
    seen = _seen(cause, calls, reads, evidence)
    once, going, other = seen.once, seen.going or seen.text_ended, seen.other
    if not once or going or other:
        return None
    call, when = once[0]
    return Found("start_up_only", f"- Start-up only: what {call.said()} shows failing of {cause.said()} is an error at its "
                                  f"container's start that ended ({when}), and no call shows it going on. Check what fails "
                                  "now (an error still logged, the restarts, the requests), or name what does.")


# The tools whose answer can show a failing that goes on now (metrics, queries, trace latency, flows, connectivity, alerts): one
# of them among the calls an answer cites keeps cause_ended back (ai.causeTimeMatch).
NOW_TOOLS = frozenset({"prometheus_query", "get_pod_metrics", "get_node_metrics", "traces_search", "traces_get", "traces_metrics",
                       "traces_compare", "network_flows", "network_drops", "network_top_flows", "k8s_check_service_connectivity",
                       "alerts_list"})
_READ_AT = re.compile(r"\bRead at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)")
_PODS_READY = re.compile(r"^\s*(\d+)/(\d+)$")
_TABLE_ROW = re.compile(r"^(" + _TOKEN + r")\s+(\d+)/(\d+)\s+(\S+)", re.M)


def _read_time(call: Call) -> Optional[datetime]:
    """When a call read what it shows, where its result says: an answer's generated_at, a whole-log read's "Read at"."""
    times = [_time(m.group(1)) for m in _READ_AT.finditer(call.text)]
    times += [_time(d.get("generated_at")) for d in call.objects()]
    times = [t for t in times if t is not None]
    return max(times) if times else None


def _warning_times(cause: Ref, call: Call) -> list[tuple[Optional[datetime], Optional[datetime], Optional[int]]]:
    """The first and last time, and the count, of each Warning event about the cause (or one of its pods) a call lists: in the
    timeline's form (`involved_object`, `first_seen`, `last_seen`) and the events tool's (`object`, `first_timestamp`,
    `last_timestamp`)."""
    out = []
    for d in call.objects():
        obj = d.get("involved_object") if isinstance(d.get("involved_object"), dict) else d.get("object")
        if d.get("type") != "Warning" or not isinstance(obj, dict):
            continue
        namespace = str(obj.get("namespace") or d.get("namespace") or call.ns())
        if _is_name(obj.get("name")) and _same(Ref(kind_of(obj.get("kind")), namespace, obj["name"]), cause):
            last = _time(d.get("last_seen")) or _time(d.get("last_timestamp")) or _time(d.get("timestamp"))
            out.append((_time(d.get("first_seen")) or _time(d.get("first_timestamp")) or last, last, _count_of(d.get("count"))))
    return out


def _new_revision_after(cause: Ref, calls: Sequence[Call], began: Optional[datetime]) -> Optional[datetime]:
    """When the newest rollout of the cause's workload that the changes view lists after `began` was made (a rollback is a
    rollout of its own there); None when none is, or the failing's start is not known."""
    if began is None or cause.kind not in WORKLOADS:
        return None
    found = []
    for call in calls:
        if not call.ok or call.tool != "timeline":
            continue
        for entry in cause_object._changes_entries(call.text):
            ref = Ref(kind_of(entry.get("kind")), str(entry.get("namespace") or call.ns()), str(entry.get("name") or ""))
            when = _time(entry.get("when"))
            if entry.get("what") == "rollout" and ref.name and _is_name(ref.name) and _same(ref, cause) and when is not None \
                    and when > began:
                found.append(when)
    return max(found) if found else None


def _pods_ready_now(cause: Ref, calls: Sequence[Call]) -> bool:
    """Whether the results show the cause's pods Ready (n of n containers, Running) and none of them not."""
    ready = not_ready = False
    for call in calls:
        if not call.ok or call.tool not in _LIST_TOOLS:
            continue
        rows = []
        for d in call.objects():
            name, state = d.get("name"), d.get("ready")
            if isinstance(name, str) and _part(name, cause) and isinstance(state, str) and (m := _PODS_READY.match(state)):
                rows.append((m.group(1), m.group(2), str(d.get("status") or "Running")))
        rows += [(m.group(2), m.group(3), m.group(4)) for m in _TABLE_ROW.finditer(call.text) if _part(m.group(1), cause)]
        for have, want, status in rows:
            if have == want and have != "0" and status == "Running":
                ready = True
            else:
                not_ready = True
    return ready and not not_ready


def _cause_ended(cause: Ref, calls: Sequence[Call], reads: Sequence[int], evidence: Sequence[int]) -> Optional[Found]:
    """ai.causeTimeMatch: every failing the calls show of the cause ended and none shows it going on, and either a newer
    revision of its workload (or a rollback) came after the failing began and its pods read Ready now, or the last failing
    is more than ENDED_GAP before the latest read of any call."""
    seen = _seen(cause, calls, reads, evidence)
    if seen.going or seen.unknown or (evidence and NOW_TOOLS.intersection(seen.other_tools)):  # a cited read of what is now
        return None
    ended = list(seen.ended)
    for call in calls:
        if call.ok and call.tool in ("timeline", "k8s_get_events"):
            ended += [(call, first, last, count) for first, last, count in _warning_times(cause, call)]
    if not ended:
        return None
    firsts = [t for _c, first, _l, _n in ended if (t := first) is not None]
    lasts = [t for _c, _f, last, _n in ended if (t := last) is not None]
    began, last = (min(firsts) if firsts else None), (max(lasts) if lasts else None)
    revised = _new_revision_after(cause, calls, began)
    if revised is not None and (last is None or last <= revised + SLACK) and _pods_ready_now(cause, calls):
        stopped = last or revised
    else:
        # what came every so often is quiet for a while between two signs: it has ended only after twice its usual gap
        gap = max([ENDED_GAP] + [2 * (l - f) / (n - 1) for _c, f, l, n in ended
                                 if f is not None and l is not None and n is not None and n >= 2 and l > f])
        reads_at = [t for c in calls if c.ok and (t := _read_time(c)) is not None]
        if last is None or not reads_at or max(reads_at) - last <= gap:
            return None
        stopped = last
    call = next((c for c, _f, t, _n in ended if t == last), ended[0][0])
    return Found("cause_ended", f"- Ended: what {call.said()} shows failing of {cause.said()} stopped at {_stamp(stopped)}, and no call "
                                f"shows it going on. If the symptom asked about goes on after {_stamp(stopped)}, name what still "
                                "fails after it; if it stopped too, say the problem has ended.")


class _Victim:
    """The victim check's findings: at most MAX_NAMED, one per object."""

    def __init__(self) -> None:
        self.lines: list[str] = []
        self.objects: list[tuple[str, str, str]] = []

    def add(self, line: str, ref: Ref) -> None:
        if ref.key() not in self.objects and len(self.lines) < MAX_NAMED:
            self.lines.append(line)
            self.objects.append(ref.key())


def _victim(cause: Ref, calls: Sequence[Call], reads: Sequence[int], answer: str, block: Optional[dict], st: Stated,
            at: Optional[datetime], naming_after: bool) -> Optional[Found]:
    if cause.kind not in WORKLOADS:
        return None
    said = cause.said()
    out = _Victim()

    def named(name: str) -> bool:
        return _word(name, answer)

    # what it reads changed near the start (asked after a block by ai.causeNaming when that is on)
    if not naming_after:
        given = block if block is not None else {"causes": [{"resource": said, "kind": "crash"}] + [
            {"resource": r.said() or r.name, "kind": "crash"} for r in st.refs if r.name != cause.name]}
        finding = cause_object.check(given, [(c.tool, c.args, c.text if c.ok else "") for c in calls], start=at)
        for c in finding.changes if finding is not None else []:
            if c.what == "image" or not _is_name(c.name) or named(c.name):
                continue  # its own template is no dependency
            ref = Ref(kind_of(c.kind), c.namespace if _is_name(c.namespace) else "", c.name)
            how = {"created": "created", "written": "written", "differs": "changed from what was last applied",
                   "now_read": "read in place of another"}.get(c.what, "changed")
            shown = (finding.reads.get((c.kind, c.name)) or [None])[0]
            via = f" (call {shown})" if shown else ""
            when = f" at {_stamp(c.when)}" if c.when else ""
            source = next((x for x in calls if x.number == c.call), None)
            out.add(f"{ref.said()}, which it reads{via}, was {how}{when}"
                    + (f", as {source.said()} shows" if source is not None else ""), ref)
    # its issue's changed_near: its config, a Service that selects it or a NetworkPolicy, changed before it began
    for call in calls:
        for d in call.objects() if call.ok and call.tool in _ROW_TOOLS else []:
            ref = _ref_of(d, call.ns())
            if ref is None or not _same(ref, cause) or not isinstance(d.get("changed_near"), list):
                continue
            for near in d["changed_near"]:
                if not isinstance(near, dict) or near.get("relation") not in ("config", "selects_it", "policy"):
                    continue
                from_start = str(near.get("from_start") or "")
                changed = Ref(kind_of(near.get("kind")), ref.namespace, str(near.get("name") or ""))
                if not (from_start.endswith(" before") or from_start == "at the start") or not _is_name(changed.name) \
                        or named(changed.name) or changed.name == cause.name and cause.kind in ("", changed.kind):
                    continue
                when = _time(near.get("when"))
                out.add(f"{changed.said()} changed{' at ' + _stamp(when) if when else ''}, before {ref.name} began "
                        f"failing, as {call.said()} shows", changed)
    # the Services its env calls: no ready endpoint, or failing
    called = set()
    for c in calls:
        if c.ok and c.tool in _LIST_TOOLS and cause_object.read_is_of(c.tool, c.args, c.text, said):
            called |= {name for kind, name in cause_object.refs_of(c.tool, c.args, c.text)
                       if kind == "Service" and name != cause.name}
    for call in calls:
        if not call.ok or call.tool not in _ROW_TOOLS | {_CONNECTIVITY}:
            continue
        for d in call.objects():
            service = d.get("service") if call.tool == _CONNECTIVITY else None
            if isinstance(service, str) and service in called and d.get("status") in ("NotReady", "NotFound") \
                    and not named(service):
                ref = Ref("service", call.ns(), service)
                out.add(f"{ref.said()}, which it calls, has no ready endpoint, as {call.said()} shows", ref)
                continue
            ref = _ref_of(d, call.ns())
            if ref is None or ref.name not in called or named(ref.name):
                continue
            began = _row_start(d)
            if ref.kind == "service" or (_failing(d) and ref.kind in WORKLOADS and began is not None
                                         and (at is None or began <= at + SLACK)):
                since = f" since {_stamp(began)}" if began else ""
                out.add(f"{ref.said()}, which it calls, is failing{since}, as {call.said()} shows", ref)
    # the Service of its name: miswired, or with no ready endpoint while its pods show nothing failing
    blamed = [parse_ref(c.get("resource")) for c in _list((block or {}).get("causes")) if isinstance(c, dict)] + st.refs
    if not any(r.kind == "service" and r.name == cause.name for r in blamed):
        pods_fail = any(_ONGOING.search(c.text) for c in calls if c.ok and c.number in reads)
        for c in calls:
            for d in c.objects():
                ref = _ref_of(d, c.ns())
                pods_fail = pods_fail or (ref is not None and ref.kind != "service" and _failing(d) and _same(ref, cause))
        for call in calls:
            if not call.ok or (cause.namespace and call.ns() and call.ns() != cause.namespace):
                continue
            for d in call.objects():
                ref = _ref_of(d, call.ns())
                empty = call.tool == _CONNECTIVITY and d.get("service") == cause.name and d.get("status") == "NotReady"
                row = ref is not None and ref.kind == "service" and ref.name == cause.name and bool(d.get("reason"))
                endpoints = empty or (row and d.get("reason") == "NoReadyEndpoints")
                if not (empty or row) or (endpoints and pods_fail):
                    continue
                service = Ref("service", cause.namespace or call.ns(), cause.name)
                how = ("has no ready endpoint while no call shows its pods failing" if endpoints
                       else "is marked by the issue check for where it sends traffic")
                out.add(f"{service.said()} {how}, as {call.said()} shows", service)
    # a NetworkPolicy check that denies its traffic
    for call in calls:
        if not call.ok or call.tool != "network_policy_check" or not call.objects():
            continue
        d = call.objects()[0]
        if d.get("result") not in ("denied", "mixed"):
            continue
        ends = [e for e in (d.get("source"), d.get("destination")) if isinstance(e, dict)]
        names = [str(e.get("name") or "") for e in ends] + [str(p) for e in ends for p in _list(e.get("pods"))]
        if not any(_part(n.split("/")[-1], cause) or n in called for n in names):
            continue
        policies = sorted({m["policy"] for chk in _list(d.get("checks")) if isinstance(chk, dict)
                           for side in (chk.get("egress"), chk.get("ingress")) if isinstance(side, dict)
                           for m in _list(side.get("misses")) if isinstance(m, dict) and _is_name(m.get("policy"))})
        if any(named(p) for p in policies) or (not policies and _POLICY_SAID.search(answer)):
            continue
        src, dst = (_ref_of(e, call.ns()) if isinstance(e, dict) else None for e in (d.get("source"), d.get("destination")))
        way = f" from {src.said()} to {dst.said()}" if src is not None and dst is not None else ""
        by = f" by NetworkPolicy {', '.join(policies[:MAX_NAMED])}" if policies else ""
        result = "denied" if d.get("result") == "denied" else "partly denied"
        out.add(f"its traffic{way} is {result}{by}, as {call.said()} shows",
                Ref("networkpolicy", call.ns(), policies[0] if policies else "network-policy-check"))
    # cluster DNS changed near the start, or failing
    if not _DNS_SAID.search(answer):
        for call in calls:
            if not call.ok:
                continue
            for ref, how, when in _changes(call):
                if any(w in ref.name for w in _DNS_NAMES) and _window(at, when):
                    out.add(f"cluster DNS {ref.said()} was {how} at {_stamp(when)}, as {call.said()} shows", ref)
            for d in call.objects() if call.tool in _ROW_TOOLS else []:
                ref = _ref_of(d, call.ns())
                if ref is not None and _failing(d) and any(w in ref.name for w in _DNS_NAMES):
                    out.add(f"cluster DNS {ref.said()} is failing, as {call.said()} shows", ref)
    if not out.lines:
        return None
    return Found("victim", f"- Victim? {said} may fail because of what it depends on: " + "; ".join(out.lines) + ". Name "
                           f"that object as the cause, or say why {said} itself is at fault.", out.objects)


def _differ(main: Ref, st: Stated, report: str) -> Optional[Found]:
    if st.refs:
        if any(_part(r.name, main, r.kind) or _part(main.name, r, main.kind) for r in st.refs) or _word(main.name, st.text):
            return None
        other = st.main or st.refs[0]
        return Found("report_block_differ", f"- Report and block differ: the rca block's main cause is {main.said()}, but the "
                                            f"report states {other.said()} as the cause and does not name it. Make both name "
                                            "the same main cause.")
    if report.strip() and not _word(main.name, report):
        return Found("report_block_differ", f"- Report and block differ: the rca block's main cause is {main.said()}, and the "
                                            "report never names it. Make both name the same main cause.")
    return None


def _unaddressed(cause: Ref, calls: Sequence[Call], answer: str, at: Optional[datetime], label: str,
                 skip: Sequence[tuple]) -> Optional[Found]:
    if at is None:
        return None
    found: dict[tuple, tuple[datetime, Call, str]] = {}
    skipped = {(kind, name) for kind, _ns, name in skip}

    def add(ref: Ref, when: datetime, call: Call, how: str) -> None:
        if _same(ref, cause) or (ref.kind, ref.name) in skipped or _word(ref.name, answer) or not _window(at, when):
            return
        if cause.namespace and ref.namespace and ref.namespace != cause.namespace:
            return
        if ref.key() not in found or when > found[ref.key()][0]:
            found[ref.key()] = (when, call, how)

    changes = [(call, ref, how, when) for call in calls if call.ok for ref, how, when in _changes(call)]
    created = [when for _c, _r, how, when in changes if how == "created"]
    for call, ref, how, when in changes:
        # objects created together (one install) are no candidate
        if how == "created" and sum(abs((t - when).total_seconds()) <= BURST_SPAN.total_seconds() for t in created) > BURST:
            continue
        add(ref, when, call, f"{how} at {_stamp(when)}")
    for call in calls:
        for d in call.objects() if call.ok and call.tool in _ROW_TOOLS else []:
            ref, began = _ref_of(d, call.ns()), _row_start(d)
            timing = d.get("timing") if isinstance(d.get("timing"), dict) else {}
            if ref is not None and began is not None and _failing(d) and not d.get("background") \
                    and timing.get("at_start_only") is not True:
                add(ref, began, call, f"failing since {_stamp(began)}")
    if not found:
        return None
    nearest = sorted(found.items(), key=lambda kv: kv[1][0], reverse=True)
    shown = [f"{Ref(*key).said()} {how}, as {call.said()} shows" for key, (_w, call, how) in nearest[:MAX_NAMED]]
    more = f" and {len(nearest) - MAX_NAMED} more" if len(nearest) > MAX_NAMED else ""
    return Found("unaddressed", "- Not ruled out: " + "; ".join(shown) + more + f", at or before {label}. The answer does "
                                "not name them: say for each why it is not the cause, or name it.",
                 [key for key, _ in nearest[:MAX_NAMED]])


def _calls_said(text: str) -> set[int]:
    """The call numbers a text names (_CALL_SAID). A number past int()'s digit limit (4,300) names no call."""
    out: set[int] = set()
    for m in _CALL_SAID.finditer(text or ""):
        for n in re.findall(r"\d+", m.group(1) or m.group(2) or m.group(3) or ""):
            try:
                out.add(int(n))
            except ValueError:
                continue
    return out


def _errors_shown(text: str) -> bool:
    """Whether a whole-log read shows an error line that is not only a start-up's that ended."""
    return any(m.group(1) == "E" and not (m.group(4) and m.group(5) == "ended") for m in _SHAPE.finditer(text or ""))


def _log_errors_unweighed(calls: Sequence[Call], cited: Collection[int]) -> Optional[Found]:
    """The model's own log reads that show error lines while neither a hypothesis nor the answer names the call."""
    shown = []
    for call in calls:
        if not call.ok or call.number < 1 or call.tool not in _CONTAINER_LOG_TOOLS or call.number in cited:
            continue
        if not _errors_shown(call.text):
            continue
        head = _LOG_HEAD.search(call.text)
        shown.append((f"{call.said()} of Pod {head.group(1)}/{head.group(2)}" if head else call.said(),
                      ("pod", head.group(1), head.group(2)) if head else ("", "", "")))
    if not shown:
        return None
    more = f" and {len(shown) - MAX_NAMED} more" if len(shown) > MAX_NAMED else ""
    return Found("log_errors_unweighed", "- Log errors not weighed: " + "; ".join(s for s, _ in shown[:MAX_NAMED]) + more
                 + " shows error lines, and no hypothesis names that call. Error lines in the log of the workload asked "
                 "about are symptoms to explain: say what they show and use them for or against a hypothesis, or say in "
                 "one line why they are not related.", [o for _, o in shown[:MAX_NAMED] if o[2]])


def _log_read_once(calls: Sequence[Call]) -> Optional[Found]:
    """The pods whose log the model read only as a whole-log read's shapes, which show an error or a warning, with no
    call reading a part of it."""
    by_pod: dict[str, list[Call]] = {}
    for call in calls:
        if call.tool != "k8s_get_pod_logs" or call.number < 1:
            continue
        head = _LOG_HEAD.search(call.text) if call.ok else None
        pod = call.args.get("pod_name")
        key = f"{head.group(1)}/{head.group(2)}" if head else (f"{call.ns()}/{pod}" if _is_name(pod) else "")
        if key:
            by_pod.setdefault(key, []).append(call)
    shown = []
    for pod, reads in by_pod.items():
        if any(c.args.get(k) not in (None, "", False, 0) for c in reads for k in _NARROWING):
            continue
        for c in reads:
            whole = _NEWEST.search(c.text) if c.ok else None
            noted = any(not (m.group(4) and m.group(5) == "ended") for m in _SHAPE.finditer(c.text)) if c.ok else False
            if noted and _LOG_HEAD.search(c.text) and not (whole and whole.group(1) == whole.group(2)):
                shown.append((c, pod))
                break
    if not shown:
        return None
    named = "; ".join(f"{c.said()} gave the shapes of Pod {pod}'s log" for c, pod in shown[:MAX_NAMED])
    return Found("log_read_once", f"- Log read once only: {named}, and no call read further in it. Read once more where it "
                                  "decides (around_line at the earliest error, where the lines change, or a line cut "
                                  "short), or say in one line why the shapes settle it.",
                 [("pod", *pod.split("/", 1)) for _c, pod in shown[:MAX_NAMED]])


def _ruled_out_against_log(calls: Sequence[Call], hypotheses: Sequence[dict]) -> Optional[Found]:
    """Hypotheses ruled out against what the model's own log reads show: one of them, with error lines, under "for", or
    reads of Kubernetes state alone under "against" while one of them is of the hypothesis's workload's pods."""
    by_number = {c.number: c for c in calls}
    errors = {c.number for c in calls if c.ok and c.number >= 1 and c.tool in _CONTAINER_LOG_TOOLS and _errors_shown(c.text)}
    lines, objects = [], []
    for i, h in enumerate(hypotheses, 1):
        if not isinstance(h, dict) or h.get("state") != "ruled_out":
            continue
        name = h["id"] if _SAFE_ID.fullmatch(str(h.get("id") or "")) else f"#{i}"
        ref = parse_ref(h.get("resource"))
        label = f"{name} ({ref.said()})" if ref.name else name
        pro = [n for n in _numbers(h.get("for")) if n in errors]
        con = [n for n in _numbers(h.get("against")) if n in by_number]
        if pro:
            lines.append(f"{label} is ruled out while {by_number[pro[0]].said()}, a log read with error lines, is under "
                         "its \"for\"")
        elif con and ref.kind in WORKLOADS and all(by_number[n].tool in _STATE_TOOLS for n in con):
            logs = [n for n in sorted(errors) if any(_part(p, ref) for p in _pods_of(by_number[n]))
                    and not (ref.namespace and by_number[n].ns() and by_number[n].ns() != ref.namespace)]
            if not logs:
                continue
            lines.append(f"{label} is ruled out with reads of Kubernetes state alone ("
                         f"{', '.join(by_number[n].said() for n in con[:MAX_NAMED])}) while {by_number[logs[0]].said()} "
                         "shows error lines of its pods")
        else:
            continue
        if ref.name:
            objects.append(ref.key())
    if not lines:
        return None
    return Found("ruled_out_against_log", "- Ruled out against the log: " + "; ".join(lines[:MAX_NAMED]) + ". Rule a "
                 "hypothesis out only with a call whose result contradicts it; a Kubernetes read that shows no symptom does "
                 "not rule out what the app's log shows.", objects[:MAX_NAMED])


def _log_subjects(cause: Ref, calls: Sequence[Call], said: str, ledger_objects: Sequence[str]) -> list[Ref]:
    """The workloads and pods whose container logs the answer leans on: the cause when it is one, the hypotheses' objects
    marked cause or symptom, and the workloads the issue rows show failing that the answer names; MAX_NAMED at most."""
    out: list[Ref] = []

    def add(ref: Ref) -> None:
        if ref.name and ref.kind in WORKLOADS and not any(_same(ref, r) or _same(r, ref) for r in out):
            out.append(ref)

    add(cause)
    for resource in ledger_objects:
        add(parse_ref(resource))
    for call in calls:
        for d in call.objects() if call.ok and call.tool in _ROW_TOOLS else []:
            ref = _ref_of(d, call.ns())
            if ref is None or d.get("kind") == "Collector" or d.get("background"):
                continue
            if (_failing(d) or d.get("severity") == "warning") and _word(ref.name, said):
                add(ref)
    return out[:MAX_NAMED]


def _ran(subject: Ref, calls: Sequence[Call]) -> bool:
    """Whether the results leave it open that the subject's containers ran: False only when what the issue rows about it
    and the calls that read it show is that they never started."""
    texts = []
    for call in calls:
        if not call.ok:
            continue
        if call.tool in _LIST_TOOLS and _targets(call, subject):
            texts.append(call.text)
        for d in call.objects() if call.tool in _ROW_TOOLS else []:
            ref = _ref_of(d, call.ns())
            if ref is not None and (_same(ref, subject) or _same(subject, ref)):
                texts.append(json.dumps(d))
    text = "\n".join(texts)
    return bool(_RAN.search(text)) or not _NOT_STARTED.search(text)


def _reads_logs_of(call: Call, subject: Ref) -> bool:
    """Whether a call of a container log tool reads the subject: its arguments name it or one of its pods, its answer is
    the log of one of its pods, or a query of a log store names it."""
    if call.tool not in _CONTAINER_LOG_TOOLS:
        return False
    if _targets(call, subject) or any(_part(p, subject) for p in _pods_of(call)):
        return True
    if subject.namespace and call.ns() and call.ns() != subject.namespace:
        return False
    return any(_word(subject.name, value) for key, value in call.args.items()
               if isinstance(value, str) and key not in ("namespace", "since", "since_time", "until_time", "grep"))


def _previous(call: Call) -> bool:
    value = call.args.get("previous")
    return value is True or (isinstance(value, str) and value.strip().lower() == "true")


def _logs(subjects: Sequence[Ref], calls: Sequence[Call], offered: Sequence[str]) -> list[Found]:
    """logs_not_read and previous_not_read for the subjects (_log_subjects)."""
    readers = [t for t in LOG_READERS if t in offered]
    if not readers:
        return []
    unread: list[Ref] = []
    before: list[tuple[Call, str]] = []
    for subject in subjects:
        reads = [c for c in calls if _reads_logs_of(c, subject)]
        if not reads:
            if _ran(subject, calls):
                unread.append(subject)
            continue
        if any(_previous(c) or (c.ok and _BEFORE_READ.search(c.text or "")) for c in reads):
            continue
        for c in reads:
            head = (_LOG_HEAD.search(c.text) or _NO_LINE_HEAD.search(c.text)) if c.ok else None
            if head and _RAN_BEFORE.search(c.text) and not _errors_shown(c.text):
                before.append((c, f"{head.group(1)}/{head.group(2)}"))
                break
    out = []
    if unread:
        how = readers[0] + (", previous=true for a container that restarted" if readers[0] == "k8s_get_pod_logs" else "")
        out.append(Found("logs_not_read", "- Logs not read: no call read the container logs of "
                                          f"{', '.join(r.said() for r in unread)}. When the symptom is what the app does "
                                          "(errors, restarts, not ready, slow), its log can hold the line that decides the "
                                          f"cause: read it ({how}), or say in one line why it cannot matter.",
                         [r.key() for r in unread]))
    if before and "k8s_get_pod_logs" in readers:
        shown = "; ".join(f"{c.said()} read the run now of Pod {pod}" for c, pod in before)
        out.append(Found("previous_not_read", f"- Run before not read: {shown}, whose container ran before; that read shows "
                                              "no error line, and no call read the run before. Read it (k8s_get_pod_logs "
                                              "previous=true), or say in one line why it cannot matter.",
                         [("pod", *pod.split("/", 1)) for _c, pod in before]))
    return out


def _numbers(value: Any) -> list[int]:
    """The call numbers of a hypothesis's "for" or "against" as the ledger reads them ({"call": n}) or as written."""
    out = []
    for v in value if isinstance(value, list) else []:
        n = v.get("call") if isinstance(v, dict) else v
        if isinstance(n, int) and not isinstance(n, bool):
            out.append(n)
    return out


def check(answer: str, calls: Sequence[Call], *, start: Optional[datetime] = None, naming_after: bool = False,
          offered: Iterable[str] = (), also_said: str = "", ledger_main: Optional[dict] = None,
          cited: Optional[Collection[int]] = None, hypotheses: Sequence[dict] = ()) -> list[Found]:
    """The checks of one answer against the calls of the same answer, in the order of CHECKS; of a cause's only
    log_errors_unweighed when the answer names no cause. `start`: the symptom's start (an alert's) in UTC without a zone.
    `naming_after`: ai.causeNaming asks about the rca block after this answer, so the victim check leaves out the changes
    of what the cause reads, which it asks about. `offered`: the tools of the turn, which a line may suggest; the log
    checks run only with a log tool among them. `also_said`: what the answer says outside its text (the chat's
    hypotheses, cause_ledger), which the victim and unaddressed checks count as said, as they do an rca block's.
    `ledger_main`: the chat's main hypothesis as {"resource", "evidence"}, its main cause where the text has no rca block.
    `cited`: the calls the chat's hypotheses name, read with the answer's own "call N" for log_errors_unweighed (None:
    not run, as in an investigation). `hypotheses`: the chat's, as the ledger read them, for ruled_out_against_log."""
    offered = tuple(offered)
    text = answer or ""
    logs = []
    if cited is not None and any(t in offered for t in LOG_READERS):
        logs.append(_log_errors_unweighed(calls, set(cited) | _calls_said(text)))
    if cited is not None and "k8s_get_pod_logs" in offered:
        logs.append(_log_read_once(calls))
    if hypotheses:
        logs.append(_ruled_out_against_log(calls, hypotheses))
    said = f"{text}\n{also_said}" if also_said else text
    report, block, status = rca.split(text)
    if status != "ok":
        block = None
    st = stated(report, known_names(calls))
    main = _main_of(block)
    given = main
    if block is None and isinstance(ledger_main, dict) and parse_ref(ledger_main.get("resource")).name:
        given = ledger_main
    cause = parse_ref(given["resource"]) if given is not None else (st.main if block is None else None)
    if cause is None or not cause.name:
        return [f for f in logs if f is not None]
    reads = reads_of(cause, calls)
    evidence = [n for n in _list(given.get("evidence")) if isinstance(n, int) and not isinstance(n, bool)] if given else []
    began = _time(given.get("started_at")) if given is not None else None
    if began is None:  # when the issue check's rows say the cause began
        starts = [t for c in calls if c.ok and c.tool in _ROW_TOOLS for d in c.objects()
                  if (r := _ref_of(d, c.ns())) is not None and _same(r, cause) and (t := _row_start(d)) is not None]
        began = min(starts) if starts else None
    at = start or began
    label = f"the alert's start at {_stamp(start)}" if start else (f"{cause.said()} began failing at {_stamp(began)}"
                                                                     if began else "")
    victim = _victim(cause, calls, reads, said, block, st, at, naming_after and block is not None)
    left = []  # what it reads that changed, left to ai.causeNaming: no object for the unaddressed check either
    if naming_after and block is not None and cause.kind in WORKLOADS:
        finding = cause_object.check(block, [(c.tool, c.args, c.text if c.ok else "") for c in calls], start=at)
        left = [(kind_of(c.kind), "", c.name) for c in (finding.changes if finding is not None else [])]
    from app.services.ai import cause_mode

    start_up = _start_up_only(cause, calls, reads, evidence)
    # ai.causeTimeMatch: not for what start_up_only already says of the same failing
    ended = _cause_ended(cause, calls, reads, evidence) if start_up is None and cause_mode.time_match_on() else None
    found = [_not_read(cause, calls, reads, offered), start_up, ended, victim,
             _differ(cause, st, report) if main is not None else None,
             _unaddressed(cause, calls, said, at, label, (*(victim.objects if victim is not None else ()), *left))] + logs
    objects = [h["resource"] for h in hypotheses if isinstance(h, dict) and h.get("state") in ("cause", "symptom")
               and isinstance(h.get("resource"), str)]
    found += _logs(_log_subjects(cause, calls, said, objects), calls, offered)
    return [f for f in found if f is not None]
