"""What the alerted workload declares, read beside an investigation and kept for the report window
(investigation/service_context.py): off, no call and nothing new; on, never the run's failure and nothing for the model."""

import asyncio
import json
import logging
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from app.api_investigations import detail_of
from app.database import utcnow
from app.services.investigation import past as inv_past
from app.services.investigation import runner, service_context, store
from tests.test_alert_investigation import FakeService, cfg, completion, install_loop, row

LABELS = {"alertname": "KubePodCrashLooping", "namespace": "apps", "pod": "web-7d9f4-x2kqp"}
ANSWER = {"found": True, "target": {"resource_type": "deployments", "namespace": "apps", "name": "web"},
          "owner": {"value": "PLANTED-OWNER", "source": "annotation"}, "tier": {"value": "1", "source": "label"},
          "runbook": {"value": "https://wiki.example.com/web", "source": "annotation"},
          "slo": [{"target": "99.9", "window": "30d", "source": "annotation"}], "invalid": ["slo"], "keys": {"owner": "k"}}


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv("SERVICE_KNOWLEDGE_ENABLED", "true")


def k8s(monkeypatch, answer=ANSWER, status=200, gate=None, error=None):
    """k8s-service as the read sees it; the calls it got."""
    calls = []

    class Client:
        def __init__(self, authorization=None, cluster_name=None):
            self.who = (authorization, cluster_name)
            self.client = self

        async def get(self, url, params=None):
            calls.append((self.who, url, params))
            if gate is not None:
                await gate.wait()
            if error is not None:
                raise error
            return httpx.Response(status, json=answer, request=httpx.Request("GET", "http://k8s-service" + url))

    monkeypatch.setattr(service_context, "K8sServiceClient", Client)
    return calls


async def run(monkeypatch, row_of=None, replies=None):
    """run_one over a fake model; the fields it stored and what the model was sent."""
    service = FakeService(replies or [completion(content="## Summary\nok")])
    audits, stored = [], {}
    install_loop(monkeypatch, service, audits)

    async def finish(db, inv_id, **fields):
        stored.update(fields)

    async def link(c, db, r):
        return ""

    monkeypatch.setattr(store, "finish", finish)
    monkeypatch.setattr(runner, "link_for", link)
    status = await runner.run_one(cfg(), None, row_of or row(labels=LABELS))
    assert "PLANTED-OWNER" not in json.dumps(audits, default=str)
    return status, stored, json.dumps(service.completions.calls, default=str)


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [None, "", "false", "0", "off"])
async def test_off_reads_nothing_and_stores_nothing(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("SERVICE_KNOWLEDGE_ENABLED", raising=False)
    else:
        monkeypatch.setenv("SERVICE_KNOWLEDGE_ENABLED", value)
    calls = k8s(monkeypatch)
    status, stored, _ = await run(monkeypatch)
    assert status == "done" and calls == [] and "service_context" not in stored


@pytest.mark.asyncio
async def test_on_the_row_keeps_the_fields_and_the_model_gets_what_it_got_without(monkeypatch):
    monkeypatch.delenv("SERVICE_KNOWLEDGE_ENABLED", raising=False)
    k8s(monkeypatch)
    _, without, sent_without = await run(monkeypatch)

    monkeypatch.setenv("SERVICE_KNOWLEDGE_ENABLED", "true")
    calls = k8s(monkeypatch)
    status, stored, sent = await run(monkeypatch)
    assert status == "done"
    assert calls == [(("Bearer investigator-token", "self"), "/service-context",
                      {"resource_type": "pods", "resource_name": "web-7d9f4-x2kqp", "namespace": "apps",
                       "slo": "false"})]
    kept = stored["service_context"]
    assert set(kept) == {"target", "owner", "tier", "runbook", "read_at"}  # no SLO, no keys
    assert kept["owner"] == {"value": "PLANTED-OWNER", "source": "annotation"} and kept["target"]["name"] == "web"
    assert sent == sent_without and "PLANTED-OWNER" not in sent and stored["report"] == without["report"]


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [dict(status=500), dict(status=404), dict(status=403),
                                     dict(error=httpx.ConnectError("refused")), dict(answer=["not", "an", "object"]),
                                     dict(answer={"found": False})])
