# The M1..M10 checks of the mixed-store kind test (VL-1M), read by `smoke.sh mix` (this file is sourced: it uses the
# functions and variables of smoke.sh). Two scenes, chosen by MIX_SCENE:
#   1 (default)  the installation reads Loki (scripts/kind-victorialogs.sh loki-smoke); the cluster "default" (kubeast-b)
#                is registered with the VictoriaLogs Service `victorialogs+victorialogs/<service>:9428`; "self" (kubeast)
#                reads the installation's Loki. M1..M9.
#   2            the installation reads VictoriaLogs (scripts/kind-victorialogs.sh kubeast); "default" is registered with
#                the Loki Service `loki+loki/loki:3100`; "self" reads the installation's VictoriaLogs. M1..M3 the other
#                way round (M10).
# Before: scripts/kind-victorialogs.sh mix-rbac (once), mix-seed (after every seed run). M6 needs
# scripts/kind-victorialogs.sh mix-qmb and MIX_QMB=1, and before mix-qmb, under mix-qmb-probe, MIX_M6_PRE=1 smoke.sh mix, which
# keeps the LogQL query Loki gives an estimate above 1 byte for; with no such query M6 is SKIP. The lines it reads are those of seed-mix.sh: their text names the
# store and the cluster value they sit in, so a line of another store or cluster is found by its text.
# A write route's answer is read from the evidence files in $OUT. The registration is put back when the run ends.
SCENE="${MIX_SCENE:-1}"
MIX_SELF="${MIX_SELF:-self}"
MIX_B="${MIX_B:-default}"
LABEL_SELF="${MIX_LABEL_SELF:-kubeast}"
LABEL_B="${MIX_LABEL_B:-kind-dev}"
VL_SVC_NAME="${VL_SERVICE:-victorialogs-victoria-logs-single-server}"
MNS="/api/v1/namespaces/mix-a/logsearch"
MRANGE="start=$W0&end=$W2&limit=500"
QRANGE="start=$W0&end=$W2"
case "$SCENE" in
  1)
    REG_VAL="victorialogs+victorialogs/$VL_SVC_NAME:9428"
    LOKI_CL="$MIX_SELF"; VL_CL="$MIX_B"; INSTALL_VL=false ;;
  2)
    REG_VAL="loki+loki/loki:3100"
    LOKI_CL="$MIX_B"; VL_CL="$MIX_SELF"; INSTALL_VL=true ;;
  *) echo "MIX_SCENE is 1 or 2" >&2; exit 2 ;;
esac
label_of() { if [ "$1" = "$MIX_SELF" ]; then echo "$LABEL_SELF"; else echo "$LABEL_B"; fi; }
store_of() { if [ "$1" = "$LOKI_CL" ]; then echo loki; else echo vl; fi; }
own_re() { echo "mixmark $(store_of "$1")-store $(label_of "$1")-cluster"; }
# Line texts of the answer in $OUT/<name>.json that carry the mark
marked() { jq -r '.lines[]?.line | select(test("mixmark"))' "$OUT/$1.json" 2>/dev/null; }
only_own() { # only_own <name> <cluster>: at least one marked line, every marked line is the cluster's own
  jq -e --arg e "$(own_re "$2")" '[.lines[]?.line | select(test("mixmark"))] as $m | ($m | length) > 0 and ($m | all(test($e)))' "$OUT/$1.json" >/dev/null 2>&1
}
no_foreign() { # no_foreign <name> <cluster>: no marked line that is not the cluster's own
  jq -e --arg e "$(own_re "$2")" '[.lines[]?.line | select(test("mixmark")) | select(test($e) | not)] | length == 0' "$OUT/$1.json" >/dev/null 2>&1
}
no_store_lines() { # no_store_lines <name> <vl|loki>: no marked line of that store
  ! jq -e --arg e "mixmark $2-store" '[.lines[]?.line | select(test($e))] | length > 0' "$OUT/$1.json" >/dev/null 2>&1
}
patch() { # patch <name> <cluster> <json>
  get "$1" "/api/v1/clusters/$2" -X PATCH -H 'Content-Type: application/json' -d "$3"
}
jbody() { jq -nc "$@"; }
mix_restore() {
  curl -sS -o /dev/null -X PATCH -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{"log_search_service":"","log_search_tenant":"","log_search_cluster_label":""}' "$GATEWAY/api/v1/clusters/$MIX_B" || true
}
trap mix_restore EXIT
P=""
[ "$SCENE" = 2 ] && P="M10/"

