"""The patterns of cause_mode.is_cause_question and of cause_verify's report section and call numbers read a long text in
time linear in its length: each answers as the pattern it replaced did (the earlier ones are written out here) on random
texts of the characters and words they read, and 200,000 characters built to make the earlier ones slow are read in
under a second."""
import random
import re
import sys
import time

import pytest

from app.services.ai import cause_mode, cause_verify

OLD_EN_CHANGE = re.compile(
    r"(?:^|[.!?;\n]\s*|\b(?:please|pls|can you|could you|would you|and|then|also|now)\s+)"
    r"(?:restart|delete|remove|scale|roll ?back|rollout|apply|patch|cordon|uncordon|drain|suspend|trigger|annotate|label|"
    r"fix|edit|exec)\b")
OLD_SENTENCES = re.compile(r"[.!?。？]+(?=\s|$)|\n+")
OLD_BARE_WHY = re.compile(r"\s*(?:but |so )?(?:why|왜|왜요|왜지|왜죠|왜 그래|왜 그런가요|왜 그럴까)\s*")
OLD_HEADING = re.compile(r"^[ \t]{0,3}(?:#{1,6}[ \t]+(.+?)[ \t#]*|(?:\*\*|__)([^*_\n]{1,80}?)(?:\*\*|__)[ \t]*:?[ \t]*)$",
                         re.M)
OLD_LABEL = re.compile(r"^[ \t]*(?:[-*][ \t]+)?(?:\*\*|__)?[ \t]*((?:the |main |likely |probable )?root[ -]?cause|"
                       r"(?:the |main |likely |probable )?cause|근본[ \t]?원인|주[ \t]?원인|원인)[ \t]*(?:\*\*|__)?[ \t]*[:：]"
                       r"[ \t]*(?:\*\*|__)?(.*)$", re.I | re.M)
OLD_CALL_SAID = re.compile(r"\bcalls?\s+#?((?:\d+(?:\s*(?:,|and|&)\s*#?)?)+)|\ud638\ucd9c\s*#?(\d+)|(\d+)\s*\ubc88\s*\ud638\ucd9c",
                           re.I)

QUESTION_PARTS = [".", "..", "!", "?", ";", "。", "？", "\n", "\n\n", " ", "  ", "\t", "\r", "\x0b", "\u00a0", "\u3000",
                  "restart", "delete", "fix", "roll back", "please", "and", "then", "now", "can you", "why", "but ", "so ",
                  "왜", "왜요", "왜 그래", "crash", "pod-1", "v1.2", "deployment.apps", "x", "실패", "재시작 해줘"]
REPORT_PARTS = ["#", "##", "######", "#######", " ", "  ", "\t", "    ", "**", "__", "*", "_", ":", "：", "-", "- ", "\n",
                "\n\n", "root cause", "Root Cause", "root-cause", "cause", "Cause", "the ", "main ", "likely ", "원인",
                "근본 원인", "주원인", "possible", "Summary", "app-1", "x", "\x00"]
CALL_PARTS = ["call", "calls", "Call", "CALLS", " ", "  ", "\t", "\n", "#", "1", "23", "0", "007", ",", " and ", "&", "and",
              "\ud638\ucd9c", "\ubc88", "[", "]", "x", "."]


def texts(parts, n=4000, longest=24, seed=0):
    rnd = random.Random(seed)
    return ["".join(rnd.choice(parts) for _ in range(rnd.randint(0, longest))) for _ in range(n)]


def reports(n=3000, seed=4):
    # lines laid out as headings and labels are: indent, a mark, the words, what may close the line
    rnd = random.Random(seed)
    starts = ["", " ", "   ", "    ", "\t"]
    marks = ["#", "##", "######", "#######", "# ", "## ", "**", "__", "- ", "* ", "- **", "*", ""]
    ends = ["", " ", "#", " ##", "\t", "**", "__", ":", " :", "：", "**:", " **", "x"]
    words = REPORT_PARTS + ["root cause", "cause", "the root cause", "원인", "a", " "]

    def line():
        body = "".join(rnd.choice(words) for _ in range(rnd.randint(0, 4)))
        return rnd.choice(starts) + rnd.choice(marks) + rnd.choice(["", " ", "\t", "  "]) + body + rnd.choice(ends)
    return ["\n".join(line() for _ in range(rnd.randint(1, 4))) for _ in range(n)]


def matches(pattern, text):
    return [(m.span(), m.groups()) for m in pattern.finditer(text)]


