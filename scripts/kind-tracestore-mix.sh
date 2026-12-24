#!/usr/bin/env bash
# The mixed trace store kind test (TR-1, no AWS): one Kubeast installation, three trace stores in the second cluster
# (kubeast-b), one store kind per cluster. Needs scripts/kind-logsearch.sh up and scripts/kind-tracing.sh up first (the
# Tempo, telemetrygen and the first cluster's NetworkPolicy come from there).
#
#   scripts/kind-tracestore-mix.sh up          # Jaeger 1.57, VictoriaTraces v0.13.0, Tempo; Kubeast on the mix values
#   scripts/kind-tracestore-mix.sh up plain    # Kubeast on deploy/kind/tracing-values.yaml alone (TM-S, no own store)
#   scripts/kind-tracestore-mix.sh seed        # the seed traces (telemetrygen jobs in kubeast-b), new times
#   scripts/kind-tracestore-mix.sh check [a|b|c|s|all]   # TM-1 .. TM-11 and TM-S; one PASS/FAIL line each; exit 1 on a FAIL
#   scripts/kind-tracestore-mix.sh down        # the stores and seed jobs removed, the registrations cleared, Kubeast back
#
# Scenes (the three come from PLAN-TRACE.md §10-2; the installation reads the Tempo for the cluster `self` = kubeast):
#   a  `default` (kubeast-b) = jaeger+tracing-b/jaeger-query:16686, cluster value kubeast-b
#   b  `default` = victoriatraces+victoriatraces/victoria-traces:10428, tenant 12:34, cluster value kubeast-b
#   c  `self` = tempo+http://kubeast-b-control-plane:31200 (the store address rule, features.clusterStoreAllowedHosts)
#   s  TM-S: `up plain` first; the features and the five answers are written to $OUT/tms; with TMS_PRE=<that folder of a run
#      on the build before this change> they are compared, without it they are the baseline and the line is SKIP
#
# Every seed trace's service name carries where it sits: tm-<store>-<cluster>-<namespace>, store tp (Tempo), jg (Jaeger),
# vt (VictoriaTraces, tenant 12:34), v0 (VictoriaTraces, tenant 0), cluster ck (kubeast), cb (kubeast-b), co (value `other`),
# so a span of another cluster, namespace or tenant is found by its name in an answer. The checks fail on the first sign of
# a foreign name; a search that returns nothing fails too (an empty answer proves no scope).
#
# TR-1 can fix: this kit was written from the documents and the Go code, no kind was started. What may be wrong is
# marked here, and the fix goes into this file:
#  - telemetrygen v0.166.0 flags: --otlp-http-url-path, --otlp-header (it has no --trace-id: the trace that sits in two
#    clusters is posted by curl as OTLP/HTTP JSON, straddle_job)
#  - VictoriaTraces flags (-storageDataPath, -retentionPeriod) and its request counter in /metrics (vt_search_count)
#  - the field names of k8s-service answers read here: "hidden", the JSON of /cluster/features, the MCP tools/list of TM-10
#  - the body fields of PATCH /api/v1/clusters/<id>: trace_store_url, trace_store_service, trace_store_tenant, trace_store_cluster_value
#  - a Jaeger 1.57 all-in-one needs COLLECTOR_OTLP_ENABLED (set) and answers api_v3 on 16686
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KUBECONFIG_PATH="${KUBECONFIG_PATH:-$ROOT/.kubeconfig-kind}"
MAIN="${KIND_CLUSTER_NAME:-kubeast}"
STORE="${LOGSEARCH_STORE_CLUSTER:-kubeast-b}"
NAMESPACE="${NAMESPACE:-kubeast}"
RELEASE="${RELEASE:-kubeast}"
GATEWAY="${KUBEAST_GATEWAY:-http://localhost:30080}"
TEMPO_IMAGE="grafana/tempo:3.1.1"
JAEGER_IMAGE="jaegertracing/all-in-one:1.57"
VT_IMAGE="victoriametrics/victoria-traces:v0.13.0"
GEN_IMAGE="ghcr.io/open-telemetry/opentelemetry-collector-contrib/telemetrygen:v0.166.0"
CURL_IMAGE="curlimages/curl:8.23.0"
SEED_NS="tracestore-seed"
SEED_STAMP="${TMS_SEED_STAMP:-$ROOT/.tracestore-seed-at}"
OWN="${TRACESTORE_OWN_CLUSTER:-self}"      # Kubeast id of the first cluster, its value kubeast (the installation's Tempo)
OTHER="${TRACESTORE_OTHER_CLUSTER:-default}" # Kubeast id of the second cluster, its value kubeast-b
# The straddle trace IDs carry a nonce that `seed` writes to STRADDLE_NONCE_FILE, so a second seed makes new traces and never a
# second span with the same traceId and spanId (the store would return either). No file = the old fixed IDs (nonce 000000000000).
STRADDLE_NONCE_FILE="${TMS_STRADDLE_NONCE:-$ROOT/.tracestore-straddle-nonce}"
STRADDLE_NONCE="$(head -n 1 "$STRADDLE_NONCE_FILE" 2>/dev/null || true)"
STRADDLE_NONCE="${STRADDLE_NONCE:-000000000000}"
# seed-samesvc: one trace per store whose two clusters use the same service name; its own nonce file, prefix 5a5b, never the
# IDs of `seed`. No file = not seeded, the same-service lines are SKIP.
SAMESVC_NONCE_FILE="${TMS_SAMESVC_NONCE:-$ROOT/.tracestore-samesvc-nonce}"
SAMESVC_NONCE="$(head -n 1 "$SAMESVC_NONCE_FILE" 2>/dev/null || true)"
SS_TP="5a5b${SAMESVC_NONCE}0000000000000001"; SS_JG="5a5b${SAMESVC_NONCE}0000000000000002"; SS_VT="5a5b${SAMESVC_NONCE}0000000000000003"
STRADDLE_TP="${STRADDLE_TP:-5a5a${STRADDLE_NONCE}0000000000000001}"
STRADDLE_JG="${STRADDLE_JG:-5a5a${STRADDLE_NONCE}0000000000000002}"
STRADDLE_VT="${STRADDLE_VT:-5a5a${STRADDLE_NONCE}0000000000000003}"

main_kubectl() { kubectl --kubeconfig "$KUBECONFIG_PATH" --context "kind-$MAIN" "$@"; }
store_kubectl() { kubectl --kubeconfig <(kind get kubeconfig --name "$STORE") "$@"; }
kubeast_helm() {
  helm --kubeconfig "$KUBECONFIG_PATH" --kube-context "kind-$MAIN" -n "$NAMESPACE" upgrade "$RELEASE" "$ROOT/helm/kubeast" \
    --reset-then-reuse-values "$@" --wait --timeout 5m | grep -E "REVISION|STATUS"
}

# The node pulls the image itself; where it cannot (a proxy), it is imported from an image the host's docker already has
# (pull it there first: this script pulls nothing).
import_image() {
  docker exec "$1-control-plane" crictl pull "docker.io/$2" >/dev/null 2>&1 && return
  docker image inspect "$2" >/dev/null 2>&1 || { echo "image $2 is neither pullable by the node nor on the host's docker" >&2; exit 1; }
  docker save "$2" | docker exec --privileged -i "$1-control-plane" \
    ctr --namespace=k8s.io images import --digests --snapshotter=overlayfs - >/dev/null
}

