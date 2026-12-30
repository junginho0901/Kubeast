"""What no rows of a log or trace query means: the query's level filters held against the levels the log store's labels
read gives for what it selects (`levels=only`), and a TraceQL query's resource conditions taken apart from the rest, so
that "no error line" keeps no dashboard from its card while a name or a level nothing writes still does."""
import json
import re
from typing import Any, Dict, List, Optional, Tuple

from app.services.ai import plain_names
from app.services.ai.masked_cut import clipped
from app.services.ai.screen_assist_scope import blank_comments, inside, replaced, strings_of

# The words of the two classes of a level (frontend utils/logLines/logLines.ts).
ERROR_LEVELS = ("error", "err", "fatal", "panic", "critical", "crit", "emerg", "alert")
WARN_LEVELS = ("warn", "warning")

_STRING = r'"(?:\\.|[^"\\])*"|`[^`]*`'
_QUOTE = re.compile('["`]')
_SINGLE = re.compile("'")
_MARK = re.compile('[{}"`]')
_TO_QUOTE = re.compile(r'(?:[^"\\]|\\[^"\n])*')
_LEVEL_NAME = re.compile(r"(?:^|[._])(?:level|severity|lvl|loglevel)(?:[._](?:name|text))?$", re.I)
# a name that is no filter's: it has no group; a NOT or a - at its end may still be the next filter's
_OTHER_NAME = r'|[A-Za-z_][\w.\-]*(?=\bNOT\s|-")|[A-Za-z_][\w.\-]*'
_MATCHER = re.compile(
    r'(?P<neg>(?:!|-|\bNOT\s+))?(?P<name>"[^"\\]+"|[A-Za-z_][\w.\-]*)\s*(?P<op>:=|:~|=~|!~|!=|=|:)\s*'
    r'(?P<value>' + _STRING + r'|in\([^)]*\)|[A-Za-z_][\w\-]*)' + _OTHER_NAME)
# a level filtered through a function or a group (severity:i(error), lvl:(error OR fatal)): its values are not read here
_UNREAD_LEVEL = re.compile(r'(?P<neg>(?:!|-|\bNOT\s+))?(?P<name>"[^"\\]+"|[A-Za-z_][\w.\-]*)\s*(?::=|:~|=~|=|:)\s*(?!in\()(?:[A-Za-z_]\w*)?\('
                           + _OTHER_NAME)
# what names no line: the parsers' and formats' own arguments, range and time filters, a metric query's offset
_NO_FILTER = re.compile(r"\|\s*(?:json|logfmt|regexp|pattern|unpack\w*|label_format|line_format)\b[^|\[)]*|\[[^\]]*\]|\b_time:\S+")
_UNWRAP = re.compile(r"\|\s*unwrap\b")
_COMPARED = re.compile(r"[<>]|==|!=|=~|!~|=|\|=|\|~")
# a stage that takes names out of the line: a level filtered after one is not a stored name
_PARSER = re.compile(r"\|\s*(?:json|logfmt|regexp|pattern|unpack\w*|extract\w*|label_format)\b")


# a stage that takes one named field out of a line (| json x="[\"a\"][\"b\"]", | logfmt x="key"), with its errors dropped
_TAKE = re.compile(r"\|\s*(?P<parser>json|logfmt)\s+(?P<label>[A-Za-z_]\w*)\s*=\s*(?P<path>" + _STRING + r")\s*"
                   r"(?:\|\s*drop\s+__error__(?:\s*,\s*__error_details__)?\s*)?")


def _unquoted(text: str) -> str:
    if text.startswith('"'):
        try:
            return str(json.loads(text))
        except ValueError:
            return text[1:-1]
    return text[1:-1] if text.startswith("`") else text


def _strings(expr: str) -> List[Tuple[int, int]]:
    """(start, end) of each string of a query; a single quote is a character like another."""
    return strings_of(expr, _QUOTE)


def _emptied(expr: str) -> str:
    return replaced(expr, _strings(expr), '""')


