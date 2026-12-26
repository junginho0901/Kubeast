# tool_dispatch 회귀 테스트 — execute_function_with_context 의 핵심 분기 검증.
#
# 큰 if-elif chain 이라 모든 분기를 다 cover 하기보단, **서로 다른 dispatch
# 경로** (권한 거부 / 캐시 히트 / write tool 위임 / read tool 위임 / k8s_service
# 직접 호출) 가 의도대로 작동하는지 확인. 각 분기의 정확한 인자 전달 / 호출
# 횟수까지 보장해야 silent failure 가 없다.

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.security import TokenPayload
from app.services.ai.tool_dispatch import execute_function_with_context
from app.services.investigation import answers


def _make_service(*, allowed: bool = True, role: str = "admin"):
    """Minimal AIService mock — execute_function_with_context 가 사용하는
    self.* 의존성만 stub. 모든 async method 는 AsyncMock 으로 호출 추적.
    """
    service = SimpleNamespace()
    service.user_role = role
    service.token = TokenPayload(user_id="u", role=role, permissions=("*",))
    service._is_tool_allowed = MagicMock(return_value=allowed)
    service._coerce_limit = MagicMock(side_effect=lambda v: int(v) if v else 20)
    service._call_tool_server = AsyncMock(return_value='{"ok": true}')
    service._find_pods = AsyncMock(return_value=[])
    service._find_services = AsyncMock(return_value=[])
    service._locate_resource_for_yaml = AsyncMock(return_value=None)
    service._pick_log_container = AsyncMock(return_value=None)
    service._resolve_single = AsyncMock(return_value={})
    # Records every call on the client, so a test can hold that none was made.
    service.k8s_service = MagicMock()
    return service


def _make_context(cache: dict | None = None):
    return SimpleNamespace(state={}, cache=cache if cache is not None else {})


@pytest.mark.asyncio
async def test_permission_denied_returns_error_json():
    """`_is_tool_allowed` False → 즉시 error JSON 반환, 다른 메서드 호출 X"""
    service = _make_service(allowed=False, role="read")
    ctx = _make_context()

    result = await execute_function_with_context(
        service, "k8s_delete_resource", {"name": "foo"}, ctx
    )

    parsed = json.loads(result)
    assert "error" in parsed
    assert parsed["error"] == "forbidden: 'k8s_delete_resource' is not available to the read role."
    # the alert investigator reads it as this tool's refusal, not as the tool's own text
    assert answers.raw_outcome("k8s_delete_resource", result) == (parsed["error"], None)
    # 권한 거부 시 실제 도구 호출은 일어나면 안 됨
    service._call_tool_server.assert_not_called()
    assert service.k8s_service.mock_calls == []


@pytest.mark.asyncio
async def test_cache_hit_returns_cached_value_without_calling_tools():
    """캐시 히트 시 _call_tool_server / k8s_service 둘 다 호출 안 됨"""
    cached = '{"cached": "value"}'
    service = _make_service()
    service._call_tool_server = AsyncMock(return_value=cached)
    ctx = _make_context()
    await execute_function_with_context(service, "get_cluster_overview", {}, ctx)
    service._call_tool_server.reset_mock()

    result = await execute_function_with_context(
        service, "get_cluster_overview", {}, ctx
    )

    assert result == cached
    service._call_tool_server.assert_not_called()
    assert service.k8s_service.mock_calls == []


@pytest.mark.asyncio
async def test_write_tool_routes_to_call_tool_server():
    """write tool (k8s_delete_resource 등) 은 _call_tool_server 로 위임"""
    service = _make_service()
    ctx = _make_context()

    args = {"resource_type": "pods", "resource_name": "x", "namespace": "default"}
    await execute_function_with_context(service, "k8s_delete_resource", args, ctx)

    service._call_tool_server.assert_awaited_once_with("k8s_delete_resource", args)


@pytest.mark.asyncio
async def test_read_tool_get_cluster_overview_routes_to_tool_server():
    """get_cluster_overview 도 _call_tool_server 로 위임 (분기 첫 케이스)"""
    service = _make_service()
    ctx = _make_context()

    await execute_function_with_context(service, "get_cluster_overview", {}, ctx)

    service._call_tool_server.assert_awaited_once_with("get_cluster_overview", {})


