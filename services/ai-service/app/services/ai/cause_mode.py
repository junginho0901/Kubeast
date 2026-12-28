"""ai.causeMode (AI_CAUSE_MODE, chart ai.causeMode, off by default): a question that asks why something fails or is slow,
what the root cause is or what is wrong, or asks for the problems of a cluster or a namespace (is_cause_question), is
investigated in AI Chat as every alert investigation is:

- the instructions leave out the lines that end the reading early (a number of calls, only the objects `issues` names,
  answer from one source, stop searching) and carry RULES in their place; the chat's list the tools it is offered only
  (prompts.cause_mode_message, investigation/prompt.py);
- at most TOOL_LIMIT tools, in the order of TOOL_ORDER among those the turn would offer anyway (pick_tools): the permission
  tables and the feature gates decide first, this only leaves tools out; where alerts_list is offered with `routing` and the
  question names alerts, silences or inhibitions (asks_about_alerts), prometheus_rules and alerts_list come first;
- each call is counted by the axes its tool and arguments read (axes_of, TOOL_AXES); once, before the answer, the model is
  told the axes the offered tools could read and no call read (Turn.note_before_answer) — no order, one note at most, none
  while the last round's calls all failed or fewer than two model calls are left;
- before the answer is kept, code reads its main cause against the calls' results (ai/cause_verify.py: the cause not read,
  only a start-up error that ended, a workload named while what it depends on failed or changed before, the report and
  the rca block naming different causes, another failure or change before the start left unnamed, and in AI Chat a log
  read with error lines that no hypothesis names, a log of which only the shapes were read and a hypothesis ruled out
  against what a log read shows, whether or not a cause is named); once, the model is told
  what failed, one line each, to check with the tools or correct — with the axes' note in one message when both come at
  once, two notes in all at most, never while the last round's calls all failed;
- in AI Chat, before the first model call, the incident brief (ai/cause_brief.py): a fixed set of reads made as the
  model's calls are, put together as one tool result, call 0 (on a Claude subscription in the request Claude Code starts
  from); the axes count its reads and the checks read them as call 0 (Turn.brief_read);
- in AI Chat the model weighs 2 to 4 hypotheses and ends its answer with them as a block, each tool result carrying its
  call number (ai/cause_ledger.py); before the answer is kept code holds the block to the calls, and what is not closed
  goes in the checks' lines of the same note; the block is not shown or saved, the hypotheses ruled out are in its place;
- with ai.causePathObjects (ai/path_objects.py), an axis that holds objects of the symptom's way the results name is
  counted by whether each was opened by name, and the note names those not opened;
- a grant limited to namespaces none of which is where cluster DNS runs (DNS_NAMESPACES) leaves the DNS axis out of
  the note and of what is left (outside_grant), and the prompt says to call no tool for it and say so in one line;
- the answer keeps which axes were read, tried and left (Turn.record), which checks the note named and which the answer
  the loop ended with still fails (Turn.record_checks), and in AI Chat its hypotheses (Turn.record_ledger): the chat's
  message in its usage (`cause_axes`, `cause_checks`, `cause_ledger`, and `cause_brief`), an investigation in its result.

Off, or for any other question, the chat and the investigations are as before to the byte. The floating chat and the MCP
server keep their paths. On a Claude subscription the note goes to the model through one more run of Claude Code, whose
request holds the draft, then the results so far and the note, as the API-key loop's messages hold them; the chat's runs
share ai.providers.claudeCode.maxTurns, as the API-key loop's calls share ai.chat.maxSteps, and an investigation's runs
its maxSteps less the closing call (ai/tool_turn.py).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Collection, Iterable, Mapping, Optional, Sequence

from app.services import service_knowledge, switch
from app.services.ai import cause_ledger, cause_verify, trace_first
from app.services.investigation import numbers
from app.services.owned_names import owned


def on() -> bool:
    """AI_CAUSE_MODE (chart ai.causeMode, off by default), read with the one switch rule (app/services/switch.py)."""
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
    r"(?:^|[.!?;\n][^\S\n]*|\b(?:please|pls|can you|could you|would you|and|then|also|now)\s+)"
    r"(?:restart|delete|remove|scale|roll ?back|rollout|apply|patch|cordon|uncordon|drain|suspend|trigger|annotate|label|"
    r"fix|edit|exec)\b")
# ai.causeQuestionWider: the same, but a word that the sentence's first verb is followed by in a statement of a state is no request
# ("Scale-up of web is stuck", "Restart keeps failing").
_EN_CHANGE_WIDER = re.compile(
    _EN_CHANGE.pattern[:-2] + r"\b(?!-)(?!\s+(?:of|is|are|was|were|has|have|keeps|started|failed|failing|stuck)\b)")
# ai.causeQuestionWider: more ways of asking for a cause. "behind" and "어디서" count with a word of a fault in the sentence.
_EN_WIDER = re.compile(
    r"\bbottleneck\w*|\bresponsible for\b|\bculprits?\b|\bat fault\b|\bsource of\b|\bwhat (?:makes|made|is making)\b|"
    r"\bwhat (?:led to|triggered)\b|\b(?:which|what)\b[^.?!\n]{0,60}\b(?:(?:is|are|was|were) )?(?:causing|slowing|blocking|breaking)\b")
_EN_BEHIND = re.compile(r"\bbehind\b")
_KO_WIDER = re.compile(
    r"병목|(?:무엇|뭐|어떤|어느)\s?\S{0,12}\s?때문|어디\s?때문|일으키|유발|야기|탓|주범|(?:느리게|안\s?되게|실패하게)\s?만드")
_KO_WHERE = re.compile(r"어디서")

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
_SENTENCES = re.compile(r"(?<![.!?。？])[.!?。？]+(?=\s|$)|\n+")
_BARE_WHY = re.compile(r"(?:but |so )?(?:why|왜|왜요|왜지|왜죠|왜 그래|왜 그런가요|왜 그럴까)")


def _why_with_fault(sentence: str) -> bool:
    """"why" and a word of a fault in one sentence, in either order ("why does it crash", "it keeps crashing, why")."""
    return any(why.search(sentence) and fault.search(sentence) for why, fault in ((_EN_WHY, _EN_FAULT), (_KO_WHY, _KO_FAULT)))


def question_wider_on() -> bool:
    """AI_CAUSE_QUESTION_WIDER (chart ai.causeQuestionWider, off by default) while AI_CAUSE_MODE is on, read with the one
    switch rule (app/services/switch.py), at each use."""
    return switch.env_on("AI_CAUSE_QUESTION_WIDER") and on()


def _asks_wider(lowered: str, sentences: Sequence[str]) -> bool:
    """ai.causeQuestionWider: whether the question asks for a cause in one of the wider ways, and is not one that asks for a
    value, a ranking or a count (value_question's forms, whatever other words it holds)."""
    from app.services.ai import value_question

    if value_question._EN_VALUE.search(lowered) or value_question._KO_VALUE.search(lowered):
        return False
    if _EN_WIDER.search(lowered) or _KO_WIDER.search(lowered):
        return True
    return any((_EN_BEHIND.search(s) and _EN_FAULT.search(s)) or (_KO_WHERE.search(s) and _KO_FAULT.search(s)) for s in sentences)


def is_cause_question(text: Optional[str]) -> bool:
    """Whether a message asks why something fails or is slow, what the root cause is or what is wrong, or asks for the
    problems of a cluster or namespace (in English or Korean) — and asks for no change: a question that also asks to
    restart, delete, scale, roll back, patch or fix goes as before."""
    if not isinstance(text, str) or not text.strip():
        return False
    lowered = text.lower()
    wider = question_wider_on()
    if (_EN_CHANGE_WIDER if wider else _EN_CHANGE).search(lowered) or _KO_CHANGE.search(lowered):
        return False
    if _EN_CAUSE.search(lowered) or _KO_CAUSE.search(lowered):
        return True
    sentences = [s for s in _SENTENCES.split(lowered) if s.strip()]
    if wider and _asks_wider(lowered, sentences):
        return True
    if any(_BARE_WHY.fullmatch(s.strip()) for s in sentences):  # "it keeps crashing. why?": the why asks about the message
        return _why_with_fault(lowered)
    return any(_why_with_fault(s) for s in sentences)


# ---------------------------------------------------------------------------------------------------------------------
# What the model is told

# How the logs are read and weighed, after the rules above (each line a part of its own, so one can be left out).
LOG_RULES = (
    "- Read the logs of the workload the question is about before you conclude: the run before (previous=true) of a "
    "container that restarted, and each container of a pod that has several.\n",
    "- Error and warning lines in the log of the workload asked about are symptoms to explain. Do not set them aside as a "
    "test, a mock or a replay unless a call shows that directly. Running, Ready, no restarts and no Warning events rule out "
    "causes in the Kubernetes layer only; they do not answer what the app's log says.\n",
    "- Times can disagree: a pod created moments ago, lines kubectl stamped in the same second, times written inside the "
    "lines before the container started. None of that is a reason to set the lines aside; where the times do not order "
    "them, their line numbers do.\n",
    "- When the logs show the failure, start the conclusion with what they show; where the Kubernetes state and the log "
    "disagree, say so and keep the log's facts.\n",
    "- A component a log names that the cluster does not show is outside it or elsewhere: say it could not be checked, and "
    "keep the failure the log describes (where it starts, how it spreads). Its absence is no reason to doubt the log and "
    "no cause by itself.\n",
    "- When you read only part of a log (since, since_time, until_time, grep, head_lines, around_line) and conclude it shows "
    "no error, say in the conclusion which part you read.\n",
)
# How a whole-log read's shapes are read (tool-server pod_log_answer.go), after the rules with AI_LOG_READ_WHOLE on.
LOG_SUMMARY_RULES = (
    "- Read a log's shapes as a sequence: where each begins and ends by its line numbers, where new ones begin, and what "
    "still comes. A shape's line shows its first values and its brackets what moved by its last line: no one value stands "
    "for the whole log.\n",
    "- A line seen once can decide: weigh it against the lines before and after it, and join the rare lines in the order "
    "they came.\n",
    "- Before you conclude from a log's shapes, read once more where it decides: the lines around the earliest error, where "
    "the lines change, or a line cut short.\n",
    "- When the question is open (what is wrong, why), say in the conclusion what the log showed first, where it changed "
    "and what it shows now.\n",
)
# Where the reads go when the question names its object (after LOG_RULES).
SCOPE_RULE = (
    "- When the question names a workload or a namespace, start there and keep the wide reads to that namespace. Once the "
    "workload is admitted, scheduled and running and its log holds the evidence, give admission, quotas, LimitRanges, "
    "webhooks and policy reports one line, read NetworkPolicies or DNS when the log points at the network, and spend the "
    "reads on the log.\n"
)
# How a hypothesis is ruled out, after SCOPE_RULE.
RULE_OUT_RULE = (
    "- Rule a hypothesis out only with a call whose result contradicts it: a Kubernetes read that shows no symptom does not "
    "rule out what the app's log shows, and a log read whose lines support a hypothesis is not what rules it out.\n"
)
RULES = (
    "- Gather evidence from several places before you conclude: the workload's pods and events, its logs, what changed "
    "recently, the Service and endpoints in front of it, NetworkPolicies, DNS, the config it uses, resource use, admission "
    "webhooks, scheduling and nodes. Read the ones that can matter here.\n"
    "- Do not stop at the first anomaly: the loudest error is often what another object did to this workload.\n"
    "- A crash or an error seen once right after a container started is weak evidence unless it continues.\n"
    "- Prefer what changed before the symptom began, and what the failing request passes through on its way.\n"
    "- Name a cause only with the call that showed it; otherwise say what is left to check.\n"
    + "".join(LOG_RULES) + SCOPE_RULE + RULE_OUT_RULE
)


PREFER_LINE = "- Prefer what changed before the symptom began, and what the failing request passes through on its way.\n"
NAME_LINE = "- Name a cause only with the call that showed it; otherwise say what is left to check.\n"
# ai.causeDefectNamed: after NAME_LINE.
DEFECT_LINE = (
    "- What is wrong in the cause object is the value that is wrong there (an env value, a command, a probe, a resource "
    "limit, a Service port, a DNS setting, a reference to a key that is not there). What that value led to (a refused "
    "connection, a name that does not resolve, a port nobody listens on) goes in the chain from the cause to the symptom.\n"
)
# ai.causeTimeMatch: in PREFER_LINE's place (the symptom is the failing that goes on, so what is compared with is when it began, and
# failures that follow one another are not compared with the window's first error), the line after it, and the last sentence of
# RULE_OUT_RULE.
TIME_MATCH_PREFER_LINE = (
    "- Prefer what changed before the failing asked about began (failures can follow one another, so not only before the first "
    "error in the window), and what the failing request passes through on its way.\n"
)
TIME_MATCH_LINE = (
    "- A cause begins before its symptom. What has ended (the pod was replaced and is Ready, the errors stopped for good, "
    "the change was put back) explains its own symptom, not one going on now, unless what it left is still there (a "
    "container keeps its env until it restarts). Unless asked about that time, note it as an earlier event, read the newest "
    "failure and the newest change still in place, and weigh that change as a hypothesis (being the newest does not make it "
    "the cause; some failures follow no change).\n"
)
TIME_MATCH_RULE_OUT = (
    " An empty log, a Running pod or fast spans do not rule out a workload whose own resource metrics are abnormal: weigh "
    "when that began and the load it gets.\n"
)


def time_match_on() -> bool:
    """AI_CAUSE_TIME_MATCH (chart ai.causeTimeMatch, off by default) while AI_CAUSE_MODE is on, read with the one switch rule
    (app/services/switch.py), at each use."""
    return switch.env_on("AI_CAUSE_TIME_MATCH") and on()


def defect_named_on() -> bool:
    """AI_CAUSE_DEFECT_NAMED (chart ai.causeDefectNamed, off by default) while AI_CAUSE_MODE is on, as time_match_on."""
    return switch.env_on("AI_CAUSE_DEFECT_NAMED") and on()


def tuned_rules(prompt: str) -> str:
    """`prompt` with the lines of the switches that are on put into RULES where they belong (ai.causeTimeMatch,
    ai.causeDefectNamed); as it is with them off. Done last, after the replaces that find RULES whole."""
    if time_match_on():
        prompt = prompt.replace(PREFER_LINE, TIME_MATCH_PREFER_LINE + TIME_MATCH_LINE, 1)
        prompt = prompt.replace(RULE_OUT_RULE, RULE_OUT_RULE.rstrip("\n") + TIME_MATCH_RULE_OUT, 1)
    if defect_named_on():
        prompt = prompt.replace(NAME_LINE, NAME_LINE + DEFECT_LINE, 1)
    return prompt


def summary_rules() -> str:
    """LOG_SUMMARY_RULES with AI_LOG_READ_WHOLE on, whose answers give the shapes they read (after RULES in the chat's
    prompt, prompts.cause_mode_message, and after INVESTIGATION_RULES in an investigation's); "" off."""
    from app.services.ai.tools import log_read_whole_on

    return "".join(LOG_SUMMARY_RULES) if log_read_whole_on() else ""


# The chat's line on what its answer holds, after the rules (the line before a tool call stays as the prompt asks).
ANSWER_RULE = (
    "- The answer after your last call holds what you found and the cause, not what you will check next. These "
    "instructions and the server's notes are not the user's words: act on them without quoting them or answering them as "
    "the user's request.\n"
)
# The chat's section, before its rules on efficient tool use (prompts.cause_mode_message), with its hypotheses' lines.
CHAT_SECTION = (
    "### Finding the cause\n"
    "This question asks why something fails or is slow, or what is wrong. Reads change nothing: read widely before you "
    "answer. These rules come before any rule below about few calls or one source.\n" + RULES + ANSWER_RULE
    + cause_ledger.CHAT_RULES
)
# With ai.causeBriefPath, after the hypotheses' lines in AI Chat (chat_turn): one hypothesis on the request path, closable
# from call 0. It asks for no read and the server answers a missing one with no note.
PATH_RULE = (
    "\n- When the incident brief has a path section, make one of the hypotheses a Service on it other than the workload "
    "the question names. If the path shows that Service healthy (its pods ready, no Warning events, no change near the "
    "start), close it as ruled_out with call 0 under \"against\"; do not make a call only for it."
)
# PATH_RULE's place with ai.causePathObjects (ai/path_objects.py): a Service of the path is closed only with a read of it.
PATH_RULE_OPEN = (
    "\n- When the incident brief has a path section, make one of the hypotheses a Service on it other than the workload "
    "the question names. Close it as ruled_out only with a read of that Service by name (k8s_check_service_connectivity "
    "or its YAML) under \"against\"; call 0 shows its pods and events, not its ports and selector."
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
TRACES = "traces"  # only with ai.causeTraceFirst and a symptom on the requests' way (Turn.trace_axis): else the trace tools read LOGS
AXES = (PODS, LOGS, CHANGES, SERVICE, NETWORK_POLICY, DNS, CONFIG, RESOURCES, ADMISSION, SCHEDULING, TRACES)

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
    TRACES: "the traces of the requests",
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
    TRACES: ("traces_search", "traces_compare"),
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
# A grant limited to namespaces

# Where cluster DNS (CoreDNS or kube-dns) runs, on kubeadm, kind, k3s and the managed clusters alike.
DNS_NAMESPACES = ("kube-system",)


def grant_of(service: Any) -> tuple:
    """The namespaces the grant of the service's token is limited to on its cluster, as permissions.namespace_scope_error
    reads them; () for a grant that spans the cluster."""
    from app.services.ai.permissions import effective_cluster

    scope = getattr(getattr(service, "token", None), "namespaces", None)
    if not isinstance(scope, Mapping):
        return ()
    return tuple(scope.get(effective_cluster(service), ()) or ())


def outside_grant(grant: Sequence[str]) -> frozenset:
    """The axes a grant limited to the namespaces `grant` cannot read: cluster DNS when none of them is where it runs;
    nothing for a grant that spans the cluster."""
    if not grant or any(ns in grant for ns in DNS_NAMESPACES):
        return frozenset()
    return frozenset({DNS})


def outside_rule(outside: Collection[str], *, report: bool = False) -> str:
    """The rule line for the axes outside the grant: not to read them, and to say so in one line."""
    if DNS not in outside:
        return ""
    return ("- Cluster DNS (CoreDNS or kube-dns, in " + ", ".join(DNS_NAMESPACES) + ") is outside the namespaces this grant "
            "reads: call no tool for it. Only when the evidence points at names or connections (a lookup failing, a host "
            "not found, connections timing out or refused), say in one line of the " + ("report" if report else "answer")
            + " that DNS could not be checked because it is outside the grant.\n")


# ---------------------------------------------------------------------------------------------------------------------
# Tools

TOOL_LIMIT = 24
# The order the mode offers tools in, first ones first; a tool not here is not offered in the mode.
TOOL_ORDER = (
    "issues", "anomaly_rank", "k8s_describe_resource", "k8s_get_pod_logs", "k8s_get_events", "k8s_get_resources", "timeline",
    "k8s_get_resource_yaml", "k8s_find_resource", "k8s_check_service_connectivity", "network_policy_check", "resource_graph",
    "get_pod_metrics", "get_node_metrics", "prometheus_query", "logsearch", "traces_search", "traces_get", "traces_compare",
    "alerts_list", "prometheus_rules", "traces_metrics", "alerts_inbox",
    "helm_read", "k8s_jq_query", "loki_query", "network_policy_effective", "gitops_status",
    "prometheus_metrics", "loki_patterns", "network_drops", "network_flows", "policy_reports", "nodes_stats_summary", "nodes_log",
    "k8s_count", "storage_summary", "prometheus_labels", "loki_labels", "traces_tags",
    "logfiles", "k8s_tabular_query", "limit_range_violations", "k8s_explain", "get_cluster_overview", "network_top_flows",
    "pod_rbac", "can_i", "k8s_get_cluster_configuration", "k8s_get_available_api_resources",
)

# A question that speaks of the alert store's own objects (alerts, silences, inhibitions) takes the rules and the alerts
# among the tools when alerts_list is offered with `routing`: the two are far down TOOL_ORDER and would not be picked.
_ALERT_TOPIC = re.compile(r"\balert\w*|\bsilenc\w*|\binhibit\w*|\bfir(?:e|es|ed|ing)(?![a-z])|알림|알람|경보|얼럿|알럿|얼러트|노티|무음|사일런스|억제|(?<![서어])울(?:리|려|렸|린|릴|림|립)")
ALERT_FIRST = ("prometheus_rules", "alerts_list")


def asks_about_alerts(text: str) -> bool:
    """Whether the question names the alert store's objects (alert, silence, inhibit), says one fires, or their Korean words."""
    return bool(_ALERT_TOPIC.search((text or "").lower()))


def tool_discovery_on() -> bool:
    """AI_CAUSE_TOOL_DISCOVERY (chart ai.causeToolDiscovery, off by default) while AI_CAUSE_MODE is on, read with the one
    switch rule (app/services/switch.py), at each use."""
    return switch.env_on("AI_CAUSE_TOOL_DISCOVERY") and on()


PRE_NOTE_CHARS = 8000  # the longest answer text the record keeps for a note; a longer one keeps its first and last parts
PRE_NOTE_HEAD = 3000  # of them the first part; the rest is the last part (where the closing object and the hypotheses block stand)
PRE_NOTE_GAP = "\n[... cut ...]\n"


def _shorten(text: str) -> str:
    """`text` whole up to PRE_NOTE_CHARS, else its first PRE_NOTE_HEAD characters, a mark, and its last ones up to PRE_NOTE_CHARS in all."""
    if len(text) <= PRE_NOTE_CHARS:
        return text
    return text[:PRE_NOTE_HEAD] + PRE_NOTE_GAP + text[-(PRE_NOTE_CHARS - PRE_NOTE_HEAD):]

# The conditions that give no note, as the record's `note_gate` names them (ai.causeNoteTurns).
NOTE_GATES = ("steps_left", "failing", "not_offered", "max_notes", "not_waited", "cut", "keep_draft", "one_note", "lean",
              "target_only", "nothing", "empty_draft", "no_note", "ended_said")


def note_turns_on() -> bool:
    """AI_CAUSE_NOTE_TURNS (chart ai.causeNoteTurns, off by default) while AI_CAUSE_MODE is on, read with the one switch rule
    (app/services/switch.py), at each use: on a Claude subscription the note and the run after it count the turns Claude Code
    counts (claude_code.TurnResult.cc_turns), not the model responses seen."""
    return switch.env_on("AI_CAUSE_NOTE_TURNS") and on()


# ai.causeToolDiscovery: the tools that find the names a query tool takes, offered with it past TOOL_LIMIT.
DISCOVERY_PAIRS = {"prometheus_query": ("prometheus_metrics", "prometheus_labels"), "traces_search": ("traces_tags",),
                   "loki_query": ("loki_labels",)}
DISCOVERY_MAX = 3


def tool_name(tool: dict) -> str:
    return str(((tool or {}).get("function") or {}).get("name") or "")


def pick_tools(tools: Sequence[dict], first: Sequence[str] = ()) -> list[dict]:
    """At most TOOL_LIMIT of `tools`, the names of `first` and then TOOL_ORDER taken in that order among those offered, in
    the order `tools` has them; k8s_find_resource with FIND_ONCE as its last words."""
    from app.services.ai import tools as catalog

    offered = {tool_name(t) for t in tools}
    chosen: list[str] = []
    order = TOOL_ORDER
    if "traces_search" in offered and "traces_tags" in offered:
        if trace_first.on():  # ai.causeTraceFirst: traces_tags beside the trace tools, inside the limit
            at = order.index("traces_search") + 1
            order = (*order[:at], "traces_tags", *(n for n in order[at:] if n != "traces_tags"))
    for name in (*first, *order):
        if name in offered and name not in chosen and len(chosen) < TOOL_LIMIT:
            chosen.append(name)
    if tool_discovery_on():  # ai.causeToolDiscovery: the tools that find the names a query tool takes, past the limit
        extra = [pair for name in list(chosen) for pair in DISCOVERY_PAIRS.get(name, ()) if pair in offered]
        extra = [n for n in dict.fromkeys(extra) if n not in chosen]
        chosen.extend(extra[:DISCOVERY_MAX])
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

MAX_NOTES = 2  # the model calls the notes add to one answer at most: the axes' and the checks', or one with both
ONE_NOTE_MAX = 1  # with ai.causeOneNote: one note, and only for what the checks found or a hypothesis left open


def one_note_on() -> bool:
    """AI_CAUSE_ONE_NOTE (chart ai.causeOneNote, off by default) while AI_CAUSE_MODE is on, read with the one switch rule
    (app/services/switch.py), at each use."""
    return switch.env_on("AI_CAUSE_ONE_NOTE") and on()


def note_draft_at_limit_on() -> bool:
    """AI_CAUSE_NOTE_DRAFT_AT_LIMIT (chart ai.causeNoteDraftAtLimit, off by default) while AI_CAUSE_MODE is on, read with the
    one switch rule (app/services/switch.py), at each use."""
    return switch.env_on("AI_CAUSE_NOTE_DRAFT_AT_LIMIT") and on()


def note_target_only_on() -> bool:
    """AI_CAUSE_NOTE_TARGET_ONLY (chart ai.causeNoteTargetOnly, off by default) while AI_CAUSE_MODE and AI_CAUSE_ONE_NOTE are on,
    read with the one switch rule (app/services/switch.py), at each use."""
    return switch.env_on("AI_CAUSE_NOTE_TARGET_ONLY") and one_note_on()


# ai.causeNoteTargetOnly: the checks whose failure doubts the main cause; a note comes for these and for a block's problem of the
# main cause (cause_ledger.MAIN_KINDS) only.
TARGET_CHECKS = frozenset({"cause_not_read", "victim", "start_up_only", "cause_ended", "report_block_differ", "unaddressed",
                           "ruled_out_against_log", "log_errors_unweighed"})


def note_keep_draft_on() -> bool:
    """AI_CAUSE_NOTE_KEEP_DRAFT (chart ai.causeNoteKeepDraft, off by default) while AI_CAUSE_MODE is on, read with the one
    switch rule (app/services/switch.py), at each use."""
    from app.services.ai import lean_note

    return lean_note.keep_draft_on()


KEEP_DRAFT = "KEEP_DRAFT"  # what ai/lean_note.py asks a run after a note to write when the draft stands


_KEEP_MARKS = "`*_\"'“”‘’"
_KEEP_LIST_ITEM = re.compile(r"\s*(?:[-*+]|\d+[.)])\s")
_KEEP_EXPLAINED =re.compile(r"KEEP_DRAFT(?:[*_`\"'“”‘’]*\s*[:：]|[*_`\"'“”‘’]*\s+[-–—])")


def _is_keep_line(line: str) -> bool:
    """Whether a line is KEEP_DRAFT alone, but for blanks, full stops and the marks a model puts round a word (backticks,
    asterisks, underscores, quotes), taken off twice."""
    if _KEEP_LIST_ITEM.match(line):  # a line of a list is not the model's word
        return False
    word = line.strip()
    for _ in range(2):
        word = word.strip().strip(_KEEP_MARKS).strip().rstrip(".").strip()
    if word == KEEP_DRAFT:
        return True
    # the word first on the line, then an explanation after a colon or a dash ("KEEP_DRAFT: nothing changed", "KEEP_DRAFT — ...")
    lead = line.strip().lstrip(_KEEP_MARKS).strip()
    return bool(_KEEP_EXPLAINED.match(lead))


def is_keep_draft(text: Optional[str]) -> bool:
    """Whether a run's text says KEEP_DRAFT: a line of it, outside any hypotheses block, is that word alone (see _is_keep_line).
    Whatever else the text holds is not the answer, the draft is."""
    if not isinstance(text, str) or KEEP_DRAFT not in text:
        return False
    bare = cause_ledger.read(text, ()).bare
    return any(_is_keep_line(line) for line in bare.split("\n") if line.strip())


def no_note_on() -> bool:
    """AI_CAUSE_NO_NOTE (chart ai.causeNoNote, off by default) while AI_CAUSE_MODE is on, read with the one switch rule
    (app/services/switch.py), at each use: no note is given before an answer, so a draft is the answer after one run. The
    switches that shape a note (causeLeanNote, causeOneNote, causeNoteKeepsForm, ...) are left as they are and do nothing
    while no note comes."""
    return switch.env_on("AI_CAUSE_NO_NOTE") and on()


def max_notes() -> int:
    if no_note_on():
        return 0
    return ONE_NOTE_MAX if one_note_on() else MAX_NOTES
# The axes a workload is past once its container wrote a log: the note leaves them out while a log read shows error lines.
PAST_A_LOG = (ADMISSION, SCHEDULING)
# What says a pod is not past scheduling yet, in any result of the answer.
_NOT_SCHEDULED = re.compile(r"\bPending\b|FailedScheduling|Unschedulable")
CHECKS_LEAD = "the server read it against the results of this answer's calls and found:"
CHECKS_ASK = ("Check each with the tools, or correct the answer; where a call already settles one, say so in one short line.")
CHECKS_ASK_KEEP = ("Check each with the tools, or correct the answer; where a call already settles one, say so in one short line "
                   "of the answer you write again, and if you write none, write only KEEP_DRAFT.")


def note_text(unread: Sequence[str], offered: Collection[str], *, report: bool = False, checks: str = "",
              logged: Sequence[int] = (), objects: Sequence[Any] = (), whole: bool = False, keep: bool = True) -> str:
    """What the model is told before its answer: the axes no call read, with tools it is offered for them, and `checks`,
    the lines of the checks the answer failed (cause_verify), each part only when it has something; `logged`: the calls
    whose log read shows error lines, to read further before those axes; `objects`: the objects of the symptom's way not
    opened by name (path_objects.PathObject), after the axes. It says it is the server's note. `keep` is False for a note
    whose request is not about the cause (the closing JSON's): ai.causeNoteKeepDraft's KEEP_DRAFT is not offered there."""
    parts = []
    for axis in unread:
        tools = [t for t in SUGGEST[axis] if t in offered][:2]
        parts.append(f"{DESCRIBE[axis]} ({', '.join(tools)})" if tools else DESCRIBE[axis])
    held = ("The report above was not kept. This note is the server's: do not mention it in the report." if report else
            "The answer above was not shown to the user. This note is the server's, not the user's: do not mention it "
            "in the answer.")
    end = "Then write your whole " + ("report." if report else "answer.")
    if whole:  # ai.causeLeanNote: the reader has not seen the draft (ai/lean_note.py)
        from app.services.ai import lean_note

        end = lean_note.end(report, keep=keep)
    else:
        from app.services.ai import lean_note

        if not report and keep and lean_note.keep_draft_on():  # ai.causeNoteKeepDraft
            end = lean_note.PLAIN_END_KEEP.format(what="answer")
        end += lean_note.form(report)  # ai.causeNoteKeepsForm
    from app.services.ai import lean_note as _lean

    keeping = not report and keep and _lean.keep_draft_on()  # ai.causeNoteKeepDraft: a line is said in the answer written again, else KEEP_DRAFT alone
    why = ("say in one short line of the answer you write again why they cannot matter, and if you write none, write only "
           "KEEP_DRAFT." if keeping else "say in one short line why they cannot matter.")
    axes = ("no call has read " + "; ".join(parts) + ". Check with the tools the ones that can matter for this question, in "
            "any order; for the others, " + why) if parts else ""
    if axes and logged:
        axes += (f" A log read already shows error lines (call {', '.join(str(n) for n in logged[:3])}): read further "
                 "there before these.")
    if objects:
        from app.services.ai import path_objects

        part = path_objects.note_part(objects, offered)
        axes = f"{axes} Also, {part}" if axes else part
    if not checks:
        return f"{held} Before you answer: {axes} {end}"
    ask = CHECKS_ASK_KEEP if keeping else CHECKS_ASK
    if whole:
        from app.services.ai import lean_note

        ask = lean_note.checks_ask(report, keep=keep)
    found = f"{CHECKS_LEAD}\n{checks}\n{ask}"
    if not axes:
        return f"{held} Before you answer: {found} {end}"
    return f"{held} Before you answer: {axes} Also, {found} {end}"


def _lean_note_on() -> bool:
    from app.services.ai import lean_note

    return lean_note.on()


def _path_objects_on() -> bool:
    from app.services.ai import path_objects

    return path_objects.on()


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


def _read_scope_on() -> bool:
    """ai.causeReadScope, read when a turn is made (ai/read_scope.py)."""
    from app.services.ai import read_scope

    return read_scope.on()


@dataclass
class Turn:
    """One answer in the mode: the tools offered, the axes they can read (relevant), what the calls read and returned, and
    the notes given. `start`: the symptom's start (an alert's), for the checks; `naming_after`: ai.causeNaming asks about
    the rca block after the answer (cause_verify.check); `ledger`: the answer ends with its hypotheses (AI Chat,
    cause_ledger), whose ruled-out part is in Korean with `korean`."""
    offered: frozenset
    report: bool = False
    tools: list = field(default_factory=list)
    prompt: str = ""
    read: set = field(default_factory=set)
    path_objects: bool = field(default_factory=_path_objects_on)  # ai.causePathObjects (ai/path_objects.py)
    limited: bool = False  # a grant limited to namespaces: no object of the cluster is named
    undecided: bool = False  # the chat's answer language is the model's to choose (language.Undecided)
    brief_path: Optional[dict] = None  # the Services of the incident brief's path section (path_objects.brief_path)
    objects_noted: list = field(default_factory=list)  # the rules of the objects a note named
    tried: set = field(default_factory=set)
    noted: bool = False
    start: Optional[datetime] = None
    naming_after: bool = False
    calls: list = field(default_factory=list)  # cause_verify.Call of each call, numbered from 1 as the rca block numbers them
    checked: bool = False  # the checks' note was given (with the hypotheses' lines)
    notes: int = 0
    noted_checks: list = field(default_factory=list)
    kept_checks: list = field(default_factory=list)
    brief: Optional[dict] = None  # the incident brief's record (cause_brief.Plan.brief), the chat's only
    ledger: bool = False
    korean: bool = False
    trace_axis: bool = False  # ai.causeTraceFirst, a trace search offered and a symptom on the requests' way: traces are TRACES, not LOGS
    language: str = ""  # the question's language ("Korean"/"English"), named in `language_line` (AI Chat only)
    lean_skipped: bool = False  # ai.causeLeanNote skipped the note of a draft that stands (recorded only then)
    lean_traces_only: bool = False  # ai.causeLeanNote gave the note of the traces alone (recorded only then)
    one_note_skipped: bool = False  # ai.causeOneNote left out a note of unread axes or objects alone (recorded only then)
    noted_ledger: list = field(default_factory=list)  # cause_ledger.kinds the note named
    kept_ledger: Optional[dict] = None  # cause_ledger.record of the answer the loop ended with
    outside: frozenset = frozenset()  # the axes a grant limited to namespaces cannot read (outside_grant)
    asked: tuple = ()  # the namespace and the words of the question (cause_brief.question_names), the chat's only
    path_rule: bool = False  # ai.causeBriefPath: PATH_RULE is in the prompt; the ledger's record counts its Service hypotheses
    scope: bool = field(default_factory=_read_scope_on)  # ai.causeReadScope: the answer ends with what its calls read
    note_run_failed: str = ""  # on a Claude subscription, the kind of failure of a note's run (model_errors.classify)
    note_skipped: list = field(default_factory=list)  # ai.causeNoteTargetOnly: the kinds of check left out when no note came (recorded only then)
    note_dropped: list = field(default_factory=list)  # ai.causeNoteTargetOnly: the kinds left out of a note that came (recorded only then)
    note_gate: Optional[str] = None  # ai.causeNoteTurns: the condition that gave no note at the last ask (one of NOTE_GATES), recorded only when no note came
    # ai.causeNoteTurns, recorded when a run was counted, each a sum over every run of the turn (the draft run and a run cut at its limit
    # too, so not the number steps_left was taken from):
    turns_counted: int = 0  # the turns Claude Code counted (TurnResult.cc_turns)
    turns_old: int = 0  # the model responses seen (TurnResult.turns)
    requests: int = 0  # the usage lines of the runs' requests (TurnResult.calls)
    runs_counted: int = 0
    note_kept: bool = False  # ai.causeNoteKeepDraft: the run after a note wrote KEEP_DRAFT and the draft stands (recorded only then)
    note_run_limit: bool = False  # ai.causeNoteDraftAtLimit: a note's run ended at its turn limit and the draft stands (recorded only then)
    note_draft: Optional[dict] = None  # ai.causeOneNote: the first note's draft: its main hypothesis (or None) and the calls then
    note_final: Optional[dict] = None  # ai.causeOneNote: that main hypothesis against the answer kept, and the calls after the note
    counter: bool = False  # ai.causeCounterCheck: one check of the main cause in a fresh context (ai/cause_counter.py)
    countered: bool = False  # that check was asked (or could not be put together) in this answer
    counter_record: Optional[dict] = None  # what the answer keeps of it (cause_counter)
    counter_flip: bool = False  # a note followed it: the next draft's main cause is looked at once (cause_counter.after_turn)
    counter_base: Optional[dict] = None  # the draft it read: its main hypothesis, the calls then, the call it named, its text
    counter_keep: Optional[str] = None  # the draft that stands in the next draft's place (cause_counter.after_turn)
    json_asked: bool = False  # ai.causeClosingJson: the question names JSON (cause_closing_json.mentions), AI Chat only
    json_strict: bool = False  # ai.causeClosingJson: the question asks for its answer in JSON (cause_closing_json.asked), which the note for a missing object needs
    json_notes: int = 0  # ai.causeClosingJson: the notes given for a closing object that does not parse or is missing
    json_state: str = ""  # that note's reason: broken or missing (recorded only when a note came)
    json_kept: bool = False  # ai.causeClosingJson: a run after a note lost the closing object and the draft stands (recorded only then)
    reserve_cut: bool = False  # ai.causeEndedFirst: the first run stopped at the limit the ended note's turns were kept from (recorded only then)
    pre_note: list = field(default_factory=list)  # ai.causeEndedFirst / ai.causeJsonFirst: the answer text before each ended or JSON note (PRE_NOTE_CHARS)
    _note_kind: Optional[str] = None
    first_limit: Optional[int] = None  # ai.causeEndedFirst: the turn limit the first run of a Claude subscription had (recorded with first_stop)
    first_stop: Optional[str] = None  # ai.causeEndedFirst: why that run ended: stop, max_turns or length
    ended_missed: bool = False  # ai.causeEndedFirst: an ended main cause was found and no model call was left for its note
    ended_said: bool = False  # ai.causeEndedSaid: the draft's sentence on an ended main cause says it ended, so no note (recorded only then)
    run_requests: list = field(default_factory=list)  # ai.causeEndedFirst: the model requests of each Claude Code run, in order (record only)
    note_run_calls: int = 0  # ai.causeEndedFirst: the tool calls of the runs that came after a note (record only)
    answer_chars: Optional[int] = None  # ai.causeAnswerShort / ai.anomalyWorkloadPeaks: the length of the answer the loop ended with (record only)
    result_sizes: dict = field(default_factory=dict)  # ai.toolResultsCompact: per tool [calls, chars sent, chars as indented text, cut] (record only)
    input_parts: dict = field(default_factory=dict)  # ai.toolResultsCompact: the characters of the first request's parts (record only)
    answer_links: Optional[int] = None  # ai.toolResultsCompact: the console links in the answer the loop ended with (record only)
    _tools_seen: int = 0
    _step: Any = None
    _last: list = field(default_factory=list)

    @property
    def relevant(self) -> tuple:
        return tuple(a for a in AXES if a not in self.outside and any(a in self._can_read(t) for t in self.offered))

    def _can_read(self, name: str) -> frozenset:
        """can_read(name); with trace_axis the trace tools read TRACES, not logs (nor DNS, which a log read adds)."""
        found = can_read(name)
        if self.trace_axis and name in trace_first.TRACE_TOOLS:
            return frozenset({TRACES})
        return found

    def _axes(self, name: str, args: Any) -> frozenset:
        """axes_of(name, args); with trace_axis a trace read's logs axis is TRACES."""
        found = axes_of(name, args)
        if self.trace_axis and name in trace_first.TRACE_TOOLS and LOGS in found:
            return (found - {LOGS}) | {TRACES}
        return found

    def called(self, name: str, args: Any, *, ok: bool, step: Any, text: Any = "") -> None:
        """A call of the answer: its axes are read when it answered, tried when it failed; `text`, what the model read of
        its result, is kept for the checks."""
        self._count(name, args, ok=ok, step=step, text=text,
                    number=sum(1 for c in self.calls if c.number) + 1)

    def note_result(self, name: str, sent: Any, indented: Any, limit: Optional[int]) -> None:
        """ai.toolResultsCompact, record only: what the call just made sent the model (`sent`, its characters) and what the
        same result would have taken as indented text cut at the model's length (`indented` is the pretty text kept for
        the screen), and whether it was cut."""
        from app.services.ai import formatters, tool_result_compact

        if not tool_result_compact.on() or not isinstance(sent, str):
            return
        if isinstance(indented, str) and limit:
            would = len(formatters._truncate_tool_result_for_llm(indented, limit, tool=str(name or "")))
        else:
            would = len(sent)
        row = self.result_sizes.setdefault(str(name or ""), [0, 0, 0, 0])
        row[0] += 1
        row[1] += len(sent)
        row[2] += would
        row[3] += 1 if tool_result_compact.was_cut(sent) else 0

    def recut(self, name: str, text: Any, limit: Optional[int]) -> None:
        """The call just made, when ai.toolResultsJSON cuts its result again to the model's length (tool_results.for_model):
        the read-scope section then says only a part reached the model."""
        try:
            from app.services.ai import tool_results

            if self.scope and self.calls and self.calls[-1].tool == str(name or "") and isinstance(text, str) \
                    and tool_results.recut(str(name or ""), text, limit):
                self.calls[-1].recut = True
        except Exception as e:  # noqa: BLE001 - the section without the mark
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's re-cut mark could not be made: %s", safe_error(e))

    def brief_read(self, name: str, args: Any, *, ok: bool, text: Any = "") -> None:
        """A read of the incident brief (cause_brief), made before the first model call: its axes count as a call's, and
        the checks read it as call 0, the number the model reads the brief under, so the model's own calls keep theirs."""
        self._count(name, args, ok=ok, step=0, text=text, number=0)

    def _count(self, name: str, args: Any, *, ok: bool, step: Any, text: Any, number: int) -> None:
        (self.read if ok else self.tried).update(self._axes(name, args))
        if step != self._step:
            self._step, self._last = step, []
        self._last.append(bool(ok))
        text = service_knowledge.without_line(name, text)
        self.calls.append(cause_verify.Call(number, str(name or ""), args if isinstance(args, dict) else {},
                                            bool(ok), text if ok and isinstance(text, str) else ""))

    def _path_state(self) -> list:
        """(object, "read", "tried" or None) of the objects of the symptom's way in the axes this answer can read, with
        ai.causePathObjects; none without it or when finding them fails, which never ends the answer."""
        if not self.path_objects:
            return []
        try:
            from app.services.ai import path_objects

            found = path_objects.found(self.calls, asked=self.asked, limited=self.limited, outside=self.outside,
                                       brief_path=self.brief_path)
            relevant = self.relevant
            return [(o, path_objects.opened(o, self.calls)) for o in found if o.axis in relevant]
        except Exception as e:  # noqa: BLE001 - a fault here leaves the axes counted by kind
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's path objects could not be read: %s", safe_error(e))
            return []

    def unread(self) -> list:
        """The axes left: one with an object of the way not opened, or that no call read as it was counted before."""
        left = {o.axis for o, how in self._path_state() if how is None}
        return [a for a in self.relevant if a in left or (a not in self.read and a not in self.tried)]

    def failing(self) -> bool:
        """The last round's calls all failed."""
        return bool(self._last) and not any(self._last)

    def _json_open(self) -> bool:
        """ai.causeClosingJson: whether the one note of a closing object that does not parse may still come."""
        if not self.json_asked or self.json_notes >= 1:
            return False
        from app.services.ai import cause_closing_json

        return cause_closing_json.on()

    def may_note(self) -> bool:
        """Whether a note may still come: the axes' or the checks', MAX_NOTES in all; with ai.causeCounterCheck also the
        second check's while it was not asked (cause_counter); with ai.causeClosingJson also the closing object's."""
        return self._may_note() or self._json_open()

    def _may_note(self) -> bool:
        if no_note_on():  # ai.causeNoNote: none may come; the chat asks this before a call, so the record says why from there
            if self._ended_note_open():  # ai.causeEndedNote: the one note of an ended main cause may still come
                return True
            self._no_note("no_note")
            return False
        limit = max_notes()
        if self.counter and (not self.countered or self.counter_flip) and self.notes < limit:
            return True
        return self.notes < limit and not (self.noted and self.checked)

    def _ledger_calls(self) -> list:
        """The calls a hypothesis may name: the model's, and call 0 only when the incident brief was given (its reads
        stand for the one tool result the model read under that number)."""
        if self.brief is not None and self.brief.get("given"):
            return self.calls
        return [c for c in self.calls if c.number]

    def _read_ledger(self, answer: Optional[str]) -> Optional[cause_ledger.Read]:
        """The answer's hypotheses read against its calls; None without the ledger or when reading them fails, which
        never ends the answer."""
        if not self.ledger:
            return None
        try:
            return cause_ledger.read(answer, self._ledger_calls())
        except Exception as e:  # noqa: BLE001 - a fault of the reading leaves the answer as it is
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's hypotheses could not be read: %s", safe_error(e))
            return None

    def check(self, answer: Optional[str], got: Optional[cause_ledger.Read] = None) -> list:
        """The checks `answer` fails against this answer's calls (cause_verify.Found); none when the checks themselves
        fail, which never ends the answer. With the ledger they read the answer without its hypotheses block, its main
        hypothesis as the cause where no rca block names one, and what the block says of its objects as said."""
        try:
            text, said, main = answer or "", "", None
            if got is not None:
                text, said = got.bare, got.said()
                h = next((h for h in got.hypotheses if h["id"] == got.main and h["state"] == "cause"), None)
                if h is not None:
                    main = {"resource": h["resource"], "evidence": [c["call"] for c in h["for"]]}
            more = {} if got is None else {"also_said": said, "ledger_main": main}
            if got is not None and got.status == "ok":  # the calls the hypotheses name, for log errors none weighs
                more["cited"] = {c["call"] for h in got.hypotheses for side in ("for", "against") for c in h[side]}
                more["hypotheses"] = got.hypotheses
            return cause_verify.check(text, self.calls, start=self.start, naming_after=self.naming_after,
                                      offered=self.offered, **more)
        except Exception as e:  # noqa: BLE001 - a fault of the checks leaves the answer as it is
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's checks failed: %s", safe_error(e))
            return []

    def _asked_logs_with_errors(self) -> list:
        """The calls whose whole-log read of a pod of the workload the question names (`asked`) shows error lines, none
        while any result of the answer shows a pod not past scheduling."""
        if not self.asked or any(c.ok and _NOT_SCHEDULED.search(c.text or "") for c in self.calls):
            return []
        namespace, words = self.asked
        out = []
        for c in self.calls:
            if not c.ok or c.tool != "k8s_get_pod_logs" or not cause_verify._errors_shown(c.text):
                continue
            head = cause_verify._LOG_HEAD.search(c.text)
            if head and (not namespace or head.group(1) == namespace) and \
                    any(head.group(2) == w or owned(head.group(2), w, "any") for w in words):
                out.append(c.number)
        return out

    def language_line(self) -> str:
        """What a Claude subscription's run after a note reads before the note, so the run answers in the language of the
        question (the chat's) or of the report it has written (an investigation's): Claude Code's runs get the language
        in their system prompt alone, and a run reading English results and an English note can drift into another."""
        if self.report:  # the settings' language, else the report as it stands
            what = self.language or "the language of the report above"
        elif self.undecided:
            what = "the language the LANGUAGE OVERRIDE above calls for"
        else:
            what = f"{self.language}, the language of the question" if self.language else "the language of the report above"
        return f"Write the {'report' if self.report else 'answer'} in {what}. Keep command names, code and resource names as they are.\n\n"

    def note_before_answer(self, *, steps_left: int, draft: Optional[str] = None) -> Optional[str]:
        """The note to give before the answer `draft`, or None: the axes no call read, once, and the checks the draft
        fails with its hypotheses not closed, once, in one note when both come at once, MAX_NOTES in all. None when fewer
        than two model calls are left (one to read, one to answer), the last round's calls all failed, or there is
        nothing to say. With ai.causeClosingJson, when no other note comes, the one note of a closing object that does not parse."""
        self._note_kind = None
        note = self._note_before_answer(steps_left=steps_left, draft=draft)
        if note is None and self._json_open():
            note = self._json_note(steps_left, draft)
        if note is not None and self._note_kind is not None:
            self._keep_pre_note(self._note_kind, draft)
        return note

    def _keep_pre_note(self, kind: str, draft: Optional[str]) -> None:
        """For the record only, with ai.causeEndedFirst or ai.causeJsonFirst: the text a note of that kind was given for, kept whole
        up to PRE_NOTE_CHARS, else its first and last parts with `cut` saying so, since the saved answer holds the last run's text alone."""
        from app.services.ai import cause_closing_json, cause_ended_note

        if not (cause_ended_note.first_on() or cause_closing_json.first_on()) or not draft:
            return
        self.pre_note.append({"kind": kind, "text": _shorten(draft), "cut": len(draft) > PRE_NOTE_CHARS})

    def _json_note(self, steps_left: int, draft: Optional[str]) -> Optional[str]:
        """ai.causeClosingJson: the note for a draft that asked-for JSON does not end with (cause_closing_json.state), once; None
        with a run too few to write it again or a draft whose object parses."""
        from app.services.ai import cause_closing_json

        if not draft or steps_left < 2:
            return None
        kind, where = cause_closing_json.state(draft)
        if kind == "ok" or (kind == "missing" and not self.json_strict):  # a question that only names JSON is not told its answer lacks an object
            return None
        self.json_notes, self.json_state = self.json_notes + 1, kind
        self.note_gate = None
        self._note_kind = "json"
        # no KEEP_DRAFT here: a quote that is escaped changes no cause, so a model told it may keep the draft would keep the broken one
        return note_text([], self.offered, report=self.report, checks=cause_closing_json.line(kind, where), keep=False)

    def json_lost(self, draft: Optional[str], text: Optional[str], steps_left: Optional[int] = None) -> bool:
        """ai.causeClosingJson: whether the run after a note lost the closing object the draft it was given for had, so that
        draft stands (a closing object is what the question asked for; a run that fails leaves the draft the same way). With
        ai.causeJsonFirst and `steps_left` of two or more while the closing object's note was not given, False: that note
        comes first (note_before_answer) and the draft stands only when it cannot."""
        if not self.json_asked or not draft or text is None:
            return False
        from app.services.ai import cause_closing_json

        if not cause_closing_json.on():
            return False
        if not text.strip():  # a run that wrote nothing after the closing object's note: the draft is the answer, whatever it ended with
            return self.json_notes >= 1 or cause_closing_json.state(draft)[0] == "ok"
        if cause_closing_json.state(draft)[0] != "ok":
            return False
        if (steps_left is not None and steps_left >= 2 and text.strip() and self._json_open()
                and cause_closing_json.first_on()):  # a text of white space gets no note: the draft stands
            return False
        return cause_closing_json.state(text)[0] != "ok"

    def _note_before_answer(self, *, steps_left: int, draft: Optional[str] = None) -> Optional[str]:
        if no_note_on():  # ai.causeNoNote: the draft is the answer
            return self._ended_note(steps_left, draft) if self._ended_note_open() else self._no_note("no_note")
        if not self._may_note():
            return self._no_note("max_notes")
        if steps_left < 2:
            return self._no_note("steps_left")
        if not self.offered:
            return self._no_note("not_offered")
        if self.failing():
            return self._no_note("failing")
        unread = [] if self.noted else self.unread()
        # the objects of the way not opened, once in an answer, in the first note or the one after it
        state = self._path_state()
        objects = [] if self.objects_noted else [o for o, how in state if how is None]
        logged = self._asked_logs_with_errors() if unread or objects else []
        if logged:  # its container ran: what admitted and scheduled it is behind it
            unread = [a for a in unread if a not in PAST_A_LOG]
            # but admission can have changed what it runs with (P2)
            objects = [o for o in objects if o.rule == "P2" or o.axis not in PAST_A_LOG]
        held = {o.axis for o, how in state if how is None}  # an axis with an object not opened is named by it, not by its words
        unread = [a for a in unread if a not in held]
        got = None if self.checked or draft is None else self._read_ledger(draft)
        found = [] if self.checked or draft is None else self.check(draft, got)
        open_lines = cause_ledger.note_lines(got) if got is not None else []
        skipped: list = []
        if note_target_only_on() and (found or open_lines):  # ai.causeNoteTargetOnly: only a doubt of the main cause is noted
            skipped = [f.check for f in found if f.check not in TARGET_CHECKS]
            found = [f for f in found if f.check in TARGET_CHECKS]
            if got is not None and open_lines:
                skipped += [k for k in cause_ledger.kinds(got) if k not in cause_ledger.MAIN_KINDS]
                open_lines = cause_ledger.main_note_lines(got)
            if skipped and not found and not open_lines:  # no note: the kinds left out are all there is of it
                self.note_skipped = list(dict.fromkeys([*self.note_skipped, *skipped]))
                return self._no_note("target_only")
            if skipped:  # a note stands on what is left: the kinds left out of it are only dropped
                self.note_dropped = list(dict.fromkeys([*self.note_dropped, *skipped]))
        if not unread and not objects and not found and not open_lines:
            return self._no_note("nothing")
        if not found and not open_lines and one_note_on():
            self.one_note_skipped = True
            return self._no_note("one_note")  # ai.causeOneNote: an axis or an object no call read is no reason for a note alone, it reruns the answer
        lean = _lean_note_on()
        if lean and not found and not open_lines and draft is not None:
            from app.services.ai import lean_note

            if lean_note.stands(got if got is not None else self._read_ledger(draft)):
                if TRACES not in unread:
                    self.lean_skipped = True
                    return self._no_note("lean")  # ai.causeLeanNote: the draft stands; a note of unread axes alone would add a run, not a reading
                self.lean_traces_only = True
                unread, objects, logged = [TRACES], [], []  # only the traces are asked for: the other axes were weighed
        self.notes += 1
        if one_note_on() and self.note_draft is None and draft is not None:  # the draft the note is given for, not its text
            self._note_draft(got if got is not None else self._read_ledger(draft))
        self.noted = self.noted or bool(unread or objects)
        if objects:
            from app.services.ai.path_objects import MAX_SHOWN, grouped

            self.objects_noted = [o.rule for g in grouped(objects)[:MAX_SHOWN] for o in g]
        if found or open_lines:
            self.checked, self.noted_checks = True, [f.check for f in found]
            self.noted_ledger = (cause_ledger.main_kinds(got) if note_target_only_on() else cause_ledger.kinds(got)) if open_lines else []
        return note_text(unread, self.offered, report=self.report,
                         checks="\n".join([f.line for f in found] + open_lines), logged=logged if unread else (),
                         objects=objects, whole=lean)

    def _ended_note_open(self) -> bool:
        """ai.causeEndedNote: with no note given, whether the one note of an ended main cause may still come."""
        from app.services.ai import cause_ended_note

        return cause_ended_note.on() and not self.checked and self.notes < 1

    def _ended_note(self, steps_left: int, draft: Optional[str]) -> Optional[str]:
        """ai.causeEndedNote: the one note that stays while ai.causeNoNote gives none, for a draft whose main cause the calls
        mark as ended (cause_ended_note.find); None, saying no_note, when there is nothing to say or no run is left for it."""
        from app.services.ai import cause_ended_note

        if draft is None:
            return self._no_note("empty_draft")
        first = cause_ended_note.first_on()  # ai.causeEndedFirst: the check runs before the conditions that give no note
        if not first:
            if steps_left < 2:
                return self._no_note("steps_left")
            if not self.offered:
                return self._no_note("not_offered")
            if self.failing():
                return self._no_note("failing")
        found = self._ended_found(draft)
        if found is None:
            return self._no_note("nothing")
        if cause_ended_note.said_on() and self._ended_said(draft, found):
            self.ended_said = True
            if cause_ended_note.first_on() and steps_left < 2:
                self.ended_missed = True  # recorded as when the note had no model call left; the note stays out
            return self._no_note("ended_said")
        if first:
            if steps_left < 2:
                self.ended_missed = True  # an ended main cause, and no model call left for its note
                return self._no_note("steps_left")
            if not self.offered:
                return self._no_note("not_offered")
            if self.failing():
                return self._no_note("failing")
        self.notes += 1
        self.checked, self.noted_checks = True, [found.check]
        self._note_kind = "ended"
        return note_text([], self.offered, report=self.report, checks=found.line)

    def _ended_said(self, draft: str, found: Any) -> bool:
        """ai.causeEndedSaid: whether the draft's sentence on the main cause the ended note is for says it ended
        (cause_ended_note.said_ended); False for a fault of the check, which leaves the note as it was."""
        from app.services.ai import cause_ended_note

        try:
            got = self._read_ledger(draft)
            text = got.bare if got is not None else draft
            return bool(found.objects) and cause_ended_note.said_ended(text, found.objects[0])
        except Exception as e:  # noqa: BLE001 - a fault of the check leaves the note as it was
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's ended-said check failed: %s", safe_error(e))
            return False

    def _ended_found(self, draft: str) -> Any:
        """cause_ended_note.find for `draft` against the turn's calls, the hypotheses' main first; None for a fault of it."""
        from app.services.ai import cause_ended_note

        got = self._read_ledger(draft)
        main = None
        if got is not None:
            h = next((h for h in got.hypotheses if h["id"] == got.main and h["state"] == "cause"), None)
            main = {"resource": h["resource"]} if h is not None else None
        try:
            return cause_ended_note.find(got.bare if got is not None else draft, self.calls, main)
        except Exception as e:  # noqa: BLE001 - a fault of the check leaves the answer as it is
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's ended check failed: %s", safe_error(e))
            return None

    def _no_note(self, gate: str) -> None:
        """note_before_answer's None, with the condition that gave it (the record's `note_gate`, ai.causeNoteTurns only)."""
        if note_turns_on():
            self.note_gate = gate
        return None

    def skip_gate(self, *, waited: bool = True, cut: bool = False, keep_draft: bool = False, empty: bool = False) -> bool:
        """Names, before note_before_answer is asked, the condition that makes the caller not ask it (the record's
        `note_gate`, ai.causeNoteTurns only); True when one holds and no note is asked for."""
        gate = ("no_note" if no_note_on() and not self._ended_note_open() and not self._json_open() else
                "not_waited" if not waited else "cut" if cut else "keep_draft" if keep_draft else "empty_draft" if empty else None)
        if gate is None:
            return False
        if note_turns_on():
            self.note_gate = gate
        return True

    def count_run(self, run: Any, *, cumulative: bool = False) -> None:
        """One Claude Code run of the turn: the turns it counts (cc_turns), the model responses seen (turns) and its usage
        lines, for the record (ai.causeNoteTurns only). With ai.causeEndedFirst also each run's requests and the tool calls of a run that
        came after a note (`cumulative`: the run's tool_calls counts the turn's calls so far, not its own)."""
        from app.services.ai import cause_ended_note

        if cause_ended_note.first_on():
            tools = int(getattr(run, "tool_calls", 0) or 0)
            own = max(0, tools - self._tools_seen) if cumulative else tools
            self._tools_seen = tools
            self.run_requests.append(len(getattr(run, "calls", None) or []))
            if self.notes or self.json_notes:
                self.note_run_calls += own
        if note_turns_on():
            self.turns_counted += int(getattr(run, "cc_turns", 0) or 0)
            self.turns_old += int(getattr(run, "turns", 0) or 0)
            self.requests += len(getattr(run, "calls", None) or [])
            self.runs_counted += 1

    def keep(self, answer: Optional[str]) -> None:
        """The answer the loop ended with: the checks it still fails, and its hypotheses, are kept for the record (no
        note)."""
        got = self._read_ledger(answer)
        if _peaks_record_on():
            self.answer_chars = len(answer or "")
        if _compact_record_on():
            from app.services.ai import tool_result_compact

            self.answer_links = tool_result_compact.links_in(answer or "")
        if self.counter and self.counter_base is not None:  # ai.causeCounterCheck: is the main cause the draft's
            from app.services.ai import cause_counter

            cause_counter.settle(self, got)
        self.kept_checks = [f.check for f in self.check(answer, got)]
        if self.note_draft is not None:
            self._note_final(got)
        if self.ledger:
            self.kept_ledger = cause_ledger.record(got if got is not None else cause_ledger.Read())

    def _note_draft(self, got: Optional[cause_ledger.Read]) -> None:
        """Keeps the draft's main hypothesis and the number of calls so far; never raises."""
        try:
            from app.services.ai import cause_counter

            self.note_draft = {"main": cause_counter._main_of(got), "calls": len(self.calls)}
        except Exception:  # noqa: BLE001 - the record without it
            self.note_draft = None

    def _note_final(self, got: Optional[cause_ledger.Read]) -> None:
        """Sets how the answer kept stands against the draft a note was given for (the record's `cause_note`); never raises."""
        try:
            from app.services.ai import cause_counter

            draft = self.note_draft["main"]
            final = cause_counter._main_of(got)

            def named(h: Optional[dict]) -> Optional[dict]:
                return {"id": h["id"], "object": cause_counter._said(h)} if h is not None else None

            readable = got is not None and got.status == "ok"
            changed = (not cause_counter._same_object(final, draft)) if readable and draft is not None else None
            self.note_final = {"draft_main": named(draft), "final_main": named(final), "main_changed": changed,
                               "calls_after_note": len(self.calls) - self.note_draft["calls"]}
        except Exception:  # noqa: BLE001 - the record without it
            self.note_final = None

    def checks_of(self, answer: Optional[str]) -> list:
        """The checks `answer` fails, read as a draft is before the note (with its hypotheses, cause_ledger): what the
        cause conclusion's record keeps of the reading model's answer (cause_conclusion.Conclusion.draft_checks)."""
        return [f.check for f in self.check(answer, self._read_ledger(answer))]

    def visible(self, text: str) -> int:
        """How much of the text being written may be shown now (cause_ledger.visible): all of it without the ledger."""
        if self.ledger and self._json_ending():
            return 0  # the ruled-out part goes in front of the closing object, so nothing of the answer is sent before its end
        return cause_ledger.visible(text) if self.ledger else len(text)

    def _json_ending(self) -> bool:
        """ai.causeClosingJson: the question asks for an answer that ends with a JSON object."""
        from app.services.ai import cause_closing_json

        return self.json_asked and cause_closing_json.on()

    def shown(self, text: Optional[str], *, final: bool = True, scope: bool = True, sent: int = 0) -> str:
        """The text as the chat shows and saves it (cause_ledger.shown): as it is without the ledger. With
        ai.causeReadScope the answer (`final`) ends with what its calls read, unless `scope` says it is not the one the
        loop ends with; `sent` is how much of the shown text the screen has sent already, which stays as it is."""
        if not self.ledger or not text:
            return text or ""
        if self.undecided:  # the sections the server writes are in the answer's language
            from app.services.ai.language import Undecided, for_lines

            self.korean = for_lines(Undecided("한"), text) != ""
        try:
            out = cause_ledger.shown(text, self._ledger_calls(), korean=self.korean, final=final, json_ending=self._json_ending())
        except Exception as e:  # noqa: BLE001 - the text without its block, no ruled-out part
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's ruled-out part could not be made: %s", safe_error(e))
            out = text[:cause_ledger.visible(text)]
        if final and scope and self.scope:
            out = self._with_scope(text, out, sent)
        return out

    def _with_scope(self, text: str, out: str, sent: int = 0) -> str:
        """`out` with the read-scope section under it: the server's own, always, after the lines of the model's text that
        are the section's head in either language are taken out (past what was sent); as it is when it cannot be made."""
        try:
            from app.services.ai import read_scope

            out = out[:sent] + read_scope.without_heads(out[sent:])
            got = self._read_ledger(text)
            cited = set() if got is None or got.status != "ok" else {
                c["call"] for h in got.hypotheses for side in ("for", "against") for c in h[side]}
            part = read_scope.section(self._ledger_calls(), korean=self.korean, cited=cited)
        except Exception as e:  # noqa: BLE001 - the answer without the section
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's read-scope section could not be made: %s", safe_error(e))
            return out
        return out + "\n\n" + part if part else out

    def shown_parts(self, parts: Sequence[tuple], *, answered: bool, scope: bool = True) -> list:
        """A turn's parts (("text", str) / ("tool", id)) as the chat saves them: each text shown, the last one as the
        answer when `answered` and nothing follows it (`scope` as in shown, for that one)."""
        out = list(parts)
        last = len(out) - 1
        for i, (kind, value) in enumerate(out):
            if kind == "text":
                out[i] = (kind, self.shown(str(value), final=answered and i == last, scope=scope))
        return out

    def tagged(self, text: Any, number: Optional[int] = None) -> Any:
        """A tool result as the model reads it with the ledger: the number of the call just counted first (Call.number,
        which the incident brief's reads leave as they were), or `number` (0, the brief's)."""
        if not self.ledger or not isinstance(text, str):
            return text
        if number is None:
            number = self.calls[-1].number if self.calls else 0
        return numbers.tag(number, text)

    def record(self) -> dict:
        """What the answer keeps: the axes read, tried (failed, not read), left unread, and whether the note was given."""
        out = {"read": [a for a in AXES if a in self.read], "tried": [a for a in AXES if a in self.tried - self.read],
               "unread": self.unread(), "noted": self.noted}
        if self.lean_skipped:  # only with ai.causeLeanNote, so the record is as it was with it off
            out["lean_skipped"] = True
        if self.lean_traces_only:
            out["lean_traces_only"] = True
        if self.one_note_skipped:  # only with ai.causeOneNote
            out["one_note_skipped"] = True
        if self.note_final is not None:  # only with ai.causeOneNote and a note given
            out["cause_note"] = self.note_final
        if self.outside:  # a grant limited to namespaces that leaves these out: not asked for, not counted as unread
            out["outside_grant"] = [a for a in AXES if a in self.outside]
        if self.path_objects:  # kinds of state and counts only, no name
            state = self._path_state()
            left = {o.axis for o, how in state if how is None}
            out["path_objects"] = {"found": len(state), "read": sum(1 for _, how in state if how == "read"),
                                   "tried": sum(1 for _, how in state if how == "tried"),
                                   "left": [a for a in AXES if a in left], "noted": list(self.objects_noted)}
        return out

    def outside_rule(self) -> str:
        """The rule line for the axes outside the grant ("" without them)."""
        return outside_rule(self.outside, report=self.report)

    def record_checks(self) -> dict:
        """What the answer keeps of the checks: those the note named, those the answer the loop ended with still fails,
        and how many notes were given in all (the axes' too); on a Claude subscription, how a note's run failed when it
        did (the answer the note was given for then stands)."""
        out = {"noted": list(self.noted_checks), "kept": list(self.kept_checks), "notes": self.notes}
        if self.note_run_failed:
            out["note_run_failed"] = self.note_run_failed
        if self.note_run_limit:  # only with ai.causeNoteDraftAtLimit
            out["note_run_limit"] = True
        if self.note_skipped:  # only with ai.causeNoteTargetOnly
            out["note_skipped"] = list(self.note_skipped)
        if self.note_dropped:  # only with ai.causeNoteTargetOnly
            out["note_dropped"] = list(self.note_dropped)
        if self.note_kept:  # only with ai.causeNoteKeepDraft
            out["note_kept"] = True
        if self.json_state:  # only with ai.causeClosingJson and a note given
            out["json_note"] = self.json_state
        if self.json_kept:
            out["json_kept"] = True
        if self.reserve_cut:  # only with ai.causeEndedFirst on a Claude subscription
            out["reserve_cut"] = True
        if self.first_stop is not None and self.first_limit is not None:  # only with ai.causeEndedFirst on a Claude subscription
            out["reserve_limit"], out["first_stop"] = self.first_limit, self.first_stop
        if self.pre_note:  # only with ai.causeEndedFirst or ai.causeJsonFirst, for an ended or an object note
            out["pre_note"] = [dict(p) for p in self.pre_note]
        if self.ended_missed:  # only with ai.causeEndedFirst
            out["ended_missed"] = True
        if self.ended_said:  # only with ai.causeEndedSaid
            out["ended_said"] = True
        if self.run_requests:  # only with ai.causeEndedFirst
            out["run_requests"] = list(self.run_requests)
            if self.notes or self.json_notes:
                out["note_run_calls"] = self.note_run_calls
        if self.answer_chars is not None:  # only with ai.causeAnswerShort or ai.anomalyWorkloadPeaks
            out["answer_chars"] = self.answer_chars
        if _peaks_record_on() and any(c.tool == "anomaly_rank" for c in self.calls):
            out["anomaly_highest"] = self._anomaly_highest()
        if _compact_record_on():  # only with ai.toolResultsCompact
            if self.result_sizes:
                out["result_chars"] = {t: {"calls": r[0], "sent": r[1], "indented": r[2], "cut": r[3]}
                                       for t, r in self.result_sizes.items()}
            if self.input_parts:
                out["input_parts"] = dict(self.input_parts)
            if self.answer_links is not None:
                out["answer_links"] = self.answer_links
        if note_turns_on():  # only with ai.causeNoteTurns
            if self.note_gate and not self.notes and not self.json_notes:
                out["note_gate"] = self.note_gate
            if self.runs_counted:
                out["turns_counted"], out["turns_old"], out["requests"] = self.turns_counted, self.turns_old, self.requests
        return out

    def _anomaly_highest(self) -> int:
        """How many highest values (`highest`) the anomaly_rank answers of this turn, the brief's too, held (record only)."""
        total = 0
        for c in self.calls:
            if c.tool != "anomaly_rank" or not c.ok or not isinstance(c.text, str):
                continue
            try:
                rows = json.loads(c.text).get("highest")
            except Exception:  # noqa: BLE001 - an answer that is not the JSON counts none
                continue
            total += len(rows) if isinstance(rows, list) else 0
        return total

    def record_ledger(self) -> dict:
        """What the answer keeps of its hypotheses (cause_ledger.record of the answer the loop ended with) and what of
        them the note named (`noted`, cause_ledger.kinds)."""
        kept = self.kept_ledger if self.kept_ledger is not None else cause_ledger.record(cause_ledger.Read())
        out = {**kept, "noted": list(self.noted_ledger)}
        if self.path_rule:  # usage only: no note is made of a missing one
            services = [h for h in kept.get("hypotheses") or [] if str(h.get("resource") or "").startswith("Service/")]
            out["path"] = {"service_hypotheses": len(services),
                           "closed_by_brief": sum(1 for h in services if h.get("state") == "ruled_out" and h.get("against") == [0])}
        return out


class Screen:
    """A Claude subscription's answer as the chat shows it while Claude Code writes it: the text since the last tool call
    goes out up to a hypotheses fence (Turn.visible); at an event that is not text (a tool call) the rest of that text goes
    out without its block, and at the end (`end`) the answer's rest as Turn.shown makes it. With `hold` (a note may still
    come, as the API-key loop holds a call's text) the text since the last tool call waits for that event or the end."""

    def __init__(self, turn: Turn, *, hold: bool = False, lead: str = ""):
        self.turn, self.text, self.at, self.hold, self.lead = turn, "", 0, hold, lead

    def _first(self, text: str) -> str:
        """`text` with the run's paragraph break in front when it is the run's first text shown (`lead`)."""
        if text and self.lead:
            lead, self.lead = self.lead, ""
            return lead + text.lstrip("\n")
        return text

    @staticmethod
    def _sse(text: str) -> str:
        return f"data: {json.dumps({'content': text}, ensure_ascii=False)}\n\n"

    @staticmethod
    def _text_of(event: Any) -> Optional[str]:
        """The text of an event that carries only text, else None."""
        if not isinstance(event, str) or not event.startswith("data: "):
            return None
        try:
            payload = json.loads(event[len("data: "):])
        except (TypeError, ValueError):
            return None
        if isinstance(payload, dict) and list(payload) == ["content"] and isinstance(payload["content"], str):
            return payload["content"]
        return None

    def event(self, event: Any) -> list:
        """The events to send for one event of the turn."""
        piece = self._text_of(event)
        if piece is None:
            rest = self.end(final=False)
            return ([self._sse(rest)] if rest else []) + [event]
        self.text += piece
        if self.hold:
            return []
        upto = self.turn.visible(self.text)
        if upto <= self.at:
            return []
        out, self.at = self.text[self.at:upto], upto
        return [self._sse(self._first(out))]

    def end(self, *, final: bool, scope: bool = True) -> str:
        """What is left to show of the text since the last tool call: the answer's (`final`) with its ruled-out part
        (`scope` as in Turn.shown)."""
        rest = self.turn.shown(self.text, final=final, scope=scope, sent=self.at)[self.at:]
        self.text, self.at = "", 0
        return self._first(rest)


def chat_turn(message: Optional[str], tools: Sequence[dict], *, grant: Sequence[str] = (),
              said: Optional[str] = None) -> Optional[Turn]:
    """The mode for one AI Chat answer (the API-key loop and a Claude subscription's), or None: off, no tool offered or not
    a cause question. Its tools and prompt take the place of the turn's; its answer keeps its hypotheses (cause_ledger).
    `grant`: the namespaces the person's grant is limited to (grant_of), whose axes outside it are neither noted nor
    counted, the prompt saying so after its rules. `said`: the message whose language the answer is in
    (language.spoken), `message` when not given."""
    if not on() or not tools or not is_cause_question(message):
        return None
    from app.services.ai import value_question

    if value_question.light(message):  # ai.causeValueLight: a value, a ranking or a count goes without the mode
        return None
    from app.services.ai import prompts
    from app.services.ai.language import Undecided, detect_response_language

    from app.services import cause_naming
    from app.services.ai import cause_counter

    from app.services.ai import tools as tool_catalog

    alert_first = ALERT_FIRST if tool_catalog.alert_routing_offered(tools) and asks_about_alerts(message) else ()
    picked = pick_tools(tools, first=alert_first)
    if not asks_about_alerts(message):
        # the alert reading order follows the `routing` argument (prompts.with_alert_routing): a question that names no alert
        # object is offered alerts_list without it, so nothing of routing is sent with that question
        picked = [tool_catalog.without_params(t, tuple(tool_catalog.ALERT_ROUTING_PARAMS), tool_catalog.ALERT_ROUTING_DESCRIPTION)
                  if tool_name(t) == "alerts_list" else t for t in picked]
    offered = frozenset(tool_name(t) for t in picked)
    outside = outside_grant(grant)
    prompt = prompts.cause_mode_message(offered)
    if outside:
        prompt = prompt.replace(RULES, RULES + outside_rule(outside), 1)
    from app.services.ai import noise_guard  # ai.causeNoiseGuard: three lines after the rules, "" off

    prompt = prompt.replace(RULES, RULES + noise_guard.rules(), 1)
    from app.services.ai import trace_first

    if trace_rule := trace_first.rule_for(offered):  # ai.causeTraceFirst
        prompt = prompt.replace(RULES, RULES + trace_rule, 1)
    from app.services.ai import cause_prompt_lines

    if lines := cause_prompt_lines.rules(chat=True):  # ai.causeMetricsFallback, ai.causeReverted, ai.causeShortTail, ai.causeClosingObject, ai.causeClosingLabel
        prompt = prompt.replace(RULES, RULES + lines, 1)
    if _read_scope_on():  # ai.causeReadScope: what a result does not show is written as inferred
        from app.services.ai import read_scope

        prompt = prompt.replace(ANSWER_RULE, ANSWER_RULE + read_scope.SCOPE_RULE, 1)
    # ai.causeNaming's second look at an rca block follows the chat's answer (ai/cause_check.py)
    from app.services.ai.cause_brief import path_on, question_names

    if closing := cause_prompt_lines.tail():  # ai.causeShortTail: the closing block short
        prompt = prompt.replace(cause_ledger.CHAT_RULES, cause_ledger.CHAT_RULES + closing, 1)
    path = path_on()
    if path:  # ai.causeBriefPath: one hypothesis on the request path, closable from call 0
        rule = PATH_RULE_OPEN if _path_objects_on() else PATH_RULE
        prompt = prompt.replace(cause_ledger.CHAT_RULES, cause_ledger.CHAT_RULES + rule, 1)
    prompt = tuned_rules(prompt)  # ai.causeTimeMatch, ai.causeDefectNamed
    turn = Turn(offered=offered, tools=picked, prompt=prompt, naming_after=cause_naming.on(),
                ledger=True, korean=detect_response_language(said or message) == "Korean", outside=outside,
                language=detect_response_language(said or message),
                asked=question_names(message or ""), counter=cause_counter.on(), path_rule=path,
                trace_axis=trace_first.axis(offered, message or ""))
    turn.limited = bool(grant)
    turn.undecided = isinstance(said, Undecided)
    from app.services.ai import cause_closing_json

    turn.json_asked = cause_closing_json.on() and cause_closing_json.mentions(message)  # ai.causeClosingJson
    turn.json_strict = turn.json_asked and cause_closing_json.asked(message)
    return turn


def investigation_turn(tools: Sequence[dict], *, start: Optional[datetime] = None, naming_after: bool = False,
                       grant: Sequence[str] = (), language: str = "", symptom: str = "") -> Turn:
    """The mode for one alert investigation: its alert asks why. prometheus_rules first, as its prompt reads it first.
    `language`: the name of the language the settings give the report ("Korean"), which the run after a note is told.
    `start`: the alert's start; `naming_after`: ai.causeNaming asks about its rca block in the second ask (runner.settle);
    `grant`: the namespaces the run's token is limited to (grant_of), whose axes outside it are neither noted nor counted
    (Turn.outside_rule goes into the prompt); `symptom`: the alert's name and summary, which with ai.causeTraceFirst tell
    whether the trace reads are an axis of their own (trace_first.axis)."""
    picked = pick_tools(tools, first=("prometheus_rules",))
    turn = Turn(offered=frozenset(tool_name(t) for t in picked), report=True, tools=picked, start=start,
                naming_after=naming_after, outside=outside_grant(grant), language=language)
    turn.trace_axis = trace_first.axis(turn.offered, symptom)
    turn.limited = bool(grant)
    return turn


def _peaks_record_on() -> bool:
    """The answer's length and the highest values of anomaly_rank are recorded with ai.causeAnswerShort or ai.anomalyWorkloadPeaks."""
    from app.services.ai import cause_prompt_lines, tools

    return cause_prompt_lines.answer_short_on() or tools.anomaly_workload_peaks_on()


def _compact_record_on() -> bool:
    """The sizes of the results, the first request's parts and the answer's console links are recorded with ai.toolResultsCompact."""
    from app.services.ai import tool_result_compact

    return tool_result_compact.on()


def with_axes(usage: Optional[dict], turn: Optional[Turn], conclusion: Optional[dict] = None) -> Optional[dict]:
    """The chat message's usage with the turn's axes (`cause_axes`), checks (`cause_checks`), with the ledger its
    hypotheses (`cause_ledger`), when one was tried the incident brief (`cause_brief`: given, its size, its candidates,
    what it could not read), and with a config chosen for the cause conclusion its record (`cause_conclusion`,
    ai/cause_conclusion.py); as it was without the mode."""
    if turn is None:
        return usage
    out = {**(usage or {}), "cause_axes": turn.record(), "cause_checks": turn.record_checks()}
    if turn.ledger:
        out["cause_ledger"] = turn.record_ledger()
    if turn.scope:  # ai.causeReadScope (ai/read_scope.py)
        try:
            from app.services.ai import read_scope

            out["cause_read_scope"] = read_scope.usage(turn._ledger_calls())
        except Exception as e:  # noqa: BLE001 - the record without it
            from app.services.ai.debug_dump import log, safe_error

            log.warning("the cause mode's read-scope record could not be made: %s", safe_error(e))
    if turn.brief is not None:
        out["cause_brief"] = turn.brief
    if turn.counter:  # ai.causeCounterCheck (ai/cause_counter.py)
        out["cause_counter"] = turn.counter_record or {"asked": False, "why": "not_reached"}
    if conclusion is not None:
        out["cause_conclusion"] = conclusion
    return out
