# pytest 전역 fixture — `app.config.settings` 모듈을 stub 으로 대체.
#
# 이유: 실제 `app.config.Settings` 는 BaseSettings (pydantic) 라 시스템
# 환경변수를 자동으로 읽어 들이는데, 사용자 OS 에 K8S_API_HOST / KEY_DIR /
# K8S_API_IP 같은 (Settings class 에 정의 안 된) 환경변수가 set 되어 있으면
# `extra_forbidden` 으로 import 자체가 실패함. test 는 환경 의존 없이 돌아야
# 하므로 sys.modules 에 fake module 주입.
#
# 주의: 이 stub 은 pytest 실행 시점에만 적용 (conftest.py 는 pytest 가 자동
# 로드). production 배포 / uvicorn 기동 시점엔 영향 없음.

import sys
from types import ModuleType


class _StubSettings:
    """필요한 attribute 만 정의 + getattr fallback 으로 None 반환."""

    OPENAI_OPTIMIZATION_MAX_TOKENS = 900
    OPENAI_API_KEY = "test"
    OPENAI_MODEL = "gpt-4"
    OPENAI_BASE_URL = ""
    DEBUG = False
    allowed_origins_list = ["http://localhost:5173"]

    def __getattr__(self, name):
        # 정의 안 된 settings.* 는 모두 None (or 0) — test 시 default fallback 작동
        return None


_stub_module = ModuleType("app.config")
_stub_module.settings = _StubSettings()
sys.modules["app.config"] = _stub_module


import pytest


# These hold a chat's requests byte for byte as they were; the rule about names (language.NAME_RULE), which every turn
# has had since, is left out of them. test_chat_turn_edges.py and test_answer_language.py hold the rule.
_PINNED_BEFORE_THE_NAME_RULE = frozenset((
    "test_ask_once_more_subscription", "test_ask_once_more_with_cause_naming", "test_cause_mode_off",
    "test_cause_naming_switch", "test_cause_questions_switch", "test_chat_steps", "test_dashboard_builder",
    "test_fault_onset_switch", "test_service_knowledge", "test_v079_switches_off"))


@pytest.fixture(autouse=True)
def _pinned_before_the_name_rule(request, monkeypatch):
    if request.module.__name__.rsplit(".", 1)[-1] not in _PINNED_BEFORE_THE_NAME_RULE:
        return
    from app.services.ai import language

    monkeypatch.setattr(language, "NAME_RULE", "")


# The same for the line under an answer of a turn that called no tool (chat_steps.unread_note): these modules hold an
# answer's words without it; test_chat_turn_edges.py holds the line.
_PINNED_BEFORE_THE_UNREAD_NOTE = frozenset((
    "test_answer_endings", "test_answer_endings_review", "test_ask_once_more", "test_ask_once_more_subscription",
    "test_ask_once_more_with_cause_naming", "test_cause_conclusion", "test_failed_answer_saved", "test_fake_fireworks",
    "test_subscription_end_to_end"))


@pytest.fixture(autouse=True)
def _pinned_before_the_unread_note(request, monkeypatch):
    if request.module.__name__.rsplit(".", 1)[-1] not in _PINNED_BEFORE_THE_UNREAD_NOTE:
        return
    from app.services.ai import chat_steps

    monkeypatch.setattr(chat_steps, "unread_note", lambda question: "")


@pytest.fixture(autouse=True)
def _fresh_audit_readiness():
    """감사 준비 확인(audit_writer)은 결과를 READY_TTL_SEC 동안 모듈 전역에 기억한다 — 앞 시험이 남긴 "불가"가
    다음 시험의 쓰기 경로를 503으로 막지 않게, 시험마다 처음 상태로 돌린다."""
    from app.services import audit_writer

    audit_writer._ready_cache.update(at=0.0, ok=True, error=None)
    audit_writer._write_broken = False
    audit_writer._rows_seen = audit_writer._rows_refused
    audit_writer._check = None  # 앞 시험의 이벤트 루프에서 띄운 확인은 이 시험의 확인이 아니다
    audit_writer._check_tasks.clear()
    yield


# These hold a chat's requests to the bytes of an earlier release or of the person's own words. The block a turn adds to
# the question (app/services/ai/facts.py: the time among it) is left out of them; test_chat_facts.py holds the block.
_HELD_WITHOUT_CHAT_FACTS = {
    "test_ask_once_more_subscription", "test_cause_brief_path", "test_cause_counter_check", "test_cause_lean_note",
    "test_cause_lean_note_paths", "test_cause_mode_off", "test_cause_mode_subscription", "test_cause_naming_switch",
    "test_cause_questions_switch", "test_chat_attachments",
    "test_fault_onset_switch", "test_service_knowledge", "test_subscription_parity_bytes",
    "test_chat_attachments_subscription", "test_chat_steps", "test_dashboard_builder", "test_subscription_end_to_end",
    "test_v079_switches_off",
}


@pytest.fixture(autouse=True)
def _chat_without_facts(request, monkeypatch):
    if request.module.__name__.rsplit(".", 1)[-1] not in _HELD_WITHOUT_CHAT_FACTS:
        return
    from app.services.ai import facts

    async def nothing(*args, **kwargs):
        return ""

    monkeypatch.setattr(facts, "chat_note", nothing)
