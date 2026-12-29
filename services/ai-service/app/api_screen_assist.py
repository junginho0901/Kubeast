"""/api/v1/ai/screen-assist — the dashboards editor's AI help, one model call per request, made when a person presses a button.

Who: whoever holds `ai.tool.dashboards_assist` and reads the dashboards (`resource.dashboard.read`) on the cluster the
request names in X-Cluster-Name, and, for the tasks that change the draft, changes them (`resource.dashboard.write`); the
dashboards module must be on (MODULES_ON), else 404, so a cluster without it sees no new route, prompt or call. The
model never picks the cluster. Nothing is saved: the answer's actions go to the draft on the screen, and each is one
`ai.screen_action` row (a dropped one a failure row). See app/services/ai/screen_assist.py.
"""

from __future__ import annotations

import json
import time
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator

from app.security import TokenPayload, bearer_or_cookie, require_auth
from app.services.ai import budget as budget_mod
from app.services.ai import dashboard_builder, dashboard_plan
from app.services.ai import facts as facts_mod
from app.services.ai import module_ai_tools, screen_assist as sa
from app.services.ai import screen_assist_scope as scope
from app.services.ai import usage as usage_acct
from app.services.audit_writer import AuditUnavailable, require_audit_ready, write_audit

router = APIRouter()

# The `phase` of this help's ai.chat.complete rows, beside `chat` and `optimization`.
PHASE = "screen_assist"

# What a screen may send in a field that has no list of its own, each kept small: a name is at most 200 characters.
_SMALL_JSON = 4096


def _small(value: Any, what: str) -> Any:
    if value is not None and len(json.dumps(value, ensure_ascii=False, default=str)) > _SMALL_JSON:
        raise ValueError(f"{what} is too large")
    return value


class QueryState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref_id: str = Field(max_length=facts_mod.REF_MAX)
    store: str = Field("prometheus", max_length=16)
    # the store of that kind the query reads, by its registered name; empty = the cluster's default
    source: str = Field("", max_length=64)
    expr: str = Field("", max_length=sa.MAX_EXPR)
    hidden: bool = False


def named_queries(queries: Any) -> Any:
    """A request's queries without those whose name is past what is taken: the others are answered all the same."""
    if not isinstance(queries, list):
        return queries
    return [q for q in queries if not (isinstance(q, dict) and isinstance(q.get("ref_id"), str) and len(q["ref_id"]) > facts_mod.REF_MAX)]


class PanelState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: str = Field(max_length=16)
    title: str = Field("", max_length=200)
    unit: str = Field("", max_length=40)
    queries: List[QueryState] = Field(default_factory=list, max_length=12)
    # how many queries were left out for their names (never sent by a screen)
    _left_out: int = PrivateAttr(0)

    @model_validator(mode="wrap")
    @classmethod
    def _named(cls, data, handler):
        queries = data.get("queries") if isinstance(data, dict) else None
        if not isinstance(queries, list):
            return handler(data)
        kept = named_queries(queries)
        made = handler({**data, "queries": kept})
        made._left_out = len(queries) - len(kept)
        return made

    thresholds: List[Dict[str, Any]] = Field(default_factory=list, max_length=8)
    suggested: List[str] = Field(default_factory=list, max_length=8)
    # what the preview showed: its error, or that it drew nothing; the shape of the answer as the editor counts it
    error: str = Field("", max_length=600)
    empty: bool = False
    shape: Optional[Dict[str, Any]] = None
    # an SLO panel's settings (objective, service, expected codes), never a value
    slo: Optional[Dict[str, Any]] = None

    @field_validator("slo")
    @classmethod
    def check_slo(cls, v):
        return _small(v, "slo")

    # the transformation tasks: the panel's transformations, the names and types of the tables they work on (never a value)
    # and, for an explanation, the step asked about with its counts
    transforms: Optional[List[Dict[str, Any]]] = Field(None, max_length=16)
    transform_input: Optional[List[Dict[str, Any]]] = Field(None, max_length=12)
    step: Optional[Dict[str, Any]] = None
    # the fix task: what the check of the query's scrape targets found (counts by job, never a value)
    targets: Optional[List[Dict[str, Any]]] = Field(None, max_length=20)

    @field_validator("targets")
    @classmethod
    def check_targets(cls, v):
        return _small(v, "targets")

    @field_validator("transforms")
    @classmethod
    def check_transforms(cls, v):
        if v is not None and len(json.dumps(v, ensure_ascii=False, default=str)) > sa.MAX_TRANSFORMS_JSON:
            raise ValueError("transforms are too large")
        return v

    @field_validator("transform_input", "step")
    @classmethod
    def check_tables(cls, v):
        # names and types of up to 12 tables of 50 fields: apart from the 4 KB small fields, and inside the whole request's size
        if v is not None and len(json.dumps(v, ensure_ascii=False, default=str)) > sa.MAX_TABLES_JSON:
            raise ValueError("the tables are too large")
        return v

    @field_validator("thresholds")
    @classmethod
    def check_thresholds(cls, v):
        return _small(v, "thresholds")

    @field_validator("shape")
    @classmethod
    def check_shape(cls, v):
        return _small(v, "shape")

    @field_validator("suggested")
    @classmethod
    def check_suggested(cls, v):
        if any(len(s) > 16 for s in v):
            raise ValueError("a suggested kind is at most 16 characters")
        return v