def test_the_change_pattern_finds_what_the_earlier_one_found():
    for text in texts(QUESTION_PARTS):
        assert bool(cause_mode._EN_CHANGE.search(text)) == bool(OLD_EN_CHANGE.search(text)), repr(text)


def test_the_sentences_and_a_bare_why_are_what_the_earlier_patterns_gave():
    for text in texts(QUESTION_PARTS, seed=1):
        sentences = cause_mode._SENTENCES.split(text)
        assert sentences == OLD_SENTENCES.split(text), repr(text)
        for s in sentences:
            assert bool(cause_mode._BARE_WHY.fullmatch(s.strip())) == bool(OLD_BARE_WHY.fullmatch(s)), repr(s)


def test_the_regex_space_is_what_strip_takes():
    for code in range(0x110000):
        c = chr(code)
        assert bool(re.fullmatch(r"\s", c)) == c.isspace() == (c.strip() == ""), hex(code)


@pytest.mark.parametrize("new, old", [(cause_verify._HEADING, OLD_HEADING), (cause_verify._LABEL, OLD_LABEL)],
                         ids=["heading", "label"])
def test_the_report_patterns_match_where_and_what_the_earlier_ones_did(new, old):
    for text in texts(REPORT_PARTS, seed=2) + texts(REPORT_PARTS, n=1000, longest=80, seed=3) + reports():
        assert matches(new, text) == matches(old, text), repr(text)
        a, b = new.search(text), old.search(text)
        assert (a and (a.span(), a.groups())) == (b and (b.span(), b.groups())), repr(text)


def test_the_call_numbers_are_what_the_earlier_pattern_read():
    for text in texts(CALL_PARTS, seed=5) + texts(CALL_PARTS, n=1000, longest=80, seed=6):
        assert matches(cause_verify._CALL_SAID, text) == matches(OLD_CALL_SAID, text), repr(text)


LONG = 200_000


@pytest.mark.parametrize("text", ["\n" * LONG, "." * LONG + "x", ". " * (LONG // 2), " " * LONG + "x"],
                         ids=["line breaks", "dots", "dot space", "spaces"])
def test_a_long_question_is_read_in_under_a_second(text):
    start = time.perf_counter()
    cause_mode.is_cause_question(text)
    assert time.perf_counter() - start < 1.0


@pytest.mark.parametrize("text", ["\t" * LONG, "\t#" * (LONG // 2) + "\x00", "# a" + "\t#" * (LONG // 2) + "\x00",
                                  "**a**" + " " * LONG + "x", "cause" + "\t" * LONG + "x", "root cause **" + " " * LONG],
                         ids=["tabs", "tab hash", "heading", "bold", "label", "label bold"])
def test_a_long_report_is_read_in_under_a_second(text):
    start = time.perf_counter()
    cause_verify._section(text)
    assert time.perf_counter() - start < 1.0


@pytest.mark.parametrize("text", ["0" * LONG, "1 " * (LONG // 2), "calls " + "1, " * (LONG // 3),
                                  "0" * LONG + "\ubc88"],
                         ids=["digits", "digit space", "calls", "digits and the korean word"])
def test_a_long_answer_is_read_for_its_call_numbers_in_under_a_second(text):
    start = time.perf_counter()
    cause_verify._calls_said(text)
    assert time.perf_counter() - start < 1.0


PAST_INT_DIGITS = sys.get_int_max_str_digits() + 1
KO_CALL, KO_NTH = chr(0xD638) + chr(0xCD9C), chr(0xBC88)  # the Korean word for a call, and the one after its number


@pytest.mark.skipif(sys.get_int_max_str_digits() == 0, reason="this interpreter's int() has no digit limit")
@pytest.mark.parametrize("text, numbers", [
    ("call " + "1" * PAST_INT_DIGITS, set()),
    ("calls 7 and " + "9" * PAST_INT_DIGITS, {7}),
    (KO_CALL + " #" + "3" * LONG, set()),
    ("8" * PAST_INT_DIGITS + KO_NTH + " " + KO_CALL + ", call 2", {2}),
], ids=["call", "calls", "the korean word before", "the korean word after"])
def test_a_number_past_the_digit_limit_of_int_names_no_call(text, numbers):
    with pytest.raises(ValueError):
        int(max(re.findall(r"\d+", text), key=len))
    start = time.perf_counter()
    assert cause_verify._calls_said(text) == numbers
    assert time.perf_counter() - start < 1.0