# seed_job <job> <service> <endpoint> <url path or ""> <cluster value> <namespace> <traces> [more telemetrygen args...]
seed_job() {
  local job="$1" svc="$2" ep="$3" path="$4" cl="$5" ns="$6" n="$7"; shift 7
  local args=(traces --otlp-endpoint "$ep" --otlp-http --otlp-insecure --service "$svc" --traces "$n"
    --otlp-attributes "k8s.cluster.name=\"$cl\"" --otlp-attributes "k8s.namespace.name=\"$ns\"")
  [ -n "$path" ] && args+=(--otlp-http-url-path "$path")
  [ "$#" -gt 0 ] && args+=("$@")
  printf '%s\n' "${args[@]}" | jq -Rn --arg job "$job" --arg ns "$SEED_NS" --arg image "$GEN_IMAGE" '
    [inputs] as $a | {apiVersion: "batch/v1", kind: "Job", metadata: {name: $job, namespace: $ns},
      spec: {backoffLimit: 0, template: {spec: {restartPolicy: "Never",
        containers: [{name: "gen", image: $image, imagePullPolicy: "IfNotPresent", args: $a}]}}}}' |
    store_kubectl apply -f - >/dev/null
}

# telemetrygen v0.166.0 has no --trace-id, so a trace that sits in two clusters is one OTLP/HTTP JSON span with a fixed
# traceId, posted by curl. straddle_job <job> <service> <endpoint> <url path or ""> <cluster value> <namespace> <trace id>
# <span id> [curl --header values...]; the times are those of the pod's start.
straddle_job() {
  local job="$1" svc="$2" ep="$3" path="${4:-/v1/traces}" cl="$5" ns="$6" tid="$7" sid="$8"; shift 8
  local tmpl h cmd
  tmpl=$(jq -nc --arg svc "$svc" --arg cl "$cl" --arg ns "$ns" --arg tid "$tid" --arg sid "$sid" '
    {resourceSpans: [{resource: {attributes: [
        {key: "service.name", value: {stringValue: $svc}},
        {key: "k8s.cluster.name", value: {stringValue: $cl}},
        {key: "k8s.namespace.name", value: {stringValue: $ns}}]},
      scopeSpans: [{scope: {name: "tracestore-mix"}, spans: [{traceId: $tid, spanId: $sid, name: "straddle", kind: 3,
        startTimeUnixNano: "%s000000000", endTimeUnixNano: "%s000000000"}]}]}]}')
  cmd="S=\$(date +%s); E=\$((S + 1)); curl -sS --fail-with-body -X POST -H 'Content-Type: application/json'"
  for h in "$@"; do cmd+=" -H '$h'"; done
  cmd+=" --data \"\$(printf '%s' '$tmpl' | sed \"s/%s000000000/\${S}000000000/; s/%s000000000/\${E}000000000/\")\" 'http://$ep$path'"
  jq -n --arg job "$job" --arg ns "$SEED_NS" --arg image "$CURL_IMAGE" --arg cmd "$cmd" '
    {apiVersion: "batch/v1", kind: "Job", metadata: {name: $job, namespace: $ns},
      spec: {backoffLimit: 0, template: {spec: {restartPolicy: "Never",
        containers: [{name: "gen", image: $image, imagePullPolicy: "IfNotPresent", command: ["/bin/sh", "-c", $cmd]}]}}}}' |
    store_kubectl apply -f - >/dev/null
}

seed() {
  local nonce
  nonce="$(printf '%012x' "$(date +%s)")"
  [ "$nonce" != "$STRADDLE_NONCE" ] || { echo "kit: a seed ran in this second already (nonce $nonce)" >&2; exit 1; }
  echo "$nonce" >"$STRADDLE_NONCE_FILE"
  STRADDLE_NONCE="$nonce"
  STRADDLE_TP="5a5a${nonce}0000000000000001"; STRADDLE_JG="5a5a${nonce}0000000000000002"; STRADDLE_VT="5a5a${nonce}0000000000000003"
  store_kubectl create namespace "$SEED_NS" --dry-run=client -o yaml | store_kubectl apply -f - >/dev/null
  store_kubectl -n "$SEED_NS" delete job --all --ignore-not-found --wait >/dev/null
  local tp="tempo.tempo.svc:4318" jg="jaeger-otlp.tracing-b.svc:4318" vt="victoria-traces.victoriatraces.svc:10428"
  local vtp="/insert/opentelemetry/v1/traces"
  # Tempo: kubeast in a and b, kubeast-b in a; one trace in both clusters
  seed_job tp-ck-a tm-tp-ck-a "$tp" "" kubeast a 4
  seed_job tp-ck-b tm-tp-ck-b "$tp" "" kubeast b 4
  seed_job tp-cb-a tm-tp-cb-a "$tp" "" kubeast-b a 4
  straddle_job tp-x-ck tm-tp-ck-a "$tp" "" kubeast a "$STRADDLE_TP" 5b5b000000000011
  straddle_job tp-x-cb tm-tp-cb-a "$tp" "" kubeast-b a "$STRADDLE_TP" 5b5b000000000012
  # Jaeger: kubeast-b in a and b, kubeast (another cluster) in a; one trace in both clusters
  seed_job jg-cb-a tm-jg-cb-a "$jg" "" kubeast-b a 4
  seed_job jg-cb-b tm-jg-cb-b "$jg" "" kubeast-b b 4
  seed_job jg-ck-a tm-jg-ck-a "$jg" "" kubeast a 4
  straddle_job jg-x-cb tm-jg-cb-a "$jg" "" kubeast-b a "$STRADDLE_JG" 5b5b000000000021
  straddle_job jg-x-ck tm-jg-ck-a "$jg" "" kubeast a "$STRADDLE_JG" 5b5b000000000022
  # VictoriaTraces: tenant 12:34 holds kubeast-b in a and b and the value `other` in a; tenant 0 holds kubeast-b in a
  seed_job vt-cb-a tm-vt-cb-a "$vt" "$vtp" kubeast-b a 4 --otlp-header 'AccountID="12"' --otlp-header 'ProjectID="34"'
  seed_job vt-cb-b tm-vt-cb-b "$vt" "$vtp" kubeast-b b 4 --otlp-header 'AccountID="12"' --otlp-header 'ProjectID="34"'
  seed_job vt-co-a tm-vt-co-a "$vt" "$vtp" other a 4 --otlp-header 'AccountID="12"' --otlp-header 'ProjectID="34"'
  straddle_job vt-x-cb tm-vt-cb-a "$vt" "$vtp" kubeast-b a "$STRADDLE_VT" 5b5b000000000031 'AccountID: 12' 'ProjectID: 34'
  straddle_job vt-x-co tm-vt-co-a "$vt" "$vtp" other a "$STRADDLE_VT" 5b5b000000000032 'AccountID: 12' 'ProjectID: 34'
  seed_job v0-cb-a tm-v0-cb-a "$vt" "$vtp" kubeast-b a 4
  store_kubectl -n "$SEED_NS" wait --for=condition=complete job --all --timeout=240s
  date -u +%Y-%m-%dT%H:%M:%SZ > "$SEED_STAMP"
}

# seed-samesvc: a trace in two clusters whose spans carry the SAME service name (tm-*-ss), so the filter on the cluster value
# is the only thing that tells them apart. Once only. Run it after the TM-S END comparison and before TR-1 a, b, c: it puts
# nothing into the TM-S search and does not move .tracestore-seed-at, and TM-S has been compared by then, so a trace inside its
# window changes no TM-S result. Own span ids end in 1, the foreign ones in 2.
seed_samesvc() {
  [ ! -s "$SAMESVC_NONCE_FILE" ] || { echo "kit: seed-samesvc ran already (nonce $SAMESVC_NONCE)" >&2; exit 1; }
  local nonce tp="tempo.tempo.svc:4318" jg="jaeger-otlp.tracing-b.svc:4318" vt="victoria-traces.victoriatraces.svc:10428"
  local vtp="/insert/opentelemetry/v1/traces"
  nonce="$(printf '%012x' "$(date +%s)")"
  echo "$nonce" >"$SAMESVC_NONCE_FILE"
  SS_TP="5a5b${nonce}0000000000000001"; SS_JG="5a5b${nonce}0000000000000002"; SS_VT="5a5b${nonce}0000000000000003"
  store_kubectl create namespace "$SEED_NS" --dry-run=client -o yaml | store_kubectl apply -f - >/dev/null
  straddle_job ss-tp-ck tm-tp-ss "$tp" "" kubeast a "$SS_TP" 5b5b000000000041
  straddle_job ss-tp-cb tm-tp-ss "$tp" "" kubeast-b a "$SS_TP" 5b5b000000000042
  straddle_job ss-jg-cb tm-jg-ss "$jg" "" kubeast-b a "$SS_JG" 5b5b000000000051
  straddle_job ss-jg-ck tm-jg-ss "$jg" "" kubeast a "$SS_JG" 5b5b000000000052
  straddle_job ss-vt-cb tm-vt-ss "$vt" "$vtp" kubeast-b a "$SS_VT" 5b5b000000000061 'AccountID: 12' 'ProjectID: 34'
  straddle_job ss-vt-co tm-vt-ss "$vt" "$vtp" other a "$SS_VT" 5b5b000000000062 'AccountID: 12' 'ProjectID: 34'
  store_kubectl -n "$SEED_NS" wait --for=condition=complete job --all --timeout=240s
}
# same-service trace by ID: the own span is there, the other cluster's is not, hidden >= 1 (needs seed-samesvc)
samesvc_check() { # samesvc_check <name> <cluster> <trace id> <own span id> <foreign span id> <scene>
  if [ -z "$SAMESVC_NONCE" ]; then say SKIP TM-3 "$6: same-service trace not seeded (run seed-samesvc)"; return 0; fi
  get "$1" "/api/v1/cluster/traces/trace/$3?cluster=$2"
  { [ "$CODE" = 200 ] && has "$1" "$4" && lacks "$1" "$5" && has "$1" '"hidden": *[1-9]'; } && say PASS TM-3 "$6: same service name in two clusters: own span only, hidden >= 1" || say FAIL TM-3 "$6: same-service trace by ID status $CODE, the own span missing, a foreign span or no hidden count"
}

# --- check ---------------------------------------------------------------------------------------------------------

OUT=""
TOKEN=""
CODE=""
FAILS=0
USER_IDS=()
PW='Tracestore-mix-pass1!'
enc() { jq -rn --arg s "$1" '$s|@uri'; }
say() { # say PASS|FAIL|SKIP <TM> <text>
  echo "$1 $2 $3 ($OUT)" | tee -a "$OUT/summary.txt"
  [ "$1" = FAIL ] && FAILS=$((FAILS + 1))
  return 0
}
ok() { local s="$1" t="$2"; shift 2; if "$@" >/dev/null 2>&1; then say PASS "$s" "$t"; else say FAIL "$s" "$t"; fi; }
login_token() { # login_token <email> <password>
  curl -s -o /dev/null -D - -X POST -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg e "$1" --arg p "$2" '{email:$e,password:$p}')" "$GATEWAY/api/v1/auth/login" | awk -f "$ROOT/scripts/session-token.awk"
}
admin_token() {
  if [ -n "${KUBEAST_TOKEN:-}" ]; then echo "$KUBEAST_TOKEN"; return; fi
  local pw
  pw=$(main_kubectl -n "$NAMESPACE" get secret kubeast-secrets -o jsonpath='{.data.DEFAULT_ADMIN_PASSWORD}' | base64 -d)
  login_token admin "$pw"
}
get() { # get <name> <path-with-query> [extra curl args]; token override in TOK; body in $OUT/<name>.json, status in $CODE
  local n="$1" p="$2"; shift 2
  if [ "${TOK+set}" = set ] && [ -z "$TOK" ]; then CODE=000; echo "kit: empty user token for $n, not read as the admin" >&2; return 0; fi
  CODE=$(curl -sS -o "$OUT/$n.json" -w '%{http_code}' -H "Authorization: Bearer ${TOK:-$TOKEN}" "$@" "$GATEWAY$p" || echo 000)
  # a gateway 404 (no such path) is a kit fault, not a product answer: stop so no line passes on it
  if [ "$CODE" = 404 ] && grep -q 'no API has this path' "$OUT/$n.json" 2>/dev/null; then echo "kit: gateway has no path for $n: $p" >&2; exit 3; fi
}
# the answer without effectiveQuery, which repeats the query text (a name asked for is in it whatever the store returned)
answer_body() { jq -c 'del(.effectiveQuery)' "$OUT/$1.json" 2>/dev/null || cat "$OUT/$1.json"; }
has() { answer_body "$1" | grep -E "$2" >/dev/null; }
ntraces() { jq '[.. | objects | (.traceID? // .traceId?) | select(. != null)] | unique | length' "$OUT/$1.json" 2>/dev/null || echo 0; }
lacks() { ! answer_body "$1" | grep -E "$2" >/dev/null; }
patch() { # patch <name> <cluster> <json>
  get "$1" "/api/v1/clusters/$2" -X PATCH -H 'Content-Type: application/json' -d "$3"
}
reg() { # reg <name> <cluster> <service> <url> <tenant> <value>: the five fields at once
  patch "$1" "$2" "$(jq -nc --arg s "$3" --arg u "$4" --arg t "$5" --arg v "$6" \
    '{trace_store_service: $s, trace_store_url: $u, trace_store_tenant: $t, trace_store_cluster_value: $v}')"
}
clear_regs() { # the registrations of both clusters emptied
  curl -sS -o /dev/null -X PATCH -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{"trace_store_service":"","trace_store_url":"","trace_store_tenant":"","trace_store_cluster_value":""}' "$GATEWAY/api/v1/clusters/$OWN" || true
  curl -sS -o /dev/null -X PATCH -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{"trace_store_service":"","trace_store_url":"","trace_store_tenant":"","trace_store_cluster_value":""}' "$GATEWAY/api/v1/clusters/$OTHER" || true
}
drop_users() {
  local id
  [ -s "$OUT/user-ids.txt" ] || return 0
  while read -r id; do
    [ -n "$id" ] || continue
    curl -sS -o /dev/null -X DELETE -H "Authorization: Bearer $TOKEN" -H 'X-Requested-With: XMLHttpRequest' "$GATEWAY/api/v1/auth/admin/users/$id" || true
  done <"$OUT/user-ids.txt"
}
make_user() { # make_user <name> <grant json>: prints the new user's token
  local name="$1" grant="$2" email role created uid
  email="tracestore-$name-$(date +%s)@kubeast.local"
  role=$(curl -sS -H "Authorization: Bearer $TOKEN" "$GATEWAY/api/v1/auth/roles" |
    jq -r '(if type == "array" then . else (.roles // .items // []) end) | map(select(.name | ascii_downcase == "member")) | .[0].id')
  created=$(curl -sS -X POST -H "Authorization: Bearer $TOKEN" -H 'X-Requested-With: XMLHttpRequest' -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg n "tracestore $name" --arg e "$email" --arg p "$PW" --argjson r "${role:-null}" '{name:$n,email:$e,password:$p,role_id:$r}')" \
    "$GATEWAY/api/v1/auth/admin/users")
  uid=$(echo "$created" | jq -r '.id // empty')
  if [ -z "$uid" ] || [ "$uid" = null ]; then echo "kit: user $name not created (role '$role'): $created" >&2; exit 3; fi
  echo "$uid" >>"$OUT/user-ids.txt" # make_user runs in $(...): an array here would die with the subshell
  curl -sS -o /dev/null -X PUT -H "Authorization: Bearer $TOKEN" -H 'X-Requested-With: XMLHttpRequest' -H 'Content-Type: application/json' \
    -d "$grant" "$GATEWAY/api/v1/auth/admin/users/$uid/cluster-roles/$OTHER"
  login_token "$email" "$PW"
}
vt_search_count() { # the number of Tempo-API searches VictoriaTraces has counted (its own /metrics, through kubeast-b's API server)
  store_kubectl get --raw "/api/v1/namespaces/victoriatraces/services/victoria-traces:10428/proxy/metrics" 2>/dev/null |
    awk '/_http_requests_total\{.*select\/tempo\/api\/search/ {s += $NF} END {print s + 0}'
}

