"""ai.causeMode off (AI_CAUSE_MODE false or unset) sends the model what it sent before the switch, to the byte: the chat's
and the floating chat's messages and tools for a cause question in Korean, English and French, the chat's round of tools,
an alert investigation's calls and what both ask tool-server (test_v079_switches_off.py's hashes, which hold every switch
since 0.7.8 off). On, a question that is not a cause question and the floating chat are as they are off."""
import pytest

from tests.test_v079_switches_off import V078, V079_SWITCHES, _first_call, _what_the_model_reads

SWITCH = "AI_CAUSE_MODE"


@pytest.mark.asyncio
@pytest.mark.parametrize("value", ["false", "0", "off", ""])
async def test_off_the_model_is_sent_what_it_was_sent_before(monkeypatch, value):
    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv(SWITCH, value)
    assert await _what_the_model_reads(monkeypatch) == V078


@pytest.mark.asyncio
@pytest.mark.parametrize("question", ["List the pods in the shop namespace.", "shop 네임스페이스의 파드 목록 보여줘",
                                      "Restart the web deployment in shop."])
async def test_on_another_question_is_sent_what_it_is_sent_off(monkeypatch, question):
    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    off = await _first_call(monkeypatch, question, False)
    monkeypatch.setenv(SWITCH, "true")
    assert await _first_call(monkeypatch, question, False) == off


@pytest.mark.asyncio
async def test_on_the_floating_chat_is_sent_what_it_is_sent_off(monkeypatch):
    from tests.test_v079_switches_off import QUESTIONS, _sha

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("REDACTION_PII", "true")
    monkeypatch.setenv(SWITCH, "true")
    for language, question in QUESTIONS.items():
        first = await _first_call(monkeypatch, question, True)
        assert _sha(first["messages"]) == V078[f"floating messages {language}"]
        assert _sha(first["tools"]) == V078["floating tools"]


@pytest.mark.asyncio
async def test_on_a_cause_question_is_sent_the_mode(monkeypatch):
    """The other side of the tests above: the same rig with the switch on sends the mode's prompt and at most 20 tools."""
    from app.services.ai import cause_mode, prompts
    from tests.test_v079_switches_off import QUESTIONS

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(SWITCH, "true")
    for question in (QUESTIONS["ko"], QUESTIONS["en"]):  # the French one is not taken: English and Korean only
        first = await _first_call(monkeypatch, question, False)
        offered = {t["function"]["name"] for t in first["tools"]}
        assert len(offered) <= cause_mode.TOOL_LIMIT
        assert first["messages"][0]["content"] == prompts.cause_mode_message(offered)


@pytest.mark.asyncio
async def test_off_with_alert_routing_on_an_alert_question_is_sent_what_it_was(monkeypatch):
    """The alert words change the tools only inside the mode: off, the first call does not depend on them."""
    from app.services.ai import cause_mode

    for name in V079_SWITCHES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AI_ALERT_ROUTING", "true")
    monkeypatch.delenv(SWITCH, raising=False)
    # the store serves its status: alerts_list is offered with `routing`, the case the new logic is for
    from tests import test_v079_switches_off as stand_in

    monkeypatch.setitem(stand_in.V078_FEATURES, "alertStore", {**stand_in.V078_FEATURES["alertStore"], "routing": True})
    question = "why didn't the alert reach anyone?"
    sent = await _first_call(monkeypatch, question, False)
    (alerts_list,) = [t for t in sent["tools"] if t["function"]["name"] == "alerts_list"]
    assert "routing" in alerts_list["function"]["parameters"]["properties"]
    monkeypatch.setattr(cause_mode, "asks_about_alerts", lambda text: False)
    monkeypatch.setattr(cause_mode, "ALERT_FIRST", ())
    assert await _first_call(monkeypatch, question, False) == sent