async def test_a_read_that_fails_leaves_the_run_as_it_is(monkeypatch, on, failure):
    k8s(monkeypatch, **failure)
    status, stored, _ = await run(monkeypatch)
    assert status == "done" and stored["report"] == "## Summary\nok" and "service_context" not in stored


@pytest.mark.asyncio
async def test_a_read_that_never_answers_ends_at_its_limit_and_says_so_in_the_log(monkeypatch, on, caplog):
    monkeypatch.setattr(service_context, "READ_SECONDS", 0.05)
    k8s(monkeypatch, gate=asyncio.Event())
    with caplog.at_level(logging.WARNING, logger="kubeast.ai"):
        status, stored, _ = await asyncio.wait_for(run(monkeypatch), timeout=10)
    assert status == "done" and "service_context" not in stored
    assert "service context not read for an investigation on cluster self: TimeoutError" in caplog.text


@pytest.mark.asyncio
async def test_the_model_is_called_while_the_read_still_waits(monkeypatch, on):
    gate = asyncio.Event()
    k8s(monkeypatch, gate=gate)

    class Service(FakeService):
        def _get_tools_definition(self):
            gate.set()  # the run is past its start and the read has not answered yet
            return super()._get_tools_definition()

    service = Service([completion(content="## Summary\nok")])
    install_loop(monkeypatch, service, [])
    progress = {}
    await asyncio.wait_for(runner.investigate(cfg(), row(labels=LABELS), progress), timeout=2)
    assert (await progress["service_context"])["tier"]["value"] == "1"


@pytest.mark.asyncio
async def test_a_failed_run_keeps_it_and_a_stopped_one_cancels_the_read(monkeypatch, on):
    k8s(monkeypatch)
    status, stored, _ = await run(monkeypatch, replies=[completion(content="")])
    assert status == "failed" and stored["service_context"]["tier"]["value"] == "1"

    k8s(monkeypatch, gate=asyncio.Event())
    seen = {}

    async def stopped(c, r, progress):
        progress["service_context"] = seen["task"] = service_context.start(r, "t", incident=False)
        await asyncio.sleep(0)
        raise asyncio.CancelledError

    monkeypatch.setattr(runner, "investigate", stopped)
    with pytest.raises(asyncio.CancelledError):
        await runner.run_one(cfg(), None, row(labels=LABELS))
    await asyncio.sleep(0)
    assert seen["task"].cancelled()


@pytest.mark.asyncio
async def test_what_is_not_asked(monkeypatch, on):
    calls = k8s(monkeypatch)
    for r, incident in ((row(labels=LABELS), True), (row(labels=LABELS, namespace=""), False),
                        (row(labels={"alertname": "X", "job": "web", "workload": "web"}), False)):
        assert service_context.start(r, "t", incident=incident) is None
    # the row's namespace is not the object's where exported_namespace names another: the collector's would be asked
    for labels in ({"namespace": "monitoring", "exported_namespace": "shop", "deployment": "grafana"},
                   {"namespace": "monitoring", "exported_namespace": "ml", "exported_pod": "trainer-0"}):
        assert service_context.start(row(labels=labels, namespace="monitoring"), "t", incident=False) is None
    assert calls == []
    # a label's namespace is not taken: the row's alone
    await service_context.start(row(labels={**LABELS, "namespace": "other"}), "t", incident=False)
    await service_context.start(row(labels={**LABELS, "exported_namespace": "apps", "exported_pod": "web-1"}), "t", incident=False)
    assert [c[2]["namespace"] for c in calls] == ["apps", "apps"]


def test_the_object_an_alert_names():
    of = service_context.target_of
    assert of({"pod": "web-1", "deployment": "web", "job": "scrape"}) == ("deployments", "web")
    assert of({"job_name": "nightly-1", "pod": "p"}) == ("jobs", "nightly-1")
    assert of({"pod": "kube-state-metrics-6c-abcde", "exported_pod": "web-1"}) == ("pods", "web-1")
    assert of({"pod": "kube-state-metrics-6c-abcde"}) is None and of({"pod": "node-exporter-x2kqp"}) is None
    assert of({"deployment": "kube-state-metrics"}) == ("deployments", "kube-state-metrics")
    assert of({"pod": "x" * 254}) is None and of({"pod": 3}) is None and of(None) is None


