"""What the query help holds to the cluster by code, not to the model's answer alone.

A namespace: the screen sends the names the person can see (the model is told only those the person's own words hold). A query that names one that is not
among them, by equality or by a pattern of plain names, is not put in the box: the person is told, and picks a name or
keeps the query as written. A name the query in the box already had goes in and is told of instead: one that is not in
the list and that the person's words do not name, or one kept while the words name another listed name.
Another kind of data: the screen sends which other kinds of store can be asked; when the model says the person is after
one of those, the screen points there. A query the model gives all the same is put in."""
from __future__ import annotations

import difflib
import re
from bisect import bisect_left
from typing import Any, Dict, List, Optional, Set, Tuple

KINDS = ("metrics", "logs", "traces")
_KIND_OF = {"prometheus": "metrics", "loki": "logs", "victorialogs": "logs", "tempo": "traces"}
# the tasks that are told of the stores and of how to write a namespace; every task's set_query is checked
TASKS = ("write_query", "fix_query")
NOT_LISTED = "namespace_not_listed"
# the label names a metric store names a namespace by (the coverage map reads the same five: coverage/classify.ts)
METRIC_LABELS = ("namespace", "kubernetes_namespace", "k8s_namespace_name", "exported_namespace", "destination_workload_namespace")
MAX_CHOICES = 5
_SIMILAR = 0.6

# a quoted string of any of the query languages
_STRING = r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|`[^`]*`'
_QUOTE = re.compile("[\"'`]")
# the same as far as it can be read: its group holds the closing quote, or nothing when it has none
_READ = re.compile(r'"(?:[^"\\]|\\.)*("?)|\'(?:[^\'\\]|\\.)*(\'?)|`[^`]*(`?)')
# a string (one that does not end keeps the rest), or a comment
_COMMENT = re.compile(r'''("(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|`[^`]*`?)|#[^\n]*''')


def blank_comments(expr: str) -> str:
    """A PromQL, LogQL or LogsQL query with every `#` comment written as spaces, so what is left stands where it stood."""
    return _COMMENT.sub(lambda m: m.group(1) or " " * len(m.group()), expr)


def _string_end(expr: str, at: int) -> int:
    """Where the string that starts at `at` ends, past its closing quote; 0 when none starts there or it has no end."""
    read = _READ.match(expr, at)
    return read.end() if read and read.group(read.lastindex) else 0


def strings_of(expr: str, quote: re.Pattern = _QUOTE, read_from: re.Pattern = _READ) -> List[Tuple[int, int]]:
    """(start, end) of each string of a query, first to last. A quote that opens none is passed over alone, and what comes
    after it is read as if it were not there. `quote` finds the quotes that count, `read_from` reads as _READ does."""
    out: List[Tuple[int, int]] = []
    # up to where a quote of each kind is known to open none: one was read that far without its end
    open_to: Dict[str, int] = {}
    at = 0
    while found := quote.search(expr, at):
        start, kind = found.start(), found.group()
        at = start + 1
        if start < open_to.get(kind, 0):
            continue
        read = read_from.match(expr, start)
        if read.group(read.lastindex):
            at = read.end()
            out.append((start, at))
        else:
            open_to[kind] = read.end()
    return out


def inside(at: int, spans: List[Tuple[int, int]]) -> bool:
    """Whether a place is in one of the spans, past its start. The spans stand first to last and do not overlap."""
    n = bisect_left(spans, (at,))
    return n > 0 and at < spans[n - 1][1]


def replaced(expr: str, spans: List[Tuple[int, int]], by: Optional[str] = None) -> str:
    """The query with `by` in place of each of the spans; without it, "_" in place of each of their characters."""
    out, at = [], 0
    for start, end in spans:
        out += [expr[at:start], "_" * (end - start) if by is None else by]
        at = end
    return "".join([*out, expr[at:]])


def sub_closed(pattern: re.Pattern, by: str, text: str, end: str) -> str:
    """pattern.sub(by, text) for a pattern whose every match ends with the character `end`: there is none past the last."""
    cut = text.rfind(end) + 1
    return pattern.sub(by, text[:cut]) + text[cut:]


