"""What the tool descriptions tell the model about facts the answers carry."""
from app.services.ai.tools import K8S_READONLY_TOOLS


def _described(name):
    return next(t["function"]["description"] for t in K8S_READONLY_TOOLS if t["function"]["name"] == name)


def test_unknown_cluster_status_may_be_checks_off():
    assert "unknown = never checked, or health checks are off" in _described("clusters_list")


def test_optimization_says_the_statefulset_exception_and_an_unread_store():
    described = _described("optimization")
    for said in ("except for a StatefulSet", "store_failed", "store_refused"):
        assert said in described
