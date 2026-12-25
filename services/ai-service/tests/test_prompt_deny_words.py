"""What the model is told holds none of the words of tests/fixtures/prompt_deny_words.txt: the chat's system prompt with
every prompt switch off and on, the prompt of a cause question with ai.causeMode, an alert investigation's prompt with
and without the mode, the mode's notes (the axes', the checks', both, the hypotheses' lines), the tool descriptions, the
incident brief's own words, and the sources that write the mode's words, its checks' and its hypotheses' lines, the brief
and tool-server's answer of a search that found nothing. A word is found in any case where no letter or digit is next to
it."""
import json
import re
from pathlib import Path

import pytest

from app.services.ai import cause_brief, cause_mode, prompts
from app.services.ai import tools as catalog
from app.services.investigation import prompt as inv_prompt

HERE = Path(__file__).resolve().parent
WORDS_FILE = HERE / "fixtures" / "prompt_deny_words.txt"
SERVICES = HERE.parents[1]
SOURCES = (
    SERVICES / "ai-service" / "app" / "services" / "ai" / "cause_brief.py",
    SERVICES / "ai-service" / "app" / "services" / "ai" / "cause_mode.py",
    SERVICES / "ai-service" / "app" / "services" / "ai" / "cause_verify.py",
    SERVICES / "ai-service" / "app" / "services" / "ai" / "cause_ledger.py",
    SERVICES / "ai-service" / "app" / "services" / "ai" / "cause_conclusion.py",
    SERVICES / "ai-service" / "app" / "services" / "ai" / "prompts.py",
    SERVICES / "ai-service" / "app" / "services" / "investigation" / "prompt.py",
    SERVICES / "tool-server" / "handlers_find.go",
)
PROMPT_SWITCHES = ("AI_TIMELINE_CHANGES", "AI_TIMELINE_CHANGES_MORE", "ANOMALY_RANK_ENABLED", "CALL_GRAPH_ENABLED",
                   "NODE_NEIGHBORS_ENABLED", "AI_CAUSE_QUESTIONS", "AI_FAULT_ONSET", "AI_CAUSE_NAMING", "AI_QUIET_CHANGES",
                   "AI_EDGE_GAP", "AI_CAUSE_DISCOVERY", "AI_DECISIVE_LINES", "AI_SERVICE_KNOWLEDGE")


def deny_words() -> list[str]:
    lines = WORDS_FILE.read_text(encoding="utf-8").splitlines()
    return [line.strip().lower() for line in lines if line.strip() and not line.strip().startswith("#")]


def found(text: str, words) -> list[str]:
    lowered = text.lower()
    return [w for w in words if re.search(r"(?<![0-9a-z])" + re.escape(w) + r"(?![0-9a-z])", lowered)]


def _hypotheses_reads() -> list:
    """Blocks of hypotheses that fail each way, read (cause_ledger.read)."""
    from app.services.ai import cause_ledger, cause_verify

    cs = [cause_verify.Call(1, "issues", {}, True, "{}"), cause_verify.Call(2, "timeline", {}, False, "")]
    entries = [{"id": "h1", "state": "cause", "resource": "Deployment/ns-1/app-1", "for": [7, "x"]},
               {"id": "h2", "state": "cause", "resource": "Service/ns-1/app-1", "for": []},
               {"id": "h3", "state": "ruled_out", "against": [2]}, {"id": "h4", "state": "blocked"},
               {"id": "h5", "state": "likely"}]
    blocks = ["x", "```hypotheses\n", "```hypotheses\n{}\n```"]
    for main, chosen in (("h1", entries), ("h3", entries[2:3]), ("zz", []), ("not_determined", entries[:1]),
                         ("not_determined", [])):
        blocks.append("```hypotheses\n" + json.dumps({"main": main, "hypotheses": chosen}) + "\n```")
    return [cause_ledger.read(b, cs) for b in blocks]


def hypotheses_lines() -> list[str]:
    """Every line the hypotheses add to the checks' note (cause_ledger.note_lines), for blocks that fail each way."""
    from app.services.ai import cause_ledger

    return [line for got in _hypotheses_reads() for line in cause_ledger.note_lines(got)]


def test_the_hypotheses_lines_read_here_are_of_every_kind():
    from app.services.ai import cause_ledger

    kinds = {k for got in _hypotheses_reads() for k in cause_ledger.kinds(got)}
    reasons = {f"hypothesis_{r}" for r in ("open", "no_evidence", "no_reason", "bad_calls")}
    assert kinds == set(cause_ledger.PROBLEMS) | reasons


def texts(monkeypatch) -> dict[str, str]:
    all_names = {t["function"]["name"] for t in catalog.module_tools()}
    out = {}
    for label, on in (("off", ()), ("on", PROMPT_SWITCHES)):
        for name in PROMPT_SWITCHES:
            monkeypatch.delenv(name, raising=False)
        for name in on:
            monkeypatch.setenv(name, "true")
        out[f"the chat's prompt, switches {label}"] = prompts.system_message()
        out[f"a cause question's prompt, switches {label}"] = prompts.cause_mode_message(all_names)
    for mode in (False, True):
        out[f"an investigation's prompt, mode {mode}"] = inv_prompt.system_prompt(
            cluster="c1", namespace="ns-1", language="en", rules=True, call_paths=True, verdict=True, go_on=True,
            node_neighbors=True, fault_onset=True, network_policies=True, cause_mode=mode)
    for report in (False, True):
        out[f"the note, report {report}"] = cause_mode.note_text(cause_mode.AXES, all_names, report=report)
        # the checks' note alone and with the axes' (its lines are written in cause_verify.py, a source below)
        out[f"the checks' note, report {report}"] = cause_mode.note_text([], all_names, report=report, checks="- x")
        out[f"both notes, report {report}"] = cause_mode.note_text(cause_mode.AXES, all_names, report=report, checks="- x")
    out["the hypotheses' lines"] = "\n".join(hypotheses_lines())
    out["the tool descriptions"] = json.dumps(catalog.module_tools(), ensure_ascii=False)
    # the incident brief's own words: its header, the links, what it says it could not read (written in cause_brief.py)
    out["the incident brief's words"] = json.dumps({"head": cause_brief.HEAD, "links": cause_brief.LINKS}, ensure_ascii=False)
    for path in SOURCES:
        out[str(path.relative_to(SERVICES))] = path.read_text(encoding="utf-8")
    return out


def test_the_list_is_read():
    assert deny_words(), "the list has at least one entry"
    assert all(w == w.strip() and w for w in deny_words())


def test_what_the_model_is_told_holds_no_denied_word(monkeypatch):
    words = deny_words()
    hits = {label: found(text, words) for label, text in texts(monkeypatch).items()}
    assert {label: h for label, h in hits.items() if h} == {}


@pytest.mark.parametrize("text, hit", [
    ("read the PLACEHOLDER-DENY-WORD-ONE logs", True),
    ("`placeholder-deny-word-one`:", True),
    ("placeholder-deny-word-ones", False),
    ("xplaceholder-deny-word-one", False),
])
def test_a_word_is_found_where_it_stands_alone(text, hit):
    assert bool(found(text, ["placeholder-deny-word-one"])) is hit
