"""The panels of a dashboard of one namespace that read every namespace, found before the card.

A dashboard is one of a namespace when a new one says so (`about.kind` "namespace") and some query of it names one, or when
every query of the one being changed holds its reads to the same namespace. One about a node or a cluster is not one of a
namespace. A query of a metric that describes that namespace (the store is asked for
the labels and values of the series the query's own conditions leave) then needs a condition on that label. A metric with no such label (a node's), or whose
label does not hold the namespace (an exporter's own), needs none; a read that did not answer blocks nothing. A condition
that names every namespace (=~".+") is a condition: it says the panel compares them, and the card notes the panel. A log or trace query is asked only
for a label that another query of this dashboard on the same store holds to a namespace.
"""
from __future__ import annotations

import asyncio
import re
from typing import Any, Awaitable, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from app.services.ai import dashboard_plan as plans
from app.services.ai import dashboard_zero
from app.services.ai import plain_names
from app.services.ai.dashboard_signals import metric_names_of

# At most this many selectors of one check have their labels read.
MAX_METRIC_READS = 8
MAX_LABELS_TRIED = 2
# The label reads of one check get this long together; what has not answered by then blocks nothing.
SECONDS = 8.0
_POSITIVE = ("=", "=~", ":", ":=", ":~")
_NEGATIONS = ("!", "-", "not")
_MATCHING = re.compile(r"\bon\s*\(([^)]*)\)", re.I)
# the same with the set operator before it that does not narrow what its left side reads
_JOINED = re.compile(r"(?:\b(unless|or)\s+)?\bon\s*\(([^)]*)\)", re.I)
# Two names with no character in common: a pattern written for some namespaces does not match both.
_ANY_NAMES = ("q7xk", "0vj2")


def _is_namespace(label: str) -> bool:
    return "namespace" in label.lower()


def _held(expr: str, logsql: bool = False, filters: bool = False) -> List[Tuple[str, str, str]]:
    """(label, operator, value) of each condition of a query that holds a namespace label to a value. A negated LogsQL
    filter (-field:x, !field:x, NOT field:x) holds it to none. filters: also read LogsQL's field:~"…", which the tokens
    split in two."""
    tokens = (plans._LOGSQL_TOKEN if logsql else plans._TOKEN).findall(expr)
    if logsql and filters:
        tokens = "\x00".join(tokens).replace("\x00:\x00~\x00", "\x00:~\x00").split("\x00")
    out = []
    left_out = _in_negated_groups(tokens) if logsql else set()
    for n in range(2, len(tokens)):
        label, value = tokens[n - 2].strip("\"'`"), tokens[n]
        if logsql and (n - 2 in left_out or label.startswith("-") or n > 2 and tokens[n - 3].lower() in _NEGATIONS):
            continue
        if tokens[n - 1] in _POSITIVE and _is_namespace(label) and len(value) > 2 and (logsql or value[0] in "\"'`"):
            out.append((label, tokens[n - 1], value.strip("\"'`")))
        elif logsql and _is_namespace(label) and (several := _listed(tokens, n - 1)):
            inside = tokens[:n - 2].count("{") > tokens[:n - 2].count("}")  # a stream selector writes = and =~
            op = ("=", "=~") if inside else (":=", ":~")
            out.append((label, op[len(several) > 1], "|".join(several)))
    return out


def _in_negated_groups(tokens: List[str]) -> Set[int]:
    """The places of the tokens of a LogsQL query that stand in a `(…)` group or a `{…}` stream filter left out, `!(…)`,
    `-{…}`, `NOT _stream:{…}`; one left out inside another is kept again."""
    groups: List[bool] = []
    out: Set[int] = set()
    for n, token in enumerate(tokens):
        if token in ("(", "{"):
            groups.append(_negated_before(tokens, n))
        elif token in (")", "}") and groups:
            groups.pop()
        elif sum(groups) % 2:
            out.add(n)
    return out


def _negated_before(tokens: List[str], at: int) -> bool:
    """Whether the group that opens at `at` is left out; `_stream:` may stand between the negation and its `{`."""
    n = at - 1
    if tokens[at] == "{" and n > 0 and tokens[n] == ":" and tokens[n - 1].lstrip("-") == "_stream":
        if tokens[n - 1].startswith("-"):
            return True
        n -= 2
    return n >= 0 and tokens[n].lower() in _NEGATIONS


