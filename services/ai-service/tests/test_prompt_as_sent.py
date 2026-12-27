"""AI Chat's request with the rules every turn has now. The tests that hold a request byte for byte leave
language.NAME_RULE out (tests/conftest.py), so these hold it in: where it stands, that nothing else is sent with it, and
its words."""
import pytest

from app.services.ai import language
from tests.test_v079_switches_off import QUESTIONS, _first_call, _sha


def _system(request):
    return [m["content"] for m in request["messages"] if m["role"] == "system"]


@pytest.mark.asyncio
@pytest.mark.parametrize("floating", [False, True])
@pytest.mark.parametrize("lang", ["ko", "en"])
async def test_a_first_question_is_sent_the_name_rule_and_nothing_else_with_it(monkeypatch, floating, lang):
    rule = language.NAME_RULE
    sent = await _first_call(monkeypatch, QUESTIONS[lang], floating)
    monkeypatch.setattr(language, "NAME_RULE", "")
    without = await _first_call(monkeypatch, QUESTIONS[lang], floating)
    changed = [(a, b) for a, b in zip(_system(without), _system(sent), strict=True) if a != b]
    assert rule and sent["tools"] == without["tools"] and len(changed) == 1
    assert changed[0][0].startswith("LANGUAGE OVERRIDE") and changed[0][1] == changed[0][0] + "\n" + rule


def test_the_words_of_the_two_rules():
    assert _sha([language.NAME_RULE, language.EARLIER_TURNS_RULE]) == "3ac34d913629b6ab113cae07930f23b46ad227f09d8123a2d6c197746cd5700e"
