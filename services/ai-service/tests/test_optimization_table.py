"""The optimization observations are k8s-service's table rendered as markdown
plus a draft made from its flags — numbers pass through unchanged."""
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.ai.optimization import (
    build_optimization_observations,
    draft_from_flags,
    render_optimization_table,
)
from app.services.ai.tools import K8S_READONLY_TOOLS

SAMPLE = {
    "namespace": "web",
    "window_hours": 24,
    "source": "prometheus",
    "totals": {"pods": 3, "cpu_request_m": 1100, "cpu_recommend_m": 210, "mem_request_bytes": 1152 << 20, "mem_recommend_bytes": 560 << 20},
    "rows": [
        {
            "kind": "Deployment", "name": "api", "container": "app", "pods": 2,
            "cpu_request_m": 500, "cpu_limit_m": 1000, "cpu_usage_m": 55, "cpu_recommend_m": 55,
            "mem_request_bytes": 512 << 20, "mem_limit_bytes": 1 << 30, "mem_usage_bytes": 200 << 20, "mem_recommend_bytes": 230 << 20,
            "flags": ["cpu_over", "mem_over"],
        },
        {
            "kind": "StatefulSet", "name": "db", "container": "postgres", "pods": 1,
            "cpu_request_m": 100, "cpu_limit_m": 0, "cpu_usage_m": 250, "cpu_recommend_m": 250,
            "mem_request_bytes": 128 << 20, "mem_limit_bytes": 0, "mem_usage_bytes": 300 << 20, "mem_recommend_bytes": 345 << 20,
            "flags": ["no_mem_limit", "cpu_under", "mem_under"],
        },
        {
            "kind": "Pod", "name": "bare", "container": "sh", "pods": 1,
            "cpu_request_m": 0, "cpu_limit_m": 0, "mem_request_bytes": 0, "mem_limit_bytes": 0, "flags": [],
        },
    ],
}


def test_render_table_keeps_the_numbers_and_marks_unset_values():
    md = render_optimization_table(SAMPLE)
    assert "## Observed data (`web`)" in md
    assert "Prometheus over the last 24h" in md
    assert "CPU request 1100m → recommended 210m" in md
    assert "| `Deployment/api` | app | 2 | 500m/1000m | 55m | 55m | 512Mi/1024Mi | 200Mi | 230Mi | cpu_over, mem_over |" in md
    assert "| `StatefulSet/db` | postgres | 1 | 100m/- | 250m | 250m | 128Mi/- | 300Mi | 345Mi | no_mem_limit, cpu_under, mem_under |" in md
    assert "| `Pod/bare` | sh | 1 | -/- | - | - | -/- | - | - | - |" in md


def test_render_totals_say_how_many_rows_are_kept_at_their_requests():
    totals = {**SAMPLE["totals"], "unmeasured_rows": 1}
    assert "recommended 560Mi (rows without usage: 1, kept at their requests)" in render_optimization_table({**SAMPLE, "totals": totals})
    assert "추천 560Mi (사용량 없는 1행은 요청값 그대로)" in render_optimization_table({**SAMPLE, "totals": totals}, lang="ko")
    assert "without usage" not in render_optimization_table(SAMPLE)


def test_render_table_without_usage_says_so():
    md = render_optimization_table({**SAMPLE, "source": "none", "totals": {"pods": 3}})
    assert "no usage data" in md
    assert "recommended" not in md.split("\n")[1:4][-1]


def test_draft_lists_only_flagged_rows_with_their_numbers():
    draft = draft_from_flags(SAMPLE)
    lines = draft.split("\n")
    assert len(lines) == 2
    assert lines[0].startswith("- `Deployment/api (app)`: CPU request is at least double")
    assert "request 500m, usage 55m, recommended 55m" in lines[0]
    assert "request 512Mi, usage 200Mi, recommended 230Mi" in lines[0]
    assert "no memory limit" in lines[1] and "request 100m, usage 250m, recommended 250m" in lines[1]


