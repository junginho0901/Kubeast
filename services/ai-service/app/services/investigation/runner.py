"""The worker and one investigation.

The worker runs only while features.alertInvestigation is on. It claims the
oldest queued row, asks auth-service for the investigator's token for that
cluster (and the alert's namespace), and runs the read-only tools through the
same path the chat uses — tool-server checks the token's ai.tool.* rights and
namespace, the cluster sees kubeast:investigator; alerts_inbox with_report, a stored
report, is refused to it (investigation/past.py). At most max_steps model calls;
the last one may call no tool, so it must answer (as HolmesGPT does) — the loop is
app.services.ai.tool_turn, which hands it to Claude Code on a Claude subscription.
The whole run is bounded by timeout_seconds. With rules, changes_first or
narrow_first on, the first message also holds the time windows counted from the
alert's start. With changes_first the server reads what changed in the change window and
with narrow_first anomaly_rank over the metrics window, as step 0 before the first model
call in that order (investigation/windows.py); the first message names each read, and its
answer follows that message as the call's tool result (tool_turn.server_calls), or on a
Claude subscription is in it between markers. With ai.ruleCards.investigations on,
the first message also holds, after those, at most two rule cards the alert's name and labels
pick (app/services/rule_cards.py); with ai.ruleCards.symptoms its summary and description too.
With any of rules, changes_first, narrow_first, evidence_check, ledger or call_paths on, each tool result
the model reads starts with its call number, step 0 being call 1 (investigation/numbers.py). With ai.refuseRepeatedReads a read
repeated within the run is not run again (app/services/ai/repeats.py). With
evidence_check or ledger on, the report ends with the rca block (investigation/rca.py):
the runner takes it out once, holds its causes to the run's calls (evidence_check,
investigation/evidence.py) and its hypotheses to their states (ledger,
investigation/ledger.py), asks once more without tools with every problem of both in
one message, and returns what it read as `result` (investigation/result.py). Its model
calls may then answer at rca.ANSWER_TOKENS, and the second ask is one more model call
than max_steps. With verdict on too, the block also says the outcome, which the same
check holds to the calls, and `result` has it with the server's lists of what was and
was not looked at (investigation/verdict.py). With ai.causeNaming on too, a main cause
that is the workload while the calls show what it reads changed is asked about in that
same one call (app/services/cause_object.py).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import timedelta
from typing import Any, Optional, Sequence
from urllib.parse import parse_qsl, urlencode

import httpx

from app.database import get_db_service, utcnow
from app.services import cause_object, model_uses, rule_cards
from app.services.ai import access as access_mod
from app.services.ai import cause_mode
from app.services.ai import charts
from app.services.ai import console_links
from app.services.ai import limits
from app.services.ai import tool_calls
from app.services.ai import tool_replay
from app.services.ai import tool_result_compact
from app.services.ai import tool_results
from app.services.ai.debug_dump import public_error, safe_error
from app.services.ai.model_errors import classify
from app.services.audit_target import tool_target
from app.services.audit_writer import audit_ready, fail_closed_enabled, write_audit
from app.services.ai import repeats as repeats_mod
from app.services.investigation import answers
from app.services.investigation import evidence
from app.services.investigation import prompt as inv_prompt
from app.services.investigation import settings as inv_settings
from app.services.investigation import inbox, incidents, skip_reasons, store
from app.services.investigation import service_context as inv_context
from app.services.investigation import ledger
from app.services.investigation import numbers
from app.services.investigation import past as inv_past
from app.services.investigation import rca
from app.services.investigation import result as inv_result
from app.services.investigation import verdict as inv_verdict
from app.services.investigation import webhook
from app.services.investigation import windows as inv_windows

log = logging.getLogger(__name__)

ACTOR_ID = "system"
ACTOR_EMAIL = "kubeast:investigator"
# A provider error can echo the key it was given (OpenAI: "Incorrect API key provided: sk-proj-…"), which the shared
# redaction does not know: any long opaque run is masked before the error is stored or audited.
_OPAQUE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_\-]{23,}")


def clean_error(err: Exception) -> str:
    return _OPAQUE.sub("[redacted]", public_error(err))[:300]
POLL_SECONDS = 15
SUMMARY_CHARS = 500
_USED = ("provider", "model", "prompt_tokens", "completion_tokens", "total_tokens")  # kept when the rest is refused


class InvestigationError(Exception):
    pass


async def fetch_token(cfg: inv_settings.InvestigationSettings, cluster: str, namespace: str) -> str:
    if not cfg.internal_token:
        raise InvestigationError("INTERNAL_API_TOKEN is not set")
    body = {"cluster_id": cluster}
    if namespace:
        body["namespace"] = namespace
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(cfg.token_url, json=body, headers={"X-Internal-Token": cfg.internal_token})
    if resp.status_code != 200:
        raise InvestigationError(f"investigator token refused by auth-service ({resp.status_code})")
    token = (resp.json() or {}).get("access_token") or ""
    if not token:
        raise InvestigationError("auth-service answered without a token")
    return token


def _service_of(resolved):
    from app.services.ai_service import AIService

    return AIService(
        provider=resolved.provider,
        model=resolved.model,
        base_url=resolved.base_url,
        api_key=resolved.api_key,
        extra_headers=resolved.extra_headers,
        tls_verify=resolved.tls_verify,
        ca_cert=resolved.ca_cert,
        options=resolved.options,
        installer_base_url=resolved.installer_base_url,
    )


async def _cause_conclusion():
    """The config chosen for the cause conclusion (app/services/ai/cause_conclusion.py) on a service of the run's own, as
    the run's model is; None without a choice."""
    from app.services.ai import cause_conclusion

    return await cause_conclusion.choice(_service_of)


