"""What the query help holds to the cluster by code, not to the model's answer alone.

A namespace: the screen sends the names the person can see (never to the model). A query that names, by equality or by a
pattern of plain names, one that is not among them is not put in the box; nor is one that keeps the name of the query in
the box while the person's words name another. The person is told, and picks a name or keeps the query as written.
Another kind of data: the screen sends which other kinds of store can be asked; when the model says the person is after
one of those, the screen points there. A query the model gives all the same is put in."""
from __future__ import annotations

import difflib
import re
from typing import Any, Dict, List, Optional, Set, Tuple

KINDS = ("metrics", "logs", "traces")
_KIND_OF = {"prometheus": "metrics", "loki": "logs", "victorialogs": "logs", "tempo": "traces"}
# the tasks that are told of the stores and of how to write a namespace; every task's set_query is checked
TASKS = ("write_query", "fix_query")
NOT_LISTED, NOT_NAMED = "namespace_not_listed", "namespace_not_named"
MAX_CHOICES = 5
_SIMILAR = 0.6

# a quoted string of any of the query languages
_STRING = re.compile(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|`[^`]*`')
# what no namespace name holds: a variable or a template ($x, [[x]], {{.x}}, <x>), a wildcard, a call, a LogsQL negation
_NOT_A_NAME = re.compile(r"[$<>{}\[\]()*!]")
# a regular expression that only lists plain names
_PLAIN_NAMES = re.compile(r"[A-Za-z0-9_-]+(?:\|[A-Za-z0-9_-]+)*")
_BARE = r'[^\s,(){}|"\'`]+'
_ITEM = re.compile(rf"\s*(?:{_STRING.pattern}|{_BARE})\s*")

Span = Tuple[int, int, str]


def kinds_of(panel: Dict[str, Any]) -> List[str]:
    """The kinds of data the panel's queries read (expressions aside), in KINDS' order."""
    stores = [str(q.get("store") or "prometheus") for q in panel.get("queries") or []]
    read = {_KIND_OF.get(s, "") for s in stores if not s.startswith("__expr")}
    return [k for k in KINDS if k in read] or ["metrics"]


def rules(task: str, panel: Dict[str, Any], other_stores: Optional[List[str]]) -> str:
    """The lines the two query tasks are told beside their own words. `other_stores` None: what else can be asked here is
    not known, and nothing is said of it."""
    if task not in TASKS:
        return ""
    read = kinds_of(panel)
    reads = " and ".join(read)
    words = f"RULES: The panel's queries read {reads}. "
    if other_stores is not None:
        others = [k for k in KINDS if k in other_stores and k not in read]
        if others:
            words += (
                f"Can also be asked here: {', '.join(others)}. When the person is after one of those kinds of data rather than {reads}, "
                'do not look for it here and do not say a name is missing: leave actions and ask empty and add "store": "<that kind>" to the object. '
            )
            if "logs" in others and "metrics" in read:
                words += "A count or rate worked out of log lines is log data; when a name in metric_names already holds what they ask, write the query here instead. "
            if "metrics" in others and "logs" in read:
                words += "A count or rate worked out of log lines is log data: write it here. "
        else:
            words += "No other kind of data can be asked from here: say what these queries can show. "
    words += (
        "Never say a store is not connected, and never suggest connecting or installing one. "
        "A namespace the person names goes into the query with = exactly as they wrote it: the screen checks it against the cluster, so never say whether it exists."
    )
    if task == "write_query":
        words += (
            " The person's words come before the query already there: unless they ask to change that query, write a new one "
            "and carry none of its filters or names over."
        )
    return words + "\n"


def _labels(store: str, log_label: str) -> List[str]:
    """The label names that hold a namespace in a store's language."""
    if store == "tempo":
        return ["resource.k8s.namespace.name", "k8s.namespace.name"]
    if store in ("loki", "victorialogs"):
        return [name for name in (log_label, "namespace") if name]
    return ["namespace", "k8s_namespace_name"]


def _value(store: str, expr: str, at: int) -> Optional[Tuple[int, int, int]]:
    """(start, end, after) of the one value written at `at`: a quoted string, or in LogsQL a bare word. None when there
    is none, or when it goes on as a prefix or a call."""
    quoted = _STRING.match(expr, at)
    if quoted:
        start, end, after = quoted.start() + 1, quoted.end() - 1, quoted.end()
    elif store == "victorialogs":
        bare = re.compile(_BARE).match(expr, at)
        if not bare:
            return None
        start, end = bare.span()
        after = end
    else:
        return None
    return None if expr[after:after + 1] in ("*", "(") else (start, end, after)


def _in_list(expr: str, at: int) -> List[Tuple[int, int]]:
    """The spans of the values of a LogsQL in(…) list that starts at `at`; none for anything but a list of values."""
    out: List[Tuple[int, int]] = []
    while True:
        item = _ITEM.match(expr, at)
        if not item:
            return []
        text = item.group().strip()
        start = item.start() + item.group().index(text)
        quoted = _STRING.fullmatch(text)
        out.append((start + 1, start + len(text) - 1) if quoted else (start, start + len(text)))
        at = item.end()
        if expr[at:at + 1] == ")":
            return out
        if expr[at:at + 1] != ",":
            return []
        at += 1


