#!/usr/bin/env bash
# Puts the seed lines (seed.jsonl, seed-tenant.jsonl) into VictoriaLogs and, for the comparison, the same lines into
# Loki, both in the store cluster (kubeast-b). Times are filled from "now" rounded down to the minute: @M110@ is 110
# minutes before it, so the two windows are BASE-2h..BASE-1h and BASE-1h..BASE, with one line exactly on BASE-1h.
# BASE is written to deploy/victorialogs/.seed-base for smoke.sh. Port-forwards are closed by their PID at the end.
#
#   deploy/victorialogs/seed.sh [vl|loki|both]     (default both)
#   deploy/victorialogs/seed.sh anomaly            (S11 shape lines into both; once per seed, needs .seed-base)
#   deploy/victorialogs/seed.sh foreign            (S5 limit=1 newest hidden lines into VictoriaLogs only; run after smoke.sh vl, then smoke.sh s5)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STORE="${LOGSEARCH_STORE_CLUSTER:-kubeast-b}"
VL_NS="${VL_NAMESPACE:-victorialogs}"
VL_SVC="${VL_SERVICE:-victorialogs-victoria-logs-single-server}"
VL_PORT="${VL_LOCAL_PORT:-19428}"
LOKI_PORT="${LOKI_LOCAL_PORT:-13100}"
STREAM_FIELDS='k8s.cluster.name,k8s.namespace.name,k8s.pod.name,k8s.container.name,service.name'
WHAT="${1:-both}"

TMP="$(mktemp -d)"
PIDS=""
cleanup() {
  local p
  for p in $PIDS; do kill "$p" 2>/dev/null || true; done
  rm -rf "$TMP"
}
trap cleanup EXIT

kind get kubeconfig --name "$STORE" > "$TMP/kubeconfig"

if [ "$WHAT" = anomaly ] || [ "$WHAT" = foreign ]; then
  # anomaly: the new error shape lines (S11) go into both stores on top of the seed already there: same BASE, same file, no tenant lines
  # foreign: the newest foreign and hidden-namespace lines (S5 limit=1) go into VictoriaLogs only, after the Loki comparison is done
  [ -s "$HERE/.seed-base" ] || { echo "no .seed-base: run seed.sh first" >&2; exit 1; }
  [ ! -e "$HERE/.$WHAT-seeded" ] || { echo "$WHAT lines are already in: run seed.sh again to start over" >&2; exit 1; }
  if [ "$WHAT" = anomaly ]; then FLUSH_LOKI=1; WHAT=both; SEED_FILE=seed-anomaly.jsonl; : >"$HERE/.anomaly-seeded"
  else WHAT=vl; SEED_FILE=seed-foreign.jsonl; : >"$HERE/.foreign-seeded"; fi
  SEED_BASE="$(cat "$HERE/.seed-base")"
else
  rm -f "$HERE/.anomaly-seeded" "$HERE/.foreign-seeded"
fi
BASE="${SEED_BASE:-$(( $(date +%s) / 60 * 60 ))}"
echo "$BASE" > "$HERE/.seed-base"

stamp() { # stamp <minutes ago> -> RFC3339 UTC (BSD date, then GNU date)
  local t=$(( BASE - $1 * 60 ))
  date -u -r "$t" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$t" +%Y-%m-%dT%H:%M:%SZ
}

fill() { # fill <file> -> the file with every @M<n>@ replaced
  local args=() m n
  for m in $(grep -o '@M[0-9]*@' "$1" | sort -u); do
    n="${m#@M}"
    n="${n%@}"
    args+=(-e "s|$m|$(stamp "$n")|g")
  done
  sed "${args[@]}" "$1"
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

seed_vl() {
  forward "$VL_SVC" "$VL_PORT" 9428 "$VL_NS"
  local url="http://localhost:$VL_PORT/insert/jsonline?_stream_fields=$STREAM_FIELDS&_time_field=_time&_msg_field=_msg"
  # curl's default form content type makes VictoriaLogs read the body as form fields and ingest nothing
  fill "$HERE/${SEED_FILE:-seed.jsonl}" | curl -sS --fail -X POST -H 'Content-Type: application/stream+json' "$url" --data-binary @-
  [ -n "${SEED_FILE:-}" ] || fill "$HERE/seed-tenant.jsonl" | curl -sS --fail -X POST -H 'Content-Type: application/stream+json' -H 'AccountID: 12' -H 'ProjectID: 34' "$url" --data-binary @-
  echo "VictoriaLogs: seeded (base $BASE)"
}

seed_loki() {
  forward loki "$LOKI_PORT" 3100 loki
  # the same lines as Loki streams: label names with "_" for ".", one value per line, time in nanoseconds
  fill "$HERE/${SEED_FILE:-seed.jsonl}" | jq -sc '{streams: [ .[] | {
      stream: (del(._time, ._msg) | with_entries(.key |= gsub("\\."; "_"))),
      values: [[ ((._time | fromdateiso8601 | tostring) + "000000000"), ._msg ]] } ]}' \
    | curl -sS --fail -X POST -H 'Content-Type: application/json' "http://localhost:$LOKI_PORT/loki/api/v1/push" --data-binary @-
  echo "Loki: seeded (base $BASE)"
  if [ "${FLUSH_LOKI:-}" = 1 ]; then
    # lines older than the ingesters' look-back are read from the store only: flush them (as seed-mix.sh), then wait until Loki answers with them
    curl -sS --fail -X POST "http://localhost:$LOKI_PORT/flush" >/dev/null && echo "Loki: flushed" || echo "Loki: /flush failed" >&2
    local i start end
    start=$(( BASE - 7200 )); end=$(( BASE + 60 ))
    for i in $(seq 1 30); do
      curl -sS -G "http://localhost:$LOKI_PORT/loki/api/v1/query_range" --data-urlencode 'query={k8s_namespace_name=~".+"} |= "never seen before"' \
        --data-urlencode "start=${start}000000000" --data-urlencode "end=${end}000000000" --data-urlencode limit=1 | jq -e '.data.result | length > 0' >/dev/null 2>&1 && { echo "Loki: anomaly lines answered"; return 0; }
      sleep 2
    done
    echo "Loki: the anomaly lines did not answer within 60 s" >&2
    return 1
  fi
}

case "$WHAT" in
  vl) seed_vl ;;
  loki) seed_loki ;;
  both) seed_vl; seed_loki ;;
  *) echo "usage: $0 [vl|loki|both|anomaly|foreign]" >&2; exit 2 ;;
esac