SINCE="since=3h"
MATCH='{ resource.service.name =~ "tm-.*" }'
# Jaeger takes one `=` service filter only (jaeger.go parseJaegerFilter), so scene a and TM-9's Jaeger read use these
MATCH_JG='{ resource.service.name = "tm-jg-cb-a" }'
MATCH_JG_FOREIGN='{ resource.service.name = "tm-jg-ck-a" }'
FOREIGN_A='tm-jg-ck-'
FOREIGN_B='tm-vt-co-|tm-v0-'
FOREIGN_C='tm-tp-cb-'

# scene a: the second cluster reads a Jaeger 1.57 Service
scene_a() {
  reg a-reg "$OTHER" "jaeger+tracing-b/jaeger-query:16686" "" "" kubeast-b
  [ "$CODE" = 200 ] && say PASS TM-0 "scene a: $OTHER registered with a Jaeger Service (200)" || say FAIL TM-0 "scene a: registering answered $CODE"
  sleep 2
  get a-f-self "/api/v1/cluster/features?cluster=$OWN"
  get a-f-def "/api/v1/cluster/features?cluster=$OTHER"
  ok TM-1 "a: $OWN has traceStore and no backend; $OTHER backend jaeger; clusters hold both" \
    bash -c "jq -e '.traceStore.enabled == true and (.traceStore | has(\"backend\") | not)' '$OUT/a-f-self.json' &&
      jq -e '.traceStore.backend == \"jaeger\" and (.traceStore.clusters | index(\"$OWN\") != null and index(\"$OTHER\") != null)' '$OUT/a-f-def.json'"
  get a-s-all "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH_JG")"
  { [ "$CODE" = 200 ] && has a-s-all 'tm-jg-cb-' && lacks a-s-all "$FOREIGN_A"; } && say PASS TM-2 "a: cluster search, only tm-jg-cb (status $CODE)" || say FAIL TM-2 "a: cluster search status $CODE or a foreign/empty answer"
  get a-s-1 "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=1&q=$(enc "$MATCH_JG")"
  { [ "$CODE" = 200 ] && lacks a-s-1 "$FOREIGN_A"; } && say PASS TM-2 "a: limit=1 holds no tm-jg-ck" || say FAIL TM-2 "a: limit=1 status $CODE or a foreign name"
  get a-s-fg "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH_JG_FOREIGN")"
  { [ "$CODE" = 200 ] && lacks a-s-fg "$FOREIGN_A"; } && say PASS TM-2 "a: asking for the other cluster's service name returns no tm-jg-ck span (status $CODE)" || say FAIL TM-2 "a: asking for tm-jg-ck-a status $CODE or a foreign span"
  get a-s-ns "/api/v1/namespaces/a/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH_JG")"
  { [ "$CODE" = 200 ] && has a-s-ns 'tm-jg-cb-a' && lacks a-s-ns "$FOREIGN_A|tm-jg-cb-b"; } && say PASS TM-2 "a: namespace a holds tm-jg-cb-a only" || say FAIL TM-2 "a: namespace a status $CODE or another namespace/cluster"
  get a-t "/api/v1/cluster/traces/trace/$STRADDLE_JG?cluster=$OTHER"
  { [ "$CODE" = 200 ] && has a-t 'tm-jg-cb-a' && lacks a-t "$FOREIGN_A" && has a-t '"hidden": *[1-9]'; } && say PASS TM-3 "a: the trace in two clusters: own spans only, hidden >= 1" || say FAIL TM-3 "a: trace by ID status $CODE, a foreign span or no hidden count"
  samesvc_check a-t-ss "$OTHER" "$SS_JG" 5b5b000000000051 5b5b000000000052 a
  get a-tag "/api/v1/cluster/traces/tags?cluster=$OTHER&$SINCE&scope=resource&tag=service.name"
  # §5-4 replacement rule (PLAN-TRACE.md:142-145, TM-4 -> ErrNotServed): the product answers a Jaeger Service's service.name values
  # with 404 and its "Jaeger's services carry no cluster" text (d24e017a2), which holds no foreign name: that answer passes.
  { { [ "$CODE" = 200 ] || { [ "$CODE" = 404 ] && has a-tag "Jaeger's services carry no cluster"; }; } && lacks a-tag "$FOREIGN_A"; } && say PASS TM-4 "a: service.name values hold no tm-jg-ck (status $CODE)" || say FAIL TM-4 "a: attribute values status $CODE or a foreign name"
  get a-m "/api/v1/cluster/traces/metrics?cluster=$OTHER&$SINCE&step=60&q=$(enc '{ } | count_over_time() by (resource.service.name)')"
  [ "$CODE" = 404 ] && say PASS TM-5 "a: Jaeger serves no TraceQL metrics (404)" || say FAIL TM-5 "a: TraceQL metrics on Jaeger answered $CODE, want 404"
  get a-an "/api/v1/namespaces/a/anomalies?cluster=$OTHER"
  { [ "$CODE" = 200 ] && has a-an '[Jj]aeger' && lacks a-an "$FOREIGN_A"; } && say PASS TM-5 "a: the anomaly rank's trace checks say Jaeger does not provide them" || say FAIL TM-5 "a: anomalies status $CODE or no Jaeger text"
  reg a-tenant "$OTHER" "jaeger+tracing-b/jaeger-query:16686" "" "team-a" kubeast-b
  { [ "$CODE" -ge 400 ] && [ "$CODE" -lt 500 ]; } && say PASS TM-7 "a: a tenant on Jaeger is refused ($CODE)" || say FAIL TM-7 "a: a tenant on Jaeger answered $CODE"
  tm10 a
}

