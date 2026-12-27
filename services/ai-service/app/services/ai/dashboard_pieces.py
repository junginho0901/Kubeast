"""The log and trace panels the code writes for a draft ("from": "logs/levels", ...). Pure functions.

The model says which app with "where": {name: value}, a log label or a trace attribute the store was read to have. The
level's name and the filter that picks error lines are the ones the log labels read answered (levels of the newest
lines), so a store whose level is not known gets no count by level, and no panel that would read "no errors" because
nothing is called "error" there.
"""
from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from app.services.ai import dashboard_plan as plans

LOG_REFS = ("logs/levels", "logs/errors")
TRACE_REFS = ("traces/slow", "traces/errors")
REFS = LOG_REFS + TRACE_REFS
SLOWER_THAN = "1s"  # what "slow" is when the model gives no "over"
MAX_WHERE = 6
MAX_FILTER_CHARS = 500
WORDS_NOTE = "Lines that write an error level: the log lines read have no level field, so they are found by their words."

_LOG_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_FIELD_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.\-/]*")
_DURATION = re.compile(r"[0-9]+(\.[0-9]+)?(ms|s|m)")


@dataclass
class Sources:
    """What was read of the two stores: "ok", "no_store", "forbidden" or "unread", the names, and the level report."""
    log_state: str = "unread"
    log_names: List[str] = field(default_factory=list)
    log_cut: bool = False
    levels: Optional[Dict[str, Any]] = None
    backend: str = "loki"
    trace_state: str = "unread"
    trace_names: List[str] = field(default_factory=list)


def refs_of(doc: Any) -> set:
    return {p["from"] for p in plans.panels_of(doc).values() if isinstance(p.get("from"), str) and p["from"] in REFS}


def _where(panel: Mapping[str, Any], names: Sequence[str], cut: bool, what: str) -> Tuple[List[Tuple[str, str]], str]:
    """(the name and value pairs, the problem)."""
    where = panel.get("where")
    if not isinstance(where, dict) or not where or len(where) > MAX_WHERE:
        return [], f'needs "where" {{{what}: value}}, at most {MAX_WHERE}, to say which app it shows'
    out = []
    for name, value in where.items():
        if not _FIELD_NAME.fullmatch(str(name)) or (name not in names and not cut):
            return [], f"{str(name)[:80]!r} is not a {what} that was read: use one of {', '.join(names[:20]) or '(none)'}"
        if not isinstance(value, str) or not value or any(c in value for c in '"\\\n') or len(value) > 200:
            return [], f"the value of {str(name)[:80]!r} must be one plain string"
        out.append((str(name), value))
    return out, ""


def _log_selector(pairs: Sequence[Tuple[str, str]], backend: str) -> str:
    if backend == "victorialogs":
        return " ".join(f'{n if _LOG_NAME.fullmatch(n) else chr(34) + n + chr(34)}:="{v}"' for n, v in pairs)
    return "{" + ", ".join(f'{n}="{v}"' for n, v in pairs) + "}"


def _filter(levels: Mapping[str, Any], key: str) -> str:
    text = (levels.get(key) or {}).get("error") if isinstance(levels.get(key), dict) else None
    return text if isinstance(text, str) and len(text) <= MAX_FILTER_CHARS and "\n" not in text else ""


def _panel(title: str, kind: str, store: str, expr: str, legend: str = "") -> Dict[str, Any]:
    query = {"refId": "A", "store": store, "expr": expr, **({"legend": legend} if legend else {})}
    return {"kind": kind, "title": title, "queries": [query], **({"fieldDefaults": {"unit": "short", "min": 0}} if kind == "timeseries" else {})}