def _listed(tokens: List[str], at: int) -> List[str]:
    """The values of a LogsQL `in("a", "b")` or `:("a" OR "b")` whose word `in` or `:` stands at `at`; none for any other
    form."""
    if tokens[at] == ":" and tokens[at + 1:at + 2] == ["in"]:
        at += 1
    between = "," if tokens[at] == "in" else "or" if tokens[at] == ":" else ""
    end = tokens.index(")", at) if ")" in tokens[at:] else 0
    if not between or tokens[at + 1:at + 2] != ["("] or not end:
        return []
    values, joins = tokens[at + 2:end:2], tokens[at + 3:end:2]
    values = [v.strip("\"'`") for v in values]
    if any(j.lower() != between for j in joins) or not all(re.fullmatch(r"[$A-Za-z0-9_.\-]+", v) and v[0] not in "-" for v in values):
        return []
    return values


def conditions(expr: str, logsql: bool = False) -> List[Tuple[str, str]]:
    """(label, value) of each of them."""
    return [(label, value) for label, _, value in _held(expr, logsql)]


def selectors(expr: str) -> List[Tuple[str, bool, str]]:
    """(metric, whether its own selector holds a namespace condition, the selector the store is asked about) of each metric
    a PromQL query reads."""
    names = set(metric_names_of(expr))
    places = list(plans._TOKEN.finditer(expr))
    tokens = [m.group() for m in places]
    out, depth = [], 0
    for n, token in enumerate(tokens):
        depth += (token == "{") - (token == "}")
        if depth or token not in names or tokens[n + 1:n + 2] == ["("]:
            continue
        inside, asked = "", token
        if tokens[n + 1:n + 2] == ["{"]:
            end = next((i for i in range(n + 2, len(tokens)) if tokens[i] == "}"), len(tokens))
            inside = " ".join(tokens[n + 1:end + 1])
            asked = token + _asked_with(expr, places[n + 2:end])
        out.append((token, bool(conditions(inside)), asked))
    return out


def _asked_with(expr: str, inside: List[re.Match]) -> str:
    """The `{…}` of a selector as the store can be asked it: its conditions without those on a variable, which the store
    would read as the words written; "" when none is left."""
    matchers: List[List[re.Match]] = [[]]
    for place in inside:
        if place.group() == ",":
            matchers.append([])
        else:
            matchers[-1].append(place)
    written = [expr[m[0].start():m[-1].end()] for m in matchers if m]
    kept = [text for text in written if not plans._REF.search(text)]
    if len(kept) == len(written) and kept:  # nothing left out: as written
        return "{" + expr[inside[0].start():inside[-1].end()] + "}"
    return "{" + ",".join(kept) + "}" if kept else ""


def _reads(expr: str) -> List[Tuple[str, str]]:
    """(metric, selector) of each metric a query reads with no namespace condition and nothing else tying it to one: a
    query that holds one selector and matches the others to it on a namespace label holds them too."""
    found = selectors(expr)
    if any(held for _, held, _ in found) and any(_is_namespace(label) for on in _MATCHING.findall(expr) for label in on.split(",")):
        return []
    return list(dict.fromkeys((metric, asked) for metric, held, asked in found if not held))


def _open(expr: str) -> List[str]:
    """The metrics of those reads."""
    return list(dict.fromkeys(metric for metric, _ in _reads(expr)))


def _named(value: str, values: Dict[str, Any]) -> List[str]:
    """The namespaces a condition's value names, a variable read as what is chosen; none for a pattern."""
    ref = plans._REF.fullmatch(value)
    if ref:
        chosen = values.get(ref["a"] or ref["b"] or ref["c"])
        if chosen is None or chosen.regex or not chosen.known:
            return []
        value = chosen.text
    return [v for v in value.split("|") if v and re.fullmatch(r"[A-Za-z0-9_.\-]+", v) and ".*" not in v and ".+" not in v]


