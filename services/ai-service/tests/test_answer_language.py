"""Code decides the answer's language in two cases: Korean outside quotes and code is Korean, and with no Korean earlier a
message without it is English. In a Korean conversation a message without Korean is left to the model, by one instruction."""
import time

import pytest

from tests.test_chat_turn_edges import one_turn
from app.services.ai.language import Undecided, answer_language, build_language_directive, detect_response_language, for_lines, spoken

EARLIER = ["depot 네임스페이스에서 죽는 파드 있어?"]


@pytest.mark.parametrize("message", ["ledger-worker", "why does it restart", "Error: ImagePullBackOff", "`kubectl get po`",
                                     'what does "파드가 죽었다" mean', "```\n결제 실패\n```"])
def test_a_message_without_korean_of_its_own_in_a_korean_conversation_is_left_to_the_model(message):
    said = spoken(message, [*EARLIER, message])
    assert isinstance(said, Undecided) and said == EARLIER[0]
    directive = build_language_directive(said)
    assert "If it holds an English sentence or request the user wrote, write your entire response in English." in directive
    assert "errors, YAML, command output" in directive and "(Korean, unless" in directive


@pytest.mark.parametrize("message", ["depot 봐줘", '"worker" 파드가 왜 죽어', "이 로그 왜 이래\n2026-12-28 07:00:00 ERROR failed",
                                     "2026-12-28에 배포한 뒤로 계속 이래\nthe server could not find the requested resource",
                                     "error: 이게 왜 나와\nthe server could not find the requested resource"])
@pytest.mark.parametrize("earlier", [EARLIER, ["show me the pods"]])
def test_korean_outside_quotes_and_code_is_answered_in_korean(message, earlier):
    said = spoken(message, earlier)
    assert said == message and not isinstance(said, Undecided) and detect_response_language(said) == "Korean"


@pytest.mark.parametrize("message", ["ledger-worker", "why does it restart", 'what does "파드가 죽었다" mean', "quartz"])
def test_a_conversation_without_korean_is_answered_in_english(message):
    said = spoken(message, ["show me the pods", message])
    assert not isinstance(said, Undecided) and detect_response_language(said) == "English"
    assert "The user's current message is in English" in build_language_directive(said)


def test_a_server_line_follows_the_answer_only_where_the_model_chose():
    said = spoken("ledger-worker", EARLIER)
    assert detect_response_language(for_lines(said, "Two pods.")) == "English"
    assert detect_response_language(for_lines(said, 'The log says "결제 실패" twice.')) == "English"
    for answer in ("파드가 둘입니다.", "", "```\nx\n```"):
        assert detect_response_language(for_lines(said, answer)) == "Korean"
    assert for_lines("depot 봐줘", "Two pods.") == "depot 봐줘"


def test_the_cause_mode_answers_in_the_conversations_language(monkeypatch):
    from app.services.ai import cause_mode
    from tests.test_cause_mode import ALL_TOOLS

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    question = "`why does the ledger pod keep crashing`"
    turn = cause_mode.chat_turn(question, ALL_TOOLS, said=spoken(question, ["원장 쪽 좀 봐줘"]))
    assert turn.undecided and "LANGUAGE OVERRIDE above" in turn.language_line()
    turn.shown("The ledger pod keeps crashing.")
    assert not turn.korean
    turn.shown("원장 파드가 계속 죽습니다.")
    assert turn.korean
    assert not cause_mode.chat_turn(question, ALL_TOOLS).korean


@pytest.mark.asyncio
async def test_the_words_for_no_answer_to_a_bare_name_are_in_the_conversations_language(monkeypatch):
    _, saved, _ = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=("depot 파드 봐줘", "quartz"), reply="",
                                 finish="content_filter")
    assert "콘텐츠 필터" in [row["content"] for row in saved if row["role"] == "assistant"][-1]


# the answer before says what the conversation is in by now
@pytest.mark.parametrize("answered", ["Two pods are restarting.",
                                      'The log says "결제 서버 연결에 실패했습니다" and "잠시 후 다시 시도해 주세요" every minute.',
                                      "```\n결제 서버 연결에 실패했습니다\n```\nThe payment call fails."])
@pytest.mark.parametrize("message", ["ledger-worker", "why does it restart"])
def test_after_an_english_answer_a_message_without_korean_is_answered_in_english(answered, message):
    said = spoken(message, [*EARLIER, message], answered)
    assert not isinstance(said, Undecided) and detect_response_language(said) == "English"