def _selectors(expr: str) -> List[Tuple[int, int]]:
    """(start, end) of each stream selector (or LogsQL stream filter): a brace up to the next one outside a string, when
    that one closes it. What is a string is read from the opening brace on."""
    marks = [m.start() for m in _MARK.finditer(expr)]
    # by mark, read from the last to the first: where a selector that is read as far as this mark ends (0: it does not)
    ends = [0] * (len(marks) + 1)
    # the next quote of each kind, and by double quote the one that closes what it opens
    quote = tick = None
    closed: Dict[int, Optional[int]] = {}
    for n in range(len(marks) - 1, -1, -1):
        at, mark = marks[n], expr[marks[n]]
        if mark == "}":
            ends[n] = at + 1
        elif mark == "`":
            ends[n] = 0 if tick is None else ends[tick + 1]
            tick = n
        elif mark == '"':
            read = _TO_QUOTE.match(expr, at + 1).end()
            closed[n] = None
            if quote is not None and read >= marks[quote] - 1:  # up to the next quote, or to the backslash before it
                closed[n] = quote if read == marks[quote] else closed[quote]
            ends[n] = 0 if closed[n] is None else ends[closed[n] + 1]
            quote = n
    out: List[Tuple[int, int]] = []
    for n, at in enumerate(marks):
        if expr[at] == "{" and ends[n + 1] and at >= (out[-1][1] if out else 0):
            out.append((at, ends[n + 1]))
    return out


def _unselected(expr: str) -> str:
    return replaced(expr, _selectors(expr), " ")


def _filters_left(expr: str) -> str:
    """The query without what names no line. Past the last "]" a "[" opens no range, and ends a stage's arguments as ")" does."""
    cut = expr.rfind("]") + 1
    return _NO_FILTER.sub(" ", expr[:cut] + expr[cut:].replace("[", ")"))


def _level_filters(expr: str) -> List[Tuple[str, str, List[str], bool]]:
    """(name, op, values, inside a stream selector) of each filter of expr that keeps lines of some level."""
    strings, selectors = _strings(expr), _selectors(expr)
    out = []
    # an "in(" past the last ")" has no list: "in" is a value like another
    cut = expr.rfind(")") + 1
    for m in _MATCHER.finditer(expr[:cut] + expr[cut:].replace("(", ",")):
        start = m.start("name")
        if m.group("neg") or m.group("op") in (None, "!=", "!~") or inside(start, strings):
            continue
        name, value = _unquoted(expr[slice(*m.span("name"))]), expr[slice(*m.span("value"))]
        if not _LEVEL_NAME.search(name):
            continue
        values = [_unquoted(v.strip()) for v in value[3:-1].split(",") if v.strip()] if value.startswith("in(") else [_unquoted(value)]
        out.append((name, m.group("op"), values, inside(start, selectors)))
    return out


def selectors_of(expr: str) -> str:
    """The brace groups of a query that stand outside its strings (a stream selector), read one character after another:
    the {2} of a regular expression is in a string, whichever of the three quotes holds it."""
    found, quote, start, i = [], "", -1, 0
    while i < len(expr):
        c = expr[i]
        if quote:
            if c == "\\" and quote != "`":
                i += 1
            elif c == quote:
                quote = ""
        elif c in "\"'`":
            quote = c
        elif c == "{":
            start = i
        elif c == "}" and start >= 0:
            found.append(expr[start:i + 1])
            start = -1
        i += 1
    return " ".join(found)


def _unread_level_filter(expr: str) -> bool:
    strings = _strings(expr)
    return any(m.group("name") and not m.group("neg") and _LEVEL_NAME.search(_unquoted(m.group("name")))
               and not inside(m.start("name"), strings) for m in _UNREAD_LEVEL.finditer(expr))


