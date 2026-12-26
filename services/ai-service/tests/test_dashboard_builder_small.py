"""The builder's small faults: a request that mixes Korean and English, a log query of a named store of the other kind,
and the model's answer for a dashboard of many variables."""
from types import SimpleNamespace

import pytest

from app.services.ai import dashboard_builder, dashboard_plan as plans, features
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import WRITER, offered  # noqa: F401


@pytest.mark.parametrize("message", ["dashboard 만들어줘", "shop 네임스페이스 panel 하나 추가해줘", "cart dashboard를 만들어 줘", "create a 대시보드 please"])
def test_a_request_of_both_languages_is_a_build(modules_on, message):
    assert dashboard_builder.builds(message, offered(WRITER))


@pytest.mark.parametrize("message", ["dashboard 파드가 왜 죽었는지 봐줘", "grafana-dashboards 파드 메모리 그래프 그려줘", "dashboard 가 왜 느려?"])
def test_a_question_about_a_dashboard_is_no_build(modules_on, message):
    assert not dashboard_builder.builds(message, offered(WRITER))