@pytest.mark.parametrize("answered", ["", "파드가 둘 재시작합니다.", "ledger-worker 파드가 계속 다시 시작합니다. 마지막 종료 까닭은 메모리 부족입니다.", "```\nx\n```"])
def test_after_a_korean_answer_or_none_the_model_chooses(answered):
    assert isinstance(spoken("ledger-worker", EARLIER, answered), Undecided)


def test_an_english_line_of_the_server_stays_english_under_an_answer_that_quotes_korean():
    said = spoken("ledger-worker", EARLIER)
    answer = "The log says **결제 실패** twice, so the payment call is failing."
    assert detect_response_language(for_lines(said, answer)) == "English"


@pytest.mark.parametrize("finish,used_all", [("content_filter", True), ("length", True), (None, True), (None, False)])
def test_the_words_for_no_answer_are_in_both_languages_where_the_model_chose(finish, used_all):
    from app.services.ai.chat_steps import no_answer

    said = spoken("ledger-worker", EARLIER)
    both = no_answer(said, "chat.maxSteps", finish, used_all=used_all)
    korean = no_answer(EARLIER[0], "chat.maxSteps", finish, used_all=used_all)
    english = no_answer("show me", "chat.maxSteps", finish, used_all=used_all)
    assert both == f"{korean}\n\n{english}"
    assert isinstance(spoken("ledger-worker", EARLIER, both), Undecided)  # it says nothing of the conversation's language


_PODS = [f"ledger-worker-deployment-7d9f8b6c5-x{i}kzq CrashLoopBackOff" for i in range(16)]
_LIST = "\n".join(f"- {pod}" for pod in _PODS)
_TABLE = "\n".join(["| name | status |", "|---|---|", *(f"| {pod} |" for pod in _PODS)])


# a Korean answer that is mostly names: what was read does not say what the answer is in
@pytest.mark.parametrize("answered", [_LIST, _TABLE, "\n".join(f"{i}. {pod}" for i, pod in enumerate(_PODS)),
                                      f"파드 목록입니다.\n\n{_LIST}", f"{_TABLE}\n\n위 파드가 재시작 중입니다.",
                                      f"파드 목록입니다.\n{_LIST}\n모두 재시작 중입니다.", f"> {_PODS[0]}\n\n로그에 남은 줄입니다.",
                                      f"파드 목록입니다.\n```\n{_TABLE}", f"```\n{_TABLE}"])
@pytest.mark.parametrize("message", ["ledger-worker", "ok"])
def test_after_a_korean_answer_of_lists_or_tables_the_model_chooses(answered, message):
    assert isinstance(spoken(message, [*EARLIER, message], answered), Undecided)


@pytest.mark.parametrize("answered", ["The payment call is failing: the log line reads 결제 실패, twice an hour, from the ledger pods.",
                                      "파드 상태 ledger-worker CrashLoopBackOff Pending"])
def test_an_answer_between_the_two_is_left_to_the_model(answered):
    assert answer_language(answered) == ""
    assert isinstance(spoken("ledger-worker", EARLIER, answered), Undecided)


def test_an_english_answer_that_shows_a_korean_log_is_still_english():
    for answered in ("The pod fails. The log:\n```\n결제 서버 연결 실패\n```", "Two lines were read.\n> 결제 서버 연결 실패",
                     "Two pods are restarting:\n- 결제 서버 연결 실패"):
        assert answer_language(answered) == "English"


def test_a_server_line_under_a_list_is_korean_and_under_an_english_answer_english():
    said = spoken("ledger-worker", EARLIER)
    for answer in (_LIST, _TABLE, f"파드 목록입니다.\n{_LIST}"):
        assert detect_response_language(for_lines(said, answer)) == "Korean"
    assert detect_response_language(for_lines(said, f"Sixteen pods restart.\n{_LIST}")) == "English"


@pytest.mark.parametrize("unit", ["“a", "‘a", "「a", '"a', " 'a", "`a", "```a", "|", "- "])
def test_a_long_message_of_unclosed_marks_is_read_at_once(unit):
    text = (unit * 64000)[:64000]
    start = time.perf_counter()
    spoken(text, [text], text)
    assert time.perf_counter() - start < 1
