from app.services.ai.tools import module_tools


def test_audit_search_says_a_started_entry_is_not_a_lost_outcome():
    fn = next(t["function"] for t in module_tools() if t["function"]["name"] == "audit_search")
    result = fn["parameters"]["properties"]["result"]["description"]
    for word in ("phase started", "request_id", "one action", "without the result filter"):
        assert word in result
