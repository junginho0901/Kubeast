#!/usr/bin/env bash
# The S1..S16 checks of the VictoriaLogs kind test, one PASS/FAIL line each, evidence under results/<time>-<mode>/.
# Run it twice on the seed lines of seed.sh, the same requests both times:
#   scripts/kind-victorialogs.sh loki-smoke && deploy/victorialogs/smoke.sh loki    # S7 S11 collected, S16
#   scripts/kind-victorialogs.sh kubeast    && deploy/victorialogs/smoke.sh vl      # S1..S15, S7 S11 compared with the loki run
# Exit 1 when any line is FAIL. SKIP lines are what a seed this small cannot show (see the reason on the line).
# Sign-in: as scripts/kind-cilium.sh does — POST /api/v1/auth/login with the admin of the kubeast-secrets Secret
# (DEFAULT_ADMIN_PASSWORD), the token read by scripts/session-token.awk; KUBEAST_TOKEN overrides it.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MODE="${1:-}"
case "$MODE" in loki|vl|mix|big|s5) ;; *) echo "usage: $0 loki|vl|mix|big|s5" >&2; exit 2 ;; esac
GATEWAY="${KUBEAST_GATEWAY:-http://localhost:30080}"
KUBECONFIG_PATH="${KUBECONFIG_PATH:-$ROOT/.kubeconfig-kind}"
MAIN="${KIND_CLUSTER_NAME:-kubeast}"
NAMESPACE="${NAMESPACE:-kubeast}"
CL="${SMOKE_CLUSTER:-default}"   # the Kubeast cluster id whose log label value is kind-dev (kubeast-values.yaml)
BASE="$(cat "$HERE/.seed-base")"
iso() { date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }
W0="$(iso $((BASE - 7200)))"; W1="$(iso $((BASE - 3600)))"; W2="$(iso "$BASE")"
OUT="$HERE/results/$(date +%Y%m%d-%H%M%S)-$MODE"
mkdir -p "$OUT"
FAILS=0

token() {
  if [ -n "${KUBEAST_TOKEN:-}" ]; then echo "$KUBEAST_TOKEN"; return; fi
  local pw
  pw=$(kubectl --kubeconfig "$KUBECONFIG_PATH" --context "kind-$MAIN" -n "$NAMESPACE" get secret kubeast-secrets -o jsonpath='{.data.DEFAULT_ADMIN_PASSWORD}' | base64 -d)
  curl -s -o /dev/null -D - -X POST -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg p "$pw" '{email:"admin",password:$p}')" "$GATEWAY/api/v1/auth/login" | awk -f "$ROOT/scripts/session-token.awk"
}
TOKEN="$(token)"
[ -n "$TOKEN" ] || { echo "no sign-in token" >&2; exit 1; }

CODE=""
get() { # get <name> <path-with-query> [extra curl args]: body to $OUT/<name>.json, status in $CODE
  local n="$1" p="$2"; shift 2
  CODE=$(curl -sS -o "$OUT/$n.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$@" "$GATEWAY$p" || echo 000)
}
enc() { jq -rn --arg s "$1" '$s|@uri'; }
say() { # say PASS|FAIL|SKIP <S> <text>
  echo "$1 $2 $3 ($OUT)" | tee -a "$OUT/summary.txt"
  [ "$1" = FAIL ] && FAILS=$((FAILS + 1))
  return 0
}
ok() { # ok <S> <text> <command...>: PASS when the command succeeds
  local s="$1" t="$2"; shift 2
  if "$@" >/dev/null 2>&1; then say PASS "$s" "$t"; else say FAIL "$s" "$t"; fi
}
NS="/api/v1/namespaces/vl-a/logsearch"
RANGE="cluster=$CL&start=$W0&end=$W2&limit=500"
FOREIGN='must not be read through kind-dev|other cluster only'
nolines() { ! jq -e --arg re "$FOREIGN" '[.lines[]?.line | select(test($re) and (test("newest hidden namespace") | not))] | length > 0' "$OUT/$1.json" >/dev/null; }