m6_verdict() { # m6_verdict <status> <body file> <probe estimate> <queryMaxBytes read from helm> <probe file>
  local code="$1" body="$2" p_est="$3" limit="$4" probe="$5" detail now_est
  detail="$(jq -r '.detail // ""' "$body" 2>/dev/null || true)"   # the whole detail is searched; only the text shown is cut
  if [ "$code" = 400 ] && printf '%s' "$detail" | grep -q 'past features.logSearch.queryMaxBytes'; then
    say PASS M6 "$LOKI_CL: LogQL refused past the byte limit (probe estimate $p_est, status 400, $probe)"
  elif [ "$code" = 200 ]; then
    now_est="$(jq -r 'if has("estimatedBytes") then .estimatedBytes else "none" end' "$body" 2>/dev/null || echo none)"
    if [ "$now_est" = none ] || [ "$now_est" = null ]; then
      say FAIL M6 "$LOKI_CL: status 200 with no estimatedBytes: the byte limit is not set (mix-qmb not applied? queryMaxBytes in helm: $limit)"
    elif [ "$now_est" -gt 1 ] 2>/dev/null; then
      say FAIL M6 "$LOKI_CL: LogQL ran past the byte limit (estimate now $now_est, status 200, queryMaxBytes in helm: $limit)"
    else
      say SKIP M6 "$LOKI_CL: Loki's estimate for the probe query is now $now_est (probe said $p_est), so the limit has nothing to refuse (queryMaxBytes in helm: $limit)"
    fi
  else
    say FAIL M6 "$LOKI_CL: not the byte-limit refusal (status $code, queryMaxBytes in helm: $limit, detail: $(printf '%s' "${detail:-none}" | cut -c1-200))"
  fi
}
M6_PROBE="$OUT/m6-probe.json"  # the pre-step writes it into its own run folder; MIX_QMB=1 reads the newest one of this seed (below)
if [ "${MIX_M6_PRE:-}" = 1 ]; then
  # Before M6, under scripts/kind-victorialogs.sh mix-qmb-probe (a limit no query reaches; with no limit the answer holds no estimate): find a LogQL metric query whose estimatedBytes is above 1 (lines flushed to Loki's store,
  # real pod logs of the last 6 hours or the seed range) and keep it in $M6_PROBE for MIX_QMB=1 to send again
  now="$(date +%s)"
  for win in "$(iso $((now - 21600))) $(iso "$now")" "$W0 $W2"; do
    for ns in kube-system kubeast otel mix-a; do
      q="sum(count_over_time({k8s_namespace_name=\"$ns\"}[5m]))"   # one series, so the store's series cap does not refuse it
      pre="m6-pre-$ns-${win%% *}"
      get "$pre" "/api/v1/cluster/logsearch/logql?cluster=$LOKI_CL&start=${win% *}&end=${win#* }&step=300&q=$(enc "$q")"
      est="$(jq -r '.estimatedBytes // 0' "$OUT/$pre.json" 2>/dev/null || echo 0)"
      echo "M6 pre: ns=$ns window=$win status=$CODE estimatedBytes=$est" | tee -a "$OUT/summary.txt"
      if [ "$CODE" = 200 ] && [ "$est" -gt 1 ] 2>/dev/null && [ ! -s "$M6_PROBE" ]; then
        jq -nc --arg q "$q" --arg s "${win% *}" --arg e "${win#* }" --argjson b "$est" --arg c "$LOKI_CL" --arg base "$BASE" --arg k "kind-$MAIN" --arg kc "$KUBECONFIG_PATH" --argjson at "$now" '{q:$q,start:$s,end:$e,estimatedBytes:$b,cluster:$c,base:$base,kind:$k,kubeconfig:$kc,at:$at}' > "$M6_PROBE"
      fi
    done
  done
  [ -s "$M6_PROBE" ] && echo "M6 pre: probe kept in $M6_PROBE" || echo "M6 pre: no query with estimatedBytes above 1 (M6 will SKIP)"
  trap - EXIT   # the pre-step registered nothing, so nothing is put back
  return 0 2>/dev/null || exit 0