def _narrows(expr: str, store: str) -> bool:
    """Whether the query holds a filter or a comparison past what it selects: without one, lines that are there and
    no value is a read that does not work (or a name that is wrong), no true zero."""
    if store == "victorialogs":
        head, _, pipes = _unselected(expr).partition("|")
        head = _filters_left(head).replace("*", " ").strip()
        return bool(head) or bool(re.search(r"(?:^|\|)\s*(?:filter|where)\b|[<>]", pipes))
    rest = _filters_left(_unselected(_emptied(_unselected(expr))))
    return bool(_COMPARED.search(rest))


def _matches(op: str, value: str, word: str, fold: bool) -> bool:
    if op in ("=~", ":~"):
        try:
            found = re.compile(value, re.I if fold else 0)
        except re.error:  # a regular expression Python cannot read: the store answered it, so it is not held against it
            return True
        return bool(found.search(word) if op == ":~" else found.fullmatch(word))
    return value.casefold() == word.casefold() if fold else value == word


def _terms(expr: str) -> List[str]:
    """The filters of a LogsQL query ahead of its first pipe, split at the spaces outside quotes, braces and parentheses."""
    out, word, quote, depth, i = [], "", "", 0, 0
    while i < len(expr):
        c = expr[i]
        if quote:
            if c == "\\" and quote != "`" and i + 1 < len(expr):
                word += c
                i += 1
                c = expr[i]
            elif c == quote:
                quote = ""
        elif c in "\"'`":
            quote = c
        elif c in "({[":
            depth += 1
        elif c in ")}]":
            depth -= 1
        elif depth == 0 and c == "|":
            break
        if depth == 0 and not quote and c.isspace():
            out.append(word)
            word = ""
        else:
            word += c
        i += 1
    return [t for t in [*out, word] if t]


# LogsQL pipes that leave a line where one came in. Another first word is a filter (the word filter may be left out).
_KEEPING_PIPE = re.compile(r"(?:stats|sort|order|limit|head|fields|keep|delete|del|rm|drop|rename|mv|copy|cp|format|math|eval|len|"
                           r"unpack_\w+|extract\w*|replace\w*|top|uniq|by|count\w*|sum\w*|avg|min|max|median|quantile|rate\w*)"
                           r"(?=[\s(]|$)", re.I)


def _pipes(expr: str) -> List[str]:
    """The stages past a LogsQL query's filters, strings emptied."""
    bare = _emptied(expr)
    bare = replaced(bare, strings_of(bare, _SINGLE), '""')
    return [p.strip() for p in bare.split("|")[1:]]


def _finds(pattern: str, line: str) -> bool:
    try:
        return bool(re.search(_unquoted(pattern), line))
    except re.error:
        return False


def _level_text(term: str) -> bool:
    """A search of the line's text for an error or warning level written in it: one that finds such a line, no info line."""
    found = re.fullmatch(r"_msg:~(" + _STRING + ")", term)
    return bool(found) and not _finds(found[1], "level=info msg=done") and (
        _finds(found[1], "level=error msg=done") or _finds(found[1], "level=warn msg=done"))