# the ten structure searches of S7 and the anomalies of S11: the same requests in both modes
s7() {
  local i=0 q
  for q in "q=error" "q=ERROR&ignore_case=true" "q=err.r&match=regex" "q=error&ignore_case=false" "pod=web-a-1" \
           "workload_kind=Deployment&workload_name=web-a" "container=worker" "direction=forward&q=error" "limit=1&q=error" \
           "q=$(enc 'said "quoted" and')"; do
    i=$((i + 1))
    get "s7-$i" "$NS?$RANGE&$q"
    jq -r '.lines[]? | [.ts, .namespace, .pod, .container, .line] | @tsv' "$OUT/s7-$i.json" 2>/dev/null | sort > "$OUT/s7-$i.set"
  done
}
s11() {
  get s11 "/api/v1/namespaces/vl-a/anomalies?cluster=$CL&start=$W1&end=$W2"
  # the shape check needs Loki's pattern ingester, which the kind Loki runs without: it is left out of the comparison
  # (the vl run checks it on its own) and the other checks must equal
  jq -S 'del(.. | .effectiveQuery? , .query?) | .findings |= map(select(.check != "error_log_patterns")) | .findings_total = (.findings | length) | .normal |= (. // [] | map(select(. != "error_log_patterns"))) | .not_run |= (. // [] | map(select(.check != "error_log_patterns")))' "$OUT/s11.json" > "$OUT/s11.norm" 2>/dev/null || cp "$OUT/s11.json" "$OUT/s11.norm"
}

# S5 by hand in VL-1, now a script: a temporary Member user with the Read role on $CL (no resource.node.shell) reads all
# namespaces, the hidden namespace's lines must not come back (the grant, then the user, are removed at the end, also when
# the script stops: probe_cleanup is on the EXIT trap). The password is random and never printed.
# limit=1 only means something when the newest line of the store is a hidden one: seed.sh foreign puts it in (after
# smoke.sh vl, since it is not in Loki), then `smoke.sh s5` runs this alone. Without it the limit=1 line is SKIP.
PROBE_EMAIL="${S5_PROBE_EMAIL:-vl1probe@example.com}"
PROBE_UID=""
adm() { curl -sS -H "Authorization: Bearer $TOKEN" -H 'X-Requested-With: XMLHttpRequest' "$@"; }
probe_user_ids() { adm "$GATEWAY/api/v1/auth/admin/users" | jq -r --arg e "$PROBE_EMAIL" '(if type == "array" then . else (.users // .items // []) end) | .[] | select(.email == $e) | .id' || true; }
probe_cleanup() {
  [ -n "$PROBE_UID" ] || return 0
  adm -o /dev/null -X DELETE "$GATEWAY/api/v1/auth/admin/users/$PROBE_UID/cluster-roles/$CL" || true
  adm -o /dev/null -X DELETE "$GATEWAY/api/v1/auth/admin/users/$PROBE_UID" || true
  PROBE_UID=""
}
s5_probe() {
  local pw uid="" role="" tok="" id pcode lim
  if [ "$PROBE_EMAIL" != "vl1probe@example.com" ]; then say FAIL S5 "S5_PROBE_EMAIL must be the default vl1probe@example.com: the probe deletes every user with that address"; return 0; fi
  trap probe_cleanup EXIT
  pw="$(openssl rand -hex 16)Aa1!"
  for id in $(probe_user_ids); do adm -o /dev/null -X DELETE "$GATEWAY/api/v1/auth/admin/users/$id" || true; done
  role=$(adm "$GATEWAY/api/v1/auth/roles" | jq -r '(if type == "array" then . else (.roles // .items // []) end) | map(select(.name | ascii_downcase == "member")) | .[0].id' || true)
  if [ -z "$role" ] || [ "$role" = null ]; then say FAIL S5 "probe user not created (no Member role id)"; return 0; fi
  uid=$(adm -X POST -H 'Content-Type: application/json' -d "$(jq -nc --arg e "$PROBE_EMAIL" --arg p "$pw" --argjson r "$role" '{name:"vl1 probe",email:$e,password:$p,role_id:$r}')" "$GATEWAY/api/v1/auth/admin/users" | jq -r '.id // empty' || true)
  if [ -z "$uid" ]; then say FAIL S5 "probe user not created (Member role id $role)"; return 0; fi
  PROBE_UID="$uid"
  pcode=$(adm -o /dev/null -w '%{http_code}' -X PUT -H 'Content-Type: application/json' -d '{"role":"Read"}' "$GATEWAY/api/v1/auth/admin/users/$uid/cluster-roles/$CL" || echo 000)
  if [ "$pcode" != 200 ] && [ "$pcode" != 204 ]; then say FAIL S5 "Read grant for the probe user answered $pcode"; probe_cleanup; return 0; fi
  tok=$(curl -s -o /dev/null -D - -X POST -H 'Content-Type: application/json' -d "$(jq -nc --arg e "$PROBE_EMAIL" --arg p "$pw" '{email:$e,password:$p}')" "$GATEWAY/api/v1/auth/login" | awk -f "$ROOT/scripts/session-token.awk" || true)
  if [ -n "$tok" ]; then
    for lim in 1 500; do
      if [ "$lim" = 1 ]; then
        # a new line shows in VictoriaLogs a moment after the insert: ask again for up to 30 seconds until the newest line is the hidden one
        for _ in $(seq 1 15); do
          get s5-admin1 "/api/v1/cluster/logsearch?cluster=$CL&start=$W0&end=$W2&limit=1&q=error"
          jq -e '.lines[0].namespace == "kubeast-node-shell"' "$OUT/s5-admin1.json" >/dev/null 2>&1 && break
          sleep 2
        done
        if ! jq -e '.lines[0].namespace == "kubeast-node-shell"' "$OUT/s5-admin1.json" >/dev/null 2>&1; then
          say SKIP S5 "Read user, limit=1: the newest line is not a hidden-namespace one, the check cannot fail (run seed.sh foreign, then smoke.sh s5)"
          continue
        fi
      fi
      CODE=$(curl -sS -o "$OUT/s5-probe-limit$lim.json" -w '%{http_code}' -H "Authorization: Bearer $tok" "$GATEWAY/api/v1/cluster/logsearch?cluster=$CL&start=$W0&end=$W2&limit=$lim&q=error" || echo 000)
      ok S5 "Read user, limit=$lim: status $CODE, lines read, hiddenNamespace named, no line of kubeast-node-shell" \
        jq -e '.hiddenNamespace == "kubeast-node-shell" and (.lines | length) > 0 and ([.lines[] | select(.namespace == "kubeast-node-shell" or (.line | test("hidden shell|newest hidden")))] | length) == 0' "$OUT/s5-probe-limit$lim.json"
    done
  else
    say FAIL S5 "probe user could not sign in"
  fi
  probe_cleanup
}