def test_korean_table_and_draft_keep_the_numbers_and_have_no_english_sentence():
    md = render_optimization_table(SAMPLE, "ko")
    assert md.startswith("## 관측 데이터 (`web`)")
    assert "- 사용량 출처: Prometheus 최근 24시간" in md
    assert "워크로드 컨테이너 3개, Pod 3개" in md
    assert "CPU request 1100m → 추천 210m" in md
    assert "| `Deployment/api` | app | 2 | 500m/1000m | 55m | 55m | 512Mi/1024Mi | 200Mi | 230Mi | cpu_over, mem_over |" in md
    for english in ("Usage source", "Observed data", "Workload containers", "over the last", "recommended"):
        assert english not in md
    draft = draft_from_flags(SAMPLE, "ko")
    assert "CPU request가 사용량 기반 추천값의 2배 이상: request 500m, 사용량 55m, 추천 55m" in draft
    assert "메모리 limit 없음" in draft and "at least double" not in draft


def test_unknown_language_falls_back_to_english():
    assert render_optimization_table(SAMPLE, "fr").startswith("## Observed data (`web`)")


@pytest.mark.asyncio
async def test_build_observations_calls_k8s_service_for_the_namespace():
    service = SimpleNamespace(k8s_service=SimpleNamespace(get_optimization=AsyncMock(return_value=SAMPLE)))
    out = await build_optimization_observations(service, "web")
    service.k8s_service.get_optimization.assert_awaited_once_with("web")
    assert out["observations_md"].startswith("## Observed data (`web`)")
    assert "`Deployment/api (app)`" in out["action_plan_md"]
    assert '"source": "prometheus"' in out["observations_text"]


def test_prometheus_source_says_earlier_pods_count_for_memory_only():
    data = {**SAMPLE, "source": "prometheus", "window_hours": 24}
    assert "earlier Pods counted" in render_optimization_table(data)
    assert "of the Pods running now only" in render_optimization_table(data)
    assert "이전 Pod 포함" in render_optimization_table(data, lang="ko")
    assert "지금 도는 Pod만" in render_optimization_table(data, lang="ko")


def test_a_store_of_several_clusters_is_said_to_the_explanation():
    mixed = {**SAMPLE, "source": "prometheus", "window_hours": 24, "store_mixes_clusters": True}
    assert "the usage may be another cluster's" in render_optimization_table(mixed)
    assert "사용량이 다른 클러스터의 것일 수 있고 이전 Pod는 세지 않았습니다" in render_optimization_table(mixed, lang="ko")
    assert "another cluster" not in render_optimization_table(SAMPLE)
    # the source line agrees with it
    assert "earlier Pods counted" not in render_optimization_table(mixed)
    assert "이전 Pod 포함" not in render_optimization_table(mixed, lang="ko")
    assert "of the Pods running now only" in render_optimization_table(mixed)
    assert "지금 도는 Pod만" in render_optimization_table(mixed, lang="ko")


def test_no_usage_is_said_truly_for_an_empty_a_failed_and_an_unread_store():
    none = {**SAMPLE, "source": "none", "totals": {"pods": 3}}
    stores = [{}, {"store_failed": True, "store_failed_reason": "timeout"}, {"store_refused": True}]
    for store in stores:  # an empty answer is an answer, and an unread store was not asked
        assert "no usage data (no usage from Prometheus or from metrics-server)" in render_optimization_table({**none, **store})
        assert "사용량 데이터 없음 (Prometheus와 metrics-server 어느 쪽에서도 받은 사용량 없음)" in render_optimization_table({**none, **store}, lang="ko")


def test_a_store_that_could_not_be_read_is_said_to_the_explanation():
    data = {**SAMPLE, "source": "metrics-server", "store_failed": True, "store_failed_reason": "too many {samples}"}
    assert "The metrics store could not be read, so its history is not used: too many {samples}" in render_optimization_table(data)
    assert "메트릭 저장소를 읽지 못해 그 이력은 쓰지 않았습니다: too many {samples}" in render_optimization_table(data, lang="ko")
    refused = {**SAMPLE, "source": "metrics-server", "store_refused": True}
    assert "The metrics store is not read here" in render_optimization_table(refused)
    assert "메트릭 저장소는 여기서 읽지 않습니다" in render_optimization_table(refused, lang="ko")
    assert "metrics store" not in render_optimization_table(SAMPLE)


def test_the_chat_tool_says_prometheus_usage_is_of_the_running_pods():
    described = next(t["function"]["description"] for t in K8S_READONLY_TOOLS if t["function"]["name"] == "optimization")
    assert "memory peaks count the workload's earlier Pods too; CPU is of Pods running now only: less after a rollout, except for a StatefulSet." in described
    assert "store_mixes_clusters: the usage may be another cluster's, and earlier Pods are not counted." in described
    assert "pricing.currency" in described