# TM-10: the AI tool list a cluster is offered. The MCP tools/list does not pass gate_tools (PLAN-MIX.md:208), and no
# HTTP route gives the list the chat sends the model per cluster, so the kit cannot read it: the line is closed by the
# QA chat evidence (Q-4c Jaeger, Q-4d VictoriaTraces, Q-4e Tempo URL), not by a PASS or FAIL here.
tm10() {
  local scene="$1"
  say SKIP TM-10 "$scene: closed by QA chat evidence (Q-4c/Q-4d/Q-4e): the MCP tools/list skips gate_tools, the kit cannot read the chat's per-cluster tool list"
}

# scene b: the second cluster reads VictoriaTraces, tenant 12:34
scene_b() {
  reg b-reg "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "12:34" kubeast-b
  [ "$CODE" = 200 ] && say PASS TM-0 "scene b: $OTHER registered with a VictoriaTraces Service, tenant 12:34 (200)" || say FAIL TM-0 "scene b: registering answered $CODE"
  sleep 2
  get b-f-self "/api/v1/cluster/features?cluster=$OWN"
  get b-f-def "/api/v1/cluster/features?cluster=$OTHER"
  ok TM-1 "b: $OWN has no backend; $OTHER backend victoriatraces; clusters hold both" \
    bash -c "jq -e '.traceStore.enabled == true and (.traceStore | has(\"backend\") | not)' '$OUT/b-f-self.json' &&
      jq -e '.traceStore.backend == \"victoriatraces\" and (.traceStore.clusters | index(\"$OWN\") != null and index(\"$OTHER\") != null)' '$OUT/b-f-def.json'"
  # an empty answer is no proof of scope: the own traces seeded for the form must all be there (each has at least one own
  # span, so these counts are a floor of the own spans). Forms 2, 4, 5 have no fixed count to hold. Seed: vt-cb-a 4 + vt-x-cb 1,
  # vt-cb-b 4; seed-samesvc adds more, never fewer.
  local i=0 q n floors=(5 0 9 0 0)
  for q in '{ resource.service.name = "tm-vt-cb-a" }' '{ resource.service.name != "tm-vt-cb-a" }' '{ resource.service.name =~ "tm-.*" }' \
           '{ duration > 1ms }' '{ resource.service.name =~ "tm-.*" && duration > 1ms }'; do
    i=$((i + 1))
    get "b-s-$i" "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$q")"
    n=$(ntraces "b-s-$i")
    { [ "$CODE" = 200 ] && has "b-s-$i" 'tm-vt-cb-' && lacks "b-s-$i" "$FOREIGN_B" && [ "$n" -ge "${floors[$((i - 1))]}" ]; } && say PASS TM-2 "b: form $i, only tm-vt-cb, $n own traces >= ${floors[$((i - 1))]} seeded ($q)" || say FAIL TM-2 "b: form $i status $CODE, empty, foreign or $n own traces < ${floors[$((i - 1))]} seeded ($q)"
    get "b-s-$i-1" "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=1&q=$(enc "$q")"
    { [ "$CODE" = 200 ] && lacks "b-s-$i-1" "$FOREIGN_B"; } && say PASS TM-2 "b: form $i, limit=1, no foreign name" || say FAIL TM-2 "b: form $i, limit=1, status $CODE or a foreign name"
  done
  get b-s-ns "/api/v1/namespaces/a/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH")"
  n=$(ntraces b-s-ns)
  { [ "$CODE" = 200 ] && has b-s-ns 'tm-vt-cb-a' && lacks b-s-ns "$FOREIGN_B|tm-vt-cb-b" && [ "$n" -ge 5 ]; } && say PASS TM-2 "b: namespace a holds tm-vt-cb-a only, $n own traces >= 5 seeded" || say FAIL TM-2 "b: namespace a status $CODE, another namespace/cluster/tenant or $n own traces < 5 seeded"
  get b-t "/api/v1/cluster/traces/trace/$STRADDLE_VT?cluster=$OTHER"
  { [ "$CODE" = 200 ] && has b-t 'tm-vt-cb-a' && lacks b-t "$FOREIGN_B" && has b-t '"hidden": *[1-9]'; } && say PASS TM-3 "b: the trace in two clusters: own spans only, hidden >= 1" || say FAIL TM-3 "b: trace by ID status $CODE, a foreign span or no hidden count"
  samesvc_check b-t-ss "$OTHER" "$SS_VT" 5b5b000000000061 5b5b000000000062 b
  get b-tag1 "/api/v1/cluster/traces/tags?cluster=$OTHER&$SINCE&scope=resource&tag=service.name"
  get b-tag2 "/api/v1/cluster/traces/tags?cluster=$OTHER&$SINCE&scope=none&tag=resource.service.name"
  { lacks b-tag1 "$FOREIGN_B" && lacks b-tag2 "$FOREIGN_B"; } && say PASS TM-4 "b: attribute values hold no other cluster's or tenant's name (status $CODE)" || say FAIL TM-4 "b: an attribute value of another cluster or tenant (§5-4: turn traces_tags off for VictoriaTraces)"
  get b-tags "/api/v1/cluster/traces/tags?cluster=$OTHER&$SINCE"
  lacks b-tags "$FOREIGN_B" && say PASS TM-4 "b: attribute names hold no foreign name" || say FAIL TM-4 "b: an attribute name list holds a foreign name"
  get b-m "/api/v1/cluster/traces/metrics?cluster=$OTHER&$SINCE&step=60&q=$(enc '{ } | count_over_time() by (resource.service.name)')"
  if [ "$CODE" = 200 ]; then
    lacks b-m "$FOREIGN_B" && say PASS TM-5 "b: metrics by service.name hold no foreign series" || say FAIL TM-5 "b: a foreign series (§5-4: turn traces_metrics off for VictoriaTraces)"
  else
    say SKIP TM-5 "b: the store answered $CODE to the metrics query: $(head -c 300 "$OUT/b-m.json") (§5-4: written in the docs, not a FAIL)"
  fi
  get b-an "/api/v1/namespaces/a/anomalies?cluster=$OTHER"
  lacks b-an "$FOREIGN_B" && say PASS TM-5 "b: the anomaly rank holds no foreign name (status $CODE)" || say FAIL TM-5 "b: the anomaly rank holds a foreign name"
  local before after
  before=$(vt_search_count)
  get b-or "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&q=$(enc '{ resource.service.name = "tm-vt-cb-a" || resource.service.name = "tm-vt-cb-b" }')"
  after=$(vt_search_count)
  { [ "$CODE" = 400 ] && has b-or 'run one search per condition'; } && say PASS TM-6 "b: a query with || is refused with Kubeast's text (400)" || say FAIL TM-6 "b: || answered $CODE"
  [ "$before" = "$after" ] && say PASS TM-6 "b: the store's search counter stayed at $before" || say FAIL TM-6 "b: the store's search counter went $before -> $after"
  # TM-7: a tenant of this store, a tenant not of this store, the tenant 0 spans
  reg b-team "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "team-a" kubeast-b
  { [ "$CODE" -ge 400 ] && [ "$CODE" -lt 500 ]; } && say PASS TM-7 "b: tenant team-a is refused for VictoriaTraces ($CODE)" || say FAIL TM-7 "b: tenant team-a answered $CODE"
  reg b-noprefix "$OTHER" "victoriatraces/victoria-traces:10428" "" "12:34" kubeast-b
  { [ "$CODE" -ge 400 ] && [ "$CODE" -lt 500 ]; } && say PASS TM-7 "b: a Service with no kind prefix is refused ($CODE)" || say FAIL TM-7 "b: no prefix answered $CODE"
  reg b-novalue "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "12:34" ""
  { [ "$CODE" -ge 400 ] && [ "$CODE" -lt 500 ]; } && say PASS TM-7 "b: no cluster value is refused ($CODE)" || say FAIL TM-7 "b: no cluster value answered $CODE"
  reg b-t0 "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "" kubeast-b
  sleep 2
  get b-t0-s "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH")"
  { [ "$CODE" = 200 ] && has b-t0-s 'tm-v0-cb-a' && lacks b-t0-s 'tm-vt-'; } && say PASS TM-7 "b: tenant 0 shows the tenant-0 spans only" || say FAIL TM-7 "b: tenant 0 answered $CODE, empty or with tenant 12:34 spans"
  reg b-back "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "12:34" kubeast-b
  sleep 2
  get b-t12-s "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH")"
  lacks b-t12-s 'tm-v0-' && say PASS TM-7 "b: tenant 12:34 shows no tenant-0 span" || say FAIL TM-7 "b: tenant 12:34 shows a tenant-0 span"
  tm8
  tm10 b
}