@pytest.mark.asyncio
async def test_names_no_tool_list_offers_are_unknown():
    """The old branches (get_pods, find_pods, get_namespaces …) were in no tool list the model or MCP gets and
    are gone: such a name answers Unknown function, without a cluster call."""
    service = _make_service()
    ctx = _make_context()
    for name in ("get_namespaces", "get_pods", "get_all_pods", "find_pods", "describe_pod", "get_pod_logs"):
        result = await execute_function_with_context(service, name, {"namespace": "default", "query": "web"}, ctx)
        assert json.loads(result) == {"error": f"Unknown function: {name}"}
    service._call_tool_server.assert_not_called()


@pytest.mark.asyncio
async def test_cache_miss_writes_to_cache():
    """첫 호출 후 결과가 ctx.cache 에 저장 (다음 호출에서 히트)"""
    service = _make_service()
    ctx = _make_context()

    await execute_function_with_context(service, "get_cluster_overview", {}, ctx)

    assert list(ctx.cache.values()) == ['{"ok": true}']


@pytest.mark.asyncio
@pytest.mark.parametrize("client", ["tool_server", "k8s_service"])
async def test_a_cached_answer_says_the_identity_it_was_first_read_as(client):
    """Without it a screen cannot tell which cluster an answer of the last five minutes is of."""
    from app.services.ai import access

    read = {"cluster": "prod", "kind": "person", "user": "a@example.com"}
    service = _make_service()
    service.tool_server = SimpleNamespace(last_access=None)
    ctx = _make_context()

    async def answer(*_a, **_k):
        getattr(service, client).last_access = dict(read)
        return '{"ok": true}'

    service._call_tool_server = AsyncMock(side_effect=answer)
    seen = []
    for _ in range(2):
        access.reset(service)  # as the chat does before each call
        await execute_function_with_context(service, "get_cluster_overview", {}, ctx)
        seen.append(access.of_call(service, "get_cluster_overview"))
    assert service._call_tool_server.await_count == 1
    assert seen == [{**read, "mode": "read"}] * 2
    assert access.requests_of_call(service) is None


@pytest.mark.asyncio
async def test_unknown_tool_returns_error_json():
    """등록 안 된 function_name → error JSON (silent failure 방지)"""
    service = _make_service()
    ctx = _make_context()

    result = await execute_function_with_context(
        service, "totally_unknown_tool_xyz", {}, ctx
    )

    parsed = json.loads(result)
    assert "error" in parsed


@pytest.mark.asyncio
async def test_events_tool_forwards_its_limit():
    """k8s_get_events lists the newest events: the model's limit goes to tool-server, a non-number does not"""
    service = _make_service()
    await execute_function_with_context(service, "k8s_get_events", {"namespace": "bulk", "limit": 50}, _make_context())
    service._call_tool_server.assert_awaited_with("k8s_get_events", {"namespace": "bulk", "limit": 50})
    await execute_function_with_context(service, "k8s_get_events", {"namespace": "bulk", "limit": "50"}, _make_context())
    service._call_tool_server.assert_awaited_with("k8s_get_events", {"namespace": "bulk"})


@pytest.mark.asyncio
async def test_a_failed_tool_call_reaches_the_model_masked():
    service = _make_service()
    service._call_tool_server = AsyncMock(side_effect=Exception("kubectl failed: boom\npassword: fake-failed-password\nstill here"))
    result = await execute_function_with_context(service, "get_cluster_overview", {}, _make_context())
    assert "fake-failed-password" not in result and "still here" in result, result


@pytest.mark.asyncio
@pytest.mark.parametrize("refusal", [
    '{"status": "forbidden", "message": "outside the grant"}',
    '{"status": "not_permitted"}',
    '{"status": "audit_unavailable"}',
    '{"status": "rate_limited"}',
    '{"error": "cluster refused"}',
])
async def test_a_refusal_is_not_kept_and_the_next_call_answers_from_the_cluster(refusal):
    from app.services.ai_service import ToolContext

    service = _make_service()
    service._call_tool_server = AsyncMock(side_effect=[refusal, '{"pods": "shop"}'])
    ctx = ToolContext("s1")
    args = {"resource_type": "pods", "namespace": "shop"}
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == refusal
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"pods": "shop"}'
    # an answer is kept as before
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"pods": "shop"}'
    assert service._call_tool_server.await_count == 2


@pytest.mark.asyncio
async def test_a_refusal_for_the_namespace_gives_way_when_the_grant_widens():
    from app.security import TokenPayload
    from app.services.ai_service import ToolContext

    service = _make_service()
    service.cluster_name = "cluster-a"
    service._call_tool_server = AsyncMock(side_effect=['{"status": "forbidden"}', '{"pods": "shop"}'])
    ctx = ToolContext("s1")
    args = {"resource_type": "pods", "namespace": "shop"}
    grant = lambda *namespaces: TokenPayload(user_id="u", role="member", matrix={"cluster-a": ("ai.tool.*",)}, namespaces={"cluster-a": namespaces})

    service.token = grant("web")
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"status": "forbidden"}'
    service.token = grant("web", "shop")
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"pods": "shop"}'


