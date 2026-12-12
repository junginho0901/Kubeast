#!/bin/bash
# Records VictoriaLogs' answers to the requests the console sends (TestVictoriaLogsRecorded) into testdata/victorialogs/*.json.
# Run from services/k8s-service-go: bash internal/logsearch/testdata/victorialogs/record.sh
# The image is the one of the chart victoria-logs-single 0.13.14 (appVersion v1.55.0).
set -eu
IMAGE=docker.io/victoriametrics/victoria-logs:v1.55.0
NAME=kubeast-vl-rec
PORT=19428
HERE="$(cd "$(dirname "$0")" && pwd)"
STREAMS='k8s.cluster.name,k8s.namespace.name,k8s.pod.name,k8s.container.name,service.name'
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
docker pull "$IMAGE"
docker inspect --format '{{index .RepoDigests 0}}' "$IMAGE"
docker run -d --name "$NAME" -p "$PORT:9428" "$IMAGE" >/dev/null
until curl -fsS "http://localhost:$PORT/health" >/dev/null 2>&1; do sleep 1; done
ingest() {
  curl -fsS -X POST -H "Content-Type: application/stream+json" "http://localhost:$PORT/insert/jsonline?_stream_fields=$STREAMS&_time_field=_time&_msg_field=_msg" "$@"
}
ingest --data-binary @"$HERE/seed.jsonl"
ingest -H 'AccountID: 12' -H 'ProjectID: 34' --data-binary @"$HERE/seed-tenant.jsonl"
ingest -H 'AccountID: 0' -H 'ProjectID: 0' --data-binary @"$HERE/seed-tenant0.jsonl"
# the data is queryable after the flush
curl -fsS "http://localhost:$PORT/internal/force_flush" >/dev/null || true
sleep 2
date -u +%Y-%m-%dT%H:%M:%SZ > "$HERE/recorded-at.txt"
KUBEAST_VL_RECORD_URL="http://localhost:$PORT" KUBECONFIG=/dev/null go test -count=1 -run TestVictoriaLogsRecorded ./internal/logsearch/
