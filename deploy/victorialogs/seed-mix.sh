#!/usr/bin/env bash
# The lines of the mixed-store checks (seed-mix.jsonl): each store gets its own copy, the text of a line names the store
# it sits in and the cluster value it carries ("mixmark vl-store kind-dev-cluster ..."), so smoke.sh mix can tell which
# store a line was read from. The times are those of the seed.sh run (deploy/victorialogs/.seed-base): run seed.sh first,
# and this again after every seed.sh run. Port-forwards are closed by their PID at the end.
#
#   deploy/victorialogs/seed-mix.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STORE="${LOGSEARCH_STORE_CLUSTER:-kubeast-b}"
VL_NS="${VL_NAMESPACE:-victorialogs}"
VL_SVC="${VL_SERVICE:-victorialogs-victoria-logs-single-server}"
VL_PORT="${VL_LOCAL_PORT:-19428}"
LOKI_PORT="${LOKI_LOCAL_PORT:-13100}"
STREAM_FIELDS='k8s.cluster.name,k8s.namespace.name,k8s.pod.name,k8s.container.name,service.name'
[ -s "$HERE/.seed-base" ] || { echo "no .seed-base: run deploy/victorialogs/seed.sh first" >&2; exit 1; }
BASE="$(cat "$HERE/.seed-base")"

TMP="$(mktemp -d)"
PIDS=""
cleanup() {
  local p
  for p in $PIDS; do kill "$p" 2>/dev/null || true; done
  rm -rf "$TMP"
}
trap cleanup EXIT

kind get kubeconfig --name "$STORE" > "$TMP/kubeconfig"

stamp() { # stamp <minutes ago> -> RFC3339 UTC (BSD date, then GNU date)
  local t=$(( BASE - $1 * 60 ))
  date -u -r "$t" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$t" +%Y-%m-%dT%H:%M:%SZ
}

fill() { # fill <store name> -> seed-mix.jsonl with the store name and the times put in
  sed -e "s|@STORE@|$1|g" -e "s|@M12@|$(stamp 12)|g" -e "s|@M11@|$(stamp 11)|g" "$HERE/seed-mix.jsonl"
}

forward() { # forward <service> <local port> <remote port> <namespace>
  kubectl --kubeconfig "$TMP/kubeconfig" -n "$4" port-forward "svc/$1" "$2:$3" >"$TMP/pf-$2.log" 2>&1 &
  PIDS="$PIDS $!"
  local i
  for i in $(seq 1 30); do
    curl -sS -o /dev/null "http://localhost:$2/" 2>/dev/null && return 0
    sleep 1
  done
  echo "port-forward $1 did not open" >&2
  exit 1
}

forward "$VL_SVC" "$VL_PORT" 9428 "$VL_NS"
# curl's default form content type makes VictoriaLogs read the body as form fields and ingest nothing (as in seed.sh)
fill vl | curl -sS --fail -X POST -H 'Content-Type: application/stream+json' "http://localhost:$VL_PORT/insert/jsonline?_stream_fields=$STREAM_FIELDS&_time_field=_time&_msg_field=_msg" --data-binary @-
echo "VictoriaLogs: mix lines seeded (base $BASE)"

forward loki "$LOKI_PORT" 3100 loki
fill loki | jq -sc '{streams: [ .[] | {
    stream: (del(._time, ._msg) | with_entries(.key |= gsub("\\."; "_"))),
    values: [[ ((._time | fromdateiso8601 | tostring) + "000000000"), ._msg ]] } ]}' \
  | curl -sS --fail -X POST -H 'Content-Type: application/json' "http://localhost:$LOKI_PORT/loki/api/v1/push" --data-binary @-
echo "Loki: mix lines seeded (base $BASE)"
# index/stats leaves out lines an ingester still holds: flush them to the store so M6 sees a non-zero size
curl -sS --fail -X POST "http://localhost:$LOKI_PORT/flush" >/dev/null && sleep 5 && echo "Loki: flushed" || echo "Loki: /flush failed (M6 self may see 0 bytes)" >&2