# what no namespace name holds: a variable or a template ($x, [[x]], {{.x}}, <x>), a wildcard, a call, a LogsQL negation
_NOT_A_NAME = re.compile(r"[$<>{}\[\]()*!/]")
# a regular expression that only lists plain names
_PLAIN_NAMES = re.compile(r"[A-Za-z0-9_-]+(?:\|[A-Za-z0-9_-]+)*")
_BARE = r'[^\s,(){}|"\'`]+'
# a value up to where it ends, whatever it is written in
_RUN = r"""[^"'`,}\s)]*"""
_ITEM = re.compile(rf"\s*(?:{_STRING}|{_BARE})\s*")

# the LogQL stages whose name="value" is a JSON path, a template or a label to take off, up to the next stage
_NO_MATCH_STAGE = re.compile(r"\|\s*(?:json|logfmt|label_format|drop|keep)\b[^|\[)]*")
# a LogsQL negation written before a filter
_NOT = re.compile(r"(?:^|[^\w.\-])not", re.IGNORECASE)


def _negated(before: str) -> bool:
    """Whether a LogsQL filter written after `before` is negated: by "!" or NOT before it, or before a group it is in."""
    def at(end: int) -> bool:
        while end and before[end - 1].isspace():
            end -= 1
        return before[end - 1:end] == "!" or _NOT.fullmatch(before[max(0, end - 4):end]) is not None

    groups: List[int] = []
    for i, c in enumerate(before):
        if c == "(":
            groups.append(i)
        elif c == ")" and groups:
            groups.pop()
    return at(len(before)) or any(map(at, groups))

Span = Tuple[int, int, str]


def kinds_of(panel: Dict[str, Any]) -> List[str]:
    """The kinds of data the panel's queries read (expressions aside), in KINDS' order."""
    stores = [str(q.get("store") or "prometheus") for q in panel.get("queries") or []]
    read = {_KIND_OF.get(s, "") for s in stores if not s.startswith("__expr")}
    return [k for k in KINDS if k in read] or ["metrics"]


def rules(task: str, panel: Dict[str, Any], other_stores: Optional[List[str]], made_from: Optional[str] = None) -> str:
    """The lines the two query tasks are told beside their own words. `other_stores` None: what else can be asked here is
    not known, and nothing is said of it. `made_from` not None: the person is changing the query in the box ("" when the
    words it was written from are not known), so it is not left behind."""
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
        "A namespace the person names goes into the query exactly as they wrote it, with = unless their words ask to leave it out or to match a part of a name: "
        "the screen checks it against the cluster, so never say whether it exists."
    )
    if task == "write_query" and made_from is not None:
        words += (
            " The person is changing the query already there. Apply only what their words ask for and leave every other filter, "
            "grouping, function, range window and metric name exactly as it is written. When their words replace a value (another "
            "namespace, app or time), put the new value in place of the old one and do not add a second filter for the same label. "
            "If the words cannot be met without changing something they did not mention, change only that and name it in say."
        )
        if made_from:
            words += " Where the new words and the words the query was written from disagree, the new words win."
    elif task == "write_query":
        words += (
            " The person's words come before the query already there: unless they ask to change that query, write a new one "
            "and carry none of its filters or names over."
        )
    return words + "\n"


# the tasks told which of the person's words are namespaces: the query tasks, and the box's own task, which writes queries too
NAMED_TASKS = (*TASKS, "adjust")


_LABEL_SHAPE = re.compile(r"[A-Za-z_][\w.\-/]{0,127}")


def _namespace_label(store: str, log_label: str, labels: List[str]) -> str:
    """The label a new filter of a namespace takes in a store's language (`labels`: the names the lead store holds)."""
    if store == "tempo":
        # the screen names the attribute as resource.<name>; a log store's label, sent when a log query leads, is not one
        return log_label if log_label.startswith("resource.") and _LABEL_SHAPE.fullmatch(log_label) else "resource.k8s.namespace.name"
    if store in ("loki", "victorialogs"):
        # the screen's word goes into the prompt outside the data marks: only a label's shape does
        return log_label if _LABEL_SHAPE.fullmatch(log_label) else "namespace"
    return next((name for name in METRIC_LABELS if name in labels), "namespace")