class Window(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: int
    end: int
    step: int


class ViewVariable(BaseModel):
    """A choice variable of the dashboard's bar, as the person sees it: its name, the label its values are of, the choices
    it lists now and the value picked. The choices are the lists an action's value must come from."""
    model_config = ConfigDict(extra="forbid")
    name: str = Field(max_length=200)
    label: str = Field("", max_length=200)
    options: List[str] = Field(default_factory=list, max_length=sa.MAX_VIEW_OPTIONS)
    value: List[str] = Field(default_factory=list, max_length=sa.MAX_VIEW_OPTIONS)

    @field_validator("options", "value")
    @classmethod
    def check_values(cls, v):
        if any(len(s) > sa.MAX_FILTER_VALUE for s in v):
            raise ValueError(f"a choice is at most {sa.MAX_FILTER_VALUE} characters")
        return v


class ViewFilter(BaseModel):
    # the filters in effect as the floating chat is told them: a label and an operator, never a value
    model_config = ConfigDict(extra="forbid")
    key: str = Field(max_length=128)
    operator: str = Field(max_length=2)


class ViewState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    variables: List[ViewVariable] = Field(default_factory=list, max_length=sa.MAX_VIEW_VARIABLES)
    filters: List[ViewFilter] = Field(default_factory=list, max_length=16)


class AssistBody(BaseModel):
    # no `cluster` field: the model and the screen's body never pick it, X-Cluster-Name does
    model_config = ConfigDict(extra="forbid")
    task: Literal["fix_query", "write_query", "adjust", "explain_panel", "write_transform", "explain_transform", "adjust_view", "draft_variable",
                  "explain_more", "suggest_title", "explain_log_line", "summarize_patterns", "compare_traces", "suggest_annotation", "suggest_cost", "draft_recording_rule"]
    # the panel the editor's tasks work on; the view's task has none
    panel: Optional[PanelState] = None
    # the one-button tasks' small note: names, counts and numbers the screen worked out, never a value a store holds
    note: Optional[Dict[str, Any]] = None
    # the dashboard's view (task adjust_view): the choices an add_filter or set_variable value must come from
    view: Optional[ViewState] = None
    actions: List[str] = Field(default_factory=list, max_length=16)
    text: str = Field("", max_length=sa.MAX_TEXT)
    time: Optional[Dict[str, str]] = None
    window: Optional[Window] = None
    metrics: List[str] = Field(default_factory=list, max_length=sa.MAX_NAMES)
    labels: List[str] = Field(default_factory=list, max_length=100)
    answers: Dict[str, str] = Field(default_factory=dict)
    # the query tasks: the namespaces the person can see (None: the list could not be read), whether it was cut, the label
    # a log store names a namespace by, and the other kinds of store that can be asked (None: not known). The names are checked
    # against the answer by code and never sent to the model.
    namespaces: Optional[List[str]] = Field(None, max_length=sa.MAX_NAMESPACES)
    namespaces_truncated: bool = False
    namespace_label: str = Field("", max_length=128)
    other_stores: Optional[List[Literal["metrics", "logs", "traces"]]] = Field(None, max_length=3)
    dashboard_id: str = Field("", max_length=64)
    # how many answers for this panel's queries gave a query already, put in or held back (the screen counts; a third is the last)
    tries: int = Field(0, ge=0, le=100)
    lang: str = Field("en", max_length=8)
    # what the screen knows beside the above (app/services/ai/facts.py clean): any shape is taken, what is not known is left out
    facts: Any = None

    @field_validator("note")
    @classmethod
    def check_note(cls, v):
        if v is not None and len(json.dumps(v, ensure_ascii=False, default=str)) > sa.MAX_NOTE_JSON:
            raise ValueError("the note is too large")
        return v

    @field_validator("metrics", "labels", "namespaces")
    @classmethod
    def check_names(cls, v):
        if any(len(s) > 200 for s in v or []):
            raise ValueError("a name is at most 200 characters")
        return v

    @field_validator("answers")
    @classmethod
    def check_answers(cls, v):
        # the person's choices: a field of the model's question and one choice from the screen's own list
        if len(v) > 8 or any(len(k) > 32 or len(s) > 200 for k, s in v.items()):
            raise ValueError("the answers are the choices of at most 8 questions")
        return v

    @field_validator("time")
    @classmethod
    def check_time(cls, v):
        if v is not None and (len(v) > 2 or any(len(k) > 8 or len(s) > 40 for k, s in v.items())):
            raise ValueError("the time range is from and to")
        return v


def _http(request: Request) -> dict[str, Any]:
    return {
        "request_ip": request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else None),
        "user_agent": request.headers.get("user-agent"),
        "request_id": request.headers.get("x-request-id"),
        "path": request.url.path,
    }


