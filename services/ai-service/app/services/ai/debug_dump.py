"""Debug output for the AI path.

Model responses, tool arguments and tool results used to go to stdout in full.
That text can carry Secret values and credentials (a manifest the model wrote,
a ConfigMap a tool returned), and stdout is the cluster's log pipeline. So:

- ``log`` — ordinary progress lines (model name, counts, iterations) at DEBUG,
  errors at WARNING/ERROR with ``safe_error`` so exception text is masked too.
- ``dump`` — the content dumps, written only when ``AI_DEBUG_DUMP=true`` and
  even then after ``redact_text`` (Secret documents stripped, credential-looking
  values masked with every credential rule, whatever REDACTION_ENABLED and
  REDACTION_DISABLE say) and a length cap.
"""

from __future__ import annotations

import json
import logging
import re
import sys
from typing import Any, Iterable, Optional

from app.config import settings
from app.services.redact import Options, from_env, redact_text

log = logging.getLogger("kubeast.ai")
# The service configures no logging of its own and uvicorn only configures its
# loggers, so without a handler INFO/DEBUG records here would be dropped.
if not log.handlers:
    _handler = logging.StreamHandler(sys.stdout)
    _handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    log.addHandler(_handler)
log.setLevel(logging.DEBUG if getattr(settings, "DEBUG", False) else logging.INFO)

_LIMIT = 4000


def dump_enabled() -> bool:
    return bool(getattr(settings, "AI_DEBUG_DUMP", False))


def _dump_rules() -> Options:
    """REDACTION_ENABLED and REDACTION_DISABLE choose what a model reads; the log gets every credential rule, and the
    personal data rules when REDACTION_PII is on."""
    env = from_env()
    return Options(enabled=True, pii=env.pii, numbered=env.numbered)


def dump(label: str, payload: Any = None, limit: int = _LIMIT) -> None:
    """Log ``payload`` under ``label`` when AI_DEBUG_DUMP is on, redacted."""
    if not dump_enabled():
        return
    if payload is None:
        text = ""
    elif isinstance(payload, str):
        text = payload
    else:
        try:
            text = json.dumps(payload, ensure_ascii=False, default=str)
        except Exception:
            text = str(payload)
    text, _ = redact_text(text, _dump_rules())
    if len(text) > limit:
        text = text[:limit] + f"… ({len(text)} chars)"
    log.info("%s %s", label, text)


# Errors go to the screen and the audit log, not to a model: every credential rule applies, whatever REDACTION_*.
_ERROR_RULES = Options(enabled=True)


def safe_error(err: Any, secrets: Iterable[Optional[str]] = ()) -> str:
    """str(err) with credentials masked — provider errors can echo the request (and the key it carried)."""
    text, _ = redact_text(str(err), _ERROR_RULES)
    for value in secrets:
        if value and len(value) >= 8:
            text = text.replace(value, "<REDACTED:api_key>")
    return text


def listed_error(err: Any) -> dict:
    """The error of an answer whose body is a list ([{"error": {…}}], Gemini's OpenAI-compatible API), else {}. The OpenAI
    SDK reads nothing out of such a body: its exception says only the status."""
    body = getattr(err, "body", None)
    first = body[0] if isinstance(body, list) and body else None
    error = first.get("error") if isinstance(first, dict) else None
    return error if isinstance(error, dict) else {}


