"""A turn that has nothing to do with a dashboard gets the base note, not the drawing keys.

Two fixed texts per turn (the base and the base with the keys), so what a model reads does not change from call to call
of a turn and a cached prefix stays; no read is made to choose one.
"""
import inspect
from types import SimpleNamespace

import pytest

from app.services.ai import dashboard_builder, dashboard_draft, streaming
from app.services.ai.dashboard_builder import DRAW_KEYS, LAYOUT_KEYS, NOTE_BASE, NOTE_FULL
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import chat, notes_in, offered, say
from tests.test_module_ai_tools import READER, WRITER, WRITES_ELSEWHERE, db  # noqa: F401

BASE_CHARS_BEFORE_THE_KEYS = 4350


def turn(message, tools, history=(), override=None):
    return dashboard_builder.wants_detail(message, tools, history, override)


def said(role, content):
    return SimpleNamespace(role=role, content=content)


def test_the_base_note_is_the_size_it_was_before_the_keys():
    assert len(NOTE_BASE) <= BASE_CHARS_BEFORE_THE_KEYS + 60
    assert DRAW_KEYS not in NOTE_BASE and LAYOUT_KEYS not in NOTE_BASE
    assert NOTE_FULL == NOTE_BASE + DRAW_KEYS + LAYOUT_KEYS
    assert dashboard_builder.NOTE == NOTE_BASE


@pytest.mark.parametrize("message", [
    "why is pod web-7d9 crashing?", "how many nodes does the cluster have", "show the stack trace of the failing job",
    "what is the memory request of the api deployment", "파드가 왜 재시작해?", "노드 상태 알려줘", "", None,
    # everyday operations words that also name a dashboard's looks (a review's examples), and what they mean here
    "배치 잡이 왜 실패했어?", "파드 축출 이유", "파드가 반복해서 재시작해", "로그가 계속 쌓여", "yaml 주석 지워줘",
    "the systemd unit of kubelet is failing", "단위 테스트가 실패해", "why was the pod evicted again", "the cron job repeatedly fails",
    "검색 선택이 안 돼", "show the log line that failed", "which unit file does kubelet use",
])
def test_a_question_that_is_not_about_a_dashboard_gets_the_base_note(modules_on, message):
    tools = offered(WRITER)
    assert turn(message, tools) is False
    note = dashboard_builder.note(tools, turn(message, tools))
    assert note == NOTE_BASE and len(note) <= BASE_CHARS_BEFORE_THE_KEYS + 60 and DRAW_KEYS not in note


@pytest.mark.parametrize("message", [
    "create a dashboard for the shop namespace", "make a panel that shows restarts", "add a legend on the right",
    "대시보드 범례 오른쪽으로 옮겨줘", "패널 임계값 추가해줘", "show the unit in bytes on the left axis", "stacked areas please",
    "repeat the panel for each pod",
    # a dashboard's words that are not "dashboard" or "panel" (a review's examples)
    "add a cpu graph for each node", "add a chart of restarts", "make the chart lines thicker", "change the colors of the series",
    "put the memory line on the right side", "CPU 그래프 하나 더 그려줘", "차트 색 바꿔줘", "선 두껍게 해줘", "축을 오른쪽으로 옮겨줘",
])
def test_a_request_about_a_dashboard_gets_the_full_note(modules_on, message):
    tools = offered(WRITER)
    assert turn(message, tools) is True
    assert dashboard_builder.note(tools, True) == NOTE_FULL


def test_the_new_dashboard_screen_always_gets_the_full_note(modules_on):
    tools = offered(WRITER)
    assert turn("cpu by pod", tools, override=dashboard_draft.SYSTEM) is True
    assert turn("cpu by pod", tools, override="a floating chat's own prompt") is False


def test_a_turn_after_an_answer_that_held_a_builder_write_gets_the_full_note(modules_on):
    tools = offered(WRITER)
    held = [said("user", "build it"), said("assistant", "<details>dashboards_create</details> It waits for your approval.")]
    assert turn("rename it", tools, history=held) is True
    assert turn("rename it", tools, history=[said("assistant", "<details>dashboards_patch</details>")]) is True
    assert turn("rename it", tools, history=[said("assistant", "the pod restarted")]) is False
    # only the last answer counts
    older = [said("assistant", "dashboards_create"), said("user", "thanks"), said("assistant", "welcome")]
    assert turn("ok", tools, history=older) is False


def test_without_a_builder_write_there_is_no_note_at_all(modules_on):
    reads = offered(READER)
    assert dashboard_builder.note(reads, False) is None and dashboard_builder.note(reads, True) is None
    assert dashboard_builder.note(None, True) is None and dashboard_builder.note([], False) is None
    assert turn("create a dashboard", reads) is False
    assert dashboard_builder.note(offered(WRITES_ELSEWHERE), False) == NOTE_BASE


def test_both_texts_take_the_victorialogs_words():
    for text in (NOTE_BASE, NOTE_FULL):
        swapped = dashboard_builder.note_for(text, "victorialogs")
        assert "LogsQL" in swapped and "(store prometheus, victorialogs or tempo)" in swapped
        assert dashboard_builder.note_for(text, "loki") == text


async def test_note_of_gives_the_text_the_turn_asked_for(modules_on, monkeypatch):
    async def loki(_service, _cluster, _deadline):
        return "loki"

    monkeypatch.setattr(dashboard_builder, "_log_backend", loki)
    tools, reads = offered(WRITER), offered(READER)
    assert await dashboard_builder.note_of(SimpleNamespace(), tools) == NOTE_BASE
    assert await dashboard_builder.note_of(SimpleNamespace(), tools, detail=True) == NOTE_FULL
    assert await dashboard_builder.note_of(SimpleNamespace(), reads, detail=True) is None


async def test_the_chat_sends_the_base_note_to_a_question_about_a_pod_and_the_full_one_to_a_dashboard_request(monkeypatch, modules_on, db):  # noqa: F811
    asked = {}
    for name, question in (("pod", "Why is pod web-1 restarting?"), ("dashboard", "Make a dashboard of the web service: its requests.")):
        turn_ = await chat(monkeypatch, replies=[say("ok")], ask=question)
        asked[name] = [m["content"] for m in turn_.sent[0]["messages"] if m["role"] == "system" and m["content"] in (NOTE_BASE, NOTE_FULL)]
    assert asked["pod"] == [NOTE_BASE] and asked["dashboard"] == [NOTE_FULL]
    # one fixed text for every call of the turn: the second call reads the same words as the first
    assert len(notes_in(turn_.sent[0]["messages"])) == 1


def test_the_chat_passes_what_the_turn_holds_and_reads_nothing_more():
    source = inspect.getsource(streaming._session_chat_turn)
    assert "dashboard_builder.wants_detail(message, tools, recent_history, system_prompt_override)" in source
    assert "note_of(service, tools, detail=detail)" in source