def namespace_values(store: str, expr: str, log_label: str = "") -> List[Span]:
    """(start, end, value) of each namespace a query asks for: by equality, by a LogsQL list, or by a PromQL or LogQL
    pattern that only lists plain names. Another pattern, a negation, a prefix, a variable and anything inside another
    string are left alone."""
    labels = sorted(set(_labels(store, log_label)), key=len, reverse=True)
    name = "|".join(re.escape(n) for n in labels)
    # LogsQL also writes field:value (a phrase) and field:=value, with or without quotes
    op = r"(:=|=(?![~=])|:(?!=|~))" if store == "victorialogs" else r"(=~|=(?![~=]))" if store in ("prometheus", "loki") else r"(=(?![~=]))"
    matcher = re.compile(rf'(?<![\w.$\-])(["\']?)(?:{name})\1\s*{op}\s*')
    strings = [m.span() for m in _STRING.finditer(expr)]
    out: List[Span] = []

    def take(start: int, end: int) -> None:
        value = expr[start:end]
        if value and not _NOT_A_NAME.search(value):
            out.append((start, end, value))

    for m in matcher.finditer(expr):
        if any(a < m.start() < b for a, b in strings):
            continue
        listed = re.compile(r"in\s*\(").match(expr, m.end()) if store == "victorialogs" else None
        if listed:
            for start, end in _in_list(expr, listed.end()):
                take(start, end)
            continue
        found = _value(store, expr, m.end())
        if not found:
            continue
        start, end, _ = found
        if m.group(2) != "=~":
            take(start, end)
        elif _PLAIN_NAMES.fullmatch(expr[start:end]):
            for part in re.finditer(r"[^|]+", expr[start:end]):
                take(start + part.start(), start + part.end())
    return out


def similar(name: str, listed: List[str]) -> List[str]:
    """The listed names closest to one that is not listed: those that hold it or are held by it first."""
    low = name.lower()
    scored = []
    for other in listed:
        o = other.lower()
        holds = low in o or o in low
        ratio = difflib.SequenceMatcher(None, low, o).ratio()
        if holds or ratio >= _SIMILAR:
            scored.append((not holds, -ratio, other))
    return [other for *_, other in sorted(scored)[:MAX_CHOICES]]


def named_in(words: str, listed: List[str]) -> List[str]:
    """The listed names the words hold as whole words (a part of a longer name is not one)."""
    low = words.lower()
    return [n for n in listed if n.lower() in low and re.search(rf"(?<![a-z0-9-]){re.escape(n.lower())}(?![a-z0-9-])", low)]


def _swapped(expr: str, found: List[Span], old: str, new: str) -> str:
    for start, end, value in reversed(found):
        if value == old:
            expr = expr[:start] + new + expr[end:]
    return expr


def _held(ref: str, why: str, expr: str, found: List[Span], names: List[str], offered: List[str]) -> Dict[str, Any]:
    # a name is swapped for another only when one is in question
    choices = [{"name": other, "expr": _swapped(expr, found, names[0], other)} for other in offered] if len(names) == 1 else []
    return {"ref_id": ref, "why": why.removeprefix("namespace_"), "names": names, "expr": expr, "choices": choices}


def check(answer: Dict[str, Any], raw: Optional[Dict[str, Any]], *, task: str, panel: Dict[str, Any], other_stores: Optional[List[str]],
          namespaces: Optional[List[str]], truncated: bool, log_label: str, words: str = "") -> Tuple[Dict[str, Any], List[str]]:
    """(the answer as the screen gets it, why each query held back was). `namespaces` None: the list was not read, and
    nothing is said of a name. `words`: what the person wrote or chose."""
    if answer.get("invalid"):
        return answer, []
    wanted = (raw or {}).get("store")
    queries = [a for a in answer["actions"] if a["id"] == "set_query"]
    if task in TASKS and wanted in KINDS and wanted in (other_stores or []) and wanted not in kinds_of(panel):
        # with a query given all the same, the query goes in and the kind is only pointed to
        answer = {**answer, "store": wanted} if queries else {**answer, "store": wanted, "ask": []}
    if namespaces is None:
        return answer, []
    by_ref = {q.get("ref_id"): q for q in panel.get("queries") or []}
    named = named_in(words, namespaces)
    held: List[Dict[str, Any]] = []
    unchecked: List[str] = []
    kept: List[Dict[str, Any]] = []
    reasons: List[str] = []
    for action in answer["actions"]:
        if action["id"] != "set_query":
            kept.append(action)
            continue
        ref, expr = action["args"]["ref_id"], action["args"]["expr"]
        query = by_ref.get(ref) or {}
        store = str(query.get("store") or "prometheus")
        found = namespace_values(store, expr, log_label)
        values = list(dict.fromkeys(v for *_, v in found))
        missing = [v for v in values if v not in namespaces]
        if missing and not truncated:
            held.append(_held(ref, NOT_LISTED, expr, found, missing, similar(missing[0], namespaces)))
            reasons.append(NOT_LISTED)
            continue
        unchecked += [v for v in missing if v not in unchecked]
        # every name the query reads is one the box already had, and the words name another
        before = {v for *_, v in namespace_values(store, str(query.get("expr") or ""), log_label)}
        if named and values and not set(values) & set(named) and set(values) <= before:
            held.append(_held(ref, NOT_NAMED, expr, found, values, named[:MAX_CHOICES]))
            reasons.append(NOT_NAMED)
            continue
        kept.append(action)
    answer = {**answer, "actions": kept}
    if held:
        answer["namespace_held"] = held
    if unchecked:
        answer["namespace_unchecked"] = unchecked
    return answer, reasons