def _takes_every_name(op: str, value: str, values: Dict[str, Any]) -> bool:
    """Whether a condition is a pattern that any namespace's name matches, a variable read as what is chosen."""
    if op not in ("=~", ":~"):
        return False
    refs = list(plans._REF.finditer(value))
    chosen = {m[0]: values.get(m["a"] or m["b"] or m["c"]) for m in refs}
    if any(v is None or not v.known for v in chosen.values()):
        return False
    try:
        pattern = re.compile(plans._REF.sub(lambda m: chosen[m[0]].text, value))
    except re.error:
        return False
    matches = pattern.search if op == ":~" else pattern.fullmatch
    return all(matches(name) for name in _ANY_NAMES)


def _queries(doc: Any) -> Iterable[Tuple[str, str, str, str]]:
    """(panel, refId, store, expr) of each query a panel shows, the expression whole. A panel of one trace asks for it by
    its id, which no namespace condition goes with, and is left out."""
    for pid, panel in plans.panels_of(doc).items():
        if panel.get("kind") == "traces":
            continue
        for q in panel.get("queries") if isinstance(panel.get("queries"), list) else []:
            if isinstance(q, dict) and not q.get("hide") and str(q.get("expr") or "").strip():
                yield pid, str(q.get("refId") or ""), str(q.get("store") or "prometheus"), str(q["expr"])


def every_name(doc: Any, pids: Set[str], values: Dict[str, Any]) -> Set[str]:
    """The panels of `pids` with a selector whose namespace conditions all take every name. Each brace group is read on
    its own, a LogsQL query, or one with no namespace condition in braces, as one; a group matched on a namespace label
    to one that names some holds to those, but not through `or`, nor through `unless` to the right of one that takes
    every name."""
    out: Set[str] = set()
    for pid, _, store, expr in _queries(doc):
        if pid not in pids:
            continue
        logsql = store == "victorialogs"
        parts = [expr] if logsql else [expr[a:b] for a, b in dashboard_zero._selectors(expr)]
        if not any(_held(part, logsql, filters=True) for part in parts):
            parts = [expr]
        every = [all(_takes_every_name(op, value, values) for _, op, value in found)
                 for part in parts if (found := _held(part, logsql, filters=True))]
        tied = not all(every) and any(
            _is_namespace(label) for how, on in _JOINED.findall(expr)
            if how.lower() != "or" and not (how.lower() == "unless" and every[0])
            for label in on.split(","))
        if any(every) and not tied:
            out.add(pid)
    return out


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
    """The namespaces the dashboard is of, or None when it is not one of a namespace or none of its queries names one.
    about: the model's about.kind, "" when it gave none; before: the dashboard being changed. A board of a node or a cluster
    is not one of a namespace."""
    if about == "namespace":
        return {n for _, _, store, expr in _queries(doc) for _, value in conditions(expr, store == "victorialogs")
                for n in _named(value, values)} or None
    if about not in ("", "other", "workload", "service") or before is None:
        return None
    return one_namespace(before, plans.values_of(before)) or None


async def _label_of(read, selector: str, params: Dict[str, str], named: Set[str]) -> str:
    """The namespace label by which the series of this selector describe the dashboard's namespaces; "" when none, or not known."""
    names = (await read({**params, "selector": selector})).get("names")
    labels = [n for n in names or [] if isinstance(n, str) and _is_namespace(n) and plain_names.shaped(plain_names.NAME, n)]
    # where a metric has both, exported_namespace is the thing described and namespace whoever reports it
    for label in sorted(labels, key=lambda n: (n != "exported_namespace", n != "namespace", n))[:MAX_LABELS_TRIED]:
        values = (await read({**params, "selector": selector, "label": label})).get("values")
        if isinstance(values, list) and named & set(values):
            return label
    return ""


def _writable(value: str, named: Set[str]) -> bool:
    """Whether a condition's value another query wrote can be given as what to write: a variable, or the board's
    namespaces."""
    if plans._REF.fullmatch(value):
        return True
    parts = value.split("|")
    return all(p in named for p in parts) and len(plain_names.plain(plain_names.NAMESPACE, parts)[0]) == len(parts)


def _said(label: str, op: str, value: str) -> str:
    """A log query's condition as it is written. `:~` matches a part of a value (shop|billing also reads shop-dev), so
    names are said as the list that reads them alone."""
    if op == ":~" and not plans._REF.fullmatch(value):
        return f'{label}:in({",".join(f'"{v}"' for v in value.split("|"))})'
    return f'{label}{op}"{value}"'