# What a failed call's text may not carry out to a screen, a chat answer or an MCP client: where an internal server is
# (a URL, host:port, an IP, a *.svc name, asyncio's ('10.1.2.3', 5432)). The reason and the status stay. The rules are
# those of services/pkg/response `Answer` (Go), so a text reads the same whichever service wrote it.
_URL = r"(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*://[^\s\"'<>\\)]+"
# A name or URL match starts only where a run of its characters starts (the look-behinds), so a long run is read once and
# not once per position: a 64 KB text without an address ends in linear time. A name right after a dot that has no name
# before it (`see .prom.corp.example.com:9090`, `host:...prom.corp.com:9090`) starts there too.
_NOT_HOST = r"(?<![A-Za-z0-9-])(?<![A-Za-z0-9-]\.)"
_ADDRESS = re.compile(
    _URL
    + r"|\[[0-9a-fA-F:.]*:[0-9a-fA-F:.]*\]:\d{1,5}"
    + r"|\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b"
    + r"|\b(?:[0-9a-fA-F]{1,4}:){1,7}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,6}\b)?"
    + r"|::[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,6}\b"
    + r"|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5}\b|/\d{1,2}\b|\b)"
    + r"|" + _NOT_HOST + r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z][A-Za-z0-9-]*:\d{2,5}\b"
    + r"|" + _NOT_HOST + r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.svc(?:\.[A-Za-z0-9-]+)*\b"
    + r"|\('[^']+', \d+(?:, \d+, \d+)?\)"
)
# A URL is an internal server's when its host is an IP, a name without a dot, has a port, or ends in .svc/.local/.internal;
# a link to public documentation stays.
_INTERNAL_URL = re.compile(
    r"^[a-z][a-z0-9+.-]*://(?:[^/@]*@)?(?:\[|(?:\d{1,3}\.){3}\d{1,3}(?:[:/?]|$)|[^/:?.]+(?:[:/?]|$)|[^/?]*:\d+"
    r"|[^/?]*\.(?:svc|local|internal)(?:[./:?]|$))"
)
# a `name.ext:line` position (main.go:120): the part after the last dot is a file's extension, not a top-level domain
_SOURCE_FILE = re.compile(
    r"\.(?:go|py|rb|js|jsx|ts|tsx|java|kt|rs|c|h|cc|cpp|hpp|cs|php|yaml|yml|json|toml|xml|txt|md|conf|cfg|ini|log|tpl|gotmpl|proto|sql|lua)$",
    re.IGNORECASE,
)
# what follows a registry's host:port in an image reference: /path/name with a :tag or an @sha256 digest
_IMAGE_TAIL = re.compile(r"/[a-z0-9][a-z0-9._-]*(?:/[a-z0-9._-]+)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})")
_IPV4_START = re.compile(r"^(?:\d{1,3}\.){3}\d{1,3}")
_VERSION_BEFORE = re.compile(r"(?:version[ :=]*v?|@)$", re.IGNORECASE)
_QUERY = re.compile(r"(://[^\s\"'?]*)(\?[^\s\"']*)?")
_LOG_CHARS = 2000


def _kept_url(url: str) -> str:
    """A URL left in a text, without its query: what follows the ? may hold a token."""
    i = url.find("?")
    if i < 0 or url[i:] == "?…":
        return url
    return url[:i] + "?…"


def hide_addresses(text: str) -> str:
    out: list[str] = []
    at = 0
    for m in _ADDRESS.finditer(text):
        found = m.group(0)
        if "://" in found:
            trimmed = found.rstrip(".,;:")
            if not _INTERNAL_URL.match(trimmed):
                out.append(text[at:m.start()])
                out.append(_kept_url(found))
                at = m.end()
                continue
            out.append(text[at:m.start()])
            out.append("<address>" + found[len(trimmed):])
            at = m.end()
            continue
        if "/" in found:  # a CIDR in a query
            continue
        if ":" not in found and found.count(".") == 3 and _VERSION_BEFORE.search(text[max(0, m.start() - 12):m.start()]):
            continue
        if ":" in found and "[" not in found and _SOURCE_FILE.search(found[:found.rfind(":")]):
            continue
        if ":" in found and not found.startswith("[") and not _IPV4_START.match(found) and _IMAGE_TAIL.match(text, m.end()):
            continue
        out.append(text[at:m.start()])
        out.append("<address>")
        at = m.end()
    out.append(text[at:])
    return "".join(out)


def public_error(err: Any, secrets: Iterable[Optional[str]] = ()) -> str:
    """The text of a failure that leaves ai-service for a screen, a chat answer or an MCP client: safe_error, and where
    an internal server is taken out. The original goes to the log (without a URL's query string), with what was shown.
    An error tool-server already wrote (tool_server_client.ToolFailed) is not touched again. A model admin's own Test
    and model list keep safe_error: they exist to show why a model's address fails."""
    from app.services.tool_server_client import ToolFailed
    said = listed_error(err).get("message")
    text = safe_error(f"{err}: {said}" if isinstance(said, str) and said not in str(err) else err, secrets)
    if isinstance(err, ToolFailed):
        return text
    shown = hide_addresses(text)
    if shown != text:
        log.warning("upstream call failed: %s shown=%s", logged_error(err), logged_text(shown))
    return shown


def logged_text(text: str) -> str:
    """Text for a log line: credentials masked, a URL's query string (tokens ride in it) cut, length capped."""
    text, _ = redact_text(_QUERY.sub(lambda m: m.group(1) + ("?…" if m.group(2) else ""), text), _ERROR_RULES)
    return text[:_LOG_CHARS]


def logged_error(err: Any) -> str:
    """safe_error for a log line: a URL's query string (tokens ride in it) is cut."""
    return logged_text(safe_error(err))
