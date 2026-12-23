# dashboards_profiles comes and goes with the cluster's profile store (features.profileStore, which k8s-service leaves out
# with the module or the store off): no store, unknown features or another cluster mean no tool and so no model tokens.

from app.services.ai import features

TOOL = ["dashboards_profiles"]


def test_the_tool_is_offered_only_where_the_cluster_has_a_profile_store():
    on = {"profileStore": {"enabled": True, "clusters": ["self"]}}
    assert features.gated_names(TOOL, on, "self") == TOOL
    assert features.gated_names(TOOL, on, "other") == []
    assert features.gated_names(TOOL, {"profileStore": {"enabled": False, "clusters": ["self"]}}, "self") == []
    # the module or the store off: the key is not in the answer
    assert features.gated_names(TOOL, {"prometheus": {"enabled": True}}, "self") == []
    # k8s-service did not answer
    assert features.gated_names(TOOL, None, "self") == []
    assert features.gated(TOOL[0])


def test_a_trace_or_log_store_does_not_stand_for_a_profile_store():
    feats = {"traceStore": {"enabled": True, "clusters": ["self"]}, "logSearch": {"enabled": True, "clusters": ["self"]}}
    assert features.gated_names(TOOL, feats, "self") == []