def named_line(task: str, panel: Dict[str, Any], words: str, namespaces: Optional[List[str]], log_label: str, labels: List[str]) -> str:
    """Which of the person's words name a namespace here, said before a query is written. Nothing when none does, or when
    the list was not read; a name that is not in a cut list is not spoken of."""
    named = named_in(words, namespaces or [])[:MAX_CHOICES] if task in NAMED_TASKS else []
    if not named:
        return ""
    stores = list(dict.fromkeys(str(q.get("store") or "prometheus") for q in panel.get("queries") or []
                                if not str(q.get("store")).startswith("__expr"))) or ["prometheus"]
    held = {store: _namespace_label(store, log_label, labels if store == stores[0] else []) for store in stores}
    by = next(iter(held.values())) if len(set(held.values())) == 1 else ", ".join(f"{label} ({store})" for store, label in held.items())
    return (f"Namespaces in the person's words: <<<{', '.join(named)}>>>. Filter one meant as a namespace by {by}; "
            "another label only when they call it something else (an app, a service, a queue, a container).\n")


def _labels(store: str, log_label: str) -> List[str]:
    """The label names that hold a namespace in a store's language."""
    if store == "tempo":
        said = [log_label] if _LABEL_SHAPE.fullmatch(log_label) else []
        return ["resource.k8s.namespace.name", "k8s.namespace.name", ".k8s.namespace.name", *said]
    if store in ("loki", "victorialogs"):
        return [name for name in (log_label, "namespace") if name]
    return list(METRIC_LABELS)


def _value(store: str, expr: str, at: int) -> Optional[Tuple[int, int, int]]:
    """(start, end, after) of the one value written at `at`: a quoted string, or in LogsQL a bare word. None when there
    is none, or when it goes on as a prefix or a call."""
    after = _string_end(expr, at)
    if after:
        start, end = at + 1, after - 1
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
        out.append((start + 1, start + len(text) - 1) if _QUOTE.match(text) else (start, start + len(text)))
        at = item.end()
        if expr[at:at + 1] == ")":
            return out
        if expr[at:at + 1] != ",":
            return []
        at += 1


def _any_of(expr: str, at: int) -> List[Tuple[int, int]]:
    """The spans of the values of a LogsQL field:(a OR b) group that starts at `at`; none for anything else in it."""
    out: List[Tuple[int, int]] = []
    # each may be written as an exact one: (=a OR ="b")
    item = re.compile(rf"\s*(?:=\s*)?(?P<value>{_STRING}|{_BARE})\s*")
    while True:
        found = item.match(expr, at)
        if not found:
            return []
        text, start = found["value"], found.start("value")
        out.append((start + 1, start + len(text) - 1) if _QUOTE.match(text) else (start, start + len(text)))
        at = found.end()
        if expr[at:at + 1] == ")":
            return out
        either = re.compile(r"or(?=[\s\"'`])", re.IGNORECASE).match(expr, at)
        if not either:
            return []
        at = either.end()


def namespace_values(store: str, expr: str, log_label: str = "") -> List[Span]:
    """(start, end, value) of each namespace a query asks for: by equality, by a LogsQL list, or by a PromQL, LogQL or
    TraceQL pattern that only lists plain names. Another pattern, a negation, a prefix, a variable, anything inside
    another string and a LogQL json, logfmt, label_format, drop or keep stage are left alone."""
    if store != "tempo":
        expr = blank_comments(expr)
    labels = sorted(set(_labels(store, log_label)), key=len, reverse=True)
    name = "|".join(re.escape(n) for n in labels)
    # LogsQL also writes field:value (a phrase) and field:=value, with or without quotes
    op = r"(:=|=(?![~=])|:(?!=|~))" if store == "victorialogs" else r"(=~|=(?![~=]))" if store in ("prometheus", "loki") else r"(=~|=(?![~=]))"
    matcher = re.compile(rf'(?<![\w.$\-])(["\']?)(?:{name})\1\s*{op}\s*')
    strings = strings_of(expr)
    # strings blanked, so a "|" inside one ends no stage
    bare = replaced(expr, strings)
    skipped = [m.span() for m in _NO_MATCH_STAGE.finditer(bare)] if store == "loki" else []
    out: List[Span] = []

    def take(start: int, end: int) -> None:
        value = expr[start:end]
        if value and not _NOT_A_NAME.search(value):
            out.append((start, end, value))

    if store == "victorialogs":
        # a stream filter writes a list without ":" — {name in ("a","b")}
        for m in re.finditer(rf'(?<![\w.$\-])(["\']?)(?:{name})\1\s+in\s*\(', expr):
            if not (inside(m.start(), strings) or _negated(bare[:m.start()])):
                for start, end in _in_list(expr, m.end()):
                    take(start, end)

    for m in matcher.finditer(expr):
        if inside(m.start(), strings) or inside(m.start(), skipped):
            continue
        if store == "victorialogs" and _negated(bare[:m.start()]):
            continue
        listed = re.compile(r"in\s*\(").match(expr, m.end()) if store == "victorialogs" else None
        if listed:
            for start, end in _in_list(expr, listed.end()):
                take(start, end)
            continue
        if store == "victorialogs" and expr[m.end():m.end() + 1] == "(":
            for start, end in _any_of(expr, m.end() + 1):
                take(start, end)
            continue
        found = _value(store, expr, m.end())
        if not found:
            continue
        start, end, _ = found
        # Istio's word for a peer it does not know
        if expr[start:end] == "unknown" and m.group().lstrip("\"'").startswith("destination_workload_namespace"):
            continue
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


