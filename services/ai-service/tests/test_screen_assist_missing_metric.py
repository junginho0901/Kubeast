from app.services.ai import screen_assist as sa


def test_write_query_says_what_is_missing_when_no_listed_name_fits():
    words = sa.TASK_WORDS["write_query"]
    assert "never invent one that is not listed" in words
    assert "kube-state-metrics" in words
    assert "one thing the person can look at instead" in words