fi

say SKIP S16+ "off: with no prefix the Loki installation is as before; read it from 'smoke.sh loki' (S16) run on the PRE build"

patch reg "$MIX_B" "$(jbody --arg v "$REG_VAL" --arg l "$LABEL_B" '{log_search_service:$v, log_search_cluster_label:$l}')"
[ "$CODE" = 200 ] && say PASS M0 "cluster $MIX_B registered with $REG_VAL, cluster label value $LABEL_B" || say FAIL M0 "registering $REG_VAL answered $CODE"
sleep 2

# M1 features
get m1-loki "/api/v1/cluster/features?cluster=$LOKI_CL"
get m1-vl "/api/v1/cluster/features?cluster=$VL_CL"
if [ "$INSTALL_VL" = false ]; then
  ok "${P}M1" "Loki cluster $LOKI_CL: no logSearch.backend" jq -e '(.logSearch | has("backend")) | not' "$OUT/m1-loki.json"
  ok "${P}M1" "VictoriaLogs cluster $VL_CL: logSearch.backend is victorialogs" jq -e '.logSearch.backend == "victorialogs"' "$OUT/m1-vl.json"
  ok "${P}M1" "no logSearch.defaultBackend (installation reads Loki)" bash -c "jq -e '(.logSearch | has(\"defaultBackend\")) | not' '$OUT/m1-loki.json' && jq -e '(.logSearch | has(\"defaultBackend\")) | not' '$OUT/m1-vl.json'"
else
  ok "${P}M1" "Loki cluster $LOKI_CL: logSearch.backend is loki" jq -e '.logSearch.backend == "loki"' "$OUT/m1-loki.json"
  ok "${P}M1" "VictoriaLogs cluster $VL_CL: logSearch.backend is victorialogs" jq -e '.logSearch.backend == "victorialogs"' "$OUT/m1-vl.json"
  ok "${P}M1" "logSearch.defaultBackend is victorialogs" bash -c "jq -e '.logSearch.defaultBackend == \"victorialogs\"' '$OUT/m1-loki.json' && jq -e '.logSearch.defaultBackend == \"victorialogs\"' '$OUT/m1-vl.json'"
fi

# M2 structure search on both clusters, limit=1 too
for c in "$LOKI_CL" "$VL_CL"; do
  get "m2-$c" "$MNS?cluster=$c&$MRANGE&q=mixmark"
  only_own "m2-$c" "$c" && say PASS "${P}M2" "$c: every line is of $(own_re "$c") (status $CODE)" || say FAIL "${P}M2" "$c: lines missing or of another store or cluster (status $CODE, $OUT/m2-$c.json)"
  get "m2-$c-1" "$MNS?cluster=$c&start=$W0&end=$W2&limit=1&q=mixmark"
  no_foreign "m2-$c-1" "$c" && say PASS "${P}M2" "$c limit=1: no line of another store or cluster" || say FAIL "${P}M2" "$c limit=1: a line of another store or cluster"
done

