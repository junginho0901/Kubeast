"""AI Chat's one more look at an answer's rca block (AI_CAUSE_NAMING, chart ai.causeNaming, off by default).

The chat has no block of its own; a question can ask for one (the AI evaluation's does). When the answer ends with one
whose main cause is a workload while the results of the answer's calls show an object it reads changed
(app/services/cause_object.py), one model call without tools is asked to name that object or say why not, and its answer
follows the first under a rule. Nothing is read from the cluster for it, and nothing is asked when the switch is off, the
answer holds no block that can be read or the check finds nothing; a call that fails or answers with no block leaves the
answer as it was. The floating chat is not asked (its prompt has no naming rules).
"""

from __future__ import annotations

from typing import Any, Optional, Sequence

from app.services import cause_naming, cause_object, service_knowledge
from app.services.ai import formatters, limits
from app.services.ai.debug_dump import log, safe_error

# What comes between the first answer and the second on screen and in the saved answer: a thematic break.
SEPARATOR = "\n\n---\n\n"
CHAT_TAIL = "Then give the whole rca block again, with the same call numbers; nothing else. No tools now."
SECONDS = 120.0  # the call's time, as the chat's other calls without tools


def results(service: Any, tool_calls: Sequence[dict]) -> list[tuple[str, Any, str]]:
    """The chat's calls as the check reads them: (tool, arguments, the text the model read of its result)."""
    chars = limits.tool_result_chars(service)
    out = []
    for entry in tool_calls:
        tool = str(entry.get("function") or "")
        text = entry.get("result")
        read = formatters._truncate_tool_result_for_llm(text, chars, tool=tool) if isinstance(text, str) and text else ""
        out.append((tool, entry.get("args") or {}, service_knowledge.without_line(tool, read)))
    return out


async def second_look(service: Any, messages: list[dict], answer: str, tool_calls: Sequence[dict], tools: Sequence[dict],
                      usage: dict, earlier: Optional[Sequence[str]] = None, writer: Any = None) -> str:
    """The text to add after the answer (SEPARATOR first), or "". `messages`: the turn's, ending with the answer on the API-key
    path; `earlier`: on a Claude subscription, what the tools returned in its turn, which its messages do not hold. The call's
    tokens are added to `usage`. `writer`: the service of the model that wrote the answer, which is asked, when it is not
    the turn's (ai/cause_conclusion.py); the results are read as the turn's model read them."""
    from app.services.ai.tool_turn import answer_once, tool_results_text
    from app.services.investigation import rca

    if not cause_naming.on():
        return ""
    _report, block, status = rca.split(answer)
    if status != "ok":
        return ""
    finding = cause_object.check(block, results(service, tool_calls))
    if finding is None:
        return ""
    ask = cause_object.ask(finding) + " " + CHAT_TAIL
    sent = list(messages)
    if not sent or sent[-1].get("role") != "assistant" or sent[-1].get("content") != answer:
        sent.append({"role": "assistant", "content": answer})
    if earlier:
        ask = tool_results_text(earlier) + "\n\n" + ask
    sent.append({"role": "user", "content": ask})
    try:
        text, _finish = await answer_once(writer or service, sent, remaining=lambda: SECONDS, lane="chat", usage=usage,
                                          answer_tokens=4096, tools=tools)
    except Exception as e:  # the first answer stands
        log.warning("the chat's second look at its rca block failed: %s", safe_error(e))
        return ""
    if rca.split(text or "")[2] != "ok":
        log.info("the chat's second look at its rca block answered with no block; the first answer stands")
        return ""
    return SEPARATOR + text