def test_no_credential_and_no_wrong_shape_is_kept():
    secret = "ghp_" + "a1B2" * 9
    kept = service_context.kept({**ANSWER, "owner": {"value": secret, "source": "annotation"},
                                 "tier": {"value": "12", "source": "label"},
                                 "runbook": {"value": "https://wiki.example.com/" + "a" * 500, "source": "annotation"}})
    assert kept is not None and set(kept) == {"target", "invalid", "read_at"} and kept["invalid"] == ["owner"]
    assert secret not in json.dumps(kept)
    # a field k8s-service refused is named without its text
    assert service_context.kept({"found": True, "target": {}, "invalid": ["runbook", "slo"]})["invalid"] == ["runbook"]
    assert service_context.kept({"found": True, "target": {}, "slo": ANSWER["slo"], "invalid": ["slo"]}) is None


def test_a_runbook_whose_query_reads_as_a_credential_is_refused_as_k8s_service_refuses_it():
    cases = json.loads((Path(__file__).parent / "fixtures" / "runbook_query_cases.json").read_text())
    for address in cases["refused"]:
        kept = service_context.kept({"found": True, "target": {}, "runbook": {"value": address, "source": "annotation"}})
        assert kept["invalid"] == ["runbook"] and "runbook" not in kept, address
    for address in cases["kept"]:
        kept = service_context.kept({"found": True, "target": {}, "runbook": {"value": address, "source": "annotation"}})
        assert kept["runbook"]["value"] == address and "invalid" not in kept, address


def test_the_report_has_the_key_only_with_something_read_and_the_model_never_reads_it_from_a_past_one():
    base = dict(id="inv-1", cluster="self", fingerprint="fp", alertname="X", severity="", namespace="apps", status="done",
                skip_reason="", received_at=None, started_at=None, finished_at=None, repeat_count=1, last_seen_at=None,
                model="", total_tokens=None, iterations=0, tool_calls=[], labels={}, annotations={}, starts_at=None,
                generator_url="", alertmanager_url="", provider="", prompt_tokens=None, completion_tokens=None,
                report="r", error="", requested_by="")
    empty = detail_of(SimpleNamespace(**base, service_context=None))
    assert empty == detail_of(SimpleNamespace(**base)) and "service_context" not in empty
    kept = service_context.kept(ANSWER)
    assert detail_of(SimpleNamespace(**base, service_context=kept)) == {**empty, "service_context": kept}
    # what the model reads of earlier investigations selects these three columns alone
    assert list(inv_past.statement(cluster="self", fingerprint="fp", namespace="apps", before=utcnow(), now=utcnow(),
                                   limit=1).selected_columns.keys()) == ["id", "received_at", "result"]


def test_the_plain_pod_beside_an_exported_namespace_is_the_scraped_one():
    of = service_context.target_of
    assert of({"namespace": "apps", "exported_namespace": "apps", "pod": "controller-1"}) is None
    assert of({"exported_namespace": "apps", "pod": "controller-1", "deployment": "web"}) == ("deployments", "web")
    assert of({"pod": "web-1"}) == ("pods", "web-1")



@pytest.mark.asyncio
async def test_an_exported_pod_with_no_exported_namespace_is_not_read(monkeypatch):
    monkeypatch.setenv("SERVICE_KNOWLEDGE_ENABLED", "true")

    async def never(*a):
        raise AssertionError("asked")

    monkeypatch.setattr(service_context, "_read", never)
    row = SimpleNamespace(namespace="monitoring", cluster="self", labels={"namespace": "monitoring", "exported_pod": "db-0"})
    task = service_context.start(row, "t", incident=False)
    if task is not None:
        task.cancel()
    assert task is None


def test_an_attached_object_is_not_the_pod_beside_it():
    of = service_context.target_of
    assert of({"persistentvolumeclaim": "data-db-0", "pod": "db-0"}) is None
    assert of({"ingress": "shop", "pod": "ingress-nginx-controller-1"}) is None
    assert of({"horizontalpodautoscaler": "web", "exported_pod": "web-1"}) is None
    assert of({"persistentvolumeclaim": "data-db-0", "statefulset": "db"}) == ("statefulsets", "db")