async def build_service(cfg: inv_settings.InvestigationSettings, token: str, cluster: str):
    from app.services.model_config_service import resolve_model_config

    config_id: Optional[int] = None
    if cfg.model:
        db = await get_db_service()
        config_id = await store.model_config_id(db, cfg.model)
        if config_id is None:
            raise InvestigationError(f'model config "{cfg.model}" ({cfg.model_from}) not found')
    resolved = await resolve_model_config(config_id=config_id) if config_id is not None else await resolve_model_config()
    service = _service_of(resolved)
    service.cause_conclusion = _cause_conclusion  # read by a run in the cause question mode only
    service.update_authorization(f"Bearer {token}", cluster_name=cluster)
    return service


# A graph link's query names each panel's expression g0.expr, g1.expr, … (Prometheus, Thanos and the rulers made like them).
_EXPR_KEY = re.compile(r"g([0-9]{1,3})\.expr")


def rule_expressions(generator_url: str) -> list[str]:
    """The expressions an alert's generatorURL holds in its query — the text after its first "?" and before its "#" — in
    panel order. None for an empty value, text that is not a link, or a link of another form (a Grafana rule's page);
    the address is never read. tool-server's ruleExpressions is the same rule (tests/fixtures/alert_expr_cases.json)."""
    query = (generator_url or "").split("#", 1)[0].partition("?")[2]
    found: dict[int, str] = {}
    for key, value in parse_qsl(query):
        match = _EXPR_KEY.fullmatch(key)
        if match and value.strip():
            found.setdefault(int(match.group(1)), value.strip())
    return [found[n] for n in sorted(found)]


def alert_view(row) -> dict[str, Any]:
    """The alert as the model reads it. Of its generatorURL only the rule's expression goes, as `expr` (a list when the
    link holds several): the address of the server that sent the alert stays out. The screens read the stored row."""
    view: dict[str, Any] = {
        "alertname": row.alertname,
        "severity": row.severity,
        "namespace": row.namespace,
        "labels": row.labels or {},
        "annotations": row.annotations or {},
        "startsAt": row.starts_at.isoformat() + "Z" if row.starts_at else None,
    }
    exprs = rule_expressions(row.generator_url)
    if exprs:
        view["expr"] = exprs[0] if len(exprs) == 1 else exprs
    return view


async def link_for(cfg: inv_settings.InvestigationSettings, db, row) -> Optional[str]:
    """Where the audit summary's link goes: the alert's window in Alerts, which whoever reads the cluster can open, the
    report inside it. Without the alert's row, the report in Investigations, for those who hold that."""
    if not cfg.console_url:
        return None
    try:
        item = await inbox.row_of(db, row)
    except Exception as e:  # the link is not worth the run's audit row
        log.warning("investigation %s: no alert row for the link: %s", row.id, clean_error(e))
        item = None
    if item is None:
        return f"{cfg.console_url}/admin/investigations?id={row.id}"
    return f"{cfg.console_url}/alerts?{urlencode({'cluster': row.cluster, 'alert': item.id})}"


def used_fields(progress: dict[str, Any]) -> dict[str, Any]:
    """What a run that failed had used: the provider and model it built and the tokens its model calls reported."""
    usage = progress.get("usage") or {}
    out: dict[str, Any] = {k: progress[k] for k in ("provider", "model") if progress.get(k)}
    if usage.get("seen"):
        out.update(prompt_tokens=usage["prompt_tokens"], completion_tokens=usage["completion_tokens"], total_tokens=usage["total_tokens"])
    return out


