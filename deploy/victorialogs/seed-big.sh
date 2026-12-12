#!/usr/bin/env bash
# S12 seed: about 45 MiB of lines (700 lines of 64 KiB) in namespace vl-big of cluster value kind-dev, VictoriaLogs only,
# so that one read past the 32 MiB answer limit is cut (truncated) and a timeout=1s read of it can be tried.
# Times (unix seconds) are inside the window BASE-1h..BASE of deploy/victorialogs/.seed-base. Port-forward closed by its PID at the end.
#
#   deploy/victorialogs/seed-big.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STORE="${LOGSEARCH_STORE_CLUSTER:-kubeast-b}"
VL_NS="${VL_NAMESPACE:-victorialogs}"
VL_SVC="${VL_SERVICE:-victorialogs-victoria-logs-single-server}"
PORT="${VL_LOCAL_PORT:-19436}"
BASE="$(cat "$HERE/.seed-base")"
LINES="${BIG_LINES:-700}"
KC="${TMPDIR:-/tmp}/kind-victorialogs-big-kubeconfig"

kind export kubeconfig --name "$STORE" --kubeconfig "$KC" >/dev/null 2>&1
kubectl --kubeconfig "$KC" -n "$VL_NS" port-forward "svc/$VL_SVC" "$PORT:9428" >/dev/null 2>&1 &
PF=$!
trap 'kill "$PF" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl -sS -o /dev/null "http://localhost:$PORT/" 2>/dev/null && break; sleep 1; done

awk -v base="$BASE" -v n="$LINES" 'BEGIN {
  pad = sprintf("%65536s", ""); gsub(/ /, "x", pad)
  for (i = 0; i < n; i++) {
    t = base - 60 - i * 4
    printf "{\"_time\":%d,\"_msg\":\"error: big line %d %s\",\"k8s.cluster.name\":\"kind-dev\",\"k8s.namespace.name\":\"vl-big\",\"k8s.pod.name\":\"big-1\",\"k8s.container.name\":\"big\",\"service.name\":\"big\"}\n", t, i, substr(pad, 1, 65400)
  }
}' | curl -sS --fail -X POST -H 'Content-Type: application/stream+json' \
  "http://localhost:$PORT/insert/jsonline?_stream_fields=k8s.cluster.name,k8s.namespace.name,k8s.pod.name,k8s.container.name,service.name&_time_field=_time&_msg_field=_msg" --data-binary @-
echo "VictoriaLogs: $LINES big lines seeded (base $BASE)"

# S8 seed: 250 pods in namespace vl-many, one line each, so a label's values pass the 200 that the console keeps
awk -v base="$BASE" 'BEGIN {
  for (i = 0; i < 250; i++) {
    printf "{\"_time\":%d,\"_msg\":\"info: many pods %d\",\"k8s.cluster.name\":\"kind-dev\",\"k8s.namespace.name\":\"vl-many\",\"k8s.pod.name\":\"many-%03d\",\"k8s.container.name\":\"m\",\"service.name\":\"many\"}\n", base - 30 - i, i, i
  }
}' | curl -sS --fail -X POST -H 'Content-Type: application/stream+json' \
  "http://localhost:$PORT/insert/jsonline?_stream_fields=k8s.cluster.name,k8s.namespace.name,k8s.pod.name,k8s.container.name,service.name&_time_field=_time&_msg_field=_msg" --data-binary @-
echo "VictoriaLogs: 250 pods seeded in vl-many"