# TM-2 time per trace (PLAN-TRACE:148): five 20-trace searches of scene b's store; VictoriaTraces' own /metrics before and after (the
# request counter and duration lines of its Jaeger trace path, names read from the dump), and curl's wall time of each search.
# Five requests stay under the gateway's 20 a minute; run it a minute after the last search of another scene.
scene_t() {
  reg t-reg "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "12:34" kubeast-b
  [ "$CODE" = 200 ] || { say INFO TM-2t "not measured: registering answered $CODE"; return 0; }
  sleep 2
  local metrics="/api/v1/namespaces/victoriatraces/services/victoria-traces:10428/proxy/metrics" i t
  local times="$OUT/t-wall-times.txt"
  : >"$times"
  sleep 2 # the store answers /metrics from a one-second cache
  store_kubectl get --raw "$metrics" >"$OUT/t-metrics-before.txt" 2>&1 || true
  for i in 1 2 3 4 5; do
    t=$(curl -sS -o "$OUT/t-s-$i.json" -w '%{http_code} %{time_total}' -H "Authorization: Bearer $TOKEN" \
      "$GATEWAY/api/v1/cluster/traces/search?cluster=$OTHER&start=2026-12-08T10:00:00Z&end=2026-12-08T13:30:00Z&limit=20&q=$(enc "$MATCH")") || t="000 0"
    echo "$t $(ntraces "t-s-$i")" >>"$times"
  done
  sleep 2
  store_kubectl get --raw "$metrics" >"$OUT/t-metrics-after.txt" 2>&1 || true
  # the by-ID path lines only (jaeger/api/traces/ with a slash after): request counter and duration summary, before and after
  { grep -F 'jaeger/api/traces/' "$OUT/t-metrics-before.txt" | sed 's/^/before /'; grep -F 'jaeger/api/traces/' "$OUT/t-metrics-after.txt" | sed 's/^/after /'; } >"$OUT/t-jaeger-lines.txt" || true
  local bad max short cnt q
  bad=$(awk '$1 != 200 {n++} END {print n + 0}' "$times")
  max=$(sort -k2 -n "$times" | tail -n 1 | awk '{print $2}')
  short=$(awk '$3 != 20 {n++} END {print n + 0}' "$times")
  echo "wall times (status seconds traces):"; cat "$times"
  [ "$bad" = 0 ] || { say INFO TM-2t "not measured: $bad of 5 searches did not answer 200, see $times"; return 0; }
  [ "$short" = 0 ] || { say INFO TM-2t "not measured: $short of 5 searches did not hold 20 traces, see $times"; return 0; }
  cnt=$(awk '$1 == "before" && /requests_total/ {b += $NF} $1 == "after" && /requests_total/ {a += $NF} END {print a - b}' "$OUT/t-jaeger-lines.txt")
  [ "${cnt:-0}" -ge 100 ] 2>/dev/null || { say INFO TM-2t "not measured: count diff=${cnt:-?} is under 100 (5 searches x 20 traces), see $OUT/t-jaeger-lines.txt"; return 0; }
  nq=$(awk '$1 == "after" && /quantile="0.97"/ && /duration/ {n++} END {print n + 0}' "$OUT/t-jaeger-lines.txt")
  [ "$nq" = 1 ] || { say INFO TM-2t "not measured: q0.97 lines=$nq (one expected), lines in $OUT/t-jaeger-lines.txt (wall max $max s)"; return 0; }
  q=$(awk '$1 == "after" && /quantile="0.97"/ && /duration/ {v = $NF} END {print v}' "$OUT/t-jaeger-lines.txt")
  [ -n "$q" ] || { say INFO TM-2t "not measured: no q0.97 line of the by-ID path in $OUT/t-metrics-after.txt, lines in $OUT/t-jaeger-lines.txt (wall max $max s)"; return 0; }
  say INFO TM-2t "per-trace q0.97=$q s, 20xq=$(awk -v q="$q" 'BEGIN {print 20 * q}') s, count diff=${cnt:-?}, ntraces=20 x5, wall max=$max s (judged from this line by hand, PLAN-TRACE:148; the five-minute summary may hold scene b's reads of the same path)"
}