async def settle(service, messages: list[dict[str, Any]], answer: str, *, tool_log: list[dict[str, Any]],
                 reads: Optional[list], same_as: dict[int, int], row, cfg, remaining, usage: dict[str, Any],
                 progress: dict[str, Any], finish_reason: str = "",
                 tool_results: Sequence[str] = (), tools: Sequence[dict] = (),
                 facts: Optional[inv_verdict.Facts] = None) -> tuple[str, dict[str, Any], int]:
    """The rca block, once for evidenceCheck and ledger (investigation/rca.py): (the report to keep, the row's
    `result`, the model calls it added — 0 or 1).

    The answer is split once and the checks of the switches that are on read that one block. While one finds a
    problem, one model call that may call no tool asks for the report again with every problem of both in one message; its
    answer replaces the first only when it has a report with a heading before a block that can be read, and is checked
    the same way. A
    second call that fails or finds the time up leaves the first answer. With ai.causeNaming on, a main cause that is the
    workload while the calls show what it reads changed (app/services/cause_object.py) is asked about in that same call, or
    in that one call alone when no other check found a problem. With evidenceCheck the causes still not
    shown are listed under the report; with the ledger the hypotheses stay in `result` with their reasons. Each switch
    leaves its counts in `progress` for the run's audit row (`evidence`, `ledger`, `verdict`). `facts` (given with
    verdict on): what the run's calls answered, which the outcome's lists are made of; an outcome the calls do not hold
    is named under the report. `finish_reason`: the provider's for the answer. `tool_results`: a subscription's
    (ToolTurn.results), which its messages do not hold, so the second ask carries them as the closing call does.
    `tools`: the turn's, for answer_once and the outcome's lists."""
    from app.services.ai.tool_turn import answer_once, tool_results_text

    verdict_on = facts is not None
    alert = inv_verdict.alert_of(row.labels, row.namespace) if verdict_on else None

    def check(text: str, finish: str) -> rca.Checked:
        return rca.check(text, tool_log=tool_log, reads=reads, alert_start=row.starts_at, evidence=cfg.evidence_check,
                         ledger=cfg.ledger, finish_reason=finish, alert=alert, edges=cfg.edge_gap)

    first = kept = check(answer, finish_reason)
    # ai.causeNaming: a main cause that is the workload while the calls show what it reads changed (app/services/cause_object.py)
    naming = (cause_object.check(first.block, [(r.tool, r.args, "" if r.failed else r.text) for r in reads], start=row.starts_at)
              if cfg.cause_naming and first.status == "ok" and reads is not None else None)
    asked = ask_failed = False
    if first.failures or naming is not None:
        asked = True
        ask = rca.ask_again(first, rca.rows(tool_log, same_as, facts.none_held if facts is not None else ()),
                            evidence=cfg.evidence_check, ledger=cfg.ledger, verdict=verdict_on)
        if naming is not None:  # in the same one ask, before what the other checks found
            ask = cause_object.ask(naming) + ("\n\n" if first.failures else "") + ask
        if tool_results:
            ask = tool_results_text(tool_results) + "\n\n" + ask
        try:
            second, second_finish = await answer_once(
                service, messages + [{"role": "assistant", "content": answer}, {"role": "user", "content": ask}],
                remaining=remaining, lane="investigation", usage=usage, answer_tokens=rca.ANSWER_TOKENS, tools=tools)
        except Exception as e:  # the model or the clock: the first answer stands
            log.warning("investigation %s: the second ask failed: %s", row.id, clean_error(e))
            second, second_finish, ask_failed = "", "", True
        if second:
            again = check(second, second_finish)
            if again.status == "ok" and rca.has_report(second):  # a block alone, or with words around it, is no report
                kept = again
    report = kept.report
    if naming is not None:
        # counts only: the changed objects found, and whether the kept block names one of them
        progress["cause_naming"] = {"changes": len(naming.changes), "asked_again": True, "ask_failed": ask_failed,
                                    "names_after": cause_object.names_one(kept.block, naming)}
    if cfg.evidence_check:
        # unverified: the causes listed under the report; None when the kept report has no block to check
        progress["evidence"] = {"block": first.status, "causes": first.causes, "unsupported": len(first.cause_problems),
                                "asked_again": asked, "ask_failed": ask_failed, "block_after": kept.status,
                                "causes_after": kept.causes,
                                "unverified": len(kept.cause_problems) if kept.status == "ok" else None}
        if kept.status != "ok" or kept.cause_problems:
            report += evidence.note(kept.status, kept.cause_problems, cfg.language)
    if cfg.ledger:
        # the kept hypotheses counted and the failure kinds of both answers, no text
        progress["ledger"] = ledger.counts(kept.hypotheses, asked_because=first.failures, failures=kept.failures,
                                           asked_again=asked, ask_failed=ask_failed)
    outcome = None
    if facts is not None:
        outcome = inv_verdict.shape(kept.block, kept.outcome, tool_log, facts,
                                    [(t.get("function") or {}).get("name") for t in tools])
        progress["verdict"] = inv_verdict.counts(outcome, asked_because=first.failures, failures=kept.failures)
        report += inv_verdict.note(kept.outcome, cfg.language)
    result = inv_result.shape(kept.block, kept.status, tool_log, kept.hypotheses, asked_again=asked, ask_failed=ask_failed,
                              failures=kept.failures, cause_problems=kept.cause_problems if cfg.evidence_check else None,
                              checks={"evidence": cfg.evidence_check, "ledger": cfg.ledger}, verdict=outcome)
    if facts is not None:  # the model's text in them can hold a lone surrogate, which the row could not take
        report, result = inv_verdict.writable(report), inv_verdict.writable(result)
    return report, result, int(asked)


