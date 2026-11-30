"""ai.causeMode (AI_CAUSE_MODE, chart ai.causeMode, on by default): a question that asks why something fails or is slow,
what the root cause is or what is wrong, or asks for the problems of a cluster or a namespace (is_cause_question), is
investigated in AI Chat as every alert investigation is:

- the instructions leave out the lines that end the reading early (a number of calls, only the objects `issues` names,
  answer from one source, stop searching) and carry RULES in their place; the chat's list the tools it is offered only
  (prompts.cause_mode_message, investigation/prompt.py);
- at most TOOL_LIMIT tools, in the order of TOOL_ORDER among those the turn would offer anyway (pick_tools): the permission
  tables and the feature gates decide first, this only leaves tools out;
- each call is counted by the axes its tool and arguments read (axes_of, TOOL_AXES); once, before the answer, the model is
  told the axes the offered tools could read and no call read (Turn.note_before_answer) — no order, one note at most, none
  while the last round's calls all failed or fewer than two model calls are left;
- the answer keeps which axes were read, tried and left (Turn.record): the chat's message in its usage (`cause_axes`), an
  investigation in its result.

Off, or for any other question, the chat and the investigations are as before to the byte. The floating chat and the MCP
server keep their paths, and a Claude subscription's own loop is not told the axes (its calls are counted).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Collection, Iterable, Optional, Sequence

from app.services import switch


def on() -> bool:
    """AI_CAUSE_MODE (chart ai.causeMode, on in the chart), read with the one switch rule (app/services/switch.py)."""
    return switch.env_on("AI_CAUSE_MODE")


# ---------------------------------------------------------------------------------------------------------------------
# Which questions

_EN_WHY = re.compile(r"\bwhy\b")
_EN_FAULT = re.compile(
    r"\b(?:fail\w*|crash\w*|down|broken|break\w*|slow\w*|latenc\w*|lag\w*|time[sd]?[ -]?out\w*|timing out|errors?|erroring|"
    r"refus\w*|reject\w*|denied|forbidden|unreachable|unavailable|unhealthy|degraded|pending|stuck|hang\w*|restart\w*|"
    r"oom\w*|evict\w*|kill\w*|notready|not (?:ready|working|running|starting|responding|reachable|found|resolving|healthy)|"
    r"(?:does|is|are|was|were|do|did|could|would|has|have)n['’]?t|can['’]?t|won['’]?t|"
    r"(?:does|is|are|was|were|do|did|can|will) not|"
    r"cannot|never|no longer|drop\w*|lost|losing|missing|empty|wrong|high|spik\w*|increas\w*|backoff|exit\w*|terminat\w*|"
    r"flapp\w*|leak\w*|throttl\w*|stall\w*|unschedulable|imagepull\w*|errimagepull|[45]\d\d)\b")
_EN_CAUSE = re.compile(
    r"\broot[ -]?causes?\b|\brca\b|\bwhat(?:['’]s| is| was)? (?:wrong|broken|going on)\b|\bwhat went wrong\b|\bwhat happened\b|"
    r"\bwhat(?:['’]s| is| was)? (?:the )?(?:problem|issue|matter|cause)\b|\bwhat(?:['’]s| is| was)? causing\b|\bwhat caused\b|"
    r"\bcauses? (?:of|for)\b|\bcaused by\b|\b(?:troubleshoot|diagnos|investigat)\w*|\bdebug (?:this|it|that|the|my|why)\b|"
    r"\b(?:find|figure|work) out why\b|"
    r"\b(?:find|spot|identify|detect|look for|check for|search for|scan for|list)\s+(?:any |the |all |what )?(?:[\w-]+ )?"
    r"(?:problems?|issues?|anomal\w*|faults?|errors?|failures?|misconfiguration\w*)\b|"
    r"\banomal(?:y|ies|ous)\b|\b(?:any|some) (?:problems?|issues?|errors?|failures?|faults?)\b|"
    r"\banything (?:wrong|broken|failing|unhealthy|off)\b|\bsomething(?:['’]s| is)? (?:wrong|broken|off)\b|"
    r"\b(?:is|are)\b[^.?!\n]{0,40}\bhealthy\b|\bunhealthy\b|\bhealth (?:check|of)\b")
# A question that also asks for a change goes as before: this mode offers read tools only.
_EN_CHANGE = re.compile(
    r"(?:^|[.!?;\n]\s*|\b(?:please|pls|can you|could you|would you|and|then|also|now)\s+)"
    r"(?:restart|delete|remove|scale|roll ?back|rollout|apply|patch|cordon|uncordon|drain|suspend|trigger|annotate|label|"
    r"fix|edit|exec)\b")

_KO_WHY = re.compile(r"왜")
_KO_FAULT = re.compile(
    r"안\s?(?:돼|되|됨|떠|뜨|올라|붙|열|들어|보여|나와|와)|않|못\s?(?:해|하|찾|붙|떠|뜨|올라|읽)|실패|죽|느려|느리|느린|느림|지연|"
    r"에러|오류|재시작|크래시|크래쉬|떨어|깨[져지졌]|멈[춰추췄]|끊[겨기겼어]|타임\s?아웃|시간\s?초과|거부|막[혀히힌]|펜딩|대기\s?중|"
    r"높|늘어|튀|급증|폭증|축출|종료|꺼[져지졌]|불안정|이상|문제|장애|고장|비정상|안\s?좋|"
    r"crash|error|fail|pending|oom|timeout|restart|evict|backoff|[45]\d\d")
_KO_CAUSE = re.compile(
    r"원인|뭐가\s?(?:문제|잘못|이상|깨|고장|안\s?돼|안\s?되)|무엇이\s?(?:문제|잘못)|어디가\s?(?:문제|이상|잘못)|무슨\s?문제|"
    r"문제(?:가|는|점이?)?\s?(?:있|없)|문제(?:점)?(?:을|를)?\s?(?:찾|확인|봐|살펴|점검|알려)|"
    r"이상(?:이|한\s?(?:거|것|곳|부분|점|데))?\s?(?:있|없)|잘못된\s?(?:거|것|곳|부분|점|게|설정)|"
    r"건강(?:해|한지|한가|하니|상태)|정상(?:이야|인지|인가|이에요|이니|이냐)|진단|트러블\s?슈팅|디버깅|장애|고장|"
    r"왜\s?이래|뭐\s?때문|때문인지|조사해|이상\s?징후|이상\s?탐지")
_KO_CHANGE = re.compile(
    r"(?:재시작|재기동|삭제|롤백|적용|패치|스케일|코던|드레인|수정|변경|배포)\s?(?:해\s?줘|해\s?주세요|해\s?봐|하세요|해라|하자|시켜\s?줘)|"
    r"(?:고쳐|지워|늘려|줄여|올려|내려|바꿔)\s?(?:줘|주세요|봐)")

# A sentence ends at . ! ? before a space or the end (not inside deployment.apps or v1.2), or at a line break.
_SENTENCES = re.compile(r"[.!?。？]+(?=\s|$)|\n+")
_BARE_WHY = re.compile(r"\s*(?:but |so )?(?:why|왜|왜요|왜지|왜죠|왜 그래|왜 그런가요|왜 그럴까)\s*")


def _why_with_fault(sentence: str) -> bool:
    """"why" and a word of a fault in one sentence, in either order ("why does it crash", "it keeps crashing, why")."""
    return any(why.search(sentence) and fault.search(sentence) for why, fault in ((_EN_WHY, _EN_FAULT), (_KO_WHY, _KO_FAULT)))


def is_cause_question(text: Optional[str]) -> bool:
    """Whether a message asks why something fails or is slow, what the root cause is or what is wrong, or asks for the
    problems of a cluster or namespace (in English or Korean) — and asks for no change: a question that also asks to
    restart, delete, scale, roll back, patch or fix goes as before."""
    if not isinstance(text, str) or not text.strip():
        return False
    lowered = text.lower()
    if _EN_CHANGE.search(lowered) or _KO_CHANGE.search(lowered):
        return False
    if _EN_CAUSE.search(lowered) or _KO_CAUSE.search(lowered):
        return True
    sentences = [s for s in _SENTENCES.split(lowered) if s.strip()]
    if any(_BARE_WHY.fullmatch(s) for s in sentences):  # "it keeps crashing. why?": the why asks about the message
        return _why_with_fault(lowered)
    return any(_why_with_fault(s) for s in sentences)


# ---------------------------------------------------------------------------------------------------------------------
# What the model is told

RULES = (
    "- Gather evidence from several places before you conclude: the workload's pods and events, its logs, what changed "
    "recently, the Service and endpoints in front of it, NetworkPolicies, DNS, the config it uses, resource use, admission "
    "webhooks, scheduling and nodes. Read the ones that can matter here.\n"
    "- Do not stop at the first anomaly: the loudest error is often what another object did to this workload.\n"
    "- A crash or an error seen once right after a container started is weak evidence unless it continues.\n"
    "- Prefer what changed before the symptom began, and what the failing request passes through on its way.\n"
    "- Name a cause only with the call that showed it; otherwise say what is left to check.\n"
)
# The chat's section, before its rules on efficient tool use (prompts.cause_mode_message).
CHAT_SECTION = (
    "### Finding the cause\n"
    "This question asks why something fails or is slow, or what is wrong. Reads change nothing: read widely before you "
    "answer. These rules come before any rule below about few calls or one source.\n" + RULES.rstrip("\n")
)
# An investigation's, in place of its line on a few targeted calls (investigation/prompt.py).
INVESTIGATION_RULES = "- Reads change nothing: read widely before you conclude.\n" + RULES
INVESTIGATION_DONE = "- Write the report once more reads would not change what it says.\n\n"
# k8s_find_resource's last words with the mode on (tools.FIND_ONCE without "say so and ask"), as tool-server's answer of
# nothing found then says (handlers_find.go).
FIND_ONCE = ("Call it once per name: an empty result says the name is not in the searched kinds, not that there is nothing to "
             "look into — go on with what is known, and ask only when the object itself was asked for.")


# ---------------------------------------------------------------------------------------------------------------------
# Axes

PODS = "workload_state"
LOGS = "logs"
CHANGES = "changes"
SERVICE = "service"
NETWORK_POLICY = "network_policy"
DNS = "dns"
CONFIG = "config"
RESOURCES = "resources"
ADMISSION = "admission"
SCHEDULING = "scheduling"
AXES = (PODS, LOGS, CHANGES, SERVICE, NETWORK_POLICY, DNS, CONFIG, RESOURCES, ADMISSION, SCHEDULING)

# How the note names each axis, and the tools it suggests for it (the first two offered).
DESCRIBE = {
    PODS: "the workload's pods, their state and events",
    LOGS: "logs",
    CHANGES: "what changed recently",
    SERVICE: "the Service and endpoints in front of it",
    NETWORK_POLICY: "NetworkPolicies",
    DNS: "cluster DNS: the CoreDNS or kube-dns pods, logs and config",
    CONFIG: "the ConfigMaps and Secrets it uses",
    RESOURCES: "resource use and metrics",
    ADMISSION: "admission webhooks, quotas and LimitRanges",
    SCHEDULING: "scheduling and nodes",
}
SUGGEST = {
    PODS: ("k8s_describe_resource", "k8s_get_events"),
    LOGS: ("k8s_get_pod_logs", "logsearch"),
    CHANGES: ("timeline", "helm_read"),
    SERVICE: ("k8s_check_service_connectivity", "k8s_get_resources"),
    NETWORK_POLICY: ("network_policy_check", "network_policy_effective"),
    DNS: ("k8s_get_resources", "k8s_get_pod_logs"),
    CONFIG: ("k8s_get_resource_yaml", "k8s_describe_resource"),
    RESOURCES: ("get_pod_metrics", "prometheus_query"),
    ADMISSION: ("k8s_get_resources", "policy_reports"),
    SCHEDULING: ("k8s_describe_resource", "get_node_metrics"),
}

# The kinds the kubectl read tools name (resource_type, kind), by the axis a read of them reads.
_KINDS = {
    PODS: ("pod", "pods", "po", "deployment", "deployments", "deploy", "statefulset", "statefulsets", "sts", "daemonset",
           "daemonsets", "ds", "replicaset", "replicasets", "rs", "job", "jobs", "cronjob", "cronjobs", "cj", "event", "events",
           "ev", "horizontalpodautoscaler", "horizontalpodautoscalers", "hpa", "replicationcontroller", "replicationcontrollers",
           "rc", "all"),
    SERVICE: ("service", "services", "svc", "endpoints", "ep", "endpointslice", "endpointslices", "ingress", "ingresses",
              "ing", "gateway", "gateways", "httproute", "httproutes", "grpcroute", "grpcroutes", "all"),
    NETWORK_POLICY: ("networkpolicy", "networkpolicies", "netpol", "ciliumnetworkpolicy", "ciliumnetworkpolicies", "cnp",
                     "ciliumclusterwidenetworkpolicy", "ciliumclusterwidenetworkpolicies", "ccnp", "globalnetworkpolicy",
                     "globalnetworkpolicies", "adminnetworkpolicy", "adminnetworkpolicies", "anp"),
    CONFIG: ("configmap", "configmaps", "cm", "secret", "secrets"),
    ADMISSION: ("mutatingwebhookconfiguration", "mutatingwebhookconfigurations", "validatingwebhookconfiguration",
                "validatingwebhookconfigurations", "validatingadmissionpolicy", "validatingadmissionpolicies",
                "validatingadmissionpolicybinding", "validatingadmissionpolicybindings", "mutatingadmissionpolicy",
                "mutatingadmissionpolicies", "mutatingadmissionpolicybinding", "mutatingadmissionpolicybindings",
                "resourcequota", "resourcequotas", "quota", "limitrange", "limitranges", "limits"),
    SCHEDULING: ("node", "nodes", "no", "persistentvolumeclaim", "persistentvolumeclaims", "pvc", "persistentvolume",
                 "persistentvolumes", "pv", "priorityclass", "priorityclasses", "pc", "poddisruptionbudget",
                 "poddisruptionbudgets", "pdb", "storageclass", "storageclasses", "sc", "runtimeclass", "runtimeclasses"),
}
KIND_AXES: dict[str, frozenset] = {}
for _axis, _names in _KINDS.items():
    for _name in _names:
        KIND_AXES[_name] = KIND_AXES.get(_name, frozenset()) | {_axis}
_WORKLOADS = frozenset(_KINDS[PODS]) - {"event", "events", "ev", "horizontalpodautoscaler", "horizontalpodautoscalers", "hpa", "all"}
_DNS_WORDS = ("coredns", "kube-dns")


@dataclass(frozen=True)
class Reads:
    """What a call of a tool reads: `axes` whatever its arguments, and with `kinds` the axes of the kinds it names."""
    axes: tuple = ()
    kinds: bool = False


# Every tool of the catalogue, by what a call of it reads (test_cause_mode.py fails on a tool missing here). A tool that
# reads none of the axes (a schema, a name search, a permission check, Kubeast's own records, a write) is Reads().
TOOL_AXES: dict[str, Reads] = {
    # cluster state
    "issues": Reads((PODS, SCHEDULING)),
    "anomaly_rank": Reads((PODS, RESOURCES, SCHEDULING)),
    "get_cluster_overview": Reads((PODS,)),
    "k8s_get_resources": Reads(kinds=True),
    "k8s_describe_resource": Reads(kinds=True),
    "k8s_get_resource_yaml": Reads(kinds=True),
    "k8s_jq_query": Reads(kinds=True),
    "k8s_tabular_query": Reads(kinds=True),
    "k8s_count": Reads(kinds=True),
    "k8s_get_events": Reads((PODS,), kinds=True),
    "k8s_find_resource": Reads(),
    "k8s_explain": Reads(),
    "k8s_get_available_api_resources": Reads(),
    "k8s_get_cluster_configuration": Reads(),
    # logs
    "k8s_get_pod_logs": Reads((LOGS,)),
    "logsearch": Reads((LOGS,)),
    "loki_query": Reads((LOGS,)),
    "loki_patterns": Reads((LOGS,)),
    "loki_labels": Reads(),
    "logfiles": Reads((LOGS,)),
    "traces_search": Reads((LOGS,)),
    "traces_get": Reads((LOGS,)),
    "traces_compare": Reads((LOGS,)),
    "traces_metrics": Reads((RESOURCES,)),
    "traces_tags": Reads(),
    # changes
    "timeline": Reads((CHANGES,)),
    "helm_read": Reads((CHANGES, CONFIG)),
    "gitops_status": Reads((CHANGES,)),
    "audit_search": Reads((CHANGES,)),
    # the request's way
    "k8s_check_service_connectivity": Reads((SERVICE,)),
    "resource_graph": Reads((SERVICE, CONFIG)),
    "network_policy_check": Reads((NETWORK_POLICY,)),
    "network_policy_effective": Reads((NETWORK_POLICY,)),
    "network_flows": Reads((NETWORK_POLICY, SERVICE)),
    "network_drops": Reads((NETWORK_POLICY,)),
    "network_top_flows": Reads((SERVICE,)),
    # use and metrics
    "get_pod_metrics": Reads((RESOURCES,)),
    "get_node_metrics": Reads((RESOURCES, SCHEDULING)),
    "prometheus_query": Reads((RESOURCES,)),
    "prometheus_metrics": Reads(),
    "prometheus_labels": Reads(),
    "prometheus_rules": Reads(),
    "prometheus_targets": Reads(),
    "alerts_list": Reads(),
    "cost": Reads((RESOURCES,)),
    "optimization": Reads((RESOURCES,)),
    "gpu": Reads((RESOURCES, SCHEDULING)),
    "storage_summary": Reads((SCHEDULING,)),
    "nodes_stats_summary": Reads((RESOURCES, SCHEDULING)),
    "nodes_log": Reads((LOGS, SCHEDULING)),
    # admission
    "limit_range_violations": Reads((ADMISSION,)),
    "policy_reports": Reads((ADMISSION,)),
    # permissions, Kubeast's own records, the inbox
    "pod_rbac": Reads(),
    "can_i": Reads(),
    "clusters_list": Reads(),
    "alerts_inbox": Reads(),
    "alert_investigate": Reads(),
    "hygiene": Reads(),
    "hygiene_history": Reads(),
    "access_review": Reads(),
    "access_requests": Reads(),
    "ai_usage": Reads(),
    "ai_models": Reads(),
    "audit_integrity": Reads(),
    "investigations": Reads(),
    "session_recordings": Reads(),
    # writes and their preview
    "k8s_diff": Reads(),
    "k8s_apply_manifest": Reads(),
    "k8s_create_resource": Reads(),
    "k8s_delete_resource": Reads(),
    "k8s_patch_resource": Reads(),
    "k8s_annotate_resource": Reads(),
    "k8s_remove_annotation": Reads(),
    "k8s_label_resource": Reads(),
    "k8s_remove_label": Reads(),
    "k8s_scale": Reads(),
    "k8s_rollout": Reads(),
    "k8s_execute_command": Reads(),
    "k8s_cordon_node": Reads(),
    "k8s_cronjob_suspend": Reads(),
    "k8s_cronjob_trigger": Reads(),
}


def _kinds(args: dict) -> list[str]:
    """The kinds a call names: resource_type (kubectl's "pods,svc", "deployment.apps", "pod/web" too) or kind."""
    out = []
    for key in ("resource_type", "kind"):
        value = args.get(key)
        if isinstance(value, str):
            for part in value.lower().split(","):
                part = part.strip().split("/", 1)[0].split(".", 1)[0]
                if part:
                    out.append(part)
    return out


def _strings(value: Any) -> Iterable[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, (list, tuple)):
        for v in value:
            yield from _strings(v)


def axes_of(name: str, args: Any) -> frozenset:
    """The axes one call reads, from its tool and arguments."""
    reads = TOOL_AXES.get(name, Reads())
    args = args if isinstance(args, dict) else {}
    found = set(reads.axes)
    if reads.kinds:
        kinds = _kinds(args)
        for kind in kinds:
            found |= KIND_AXES.get(kind, frozenset())
        if name == "k8s_get_resource_yaml" and any(kind in _WORKLOADS for kind in kinds):
            found.add(CONFIG)  # a pod's or workload's spec: the env, the ConfigMaps and Secrets it uses
    if name == "timeline" and args.get("view") != "changes":
        found.add(PODS)  # events and rollouts
    if found and any(word in s.lower() for s in _strings(args) for word in _DNS_WORDS):
        found.add(DNS)
    return frozenset(found)


def can_read(name: str) -> frozenset:
    """The axes some call of a tool can read."""
    reads = TOOL_AXES.get(name, Reads())
    found = set(reads.axes)
    if reads.kinds:
        found |= set().union(*KIND_AXES.values())
        found.add(DNS)
    if LOGS in found:
        found.add(DNS)
    if name == "timeline":
        found.add(PODS)
    if name == "k8s_get_resource_yaml":
        found.add(CONFIG)
    return frozenset(found)


# ---------------------------------------------------------------------------------------------------------------------
# Tools

TOOL_LIMIT = 20
# The order the mode offers tools in, first ones first; a tool not here is not offered in the mode.
TOOL_ORDER = (
    "issues", "anomaly_rank", "k8s_describe_resource", "k8s_get_pod_logs", "k8s_get_events", "k8s_get_resources", "timeline",
    "k8s_get_resource_yaml", "k8s_find_resource", "k8s_check_service_connectivity", "network_policy_check", "resource_graph",
    "get_pod_metrics", "get_node_metrics", "prometheus_query", "logsearch", "traces_compare", "helm_read", "k8s_jq_query",
    "loki_query", "traces_get", "network_policy_effective", "prometheus_rules", "gitops_status", "prometheus_metrics",
    "loki_patterns", "traces_search", "network_drops", "network_flows", "policy_reports", "nodes_stats_summary", "nodes_log",
    "k8s_count", "storage_summary", "alerts_list", "prometheus_labels", "loki_labels", "traces_tags", "traces_metrics",
    "logfiles", "k8s_tabular_query", "limit_range_violations", "k8s_explain", "get_cluster_overview", "network_top_flows",
    "pod_rbac", "can_i", "k8s_get_cluster_configuration", "k8s_get_available_api_resources",
)


def tool_name(tool: dict) -> str:
    return str(((tool or {}).get("function") or {}).get("name") or "")


def pick_tools(tools: Sequence[dict], first: Sequence[str] = ()) -> list[dict]:
    """At most TOOL_LIMIT of `tools`, the names of `first` and then TOOL_ORDER taken in that order among those offered, in
    the order `tools` has them; k8s_find_resource with FIND_ONCE as its last words."""
    from app.services.ai import tools as catalog

    offered = {tool_name(t) for t in tools}
    chosen: list[str] = []
    for name in (*first, *TOOL_ORDER):
        if name in offered and name not in chosen and len(chosen) < TOOL_LIMIT:
            chosen.append(name)
    out = []
    for t in tools:
        if tool_name(t) not in chosen:
            continue
        fn = t.get("function") or {}
        if fn.get("name") == "k8s_find_resource" and catalog.FIND_ONCE in (fn.get("description") or ""):
            t = {**t, "function": {**fn, "description": fn["description"].replace(catalog.FIND_ONCE, FIND_ONCE)}}
        out.append(t)
    return out


# ---------------------------------------------------------------------------------------------------------------------
# The turn

def note_text(unread: Sequence[str], offered: Collection[str], *, report: bool = False) -> str:
    """What the model is told once before its answer: the axes no call read, with tools it is offered for them."""
    parts = []
    for axis in unread:
        tools = [t for t in SUGGEST[axis] if t in offered][:2]
        parts.append(f"{DESCRIBE[axis]} ({', '.join(tools)})" if tools else DESCRIBE[axis])
    held = "The report above was not kept." if report else "The answer above was not shown to the user."
    return (f"{held} Before you answer: no call has read " + "; ".join(parts) + ". Check with the tools the ones that can "
            "matter for this question, in any order; for the others, say in one short line why they cannot matter. Then "
            "write your whole " + ("report." if report else "answer."))


def answered(result: Any) -> bool:
    """Whether a tool's result, as the chat keeps it, is an answer and not a failure (streaming.tool_outcome)."""
    from app.services.ai.streaming import tool_outcome

    if not isinstance(result, str):
        return result is not None
    try:
        json.loads(result)
    except (TypeError, ValueError):
        return True
    return tool_outcome(result)[0] == "success"


@dataclass
class Turn:
    """One answer in the mode: the tools offered, the axes they can read (relevant) and what the calls read."""
    offered: frozenset
    report: bool = False
    tools: list = field(default_factory=list)
    prompt: str = ""
    read: set = field(default_factory=set)
    tried: set = field(default_factory=set)
    noted: bool = False
    _step: Any = None
    _last: list = field(default_factory=list)

    @property
    def relevant(self) -> tuple:
        return tuple(a for a in AXES if any(a in can_read(t) for t in self.offered))

    def called(self, name: str, args: Any, *, ok: bool, step: Any) -> None:
        """A call of the answer: its axes are read when it answered, tried when it failed."""
        (self.read if ok else self.tried).update(axes_of(name, args))
        if step != self._step:
            self._step, self._last = step, []
        self._last.append(bool(ok))

    def unread(self) -> list:
        return [a for a in self.relevant if a not in self.read and a not in self.tried]

    def failing(self) -> bool:
        """The last round's calls all failed."""
        return bool(self._last) and not any(self._last)

    def note_before_answer(self, *, steps_left: int) -> Optional[str]:
        """The note to give before the answer, once: None when it was given, fewer than two model calls are left (one to
        read, one to answer), the last round's calls all failed or every relevant axis was read or tried."""
        if self.noted or steps_left < 2 or not self.offered or self.failing():
            return None
        unread = self.unread()
        if not unread:
            return None
        self.noted = True
        return note_text(unread, self.offered, report=self.report)

    def record(self) -> dict:
        """What the answer keeps: the axes read, tried (failed, not read), left unread, and whether the note was given."""
        return {"read": [a for a in AXES if a in self.read], "tried": [a for a in AXES if a in self.tried - self.read],
                "unread": self.unread(), "noted": self.noted}


def chat_turn(message: Optional[str], tools: Sequence[dict]) -> Optional[Turn]:
    """The mode for one AI Chat answer (the API-key loop and a Claude subscription's), or None: off, no tool offered or not
    a cause question. Its tools and prompt take the place of the turn's."""
    if not on() or not tools or not is_cause_question(message):
        return None
    from app.services.ai import prompts

    picked = pick_tools(tools)
    offered = frozenset(tool_name(t) for t in picked)
    return Turn(offered=offered, tools=picked, prompt=prompts.cause_mode_message(offered))


def investigation_turn(tools: Sequence[dict]) -> Turn:
    """The mode for one alert investigation: its alert asks why. prometheus_rules first, as its prompt reads it first."""
    picked = pick_tools(tools, first=("prometheus_rules",))
    return Turn(offered=frozenset(tool_name(t) for t in picked), report=True, tools=picked)


def with_axes(usage: Optional[dict], turn: Optional[Turn]) -> Optional[dict]:
    """The chat message's usage with the turn's axes (`cause_axes`); as it was without the mode."""
    if turn is None:
        return usage
    return {**(usage or {}), "cause_axes": turn.record()}
