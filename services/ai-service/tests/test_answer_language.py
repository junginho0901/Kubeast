"""A message that is only a name, a number or code keeps the conversation's language; one that says anything else is
answered in its own."""
import pytest

from app.services.ai.language import detect_response_language, only_names, spoken

EARLIER = ["depot 네임스페이스에서 죽는 파드 있어?"]


@pytest.mark.parametrize("message", ["ledger-worker", "quartz", "depot/ledger-7d9f", "42", "`kubectl get po`", "14:05", "v1.2.3 ledger-worker",
                                     "{app=\"ledger\"}", "quartz."])
def test_a_bare_name_number_or_code_keeps_the_language_before(message):
    assert only_names(message)
    assert detect_response_language(spoken(message, EARLIER)) == "Korean"


@pytest.mark.parametrize("message", ["show me the logs", "why?", "yes", "English please", "and the other one", "ok", "continue", "restart",
                                     "what about ledger-worker"])
def test_words_said_in_english_are_answered_in_english(message):
    assert spoken(message, EARLIER) == message
    assert detect_response_language(spoken(message, EARLIER)) == "English"


def test_the_last_message_that_says_a_language_counts():
    said = ["파드 상태 보여줘", "now tell me in English", "quartz"]
    assert spoken("ledger-worker", said) == "now tell me in English"
    assert spoken("ledger-worker", []) == "ledger-worker"
    assert spoken("ledger-worker", ["quartz"]) == "ledger-worker"
    assert spoken("원장", ["show logs"]) == "원장"