async def investigate(cfg: inv_settings.InvestigationSettings, row, progress: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """Run one investigation; return the fields to store. Raises on failure — `progress` then holds what it had used
    (the provider, the model and the model calls' usage), for used_fields."""
    from app.services.ai import formatters
    from app.services.ai import permissions as perm
    from app.services.ai import usage as usage_acct
    from app.services.ai.streaming import tool_outcome
    from app.services.ai import cause_conclusion
    from app.services.ai.tool_turn import ANSWER_TOKENS, run_tool_turn, server_calls, tool_results_text
    from app.services.ai.tools import anomaly_rank_on
    from app.services.ai_service import ToolContext
    from app.services.tool_whitelists import READONLY_TOOL_NAMES, readonly_tool_filter

    progress = progress if progress is not None else {}
    progress["usage"] = usage_acct.new_turn_usage()
    deadline = time.monotonic() + cfg.timeout_seconds
    # The investigator reads the cluster (logs included) as the system; it does so only when the reads are recorded.
    if not (await audit_ready())[0]:
        raise InvestigationError("audit log unavailable: not investigated")

    def remaining() -> float:
        left = deadline - time.monotonic()
        if left <= 0:
            raise InvestigationError(f"timed out after {cfg.timeout_seconds}s")
        return left

    token = await asyncio.wait_for(fetch_token(cfg, row.cluster, row.namespace), timeout=remaining())
    service = await build_service(cfg, token, row.cluster)
    # beside the run, not before it: run_one takes the answer when the run ends (investigation/service_context.py)
    reading = inv_context.start(row, token, incident=incidents.is_incident_investigation(row))
    if reading is not None:
        progress["service_context"] = reading
    progress.update(provider=service.provider or "", model=service.model or "")
    from app.services.ai import features as feature_gate
    # read once: the tools offered and what is said of those left out come from one answer
    said, stores_unread = None, False
    if (k8s := getattr(service, "k8s_service", None)) is not None:
        said = service.read_features = await feature_gate.fetch_features(k8s, getattr(service, "cluster_name", None) or row.cluster)
        # a store's tool left out because /features did not say is not a store the cluster lacks
        stores_unread = said is None or any((said.get(k) or {}).get("clustersUnread") for k in ("logSearch", "traceStore"))
    # no graph is drawn under a report
    tools = charts.without_graphs(await feature_gate.gate_tools(readonly_tool_filter(service._get_tools_definition()), service))
    # ai.causeMode: at most cause_mode.TOOL_LIMIT of them, the axes the run's calls read and the checks of the report
    # against them (app/services/ai/cause_mode.py)
    cause = cause_mode.investigation_turn(tools, start=row.starts_at, naming_after=cfg.cause_naming and rca.on(cfg),
                                          grant=cause_mode.grant_of(service),
                                          language=inv_prompt.LANGUAGES.get(cfg.language, ""),
                                          symptom=" ".join(str(v) for v in (row.alertname, *[(row.annotations or {}).get(k) for k in ("summary", "description")]) if v)) if cfg.cause_mode and tools else None
    limits.mark_cause(service, cause is not None)  # its results are cut at the cause mode's length (limits.py)
    if cause is not None:
        tools = cause.tools
    context = ToolContext(session_id=f"investigation:{row.id}")
    # ai.ruleCards.investigations: at most two cards the alert's name and labels pick, after step 0 in the first message.
    card_settings = rule_cards.load()
    cards, kinds = rule_cards.investigation_cards(card_settings, alertname=row.alertname, labels=row.labels, tools=tools,
                                                  annotations=row.annotations)
    if card_settings.investigations:
        progress["rule_cards"] = kinds
    tool_log: list[dict[str, Any]] = []
    repeats = repeats_mod.RepeatGuard() if repeats_mod.enabled() else None
    verdict_on = inv_verdict.on(cfg)
    # What each call returned to the model, by its place in tool_log, for the evidence check, the outcome's and, with the
    # block, the cause-naming check (app/services/cause_object.py); kept only while the run lasts, as `facts` is (what the
    # outcome's lists are made of).
    reads: Optional[list[evidence.Read]] = (
        [] if cfg.evidence_check or verdict_on or (cfg.cause_naming and rca.on(cfg)) else None)
    facts = inv_verdict.Facts() if verdict_on else None
    same_as: dict[int, int] = {}  # a refused repeat's number → the number of the call it repeated
    numbered = numbers.on(cfg)  # each result the model reads starts with its call number
    # Step 0's answers the model reads as tool results after the first message: (tool, arguments, the text it reads).
    step_zero: list[tuple[str, dict, str]] = []
    on_subscription = getattr(service, "provider", None) == "claude-code"

    async def call_tool(name: str, args: dict, step: int) -> tuple[str, Any, dict[str, Any]]:
        """The text the model reads, the tool's own answer (None when it did not run) and the call's log entry."""
        entry: dict[str, Any] = {"tool": name, "args": args, "step": step}
        ran, raw = False, None
        formatted_for_record: Optional[str] = None  # the pretty text of an answer, for ai.toolResultsCompact's record
        kept = False  # the answer was one the run's cache still held
        status: Optional[str] = None  # the tool's own, as its answer gives it
        seen = None
        if args is None:  # arguments that could not be read (tool_calls.read_args): not run, and still a call on record
            args = entry["args"] = {}
            result = tool_calls.unreadable_result()
            entry["error"] = tool_calls.UNREADABLE_ARGS
            outcome = tool_calls.outcome_of(result, tool_outcome(result))
        # anomaly_rank with its switch off is refused as before it was a read-only tool
        elif name not in READONLY_TOOL_NAMES or (name == "anomaly_rank" and not anomaly_rank_on()):
            result = json.dumps({"error": f"'{name}' is not a read-only tool; investigations only read"})
            entry["error"] = "not a read-only tool"
            outcome = tool_calls.REFUSED
        elif inv_past.asks_for_report(name, args):  # a stored report is no read of the cluster (investigation/past.py)
            access_mod.reset(service)
            result = json.dumps({"error": inv_past.NO_REPORT})
            entry["error"] = "reports of earlier investigations are not read here"
            outcome = tool_calls.REFUSED
        elif repeats is not None and (seen := repeats.earlier(name, args)) is not None:
            # The same read answered earlier in this run: not run again, the model is told where its answer is.
            access_mod.reset(service)
            result = repeats_mod.refusal(seen, repeats.age(seen), scope="investigation", numbered=numbered)
            entry["repeat_of"] = seen.step
            if numbered and seen.call is not None:
                entry["repeat_of_call"] = seen.call  # the number the model read that call under
            if seen.call is not None and tool_log[seen.call - 1].get("no_log"):
                entry["no_log"] = True  # as the call it repeats: no line was read
            outcome = tool_calls.REPEATED
        elif not (await audit_ready())[0]:
            result = json.dumps({"status": "audit_unavailable"})
            entry["error"] = "audit unavailable"
            outcome = tool_calls.REFUSED
        else:
            ran = True
            access_mod.reset(service)
            try:
                raw = await asyncio.wait_for(service._execute_function_with_context(name, args, context), timeout=remaining())
                formatted, _is_json, _is_yaml = formatters._format_tool_result(name, args, raw)
                formatted_for_record = formatted
                for_model, compacted = tool_result_compact.model_text(formatted, _is_json)  # ai.toolResultsCompact
                result = formatters._truncate_tool_result_for_llm(for_model, limits.tool_result_chars(service), tool=name, compact=compacted)
                entry["result_chars"] = len(formatted)
                # a refusal or an error the tool answered with, read as the chat reads it; with the verdict on a raw-text
                # tool's answer is what a container or the cluster wrote (a replay's own refusal aside)
                if verdict_on and name in tool_results.RAW_TEXT_TOOLS and tool_replay.call_fields(service, True).get("replay_hit", True):
                    problem, status = answers.raw_outcome(name, raw)
                else:
                    _outcome, problem, status = tool_outcome(raw)
                if problem:
                    entry["error"] = problem
                elif answers.no_log(name, raw):
                    entry["no_log"] = True  # the call was made and no line was read: it shows nothing
                outcome = tool_calls.outcome_of(raw, ("failure" if problem else "success", problem, status))
            except InvestigationError:
                raise
            except Exception as e:  # a tool error is the model's to read, not the end of the run
                result = json.dumps({"error": clean_error(e)})
                entry["error"] = clean_error(e)
                outcome = tool_calls.ERROR
            kept = ran and getattr(service, "answered_from_cache", False) is True
            if (access := access_mod.of_call(service, name)) is not None:
                entry["access"] = access
            if (requests := access_mod.requests_of_call(service)) is not None:
                entry["requests"] = requests
            try:  # "Open in Explore" beside the call: made from its arguments, read by no model, none when it cannot be made
                if explore := await console_links.explore_links(service, name, args, raw, viewer=False):
                    entry["explore_links"] = explore
            except Exception as e:
                log.warning("No Explore link for %s: %s", name, safe_error(e))
        entry.update(tool_replay.call_fields(service, ran))
        tool_log.append(entry)
        number = len(tool_log)  # the call's number, before another call can append
        if seen is not None and seen.call is not None:
            same_as[number] = seen.call
        read = None
        if reads is not None:
            read = evidence.Read(name, args, same_as=seen.call if seen is not None else None)
            reads.append(read)
        target = tool_target(name, args)
        stored = await write_audit(
            action="ai.tool.call",
            actor_user_id=ACTOR_ID,
            actor_email=ACTOR_EMAIL,
            target_type=target.type,
            target_id=target.id,
            namespace=target.namespace or row.namespace or None,
            cluster=perm.effective_cluster(service),
            after={
                "investigation_id": row.id,
                "tool": name,
                "iteration": step,
                "resource_type": args.get("resource_type"),
                "redacted": getattr(service.tool_server, "last_redacted", None),
                "access": entry.get("access"),
                "requests": entry.get("requests"),
                **({"cached": True} if kept else {}),
                **tool_replay.call_fields(service, ran),
                # the call this one repeated (ai.refuseRepeatedReads), its iteration and with call numbers its number:
                # not run, nothing read
                **{k: entry[k] for k in ("repeat_of", "repeat_of_call") if k in entry},
            },
            result="failure" if entry.get("error") else "success",
            error=entry.get("error"),
        )
        if stored is False and ran and fail_closed_enabled():
            # As on the screens, a read nobody could find later gives no answer.
            entry["error"] = "audit unavailable"
            result = json.dumps({"status": "audit_unavailable"})
            outcome = tool_calls.REFUSED
        tool_calls.counted(name, outcome)
        if cause is not None:
            cause.called(name, args, ok=ran and not entry.get("error"), step=step, text=result)
            cause.note_result(name, result, formatted_for_record, limits.tool_result_chars(service))
        if repeats is not None and ran and not entry.get("error"):
            repeats.note(name, args, step=step, call=number)
        if read is not None:
            read.failed = bool(entry.get("error")) or (not ran and seen is None)
            read.text = answers.log_text(name, result) if ran and not read.failed and not entry.get("no_log") else ""
        if facts is not None and ran and not entry.get("error"):
            facts.note(number, name, args, raw, status)
            if read is not None:
                read.nothing = facts.held_none(number)
        return result, raw, entry

    def number_of(entry: dict[str, Any]) -> int:
        """The call's place in tool_calls, from 1: the number the rca block gives it."""
        return next(i for i, e in enumerate(tool_log, 1) if e is entry)

    async def run_tool(name: str, args: dict, step: int) -> str:
        text, _raw, entry = await call_tool(name, args, step)
        return numbers.tag(number_of(entry), text) if numbered else text

    async def changes_first(windows: inv_windows.Windows) -> str:
        """Step 0: the changes view through the same call as the model's (rights, masking, limits, audit row), no model
        step spent. Without it the investigation goes on and the report says why."""
        nonlocal unused
        offered = {(t.get("function") or {}).get("name") for t in tools}
        if inv_windows.CHANGES_TOOL not in offered:
            unused = f"{inv_windows.CHANGES_TOOL} is not offered to this investigation"
            return inv_prompt.no_changes_block(unused)
        args = inv_windows.changes_args(windows, row.namespace)
        text, raw, entry = await call_tool(inv_windows.CHANGES_TOOL, args, 0)
        if entry.get("error"):
            unused = f"{inv_windows.CHANGES_TOOL} answered: {entry['error']}"
        elif not inv_windows.is_changes_answer(raw):
            unused = f"{inv_windows.CHANGES_TOOL} did not answer the {inv_windows.CHANGES_VIEW} view"
        if unused:
            return inv_prompt.no_changes_block(unused)
        text = numbers.tag(number_of(entry), text) if numbered else text
        if on_subscription:
            return inv_prompt.changes_block(text, args)
        if cause is not None:
            cause.recut(inv_windows.CHANGES_TOOL, text, limits.tool_result_chars(service))
        step_zero.append((inv_windows.CHANGES_TOOL, args, text))
        return inv_prompt.changes_call(args)

    async def narrow_first(windows: inv_windows.Windows) -> str:
        """Step 0, after the changes: anomaly_rank over the metrics window of the alert's namespace through the same call,
        one call, its own bounds (store queries, seconds, the answer's size) kept by k8s-service and tool-server."""
        nonlocal unnarrowed
        offered = {(t.get("function") or {}).get("name") for t in tools}
        if inv_windows.NARROW_TOOL not in offered:
            unnarrowed = f"{inv_windows.NARROW_TOOL} is not offered to this investigation"
        elif not anomaly_rank_on():  # call_tool refuses it
            unnarrowed = f"ANOMALY_RANK_ENABLED is off in ai-service, so {inv_windows.NARROW_TOOL} is refused"
        elif not row.namespace:
            unnarrowed = "the alert names no namespace"
        if unnarrowed:
            return inv_prompt.no_narrowing_block(unnarrowed)
        args = inv_windows.narrow_args(windows, row.namespace)
        text, raw, entry = await call_tool(inv_windows.NARROW_TOOL, args, 0)
        if entry.get("error"):
            unnarrowed = f"{inv_windows.NARROW_TOOL} answered: {entry['error']}"
        elif not inv_windows.is_narrowing_answer(raw):
            unnarrowed = f"{inv_windows.NARROW_TOOL} did not answer with findings"
        if unnarrowed:
            return inv_prompt.no_narrowing_block(unnarrowed)
        text = numbers.tag(number_of(entry), text) if numbered else text
        if on_subscription:
            return inv_prompt.narrowing_block(text, args)
        if cause is not None:
            cause.recut(inv_windows.NARROW_TOOL, text, limits.tool_result_chars(service))
        step_zero.append((inv_windows.NARROW_TOOL, args, text))
        return inv_prompt.narrowing_call(args)

    first: list[str] = []
    unused = ""  # why step 0 gave nothing to use
    unnarrowed = ""  # why step 0's narrowing gave nothing to use
    if cfg.rules or cfg.changes_first or cfg.narrow_first:
        windows = inv_windows.of(row.starts_at, utcnow(), cfg)
        first.append(inv_windows.describe(windows, cfg))
        if cfg.changes_first:
            first.append(await changes_first(windows))
        if cfg.narrow_first:
            first.append(await narrow_first(windows))
    if cards:
        first.append(cards)
    from app.services.ai import read_scope  # ai.causeReadScope: its rule, its record and the report's last lines
    from app.services.ai import trace_first  # ai.causeTraceFirst: its rule where a trace search is offered

    system = inv_prompt.system_prompt(cluster=row.cluster, namespace=row.namespace, language=cfg.language, rules=cfg.rules,
                                      stores_unread=stores_unread,
                                      call_paths=cfg.call_paths, verdict=verdict_on, fault_onset=cfg.fault_onset,
                                      go_on=verdict_on or cfg.tool_result_details,
                                      # the token of an alert with a namespace is limited to it, and get_node_metrics
                                      # spans the cluster, so such a token is refused it (permissions.CLUSTER_WIDE_TOOLS)
                                      node_neighbors=cfg.node_neighbors and not row.namespace,
                                      # the token holds what its screen asks only with the switch (auth-service)
                                      network_policies=cfg.network_policy and inv_prompt.NETWORK_POLICY_TOOL in
                                      {(t.get("function") or {}).get("name") for t in tools},
                                      **({"cause_mode": True, "cause_rules": cause.outside_rule()
                                          + trace_first.rule_for(cause.offered)
                                          + (read_scope.INVESTIGATION_RULE if read_scope.on() else "")} if cause is not None
                                         else {}))
    if rca.on(cfg):
        tail = rca.instruction(evidence=cfg.evidence_check, hypotheses=cfg.ledger, verdict=verdict_on, naming=cfg.cause_naming,
                               edges=cfg.edge_gap)
    else:
        tail = numbers.NOTE if numbered else ""
    if incidents.is_incident_investigation(row):  # a person's "Investigate incident": the alerts grouped, not one alert
        _, grouped = await incidents.members_of_investigation(await get_db_service(), row)
        if not grouped:
            raise InvestigationError("the incident has no alerts left")
        first_message = inv_prompt.incident_message(
            cluster=row.cluster, alerts=[alert_view(m) for m in grouped], total=len(grouped), context="\n\n".join(first),
            numbers=getattr(service.tool_server, "numbers", None))
    else:
        first_message = inv_prompt.alert_message(
            cluster=row.cluster, alert=alert_view(row), context="\n\n".join(first),
            numbers=getattr(service.tool_server, "numbers", None))
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system + tail},
        {"role": "user", "content": first_message},
        *server_calls(service, step_zero),
    ]
    final_message = inv_prompt.final_step_message(cfg.rules) + (rca.FINAL_NOTE if rca.on(cfg) else "")
    # With the block the answer is longer: every call may answer at rca.ANSWER_TOKENS (the model's own limit first).
    longer = {"answer_tokens": rca.ANSWER_TOKENS} if rca.on(cfg) else {}
    turn = await run_tool_turn(service, messages, tools, run_tool, max_steps=cfg.max_steps, final_message=final_message,
                               remaining=remaining, lane="investigation", usage=progress["usage"], **longer,
                               unreadable=lambda name, step: run_tool(name, None, step),
                               **({"cause": cause} if cause is not None else {}))
    usage = turn.usage
    answer, steps, extra, finish_reason = turn.answer, turn.steps, {}, turn.finish_reason
    # A config chosen for the cause conclusion writes the report from the same messages, in one call; the report the loop
    # ended with stands when it cannot (app/services/ai/cause_conclusion.py). Later asks about the report go to its writer.
    # On a Claude subscription the messages hold none of the turn's tool results: the call gets them as its closing call does.
    conclusion = await cause_conclusion.start(service, cause, results_apart=on_subscription)
    writer, written_from = service, messages
    if conclusion is not None and conclusion.runs and cause_conclusion.due(cause):
        read = tool_results_text(turn.results) + "\n\n" if on_subscription and turn.results else ""
        text = await conclusion.write(messages, closing=read + final_message, tools=tools, usage=usage,
                                      answer_tokens=longer.get("answer_tokens", ANSWER_TOKENS), remaining=remaining,
                                      draft=answer, turn=cause, lane="investigation")
        steps += 1
        if text:
            answer, finish_reason, writer, written_from = text, conclusion.finish_reason, conclusion.writer, conclusion.sent
    if conclusion is not None:
        progress["cause_conclusion"] = conclusion.record(usage)
    if not answer:
        raise InvestigationError("the model returned no report")
    if cause is not None:
        cause.keep(answer)  # ai.causeMode: the checks the report the loop ended with still fails
    # the report itself stopped at the answer length; with a check on, the one kept after the second ask
    cut = finish_reason == "length" and (not rca.on(cfg) or not rca.cut_inside(answer))
    if rca.on(cfg):
        before = dict(usage)
        answer, extra["result"], asked = await settle(writer, written_from, answer, tool_log=tool_log, reads=reads,
                                                      same_as=same_as, row=row, cfg=cfg, remaining=remaining,
                                                      usage=usage, progress=progress, finish_reason=finish_reason,
                                                      # the conclusion's request holds them already
                                                      tool_results=turn.results if writer is service else (), tools=tools,
                                                      facts=facts)
        steps += asked
        cut = cut and extra["result"]["status"] == "cut"
        if conclusion is not None and conclusion.wrote:
            conclusion.took(before, usage)  # the second ask went to the model that wrote the report
        if cause is not None and isinstance(extra["result"], dict):
            extra["result"]["cause_axes"] = cause.record()  # ai.causeMode: the axes read, tried and left
            extra["result"]["cause_checks"] = cause.record_checks()  # and the checks the notes named and the report fails
            if read_scope.on():
                extra["result"]["cause_read_scope"] = read_scope.usage_or_none(cause.calls)
    if conclusion is not None:
        progress["cause_conclusion"] = conclusion.record(usage)
        if isinstance(extra.get("result"), dict):
            extra["result"]["cause_conclusion"] = progress["cause_conclusion"]
    scope = read_scope.section_or_empty(cause.calls, korean=inv_prompt.LANGUAGES.get(cfg.language, cfg.language) == "Korean") \
        if cause is not None and read_scope.on() else ""
    if cause is not None and read_scope.on():  # the section is the server's alone: the report's own head lines go, an empty section's too
        answer = read_scope.without_heads(answer)
    if cut:
        answer += inv_prompt.cut_note(cfg.language)
        extra["cut"] = True
    return {
        "report": answer + (inv_prompt.step_zero_note(unused, cfg.language) if unused else "")
        + (inv_prompt.narrowing_note(unnarrowed, cfg.language) if unnarrowed else "")
        + ("\n\n" + scope if scope else ""),
        "tool_calls": inv_verdict.writable(tool_log) if verdict_on else tool_log,
        "iterations": steps,
        "provider": service.provider or "",
        "model": service.model or "",
        "prompt_tokens": usage["prompt_tokens"] if usage["seen"] else None,
        "completion_tokens": usage["completion_tokens"] if usage["seen"] else None,
        "total_tokens": usage["total_tokens"] if usage["seen"] else None,
        **extra,
    }