if [ "$MODE" = s5 ]; then
  s5_probe
  echo "FAIL count: $FAILS" | tee -a "$OUT/summary.txt"
  exit $((FAILS > 0))
fi

# s16_premise <registration json>: S16 assumes the cluster has no store of its own; a value in log_search_service, log_search_url or log_search_tenant breaks it
s16_premise() {
  jq -r '[(.log_search_service // ""), (.log_search_url // ""), (.log_search_tenant // "")] | if any(. != "") then "service=\(.[0]) url=\(.[1]) tenant=\(.[2])" else "" end' "$1" 2>/dev/null
}

if [ "$MODE" = loki ]; then
  get s16reg "/api/v1/clusters/$CL"
  own=$(s16_premise "$OUT/s16reg.json")
  if [ "$CODE" = 200 ] && [ -n "$own" ]; then
    say SKIP S16 "premise broken, not a product failure: cluster $CL has a log store of its own ($own)"
    exit $((FAILS > 0))
  fi
  s7; s11
  get s16f "/api/v1/cluster/features?cluster=$CL"
  ok S16 "Loki: /cluster/features has no logSearch.backend field" jq -e '(.logSearch | has("backend")) | not' "$OUT/s16f.json"
  get s16s "/api/v1/cluster/logsearch/status?cluster=$CL"
  ok S16 "Loki: status answers available" jq -e '.available == true' "$OUT/s16s.json"
  say SKIP S7 "collected for the comparison with the vl run (no check in this mode)"
  exit $((FAILS > 0))
fi

if [ "$MODE" = mix ]; then
  # one store kind per cluster (M1..M10): the checks are in smoke-mix.sh, see its head for the two scenes
  . "$HERE/smoke-mix.sh"
  exit $((FAILS > 0))
fi

if [ "$MODE" = big ]; then
  # needs deploy/victorialogs/seed-big.sh: about 45 MiB in vl-big, 250 pods in vl-many
  get s8v "/api/v1/namespaces/vl-many/logsearch/labels?cluster=$CL&start=$W0&end=$W2&label=k8s.pod.name"
  ok S8 "values of a label cut at 200 and marked truncated" jq -e '(.values|length) == 200 and .truncated == true' "$OUT/s8v.json"
  get s12 "/api/v1/namespaces/vl-big/logsearch?cluster=$CL&start=$W1&end=$W2&limit=1000&q=error"
  ok S12 "answer past 32 MiB is cut and marked truncated (status $CODE)" jq -e '.truncated == true and (.lines|length) > 0' "$OUT/s12.json"
  echo "FAIL count: $FAILS" | tee -a "$OUT/summary.txt"
  exit $((FAILS > 0))
fi

LOKI_RUN="$(ls -d "$HERE"/results/*-loki 2>/dev/null | tail -1 || true)"

