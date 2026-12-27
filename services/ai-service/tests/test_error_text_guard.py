"""A failed call's text names the server it went to. In ai-service it becomes words a screen, a chat or an MCP client reads
only through debug_dump.public_error (or hide_addresses); the model admin's own Test and model list keep safe_error, which
exist to show why a model's address fails.

This reads the sources and fails on a line that puts an exception's own text (str(e), {e}) in a response field a reader
sees, unless the line is listed below with the reason it may. A line that starts a new kind of thing to show is added there
with its reason, or goes through public_error.

Known limit: a text built in between (f"...{e}" kept in a variable, then shown) is not seen here; the sites that build one
are tested where they are."""
import re
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
_EXC = r"(?:str\((?:e|exc|err|ex|error)\)(?:\[[^\]]*\])?|f\"[^\"\n]*\{(?:e|exc|err|ex|error)(?:!r)?\}[^\"\n]*\")"
_FIELDS = re.compile(
    r"(?:detail\s*=\s*" + _EXC + r"|[\"'](?:error|error_description|reason|detail|message)[\"']\s*:\s*" + _EXC
    + r"|_text\(\s*" + _EXC + r")"
)

# "file: piece of the line" -> why it may show the exception's own text
ALLOWED = {
    "api.py: raise HTTPException(status_code=503, detail=f\"{e}.\") from e": "NoModelConfigured: Kubeast's own sentence",
    "api.py: detail=f\"{e}. An administrator runs Test": "AddressRefused / ModelConfigUnusable: Kubeast's own sentence, the address is in the log",
    "api.py: refusal = HTTPException(status_code=503, detail=str(e))": "ApprovalTokenUnavailable: Kubeast's own sentence",
    "api.py: raise HTTPException(status_code=400, detail=str(e))": "input validation: the person's own input",
    "api_alert_inbox.py: raise HTTPException(status_code=409, detail=str(e))": "incidents.Refused: Kubeast's own sentence",
    "api_public.py: raise HTTPException(status_code=400, detail=str(e))": "admin model routes (require_admin) and input validation",
    "api_public.py: return {\"models\": [], \"error\": str(e)}": "model admin's provider model list: exists to show why the address fails",
    "mcp_server.py: {\"error\": \"temporarily_unavailable\", \"error_description\": str(exc)}": "TokenUnverifiable: a fixed sentence",
    "mcp_server.py: return _text(f\"write tools are not available: {e}\"": "ApprovalTokenUnavailable: Kubeast's own sentence",
    "services/claude_code.py: return {\"success\": False, \"message\": str(e)}": "model admin's Test: exists to show why it fails",
    "services/ai/dashboard_panel_query.py: return json.dumps({\"error\": str(e)}": "ToolInputError: the model's own arguments",
    "services/ai/module_ai_tools.py: return cluster, json.dumps({\"error\": str(e)}": "ToolInputError: the model's own arguments",
    "services/ai/module_ai_tools.py: return json.dumps({\"error\": str(e)}": "ToolInputError: the model's own arguments",
    "services/ai/dashboard_panel_state.py: return json.dumps({\"error\": str(e)}": "ToolInputError: the model's own arguments",
    "services/ai/dashboard_builder.py: \"error\": str(e)}": "the draft's own validation text",
    "services/ai/dashboard_builder.py: \"message\": f\"Nothing was saved and the user got no card: {e}.": "dashboard_base.Refused: Kubeast's own sentence about the model's operations",
    "services/ai/streaming.py: return {\"error\": str(err), \"error_key\"": "ClaudeCodeBusy: Kubeast's own sentence",
}


def test_no_exception_text_reaches_a_reader_unless_it_is_listed():
    seen, hits = set(), []
    for path in sorted(APP.rglob("*.py")):
        rel = path.relative_to(APP).as_posix()
        if rel == "services/ai/debug_dump.py":
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            text = line.strip()
            if text.startswith("#") or "public_error(" in text or "hide_addresses(" in text or not _FIELDS.search(text):
                continue
            key = next((k for k in ALLOWED if k.split(": ", 1)[0] == rel and k.split(": ", 1)[1] in text), None)
            if key:
                seen.add(key)
            else:
                hits.append(f"{rel}:{n}: {text}")
    assert not hits, "exception text shown without public_error:\n" + "\n".join(hits)
    stale = sorted(set(ALLOWED) - seen)
    assert not stale, "allowed lines that are no longer there:\n" + "\n".join(stale)