CUT_ERROR = "the report was cut at the model's answer length: it is incomplete"


async def run_one(cfg: inv_settings.InvestigationSettings, db, row) -> str:
    started = time.monotonic()
    status, fields, error = "done", {}, ""
    progress: dict[str, Any] = {}
    try:
        fields = await investigate(cfg, row, progress)
    except asyncio.CancelledError:
        if "service_context" in progress:
            progress["service_context"].cancel()
        raise
    except asyncio.TimeoutError:
        status, error = "failed", f"timed out after {cfg.timeout_seconds}s"
    except InvestigationError as e:
        status, error = "failed", str(e)
    except Exception as e:  # model or network failure: record it, keep the worker alive
        log.exception("investigation %s failed", row.id)
        status, error = "failed", f"{type(e).__name__}: {clean_error(e)}"
        refusal = classify(e)
        if refusal.blocks:  # credit, the key, a usage window: store.pause_reason holds the next runs back
            lifts = f", until {refusal.retry_at:%Y-%m-%dT%H:%M:%S}Z" if refusal.retry_at else ""
            error = f"{store.REFUSAL_PREFIX}{refusal.kind}{lifts}): {error}"
    if status == "failed":  # the tokens used before it failed count in the daily budget and AI usage too
        fields = used_fields(progress)
    elif fields.pop("cut", False):  # the report is kept, but the run is not done
        status, error = "failed", CUT_ERROR
    if "service_context" in progress:  # a failed run keeps it too
        declared = await progress["service_context"]
        if declared:
            fields["service_context"] = declared
    duration_ms = int((time.monotonic() - started) * 1000)
    calls, iterations = len(fields.get("tool_calls") or []), fields.get("iterations")
    try:
        await store.finish(db, row.id, status=status, error=error, **fields)
    except Exception as e:  # the row refused what the run wrote: failed (a failed run keeps its error), tokens counted
        log.exception("investigation %s: the run's fields could not be stored", row.id)
        if status == "done":
            error = f"the run's fields could not be stored: {type(e).__name__}: {clean_error(e)}"
        status, fields = "failed", {k: v for k, v in fields.items() if k in _USED}
        await store.finish(db, row.id, status=status, error=error, **fields)
    report = store.without_nul(fields.get("report") or "")
    link = await link_for(cfg, db, row)
    await write_audit(
        action="ai.investigation.run",
        actor_user_id=ACTOR_ID,
        actor_email=ACTOR_EMAIL,
        target_type="alert",
        target_id=row.fingerprint,
        namespace=row.namespace or None,
        cluster=row.cluster,
        result="success" if status == "done" else "failure",
        error=error or None,
        after={
            "investigation_id": row.id,
            "alertname": row.alertname,
            "severity": row.severity,
            "status": status,
            "provider": fields.get("provider"),
            "model": fields.get("model"),
            "prompt_tokens": fields.get("prompt_tokens"),
            "completion_tokens": fields.get("completion_tokens"),
            "total_tokens": fields.get("total_tokens"),
            "tool_calls": calls,
            "iterations": iterations,
            "duration_ms": duration_ms,
            "summary": report[:SUMMARY_CHARS],
            "link": link,
            # the person who asked for it in the Alerts inbox (ai.investigation.request); None for the webhook's
            "requested_by": getattr(row, "requested_by", "") or None,
            # features.alertInvestigation.evidenceCheck: what the check of the report's causes found (counts only)
            **({"evidence": progress["evidence"]} if progress.get("evidence") else {}),
            # features.alertInvestigation.ledger: the hypotheses by state and why it asked again (counts, kind names)
            **({"ledger": progress["ledger"]} if progress.get("ledger") else {}),
            # features.alertInvestigation.verdict: the outcome kept and said, why it asked again, the lists' lengths
            **({"verdict": progress["verdict"]} if progress.get("verdict") else {}),
            # ai.causeNaming: the changed objects the block's check found and whether the kept block names one (counts only)
            **({"cause_naming": progress["cause_naming"]} if progress.get("cause_naming") else {}),
            # ai.ruleCards.investigations: the kinds of the cards in the first message (not their text); absent when off
            **({"rule_cards": progress["rule_cards"]} if "rule_cards" in progress else {}),
            # a config chosen for the cause conclusion: who wrote the report and why, each model's share of the tokens
            **({"cause_conclusion": progress["cause_conclusion"]} if progress.get("cause_conclusion") else {}),
        },
    )
    log.info("investigation %s %s in %dms", row.id, status, duration_ms)
    return status


