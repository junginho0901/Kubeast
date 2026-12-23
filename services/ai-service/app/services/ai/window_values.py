"""ai.windowValues (AI_WINDOW_VALUES, chart ai.windowValues, off by default; no cause mode needed): where a figure over a
window comes from. The chat's prompt says that a percentile, a ratio or an average over the last N minutes is one value
counted over the whole window (an instant query with the window as its range, not the top or last point of a range
result), that a percentile or a ratio comes from the Prometheus histogram or counter when there is one and the trace
metrics are an estimate from stored spans, and how to find a latency histogram whatever unit its name carries; the
descriptions of traces_metrics and prometheus_metrics say the same where they are offered. Off, every line and
description is as it was. Read with the one switch rule (app/services/switch.py), at each use."""
from __future__ import annotations

from typing import Dict, List

from app.services import switch

ENV = "AI_WINDOW_VALUES"


def on() -> bool:
    return switch.env_on(ENV)


# Added to the prompt line on trends (the one that sends a trend to prometheus_query), the line on finding a metric before
# querying it, and the line on traces; each follows the words that line already has.
TREND_WORDS = (
    " 지난 N분 동안의 분위수·비율·평균은 그 구간 전체를 한 번에 센 값 하나입니다: 지금 시각의 instant 질의에 구간 길이를 창으로 쓰세요"
    "(예: `histogram_quantile(<분위>, sum by (le) (rate(<지연 히스토그램>_bucket{<대상>}[<구간>])))`). range 결과의 최고점·마지막 점을 "
    "그 값으로 쓰지 마세요. range는 추이를 보일 때 씁니다."
)
SCOPED_ENV = "AI_WINDOW_VALUES_SCOPED"


def scoped_on() -> bool:
    """AI_WINDOW_VALUES_SCOPED (chart ai.windowValuesScoped, off by default) while AI_WINDOW_VALUES is on, at each use."""
    return switch.env_on(SCOPED_ENV) and on()


# ai.windowValuesScoped: what TREND_WORDS says of a value over a window, kept to the figure it is about; the highest point in a
# window, a ranking and the current value are told apart from it, and the source a question names is the source counted.
_SCOPED_HEAD = (
    " 지난 N분 동안의 분위수·비율·평균 한 값은 그 구간 전체를 한 번에 센 값 하나입니다: 지금 시각의 instant 질의에 구간 길이를 창으로 쓰세요"
    "(예: `histogram_quantile(<분위>, sum by (le) (rate(<지연 히스토그램>_bucket{<대상>}[<구간>])))`). 그 값으로 range 결과의 최고점·마지막 점을 "
    "쓰지 마세요. 어느 대상이 가장 높은지(순위)를 물으면 나눌 레이블을 by에 남기고"
    "(`histogram_quantile(<분위>, sum by (le, <대상 레이블>) (rate(<지연 히스토그램>_bucket{<대상>}[<구간>])))`) 그 위에 topk나 sort_desc를 씁니다. "
)
_SCOPED_TAIL = (
    "지금·현재의 CPU·메모리와 그 순위는 get_pod_metrics나 get_node_metrics로 읽으세요. range는 추이를 보일 때 씁니다."
)
SCOPED_TREND_WORDS = (
    _SCOPED_HEAD
    + "그 구간에서 시간상 가장 높았던 값(언제 얼마나 치솟았나)은 range 결과의 최고점이나, 식 위에서는 서브쿼리로 쓴 "
    "`max_over_time(<식>[<구간>:<간격>])`이 답입니다. "
    + _SCOPED_TAIL
)

GAUGE_AVERAGE_ENV = "AI_WINDOW_VALUES_GAUGE_AVERAGE"


def gauge_average_on() -> bool:
    """AI_WINDOW_VALUES_GAUGE_AVERAGE (chart ai.windowValuesGaugeAverage, off by default) while ai.windowValuesScoped is on, at
    each use."""
    return switch.env_on(GAUGE_AVERAGE_ENV) and scoped_on()


