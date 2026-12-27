"""The queries the code writes for a draft's pieces, held in one file the Go query readers of every log and trace store
test too (internal/traces and internal/logsearch, TestDraftPieceQueries...): a shape one store refuses fails there."""
import json
import pathlib

from app.services.ai import dashboard_pieces
from tests.test_dashboard_pieces import LOKI, NO_LEVEL, board, sources

FIXTURE = pathlib.Path(__file__).parents[2] / "k8s-service-go/internal/testdata/draft_piece_queries.json"
# the filters as the level read writes them (logsearch nameFilter and textPattern)
VL = {**LOKI, "name": "log.level", "filters": {"error": 'log.level:~"(?i)^(error|fatal)$"'}}
VL_WORDS = {**NO_LEVEL, "text_filters": {"error": '_msg:~"(?i)level=(error|fatal)"'}}


def written(panels, got, variables=()):
    doc = board(panels)
    if variables:
        doc["spec"]["variables"] = list(variables)
    out, _words, not_put, problems, _taken = dashboard_pieces.expand(doc, got)
    assert (not_put, problems) == ([], [])
    return [p["queries"][0]["expr"] for p in out["spec"]["panels"].values()]


def queries():
    several = {"name": "namespace", "kind": "query", "multi": True, "current": {"value": "shop"}, "query": {"label": "namespace"}}
    logs = {"a": {"from": "logs/errors", "where": {"namespace": "shop"}}, "b": {"from": "logs/levels", "where": {"namespace": "shop", "app": "web"}}}
    one = {"a": {"from": "logs/errors", "where": {"namespace": "shop"}}}
    traces = {"a": {"from": "traces/errors", "where": {"resource.service.name": "api"}},
              "b": {"from": "traces/slow", "where": {"resource.service.name": "api", "span.http.route": "/a"}, "over": "500ms"},
              "c": {"from": "traces/slow", "where": {"resource.service.name": "api"}}}
    latency = {"a": {"from": "traces/latency", "where": {"service": "api"}}}
    ms = sources()
    ms.latency_metric, ms.latency_labels = "traces_span_metrics_duration_milliseconds_bucket", ["service_name", "span_kind", "le"]
    return {
        "loki": written(logs, sources()) + written(one, sources(NO_LEVEL)) + written(logs, sources(), [several]),
        "victorialogs": written(logs, sources(VL, "victorialogs")) + written(one, sources(VL_WORDS, "victorialogs"))
        
        + written({"a": {"from": "logs/errors", "where": {"namespace": "$namespace"}}}, sources(VL, "victorialogs"), [several]),
        "traces": written(traces, sources()),
        "prometheus": written(latency, sources()) + written({"a": {"from": "traces/latency", "where": {"service_name": "api"}}}, ms),
    }


def test_the_queries_the_go_readers_test_are_the_ones_the_pieces_write():
    assert json.loads(FIXTURE.read_text()) == queries()