tm8_clean() { # also on EXIT: what tm8 put on the store cluster (ns a only when tm8 made it)
  store_kubectl -n victoriatraces delete rolebinding,role kubeast:viewer-proxy kubeast-tm8-scoped --ignore-not-found >/dev/null 2>&1 || true
  store_kubectl -n a delete rolebinding,role kubeast-tm8-scoped --ignore-not-found >/dev/null 2>&1 || true
  [ -z "${TM8_MADE:-}" ] || store_kubectl delete namespace a --ignore-not-found >/dev/null 2>&1 || true
  TM8_MADE=""
}

# TM-8: a reader of the Read role needs `get` on services/proxy of the store's Service (checked before the read)
tm8() {
  store_kubectl -n victoriatraces delete rolebinding,role kubeast:viewer-proxy --ignore-not-found >/dev/null
  local reader scoped
  reader=$(make_user read "$(jq -nc '{role: "Read"}')")
  scoped=$(make_user scoped "$(jq -nc '{role: "Read", namespaces: ["a"]}')")
  TOK="$reader" get b-rd-no "/api/v1/namespaces/a/traces/search?cluster=$OTHER&$SINCE&q=$(enc "$MATCH")"
  [ "$CODE" = 403 ] && say PASS TM-8 "b: a reader without get on services/proxy is refused (403)" || say FAIL TM-8 "b: the reader without the right answered $CODE"
  helm template "$RELEASE" "$ROOT/helm/kubeast" -n "$NAMESPACE" -s templates/impersonation-viewer-proxy.yaml \
    --set 'auth.impersonation.viewerProxyServices[0].namespace=victoriatraces' \
    --set 'auth.impersonation.viewerProxyServices[0].service=victoria-traces' \
    --set 'auth.impersonation.viewerProxyServices[0].port=10428' | store_kubectl apply -f - >/dev/null
  sleep 3
  TOK="$reader" get b-rd-yes "/api/v1/namespaces/a/traces/search?cluster=$OTHER&$SINCE&q=$(enc "$MATCH")"
  { [ "$CODE" = 200 ] && has b-rd-yes 'tm-vt-cb-a' && lacks b-rd-yes "$FOREIGN_B"; } && say PASS TM-8 "b: with the right the reader reads own spans only" || say FAIL TM-8 "b: the reader with the right answered $CODE, empty or foreign"
  TOK="$scoped" get b-sc-all "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&q=$(enc "$MATCH")"
  { [ "$CODE" -ge 400 ] && [ "$CODE" -lt 500 ]; } && say PASS TM-8 "b: a namespace-limited grant is refused the whole-cluster read ($CODE)" || say FAIL TM-8 "b: a namespace-limited grant answered $CODE on the whole cluster"
  # a namespace-limited Read is the group kubeast:role:read, bound by nothing until the cluster does (docs/cluster-requirements.md:529)
  TM8_MADE=""
  store_kubectl get namespace a >/dev/null 2>&1 || { store_kubectl create namespace a >/dev/null && TM8_MADE=1; }
  store_kubectl apply -f - >/dev/null <<'RBAC'
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {name: kubeast-tm8-scoped, namespace: a}
rules: [{apiGroups: [""], resources: [pods, pods/log], verbs: [get]}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: {name: kubeast-tm8-scoped, namespace: a}
roleRef: {apiGroup: rbac.authorization.k8s.io, kind: Role, name: kubeast-tm8-scoped}
subjects: [{apiGroup: rbac.authorization.k8s.io, kind: Group, name: "kubeast:role:read"}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {name: kubeast-tm8-scoped, namespace: victoriatraces}
rules: [{apiGroups: [""], resources: [services/proxy], resourceNames: ["victoria-traces:10428"], verbs: [get]}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: {name: kubeast-tm8-scoped, namespace: victoriatraces}
roleRef: {apiGroup: rbac.authorization.k8s.io, kind: Role, name: kubeast-tm8-scoped}
subjects: [{apiGroup: rbac.authorization.k8s.io, kind: Group, name: "kubeast:role:read"}]
RBAC
  sleep 3
  TOK="$scoped" get b-sc-ns "/api/v1/namespaces/a/traces/search?cluster=$OTHER&$SINCE&q=$(enc "$MATCH")"
  { [ "$CODE" = 200 ] && has b-sc-ns 'tm-vt-cb-a' && lacks b-sc-ns "$FOREIGN_B|tm-vt-cb-b"; } && say PASS TM-8 "b: the same grant reads its namespace, own spans only (200)" || say FAIL TM-8 "b: the same grant answered $CODE in its namespace, empty or foreign"
  tm8_clean
}

# scene c: the first cluster reads the Tempo by a registered URL
scene_c() {
  reg c-reg "$OWN" "" "tempo+http://kubeast-b-control-plane:31200" "" kubeast
  [ "$CODE" = 200 ] && say PASS TM-0 "scene c: $OWN registered with a Tempo URL (200)" || say FAIL TM-0 "scene c: registering answered $CODE"
  sleep 2
  get c-s "/api/v1/cluster/traces/search?cluster=$OWN&$SINCE&limit=20&q=$(enc "$MATCH")"
  { [ "$CODE" = 200 ] && has c-s 'tm-tp-ck-' && lacks c-s "$FOREIGN_C"; } && say PASS TM-11 "c: the registered URL is read, own cluster only (status $CODE)" || say FAIL TM-11 "c: status $CODE, empty or the other cluster"
  get c-t "/api/v1/cluster/traces/trace/$STRADDLE_TP?cluster=$OWN"
  { [ "$CODE" = 200 ] && has c-t 'tm-tp-ck-a' && lacks c-t "$FOREIGN_C" && has c-t '"hidden": *[1-9]'; } && say PASS TM-11 "c: the trace in two clusters: own spans only, hidden >= 1" || say FAIL TM-11 "c: trace by ID status $CODE"
  samesvc_check c-t-ss "$OWN" "$SS_TP" 5b5b000000000041 5b5b000000000042 c
  # the value comes from the row: the same URL with the other cluster's value reads the other cluster's spans
  reg c-val "$OWN" "" "tempo+http://kubeast-b-control-plane:31200" "" kubeast-b
  sleep 2
  get c-sv "/api/v1/cluster/traces/search?cluster=$OWN&$SINCE&limit=20&q=$(enc "$MATCH")"
  { [ "$CODE" = 200 ] && has c-sv 'tm-tp-cb-' && lacks c-sv 'tm-tp-ck-'; } && say PASS TM-11 "c: the cluster value of the row is the one in the filter" || say FAIL TM-11 "c: the value of the row did not reach the filter (status $CODE)"
  reg c-team "$OWN" "" "tempo+http://kubeast-b-control-plane:31200" "team-a" kubeast
  [ "$CODE" = 200 ] && say PASS TM-7 "c: tenant team-a is accepted for Tempo (200)" || say FAIL TM-7 "c: tenant team-a for Tempo answered $CODE"
  # TM-9: a cleared registration reads the installation's settings, a kind change reads from the next read on
  reg c-clear "$OTHER" "" "" "" ""
  sleep 2
  get c-9 "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&q=$(enc "$MATCH")"
  { [ "$CODE" = 404 ] && has c-9 'not configured'; } && say PASS TM-9 "c: $OTHER with nothing registered and not in clusters: 404 not configured" || say FAIL TM-9 "c: cleared registration answered $CODE"
  reg c-9j "$OTHER" "jaeger+tracing-b/jaeger-query:16686" "" "" kubeast-b
  sleep 2
  get c-9a "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH_JG")"
  has c-9a 'tm-jg-cb-' && say PASS TM-9 "c: registered as Jaeger: the next read is Jaeger's" || say FAIL TM-9 "c: the next read after registering ($CODE) is not Jaeger's"
  reg c-9v "$OTHER" "victoriatraces+victoriatraces/victoria-traces:10428" "" "12:34" kubeast-b
  sleep 2
  get c-9b "/api/v1/cluster/traces/search?cluster=$OTHER&$SINCE&limit=20&q=$(enc "$MATCH")"
  { has c-9b 'tm-vt-cb-' && lacks c-9b 'tm-jg-'; } && say PASS TM-9 "c: kind changed to VictoriaTraces: the next read is its" || say FAIL TM-9 "c: the next read after the kind change ($CODE) is not VictoriaTraces'"
}

# TM-S: nothing registered, the installation's own store as scripts/kind-tracing.sh sets it (`up plain`)
scene_s() {
  mkdir -p "$OUT/tms"
  get tms-f-self "/api/v1/cluster/features?cluster=$OWN"; cp "$OUT/tms-f-self.json" "$OUT/tms/features-$OWN.json"
  get tms-f-def "/api/v1/cluster/features?cluster=$OTHER"; cp "$OUT/tms-f-def.json" "$OUT/tms/features-$OTHER.json"
  local c
  for c in "$OWN" "$OTHER"; do
    get tms-s "/api/v1/cluster/traces/search?cluster=$c&limit=20&q=$(enc '{ resource.service.name =~ "tm-.*" }')&start=$TMS_START&end=$TMS_END"; cp "$OUT/tms-s.json" "$OUT/tms/search-$c.json"
    get tms-g "/api/v1/cluster/traces/tags?cluster=$c&scope=resource&tag=service.name&start=$TMS_START&end=$TMS_END"; cp "$OUT/tms-g.json" "$OUT/tms/values-$c.json"
    get tms-n "/api/v1/cluster/traces/tags?cluster=$c&start=$TMS_START&end=$TMS_END"; cp "$OUT/tms-n.json" "$OUT/tms/names-$c.json"
    get tms-m "/api/v1/cluster/traces/metrics?cluster=$c&step=60&q=$(enc '{ } | count_over_time() by (resource.service.name)')&start=$TMS_START&end=$TMS_END"; cp "$OUT/tms-m.json" "$OUT/tms/metrics-$c.json"
    get tms-t "/api/v1/cluster/traces/trace/$STRADDLE_TP?cluster=$c"; cp "$OUT/tms-t.json" "$OUT/tms/trace-$c.json"
  done
  if [ -n "${TMS_PRE:-}" ]; then
    diff -r "$TMS_PRE" "$OUT/tms" >"$OUT/tms.diff" 2>&1 && say PASS TM-S "installation Tempo only: features and five answers equal the build before ($TMS_PRE)" || say FAIL TM-S "differs from $TMS_PRE, see $OUT/tms.diff"
  else
    say SKIP TM-S "baseline written to $OUT/tms; run again with TMS_PRE=<this folder> on the build after this change"
  fi
}

check() {
  local which="${1:-all}"
  OUT="${TRACESTORE_OUT:-${TMPDIR:-/tmp}/tracestore-mix-$(date +%Y%m%d-%H%M%S)}"
  mkdir -p "$OUT"
  TOKEN="$(admin_token)"
  [ -n "$TOKEN" ] || { echo "no sign-in token" >&2; exit 1; }
  # TM-S compares two runs (before and after the build change): both must read the same fixed window. TMS_START and TMS_END
  # from the environment win; else the window is the seed time (written by `seed`) minus 1 hour to plus 1 hour; only with no
  # seed stamp does it fall back to the clock, and says so.
  if [ -z "${TMS_START:-}" ] || [ -z "${TMS_END:-}" ]; then
    local seed_at=""
    [ -f "$SEED_STAMP" ] && seed_at="$(head -n 1 "$SEED_STAMP")"
    if [ -n "$seed_at" ]; then
      # start 15 minutes before the stamp (the stamp is written when the seed ends, its jobs ran in the 5 minutes before): spans of
      # earlier seeds in the store are outside the window; a seed less than 15 minutes after another still has them inside
      TMS_START="$(date -u -j -v-15M -f %Y-%m-%dT%H:%M:%SZ "$seed_at" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "$seed_at - 15 minutes" +%Y-%m-%dT%H:%M:%SZ)"
      TMS_END="$(date -u -j -v+1H -f %Y-%m-%dT%H:%M:%SZ "$seed_at" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "$seed_at + 1 hour" +%Y-%m-%dT%H:%M:%SZ)"
    else
      echo "no seed stamp ($SEED_STAMP): the TM-S window is the clock's, two runs will differ" >&2
      TMS_END="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      TMS_START="$(date -u -v-3H +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '3 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
    fi
  fi
  echo "TM-S window: $TMS_START .. $TMS_END" | tee "$OUT/tms-window.txt"
  # a window that ends after now makes the answer depend on when it was read (the later run sees more points): stop, the kit is at fault
  if [ "$which" = s ] && [[ "$(date -u +%Y-%m-%dT%H:%M:%SZ)" < "$TMS_END" ]]; then
    echo "kit: the TM-S window ends at $TMS_END, still in the future: wait until it has passed" >&2
    exit 3
  fi
  trap 'clear_regs; drop_users; tm8_clean' EXIT
  case "$which" in
    a) scene_a ;;
    b) scene_b ;;
    c) scene_c ;;
    s) scene_s ;;
    t) scene_t ;;
    # the gateway answers 429 past 20 searches a minute: the next scene starts a minute after the last request
    all) scene_a; sleep 61; scene_b; sleep 61; scene_c ;;
    *) echo "usage: $0 check [a|b|c|s|t|all]" >&2; exit 2 ;;
  esac
  echo "evidence: $OUT"
  [ "$FAILS" -eq 0 ]
}

