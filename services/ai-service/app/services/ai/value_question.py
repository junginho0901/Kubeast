"""ai.causeValueLight (AI_CAUSE_VALUE_LIGHT, chart ai.causeValueLight, off by default, nothing without ai.causeMode): a question
that asks for a value, a ranking or a count and holds no word of a cause goes the way a chat question goes without the cause
mode: no incident brief, no notes, no tool limit (cause_mode.chat_turn gives None for it).

A question asks for a value when it asks how many or how much, for the highest, lowest or top of something, for an
average, a percentile, a rate or a current figure. It holds a word of a cause when it asks why, for a cause or a root cause,
what is wrong, what happened or what caused it, or whether something is wrong. A word of a fault alone (errors, restarts,
slow) is no word of a cause: "which pod has the most restarts" asks for a ranking. A question with both goes to the mode."""
from __future__ import annotations

import re
from typing import Optional

from app.services import switch


def on() -> bool:
    """AI_CAUSE_VALUE_LIGHT while AI_CAUSE_MODE is on, read with the one switch rule (app/services/switch.py), at each use."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_VALUE_LIGHT") and cause_mode.on()


_P = r"(?<![a-z0-9])p ?(?:50|90|95|99)(?!\d)"  # a percentile, not the "p 50" inside "http 500"
_EN_VALUE = re.compile(
    r"\bhow (?:many|much|long|often|high|low|big|large|slow|fast)\b|"
    r"\bwhich\b[^.?!\n]{0,80}\b(?:most|highest|lowest|least|largest|biggest|smallest|top|slowest|fastest|busiest|worst)\b|"
    r"\b(?:what(?:['’]s| is| are| was| were)?|show|list|give|get|tell|report|rank)\b[^.?!\n]{0,80}"
    r"\b(?:current|latest|average|avg|mean|median|percentiles?|total|count|number of|rate|ranking|"
    r"top[ -]?\d+|highest|lowest|most|least|usage|utili[sz]ation)\b|"
    r"\btop[ -]?\d+\b|\bpercentiles?\b|\bcount of\b|\bnumber of\b|" + _P)
_KO_VALUE = re.compile(
    r"(?<!지난 )(?<!최근 )몇\s?(?:개|대|번|명|초|분|%|퍼센트)|얼마(?:나)?(?!\s?(?:전|후|뒤|간|동안))|순위|"
    r"(?:가장|제일)\s?(?:높|낮|많|적|큰|작|느린|빠른|오래)|상위\s?\d+|하위\s?\d+|"
    r"평균(?!보다)|최대(?!한)|최소(?!한)|현재\s?(?:값|수치|사용량|개수)|(?:값|수치|개수|수)(?:은|는|이)?\s?(?:얼마|몇|뭐)|분위|" + _P)
# A word of a cause, the same in English and in Korean: why, a cause, what is wrong or what changed, and the words that ask
# for an inquiry (investigate, diagnose, troubleshoot, debug, a problem, an anomaly, 조사, 진단, 장애, 문제).
_EN_CAUSE = re.compile(
    r"\bwhy\b|\broot[ -]?causes?\b|\brca\b|\bcauses?\b|\bcaused\b|\bwhat caused\b|\bwhat(?:['’]s| is| was)? causing\b|"
    r"\bwhat(?:['’]s| is| was)? (?:wrong|broken|going on|the (?:problem|issue|matter))\b|\bwhat went wrong\b|"
    r"\bwhat happened\b|\bwhat changed\b|\breasons?\b|\b(?:investigat|diagnos|troubleshoot|debug)\w*|\banomal\w*|"
    r"\bproblems?\b|\bissues?\b|\banything (?:wrong|broken|failing|unhealthy|off)\b|"
    r"\bsomething(?:['’]s| is)? (?:wrong|broken|off)\b|\b(?:is|are)\b[^.?!\n]{0,40}\b(?:healthy|wrong|broken)\b|"
    r"\bunhealthy\b|\b(?:find|figure|work) out why\b")
_KO_CAUSE = re.compile(
    r"원인|왜|뭐가\s?(?:문제|잘못|이상|깨|고장)|무엇이\s?(?:문제|잘못)|어디가\s?(?:문제|이상|잘못)|무슨\s?문제|뭐\s?때문|때문인지|"
    r"문제|장애|고장|잘못|비정상|이상(?:이|한\s?(?:거|것|곳))?\s?(?:있|없)|이상\s?징후|건강(?:해|한지|상태)|정상(?:인지|인가|이야)|"
    r"조사|진단|트러블\s?슈팅|디버깅|뭐가\s?바뀌|무엇이\s?바뀌")


def asks_for_a_value(text: Optional[str]) -> bool:
    """Whether a question asks for a value, a ranking or a count and holds no word of a cause (a pure function)."""
    if not isinstance(text, str) or not text.strip():
        return False
    lowered = text.lower()
    if _EN_CAUSE.search(lowered) or _KO_CAUSE.search(lowered):
        return False
    return bool(_EN_VALUE.search(lowered) or _KO_VALUE.search(lowered))


def light(text: Optional[str]) -> bool:
    """Whether the cause mode leaves this question to the way it went without the mode: the switch on and a value asked."""
    return on() and asks_for_a_value(text)