async def build_service(authorization: str, cluster: str):
    from app.api import _build_ai_service

    return await _build_ai_service(authorization, cluster_name=cluster, tier="economy")


async def fetch_range(authorization: str):
    """The panel's reads: the query pool's range read through the gateway, as the person. A log or trace store's metrics
    query goes to that store's route, with the dashboard it is on."""
    from app.services.http_shared import ScopedClient

    client = ScopedClient(module_ai_tools.GATEWAY_URL, timeout=20.0, headers={"Authorization": authorization.strip()})

    async def fetch(query: str, start: int, end: int, step: int, cluster: str, source: str = "", store: str = "prometheus", dashboard: str = ""):
        # streamed: the read stops at the limit (one byte past it says it was past), so a long answer is never held whole
        # source is sent only when set, so a read of the default store is the request it always was; the gateway route checks it as it does for a panel's own read
        if store == "prometheus":
            path = "/api/v1/obs/prometheus/query_range"
            params = {"query": query, "start": start, "end": end, "step": step, "cluster": cluster, **dashboard_plan.source_params(source)}
        else:
            path = dashboard_builder.TRACE_METRICS_PATH if store == "tempo" else dashboard_builder.LOG_METRIC_PATH
            params = {"q": query, "start": dashboard_builder._rfc3339(start), "end": dashboard_builder._rfc3339(end),
                      "step": max(15, step) if store == "tempo" else step, "cluster": cluster, **dashboard_plan.source_params(source),
                      **({"dashboard": dashboard} if dashboard else {})}
        async with client.stream("GET", path, params=params) as response:
            if response.status_code != 200:
                return response.status_code, b""
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body += chunk
                if len(body) > sa.MAX_ANSWER_BYTES:
                    return 200, bytes(body[:sa.MAX_ANSWER_BYTES + 1])
            return 200, bytes(body)

    return fetch


async def _db():
    from app.database import get_db_service

    return await get_db_service()


