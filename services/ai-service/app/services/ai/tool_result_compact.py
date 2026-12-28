"""A tool result's JSON as the model reads it, without its indentation (AI_TOOL_RESULTS_COMPACT, chart ai.toolResultsCompact,
off by default).

A tool answer that is JSON is kept for the screen and the saved message as pretty text (two spaces a level,
formatters._format_tool_result). The model gets the same keys in the same order on one line, so a result cut at the
model's length holds more of it. What the screen shows, what is saved and the shape of ai.toolResultsJSON are not
touched. With the switch on the cause record also keeps what each tool's results took (`result_chars`), the first
request's parts (`input_parts`) and the console links in the final answer (`answer_links`), numbers only
(cause_mode.Turn.record_checks). Off, results and records are as they were."""

from __future__ import annotations

import json
import re

from app.services import switch

ENV = "AI_TOOL_RESULTS_COMPACT"

# a link the answer carries to a console screen: [text](/path...), as console_links gives them; its group is the closing ")"
_LINK = re.compile(r"\]\(/[^)\s]*(\)?)")


def on() -> bool:
    return switch.env_on(ENV)


def compact_json(text: str) -> str:
    """`text`, a JSON document in pretty form, on one line with the same keys in the same order; text that does not
    parse comes back as it was."""
    try:
        return json.dumps(json.loads(text), ensure_ascii=False)
    except ValueError:
        return text


def model_text(formatted: str, is_json: bool) -> tuple[str, bool]:
    """What the model is given of a formatted result before its cut, and whether it was compacted."""
    if is_json and on():
        out = compact_json(formatted)
        return out, out is not formatted
    return formatted, False


def was_cut(sent: str) -> bool:
    """Whether a result as the model got it was cut at the model's length (formatters._CUT_MARK, the log tools' marks)."""
    return "(truncated for LLM)" in sent[-40:] or "truncated_for_llm" in sent[:2000] or sent.startswith("... (earlier lines truncated for LLM)")


def links_in(answer: str) -> int:
    return sum(map(bool, _LINK.findall(answer or "")))