# M3 hand-written query in the other language
LOGQL='{k8s_namespace_name="mix-a"} |= "mixmark"'
LOGSQL='mixmark error'
get m3-logql-loki "/api/v1/cluster/logsearch/query?cluster=$LOKI_CL&$QRANGE&q=$(enc "$LOGQL")"
only_own m3-logql-loki "$LOKI_CL" && say PASS "${P}M3" "LogQL on $LOKI_CL: lines of its own store (status $CODE)" || say FAIL "${P}M3" "LogQL on $LOKI_CL: status $CODE, no own lines"
get m3-logql-vl "/api/v1/cluster/logsearch/query?cluster=$VL_CL&$QRANGE&q=$(enc "$LOGQL")"
{ [ "$CODE" = 400 ] && no_foreign m3-logql-vl "$VL_CL" && no_store_lines m3-logql-vl loki; } && say PASS "${P}M3" "LogQL on $VL_CL: 400, no line of the other store" || say FAIL "${P}M3" "LogQL on $VL_CL: status $CODE (want 400, no line)"
get m3-logsql-vl "/api/v1/cluster/logsearch/query?cluster=$VL_CL&$QRANGE&q=$(enc "$LOGSQL")"
only_own m3-logsql-vl "$VL_CL" && say PASS "${P}M3" "LogsQL on $VL_CL: lines of its own store (status $CODE)" || say FAIL "${P}M3" "LogsQL on $VL_CL: status $CODE, no own lines"
get m3-logsql-loki "/api/v1/cluster/logsearch/query?cluster=$LOKI_CL&$QRANGE&q=$(enc "$LOGSQL")"
{ [ "$CODE" = 400 ] && no_store_lines m3-logsql-loki vl; } && say PASS "${P}M3" "LogsQL on $LOKI_CL: 400, no line of the other store" || say FAIL "${P}M3" "LogsQL on $LOKI_CL: status $CODE (want 400, no line)"

if [ "$SCENE" = 2 ]; then
  say SKIP M10 "scene 2 runs M1..M3 the other way round (lines above are tagged M10/); M4..M9 are scene 1 only"
  echo "FAIL count: $FAILS" | tee -a "$OUT/summary.txt"
  return 0 2>/dev/null || true
fi

# M4 label values and names
get m4-vl "/api/v1/cluster/logsearch/labels?cluster=$VL_CL&label=k8s.namespace.name&$QRANGE"
{ [ "$CODE" = 200 ] && grep -q 'mix-a' "$OUT/m4-vl.json"; } && say PASS M4 "$VL_CL: values of k8s.namespace.name listed" || say FAIL M4 "$VL_CL: label k8s.namespace.name status $CODE"
get m4-loki "/api/v1/cluster/logsearch/labels?cluster=$LOKI_CL&label=k8s.namespace.name&$QRANGE"
[ "$CODE" = 400 ] && say PASS M4 "$LOKI_CL: the dotted name is refused with 400" || say FAIL M4 "$LOKI_CL: dotted name answered $CODE"

