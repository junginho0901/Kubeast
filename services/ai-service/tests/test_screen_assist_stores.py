import pytest

from app.services.ai import screen_assist as sa

# The words a panel of Prometheus queries was told before the other stores had their own: kept letter for letter.
PROMETHEUS = {
    "fix_query": (
    "The panel's query failed or shows nothing. Propose a corrected query with set_query (and set_kind or set_unit when they are wrong); say what was wrong. "
    "When the screen sends TARGETS (what the check of the query's scrape targets found: how many are up, down or missing, by job), say first whether the cause is a target that is down or missing, and propose a query only when targets are up."
),
    "write_query": (
    "Write the query the person describes with set_query on the query they name or the first one; use a metric name from the list when one fits, never invent one that is not listed. "
    "When the metric is one of a pod or a container (kube_pod_*, container_*) and the person names no namespace, workload or pod, do not write a cluster-wide sum: ask for the namespace (ask field namespace) and leave actions empty. "
    "When no listed name fits, leave actions empty and say in plain words: the metric you looked for (its usual name, such as kube_pod_container_status_restarts_total), what produces it (such as kube-state-metrics for kube_*), and one thing the person can look at instead; never say only that the list holds no metric."
),
}
NAMES = ["k8s_namespace_name", "k8s_pod_name"]


def message(task, *stores, labels=NAMES):
    queries = [{"ref_id": "ABCD"[i], "store": s, "expr": ""} for i, s in enumerate(stores)]
    body = {"panel": {"kind": "logs", "queries": queries}, "text": "pods of the alpha namespace", "labels": labels, "metrics": []}
    return sa.build_messages(task, body, ["set_query"], None)[1]["content"]


@pytest.mark.parametrize("task", ["fix_query", "write_query"])
def test_prometheus_words_and_ask_fields_are_unchanged(task):
    content = message(task, "prometheus", "__expr_math")
    assert content.startswith(f"TASK: {PROMETHEUS[task]}\nALLOWED ask fields: namespace, metric, range, kind\n")


@pytest.mark.parametrize("task", ["fix_query", "write_query"])
@pytest.mark.parametrize("store", ("loki", "victorialogs", "tempo"))
def test_a_log_or_trace_store_is_told_no_metric_words_and_its_own_names(task, store):
    content = message(task, store)
    told = content.split("ACTIONS:")[0]
    for word in ("metric name from the list", "kube_", "container_", "TARGETS"):
        assert word not in told
    assert "holds no metric names" in told and "copied from label_names" in told
    assert "ALLOWED ask fields: range, kind\n" in told
    assert '"label_names": ["k8s_namespace_name", "k8s_pod_name"]' in content


def test_a_panel_of_both_is_told_both():
    told = message("write_query", "loki", "prometheus").split("ACTIONS:")[0]
    assert "holds no metric names" in told
    assert "For a query whose store is prometheus: " + PROMETHEUS["write_query"] in told
    assert "ALLOWED ask fields: namespace, metric, range, kind" in told


def test_each_language_is_told_what_it_needs():
    told = message("write_query", "loki")
    assert "always begins with a stream selector" in told
    assert "resource.service.name may be used when it is not listed" in told
    assert "say which one you left out" in told
    assert "do not say the store lacks a name" in message("write_query", "loki", labels=[])


@pytest.mark.parametrize("task", ["fix_query", "write_query"])
@pytest.mark.parametrize("stores", [("loki",), ("tempo",), ("victorialogs", "prometheus")])
def test_a_full_list_of_names_is_told_to_be_cut(task, stores):
    full = [f"label_{i}" for i in range(100)]
    told = message(task, *stores, labels=full).split("ACTIONS:")[0]
    assert "label_names is full (100 names)" in told and "Never answer that the store lacks a name" in told
    assert "label_names is full" not in message(task, *stores, labels=full[:99]).split("ACTIONS:")[0]


@pytest.mark.parametrize("task", ["fix_query", "write_query"])
def test_prometheus_words_are_unchanged_with_a_full_list(task):
    full = [f"label_{i}" for i in range(100)]
    assert message(task, "prometheus", labels=full).startswith(f"TASK: {PROMETHEUS[task]}\nALLOWED ask fields")
