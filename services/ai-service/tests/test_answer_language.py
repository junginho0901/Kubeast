"""Code decides the answer's language in two cases: Korean outside quotes and code is Korean, and with no Korean earlier a
message without it is English. In a Korean conversation a message without Korean is left to the model, by one instruction."""
import pytest

from tests.test_chat_turn_edges import one_turn
from app.services.ai.language import Undecided, build_language_directive, detect_response_language, for_lines, spoken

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
