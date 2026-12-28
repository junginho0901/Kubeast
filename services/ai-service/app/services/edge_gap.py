"""Where a call's time went (AI_EDGE_GAP, chart ai.edgeGap, off by default): the tools say it as a fact and an answer can
name the way between two services as one cause.

- The tools: resource_graph's calls carry edge_gaps (k8s-service: both sides' means of each call over the window and the
  window before, where the growth went, and whether the other calls of either end grew too) and traces_get carries edges
  (tool-server: the trace's calls by caller → callee from the spans it read). Their descriptions get EDGE_CALLS_DESCRIPTION
  and EDGE_TRACES_DESCRIPTION (ai/tools.offer_edge_gap).
- The answer: a cause whose resource is "<caller Kind/namespace/name> -> <callee Kind/namespace/name>" (EDGE_MARK) with
  kind dependency_slow, the way between the two. The block's shape stays rca_block_v0's: "causes" is the list it was. The
  chat's prompt says when to read the gaps and how to write that cause (CHAT_SECTION, ai/prompts.py); an alert
  investigation's rca block says it beside its shape (INVESTIGATION, investigation/rca.py), and its evidence check reads
  both ends' names in the calls (investigation/evidence.py).

Off, no prompt, description or check holds a word of it.
"""

from __future__ import annotations

import re

from app.services import switch

# How an answer writes the way between two ends of a call, and what reads one back ("->" or "→", spaces around or not).
EDGE_MARK = " -> "
_EDGE_SPLIT = re.compile(r"(?:(?<!\s)\s+)?(?:->|→)\s*")

EDGE_CALLS_DESCRIPTION = (
    " Read it too when requests are slow and nothing fails, restarts or changed: edge_gaps lists the calls whose time grew against the "
    "window before — what the caller waited (client_ms), what the callee took (server_ms) and the gap between them — and says where the "
    "growth went (between: the way between the two; callee: the callee itself) and, for between, whether the other calls of either end "
    "grew too (scope this_call: only the way between these two)."
)
EDGE_TRACES_DESCRIPTION = (
    " Its edges list the trace's calls by caller → callee: what the caller waited, what the callee took and the gap between them."
)
# resource_graph's client-side words that edge_gaps answers, and what they say in their place.
CLIENT_CANDIDATES = ("It does not show which is at fault: name both ends as candidates, not as causes, and what would tell them apart "
                     "(a trace of the call).")
CLIENT_WITH_GAPS = "edge_gaps says whether that time grew between the two."

# The chat's section, before the language rules (after how to name causes where that is on).
CHAT_SECTION = """### 호출 사이 구간
요청이 느린데 실패·재시작·바뀐 것·CPU·메모리 어느 것도 그것을 설명하지 않으면, 시간이 어느 호출의 어디에 쓰였는지 읽으세요: `resource_graph`(include calls)의 `edge_gaps`(앞 구간 대비), 느린 trace의 `traces_get` `edges`. 무엇이 안 되는지 말하지 않은 질문에서 실패·재시작·바뀐 것이 보이지 않을 때도 `edge_gaps`를 한 번 읽어 앞 구간보다 느려진 호출이 있는지 보세요.
- **구간이 원인일 때**: `edge_gaps`의 `where`가 `between`이고 `scope`가 `this_call`이면(부른 쪽의 다른 호출도, 불린 쪽의 다른 호출자도 앞 구간 그대로) 늘어난 시간은 두 서비스 사이(네트워크·프록시·연결)에 있습니다. 그 구간이 원인 하나입니다: resource는 `<부른 쪽 Kind/namespace/name> -> <불린 쪽 Kind/namespace/name>`, kind는 `dependency_slow`로 적고(질문이 준 표·JSON 양식에서도), 두 끝을 따로 원인이나 후보로 나누지 마세요. path는 그 구간에서 시작해 증상이 보이는 객체로 끝납니다.
- **한 trace만으로는 아님**: `traces_get`의 `edges`는 요청 하나입니다. 그것만으로 구간을 원인으로 적지 말고 `edge_gaps`나 느려지기 전 trace와 견주세요.
- **다른 갈래**: `scope`가 `caller_side`면 부른 쪽(그 프로세스·노드·나가는 길), `callee_side`면 불린 쪽으로 들어오는 길이 후보이고, `where`가 `callee`면 불린 쪽이 일을 오래 하는 것입니다. 그 줄에 `callee_calls_grew`가 있으면 그 시간은 불린 쪽이 부른 호출의 것이니 그 호출의 줄을 따라가세요.
- 이 규칙은 느리거나 끊긴 호출의 양 끝을 후보로 두라는 규칙보다 앞섭니다."""

# Beside the investigation's rca block, after its shape (and how causes are named, where that is on).
INVESTIGATION = (
    "When requests are slow and nothing fails, restarts or changed, read resource_graph with include calls: its edge_gaps say "
    "which calls got slower than in the window before and where the time went. A slow call whose time grew between its two ends — resource_graph's edge_gaps with where between and scope this_call, the other "
    'calls of both ends as before — has one cause, the way between them: write its "resource" as "<caller Kind/namespace/name> -> '
    '<callee Kind/namespace/name>" with kind dependency_slow, not two causes or two candidates, and start "path" with it. One trace\'s '
    "edges alone do not show it: compare them with edge_gaps or a trace from before the slowdown. This wins over the rule that keeps "
    "the two ends of a call as candidates.\n"
)


def on() -> bool:
    return switch.env_on("AI_EDGE_GAP")


def ends(resource: str) -> list[str]:
    """A cause naming the way between two ends ("<caller> -> <callee>") as its two ends; any other as itself."""
    parts = [p for p in _EDGE_SPLIT.split(str(resource)) if p.strip()]
    return parts if len(parts) == 2 and _EDGE_SPLIT.search(str(resource)) else [str(resource)]
