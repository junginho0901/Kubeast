# The words the model is given about log levels: the filter logs_labels gives, no word search for "error" and no fixed
# label name of one setup, for Loki and VictoriaLogs.

import json
import re

from app.services.ai import log_store_words as words
from app.services.ai.prompts import SYSTEM_MESSAGE
from app.services.ai.tools import K8S_READONLY_TOOLS
from app.services.investigation import prompt as investigation

FIXED = re.compile(r'k8s[_.](namespace|pod|container)[_.]name')
WORD_SEARCH = re.compile(r'\|=\s*\\?"error|\} error\b')


def _log_tools():
    tools = [t for t in K8S_READONLY_TOOLS if t["function"]["name"] in words.LOG_TOOL_NAMES]
    return [json.dumps(t["function"], ensure_ascii=False) for t in tools + words.vl_tools(tools)]


def test_the_log_tools_name_no_label_of_one_setup_and_search_no_error_word():
    for text in _log_tools():
        assert not FIXED.search(text), text
        assert not WORD_SEARCH.search(text.replace('\\"', '"')), text
    assert sum("level" in t for t in _log_tools() if '"logs_labels"' in t) == 2


def test_the_prompts_take_the_level_filter_the_store_gives():
    line = SYSTEM_MESSAGE.split("**로그는 세고 묶어서 보세요**")[1].split("\n")[0]
    source = open(investigation.__file__, encoding="utf-8").read()
    rule = source.split("When logs_query is offered")[1].split("When traces_search is offered")[0]
    for text in (line, rule):
        assert not FIXED.search(text), text
        assert '|= "error"' not in text.replace('\\"', '"'), text
        assert "filters" in text and "text_filters" in text, text


def test_the_log_tools_show_no_fixed_level_filter():
    for text in _log_tools():
        assert 'level="error"' not in text.replace('\\"', '"'), text


def test_a_level_filter_that_finds_nothing_leaves_room_for_a_word_search():
    line = SYSTEM_MESSAGE.split("**로그는 세고 묶어서 보세요**")[1].split("\n")[0]
    source = open(investigation.__file__, encoding="utf-8").read()
    rule = source.split("When logs_query is offered")[1].split("When traces_search is offered")[0]
    assert "낱말로도" in line
    assert "words too" in rule
    query = [t for t in _log_tools() if '"name": "logs_query"' in t]
    assert len(query) == 2 and all("words too" in t or "낱말로도" in t for t in query)