def _held(permissions=(), here=(), elsewhere=(), namespaces=(), role="member", named="team-a"):
    return TokenPayload(user_id="u", role=role, permissions=permissions, matrix={"cluster-a": here, "cluster-b": elsewhere},
                        namespaces={"cluster-a": namespaces} if namespaces else {}, roles={"cluster-a": named})


async def _twice(first, second, name="k8s_get_resources", service=None):
    """How often a call is read when the token is `first`, then `second`."""
    from app.services.ai_service import ToolContext

    service = service or _make_service()
    service.cluster_name = "cluster-a"
    ctx = ToolContext("s1")
    for token in (first, second):
        service.token = token
        await execute_function_with_context(service, name, {"resource_type": "pods", "namespace": "shop"}, ctx)
    return service._call_tool_server.await_count


@pytest.mark.asyncio
@pytest.mark.parametrize("before, after", [
    (_held(here=("ai.tool.*", "resource.secret.reveal")), _held(here=("ai.tool.*",))),
    (_held(permissions=("menu.x",), here=("ai.tool.*",)), _held(here=("ai.tool.*",))),
    (_held(here=("ai.tool.*",), namespaces=("shop", "web")), _held(here=("ai.tool.*",), namespaces=("shop",))),
    (_held(here=("ai.tool.*",), role="admin"), _held(here=("ai.tool.*",), role="member")),
    (_held(here=("ai.tool.*",), named="team-a"), _held(here=("ai.tool.*",), named="team-b")),
    (_held(here=("ai.tool.*",), elsewhere=("resource.*",)), _held(here=("ai.tool.*",))),
], ids=["cluster", "global", "namespaces", "role", "role-name", "another-cluster"])
async def test_a_cached_answer_is_not_given_after_the_grant_changes(before, after):
    assert await _twice(before, after) == 2


@pytest.mark.asyncio
async def test_the_order_of_a_grant_does_not_change_what_the_cache_answers():
    before = _held(permissions=("menu.x", "menu.y"), here=("ai.tool.*", "resource.secret.reveal"), namespaces=("shop", "web"))
    after = _held(permissions=("menu.y", "menu.x"), here=("resource.secret.reveal", "ai.tool.*"), namespaces=("web", "shop"))
    assert await _twice(before, after) == 1


@pytest.mark.asyncio
async def test_nothing_is_kept_without_a_grant_to_read():
    assert await _twice(None, None) == 2


@pytest.mark.asyncio
async def test_a_module_tool_is_read_each_time(monkeypatch):
    # who may see what it names (a dashboard's visibility) is in no permission list
    from app.services.ai import module_ai_tools

    monkeypatch.setattr(module_ai_tools, "get", lambda name: SimpleNamespace(writes=False) if name == "dashboards_get" else None)
    grant = _held(here=("ai.tool.*",))
    assert await _twice(grant, grant, name="dashboards_get") == 2
    # nor is its answer put away: it would go to the database with the conversation
    from app.services.ai_service import ToolContext

    service, ctx = _make_service(), ToolContext("s1")
    await execute_function_with_context(service, "dashboards_get", {"id": "d1"}, ctx)
    assert dict(ctx.cache) == {}


@pytest.mark.asyncio
async def test_a_cached_result_answers_only_for_its_own_cluster():
    from app.services.ai_service import ToolContext

    service = _make_service()
    service._call_tool_server = AsyncMock(side_effect=['{"from": "cluster-a"}', '{"from": "cluster-b"}'])
    ctx = ToolContext("s1")
    args = {"resource_type": "pods", "namespace": "shop"}

    service.cluster_name = "cluster-a"
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"from": "cluster-a"}'
    service.cluster_name = "cluster-b"
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"from": "cluster-b"}'
    assert service._call_tool_server.await_count == 2

    # each cluster keeps its own answer
    service.cluster_name = "cluster-a"
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"from": "cluster-a"}'
    service.cluster_name = "cluster-b"
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"from": "cluster-b"}'
    assert service._call_tool_server.await_count == 2


