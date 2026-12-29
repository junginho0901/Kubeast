"""The builder's small faults: a request that mixes Korean and English, a log query of a named store of the other kind,
and the model's answer for a dashboard of many variables."""
from types import SimpleNamespace

import pytest

from app.services.ai import dashboard_builder, dashboard_plan as plans, features
from tests.module_tools_on import modules_on  # noqa: F401
from tests.test_dashboard_builder import WRITER, offered  # noqa: F401


@pytest.mark.parametrize("message", ["dashboard 만들어줘", "shop 네임스페이스 panel 하나 추가해줘", "cart dashboard를 만들어 줘", "create a 대시보드 please"])
def test_a_request_of_both_languages_is_a_build(modules_on, message):
    assert dashboard_builder.builds(message, offered(WRITER))


@pytest.mark.parametrize("message", ["dashboard 파드가 왜 죽었는지 봐줘", "grafana-dashboards 파드 메모리 그래프 그려줘", "dashboard 가 왜 느려?"])
def test_a_question_about_a_dashboard_is_no_build(modules_on, message):
    assert not dashboard_builder.builds(message, offered(WRITER))


def _service(log_search):
    async def get_features():
        if log_search is None:
            raise RuntimeError("down")
        return {"logSearch": log_search}
    return SimpleNamespace(cluster_name="c1", k8s_service=SimpleNamespace(get_features=get_features))


def _rows(backend, queries):
    doc = {"spec": {"panels": {pid: {"kind": "logs", "title": pid, "queries": [{"refId": "A", "expr": "x" if q["store"] == "victorialogs" else '{a="b"}', **q}]} for pid, q in queries.items()},
                    "layout": {"items": [{"panel": pid} for pid in queries]}}}
    return {r.id: r.queries[0] for r in plans.panels(doc, {}, 3600, backend=backend)}


async def _backend(monkeypatch, log_search):
    monkeypatch.setattr(features, "_cache", {})
    return await dashboard_builder._log_backend(_service(log_search), "c1", __import__("time").monotonic() + 5)


async def test_a_named_store_is_checked_by_its_own_kind(monkeypatch):
    backend = await _backend(monkeypatch, {"backend": "loki", "stores": [{"name": "vl", "kind": "victorialogs"}, {"name": "old", "kind": "loki"}]})
    rows = _rows(backend, {"vl": {"store": "victorialogs", "source": "vl"}, "old": {"store": "loki", "source": "old"},
                           "wrong": {"store": "loki", "source": "vl"}, "default": {"store": "victorialogs"}})
    assert [rows[p].check for p in ("vl", "old", "wrong", "default")] == ["pending", "pending", "error", "error"]
    assert "VictoriaLogs" in rows["wrong"].message and "Loki" in rows["default"].message


async def test_an_unread_log_store_blocks_neither_language(monkeypatch):
    backend = await _backend(monkeypatch, None)
    rows = _rows(backend, {"vl": {"store": "victorialogs"}, "loki": {"store": "loki"}, "other": {"store": "nope"}})
    assert [rows[p].check for p in ("vl", "loki", "other")] == ["pending", "pending", "error"]
    assert backend != "victorialogs"  # the note keeps its Loki words


def test_the_model_reads_one_count_for_the_variables_past_the_checks_reads():
    rows = [{"name": f"v{i}", "check": "ok" if i < 8 else "not_checked", "message": "" if i < 8 else "not read: …"} for i in range(200)]
    rows[0] = {"name": "v0", "check": "empty", "message": "nothing"}
    fields = dashboard_builder.pending_fields({"checked": {"panels": 1}, "variables": rows})
    assert fields == {"checked": {"panels": 1}, "variables": [{"name": "v0", "check": "empty", "message": "nothing"}], "variables_not_read": 192}


@pytest.mark.parametrize("backend", ["loki", "victorialogs"])
def test_the_notes_log_examples_take_the_filter_the_labels_gave(backend):
    text = dashboard_builder.note_for(dashboard_builder.NOTE, backend)
    assert "<level filter>" in text and "logs_labels" in text
    for fixed in ('|= "error"', "k8s.", "k8s_", "} error"):
        assert fixed not in text