def word_in(text: str, name: str) -> bool:
    """Whether the text holds the name as a whole word: not as a part of a longer one, joined by "-", "_" or a "." that
    letters follow or come before (a full stop ends a word)."""
    low, word = text.lower(), re.escape(name.lower())
    return name.lower() in low and re.search(rf"(?<![a-z0-9_-])(?<![a-z0-9]\.){word}(?![a-z0-9_-]|\.[a-z0-9])", low) is not None


def elsewhere(store: str, expr: str, named: List[str], log_label: str, labels: List[str]) -> List[Dict[str, str]]:
    """The filters of a query that give a named namespace to another label, each with the query that gives it to the
    namespace label instead. For the screen to offer when the query returned nothing: an app may have the same name."""
    text = expr if store == "tempo" else blank_comments(expr)
    strings = strings_of(text)
    bare = replaced(text, strings)
    skipped = [m.span() for m in _NO_MATCH_STAGE.finditer(bare)] if store == "loki" else []
    op = r"(?::=|=~|=|:)" if store == "victorialogs" else r"(?:=~|=(?![~=]))"
    matcher = re.compile(rf'(?<![\w.$\-/])(?P<label>\.?[A-Za-z_][\w.\-/]*)\s*{op}\s*"(?P<value>[^"\\]*)"')
    theirs = {value for *_, value in namespace_values(store, expr, log_label)}
    found = []
    for m in matcher.finditer(text):
        label, name = m["label"], m["value"]
        if name not in named or label.startswith("__") or "namespace" in label or label in _labels(store, log_label):
            continue
        if inside(m.start(), strings) or inside(m.start(), skipped):
            continue
        # the query reads another namespace already: the two filters could not both hold
        if (store == "victorialogs" and _negated(bare[:m.start()])) or theirs - {name}:
            continue
        found.append(m)
    if not found:
        return []
    label, name = found[0]["label"], found[0]["value"]
    # given to two labels: rewriting one would leave the other asking for it
    if len({m["label"] for m in found if m["value"] == name}) > 1:
        return []
    to, rewritten = _namespace_label(store, log_label, labels), expr
    # every place that asks for it, a ratio's divisor among them
    for m in reversed([m for m in found if (m["label"], m["value"]) == (label, name)]):
        rewritten = rewritten[:m.start("label")] + to + rewritten[m.end("label"):]
    # one written another way (a pattern, other quotes) would be left behind: a half-changed query is not offered
    left = rf"""(?<![\w.$\-/]){re.escape(label)}["']?\s*(?::=|!=|!~|=~|=|:)\s*["'`]?"""
    asks = re.compile(rf"{left}{_RUN}(?<![\w\-]){re.escape(name)}(?![\w\-])")
    text, read = rewritten if store == "tempo" else blank_comments(rewritten), 0
    for m in re.finditer(left, text):
        # one inside a value just read has nothing after it that was not read with it
        if m.end() > read:
            if asks.match(text, m.start()):
                return []
            read = re.compile(_RUN).match(text, m.end()).end()
    return [{"name": name, "label": label, "was": expr, "expr": rewritten}]


def _used(expr: str, name: str, found: List[Span]) -> bool:
    """Whether a query holds the name somewhere other than in the namespaces it reads (`found`): as a whole word, or as the
    start of longer ones ("web-.*")."""
    for start, end, _ in found:
        expr = expr[:start] + " " * (end - start) + expr[end:]
    return word_in(expr, name) or re.search(rf"(?<![a-z0-9_-]){re.escape(name.lower())}-", expr.lower()) is not None


def named_in(words: str, listed: List[str]) -> List[str]:
    """The listed names the words hold as whole words."""
    return [n for n in listed if word_in(words, n)]


def _swapped(expr: str, found: List[Span], old: str, new: str) -> str:
    for start, end, value in reversed(found):
        if value == old:
            expr = expr[:start] + new + expr[end:]
    return expr


