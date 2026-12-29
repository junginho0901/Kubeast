"""The panels of a dashboard of one namespace that read every namespace, found before the card.

A dashboard is one of a namespace when a new one says so (`about.kind` "namespace"), or when every query of the one being
changed holds its reads to the same namespace. A query of a metric that describes that namespace (the store is asked for
its labels and their values) then needs a condition on that label. A metric with no such label (a node's), or whose
label does not hold the namespace (an exporter's own), needs none; a read that did not answer blocks nothing. A condition
that names every namespace (=~".+") is a condition: it says the panel compares them.
"""
from __future__ import annotations

import re
from typing import Any, Awaitable, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai import plain_names
from app.services.ai.dashboard_signals import metric_names_of

# At most this many metrics of one check have their labels read.
MAX_METRIC_READS = 8
MAX_LABELS_TRIED = 2
_POSITIVE = ("=", "=~", ":", ":=", ":~")
_MATCHING = re.compile(r"\bon\s*\(([^)]*)\)", re.I)


def _is_namespace(label: str) -> bool:
    return "namespace" in label.lower()


def conditions(expr: str, logsql: bool = False) -> List[Tuple[str, str]]:
    """(label, value) of each condition of a query that holds a namespace label to a value."""
    tokens = (plans._LOGSQL_TOKEN if logsql else plans._TOKEN).findall(expr)
    out = []
    for n in range(2, len(tokens)):
        label, value = tokens[n - 2].strip("\"'`"), tokens[n]
        if tokens[n - 1] in _POSITIVE and _is_namespace(label) and len(value) > 2 and (logsql or value[0] in "\"'`"):
            out.append((label, value.strip("\"'`")))
    return out


def selectors(expr: str) -> List[Tuple[str, bool]]:
    """(metric, whether its own selector holds a namespace condition) of each metric a PromQL query reads."""
    names = set(metric_names_of(expr))
    tokens = plans._TOKEN.findall(expr)
    out, depth = [], 0
    for n, token in enumerate(tokens):
        depth += (token == "{") - (token == "}")
        if depth or token not in names or tokens[n + 1:n + 2] == ["("]:
            continue
        inside = ""
        if tokens[n + 1:n + 2] == ["{"]:
            end = next((i for i in range(n + 2, len(tokens)) if tokens[i] == "}"), len(tokens))
            inside = " ".join(tokens[n + 1:end + 1])
        out.append((token, bool(conditions(inside))))
    return out


def _open(expr: str) -> List[str]:
    """The metrics a query reads with no namespace condition and nothing else tying them to one: a query that holds one
    selector and matches the others to it on a namespace label holds them too."""
    found = selectors(expr)
    if any(held for _, held in found) and any(_is_namespace(label) for on in _MATCHING.findall(expr) for label in on.split(",")):
        return []
    return list(dict.fromkeys(metric for metric, held in found if not held))


def _named(value: str, values: Dict[str, Any]) -> List[str]:
    """The namespaces a condition's value names, a variable read as what is chosen; none for a pattern."""
    ref = plans._REF.fullmatch(value)
    if ref:
        chosen = values.get(ref["a"] or ref["b"] or ref["c"])
        if chosen is None or chosen.regex or not chosen.known:
            return []
        value = chosen.text
    return [v for v in value.split("|") if v and re.fullmatch(r"[A-Za-z0-9_.\-]+", v) and ".*" not in v and ".+" not in v]


def _queries(doc: Any) -> Iterable[Tuple[str, str, str, str]]:
    """(panel, refId, store, expr) of each query a panel shows, the expression whole."""
    for pid, panel in plans.panels_of(doc).items():
        for q in panel.get("queries") if isinstance(panel.get("queries"), list) else []:
            if isinstance(q, dict) and not q.get("hide") and str(q.get("expr") or "").strip():
                yield pid, str(q.get("refId") or ""), str(q.get("store") or "prometheus"), str(q["expr"])


def one_namespace(doc: Any, values: Dict[str, Any]) -> Set[str]:
    """The namespace every query of a dashboard is held to, when all are held and name one; else none."""
    named: Set[str] = set()
    for _, _, store, expr in _queries(doc):
        found = conditions(expr, store == "victorialogs")
        if not found:
            return set()
        for _, value in found:
            of = _named(value, values)
            if not of:
                return set()
            named.update(of)
    return named if len(named) == 1 else set()


def of_board(doc: Any, about: str, before: Any, values: Dict[str, Any]) -> Optional[Set[str]]:
    """The namespaces the dashboard is of (empty: it is of a namespace that none of its queries names), or None when it
    is not one of a namespace. about: the model's about.kind, "" when it gave none; before: the dashboard being changed."""
    if about and about not in ("namespace", "other"):
        return None
    if about == "namespace":
        return {n for _, _, store, expr in _queries(doc) for _, value in conditions(expr, store == "victorialogs")
                for n in _named(value, values)}
    if before is None:
        return None
    return one_namespace(before, plans.values_of(before)) or None


async def _label_of(read, metric: str, params: Dict[str, str], named: Set[str]) -> str:
    """The namespace label by which this metric describes the dashboard's namespaces; "" when none, or not known. With no
    namespace to look for, a label of two values or more is one that tells namespaces apart."""
    names = (await read({**params, "selector": metric})).get("names")
    labels = [n for n in names or [] if isinstance(n, str) and _is_namespace(n) and re.fullmatch(r"[A-Za-z_]\w*", n)]
    for label in sorted(labels, key=lambda n: (n != "namespace", n))[:MAX_LABELS_TRIED]:
        values = (await read({**params, "selector": metric, "label": label})).get("values")
        if isinstance(values, list) and (named & set(values) if named else len(values) >= 2):
            return label
    return ""


async def problems(read: Callable[[Dict[str, str]], Awaitable[Dict[str, Any]]], doc: Any, pids: Set[str], named: Set[str], *,
                   cluster: str, since: str, other_stores: Dict[str, Sequence[str]]) -> Dict[str, str]:
    """{panel: what is wrong} for the panels of `pids`. read: the metric store's labels route, {} when it does not answer; other_stores: the label
    names read of the log and trace stores, by store (none read: nothing is asked of their queries)."""
    out: Dict[str, str] = {}
    held: Dict[Tuple[str, str], str] = {}
    shown = plain_names.plain(plain_names.NAMESPACE, sorted(named))[0]
    one = shown[0] if len(named) == 1 and shown else "<the namespace>"
    sources = {(pid, str(q.get("refId") or "")): str(q.get("source") or "") for pid, panel in plans.panels_of(doc).items()
               for q in panel.get("queries") or [] if isinstance(q, dict)}
    for pid, ref, store, expr in _queries(doc):
        if pid not in pids or pid in out:
            continue
        label = metric = ""
        if store == "prometheus":
            for metric in _open(expr):
                key = (metric, sources.get((pid, ref), ""))
                if key not in held:
                    if len(held) >= MAX_METRIC_READS:
                        continue
                    params = {"cluster": cluster, "since": since, **plans.source_params(key[1])}
                    held[key] = await _label_of(read, metric, params, named)
                if label := held[key]:
                    break
        elif not conditions(expr, store == "victorialogs"):
            label = next((n for n in other_stores.get(store) or () if _is_namespace(n) and plain_names.shaped(plain_names.NAME, n)), "")
            metric = f"the {store} store" if label else ""
        if label:
            out[pid] = (f"reads every namespace in a dashboard of one: {metric} has the label {label} and query {ref} has no "
                        f'condition on it. Add {label}="{one}"; a panel meant to compare namespaces says {label}=~".+"')
    return out