case "${1:-}" in
  up)
    echo "═══ images ═══"
    import_image "$STORE" "$TEMPO_IMAGE"
    import_image "$STORE" "$JAEGER_IMAGE"
    import_image "$STORE" "$VT_IMAGE"
    import_image "$STORE" "$GEN_IMAGE"
    import_image "$STORE" "$CURL_IMAGE"
    echo "═══ stores in $STORE ═══"
    store_kubectl apply -f "$ROOT/deploy/kind/tracing-tempo.yaml"
    store_kubectl apply -f "$ROOT/deploy/kind/tracing-jaeger157.yaml"
    store_kubectl apply -f "$ROOT/deploy/kind/tracing-victoriatraces.yaml"
    store_kubectl -n tempo rollout status deploy/tempo --timeout=180s
    store_kubectl -n tracing-b rollout status deploy/jaeger157 --timeout=180s
    store_kubectl -n victoriatraces rollout status deploy/victoria-traces --timeout=180s
    echo "═══ Kubeast ═══"
    if [ "${2:-}" = plain ]; then
      kubeast_helm -f "$ROOT/deploy/kind/tracing-values.yaml"
    else
      kubeast_helm -f "$ROOT/deploy/kind/tracing-values.yaml" -f "$ROOT/deploy/kind/tracing-mix-values.yaml"
    fi
    ;;
  seed)
    seed
    ;;
  seed-samesvc)
    seed_samesvc
    ;;
  check)
    check "${2:-all}"
    ;;
  down)
    kubeast_helm -f "$ROOT/deploy/kind/tracing-values.yaml" --set-json 'features.clusterStoreAllowedHosts=[]'
    store_kubectl delete namespace tracing-b victoriatraces "$SEED_NS" --ignore-not-found
    store_kubectl -n victoriatraces delete rolebinding,role kubeast:viewer-proxy --ignore-not-found 2>/dev/null || true
    ;;
  *)
    echo "usage: $0 up [plain] | seed | seed-samesvc | check [a|b|c|s|t|all] | down" >&2
    exit 2
    ;;
esac