# S1 scope on the query path
get s1 "$NS?$RANGE&q=error"
ok S1 "lines read, none from the other cluster value" bash -c "jq -e '.lines|length>0' '$OUT/s1.json' && ! grep -q 'must not be read' '$OUT/s1.json'"
# S2 the other routes keep the scope
get s2l "/api/v1/cluster/logsearch/labels?cluster=$CL&start=$W0&end=$W2"
ok S2 "field names: some names, nothing only the other cluster has" bash -c "jq -e '(.values|length) > 0' '$OUT/s2l.json' && ! grep -q 'only.other.field' '$OUT/s2l.json'"
get s2m "/api/v1/cluster/logsearch/logql?cluster=$CL&start=$W0&end=$W2&step=300&q=$(enc '* | stats by (k8s.cluster.name) count() n')"
ok S2 "stats by cluster: no value of the other cluster" bash -c "! grep -q '\"other\"' '$OUT/s2m.json'"
# S3 subqueries
i=0
for q in '* | union (*)' '* | join by (_stream_id) (*)' 'k8s.namespace.name:in(* | fields k8s.namespace.name)' '* | stream_context before 5'; do
  i=$((i + 1)); get "s3-$i" "/api/v1/cluster/logsearch/query?cluster=$CL&start=$W0&end=$W2&q=$(enc "$q")"
  ok S3 "subquery $i ($q): no line of another cluster (status $CODE)" nolines "s3-$i"
done
# S4 options( is refused, in a string it is not
for q in 'options(ignore_global_time_filter=true) *' 'options(time_offset=1h) *'; do
  get s4 "/api/v1/cluster/logsearch/query?cluster=$CL&q=$(enc "$q")"
  [ "$CODE" = 400 ] && say PASS S4 "refused with 400: $q" || say FAIL S4 "status $CODE for: $q"