# ai.windowValuesGaugeAverage: in SCOPED_TREND_WORDS' place, a ranking over a window goes by the average over it and the highest
# point is for a question that asks for it; a value asked for now is the value now.
GAUGE_AVERAGE_TREND_WORDS = (
    _SCOPED_HEAD
    + "질문이 최고점·순간·언제 치솟았는지를 물을 때만 그 구간에서 시간상 가장 높았던 값은 range 결과의 최고점이나, 식 위에서는 서브쿼리로 쓴 "
    "`max_over_time(<식>[<구간>:<간격>])`이 답입니다. "
    "최고점을 묻지 않은 순위에서는, 그 구간에 가장 많이 쓴 대상(메모리·연결 수 같은 게이지의 순위)을 구간 평균 "
    "`avg_over_time(<지표>{<대상>}[<구간>])`(식 위에서는 서브쿼리 `avg_over_time(<식>[<구간>:<간격>])`)으로, 카운터는 "
    "`rate(<카운터>{<대상>}[<구간>])`로 구한 뒤 `sum by (<대상 레이블>)` 위에 topk를 두고 지금 값과 맞는지 보세요. "
    "평균 순위와 최고점 순위가 다르면 평균 순위가 답이고 최고점은 한 줄 덧붙입니다. "
    "지금·현재의 값과 개수(재시작 수 포함)를 물으면 지금 값이 답이고 구간 증가분은 덧붙임으로만 씁니다. "
    + _SCOPED_TAIL
)
LATENCY_SOURCE_ENV = "AI_LATENCY_SOURCE_FIND"


def latency_source_on() -> bool:
    """AI_LATENCY_SOURCE_FIND (chart ai.latencySourceFind, off by default) while ai.windowValuesScoped is on, at each use."""
    return switch.env_on(LATENCY_SOURCE_ENV) and scoped_on()


# ai.latencySourceFind: one sentence after the trend words: where a service's latency percentile comes from.
LATENCY_SOURCE_WORDS = (
    " 질문이 출처를 말하지 않았고 서비스의 지연 분위수를 묻는다면 `_bucket` 히스토그램 이름을 `prometheus_metrics`로 먼저 찾고 그 서비스 "
    "레이블(이름·job·배포 이름)이 붙었는지는 질의로 확인하세요: 지표 이름 하나만 보고 히스토그램이 없다고 말하지 말고, "
    "트레이스 표본의 최댓값은 분위수가 아니며, 히스토그램이 둘 이상이면 각 값과 이름을 적고 어느 것을 답으로 했는지 한 줄로 말하세요."
)
SCOPED_SOURCE_WORDS = (
    " 질문이 셀 출처(트레이스·스팬, 로그, 지표)를 말하면 그 출처로 세고, 말하지 않았을 때만 히스토그램·카운터를 먼저 쓰세요. "
    "답에 어느 출처로 셌는지 한 줄 적으세요."
)
HISTOGRAM_WORDS = (
    " 지연 히스토그램 이름은 단위가 seconds일 수도 milliseconds일 수도 있으니 `prometheus_metrics`는 단위 없는 조각(duration, latency 등)으로 "
    "찾고 `_bucket`으로 끝나는 이름을 고르세요."
)
TRACE_WORDS = (
    " 분위수·비율은 Prometheus에 그 히스토그램·카운터가 있으면 그것으로 셉니다(모든 요청을 셈). `traces_metrics`의 `quantile_over_time`과 "
    "`traces_compare`의 분위수·최댓값은 저장된 스팬 표본에서 낸 근사값이니 히스토그램이 없을 때만 쓰고, 답에 트레이스에서 낸 근사라고 적으세요. "
    "트레이스는 느린 요청이 어디서 시간을 썼는지 설명할 때 씁니다."
)
# The words of the trace line that sent the error rate and latency trend to traces_metrics, which the trend line above sends
# to prometheus_query; with the switch on, that sentence speaks of the trend the traces show.
TRACE_TREND_OLD = "오류율·지연 추이는 `traces_metrics`"
TRACE_TREND_NEW = "트레이스에서 낸 추이는 `traces_metrics`"

TRACES_METRICS_ANCHOR = "for p95 latency per service."
TRACES_METRICS_WORDS = (
    " A quantile here is an estimate from the stored span sample; the quantile over every request in one window comes from a "
    "Prometheus histogram when there is one."
)
PROMETHEUS_METRICS_WORDS = (
    " A latency histogram's name may carry seconds or milliseconds: search for a part without the unit (duration, latency) "
    "and pick the name ending in _bucket."
)


def offer_window_values(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_WINDOW_VALUES on, traces_metrics and prometheus_metrics say what a quantile
    from them is and how to find a latency histogram, where those tools are offered at all (so after the gates); else as they are."""
    if not on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        name = fn.get("name")
        described = fn.get("description")
        if name not in ("traces_metrics", "prometheus_metrics") or not isinstance(described, str):
            out.append(t)
            continue
        if name == "prometheus_metrics":
            described += PROMETHEUS_METRICS_WORDS
        elif TRACES_METRICS_ANCHOR in described:
            described = described.replace(TRACES_METRICS_ANCHOR, TRACES_METRICS_ANCHOR + TRACES_METRICS_WORDS, 1)
        else:
            described += TRACES_METRICS_WORDS
        out.append({**t, "function": {**fn, "description": described}})
    return out