def _without_numbers(expr: str, levels: Dict[str, Any], store: str) -> Optional[str]:
    """A filter for a stored level "or" the number the lines write, cut to its stored level; None where expr is no such
    filter, or where the selected lines write numbers that its number side does not read: the field, in the format they
    write it, and every number settled as of the classes asked."""
    numbered = levels.get("numbered") if isinstance(levels.get("numbered"), dict) else {}
    name, numbers = str(numbered.get("name") or ""), numbered.get("numbers") or {}
    if store == "victorialogs":
        # as the levels read writes it, or with the numbers as words in front, as a code panel's does
        side = re.search(r"\s+or\s+(?P<open>\((?:_msg:i\((?P<named>" + _STRING + r")\)\s+)?"
                         r"(?P<words>\(_msg:\d+(?:\s+or\s+_msg:\d+)*\))\s+)?_msg:~(?P<value>" + _STRING
                         + r")(?(open)\))(?=\s*\))", expr)
        if side is None:
            return None
        rest = expr[:side.start()] + expr[side.end():]
        written = '{{"{}":{}}}' if numbered.get("in") == "json" else "{}={}"
        words = None if side["words"] is None else set(re.findall(r"\d+", side["words"]))
        other = side["named"] is not None and _unquoted(side["named"]).lower() != name.lower()  # the word of another field
        def found(n: str) -> bool:
            return not other and (words is None or n in words) and _finds(side["value"], written.format(name, n))
        reads = any(found(str(n)) for n in range(61))
    else:
        take = _TAKE.search(expr)
        if take is None or name and take["parser"] != numbered.get("in"):
            return None
        path = _unquoted(take["path"])
        parts = [_unquoted(f'"{p}"') for p in re.findall(r'\["((?:\\.|[^"\\])*)"\]', path)] or path.split(".")
        if re.sub(r"\W", "_", "_".join(parts)) != take["label"]:  # the label does not hold the field it is named for
            return None
        rest = expr[:take.start()] + "| " + expr[take.end():].lstrip("| ")
        side = re.search(r"\s+or\s+" + take["label"] + r'\s*=~?\s*"(?P<value>\d+(?:\|\d+)*)"', rest)
        if side is None:
            return None
        rest = rest[:side.start()] + rest[side.end():]
        written_as = side["value"].split("|")
        def found(n: str) -> bool:
            return n in written_as
        reads = take["label"] == name
    if not name:  # the selected lines write no number: the stored level is all there is to judge
        return rest
    if not reads:
        return None
    if not numbers:
        return rest
    asked = [(op, v) for _, op, values, _ in _level_filters(rest) for v in values]
    kinds = [kind for kind, words in (("errors", ERROR_LEVELS), ("warnings", WARN_LEVELS))
             if any(_matches(op, v, w, True) for op, v in asked for w in words)]
    return rest if kinds and all(found(str(n)) for kind in kinds for n in numbers.get(kind) or []) else None


def _seen_unfound(expr: str, levels: Dict[str, Any]) -> str:
    """What the read saw that a text search of expr for a level may not find, so that its zero is not that there are
    none: lines of that class, or a numbered level whose class is not known (a scale not known here, or a number that the
    loggers of the scale read differently). "" where it saw neither. A search for errors that finds the numbers settled
    as errors is the filter the levels read gives: the number that is an error to some loggers only (40) does not hold
    its zero back, or a pino app that only warns could not have its error panel."""
    patterns = [t[len("_msg:~"):] for t in _terms(expr) if _level_text(t)]
    numbered = levels.get("numbered") if isinstance(levels.get("numbered"), dict) else {}
    written = {str(v.get("value")) for v in numbered.get("values") or [] if isinstance(v, dict)}
    classed = numbered.get("numbers") if isinstance(numbered.get("numbers"), dict) else None
    unsure = classed is not None and bool(written & {str(n) for n in classed.get("unsure") or []})
    line = '{{"{}":{}}}' if numbered.get("in") == "json" else "{}={}"
    finds_errors = any(_finds(p, line.format(numbered.get("name"), n)) for p in patterns
                       for n in (classed or {}).get("errors") or [])
    stored = {str(v.get("value")).casefold() for v in levels.get("values") or [] if isinstance(v, dict)}
    stored |= {str(v).casefold() for v in levels.get("unclassified") or []}
    for kind, words in (("error", ERROR_LEVELS), ("warning", WARN_LEVELS)):
        if not any(_finds(p, f"level={kind[:4] if kind == 'warning' else kind} msg=done") for p in patterns):
            continue
        numbers = {str(n) for found in (classed, levels.get("stored_numbers")) if isinstance(found, dict)
                   for n in found.get(kind + "s") or []}
        if stored & {*words, *numbers} or written & numbers:
            return f"lines it selects do carry a level of the {kind} class"
        if numbered and (classed is None or unsure and not (kind == "error" and finds_errors)):
            return f"lines it selects write their level as a number that may be of the {kind} class"
    return ""


