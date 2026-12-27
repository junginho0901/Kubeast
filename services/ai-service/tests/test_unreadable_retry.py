"""A call whose arguments could not be read, and was made again and answered, is not listed as not looked at."""
import json

from app.services.ai import tool_calls
from app.services.investigation import verdict


def test_a_retried_unreadable_call_is_not_listed_as_failed():
    broken = {"tool": "k8s_get_events", "args": {}, "error": tool_calls.UNREADABLE_ARGS}
    again = {"tool": "k8s_get_events", "args": {"namespace": "apps"}}
    facts = verdict.Facts()

    def failed(log):
        return [i for i in verdict.lists(log, facts, ["k8s_get_events"])["not_looked_at"] if "call" in i]

    assert failed([broken, again]) == []
    assert [i["call"] for i in failed([broken])] == [1]
    assert [i["call"] for i in failed([again, broken])] == [2]  # nothing answered after it
    assert [i["call"] for i in failed([broken, {"tool": "k8s_get_pod_logs", "args": {"pod_name": "web"}}])] == [1]