async def problems(read: Callable[[Dict[str, str]], Awaitable[Dict[str, Any]]], doc: Any, pids: Set[str], named: Set[str], *,
                   values: Dict[str, Any], cluster: str, since: str, shown: Set[str]) -> Dict[str, str]:
    """{panel: what is wrong} for the panels of `pids`, every query and metric of it that lacks the condition in one
    message. read: the metric store's labels route, {} when it does not answer; shown: the panels whose queries the model
    did not write, so the message gives them."""
    sources = {(pid, str(q.get("refId") or "")): str(q.get("source") or "") for pid, panel in plans.panels_of(doc).items()
               for q in panel.get("queries") or [] if isinstance(q, dict)}
    queries = list(_queries(doc))
    # the condition the dashboard's other queries write, a variable before a name: what a query without one is told
    written: Dict[Any, List[Tuple[str, str, str]]] = {}
    for pid, ref, store, expr in queries:
        key = "prometheus" if store == "prometheus" else (store, sources.get((pid, ref), ""))
        written.setdefault(key, []).extend(c for c in _held(expr, store == "victorialogs")
                                           if set(_named(c[2], values)) & named and _writable(c[2], named)
                                           and plain_names.shaped(plain_names.NAME, c[0]))
    for found in written.values():
        found.sort(key=lambda c: not plans._REF.fullmatch(c[2]))
    one = next(iter(named)) if len(named) == 1 and plain_names.plain(plain_names.NAMESPACE, sorted(named))[0] else "<the namespace>"

    metrics: Dict[Tuple[str, str], str] = {}
    for pid, ref, store, expr in queries:
        if pid in pids and store == "prometheus":
            for metric, asked in _reads(expr):
                metrics.setdefault((asked, sources.get((pid, ref), "")), metric)
    # past the cap: each metric once before any a second time, and of those the reads with no condition of their own
    order = sorted(metrics, key=lambda read_: "{" in read_[0])
    firsts: Dict[Tuple[str, str], Tuple[str, str]] = {}
    for asked, source in order:
        firsts.setdefault((metrics[asked, source], source), (asked, source))
    once = set(firsts.values())
    wanted = sorted(order, key=lambda read_: read_ not in once)[:MAX_METRIC_READS]
    labels = await asyncio.gather(*[_label_of(read, asked, {"cluster": cluster, "since": since, **plans.source_params(source)}, named)
                                    for asked, source in wanted])
    held = dict(zip(wanted, labels))
    found_of: Dict[Tuple[str, str], str] = {}
    for asked, source in wanted:
        if held[asked, source]:
            found_of.setdefault((metrics[asked, source], source), held[asked, source])
    # one past the cap has the label found for its metric, as when a metric was asked about once
    for asked, source in metrics:
        held.setdefault((asked, source), found_of.get((metrics[asked, source], source), ""))

    lacking: Dict[str, List[str]] = {}
    for pid, ref, store, expr in queries:
        if pid not in pids:
            continue
        source = sources.get((pid, ref), "")
        add: List[str] = []
        if store == "prometheus":
            other = next(iter(written.get("prometheus") or ()), None)
            told: Set[str] = set()
            for metric, asked in _reads(expr):
                if metric not in told and (label := held.get((asked, source))):
                    told.add(metric)
                    written_as = label if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", label) else f'"{label}"'
                    condition = f'{written_as}{other[1]}"{other[2]}"' if other else f'{written_as}="{one}"'
                    add.append(f"{metric} add {condition}")
        elif not conditions(expr, store == "victorialogs"):
            if other := next(iter(written.get((store, source)) or ()), None):
                add.append(f"add {_said(*other)}")
        if add:
            text = f"query {ref}: {', '.join(add)}"
            lacking.setdefault(pid, []).append(f"{text} (the query: {expr})" if pid in shown else text)
    return {pid: (f"reads every namespace in a dashboard of one. No condition in {'; '.join(found)}. A part that means to read "
                  'the whole cluster (a share of it, a comparison) says =~".+" on that label instead')
            for pid, found in lacking.items()}