def _only_level(term: str) -> bool:
    """A level filter and nothing else: one, or a group of nothing but them."""
    term = term.lstrip("-!")
    if term.startswith("(") and term.endswith(")"):
        inside = _terms(term[1:-1])
        return bool(inside) and all(t.lower() in ("and", "or", "not") or _only_level(t) for t in inside)
    if _level_text(term):
        return True
    found = _MATCHER.fullmatch(term)
    return found is not None and bool(found.group("name")) and bool(_LEVEL_NAME.search(_unquoted(found.group("name"))))


# a _time filter of a length only, which lies inside the window read; a date, a range or ">1d" may not
_RECENT = re.compile(r"_time:(?=[0-9.]*[1-9])(?:\d+(?:\.\d+)?(?:ms|[smhdwy]))+")


def _covered(expr: str, selector: str) -> bool:
    """Whether what the level read selected holds every filter of a LogsQL query but its level filters: only then do the
    lines it saw say that the zero is the level's. A pipe's filter is never part of a selection."""
    if any(not _KEEPING_PIPE.match(p) or re.search(r"\bif\s*\(", p, re.I) for p in _pipes(expr)):
        return False
    held, terms = set(_terms(selector)), _terms(expr)
    return all(t in held or t == "*" or t.lower() in ("and", "not") or _only_level(t)
               or bool(_RECENT.fullmatch(t)) and terms[i - 1:i] not in (["!"], ["not"], ["NOT"])
               for i, t in enumerate(terms))


def log_verdict(expr: str, levels: Any, where: str, store: str = "loki", selector: str = "") -> Optional[Tuple[str, str]]:
    """The check and message of a log query that answered nothing in `where`, from the levels of the lines it selects;
    None where the answer does not say (the query stays as it was read)."""
    if not isinstance(levels, dict) or levels.get("failed") or not isinstance(levels.get("lines"), int):
        return None
    expr, selector = blank_comments(expr), blank_comments(selector)
    # nothing is selected: the lines the read saw are the whole store's. A LogsQL selection is filters too, not braces only
    selected = selectors_of(expr)
    if store == "victorialogs" and not selected.strip("{} "):
        selected = " ".join(t for t in _terms(selector) if t != "*")
    if not selected.strip("{} "):
        return None
    if levels["lines"] == 0:
        return "empty", (f"no log line in {where}; its selectors alone match none either, so check the names and values "
                         f"in {selected}")
    # the number side of a joined filter only adds lines: held against the numbers the lines write, the rest is judged
    stored = _without_numbers(expr, levels, store)
    joined, expr = stored is not None, expr if stored is None else stored
    if _unread_level_filter(expr):
        return None
    zero = ("ok", f"0 in {where}: the lines it selects are there, its filters or comparison leave none"
            ) if _narrows(expr, store) and not _UNWRAP.search(_emptied(expr)) else None
    # a LogsQL zero is a true one only where the lines were read with every filter but the level's
    covered = store != "victorialogs" or _covered(expr, selector)
    # else the zero is not shown to be a true one; what was read still says that lines of the selection are there
    # only what the server says it read lines of is said to be there, not every brace of the query
    read = selector.strip()
    other = None if covered or read in ("", "*") else (
        "empty", f"no log line in {where}; lines of {read} are there, so its other filters leave none or name a field "
                 "that no line has")
    zero = zero if covered else other
    asked = _level_filters(expr)
    if not asked:
        seen = _seen_unfound(expr, levels) if store == "victorialogs" and zero and zero[0] == "ok" else ""
        if seen:
            return "empty", f"no log line in {where}; {seen}, which this text search does not find: filter as logs_labels says"
        return zero
    if _PARSER.search(_emptied(expr)):
        return "empty", (f"no log line in {where}; its level is parsed from the line, which this check cannot see: "
                         "filter as logs_labels says")
    values = [v for _, _, found, _ in asked for v in found]
    ops = {op for _, op, _, _ in asked}
    if joined and not levels.get("with_level") and (levels.get("numbered") or {}).get("numbers"):
        return zero  # no stored level: the numbers are the level, and the filter finds them
    if not levels.get("with_level"):
        texts = levels.get("text_filters") if isinstance(levels.get("text_filters"), dict) else {}
        kinds = [kind for kind, words in (("error", ERROR_LEVELS), ("warning", WARN_LEVELS))
                 if any(_matches(op, v, w, True) for op in ops for v in values for w in words)]
        text = texts.get("warning_or_worse" if len(kinds) == 2 else kinds[0]) if kinds else None
        message = f"no level on the newest {levels['lines']} lines it selects"
        return "empty", f"{message}; search their text: {text}" if text else f"{message}; search their text instead"
    name = str(levels.get("name") or "")
    known = {name, *[str(n) for n in levels.get("metadata_names") or []]}
    seen = [str(v.get("value")) for v in levels.get("values") or [] if isinstance(v, dict)]
    seen += [str(v) for v in levels.get("unclassified") or [] if str(v) not in seen]
    if store == "victorialogs" and any(_matches(op, value, v, False) for _, op, found, _ in asked for value in found for v in seen):
        return other  # lines of that level are there with every other filter held: the zero is not the level's
    for asked_name, op, found, in_selector in asked:
        if name and not in_selector and asked_name not in known:  # a selector's own name has just matched lines
            return "empty", f"no log line in {where}; these lines carry their level as {_said(plain_names.NAME, [name])}, not {asked_name}"
        for value in found:
            if any(_matches(op, value, v, False) for v in seen):
                continue
            # a spelling that differs only in case never matches; a class word no line has had yet is a true zero
            if any(_matches(op, value, v, True) for v in seen) or not any(
                    _matches(op, value, w, True) for w in ERROR_LEVELS + WARN_LEVELS):
                return "empty", (f"no log line in {where}; none of the newest {levels['lines']} lines it selects has the level "
                                 f"{value!r}, seen: {_said(plain_names.LEVEL, seen)}")
    return zero