def _choices(expr: str, found: List[Span], names: List[str], offered: List[str]) -> List[Dict[str, str]]:
    # a name is swapped for another only when one is in question
    return [{"name": other, "expr": _swapped(expr, found, names[0], other)} for other in offered] if len(names) == 1 else []


def check(answer: Dict[str, Any], raw: Optional[Dict[str, Any]], *, task: str, panel: Dict[str, Any], other_stores: Optional[List[str]],
          namespaces: Optional[List[str]], truncated: bool, log_label: str, words: str = "",
          labels: Optional[List[str]] = None) -> Tuple[Dict[str, Any], List[str]]:
    """(the answer as the screen gets it, why each query held back was). `namespaces` None: the list was not read, and
    nothing is said of a name. `words`: what the person wrote or chose.

    `namespace_held`: queries taken out of the actions. `namespace_kept`: queries left in the actions that read a name the
    box had already, for the person to be told."""
    if answer.get("invalid"):
        return answer, []
    wanted = (raw or {}).get("store")
    queries = [a for a in answer["actions"] if a["id"] == "set_query"]
    if task in TASKS and wanted in KINDS and wanted in (other_stores or []) and wanted not in kinds_of(panel):
        # with a query given all the same, the query goes in and the kind is only pointed to
        answer = {**answer, "store": wanted} if queries else {**answer, "store": wanted, "ask": []}
    by_ref = {q.get("ref_id"): q for q in panel.get("queries") or []}
    if namespaces is None:
        # the names the queries read, which nothing here could check
        names = [v for a in queries for *_, v in namespace_values(str((by_ref.get(a["args"]["ref_id"]) or {}).get("store") or "prometheus"),
                                                                   a["args"]["expr"], log_label)]
        return ({**answer, "namespace_unchecked": list(dict.fromkeys(names))} if names else answer), []
    named = named_in(words, namespaces)
    held: List[Dict[str, Any]] = []
    told: List[Dict[str, Any]] = []
    unchecked: List[str] = []
    kept: List[Dict[str, Any]] = []
    other: List[Dict[str, str]] = []
    for action in answer["actions"]:
        if action["id"] != "set_query":
            kept.append(action)
            continue
        ref, expr = action["args"]["ref_id"], action["args"]["expr"]
        query = by_ref.get(ref) or {}
        store = str(query.get("store") or "prometheus")
        box = str(query.get("expr") or "")
        found = namespace_values(store, expr, log_label)
        values = list(dict.fromkeys(v for *_, v in found))
        before = {v for *_, v in namespace_values(store, box, log_label)}
        missing = [v for v in values if v not in namespaces]
        unseen: List[str] = []
        if not truncated:
            # not in the list, but the box had it and the words do not call for it
            unseen = [v for v in missing if v in before and not word_in(words, v)]
            missing = [v for v in missing if v not in unseen]
            if missing:
                others = [n for n in namespaces if n not in values]
                held.append({"ref_id": ref, "names": missing, "expr": expr, "choices": _choices(expr, found, missing, similar(missing[0], others))})
                continue
        kept.append(action)
        lead = next((str(q.get("store") or "prometheus") for q in panel.get("queries") or []), "prometheus")
        other += [{"ref_id": ref, **one} for one in elsewhere(store, expr, named, log_label, (labels or []) if store == lead else [])]
        # the query reads only names the box had, and the words name another: not one taken out, nor one used elsewhere
        others = []
        if task != "fix_query" and (len(queries) == 1 or expr.strip() != box.strip()) and values and set(values) <= before and not set(values) & set(named):
            others = [n for n in named if n not in before and not _used(expr, n, found)]
        if unseen or others:
            names = unseen or values
            offered = others[:MAX_CHOICES] or similar(names[0], [n for n in namespaces if n not in values])
            told.append({"ref_id": ref, "names": names, "named": others[:MAX_CHOICES], "unseen": bool(unseen),
                         "choices": _choices(expr, found, names, offered)})
        else:
            unchecked += [v for v in missing if v not in unchecked]
    answer = {**answer, "actions": kept}
    if other:
        answer["namespace_elsewhere"] = other
    if held:
        answer["namespace_held"] = held
    if told:
        answer["namespace_kept"] = told
    if unchecked:
        answer["namespace_unchecked"] = unchecked
    return answer, [NOT_LISTED] * len(held)
