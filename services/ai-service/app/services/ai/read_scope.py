"""ai.causeReadScope (AI_CAUSE_READ_SCOPE, off by default, nothing without ai.causeMode): the section the server writes under
an answer of the cause question mode from its calls' arguments and the heads of their results: what each log, metric,
event, timeline and trace read covered, and how many reads of the state now. SCOPE_RULE and INVESTIGATION_RULE are the
prompt's line beside it.

The section holds Kubernetes names, tool names, call numbers, numbers, times, durations and the words written here, never
text a cluster wrote. Where a tool reads less than its arguments say, the words say what it reads (tool-server), and where
that cannot be told they say less, not more."""
from __future__ import annotations

import json
import re
import unicodedata
from datetime import datetime, timezone
from typing import Any, Collection, NamedTuple, Optional, Sequence

from app.services import switch

SCOPE_RULE = (
    "- The server adds under your answer what each call read (lines, window, cut); do not list that yourself. Where a step "
    "between the cause and the symptom is shown by no tool result directly, write that step as inferred (\"추정\" when you "
    "answer in Korean) and name the read that would confirm it; a step a result shows names its call.\n"
)
INVESTIGATION_RULE = SCOPE_RULE.replace("under your answer", "under your report")

HEADS = ("**읽은 범위** (서버가 이 답의 호출에서 적음)", "**What was read** (the server, from this answer's calls)")
MAX_LINES = 8
LINE_CHARS = 120


def on() -> bool:
    """Read at each use: AI_CAUSE_READ_SCOPE while AI_CAUSE_MODE is on."""
    from app.services.ai import cause_mode

    return switch.env_on("AI_CAUSE_READ_SCOPE") and cause_mode.on()


# Words are (Korean, English) pairs: an item is read once and written in either language.
def _w(ko: str, en: Optional[str] = None) -> tuple:
    return (ko, ko if en is None else en)


def _join(parts: Sequence[tuple], sep: str = " · ") -> tuple:
    kept = [p for p in parts if p and p[0]]
    return (sep.join(p[0] for p in kept), sep.join(p[1] for p in kept))


UNKNOWN = _w("범위를 결과에서 못 읽음", "range not read from the result")
OMITTED = _w("값 생략", "value left out")
NO_LINE = _w("읽은 줄 없음", "no line read")
NOT_NAMED = _w("창 미지정", "window not given")
NOW_VALUE = _w("지금 값(최신 표본)", "value now (latest sample)")
CUT = _w("잘림", "cut")
CUT_PART = _w("잘림 — 일부만 읽음", "cut — only a part read")
PART = _w("일부만 읽음", "only a part read")
NOT_ALL = _w("일부 못 읽음", "a part not read")
DIGEST = _w("사건 요약으로 줄여 받음", "received cut down to the incident digest")
STATE = "state"


class Item(NamedTuple):
    group: str        # STATE, or the label of the line: "log", "events" or the tool's name
    target: tuple     # what was read, "" without one; of STATE the tool's name
    words: tuple      # what of it was read
    cut: tuple        # ("", "") when nothing says the answer was cut
    number: int       # the call
    known: bool = True


_NONE = ("", "")

# ---- the values that may be written ----------------------------------------------------------------------------------

_NAME = re.compile(r"[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?")
_PLACEHOLDER = re.compile(r"<(?:REDACTED:[A-Za-z0-9_.-]{1,40}|(?:EMAIL|PHONE|RRN|CARD)_\d{1,6})>")
_KIND = re.compile(r"[A-Za-z][A-Za-z0-9]{0,62}")
_TOOL = re.compile(r"[a-z][a-z0-9_]{0,63}")
_DURATION = re.compile(r"(\d{1,5}[smh]){1,3}")  # as Go's time.ParseDuration reads one (no days)
_RFC3339 = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})")
_SERVER_WORDS = re.compile(r"[\w .,;:()/<>=+-]{1,100}", re.ASCII)


def _str(args: dict, key: str) -> str:
    value = args.get(key)
    return value.strip() if isinstance(value, str) else ""


