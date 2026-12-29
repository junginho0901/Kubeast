"""What the answer says when a change it proposed is dropped: not the sentence that says it was made."""
import pytest

from app.services.ai import screen_assist as sa

from tests.test_ai_answer_words import FACTS, VIEW, _client
from tests.test_screen_assist_view import _post

TAKEN, KEPT = {"id": "remove_filter", "args": {"n": 1}}, {"id": "remove_filter", "args": {"n": 7}}


@pytest.mark.parametrize("said,words", [("I took both filters off.", "show all"), ("필터를 둘 다 지웠습니다.", "전부 보여줘")])
@pytest.mark.parametrize("actions,notice", [([TAKEN, KEPT], "part_dropped"), ([KEPT], "nothing_changed"), ([TAKEN], None)])
def test_a_sentence_is_shown_only_when_nothing_it_may_speak_of_was_dropped(monkeypatch, said, words, actions, notice):
    client, *_ = _client(monkeypatch, answer={"say": said, "actions": actions}, permissions=(sa.PERMISSION, sa.READ_PERMISSION))
    got = _post(client, {"task": "adjust_view", "actions": ["remove_filter"], "text": words, "view": VIEW, "facts": FACTS}).json()
    ids = [n["id"] for n in got.get("notices", [])]
    assert got["say"] == ("" if notice else said), got
    assert [i for i in ids if i in ("part_dropped", "nothing_changed")] == ([notice] if notice else []), got