@router.post("/screen-assist")
async def screen_assist(
    body: AssistBody,
    request: Request,
    payload: TokenPayload = Depends(require_auth),
    authorization: str = Depends(bearer_or_cookie),
    x_cluster_name: Optional[str] = Header(None, alias="X-Cluster-Name"),
):
    if "dashboards" not in module_ai_tools.modules_on():
        raise HTTPException(status_code=404, detail="the dashboards module is off")
    cluster = (x_cluster_name or "").strip()
    if not cluster:
        raise HTTPException(status_code=400, detail="X-Cluster-Name is required: the help works on the screen's cluster")
    if body.task == "adjust_view":
        if body.view is None:
            raise HTTPException(status_code=422, detail="adjust_view needs the dashboard's view (its variables and their choices)")
    elif body.task in sa.PANEL_TASKS and body.panel is None:
        raise HTTPException(status_code=422, detail=f"{body.task} needs the panel")
    elif body.task in sa.NOTE_TASKS and body.note is None:
        raise HTTPException(status_code=422, detail=f"{body.task} needs the note")
    size = len(body.model_dump_json())
    if size > sa.MAX_BODY_CHARS:
        raise HTTPException(status_code=413, detail=f"the request is {size // 1024} KiB, past the {sa.MAX_BODY_CHARS // 1024} KiB the help takes: the choices of the variables or the panel hold too much")
    http = _http(request)
    changes = body.task in sa.CHANGING_TASKS
    needed = [sa.PERMISSION, sa.READ_PERMISSION] + ([sa.WRITE_PERMISSION] if changes else [])
    for permission in needed:
        if not payload.has_permission_for_cluster(permission, cluster):
            await write_audit(action=sa.AUDIT_ACTION, actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                              target_id=body.dashboard_id or None, cluster=cluster, result="failure", error="permission",
                              after={"task": body.task, "permission": permission}, **http)
            raise HTTPException(status_code=403, detail=f"permission required: {permission}")
    if body.task in ("fix_query", "write_query") and body.tries >= sa.MAX_QUERY_TRIES:
        raise HTTPException(status_code=429, detail=f"this panel's queries were tried {sa.MAX_QUERY_TRIES} times: write it by hand")
    try:
        await require_audit_ready()
    except AuditUnavailable:
        raise HTTPException(status_code=503, detail="audit unavailable") from None

    # the person's daily token budget (chart ai.chat.budget.userDailyTokens) covers this help as it covers the chat and the
    # Optimization explanation: over it, the model is not called and nothing is read
    if budget_mod.limits()[1]:
        over = await budget_mod.check(await _db(), "", payload.user_id)
        if over is not None:
            await write_audit(action="ai.chat.budget_exceeded", actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                              target_id=body.dashboard_id or None, cluster=cluster,
                              after={"phase": PHASE, "budget": over.budget, "used": over.used, "limit": over.limit}, **http)
            raise HTTPException(status_code=429, detail=over.message())

    started = time.monotonic()
    registered = sa.offered(body.actions, task=body.task, tries=body.tries)
    panel = body.panel.model_dump() if body.panel is not None else {}
    facts = facts_mod.clean(sa.masked(facts_mod.flattened(sa.masked(body.facts))) if isinstance(body.facts, dict) else None, sent=set(sa._names(body.metrics)),
                            refs={q["ref_id"] for q in sa.masked(panel.get("queries") or [])})
    summary: Optional[Dict[str, Any]] = None
    evidence: List[Dict[str, Any]] = []
    if body.task == "explain_panel":
        try:
            window = sa.read_range(body.window.model_dump() if body.window else None)
        except sa.Refused as e:
            raise HTTPException(status_code=e.status, detail=e.reason) from None
        summary = await sa.read_panel(panel["queries"], window, cluster, await fetch_range(authorization), dashboard=body.dashboard_id, slo=panel.get("slo") if panel.get("kind") == "slo" else None)
        # the lines under the explanation: where each number was read, from the reads' own queries and window
        evidence = sa.evidence_links(panel["queries"], summary, window, cluster, payload)
        await write_audit(action="ai.tool.call", actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                          target_id=body.dashboard_id or None, cluster=cluster,
                          after={"tool": "dashboards_panel_analysis", "reads": summary["reads"], "notes": len(summary["notes"])}, **http)

    tries = body.tries
    if body.task == "explain_panel" and sa.read_nothing(summary, facts):
        # nothing was read or drawn: no model is asked, and the screen says from the summary what was not read
        return {"say": "", "actions": [], "ask": [], "dropped": [], "invalid": False, "summary": summary, "model": "",
                "usage": usage_acct.usage_event(None, prompt_chars=0), "tries": tries}
    view = body.view.model_dump() if body.view is not None else None
    messages = sa.build_messages(body.task, {**body.model_dump(), "panel": panel, "view": view, "note": body.note, "facts": facts,
                                            "left_out_queries": body.panel._left_out if body.panel is not None else 0}, registered, summary)
    service = await build_service(authorization, cluster)
    chars = usage_acct.prompt_chars(messages)

    async def complete(usage: Any, *, text: str = "", failed: bool = False, cut: bool = False) -> None:
        # one ai.chat.complete row per press: what the admin AI usage view and the daily budget add up
        spent = usage_acct.add_usage(usage_acct.new_turn_usage(), usage, prompt_chars=chars)
        await write_audit(
            action="ai.chat.complete", actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
            target_id=body.dashboard_id or None, cluster=cluster,
            after={
                **usage_acct.chat_complete_payload(
                    session_id=None, provider=getattr(service, "provider", None), model=getattr(service, "model", None), cluster=cluster,
                    usage=spent, tool_calls=summary["reads"] if summary else 0, iterations=1,
                    duration_ms=int((time.monotonic() - started) * 1000), finish_reason="error" if failed else "length" if cut else "stop",
                    message_length=len(text), phase=PHASE),
                # a one-button press leaves no screen_action row: this row says which button it was and how big its note was (no content)
                **({"task": body.task, "note_chars": len(json.dumps(body.note, ensure_ascii=False, default=str))} if body.task in sa.NOTE_TASKS else {}),
            },
            **({"result": "failure", "error": "model_failed"} if failed else {}), **http)

    try:
        text, usage, cut = await sa.ask_model_cut(service, messages)
    except Exception as e:  # the model's own failure: nothing was changed
        await write_audit(action=sa.AUDIT_ACTION, actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                          target_id=body.dashboard_id or None, cluster=cluster, result="failure", error="model_failed",
                          after={"task": body.task}, **http)
        await complete(None, failed=True)
        raise HTTPException(status_code=502, detail="the model did not answer") from e
    await complete(usage, text=text, cut=cut)
    parsed = sa.parse_answer(text)
    answer = sa.answer_of(body.task, parsed, registered=registered, panel=panel, view=view, lists={"labels": body.labels, "metrics": body.metrics},
                          facts=facts)
    # a sentence about a change is not kept without the change
    if cut and answer["invalid"] and body.task in sa.WORDS_ONLY and (said := sa.cut_say(text)):
        answer = {**answer, "say": said, "invalid": False}
    unanswerable = sa.drop_unanswerable(answer, panel, facts)
    answer, held = scope.check(answer, parsed, task=body.task, panel=panel, other_stores=body.other_stores, namespaces=body.namespaces,
                               truncated=body.namespaces_truncated, log_label=body.namespace_label, words=" ".join([body.text, *body.answers.values()]),
                               labels=body.labels)
    answer["dropped"] += [{"id": "set_query", "reason": why} for why in held]
    moved = sa.hold_with(answer)
    notices = [{"id": "no_metrics_query", "args": {"kind": unanswerable}}] if unanswerable else []
    notices += sa.notices_of(answer, task=body.task, panel=panel, facts=facts, namespaces=body.namespaces, log_label=body.namespace_label,
                              truncated=body.namespaces_truncated)
    # a change the answer proposed was dropped: its sentence may say it was made, so it is not shown, and the screen says
    # which of the two happened. One held for a namespace is offered by the screen itself
    proposes = body.task not in ("explain_panel", "explain_transform") and body.task not in sa.NOTE_TASKS
    unmade = [d for d in answer["dropped"] if d["reason"] != "namespace_not_listed"]
    if body.facts is not None and proposes and unmade and not answer["invalid"]:
        answer["say"] = ""
        if answer["actions"] or moved:
            notices.append({"id": "part_dropped"})
        elif not unanswerable:
            notices.append({"id": "nothing_changed"})
    extra = {**({"notices": notices} if notices else {}), **({"look_for": words} if (words := sa.look_for_of(parsed, facts)) else {}),
             **({"cut": True} if cut else {})}
    if answer["invalid"]:
        # the model was called and its answer was no JSON object: one failure row, so the call leaves a trace
        await write_audit(action=sa.AUDIT_ACTION, actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                          target_id=body.dashboard_id or None, cluster=cluster, result="failure", error="not_json",
                          after={"task": body.task}, **http)
    for action in [*answer["actions"], *moved]:
        await write_audit(action=sa.AUDIT_ACTION, actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                          target_id=body.dashboard_id or None, cluster=cluster,
                          after={"task": body.task, "action": action["id"], "args": sa.audit_args(action["args"])}, **http)
    for dropped in answer["dropped"]:
        await write_audit(action=sa.AUDIT_ACTION, actor_user_id=payload.user_id, actor_email=payload.email, target_type="dashboard",
                          target_id=body.dashboard_id or None, cluster=cluster, result="failure", error=dropped["reason"],
                          after={"task": body.task, "action": dropped["id"]}, **http)
    return {**answer, **extra, **({"summary": summary} if summary is not None else {}), **({"evidence": evidence} if evidence else {}),
            "model": getattr(service, "model", None) or "",
            "usage": usage_acct.usage_event(usage, prompt_chars=usage_acct.prompt_chars(messages)),
            "tries": body.tries + (1 if changes and (bool(held) or any(a["id"] == "set_query" for a in answer["actions"])) else 0)}