# M5 anomalies
# estimated_bytes is not in the answer: the narrowing writes it into the "after" of its k8s.pod.logs.logql audit row (kind anomaly)
M5_T0="$(date -u -r $(( $(date +%s) - 30 )) +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$(( $(date +%s) - 30 ))" +%Y-%m-%dT%H:%M:%SZ)"
get m5-loki "/api/v1/namespaces/mix-a/anomalies?cluster=$LOKI_CL&start=$W1&end=$W2"
get m5-vl "/api/v1/namespaces/mix-a/anomalies?cluster=$VL_CL&start=$W1&end=$W2"
sleep 2
get m5-audit-loki "/api/v1/auth/admin/audit-logs?action=k8s.pod.logs.logql&cluster=$LOKI_CL&since=$M5_T0&limit=100"
get m5-audit-vl "/api/v1/auth/admin/audit-logs?action=k8s.pod.logs.logql&cluster=$VL_CL&since=$M5_T0&limit=100"
anomaly_rows() { jq -e '[.items[]? | (.After | if type == "string" then fromjson else . end) | select(.kind == "anomaly")] | length > 0' "$OUT/$1.json" >/dev/null 2>&1; }
anomaly_bytes() { jq -e '[.items[]? | (.After | if type == "string" then fromjson else . end) | select(.kind == "anomaly" and has("estimated_bytes"))] | length > 0' "$OUT/$1.json" >/dev/null 2>&1; }
{ anomaly_rows m5-audit-loki && anomaly_bytes m5-audit-loki; } && say PASS M5 "$LOKI_CL: estimated_bytes in its anomaly audit row" || say FAIL M5 "$LOKI_CL: no estimated_bytes in an anomaly audit row ($OUT/m5-audit-loki.json)"
{ anomaly_rows m5-audit-vl && ! anomaly_bytes m5-audit-vl; } && say PASS M5 "$VL_CL: anomaly audit row has no estimated_bytes" || say FAIL M5 "$VL_CL: no anomaly audit row, or estimated_bytes in it ($OUT/m5-audit-vl.json)"
{ ! grep -q "mixmark vl-store" "$OUT/m5-loki.json" && ! grep -q "mixmark loki-store" "$OUT/m5-vl.json"; } && say PASS M5 "no line of the other store in either answer" || say FAIL M5 "a line of the other store in an anomaly answer"

# M6 byte limit (queryMaxBytes: 1, scripts/kind-victorialogs.sh mix-qmb)
if [ "${MIX_QMB:-}" = 1 ]; then
  # the query is the one MIX_M6_PRE=1 chose under mix-qmb-probe: the newest probe of this cluster and seed, at most an hour old
  M6_PROBE="$(ls -t "$HERE"/results/*-mix/m6-probe.json 2>/dev/null | head -1 || true)"
  if [ -z "$M6_PROBE" ] || ! jq -e --arg c "$LOKI_CL" --arg b "$BASE" --arg k "kind-$MAIN" --arg kc "$KUBECONFIG_PATH" --argjson n "$(date +%s)" '.cluster == $c and .base == $b and .kind == $k and .kubeconfig == $kc and ($n - .at) < 3600' "$M6_PROBE" >/dev/null 2>&1; then
    say SKIP M6 "$LOKI_CL: no probe of this seed within the hour (${M6_PROBE:-none}); run MIX_SCENE=1 MIX_M6_PRE=1 smoke.sh mix under mix-qmb-probe first"
  else
    p_est="$(jq -r '.estimatedBytes' "$M6_PROBE")"
    get m6-loki-m "/api/v1/cluster/logsearch/logql?cluster=$LOKI_CL&start=$(jq -r .start "$M6_PROBE")&end=$(jq -r .end "$M6_PROBE")&step=300&q=$(enc "$(jq -r .q "$M6_PROBE")")"
    m6_limit="$(helm --kubeconfig "$KUBECONFIG_PATH" --kube-context "kind-$MAIN" -n "$NAMESPACE" get values "${RELEASE:-kubeast}" -a -o json 2>/dev/null | jq -r '.features.logSearch.queryMaxBytes // "unset"' 2>/dev/null || echo unknown)"
    m6_verdict "$CODE" "$OUT/m6-loki-m.json" "$p_est" "${m6_limit:-unknown}" "$M6_PROBE"
  fi
  get m6-vl "/api/v1/cluster/logsearch/query?cluster=$VL_CL&$QRANGE&q=$(enc "$LOGSQL")"
  only_own m6-vl "$VL_CL" && say PASS M6 "$VL_CL: LogsQL runs (no byte limit)" || say FAIL M6 "$VL_CL: LogsQL status $CODE"
else
  say SKIP M6 "run scripts/kind-victorialogs.sh mix-qmb, then MIX_QMB=1 smoke.sh mix; mix-qmb-off after"
fi