async def claim_refusal(cfg: inv_settings.InvestigationSettings, db, row, now) -> str:
    """Why a row the worker took does not run now, or "": its kind was switched off, the model provider refused since
    it was queued, or its kind's daily token budget was spent since. The rows queued before it ran first and count
    by now, so the budget holds to within the one run that crosses it (per worker)."""
    manual = bool(getattr(row, "requested_by", ""))
    if not (cfg.manual if manual else cfg.automatic):
        return skip_reasons.switched_off(manual)
    reason = await store.pause_reason(db, cfg.provider_pause_minutes, now, manual=manual, chart_model=cfg.model)
    if reason:
        return reason
    budget = cfg.manual_daily_token_budget if manual else cfg.daily_token_budget
    if budget and await store.tokens_since(db, store.day_start(now), manual=manual) >= budget:
        return skip_reasons.manual_daily_token_budget(budget) if manual else skip_reasons.daily_token_budget(budget)
    # the engine's half is looked at again here: tokens count once a run has ended, so rows queued together all passed
    if budget and not manual and await store.tokens_since(db, store.day_start(now), engine=True) >= budget // 2 \
            and await store.engine_sent(db, row.cluster, row.fingerprint):
        return skip_reasons.engine_daily_token_budget(budget // 2)
    return ""


async def fail_stale(cfg: inv_settings.InvestigationSettings, db) -> int:
    """Running rows older than the time limit belong to a process that stopped."""
    return await store.fail_stale_running(db, utcnow() - timedelta(seconds=cfg.timeout_seconds + 60))


async def requeue_on_stop(db, inv_id: str) -> None:
    """Puts a row the stopping worker held back in the queue, or ends it failed when it went back once already
    (store.requeue_or_fail), within REQUEUE_SECONDS."""
    try:
        outcome = await asyncio.wait_for(store.requeue_or_fail(db, inv_id), timeout=REQUEUE_SECONDS)
        log.info("investigation %s %s: ai-service is stopping", inv_id, outcome or "unchanged")
    except Exception:
        log.exception("investigation %s: could not put it back in the queue; fail_stale ends it after its time limit", inv_id)


# The requeue's share of the shutdown: the lifespan waits for the worker WORKER_STOP_SECONDS (main.py).
REQUEUE_SECONDS = 3


async def worker(stop: asyncio.Event) -> None:
    log.info("alert investigation worker started")
    while not stop.is_set():
        cfg = inv_settings.load()
        try:
            db = await get_db_service()
            await fail_stale(cfg, db)
            row = await store.claim_next(db)
        except Exception:
            log.exception("investigation worker: queue unavailable")
            row = None
        if row is not None:
            try:
                reason = await claim_refusal(cfg, db, row, utcnow())
                if reason:  # queued before the provider refused or the budget was spent: it would cross it too
                    await store.skip(db, row.id, reason)
                else:
                    try:
                        await run_one(await model_uses.run_settings(db, cfg, row), db, row)
                    except asyncio.CancelledError:
                        # ai-service is stopping (lifespan): give the row back instead of leaving it running until fail_stale.
                        await requeue_on_stop(db, row.id)
                        raise
            except Exception:  # the store or the audit refused the run's end: fail_stale fails the row, the next ones run
                log.exception("investigation %s: not finished", row.id)
            continue
        webhook.wake.clear()
        try:
            await asyncio.wait_for(webhook.wake.wait(), timeout=POLL_SECONDS)
        except asyncio.TimeoutError:
            pass
    log.info("alert investigation worker stopped")
