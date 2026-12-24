"""
AI 트러블슈팅 서비스
"""
from bisect import bisect_right
from typing import Callable, List, Dict, Optional, Any
import contextlib
import re
import json
import os
import time
import weakref
from app.config import settings
from app.services.k8s_client import K8sServiceClient
from app.services.tool_server_client import ToolServerClient
from app.services.provider_adapter import ProviderAdapter
from app.services.ai.language import detect_response_language, build_language_directive
from app.services.ai.tool_dispatch import execute_function_with_context
from app.services.ai import formatters, module_ai_tools, permissions, tool_replay
from app.services.ai import streaming as streaming_module


class TTLCache(dict):
    """dict 호환 캐시 — 5분 TTL 자동 만료"""
    TTL = 300

    def __contains__(self, key):
        if not super().__contains__(key):
            return False
        ts, _ = super().__getitem__(key)
        if time.time() - ts > self.TTL:
            self.pop(key, None)
            return False
        return True

    def __getitem__(self, key):
        ts, val = super().__getitem__(key)
        if time.time() - ts > self.TTL:
            self.pop(key, None)
            raise KeyError(key)
        return val

    def drop_expired(self):
        """Drop what would not be given any more. An entry is otherwise dropped only when its own key is asked for, so a
        conversation, whose session_contexts row holds all of them, would keep every answer it ever read."""
        now = time.time()

        def given(entry):
            try:
                ts, _ = entry
                return now - ts <= self.TTL
            except (TypeError, ValueError):  # a restored row that is not as __setitem__ writes it
                return False

        for key in [k for k, entry in self.items() if not given(entry)]:
            del self[key]

    def __setitem__(self, key, value):
        super().__setitem__(key, (time.time(), value))


class ToolContext:
    """Tool 실행 컨텍스트"""
    live = weakref.WeakSet()  # this pod's, a running turn's too (tool_dispatch.wrote_in)

    def __init__(self, session_id: str):
        self.session_id = session_id
        self.state = {}  # 실행 상태
        self.cache = TTLCache()  # 결과 캐시 (5분 TTL)
        self.writes = 0  # the writes that ran (tool_dispatch): an answer read before one is not kept after it
        self.after = 0  # the newest approved write its turns know of (tool_dispatch.heard_of_writes): no answer read before it is given
        ToolContext.live.add(self)


_TOOL_BLOCK_START = re.compile(r"^<details>[ \t\r\n]*<summary>🔧", re.MULTILINE)
_DETAILS_TAG = re.compile(r"</?details>")


def _code_blocks(text: str) -> tuple[list, list]:
    """The fenced code blocks of text as sorted starts and ends, as formatters.fence_reader reads them."""
    def line_end(at: int) -> int:
        end = text.find("\n", at)
        return len(text) if end == -1 else end

    fence_end = formatters.fence_reader(text)
    starts, ends, at = [], [], 0
    while at < len(text):
        end = fence_end(at)
        if end != -1:
            starts.append(at)
            ends.append(end)
        at = end if end != -1 else line_end(at) + 1
    return starts, ends


def strip_tool_blocks(text: str) -> str:
    """text without its tool blocks: each <details> on a line of its own whose summary starts with 🔧, matched to its
    own closing tag by counting the nested <details> (Arguments, Results) — a non-greedy regex stops at the first inner
    one and leaves the results. Tags inside a code block are a result's or the answer's words and do not count. Other
    <details> stay (frontend chatTextUtils.stripToolDetails does the same for Copy; chatTextUtils.cases.json holds the
    two equal)."""
    starts, ends = _code_blocks(text)

    def code_end(at: int) -> Optional[int]:
        k = bisect_right(starts, at) - 1
        return ends[k] if k >= 0 and at < ends[k] else None

    out, i = [], 0
    while True:
        start = _TOOL_BLOCK_START.search(text, i)
        if not start:
            out.append(text[i:])
            break
        code = code_end(start.start())
        if code is not None:
            out.append(text[i:code])
            i = code
            continue
        out.append(text[i:start.start()])
        depth, j = 0, start.start()
        while True:
            tag = _DETAILS_TAG.search(text, j)
            if not tag:
                j = len(text)
                break
            code = code_end(tag.start())
            if code is not None:
                j = code
                continue
            j = tag.end()
            depth += 1 if tag.group() == "<details>" else -1
            if depth == 0:
                break
        i = j
        while i < len(text) and text[i] in " \t\r\n":
            i += 1  # the blank lines after the block go with it
    return "".join(out)