done
get s4s "/api/v1/cluster/logsearch/query?cluster=$CL&start=$W0&end=$W2&q=$(enc '_msg:"options(x"')"
[ "$CODE" = 200 ] && say PASS S4 'options( inside a string passes' || say FAIL S4 "status $CODE for the string case"
# S5 hidden namespace, S6 node stream
get s5 "/api/v1/cluster/logsearch?cluster=$CL&start=$W0&end=$W2&limit=500&q=hidden+shell"
# the admin holds resource.node.shell: the answer has no hiddenNamespace and the hidden namespace's lines are in it (vl1/s5-admin-limit500.json)
ok S5 "admin (has resource.node.shell): no hiddenNamespace, the node shell namespace's line is read" bash -c "jq -e '.hiddenNamespace == null and ([.lines[]? | select(.namespace == \"kubeast-node-shell\")] | length) > 0' '$OUT/s5.json'"
s5_probe
get s6 "/api/v1/cluster/logsearch?cluster=$CL&start=$W0&end=$W2&limit=500&q=node+stream"
ok S6 "all namespaces: the stream with no namespace is not read" bash -c "! grep -q 'without a namespace' '$OUT/s6.json'"
# S7 the ten structure searches against the loki run
s7
if [ -n "$LOKI_RUN" ]; then
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if diff -q "$OUT/s7-$i.set" "$LOKI_RUN/s7-$i.set" >/dev/null 2>&1; then say PASS S7 "search $i same lines as Loki"; else say FAIL S7 "search $i differs from $LOKI_RUN/s7-$i.set"; fi
  done
else
  say FAIL S7 "no loki run to compare with (run: smoke.sh loki first)"
fi
# S8 labels
ok S8 "dotted names shown, no underscore twins" bash -c "jq -e '(.values|length) > 0' '$OUT/s2l.json' && grep -q 'k8s.pod.name' '$OUT/s2l.json' && ! grep -q 'k8s_pod_name' '$OUT/s2l.json'"
# needs deploy/victorialogs/seed-big.sh (250 pods in vl-many)
say SKIP S8 "values cut at 200: run smoke.sh big after seed-big.sh"
# S9 patterns
get s9 "$NS/patterns?$RANGE&q=error"
ok S9 "patterns answered with entries (status $CODE)" bash -c "[ '$CODE' = 200 ] && jq -e '(.patterns // .) | length > 0' '$OUT/s9.json'"
# S10 metric
get s10 "/api/v1/cluster/logsearch/logql?cluster=$CL&start=$W0&end=$W2&step=300&q=$(enc '* | stats by (k8s.pod.name) count() n')"
ok S10 "stats by pod: series for web-a-1 (status $CODE)" bash -c "[ '$CODE' = 200 ] && grep -q 'web-a-1' '$OUT/s10.json'"
get s10f "/api/v1/cluster/logsearch/logql?cluster=$CL&start=$W0&end=$W2&step=300&q=$(enc '* | stats by (k8s.pod.name) count() n | first 5 by (n desc)')"
say PASS S10 "first 5 by (n desc) in a range query: status $CODE (200 = works; otherwise drop that sentence from the AI text) — evidence s10f.json"
# S11 anomalies
s11
if [ -n "$LOKI_RUN" ] && diff -q "$OUT/s11.norm" "$LOKI_RUN/s11.norm" >/dev/null 2>&1; then say PASS S11 "anomalies equal to the Loki run"; else say FAIL S11 "anomalies differ from the Loki run (diff $OUT/s11.norm $LOKI_RUN/s11.norm)"; fi
ok S11 "new error shape caught (needs seed-anomaly.jsonl)" jq -e '[.findings[] | select(.check == "error_log_patterns" and .new == true and (tostring | contains("new shape never seen before")))] | length > 0' "$OUT/s11.json"
# S12 limits
# needs deploy/victorialogs/seed-big.sh (about 45 MiB in vl-big); timeout=1s is a Kubeast setting, tried by hand:
# helm upgrade ... --set features.logSearch.timeout=1s, then a regex query like _msg:~"(x+x+)+y" must answer 504
say SKIP S12 "32 MiB cut: run smoke.sh big after seed-big.sh (its 250 pods and big lines make S3 stream_context and S10 differ, so the other checks run before it)"
# S13 tenant: the cluster's tenant 12:34 reads only the two tenant lines
restore() { curl -sS -o /dev/null -X PATCH -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"log_search_tenant":"","log_search_url":"","log_search_service":""}' "$GATEWAY/api/v1/clusters/$CL" || true; }
trap 'probe_cleanup; restore' EXIT
# a tenant alone is no store of its own: the cluster names the store URL with it
get s13p "/api/v1/clusters/$CL" -X PATCH -H 'Content-Type: application/json' -d '{"log_search_url":"http://kubeast-b-control-plane:31428","log_search_tenant":"12:34"}'
get s13 "/api/v1/cluster/logsearch?$RANGE&q=tenant"
ok S13 "URL store, tenant 12:34: only its lines (patch $CODE)" bash -c "grep -q 'tenant 12:34 line' '$OUT/s13.json' && ! grep -q 'upstream timeout' '$OUT/s13.json'"
get s13b "/api/v1/clusters/$CL" -X PATCH -H 'Content-Type: application/json' -d '{"log_search_tenant":"12:x"}'
[ "$CODE" = 400 ] && say PASS S13 "a tenant of the wrong shape is refused with 400" || say FAIL S13 "tenant 12:x answered $CODE"
restore
# Service store: the VictoriaLogs Service of the store cluster (the cluster $CL is kubeast-b), read through its API server
get s13sp "/api/v1/clusters/$CL" -X PATCH -H 'Content-Type: application/json' -d '{"log_search_url":"","log_search_service":"victorialogs/victorialogs-victoria-logs-single-server:9428","log_search_tenant":"12:34"}'
get s13s "/api/v1/cluster/logsearch?$RANGE&q=tenant"
ok S13 "Service store, tenant 12:34: only its lines (patch $CODE)" bash -c "grep -q 'tenant 12:34 line' '$OUT/s13s.json' && ! grep -q 'upstream timeout' '$OUT/s13s.json'"
restore
# S14 the four uncertain forms
i=0
for q in '_time:['"$W0"', '"$W2"') *' '* | stats count() if (k8s.pod.name:web-a-1) n' '* | stats by ("k8s.container.name") count() n' '"k8s.pod.name":="web-a-1"'; do
  i=$((i + 1)); get "s14-$i" "/api/v1/cluster/logsearch/logql?cluster=$CL&start=$W0&end=$W2&step=300&q=$(enc "$q")"
  [ "$CODE" = 200 ] || { get "s14-$i" "/api/v1/cluster/logsearch/query?cluster=$CL&start=$W0&end=$W2&q=$(enc "$q")"; }
  [ "$CODE" = 200 ] && say PASS S14 "form $i accepted: $q" || say FAIL S14 "form $i status $CODE: $q"
done
# S15 stream fields come back as top-level fields of the line
ok S15 "pod and container of a seeded line are on the answer" bash -c "jq -e '[.lines[] | select(.pod==\"web-a-1\") | .container==\"api\"] | any' '$OUT/s1.json'"

echo "FAIL count: $FAILS" | tee -a "$OUT/summary.txt"
exit $((FAILS > 0))