# M7 registration checks
patch m7a "$MIX_B" '{"log_search_tenant":"12:34"}'
[ "$CODE" = 200 ] && say PASS M7 "$MIX_B (victorialogs+): tenant 12:34 accepted" || say FAIL M7 "$MIX_B tenant 12:34 answered $CODE"
patch m7b "$MIX_B" '{"log_search_tenant":"team-a"}'
[ "$CODE" = 400 ] && say PASS M7 "$MIX_B (victorialogs+): tenant team-a refused" || say FAIL M7 "$MIX_B tenant team-a answered $CODE"
patch m7c "$MIX_SELF" '{"log_search_tenant":"12:34"}'
[ "$CODE" = 400 ] && say PASS M7 "$MIX_SELF (no prefix, installation Loki): tenant 12:34 refused" || { say FAIL M7 "$MIX_SELF tenant 12:34 answered $CODE"; patch m7c-undo "$MIX_SELF" '{"log_search_tenant":""}'; }
patch m7d "$MIX_B" '{"log_search_service":"loki+loki/loki:3100"}'
[ "$CODE" = 400 ] && say PASS M7 "$MIX_B: prefix changed to loki+ with tenant 12:34 left is refused" || say FAIL M7 "$MIX_B prefix change with a stale tenant answered $CODE"
patch m7e "$MIX_B" '{"log_search_tenant":""}'

# M8 a changed registration is read on the next search
patch m8a "$MIX_B" "$(jbody --arg v "${REG_VAL#victorialogs+}" '{log_search_service:$v}')"
m8a_patch="$CODE"
get m8a-search "$MNS?cluster=$MIX_B&$MRANGE&q=mixmark"
no_store_lines m8a-search vl && say PASS M8 "prefix removed: no line of the VictoriaLogs store (patch $m8a_patch, search $CODE)" || say FAIL M8 "prefix removed: a line of the VictoriaLogs store still comes (patch $m8a_patch, search $CODE)"
patch m8b "$MIX_B" '{"log_search_service":"","log_search_cluster_label":""}'
get m8b-search "$MNS?cluster=$MIX_B&$MRANGE&q=mixmark"
# cleared: the installation's store is read, which in scene 1 is Loki
jq -e --arg e "mixmark loki-store $(label_of "$MIX_B")-cluster" '[.lines[]?.line | select(test("mixmark"))] as $m | ($m | length) > 0 and ($m | all(test($e)))' "$OUT/m8b-search.json" >/dev/null 2>&1 && say PASS M8 "registration cleared: the installation's Loki is read" || say FAIL M8 "registration cleared: not the installation's Loki lines (status $CODE)"

# M9 the answer tool-server reads its hint words from: backend on the answer of a search with no line
get m9-vl "$MNS?cluster=$VL_CL&$MRANGE&q=nomatchzzqx"
get m9-loki "$MNS?cluster=$LOKI_CL&$MRANGE&q=nomatchzzqx"
patch m9r "$MIX_B" "$(jbody --arg v "$REG_VAL" --arg l "$LABEL_B" '{log_search_service:$v, log_search_cluster_label:$l}')"
get m9-vl "$MNS?cluster=$VL_CL&$MRANGE&q=nomatchzzqx"
jq -e '.backend == "victorialogs"' "$OUT/m9-vl.json" >/dev/null 2>&1 && say PASS M9 "$VL_CL: the answer says backend victorialogs (tool-server picks its VictoriaLogs hint from it)" || say FAIL M9 "$VL_CL: no backend victorialogs on the answer"
jq -e '(has("backend") | not) or .backend == "loki"' "$OUT/m9-loki.json" >/dev/null 2>&1 && say PASS M9 "$LOKI_CL: the answer has no backend (Loki hint)" || say FAIL M9 "$LOKI_CL: backend on a Loki answer"
say SKIP M9 "closed by QA chat evidence (Q-4a VictoriaLogs hint, Q-4b Loki hint): the hint words themselves: call loki_query with a query of no line on each cluster as a person and read result.hint (tool-server needs the person's token; not scripted)"

echo "FAIL count: $FAILS" | tee -a "$OUT/summary.txt"