def _log_panel(ref: str, sources: Sources, selector: str) -> Tuple[Optional[Dict[str, Any]], str, bool]:
    """(the panel or None, why it is not put, whether the errors are found by the lines' words)."""
    levels = sources.levels
    if not isinstance(levels, dict) or levels.get("failed"):
        return None, "level_unread", False
    name = str(levels.get("name") or "")
    vl = sources.backend == "victorialogs"
    if ref == "logs/levels":
        if not name or not (_FIELD_NAME if vl else _LOG_NAME).fullmatch(name):
            return None, "no_level", False
        if vl:
            by = name if _LOG_NAME.fullmatch(name) else f'"{name}"'
            return _panel("Log lines by level", "timeseries", sources.backend, f"{selector} | stats by ({by}) count() lines"), "", False
        return _panel("Log lines by level (per 5 minutes)", "timeseries", sources.backend,
                      f"sum by ({name}) (count_over_time({selector} [5m]))", "{{" + name + "}}"), "", False
    found = _filter(levels, "filters") if name else ""
    if found:
        return _panel("Error log lines", "logs", sources.backend, f"{selector} {found}"), "", False
    words = _filter(levels, "text_filters")
    if not words:
        return None, "no_level", False
    panel = _panel("Log lines that write an error level", "logs", sources.backend, f"{selector} {words}")
    panel["description"] = WORDS_NOTE
    return panel, "", True


def expand(doc: Any, sources: Sources, *, keep: Optional[Mapping[str, Any]] = None) -> Tuple[Any, List[str], List[Dict[str, Any]], List[str], List[str]]:
    """Each panel that names a piece made that panel. Answers (the document, the panels whose errors are found by the
    lines' words, the panels not put [{panel, title, why}], the problems that stop the write, the panels taken). A panel
    that is not put stays as `keep` has it, else leaves with its place. doc is not modified."""
    out = copy.deepcopy(doc)
    found = plans.spec_of(out).get("panels")
    panels = found if isinstance(found, dict) else {}  # written in place: panels_of answers a copy
    words: List[str] = []
    taken: List[str] = []
    not_put: List[Dict[str, Any]] = []
    problems: List[str] = []
    for pid, mine in list(panels.items()):
        ref = mine.get("from") if isinstance(mine, dict) else None
        if not isinstance(ref, str) or ref not in REFS:
            continue
        logs = ref in LOG_REFS
        state = sources.log_state if logs else sources.trace_state
        panel, why, by_words = None, state, False
        if state == "ok":
            names = sources.log_names if logs else sources.trace_names
            pairs, problem = _where(mine, names, logs and sources.log_cut, "log label" if logs else "trace attribute")
            if problem:
                problems.append(f"panel {pid}: {ref} {problem}")
                continue
            if logs:
                panel, why, by_words = _log_panel(ref, sources, _log_selector(pairs, sources.backend))
            else:
                match = " && ".join(f'{n}="{v}"' for n, v in pairs)
                if ref == "traces/errors":
                    panel = _panel("Failed requests", "table", "tempo", f"{{ {match} && status = error }}")
                else:
                    over = mine.get("over", SLOWER_THAN)
                    if not isinstance(over, str) or not _DURATION.fullmatch(over):
                        problems.append(f'panel {pid}: {ref} "over" is a duration such as 500ms or 2s')
                        continue
                    panel = _panel(f"Requests slower than {over}", "table", "tempo", f"{{ {match} && duration > {over} }}")
        if panel is None:
            not_put.append({"panel": pid, "title": str(mine.get("title") or ref), "why": why})
            if keep and pid in keep:
                panels[pid] = copy.deepcopy(keep[pid])
            else:
                del panels[pid]
            continue
        for key in ("title", "description"):
            # the code's own description of a words search stays: a title of the model's would hide how the lines are found
            if isinstance(mine.get(key), str) and mine[key] and not (by_words and key == "description"):
                panel[key] = mine[key]
        panels[pid] = panel
        taken.append(pid)
        if by_words:
            words.append(pid)
    gone = {r["panel"] for r in not_put if r["panel"] not in panels}
    layout = plans.spec_of(out).get("layout")
    if gone and isinstance(layout, dict):
        for holder in [layout, *[r for r in layout.get("rows") or [] if isinstance(r, dict)]]:
            if isinstance(holder.get("items"), list):
                holder["items"] = [i for i in holder["items"] if not (isinstance(i, dict) and i.get("panel") in gone)]
    return out, words, not_put, problems, taken
