"""What the query help holds to the cluster by code, not to the model's answer alone.

A namespace: the screen sends the names the person can see (never to the model). A query that names with `=` one that is
not among them is not put in the box; the person is told, and picks a similar name or keeps the query as written.
Another kind of data: the screen sends which other kinds of store the cluster has connected; when the model says the
person is after one of those, no query is put in and the screen points there."""
from __future__ import annotations

import difflib
import re
from typing import Any, Dict, List, Optional, Tuple

KINDS = ("metrics", "logs", "traces")
_KIND_OF = {"prometheus": "metrics", "loki": "logs", "victorialogs": "logs", "tempo": "traces"}
TASKS = ("write_query", "fix_query")
MAX_CHOICES = 5
_SIMILAR = 0.6

# a quoted string of any of the query languages
_STRING = re.compile(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|`[^`]*`')


def kind_of(panel: Dict[str, Any]) -> str:
    """The kind of data the query the help writes reads: the first query's that is not an expression."""
    for q in panel.get("queries") or []:
        store = str(q.get("store") or "prometheus")
        if not store.startswith("__expr"):
            return _KIND_OF.get(store, "")
    return "metrics"


def rules(task: str, panel: Dict[str, Any], other_stores: List[str]) -> str:
    """The lines the two query tasks are told beside their own words."""
    if task not in TASKS:
        return ""
    others = [k for k in KINDS if k in other_stores and k != kind_of(panel)]
    there = (
        f"Also connected: {', '.join(others)}. When the person is after one of those kinds of data rather than {kind_of(panel)}, "
        'do not look for it here and do not say a name is missing: leave actions and ask empty and add "store": "<that kind>" to the object. '
        if others else
        "No other kind of data is connected: say what this store can show. "
    )
    words = (
        f"RULES: This query's store holds {kind_of(panel) or 'data'}. {there}"
        "When the kind they want is not connected, never suggest connecting or installing a store. "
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


def namespace_values(store: str, expr: str, log_label: str = "") -> List[Tuple[int, int, str]]:
    """(start, end, value) of each namespace a query asks for by equality. A regular expression, a negation, a variable
    and anything inside another string are left alone."""
    labels = sorted(set(_labels(store, log_label)), key=len, reverse=True)
    name = "|".join(re.escape(n) for n in labels)
    # LogsQL also writes field:value (a phrase) and field:=value, with or without quotes
    op = r"(:=|=(?![~=])|:(?!=|~))" if store == "victorialogs" else r"(=(?![~=]))"
    matcher = re.compile(rf'(?<![\w.$\-])(["\']?)(?:{name})\1\s*{op}\s*')
    strings = [m.span() for m in _STRING.finditer(expr)]
    out: List[Tuple[int, int, str]] = []
    for m in matcher.finditer(expr):
        if any(a < m.start() < b for a, b in strings):
            continue
        quoted = _STRING.match(expr, m.end())
        if quoted:
            start, end = quoted.start() + 1, quoted.end() - 1
        elif store == "victorialogs":
            bare = re.compile(r'[^\s,(){}|"\'`*]+(?![^\s,(){}|])').match(expr, m.end())
            if not bare:
                continue
            start, end = bare.span()
        else:
            continue
        value = expr[start:end]
        if value and "$" not in value and "<" not in value:
            out.append((start, end, value))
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


def check(answer: Dict[str, Any], raw: Optional[Dict[str, Any]], *, task: str, panel: Dict[str, Any], other_stores: List[str],
          namespaces: Optional[List[str]], truncated: bool, log_label: str) -> Tuple[Dict[str, Any], str]:
    """(the answer as the screen gets it, why a query was held back or ""). `namespaces` None: the list was not read, and
    nothing is said to be missing."""
    if task not in TASKS or answer.get("invalid"):
        return answer, ""
    wanted = (raw or {}).get("store")
    if wanted in KINDS and wanted in other_stores and wanted != kind_of(panel):
        kept = [a for a in answer["actions"] if a["id"] != "set_query"]
        return {**answer, "actions": kept, "ask": [], "store": wanted}, "other_store" if len(kept) < len(answer["actions"]) else ""
    if namespaces is None:
        return answer, ""
    stores = {q.get("ref_id"): str(q.get("store") or "prometheus") for q in panel.get("queries") or []}
    for action in answer["actions"]:
        if action["id"] != "set_query":
            continue
        ref, expr = action["args"]["ref_id"], action["args"]["expr"]
        found = namespace_values(stores.get(ref, "prometheus"), expr, log_label)
        missing = list(dict.fromkeys(v for *_, v in found if v not in namespaces))
        if not missing:
            continue
        if truncated:
            return {**answer, "namespace_unchecked": missing}, ""
        choices = []
        if len(missing) == 1:
            for other in similar(missing[0], namespaces):
                swapped = expr
                for start, end, value in reversed(found):
                    if value == missing[0]:
                        swapped = swapped[:start] + other + swapped[end:]
                choices.append({"name": other, "expr": swapped})
        kept = [a for a in answer["actions"] if a is not action]
        return {**answer, "actions": kept, "namespace": {"ref_id": ref, "names": missing, "expr": expr, "choices": choices}}, "namespace_not_listed"
    return answer, ""