@pytest.mark.asyncio
async def test_the_same_call_on_the_same_cluster_still_answers_from_the_cache():
    from app.services.ai_service import ToolContext

    service = _make_service()
    service.cluster_name = "cluster-a"
    service._call_tool_server = AsyncMock(side_effect=['{"call": 1}', '{"call": 2}'])
    ctx = ToolContext("s1")

    first = await execute_function_with_context(service, "k8s_get_resources", {"resource_type": "pods", "namespace": "shop"}, ctx)
    # the same arguments in another order are the same call
    again = await execute_function_with_context(service, "k8s_get_resources", {"namespace": "shop", "resource_type": "pods"}, ctx)
    assert first == again == '{"call": 1}'
    assert service._call_tool_server.await_count == 1

    other = await execute_function_with_context(service, "k8s_get_resources", {"resource_type": "pods", "namespace": "web"}, ctx)
    assert other == '{"call": 2}'
    assert service._call_tool_server.await_count == 2


@pytest.mark.asyncio
async def test_a_write_that_ran_drops_the_answers_the_conversation_keeps():
    from app.services.ai_service import ToolContext

    service = _make_service()
    service._call_tool_server = AsyncMock(side_effect=['{"call": 1}', '{"call": 2}', Exception("timed out"), '{"call": 4}', '{"call": 5}'])
    ctx, other = ToolContext("s1"), ToolContext("s2")
    args = {"resource_type": "pods", "namespace": "shop"}
    read = lambda c: execute_function_with_context(service, "k8s_get_resources", args, c)  # noqa: E731
    assert await read(ctx) == '{"call": 1}' and await read(other) == '{"call": 2}'
    await execute_function_with_context(service, "k8s_scale", {"resource_name": "web", "replicas": 2}, ctx)  # failed part of the way
    assert await read(ctx) == '{"call": 4}' and await read(ctx) == '{"call": 4}'
    assert await read(other) == '{"call": 2}'  # another conversation's are its own


@pytest.mark.asyncio
@pytest.mark.parametrize("tool", ["hygiene", "k8s_diff", "alert_investigate", "no_such_tool"])
async def test_what_is_no_write_leaves_the_answers_the_conversation_keeps(tool):
    from app.services.ai_service import ToolContext

    service = _make_service()
    service._call_tool_server = AsyncMock(side_effect=['{"call": 1}', '{"call": 2}', '{"call": 3}'])
    ctx = ToolContext("s1")
    args = {"resource_type": "pods", "namespace": "shop"}
    await execute_function_with_context(service, "k8s_get_resources", args, ctx)
    await execute_function_with_context(service, tool, {}, ctx)
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"call": 1}'


@pytest.mark.asyncio
async def test_a_cached_result_is_not_served_outside_the_namespaces_the_caller_holds_now():
    from app.security import TokenPayload

    service = _make_service()
    service.cluster_name = "cluster-a"
    service._call_tool_server = AsyncMock(side_effect=['{"pods": "shop"}', '{"status": "forbidden"}'])
    ctx = _make_context()
    args = {"resource_type": "pods", "namespace": "shop"}
    grant = lambda *namespaces: TokenPayload(user_id="u", role="member", matrix={"cluster-a": ("ai.tool.*",)}, namespaces={"cluster-a": namespaces})

    service.token = grant("shop", "web")
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"pods": "shop"}'
    # the same grant keeps the cache
    service.token = grant("web", "shop")
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"pods": "shop"}'
    assert service._call_tool_server.await_count == 1
    # a grant that no longer covers it goes the normal way, where the refusal is made
    service.token = grant("web")
    assert await execute_function_with_context(service, "k8s_get_resources", args, ctx) == '{"status": "forbidden"}'
    assert service._call_tool_server.await_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("role, namespaces", [("member", ("shop",)), ("read", ("shop", "pay"))], ids=["namespaces", "role"])
async def test_a_cached_answer_is_not_given_after_the_grant_shrinks(role, namespaces):
    from app.security import TokenPayload

    service = _make_service()
    service.cluster_name = "cluster-a"
    service._call_tool_server = AsyncMock(side_effect=['{"of": "before"}', '{"of": "after"}'])
    ctx = _make_context()
    grant = lambda role, names: TokenPayload(user_id="u", role=role, matrix={"cluster-a": ("ai.tool.*",)}, namespaces={"cluster-a": names})

    service.token = grant("member", ("shop", "pay"))
    assert await execute_function_with_context(service, "issues", {}, ctx) == '{"of": "before"}'
    service.token = grant(role, namespaces)
    assert await execute_function_with_context(service, "issues", {}, ctx) == '{"of": "after"}'
