"""A message that is only a name, a number or code keeps the conversation's language; one that says anything else is
answered in its own."""
import pytest

from tests.test_chat_turn_edges import one_turn
from app.services.ai.language import detect_response_language, only_names, spoken

EARLIER = ["depot 네임스페이스에서 죽는 파드 있어?"]


@pytest.mark.parametrize("message", ["ledger-worker", "quartz", "quartz?", "quartz, ledger", "depot/ledger-7d9f", "ledger-worker pod",
                                     "3 pods", "42", "14:05", "v1.2.3 ledger-worker", "café-api", "follow-up?", "Describe",
                                     "`kubectl get po`", "kubectl get pods -n depot", "{app=\"ledger\"}", "why?", "yes", "ok",
                                     "continue", "restart", "yes please",
                                     "Error: failed to create pod: the server rejected it", "NAME   READY   STATUS",
                                     "Liveness probe failed: HTTP probe failed with statuscode: 500", "apiVersion: v1\nkind: Pod\nmetadata:\n  name: a",
                                     "error: You must be logged in to the server (Unauthorized)", "kubectl logs worker-0 -n depot --previous",
                                     "Unable to connect to the server: dial tcp 10.1.2.3:443: i/o timeout",
                                     "[ERROR] connection lost", "fatal: not a git repository", "kubectl get pods -n depot",
                                     "```\nthe pod is not ready\n```"])
def test_a_name_a_short_reply_or_pasted_output_keeps_the_language_before(message):
    assert only_names(message)
    assert detect_response_language(spoken(message, EARLIER)) == "Korean"


@pytest.mark.parametrize("message", ["show me the logs", "why is it down?", "English please", "and the other one",
                                     "what about ledger-worker", "delete ledger-worker", "please restart quartz",
                                     "it's 5:30", "let's re-check", "who's on-call?", "pods crashing again?",
                                     "what does this mean?\nError: failed to create pod", "helm upgrade fails, what should I do?",
                                     "kubectl says forbidden, why?", "Error rate is high, find out why", "why does x | json fail?",
                                     "fix this: the pod restarts", "please explain this: OOMKilled again",
                                     "The answer is wrong: the pod is in ledger", "Correction: I meant ledger-worker, not ledger",
                                     "Next step: restart the deployment", "I see this in the log: connection refused",
                                     "[urgent] please look at depot", "Seen on the dashboard: memory keeps growing",
                                     "Symptom: requests hang after the deploy"])
def test_an_english_sentence_or_request_is_answered_in_english(message):
    assert spoken(message, EARLIER) == message
    assert detect_response_language(spoken(message, EARLIER)) == "English"


def test_korean_inside_code_alone_is_still_korean():
    assert spoken("`원장 로그`", ["show me the logs"]) == "`원장 로그`"


def test_the_last_message_that_says_a_language_counts():
    said = ["파드 상태 보여줘", "now tell me in English", "quartz"]
    assert spoken("ledger-worker", said) == "now tell me in English"
    assert spoken("ledger-worker", []) == "ledger-worker"
    assert spoken("ledger-worker", ["quartz"]) == "ledger-worker"
    assert spoken("원장", ["show logs"]) == "원장"


def test_the_cause_mode_answers_in_the_conversations_language(monkeypatch):
    from app.services.ai import cause_mode
    from tests.test_cause_mode import ALL_TOOLS

    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    question = "`why does the ledger pod keep crashing`"
    assert only_names(question)
    turn = cause_mode.chat_turn(question, ALL_TOOLS, said=spoken(question, ["원장 쪽 좀 봐줘"]))
    assert turn.korean and turn.language == "Korean"
    assert not cause_mode.chat_turn(question, ALL_TOOLS).korean


@pytest.mark.asyncio
async def test_the_words_for_no_answer_to_a_bare_name_are_in_the_conversations_language(monkeypatch):
    _, saved, _ = await one_turn(monkeypatch, "k8s_get_resources", {}, {}, said=("depot 파드 봐줘", "quartz"), reply="",
                                 finish="content_filter")
    assert "콘텐츠 필터" in [row["content"] for row in saved if row["role"] == "assistant"][-1]


# the Korean is quoted or pasted: the sentence is the person's and is English
@pytest.mark.parametrize("message", ['what does "파드가 죽었다" mean', "why does the log say '연결 실패' every hour",
                                     "explain this line\n2026-12-28 07:00:00 ERROR 결제 실패"])
def test_korean_that_is_quoted_or_pasted_does_not_name_the_language(message):
    assert detect_response_language(spoken(message, EARLIER)) == "English"


@pytest.mark.parametrize("message", ['"worker" 파드가 왜 죽어', "이 로그 왜 이래\n2026-12-28 07:00:00 ERROR failed", '"파드 목록"',
                                     "why\n'연결 실패'", "depot 봐줘"])
def test_korean_of_the_persons_own_is_answered_in_korean(message):
    assert detect_response_language(spoken(message, EARLIER)) == "Korean"