class AIService:
    """AI 트러블슈팅 서비스"""
    
    def __init__(
        self,
        authorization: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        extra_headers: Optional[Dict[str, str]] = None,
        tls_verify: Optional[bool] = True,
        ca_cert: Optional[str] = None,
        options: Optional[Dict[str, Any]] = None,
        cluster_name: Optional[str] = None,
        installer_base_url: bool = False,
    ):
        """프로바이더별 AsyncOpenAI 어댑터 기반 클라이언트 초기화"""
        resolved_api_key = api_key if api_key is not None else settings.OPENAI_API_KEY
        resolved_model = model or settings.OPENAI_MODEL
        resolved_provider = (provider or "openai").strip().lower()
        # base_url: 사용자가 커스텀 엔드포인트를 지정한 경우만 전달
        resolved_base_url = (base_url or "").strip() or None

        self.client = ProviderAdapter(
            provider=resolved_provider,
            model=resolved_model,
            api_key=resolved_api_key,
            base_url=resolved_base_url,
            tls_verify=tls_verify if tls_verify is not None else True,
            default_headers=extra_headers,
            ca_cert=ca_cert,
            options=options,
            installer_base_url=installer_base_url,
        )
        self.model = resolved_model
        self.options = dict(options or {})  # the model's limits (app/services/ai/limits.py) are read from here
        self.provider = resolved_provider  # public name used in streamed model_info
        self._provider_name = resolved_provider
        self.cluster_name = cluster_name  # step 14: active cluster, threaded to tools
        self.user_role = self._resolve_user_role(authorization)
        self._authorization = authorization  # a module's tools call its API with it (module_ai_tools)
        self.k8s_service = K8sServiceClient(authorization=authorization, cluster_name=cluster_name)
        tool_server_url = self._resolve_tool_server_url(self.user_role)
        self.tool_server = ToolServerClient(authorization=authorization, base_url=tool_server_url)
        self.tool_contexts: Dict[str, ToolContext] = {}  # {session_id: ToolContext}
        print(f"[AI Service] 초기화 완료 - provider: {resolved_provider}, 모델: {self.model}, role: {self.user_role}", flush=True)

    def update_authorization(self, authorization: Optional[str] = None, cluster_name: Optional[str] = None) -> None:
        """
        Set the per-request fields (token, role, cluster, service clients) on
        this instance without touching the LLM client. api._build_ai_service
        calls it on a shallow copy of the cached service, never on the shared
        instance itself, so concurrent requests cannot see each other's user.
        """
        self.user_role = self._resolve_user_role(authorization)  # also sets self._token_payload
        self.cluster_name = cluster_name  # step 14: per-request active cluster
        self._authorization = authorization
        self.k8s_service = K8sServiceClient(authorization=authorization, cluster_name=cluster_name)
        tool_server_url = self._resolve_tool_server_url(self.user_role)
        self.tool_server = ToolServerClient(authorization=authorization, base_url=tool_server_url)

    def _resolve_user_role(self, authorization: Optional[str]) -> str:
        return permissions.resolve_user_role(self, authorization)

    @property
    def token(self):
        return getattr(self, "_token_payload", None)

    def _resolve_tool_server_url(self, role: str) -> Optional[str]:
        # One tool-server by default: None here makes the client fall back to
        # TOOL_SERVER_URL. The per-role variables stay as an optional override
        # for a deployment that runs separate tool-servers per permission tier.
        if self.token and self.token.has_permission("*"):
            return os.getenv("TOOL_SERVER_URL_ADMIN")
        if self.token and self.token.has_permission_for_cluster("ai.tool.*", permissions.effective_cluster(self)):
            return os.getenv("TOOL_SERVER_URL_WRITE")
        return os.getenv("TOOL_SERVER_URL_READ")

    async def _call_tool_server(self, function_name: str, function_args: Dict, approval_id: Optional[str] = None,
                                approval_token: Optional[str] = None) -> str:
        if tool_replay.serving():
            return tool_replay.refused_call()
        # Every tool call is pinned to the request's active cluster; a cluster
        # the model wrote into the args is discarded (and logged), so a prompt
        # can never steer a tool at a cluster the user did not select.
        args, discarded = permissions.scope_tool_args(function_args, permissions.effective_cluster(self))
        if discarded:
            print(f"[WARN] tool {function_name}: model-supplied cluster {discarded!r} ignored, using {args['cluster']!r}", flush=True)
        # A turned-on module's tool: its route through the gateway as this user, which the module checks as a screen's
        # request (its namespace rule too); tool-server never sees it, so it takes no approval header either — the
        # approval card in front of a write is this service's (streaming._call_tool, api.approve_tool_approval). An
        # approved run answers what it did, not the document, since the conversation keeps that answer as a message.
        module_tool = module_ai_tools.get(function_name)
        if module_tool is not None:
            numbers = getattr(self.tool_server, "numbers", None)
            answer, masked = await module_ai_tools.call(module_tool, args, authorization=getattr(self, "_authorization", None),
                                                        cluster=args["cluster"], numbers=numbers, approved=approval_id is not None)
            self.tool_server.last_redacted = masked
            return answer
        # A namespace-scoped grant: the call must name one of its namespaces.
        # The refusal goes back as the tool's result so the model can retry,
        # with status forbidden so the call's audit row reads failure.
        if reason := permissions.namespace_scope_error(self.token, args["cluster"], function_name, args):
            return json.dumps({"status": "forbidden", "message": reason}, ensure_ascii=False)
        # A write tool reaches tool-server only through the approval endpoint,
        # which passes the approval id and a token binding it to this user,
        # cluster, tool and arguments; tool-server refuses write tools otherwise.
        headers = None
        if approval_id:
            headers = {"X-Kubeast-Approval-Id": approval_id}
            if approval_token:
                headers["X-Kubeast-Approval-Token"] = approval_token
        return await self.tool_server.call_tool(function_name, args, headers=headers)

    def _role_allows_write(self) -> bool:
        return permissions.role_allows_write(self)

    def _role_allows_admin(self) -> bool:
        return permissions.role_allows_admin(self)

    def _is_tool_allowed(self, function_name: str) -> bool:
        return permissions.is_tool_allowed(self, function_name)

    def _filter_tools_by_role(self, tools: List[Dict]) -> List[Dict]:
        return permissions.filter_tools_by_role(self, tools)

    def _detect_response_language(self, text: str) -> str:
        return detect_response_language(text)

    def _build_language_directive(self, user_message: str) -> str:
        return build_language_directive(user_message)

    def _sanitize_history_content(self, role: str, content: Optional[str]) -> str:
        """LLM 히스토리에 넣기 전에 tool 결과 블록을 제거/축약"""
        if not isinstance(content, str):
            return ""
        if role != "assistant":
            return content

        # Remove tool blocks (KAgent-style <details> with a 🔧 summary) whole, nested sections and all: the
        # text the answer wrote between them stays.
        sanitized = strip_tool_blocks(content).strip()

        # Hard cap to avoid context blow-up even after stripping
        max_chars = 8000
        if len(sanitized) > max_chars:
            sanitized = sanitized[:max_chars] + "\n... (truncated) ..."
        return sanitized

    async def suggest_optimization_stream(
        self,
        namespace: str,
        audit_actor: Optional[dict] = None,
        audit_http: Optional[dict] = None,
        lang: str = "en",
    ):
        async for chunk in streaming_module.suggest_optimization_stream(
            self, namespace, audit_actor=audit_actor, audit_http=audit_http, lang=lang
        ):
            yield chunk

    def _parse_cpu_quantity_to_m(self, value: Optional[str]) -> Optional[int]:
        from app.services.ai.quantities import parse_cpu_quantity_to_m
        return parse_cpu_quantity_to_m(value)

    def _parse_memory_quantity_to_mi(self, value: Optional[str]) -> Optional[int]:
        from app.services.ai.quantities import parse_memory_quantity_to_mi
        return parse_memory_quantity_to_mi(value)

    def _median_int(self, values: List[int]) -> Optional[int]:
        from app.services.ai.quantities import median_int
        return median_int(values)

    def _round_up_int(self, value: int, step: int) -> int:
        from app.services.ai.quantities import round_up_int
        return round_up_int(value, step)

    def _labels_match_selector(self, labels: Dict, selector: Dict) -> bool:
        from app.services.ai.quantities import labels_match_selector
        return labels_match_selector(labels, selector)

    def _extract_image_tag_flag(self, image: str) -> str:
        from app.services.ai.quantities import extract_image_tag_flag
        return extract_image_tag_flag(image)

    async def _build_optimization_observations(self, namespace: str, lang: str = "en") -> Dict[str, str]:
        from app.services.ai.optimization import build_optimization_observations
        return await build_optimization_observations(self, namespace, lang)

    def _filter_tools_for_output_preference(self, tools: List[Dict], user_text: Optional[str]) -> List[Dict]:
        from app.services.ai.intent import filter_tools_for_output_preference
        return filter_tools_for_output_preference(tools, user_text)

    async def session_chat_stream(
        self,
        session_id: str,
        message: str,
        *,
        system_prompt_override: Optional[str] = None,
        tool_filter: Optional[Callable[[list], list]] = None,
        extra_context_block: Optional[str | Callable[..., str]] = None,
        title_prefix: Optional[str] = None,
        audit_actor: Optional[dict] = None,
        audit_http: Optional[dict] = None,
        **files,
    ):
        # closed with this stream, so a cut answer's cancel handling runs at once
        async with contextlib.aclosing(streaming_module.session_chat_stream(
                self,
                session_id,
                message,
                system_prompt_override=system_prompt_override,
                tool_filter=tool_filter,
                extra_context_block=extra_context_block,
                title_prefix=title_prefix,
                audit_actor=audit_actor,
                audit_http=audit_http,
                **files,  # attachments, only when the question has files (api._attachments_of); the draft screen's ask_if
        )) as answer:
            async for chunk in answer:
                yield chunk

    def _get_tools_definition(self) -> List[Dict]:
        from app.services.ai.tools import get_tools_definition
        return get_tools_definition(self)

    async def _execute_function_with_context(
        self,
        function_name: str,
        function_args: Dict,
        tool_context: ToolContext
    ) -> str:
        # The chat, Claude Code and the alert investigator all come here: tool_replay records or replays the answer
        # when AI_TOOL_REPLAY_MODE asks for it, and only runs the call when it is off or recording.
        return await tool_replay.answer(
            self, function_name, function_args,
            lambda: execute_function_with_context(self, function_name, function_args, tool_context),
        )