def _bool(args: dict, key: str) -> bool:
    """As tool-server's argBool."""
    value = args.get(key)
    if isinstance(value, str):
        return value.strip().lower() == "true"
    return value is True or (type(value) is int and value == 1)


def _int(args: dict, key: str, default: int) -> int:
    """As tool-server's argInt."""
    value = args.get(key)
    if isinstance(value, bool) or isinstance(value, float):  # tool-server reads a number with Atoi: 1000.0 is no integer
        return default
    if isinstance(value, int):
        return value
    if isinstance(value, str) and re.fullmatch(r"[+-]?\d{1,18}", value):
        return int(value)
    return default


def _name(args: dict, key: str, pattern: re.Pattern = _NAME) -> tuple:
    """The argument `key` as a name that may be written: ("", "") without one, OMITTED for any other text."""
    value = args.get(key)
    if value is None or value == "":
        return _NONE
    if isinstance(value, str) and (pattern.fullmatch(value) or _PLACEHOLDER.fullmatch(value)):
        return _w(value)
    return OMITTED


def _path(*names: tuple) -> tuple:
    return _join(names, "/")


def _time(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not _RFC3339.fullmatch(value):
        return None
    try:
        at = datetime.fromisoformat(re.sub(r"\.\d+", "", value).replace("Z", "+00:00"))
        return at.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return None


def _at(t: datetime) -> str:
    return t.strftime("%m-%d %H:%M")


def _span(t1: datetime, t2: datetime) -> str:
    end = t2.strftime("%H:%M") if t1.date() == t2.date() else _at(t2)
    return f"{_at(t1)}~{end} UTC"


def _server_words(value: Any) -> str:
    return value if isinstance(value, str) and _SERVER_WORDS.fullmatch(value) else ""


# ---- the result ------------------------------------------------------------------------------------------------------

_TAG = re.compile(r"\A\[call \d+\]\n")
_EARLIER_CUT = "... (earlier lines truncated for LLM) ..."  # formatters._cut_log_answer
_OLDER_CUT = re.compile(r"\A… \[older lines cut by tool-server: [^\n]+\](?=\n|\Z)")  # handlers_read.go logsCutNotice: the first line


def _body(text: str) -> str:
    return _TAG.sub("", text or "", count=1)


def _doc(body: str) -> Optional[dict]:
    if not body.lstrip().startswith("{"):
        return None
    try:
        doc = json.loads(body)
    except (ValueError, RecursionError):
        return None
    return doc if isinstance(doc, dict) else None


def _marked(body: str, doc: Optional[dict]) -> tuple[bool, bool]:
    """(a mark or a field says only a part reached the model, and that part is the end)."""
    from app.services.ai.formatters import _CUT_MARK

    # where the cut writes its mark: the first line, the end, a line of its own (a log may hold the same words)
    end = body.startswith(_EARLIER_CUT) or bool(_OLDER_CUT.search(body)) or bool(doc and doc.get("truncated_for_llm"))
    return end or body.endswith(_CUT_MARK), end


def _cut(body: str, doc: Optional[dict]) -> tuple:
    if _marked(body, doc)[0]:
        return CUT_PART
    if doc is None:
        return _NONE
    said = _server_words(doc.get("cut"))
    if said:
        return _w(f"잘림 {said}", f"cut {said}")
    return CUT if doc.get("cut") or doc.get("truncated") is True else _NONE


# ---- windows ---------------------------------------------------------------------------------------------------------

_DEFAULT_SPAN = re.compile(r"\bthe (?:last )?((?:\d{1,5}[smhd]){1,3}) (?:was read|before )")


def _default_window(doc: Optional[dict]) -> Optional[tuple]:
    """The tool's own words for the window it read when the call named none it could use; None without them."""
    if doc is None or not doc.get("default_window"):
        return None
    m = _DEFAULT_SPAN.search(_server_words(doc.get("default_window")))
    return _w(f"기본 창 {m.group(1)}", f"default window {m.group(1)}") if m else UNKNOWN


def _until(value: str) -> tuple:
    t = _time(value)
    if t is None:
        return OMITTED
    return _w(f"until_time {_at(t)} UTC까지", f"until_time {_at(t)} UTC")


def _arg_window(args: dict, keys: Sequence[str]) -> Optional[tuple]:
    """The window the arguments name, among `keys`, those the tool reads; None without one."""
    since, start, until = (_str(args, k) if k in keys else "" for k in ("since", "since_time", "until_time"))
    if not (since or start or until):
        return None
    t1, t2 = _time(start), _time(until)
    if t1 is not None and t2 is not None:
        return _w(f"창 {_span(t1, t2)}", f"window {_span(t1, t2)}")
    end = _until(until) if until else _NONE
    if t1 is not None:
        return _w(f"창 {_at(t1)} UTC부터", f"window from {_at(t1)} UTC")
    for key, value in (("since_time", start), ("since", since)):
        if value:
            if not _DURATION.fullmatch(value):
                return _join((_w(f"창 {OMITTED[0]}", f"window {OMITTED[1]}"), end))
            return _join((_w(f"창 {key}={value}", f"window {key}={value}"), end))
    return _join((end, _w("시작 미지정", "start not given")))


def _window(args: dict, doc: Optional[dict], keys: Sequence[str]) -> tuple[tuple, bool]:
    """(the words, whether the range is known). The tool's default comes first: it says it did not use what was given."""
    said = _default_window(doc)
    until = _str(args, "until_time") if "until_time" in keys else ""
    if said is not None:
        return (_join((said, _until(until) if until else _NONE)), said != UNKNOWN)
    asked = _arg_window(args, keys)
    if asked is not None:
        return asked, True
    return (NOT_NAMED, True) if doc is not None else (UNKNOWN, False)


# ---- the log reads ---------------------------------------------------------------------------------------------------

_RUN = r"\((?P<run>the run now|the run before \(previous=true\))\)"


def _whole_patterns() -> tuple[re.Pattern, re.Pattern]:
    """The heads tool-server's whole-log read writes (pod_log_answer.go header)."""
    from app.services.ai.cause_verify import _TOKEN

    name = r"(?P<ns>" + _TOKEN + r")/(?P<pod>" + _TOKEN + r")"
    head = (r"# Pod log of " + name + r"(?:, every container one after another| container (?P<c>" + _TOKEN + r"))? " + _RUN
            + r": (?P<from>read whole|read from since=(?P<since>\S+) \(older lines not read\)|read from since_time (?P<st>\S+) "
            r"\(older lines not read\))(?: to until_time (?P<ut>\S+) \(later lines not read\))?, (?P<n>\d+) lines \([^)\n]*\), "
            r"(?P<t1>\S+) to (?P<t2>[^;.\s]+)(?P<stop>; the read stopped at its budget)?")
    return re.compile(head), re.compile(r"# No line was read: the log of " + name + r" " + _RUN + r" holds no line")


_GREP_END = "(case-insensitive text; a|b matches either)."
_TAIL_DEFAULT, _TAIL_MAX = 50, 2000  # tool-server handlers_read.go
_NODE_DEFAULT, _NODE_MAX = 200, 1000  # tool-server handlers_admin.go
_FILE_MAX = 2000  # tool-server handlers_screen_reads.go


def _run_words(previous: bool) -> tuple:
    return _w("이전 실행", "the run before") if previous else _w("지금 실행", "the run now")


def _with_qualifiers(target: tuple, qualifiers: Sequence[tuple]) -> tuple:
    q = _join(qualifiers, ", ")
    return (f"{target[0]} ({q[0]})", f"{target[1]} ({q[1]})") if q[0] else target


def _whole_read(m: re.Match, args: dict, body: str) -> Optional[Item]:
    """A whole-log read's item from its head; None where the head is not of the pod the call named."""
    for key, got in (("pod_name", m.group("pod")), ("namespace", m.group("ns"))):
        if _str(args, key) and _str(args, key) != got:
            return None
    t1, t2 = _time(m.group("t1")), _time(m.group("t2"))
    if t1 is None or t2 is None:
        return None
    n = f"{int(m.group('n')):,}"
    if m.group("since") is not None:
        since = m.group("since")
        if not _DURATION.fullmatch(since):
            return None
        read = _w(f"since={since}부터 {n}줄", f"from since={since}, {n} lines")
    elif m.group("st") is not None:
        st = _time(m.group("st"))
        if st is None:
            return None
        read = _w(f"since_time {_at(st)} UTC부터 {n}줄", f"from since_time {_at(st)} UTC, {n} lines")
    else:
        read = _w(f"통째 {n}줄", f"whole, {n} lines")
    parts = [read, _w(_span(t1, t2))]
    if m.group("ut") is not None:
        parts.append(_w("until_time 뒤 안 읽음", "nothing after until_time read"))
    if m.group("stop"):
        parts.append(_w(f"예산에서 멈춤: {_at(t2)} UTC 뒤 안 읽음", f"stopped at its budget: nothing after {_at(t2)} UTC read"))
    parts += [_w(k) for k in ("around_line", "grep", "head_lines") if args.get(k) not in (None, "")]
    qualifiers = [_w(m.group("c") or ""), _run_words(m.group("run") != "the run now")]
    target = _with_qualifiers(_w(f"{m.group('ns')}/{m.group('pod')}"), qualifiers)
    return Item("log", target, _join(parts), _cut(body, None), 0)


def _pod_log(args: dict, body: str, recut: bool = False) -> Item:
    whole, no_line = _whole_patterns()
    lines = body.split("\n", 2)
    first = lines[0]
    if first.startswith("# grep ") and first.endswith(_GREP_END) and len(lines) > 1:
        first = lines[1]
    previous = _bool(args, "previous")
    qualifiers = [_name(args, "container")]
    if _bool(args, "all_containers"):
        qualifiers = [_w("모든 컨테이너", "every container")]
    if previous:
        qualifiers.append(_run_words(True))
    target = _with_qualifiers(_path(_name(args, "namespace"), _name(args, "pod_name")), qualifiers)
    unknown = Item("log", target, UNKNOWN, _NONE, 0, False)
    doc = _doc(body)
    if doc is not None and isinstance(doc.get("status"), str):  # no log was read; the app's own JSON line says no more
        return unknown
    # The whole read's heads are read only where it can have written them: a line of a log read as it is (the tail read)
    # may hold the same words.
    if switch.env_on("AI_LOG_READ_WHOLE"):
        m = no_line.match(first)
        if m:
            at = _with_qualifiers(_w(f"{m.group('ns')}/{m.group('pod')}"), [_run_words(m.group("run") != "the run now")])
            return Item("log", at, NO_LINE, _NONE, 0)
        if first.startswith("# Pod log of "):
            m = whole.match(first)
            return (m and _whole_read(m, args, body)) or unknown
    # the tail read writes this only as its whole answer: every line of it is a `# ` line (a log line may start with the words)
    if body.startswith("# No line was read:") and all(ln.startswith("# ") for ln in body.split("\n") if ln.strip()):
        return Item("log", target, NO_LINE, _NONE, 0)
    count = _int(args, "tail_lines", _TAIL_DEFAULT)
    count = _TAIL_DEFAULT if count <= 0 else min(count, _TAIL_MAX)
    marked, end = _marked(body, None)
    if recut:  # ai.toolResultsJSON cut the answer's end again for the model
        marked = end = True
    if _str(args, "grep"):
        read = _w(f"마지막 {_TAIL_MAX}줄에서 grep · 맞은 줄 최대 {count}", f"grep in the last {_TAIL_MAX} lines, {count} matches at most")
    else:
        read = _requested(_w(f"마지막 {count}줄", f"last {count} lines"), marked, end)
    since = _str(args, "since")
    if since:
        since = _w(f"since={since}") if _DURATION.fullmatch(since) else _w(f"since {OMITTED[0]}", f"since {OMITTED[1]}")
    return Item("log", target, _join((read, since or _NONE)), CUT_PART if marked else _NONE, 0)


def _requested(read: tuple, marked: bool, end: bool) -> tuple:
    """`read` as what was asked for, where only a part of it reached the model."""
    if not marked:
        return read
    part = _w("그중 끝부분만 읽음", "only its end read") if end else _w("그중 일부만 읽음", "only a part of it read")
    return _join((_w(f"{read[0]} 요청", f"{read[1]} asked for"), part))


def _node_log(args: dict, body: str, doc: Optional[dict]) -> Item:
    count = _int(args, "tail_lines", _NODE_DEFAULT)
    if count < 1 or count > _NODE_MAX:
        count = _NODE_MAX
    marked, end = _marked(body, doc)
    if doc is not None and doc.get("truncated") is True:
        marked, end = True, True
    read = _requested(_w(f"마지막 {count}줄", f"last {count} lines"), marked, end)
    window = _arg_window(args, ("since_time", "until_time")) or _NONE
    pattern = _w("pattern") if _str(args, "pattern") else _NONE
    return Item("nodes_log", _name(args, "node"), _join((read, window, pattern)), CUT_PART if marked else _cut(body, doc), 0)


def _log_file(args: dict, body: str, doc: Optional[dict]) -> Item:
    count = _int(args, "lines", 0)
    if count > 0:
        count = min(count, _FILE_MAX)
        read = _w(f"파일 마지막 {count}줄", f"last {count} lines of a file")
    else:
        read = _w("파일 끝부분(도구 기본 줄 수)", "the end of a file (the tool's default lines)")
    marked, end = _marked(body, doc)
    if doc is not None and doc.get("truncated") is True:
        marked, end = True, True
    target = _path(_name(args, "namespace"), _name(args, "pod_name"))
    return Item("logfiles", target, _requested(read, marked, end), CUT_PART if marked else _cut(body, doc), 0)


# ---- the other reads -------------------------------------------------------------------------------------------------

_ALL_WINDOWS = ("since", "since_time", "until_time")
_FIXED_WINDOWS = ("since_time", "until_time")
# The tools whose window is in their arguments or their default_window, and the arguments each reads.
_WINDOWED = {
    "logsearch": ("since",), "logs_query": _ALL_WINDOWS, "logs_patterns": _ALL_WINDOWS,
    "traces_search": _ALL_WINDOWS, "traces_compare": _ALL_WINDOWS, "traces_metrics": _ALL_WINDOWS,
    "anomaly_rank": _FIXED_WINDOWS,
}
_SPANS_CUT = re.compile(r"(\d{1,9}) of (\d{1,9}) spans")


def _events(args: dict, body: str, doc: Optional[dict]) -> Item:
    namespace = _name(args, "namespace")
    if not namespace[0] or _bool(args, "all_namespaces"):
        namespace = _w("전체", "all namespaces")
    obj = _path(_name(args, "kind", _KIND), _name(args, "name"))
    target = (f"{namespace[0]}({obj[0]})", f"{namespace[1]}({obj[1]})") if obj[0] else namespace
    words = _join((_w("API 서버가 지금 가진 것", "what the API server holds now"),
                   _w("field_selector") if _str(args, "field_selector") else _NONE))
    cut = _cut(body, doc)
    total, shown = (doc or {}).get("total"), (doc or {}).get("shown")
    if type(total) is int and type(shown) is int and total > shown:
        cut = _w(f"잘림 {shown} of {total}", f"cut {shown} of {total}")
    return Item("events", target, words, cut, 0)


def _timeline(args: dict, body: str, doc: Optional[dict]) -> Item:
    said = _default_window(doc)
    until = _str(args, "until_time")
    known = True
    if _str(args, "since_time"):
        words = _arg_window(args, _FIXED_WINDOWS)
    elif until:  # the summary's range ends now, past until_time
        words = _join((said, _until(until))) if said else _arg_window(args, _FIXED_WINDOWS)
    else:
        summary = (doc or {}).get("summary")
        span = summary.get("time_range") if isinstance(summary, dict) else None
        t1, t2 = (_time(span.get("start")), _time(span.get("end"))) if isinstance(span, dict) else (None, None)
        if t1 is not None and t2 is not None:
            words = _w(f"창 {_span(t1, t2)}", f"window {_span(t1, t2)}")
        else:
            words, known = _window(args, doc, ())
    cut = _cut(body, doc)
    if doc is not None:
        if not cut[0] and (doc.get("events_note") or doc.get("changes_note")):
            cut = CUT
        if any(doc.get(k) for k in ("not_read_note", "not_read_in_note", "skipped_note", "rollouts_note")):
            words = _join((words, NOT_ALL))
    view = _w("changes") if _str(args, "view") == "changes" else _NONE
    return Item("timeline", _join((_name(args, "namespace"), view), " "), words, cut, 0, known)


def _trace(args: dict, body: str, doc: Optional[dict]) -> Item:
    target = _name(args, "namespace")
    cut = _cut(body, doc)
    n = (doc or {}).get("shown")
    if type(n) is not int:
        spans = (doc or {}).get("spans")
        n = len(spans) if isinstance(spans, list) else None
    if n is None:
        return Item("traces_get", target, UNKNOWN, cut, 0, False)
    hidden = doc.get("hidden") if type(doc.get("hidden")) is int else 0
    total = doc.get("total") if type(doc.get("total")) is int else None
    if total is None:
        m = _SPANS_CUT.search(_server_words(doc.get("cut")))
        if m:
            total = int(m.group(2))  # of the spans in the caller's scope
        elif doc.get("truncated") is not True:
            total = n + hidden
    words = _join((_w(f"스팬 {n}/전체 {total}", f"spans {n} of {total}") if total is not None else _w(f"스팬 {n}", f"{n} spans"),
                   _w(f"범위 밖 {hidden}", f"{hidden} outside your scope") if hidden else _NONE), ", ")
    return Item("traces_get", target, words, cut, 0)


def _read(name: str, args: dict, body: str, recut: bool = False) -> Optional[Item]:
    if name == "k8s_get_pod_logs":
        return _pod_log(args, body, recut)
    doc = _doc(body)
    state = Item(STATE, _w(name), _NONE, _NONE, 0)
    if name == "logfiles" and not _str(args, "path"):  # the list of files
        return state
    include = args.get("include")
    if name == "resource_graph" and not (isinstance(include, (list, str)) and "calls" in include
                                         and (doc is None or "calls" in doc)):
        return state
    if name not in _WINDOWED and name not in ("logfiles", "nodes_log", "metrics_query", "get_pod_metrics",
                                              "get_node_metrics", "k8s_get_events", "timeline", "traces_get", "resource_graph"):
        return state
    target = _name(args, "namespace")
    if doc is not None and isinstance(doc.get("status"), str):
        return Item("events" if name == "k8s_get_events" else name, target, UNKNOWN, _NONE, 0, False)
    if name == "logfiles":
        return _log_file(args, body, doc)
    if name == "nodes_log":
        return _node_log(args, body, doc)
    if name == "k8s_get_events":
        return _events(args, body, doc)
    if name == "timeline":
        return _timeline(args, body, doc)
    if name == "traces_get":
        return _trace(args, body, doc)
    cut = _cut(body, doc)
    if name == "get_pod_metrics":
        return Item(name, target, NOW_VALUE, cut, 0)
    if name == "get_node_metrics":
        target = _name(args, "node")
        if not _str(args, "node") or (doc is not None and "window" not in doc):  # the nodes' usage now
            return Item(name, target, NOW_VALUE, cut, 0)
        words, known = _window(args, doc, _FIXED_WINDOWS)
        return Item(name, target, words, cut, 0, known)
    if name == "metrics_query":
        # what the answer says it read; without that, as tool-server: range=true or a window (handlers_feature.go isRange)
        ran_range = doc.get("range") if doc is not None and isinstance(doc.get("range"), bool) else bool(
            _bool(args, "range") or _str(args, "since") or _str(args, "since_time") or _str(args, "until_time"))
        if not ran_range:
            return Item(name, _NONE, _w("순간값(조회 시각)", "instant value (when asked)"), cut, 0)
        t1, t2 = (_time(doc.get("start")), _time(doc.get("end"))) if doc is not None else (None, None)
        if t1 is not None and t2 is not None:  # the range the tool queried, whatever the arguments said
            words, known = _w(f"창 {_span(t1, t2)}", f"window {_span(t1, t2)}"), True
        else:
            words, known = _window(args, doc, _ALL_WINDOWS)
        return Item(name, _NONE, _join((_w("범위", "range"), words), " "), cut, 0, known)
    words, known = _window(args, doc, _WINDOWED.get(name, _ALL_WINDOWS))
    if name == "traces_search" and doc is not None and _limit_reached(args, doc):
        cut = PART
    return Item(name, target, words, cut, 0, known)


_STORE_LIMIT = re.compile(r"the store's limit of \d+ traces was reached")


def _limit_reached(args: dict, doc: dict) -> bool:
    """A trace search that stopped at its limit: the store's own words (Jaeger), or as many traces as the limit asked (Tempo)."""
    said = doc.get("effective_query")
    if isinstance(said, str) and _STORE_LIMIT.search(said):
        return True
    returned, asked = doc.get("returned"), args.get("limit", 20)
    return type(returned) is int and type(asked) is int and returned == asked


def scope_of(call: Any) -> Optional[Item]:
    """What one call read (cause_verify.Call); None for one that read nothing: it failed, or repeated an earlier one."""
    if not call.ok or not _TOOL.fullmatch(call.tool):
        return None
    try:
        from app.services.ai import repeats

        body = _body(call.text)
        doc = _doc(body)
        if doc is not None and doc.get("status") == repeats.STATUS:
            # a log may be one JSON line of the app's own: only the server's refusal has all of these keys
            if call.tool != "k8s_get_pod_logs" or ("message" in doc and any(k in doc for k in ("repeat_of", "repeat_of_call"))):
                return None
        item = _read(call.tool, call.args if isinstance(call.args, dict) else {}, body, bool(getattr(call, "recut", False)))
    except Exception as e:  # noqa: BLE001 - a fault of the reading says the range was not read
        from app.services.ai.debug_dump import log, safe_error

        log.warning("the range a call read could not be told: %s", safe_error(e))
        item = Item(call.tool, _NONE, UNKNOWN, _NONE, 0, False)
    if item is None:
        return None
    if call.number == 0 and item.group != STATE:  # call 0, the brief: the model got the read cut down to a digest
        item = item._replace(words=_join((DIGEST, item.words)))
    if getattr(call, "recut", False) and item.cut != CUT_PART:  # ai.toolResultsJSON cut the result again for the model
        item = item._replace(cut=_join((item.cut, PART)) if item.cut[0] and item.cut != CUT else CUT_PART)
    return item._replace(number=call.number)


# ---- the section -----------------------------------------------------------------------------------------------------

_LABELS = {"log": ("로그", "log"), "events": ("이벤트", "events")}


_HEAD_CORES = ("서버가 이 답의 호출에서 적음", "the server, from this answer's calls")
_HEAD_NAMES = ("읽은 범위", "what was read")
_MARKUP = re.compile(r"[*_`~#>|\[\]]")


def _fold(line: str) -> str:
    """A line as it reads on screen: compatibility forms (full width, no-break space), invisible characters, Markdown marks,
    runs of white space and capitals folded away."""
    line = unicodedata.normalize("NFKC", line).replace("’", "'")
    line = "".join(c for c in line if unicodedata.category(c) != "Cf")
    return re.sub(r"\s+", " ", _MARKUP.sub("", line)).strip().casefold()


def without_heads(text: str) -> str:
    """`text` without its lines that read as the section's head in either language, a head split over two lines too: the
    section is the server's alone (the server's own is always the answer's last block)."""
    lines = text.split("\n")
    folded = [_fold(ln) for ln in lines]
    drop: set = set()
    for i, f in enumerate(folded):
        if any(core in f for core in _HEAD_CORES):
            drop.add(i)
        elif f and i + 1 < len(lines) and any(core in f"{f} {folded[i + 1]}" and core not in folded[i + 1]
                                              for core in _HEAD_CORES):
            drop.update((i, i + 1))
    for i in sorted(drop):  # the name on a line of its own above the rest of the head
        if i and i - 1 not in drop and folded[i - 1].strip("-+: ") in _HEAD_NAMES:
            drop.add(i - 1)
    return "\n".join(ln for i, ln in enumerate(lines) if i not in drop)


def _line(item: Item, i: int) -> str:
    label = _LABELS.get(item.group, _w(item.group))[i]
    target, words, cut = item.target[i], item.words[i], item.cut[i]
    tail = f" ({('호출', 'call')[i]} {item.number})"

    def written(target: str, words: str, cut: str) -> str:
        return f"- {label}{' ' if target else ''}{target}: {words}{' · ' if cut else ''}{cut}{tail}"

    line = written(target, words, cut)
    if len(line) > LINE_CHARS and cut:  # the mark stays, its detail goes
        cut = CUT[i]
        line = written(target, words, cut)
    over = len(line) - LINE_CHARS
    if over > 0 and len(target) > 20:
        target = target[:max(len(target) - over - 1, 19)] + "…"
        line = written(target, words, cut)
    over = len(line) - LINE_CHARS
    if over > 0:
        line = written(target, words[:max(len(words) - over - 1, 0)] + "…", cut)
    return line


def _state_line(names: Sequence[str], i: int) -> str:
    counts: dict[str, int] = {}
    for name in names:
        counts[name] = counts.get(name, 0) + 1
    parts = [f"{name} {n}" for name, n in sorted(counts.items(), key=lambda kv: -kv[1])]
    head = ("- 지금 상태 읽기: ", "- reads of the state now: ")[i]
    line = head + " · ".join(parts)
    kept = len(parts)
    while len(line) > LINE_CHARS and kept > 1:
        kept -= 1
        left = sum(counts.values()) - sum(int(p.rsplit(" ", 1)[1]) for p in parts[:kept])
        line = head + " · ".join(parts[:kept]) + (f" · 외 {left}건", f" · and {left} more")[i]
    return line


def section(calls: Sequence[Any], *, korean: bool, cited: Collection[int] = ()) -> str:
    """The section under an answer: at most MAX_LINES of the ranges read, the calls `cited` by its hypotheses first, one
    line of the reads of the state now and how many more; "" with nothing to say."""
    i = 0 if korean else 1
    items = [item for item in map(scope_of, calls) if item is not None]
    ranged = sorted((x for x in items if x.group != STATE), key=lambda x: (x.number not in cited, x.number))
    state = [x.target[i] for x in items if x.group == STATE]
    if not ranged and not state:
        return ""
    lines = [HEADS[i]] + [_line(x, i) for x in ranged[:MAX_LINES]]
    if state:
        lines.append(_state_line(state, i))
    if len(ranged) > MAX_LINES:
        left = len(ranged) - MAX_LINES
        lines.append((f"- 외 {left}건", f"- and {left} more")[i])
    return "\n".join(lines)


def section_or_empty(calls: Sequence[Any], *, korean: bool) -> str:
    """section(), "" where it cannot be made: a fault of it never ends a report."""
    try:
        return section(calls, korean=korean)
    except Exception as e:  # noqa: BLE001
        from app.services.ai.debug_dump import log, safe_error

        log.warning("the read-scope section could not be made: %s", safe_error(e))
        return ""


def usage_or_none(calls: Sequence[Any]) -> Optional[dict]:
    """usage(), None where it cannot be made."""
    try:
        return usage(calls)
    except Exception as e:  # noqa: BLE001
        from app.services.ai.debug_dump import log, safe_error

        log.warning("the read-scope record could not be made: %s", safe_error(e))
        return None


def usage(calls: Sequence[Any]) -> dict:
    """What the answer keeps: the reads whose range is told, the reads of the state now, those whose range could not be
    told, and the reads cut."""
    items = [item for item in map(scope_of, calls) if item is not None]
    ranged = [x for x in items if x.group != STATE]
    return {"windowed": sum(1 for x in ranged if x.known), "state_reads": len(items) - len(ranged),
            "unknown": sum(1 for x in ranged if not x.known), "cut": sum(1 for x in ranged if x.cut[0])}