def _said(shape: tuple, values: List[str]) -> str:
    """Up to eight of the values read from log lines, those of a plain name's shape."""
    kept, left = plain_names.plain(shape, values)
    said = ", ".join(clipped(v, 32) for v in kept[:8]) or "none shown"
    return said + (f" (left out as not plain names: {left})" if left else "")


_RESOURCE_EQUALS = re.compile(r'resource\.[\w.\-/]+\s*(?:=~|!~|!=|=)\s*(?:' + _STRING + r'|-?[\w.]+)')


def trace_selection(expr: str) -> Optional[str]:
    """A TraceQL query of one spanset cut to its `resource.` =, !=, =~ and !~ conditions; None where it cannot be
    parted (spansets combined, `||`, a name whose scope is not written, the root's service) or nothing is left out and
    the pipe compares nothing."""
    text = expr.strip()
    start, end = next(iter(_selectors(text)), (0, 0))
    if start or not end:
        return None
    rest = _emptied(text[end:]).strip()
    body = text[1:end - 1]
    bare = _emptied(body)
    if (rest and (not rest.startswith("|") or rest.startswith("||"))) or "{" in rest or "||" in bare:
        return None
    parts, start = [], 0
    masked = replaced(body, _strings(body))
    for cut in re.finditer("&&", masked):
        parts.append(body[start:cut.start()])
        start = cut.end()
    parts.append(body[start:])
    kept = []
    for part in (p.strip() for p in parts):
        if _RESOURCE_EQUALS.fullmatch(part):
            kept.append(part)
        elif re.search(r"[=!]~?\s*(?:parent\.)?resource\.", _emptied(part)) or re.match(r"\(*\s*(?:\.|(?:parent\.)?resource\.|rootServiceName\b|trace:rootService\b)[^=<>!~]*[=!]", part):  # may select by a resource name: not to be dropped
            return None
    selected = "{ " + " && ".join(kept) + " }" if kept else "{ }"
    compared = re.search(r"[<>=]", re.sub(r"\bwith\s*\([^)]*\)", "", rest))
    whole = len(kept) == len([p for p in parts if p.strip()])
    return None if whole and not compared else selected
