"""A request to make a dashboard that holds a cause word ("5xx 원인 보는 대시보드 만들어 줘") stays out of the cause question
mode while the dashboards builder's writes are offered (dashboard_builder.builds, the check before cause_mode.chat_turn in
streaming.py); a cause question with no such request goes to the cause mode as before, and with the module off the cause
mode takes the same sentence as in 0.8.4."""
import hashlib
import json
from datetime import datetime

import pytest

from app.services.ai import cause_mode, dashboard_builder, facts
from tests.module_tools_on import modules_off, modules_on  # noqa: F401
from tests.test_dashboard_builder import WRITER, chat, notes_in, offered, say
from tests.test_module_ai_tools import db  # noqa: F401

BUILD = ["5xx 원인 보는 대시보드 만들어 줘", "에러 원인 파악용 패널 추가해 줘", "Build a dashboard to find the root cause of 5xx errors",
         "Create a dashboard that shows why checkout is slow"]
PLAIN = ["web 서비스 RED 대시보드 만들어 줘", "Make a dashboard of the web service"]
CAUSE = ["Why does the dashboard at this address keep failing?", "Why does app-1 keep restarting?", "5xx 원인이 뭐야?", "대시보드가 왜 안 떠?", "What is the root cause of the dashboard errors?",
         "대시보드에 보이는 파드 생성 실패 원인이 뭐야?", "왜 이 패널이 그려지지 않아?", "Why does the CI build fail? The dashboard is red.",
         "Why does the dashboard import fail?"]


def _sha(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, default=str).encode()).hexdigest()


class _StoppedClock(datetime):
    """The time the question's facts block names (ai/facts.py, to the minute), the same for both turns compared."""

    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 1, 15, 12, 0, tzinfo=tz)


def names(request):
    return [t["function"]["name"] for t in request["tools"]]


def in_cause_mode(request):
    return cause_mode.RULES in request["messages"][0]["content"]


@pytest.mark.parametrize("ask", BUILD)
def test_builds_is_true_for_a_request_to_make_a_dashboard_while_the_writes_are_offered(modules_on, ask):
    assert dashboard_builder.builds(ask, offered(WRITER)) is True


@pytest.mark.parametrize("ask", CAUSE + [None, "", 5])
def test_builds_is_false_without_a_request_to_make_one(modules_on, ask):
    assert dashboard_builder.builds(ask, offered(WRITER)) is False


def test_builds_is_false_without_the_writes_or_with_the_module_off(modules_on):
    from tests.test_dashboard_builder import READER
    assert dashboard_builder.builds(BUILD[0], offered(READER)) is False
    assert dashboard_builder.builds(BUILD[0], []) is False and dashboard_builder.builds(BUILD[0], None) is False


def test_builds_is_false_with_the_module_off(modules_off):
    assert dashboard_builder.builds(BUILD[0], offered(WRITER)) is False


@pytest.mark.parametrize("ask", BUILD)
async def test_a_request_to_make_a_dashboard_with_a_cause_word_keeps_the_builder(monkeypatch, modules_on, db, ask):
    turn = await chat(monkeypatch, replies=[say("ok")], ask=ask, cause=True)
    first = turn.sent[0]
    assert "dashboards_create" in names(first)
    assert len(notes_in(first["messages"])) == 1
    assert not in_cause_mode(first)


@pytest.mark.parametrize("ask", CAUSE)
async def test_a_cause_question_goes_to_the_cause_mode_as_before(monkeypatch, modules_on, db, ask):
    turn = await chat(monkeypatch, replies=[say("ok")], ask=ask, cause=True)
    first = turn.sent[0]
    assert in_cause_mode(first)
    assert "dashboards_create" not in names(first)
    assert notes_in(first["messages"]) == []


@pytest.mark.parametrize("ask", BUILD)
async def test_with_the_module_off_the_cause_mode_takes_the_sentence_as_in_0_8_4(monkeypatch, modules_off, db, ask):
    monkeypatch.setattr(facts, "datetime", _StoppedClock)
    turn = await chat(monkeypatch, replies=[say("ok")], ask=ask, cause=True)
    first = turn.sent[0]
    assert in_cause_mode(first) == cause_mode.is_cause_question(ask)
    assert "dashboards_create" not in names(first)
    # the request is the bytes it was before the check existed: the same turn with the check made to answer no
    monkeypatch.setattr(dashboard_builder, "builds", lambda message, tools: False)
    await db.create_session("s2", user_id="u1", title="t")
    before = await chat(monkeypatch, replies=[say("ok")], ask=ask, cause=True, session="s2")
    assert _sha(first) == _sha(before.sent[0])
