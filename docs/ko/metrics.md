[English](../metrics.md) | **한국어**

# 콘솔 메트릭 (`/metrics`)

Kubeast는 콘솔 자체의 상태를 Prometheus 텍스트 포맷으로 내보냅니다.
대상 클러스터의 메트릭은 `features.prometheus`를 켜면 Kubeast가 Prometheus에서 읽습니다.

- 백엔드 서비스 다섯 개(auth 8004 · ai 8001 · k8s 8002 · session 8003 · tool-server 8086)가 각자 서비스 포트의 `GET /metrics`로 내보냅니다. `modules.dashboards.enabled`를 켜면 dashboards-service도 8010에서 내보냅니다.
- 게이트웨이가 이 경로를 프록시하지 않으므로 클러스터 안의 스크레이퍼만 접근할 수 있습니다. `networkPolicy.enabled`를 켰다면 `metrics.networkPolicy.from`으로 접근을 허용하세요.
- `METRICS_ENABLED=false`(차트 `metrics.enabled`)이면 404를 돌려줍니다.

수집기 하나가 실패해도 Go 서비스(위에서 ai-service를 뺀 전부)는 읽은 지표로 200을 답합니다. 실패는 `promhttp_metric_handler_errors_total{cause="gathering"}`에 세고 스크레이프마다 로그 한 줄을 남깁니다. 스크레이프는 성공하므로 `up`은 1입니다. 알림은 이 카운터에 겁니다.

## 메트릭

| 이름 | 종류 | 라벨 | 뜻 |
|---|---|---|---|
| `kubeast_http_requests_total` | counter | `service`, `method`, `route`, `code` | 처리한 HTTP 요청 수. `route`에는 실제 경로가 아니라 라우터의 **패턴**(`/api/v1/namespaces/{namespace}/pods/{name}`)이 들어가므로 카디널리티가 고정됩니다. `/metrics`와 확인(probe) 경로는 세지 않습니다: `/health`·`/`·`/livez`·`/readyz`와 ai-service의 `/api/v1/ai/health`입니다. kubelet이 몇 초마다 묻는 경로라, 세면 `KubeastHighErrorRate`·`KubeastSlowRequests`의 분모를 채웁니다. `code`는 서비스가 쓴 상태 코드이며, Go 서비스(auth, k8s, session, tool-server)에 예외가 하나 있습니다. 클라이언트가 이미 떠났고 요청이 시작된 지 5초가 안 됐을 때 쓴 500은 `499`로 셉니다. 게이트웨이 액세스 로그가 이때 적는 코드이며, 클라이언트가 떠나서 그 읽기도 함께 끊긴 것입니다(화면을 닫거나 새로 고침, 채팅을 멈춰 도구 호출도 함께 끝남, 게이트웨이 파드 종료). 499를 답으로 보내지는 않습니다. 그 5초 안에 사람이 새로 고치는 사이에 난 진짜 실패는 이것들과 구분할 수 없어 역시 `499`입니다. 기다리다 그만둔 클라이언트도 서비스에는 똑같이 보이므로(콘솔은 10초 이상, 게이트웨이는 60초 이상 기다린 뒤에 그만둡니다) 시작한 지 5초가 지나 쓴 500은 `500`으로 남고, 클라이언트가 있을 때 쓴 500도 그대로입니다. 다른 상태 코드는 모두 그대로 셉니다 |
| `kubeast_http_request_duration_seconds` | histogram | 같음 | 요청 처리 시간(기본 버킷). ai-service의 스트리밍 응답은 헤더를 보낼 때까지의 시간입니다 |
| `kubeast_http_requests_in_flight` | gauge | `service` | 처리 중인 요청 수 |
| `kubeast_ai_model_requests_total` | counter | `service`, `outcome` | 기동 뒤 ai-service가 모델 제공자에 보낸 요청 수(채팅, 떠 있는 도우미, 알림 조사, 대화 요약, 연결 시험). `outcome`은 제공자가 답했으면 `ok`(나중에 끊긴 스트림도 `ok`), 아니면 받은 거절의 종류 `credit`, `rate`, `auth`, `unavailable`, `address`(Kubeast가 모델 주소를 거절해 보내지 않음), `other`입니다. 자리를 받지 못한 Claude Code 실행은 아무것도 보내지 않았으므로 세지 않습니다(`kubeast_claude_code_busy_total`). 제공자 · 모델 라벨은 없습니다 |
| `kubeast_ai_investigations_total` | counter | `service`, `outcome` | 기동 뒤 이 ai-service가 끝낸 알림 조사 수: `done`, `failed`(실패한 실행, 그리고 멈추는 서버에 두 번 끊겼거나 시간 한도를 넘긴 것), `skipped`(웹훅이 건너뜀으로 저장했거나 작업자가 꺼낼 때 건너뜀 — 상한, 하루 예산, 제공자 멈춤) |
| `kubeast_ai_tool_calls_total` | counter | `service`, `tool`, `outcome` | 기동 뒤 채팅, 떠 있는 채팅, 알림 조사가 부른 도구 수. `ai.tool.call` 행 하나에 하나씩 셉니다(행을 저장했든 못 했든). `tool`은 도구 이름이고, Kubeast에 없는 이름이면 `other`입니다. `outcome`은 `ok`(도구가 답함 — `not_found`와 승인을 기다리는 쓰기도 여기), `error`(도구가 오류로 답했거나 답하지 못함), `refused`(금지, 허용 안 됨, 감사 로그를 쓸 수 없음, 속도 제한, 바쁜 로그 저장소, 또는 알림 조사가 부를 수 없는 도구), `repeated`(`ai.refuseRepeatedReads`가 막음 — 아무것도 돌지 않음)입니다. 바깥 에이전트의 MCP 호출은 세지 않습니다. 첫 호출 전에는 시계열이 없습니다 |
| `kubeast_alert_engine_leader` | gauge 0/1 | `service` | 평가를 맡은 엔진 파드에서 1(`alerting.mode: c`, `k8s-service-alert-engine`). 아래 줄들은 그 파드에서 움직입니다 |
| `kubeast_alert_engine_last_eval_timestamp_seconds` | gauge | `service` | 리더에서 Watchdog의 네 조건이 모두 참이던 마지막 시각(1970년부터의 초). 평가하지 않는 파드는 0 |
| `kubeast_alert_engine_rules` | gauge | `service` | 리더가 갖고 있는 규칙 수 |
| `kubeast_alert_engine_instances` | gauge | `service`, `state` | 상태별 알림 인스턴스 수 |
| `kubeast_alert_engine_evaluations_total` | counter | `service`, `result` | 규칙 평가 수: `ok`, `nodata`, `error` |
| `kubeast_alert_engine_evaluations_missed_total` | counter | `service`, `store` | 앞 평가가 끝나지 않아 지나갔거나 결과를 쓰지 못한 규칙의 차례 수. `store`는 지표 저장소 주소 |
| `kubeast_alert_engine_query_duration_seconds` | histogram | `service` | 규칙 하나가 지표 저장소에 질의한 시간 |
| `kubeast_alert_engine_store_breaker_open` | gauge 0/1 | `service`, `store` | 지표 저장소가 답하지 못해 규칙 질의를 멈춰 둔 동안 1 |
| `kubeast_alert_engine_notifications_total` | counter | `service`, `kind` | 보낸 알림. 받는 곳 종류별 (`kind`에는 알림 받은편지함 `inbox`도 있음) |
| `kubeast_alert_engine_notifications_failed_total` | counter | `service`, `kind` | 실패한 발송. 기다렸다가 다시 보냅니다 |
| `kubeast_alert_engine_condition` | gauge 0/1 | `service`, `name` | 리더에서 본 Watchdog 조건: `scheduler`, `evaluations`, `grouper`, `database` |
| `kubeast_alert_engine_watchdog_last_sent_timestamp_seconds` | gauge | `service` | Watchdog을 마지막으로 보낸 시각. 보내기 전은 0 |
| `kubeast_audit_store_up` | gauge 0/1 | `service` | 이 값은 감사 저장소의 ping 결과입니다. k8s-service의 `audit.Guarded.Status`는 수집할 때마다 캐시나 시험 쓰기 없이 최대 500 ms 동안 별도로 ping합니다. `Ready`와는 측정 대상이 다릅니다. 쓰기에 실패했거나 저장소 복구 후 준비 확인을 아직 통과하지 못했다면 1이어도 쓰기를 거절할 수 있습니다. 쓰기 실패는 `kubeast_audit_write_failures_total`로 집계합니다. 0은 ping이 500 ms 안에 성공하지 않았다는 뜻입니다. 쓰기, Secret 열람, exec, AI 쓰기 도구 요청을 503으로 거절할지는 서비스별 준비 확인으로 결정합니다. Go에서는 ping과 시험 쓰기에 각각 최대 2초를 줍니다. ai-service는 한 번에 하나씩 확인하며 시작 후 2초 안에 응답합니다. 2초가 지나면 요청을 거절하고 확인 작업은 백그라운드에서 정리합니다 · 정리 중에는 새 요청도 즉시 거절합니다. 마감 후 30초가 지나도 정리가 끝나지 않으면 기존 확인 작업을 분리하고 새 확인을 시작할 수 있습니다. 동시에 분리할 수 있는 작업은 최대 2개입니다 |
| `kubeast_audit_write_failures_total` | counter | `service` | 서비스 시작 이후 감사 로그에 저장하지 못한 기록 수 |
| `kubeast_ws_subscriptions` | gauge | `service` | k8s-service에서 현재 유지하는 watch 수입니다. `multicluster.wsMaxSubscriptions` 한도에 포함되는 실시간 목록의 WebSocket 구독과 Helm 릴리스 스트림의 Secret watch를 셉니다. 터미널·실시간 로그 수는 watch 대기·시작 자리 지표 다음의 두 항목에서 확인하세요 |
| `kubeast_ws_watch_place_wait_seconds` | histogram | `service`, `places` | k8s-service의 watch가 시작하기 전에 자기 자리 하나를 기다린 시간, 클러스터를 모두 더한 값(버킷 1 ms~60 s, 자리가 비어 있으면 몇 마이크로초). `places`는 `start`(그 클러스터의 watch 시작 자리, `multicluster.wsWatchStartConcurrency` — Helm 릴리스 스트림의 Secret watch도 씀) 또는 `opening`(버전 없이 여는 watch가 처음 받는 객체를 위한 서버의 자리, `multicluster.wsWatchOpeningConcurrency`)입니다. 기다리다 그만둔 watch도 기다린 시간만큼 셉니다 |
| `kubeast_ws_watches_waiting_for_place` | gauge | `service`, `places` | 현재 시작 자리를 기다리는 watch 수입니다. 대기가 10초를 넘으면 화면에 알리고 대기 중인 목록의 변경 사항은 추적하지 않습니다 |
| `kubeast_ws_watch_memory_waits_total` | counter | `service` | 메모리 부족으로 k8s-service가 시작을 보류한 새 watch 수입니다. 보유 메모리가 수집기 한도의 80 %를 넘으면 `limit_scope`가 `memory`인 제한 프레임을 보내고 화면은 잠시 뒤 다시 요청합니다. 최대 10초에 한 번씩 보류한 요청 수와 보유 메모리를 로그에 남깁니다 |
| `kubeast_ws_watch_openings_in_use` | gauge | `service` | 버전을 지정하지 않은 watch가 초기 객체를 받을 때 사용하는 동시 실행 자리 수입니다. 수집 시점에 측정하며 `multicluster.wsWatchOpeningConcurrency`의 한도는 모든 클러스터를 합쳐 8개입니다. watch는 시작 전에 자리를 확보하고 초기 객체를 모두 받으면 반환합니다(API 서버 응답 후 최대 2초). 서버 전체 자리가 찼거나 대상 클러스터가 자체 한도에 도달하면 새 목록은 대기합니다. 클러스터별 한도는 1부터 시작합니다. API 서버가 시작 요청에 제때 응답할 때마다 1씩 늘리고 늦으면 절반으로 줄입니다. 다른 클러스터가 대기 중이면 전체 자리의 절반까지만 사용할 수 있어 빈 자리가 있어도 대기할 수 있습니다 |
| `kubeast_ws_shared_hubs` | gauge | `service`, `resource`, `scope` | 현재 k8s-service 인스턴스가 유지하는 공유 watch 수입니다(`features.sharedWatch`, 기본 꺼짐). 같은 리소스의 목록이 watch를 공유하면 클러스터마다 하나로 셉니다. 특정 네임스페이스만 감시하는 경우에는 클러스터 · 네임스페이스마다 하나입니다. `scope`는 클러스터 전체를 볼 때 `cluster`, 한 네임스페이스만 볼 때 `namespace`입니다. Node, `clusterScoped` 종류, 모든 네임스페이스를 보는 목록은 클러스터 전체 범위에 해당합니다. 네임스페이스 이름은 레이블에 넣지 않습니다. `nodes`와 각 `clusterScoped` 종류에는 `cluster` 시계열만 있고 각 `namespaced` 종류에는 두 범위의 시계열이 모두 있습니다. 공유를 끄면 값은 0입니다. |
| `kubeast_ws_shared_subscribers` | gauge | `service`, `resource`, `scope` | 공유 watch를 구독하는 실시간 목록 수입니다. 리소스 · watch 범위별로 집계하며 `kubeast_ws_subscriptions`에 포함됩니다 |
| `kubeast_ws_shared_upstream_events_total` | counter | `service`, `resource` | 공유 watch가 수신한 이벤트는 구독 목록 수와 관계없이 한 번만 집계합니다. 독립된 watch를 사용하면 클러스터에서 직접 받고 Node와 Namespace는 개요 informer에서 받습니다. 공유를 끄면 각 목록이 자체 watch에서 같은 이벤트를 한 번씩 받습니다 |
| `kubeast_ws_shared_misrouted_total` | counter | `service`, `resource` | 네임스페이스 단위 공유 watch가 다른 네임스페이스의 객체나 네임스페이스가 없는 객체를 받아 폐기한 횟수입니다. API 서버는 해당 네임스페이스의 객체만 보내므로 값이 0보다 크면 원인을 확인하세요 |
| `kubeast_ws_shared_checks_total` | counter | `service`, `result` | 공유 목록에 연결할 때와 확인 결과의 유효 기간인 1분이 끝나기 전에 사용자 신원으로 list와 watch 권한을 모두 확인합니다. 결과는 `allowed`, `refused`, `failed`입니다. 실패율이 몇 퍼센트를 넘으면 권한 확인 요청의 `multicluster.reviewQPS`를 확인하세요 |
| `kubeast_ws_shared_handovers_total` | counter | `service`, `reason`, `from` | 사용자 신원으로 실행하는 개별 watch로 전환한 공유 목록 수입니다. `reason`은 `refused`, `check_failed`, `behind`, `switch_off`, `upstream_stopped`, `panic` 중 하나입니다. `from`은 마지막으로 수신한 이벤트부터 이어 가면 `version`, 버전 없이 다시 열고 RESYNC를 보내면 `no_version`입니다 |
| `kubeast_ws_shared_resyncs_total` | counter | `service`, `reason` | 공유 목록을 다시 읽도록 RESYNC를 보낸 횟수를 사유별로 집계합니다. `join`은 공유 목록에 연결한 경우, `behind`는 소켓에 여유 공간이 없는 경우, `answer_gap`은 사용자의 권한 확인 결과가 만료된 뒤 다시 허용된 경우입니다. `expired`는 공유 watch를 이전 버전에서 재개할 수 없어 클러스터의 현재 버전에서 다시 시작한 경우입니다. 이때는 목록 재조회를 3초에 걸쳐 분산합니다. |
| `kubeast_ws_shared_withheld_total` | counter | `service`, `reason` | 목록에 전달하지 않은 공유 이벤트 수를 사유별로 집계합니다. 사용자 권한 확인 결과가 만료되면 `no_answer`, 소켓에 여유 공간이 없으면 `behind`입니다. 모든 네임스페이스를 보는 목록에서 보호 규칙이 이벤트가 속한 네임스페이스에 대한 사용자의 읽기 권한을 거부하면 `protected`로 집계합니다. 현재 규칙에서는 조회를 거부하지 않습니다. |
| `kubeast_ws_shared_sent_total` | counter | `service`, `resource` | 목록에 보낼 소켓 대기열에 추가한 공유 이벤트 수 |
| `kubeast_ws_shared_rows_dropped_total` | counter | `service` | 공유 watch에서 목록 연결이 끝날 때 감사 기록을 저장할 대기열이 가득 차서 누락한 건수입니다. 인스턴스별 대기열 하나를 모든 공유 watch가 함께 쓰며 용량은 쓰기 중인 기록을 포함해 2 048개입니다. 누락할 때마다 로그에 남깁니다. 0보다 크면 감사 저장 속도가 연결 종료 속도를 따라가지 못한 것입니다 |
| `kubeast_shared_list_reads_total` | counter | `service`, `result`, `reason` | `features.sharedWatch.listReads`를 켰을 때 목록 화면에서 보낸 조회 수입니다(끄면 0). `result`는 해당 요청이 kubeast:cache 조회를 시작해 응답을 받으면 `ran`, 다른 요청이 시작한 조회에 합류하면 `joined`, 기능을 껐을 때처럼 사용자 신원으로 읽으면 `person_path`입니다. `person_path`의 `reason`은 그 목록을 읽는 다른 사람이 없음(`alone`), 스위치가 지금 그 종류의 공유를 끔(`off`), 셀렉터나 cluster · force_refresh 밖의 매개변수(`query`), 네임스페이스 한정 계정의 모든 네임스페이스 · 네임스페이스 없는 종류 목록(`scope`), 해당 범위의 list 권한이 거절됨(`refused`), 권한 확인 응답을 받지 못함(`unsure`), `protected`, 기록되는 AI 도구 호출(`recorded`), `person`, 요청이 사람으로 나가지 않음(`identity`), 읽기 한 번이 200으로 답하지 않아 기다린 사람마다 자기 신원으로 다시 읽음(`failed`) 중 하나입니다. `ran` · `joined`의 `reason`은 비어 있습니다. 클러스터 · 네임스페이스 · 종류 · 사용자는 어느 레이블에도 포함되지 않습니다 |
| `kubeast_shared_first_rows_total` | counter | `service`, `result`, `reason` | `features.sharedWatch.firstRows`를 켠 동안 첫 행을 물은 실시간 목록의 첫 행입니다. 끄면 모든 계열이 0으로 있습니다. `result`는 `ROWS` · `ROWS_END`가 가서 화면이 목록을 읽지 않았으면 `sent`, `ROWS_NONE`이 가서 화면이 목록을 직접 읽었으면 `none`, 그 차례에 아무것도 안 갔으면 `dropped`입니다. `none`의 `reason`은 목록이 공유 watch에 없음(`nohub`), 그 종류 · 범위를 읽는 공유 목록 읽기가 없음(`noroute`: pods, events, namespaces, nodes), 스위치가 지금 끔(`off`), 그 사람의 Kubeast 권한이 목록 전체에 닿지 않음(`scope`), `identity`, `person`, `recorded`, `protected`, `refused`, `unsure`(`kubeast_shared_list_reads_total`과 같음), 읽기 한 번이 15초 안에 200으로 목록을 주지 않음(`failed`), 대조 모드(`check`), 목록이 2 MiB보다 길어 화면이 기다리는 동안 느린 회선으로 다 오지 못함(`big`) 중 하나입니다. `dropped`의 `reason`은 목록이나 소켓이 감(`gone`), 뒤 RESYNC가 새 차례를 엶(`stale`), 보내기 전에 그 사람의 답이 끝나 다시 물음(`held` · `until`), 소켓에 자리가 없어 RESYNC를 빚짐(`behind`) 중 하나입니다. `sent`의 `reason`은 비어 있습니다. 클러스터 · 네임스페이스 · 종류 · 사용자는 어느 딱지에도 없습니다 |
| `kubeast_shared_first_rows_check_total` | counter | `service`, `result` | `features.sharedWatch.firstRowsCheck` 또는 끄기 목록의 `checkFirstRows`로 보내기 전에 그 사람 자기 읽기와 견준 첫 행입니다. 아니면 모든 계열이 0으로 있습니다. `result`는 `same`(보냄), `differ`(안 보냄, 로그 한 줄), `skipped`(두 읽기 사이에 목록이 바뀌어 안 보냄) 중 하나입니다. `differ`가 하나라도 있으면 살펴보세요: kubeast:cache 읽기에 그 사람 자기 읽기에 없는 것이 있었다는 뜻입니다 |
| `kubeast_ws_shared_switch_reads_total` | counter | `service`, `result` | 공유를 끈 목록을 읽은 횟수를 결과별로 집계합니다. 5초 ±1/5마다, 그리고 변경 알림을 받을 때마다 읽습니다. 성공하면 `ok`로 집계하고, `failed`나 `bad_doc`이면 이전에 읽은 목록을 계속 사용합니다. |
| `kubeast_ws_shared_moves_total` | counter | `service`, `result` | 개별 watch로 시작한 목록이 나중에 공유 watch로 전환을 시도한 결과입니다. 재시작 직후나 클러스터를 막 등록해 노드 · 네임스페이스 informer가 동기화되지 않았거나 `kubeast:cache`에 해당 종류의 watch 권한이 없으면 목록은 개별 watch로 시작합니다. 이후 공유 watch가 준비되어 구독에 성공하면 `joined`, 권한 거부나 감사 저장소 문제로 허브에 연결하지 못하면 `kept`로 집계합니다. `kept`인 목록은 개별 watch를 멈춘 지점부터 이어 갑니다. |
| `kubeast_ws_shared_switch_version` | gauge | `service` | 현재 인스턴스가 사용하는 공유 비활성화 목록의 버전입니다. 처음 읽기 전이나 공유 기능을 끄면 -1, 목록을 쓴 적이 없으면 0입니다. 인스턴스 간 차이가 30초 넘게 지속되면 변경 사항을 모두 읽지 못한 상태입니다 |
| `kubeast_terminals_open` | gauge | `service` | k8s-service에 열려 있는 터미널(Pod exec, 노드 셸) 수 |
| `kubeast_followed_logs_open` | gauge | `service` | k8s-service에 열려 있는 실시간 로그(컨테이너 출력, 로그 파일) 수 |
| `kubeast_stream_server_cap_refusals_total` | counter | `service`, `kind` | k8s-service가 시작한 뒤 서버 전체 한도(`multicluster.maxStreamsPerServer`)에 도달해 거절한 터미널(`kind="terminal"`)과 실시간 로그(`followed_log`) 수입니다. 한도는 위 두 지표의 합에 적용되며 모든 계정이 공유합니다. 거절할 때마다 감사 로그에 실패를 기록합니다. 계정별 한도에 따른 거절은 다음 지표로 집계합니다 |
| `kubeast_stream_cap_refusals_total` | counter | `service`, `kind` | k8s-service가 시작한 뒤 계정별 한도(`multicluster.maxTerminalsPerAccount`, `maxFollowedLogsPerAccount`)에 도달해 거절한 터미널(`kind="terminal"`)과 실시간 로그(`followed_log`) 수입니다. 거절할 때마다 감사 로그에 실패를 기록합니다. 실시간 로그 요청은 거절해도 상태 코드가 200이므로 요청 지표만으로는 구분할 수 없습니다 |
| `kubeast_store_read_refusals_total` | counter | `service` | 쿼리 풀이 아닌 k8s-service에만 있습니다. 로그·트레이스·프로파일·메트릭 저장소 읽기 가운데, 10초 안에 답을 담을 자리가 나지 않아 시작한 뒤 거절한 수입니다(503과 `Retry-After`, [아키텍처](architecture.md)) |
| `kubeast_query_pool_refusals_total` | counter | `service`, `reason` | 대시보드 질의 풀(k8s-service-query, `modules.dashboards.queryPool`)에만 있습니다. 시작한 뒤 거절한 Prometheus 읽기 수입니다. `reason`은 한 사람이 그 파드에서 1분에 `perPersonPerMinute`를 넘었을 때 `per_person`(429와 `Retry-After`), Prometheus도 거절하는 11,000단계 넘는 범위일 때 `points`(400), 순간·범위 읽기가 답을 담을 자리를 10초 동안 기다렸을 때 `busy`(503과 `Retry-After`)입니다. 진행 중인 읽기는 모두 합쳐 파드 Go 메모리 한도의 절반까지, 한 사람은 그 절반까지 잡습니다. HTTP 계열은 k8s-service와 같은 라우트로 나오고 파드로 구분합니다 |
| `kubeast_query_pool_series_cut_total` | counter | `service` | 시작한 뒤 질의 풀이 200개 계열에서 자른 답의 수입니다. 그런 답은 라벨 순서로 앞 200개를 두고 뺀 수를 `more`로 알립니다 |
| `kubeast_query_pool_cache_events_total` | counter | `service`, `cache`, `kind`, `event` | 대시보드 질의 풀에만 있습니다. 시작한 뒤 30초 질의 캐시가 한 일입니다. `event`는 `hit`(캐시에서 답함), `miss`(그 호출자를 위해 저장소를 읽음), `join`(같은 질의를 읽는 다른 호출자를 기다림), `store`(답을 보관함)입니다. `cache`는 `answers` 또는 `cut`이고, `kind`는 저장소 종류로 `proxy`(API 서버를 거쳐 읽는 Service), `external`(주소), `unknown`입니다. 사람·클러스터·질의별로 나누지 않습니다 |
| `kubeast_query_pool_cache_bytes` | gauge | `service`, `cache` | 질의 캐시가 마지막으로 답을 보관한 때 가진 바이트 수입니다. 답이 만료돼도 줄지 않고, 다음 보관이나 캐시를 비울 때 바뀝니다 |
| `kubeast_query_pool_cache_entries` | gauge | `service`, `cache` | 질의 캐시가 마지막으로 답을 보관한 때 가진 답의 수입니다. `kubeast_query_pool_cache_bytes`와 같은 한계가 있습니다 |
| `kubeast_query_origin_reads_total` | counter | `service`, `screen`, `panel_kind`, `caller` | 대시보드 질의 풀과, k8s-service의 API 경로(역할 `all`·`api`)에서 AI의 읽기만(호출자 `ai`, `other`/`none`) 있습니다. 시작한 뒤 받은 Prometheus·로그·트레이스 읽기 수를 읽기를 만든 화면(`dashboard`, `explore`, `editor`, `other`), 패널 종류, 호출자(`human`, `ai`)로 나눕니다. 콘솔은 `X-Kubeast-Query-Origin: <화면>/<종류>`를 보내고 대시보드 빌더의 검사와 AI의 도구 읽기는 `ai`를 보냅니다. 정해 둔 목록 밖의 값은 `other`로 셉니다. Prometheus 읽기는 풀의 분당 한도를 지난 뒤에 세므로 거절된 읽기는 세지 않고, 로그·트레이스 읽기는 경로에 닿을 때 세므로 핸들러가 분당 한도로 거절한 읽기도 셉니다. 사람·클러스터·질의 라벨은 없습니다 |
| `kubeast_query_pool_log_reads_folded_total` | counter | `service` | `logAuditWindowMinutes`가 0보다 큰 질의 풀에만 있습니다. 시작한 뒤, 같은 창에서 같은 사람의 같은 읽기가 먼저 쓴 감사 행이 대신하는 로그 읽기 수입니다(`audit-log-plan.md` §5-2). 창의 요약 행이 이 수를 셉니다(`after.folded`). 그 읽기의 다음 행이 먼저 오면 그 행이 셉니다 |
| `kubeast_query_pool_log_fold_summaries_total` | counter | `service`, `outcome`(`written`, `failed`) | `logAuditWindowMinutes`가 0보다 큰 질의 풀에만 있습니다. 시작한 뒤, 창이 끝날 때나 서버가 멈출 때 쓴 묶인 로그 읽기의 요약 행 수입니다. `failed`는 감사 저장소가 받지 않은 행이고, 그 수는 어느 행에도 남지 않습니다 |
| `kubeast_k8s_client_rate_wait_seconds` | histogram | `service`, `limiter`, `passed_over` | k8s-service가 클러스터 API 서버로 보내는 요청이 보내기 전에 클라이언트 속도를 기다린 시간입니다. 바로 나간 요청은 0이고, 클러스터를 모두 더한 값입니다(버킷 1 ms~60 s). `limiter`는 `user`(클라이언트 속도, `multicluster.clientQPS`·`clientBurst`), `review`(접근 확인 전용 속도, `multicluster.reviewQPS`를 정했을 때만) 또는 `cache`(k8s-service가 모두의 몫으로 한 번 `kubeast:cache`로 읽는 것 — 개요 informer의 목록, 노드의 파드, 객체의 이벤트, 클러스터가 metrics.k8s.io를 제공하는지 읽기(`GET /apis/metrics.k8s.io`). client-go는 watch에는 토큰을 쓰지 않음 — 가 같은 `clientQPS`·`clientBurst`의 client-go 토큰 통에서 기다린 시간)입니다. `passed_over`는 다시 묻는 접근 확인이 나중에 온 요청을 먼저 보낸 경우 `true`이며, 그렇게 양보하는 시간은 최대 10초입니다. 다만 그 확인보다 먼저 온 처음 묻는 요청이 아직 기다리고 있으면, 10초가 지난 뒤에도 Timeline의 첫 접근 확인이 먼저 나갈 수 있습니다. Applications 화면의 요청이 다른 화면의 요청 뒤에서 기다린 경우에도 `true`입니다. 큰 Resource Graph의 요청은 Applications 화면이 그 클러스터에 최근 1분 평균 초당 10개 넘게 보내는 동안(5개 아래가 될 때까지)에만 뒤에서 기다립니다(다른 화면이 속도를 계속 다 써도 토큰 50개 중 1개는 이 요청에 갑니다). `cache`에는 이 계열이 없습니다. 기다리다 그만둔 요청도 기다린 시간만큼 셉니다. dynamic 클라이언트(커스텀 리소스, apply)는 client-go의 자체 속도를 쓰므로 세지 않습니다 |
| `kubeast_k8s_client_rate_waits_total` | counter | `service`, `limiter` | 클라이언트 속도 제한 때문에 한 번이라도 대기한 클러스터 요청 수입니다. 대기 후 실행하지 못한 요청도 포함합니다 |
| `kubeast_k8s_read_place_wait_seconds` | histogram | `service`, `places` | 클러스터 읽기가 같은 종류 읽기 자리 하나를 기다린 시간입니다. 클러스터를 모두 더한 값입니다(버킷 1 ms~60 s, 자리가 비어 있으면 몇 마이크로초). `places`는 `node_pods`(클러스터마다 노드의 파드 읽기 자리 16개, 모두의 몫이든 호출자로든 — Cluster View 노드 상자, 노드 서랍), `event_list`(클러스터마다 `EVENT_LIST_CONCURRENCY`, 4: 서랍이 읽는 객체 이벤트) 또는 `big_read`(`multicluster.bigReadConcurrency`, 2, k8s-service마다 모든 클러스터를 합쳐, 등록된 클러스터가 둘 이상이면 한 클러스터는 절반까지: 파드, ReplicaSet, ControllerRevision을 여러 쪽 읽는 읽기 — 타임라인의 롤아웃, 이슈, Resource Graph, Namespace 서랍 — 가 둘째 쪽 전에 받으므로 한 쪽 읽기는 세지 않음. 사람 이름으로 읽는 앱 화면의 목록은 자리를 5초 쥔 뒤, 큰 Resource Graph는 다른 화면 뒤에 서는 동안(`passed_over` 설명)에만 5초 쥔 뒤 내놓고 다시 받으며, 줄을 서서 기다려 다시 받을 때만 셈)입니다. 기다리다 그만둔 읽기도 기다린 시간만큼 셉니다 |
| `kubeast_k8s_timeline_follow_state` | gauge | `service`, `cluster`, `kind` | Timeline이 한 번 읽고 watch로 이어 받는 목록(`multicluster.timelineFollow`)의 상태입니다. 처음 읽는 중이면 1, 이어 받는 중이면 2, watch가 끊겼으면 3입니다. `kind`는 `events`, `deployments`, `replicasets`, `controllerrevisions`입니다 |
| `kubeast_k8s_timeline_follow_rows` | gauge | `service`, `cluster`, `kind` | 이어 받는 목록이 들고 있는 행 수입니다 |
| `kubeast_k8s_timeline_follow_bytes` | gauge | `service`, `cluster`, `kind` | 이어 받는 목록이 들고 있는 대략의 바이트입니다 |
| `kubeast_k8s_timeline_follow_ends_total` | counter | `service`, `cluster`, `kind`, `why` | 끝난 이어 받기 수를 이유별로 셉니다. `why`는 `idle`, `small`, `too_large`, `expired`, `refused`, `failed`, `closed`입니다 |
| `kubeast_k8s_access_reviews_total` | counter | `service`, `asked_as` | 화면에서 list·get 권한을 확인하려고 k8s-service가 보낸 SelfSubjectAccessReview 수입니다. 결과를 1분간 보관하며 모든 클러스터의 요청 수를 합산합니다. `asked_as`는 개인별 확인이면 `person`, 같은 그룹 구성을 가진 사용자들이 하나의 확인 결과를 공유하면 `groups`입니다(`auth.impersonation.sharedReadChecks`, [클러스터 요구 사항](cluster-requirements.md) §1). can-i, 로그 검색, 흐름, Top talkers는 사용자의 신원으로 별도 요청하므로 집계에서 제외합니다 |
| `kubeast_k8s_access_answers_dropped_total` | counter | `service`, `reason` | 보관 시간(1분)이 끝나기 전에 k8s-service가 지운 권한 확인 답의 수입니다. `reason`은 `binding`(RoleBinding·ClusterRoleBinding이 사용자나 그룹을 더는 가리키지 않아 그 바인딩의 네임스페이스(ClusterRoleBinding이면 클러스터)에 있는 그 사람의 허락 답을 롤이 지금 무엇을 담았든 모두 지움, 또는 새로 가리키기 시작해 거절 답을 지움), `role`(롤이 규칙을 잃어 그 바인딩의 사람들 중 그 규칙이 덮는 답을 지움, 또는 규칙을 얻어 거절 답을 지움), `sync`(RBAC watch가 따라잡음), `refused`(비교 모드나 공유 목록 읽기에서 사용자 본인 읽기가 403), `broad`(허락 답 지움 하나 또는 거절 답 지움 하나가 답 2 000개를 넘게 지움, 지움마다 따로 세므로 허락 1 500개와 거절 1 500개이면 세지 않으며 `binding`·`role` 수에도 함께 들어감)입니다. 계열은 일어난 이유에만 생기고 `auth.impersonation`이 꺼져 있으면 없습니다. |
| `kubeast_grant_watch_up` | gauge | `service`, `cluster` | 클러스터의 RBAC watch가 따라잡은 동안 1, 시작 중이거나 `kubeast:cache`가 RBAC를 읽을 수 없는 동안 0입니다(그동안 보관한 답은 시간으로 끝남, 최대 1분). 클러스터의 계열은 그 클러스터에 대한 첫 권한 확인 답을 보관할 때부터 watch가 쓰이지 않아 멈출 때(10분)나 클러스터 클라이언트가 닫힐 때까지 있습니다. 몇 초 넘게 0인 계열은 RoleBinding, ClusterRoleBinding, Role, ClusterRole 읽기를 담은 `kubeast:cluster-reader`가 없는 클러스터입니다([클러스터 요구 사항](cluster-requirements.md) §1). |
| `kubeast_k8s_cluster_breakers_open` | gauge | `service` | 차단기가 열린 클러스터 수입니다. 차단기가 열리면 해당 클러스터로 보내는 요청에 즉시 503을 반환하고 `multicluster.breakerOpenSec` 간격으로 요청 하나만 보내 상태를 확인합니다. `multicluster.breakerConsecutiveFails`를 0으로 설정해 차단기를 끄면 항상 0입니다. 레플리카마다 독립적으로 집계합니다 |
| `kubeast_k8s_cluster_breaker_opens_total` | counter | `service`, `by` | 기동 뒤 클러스터 차단기가 열린 횟수, 클러스터를 합친 값. `by`는 `requests`(`breakerConsecutiveFails`개 요청이 연달아 클러스터에 닿지 못함) 또는 `health_check`(`multicluster.healthcheckIntervalSec`마다 하는 확인이 실패함: 클러스터에 닿지 못했거나, 보낸 호출에 5초 안에 답이 없거나, API 서버 앞에서 온 오류 상태, 곧 `Audit-ID` 없는 오류 상태를 받았거나, 자격 플러그인 오류처럼 호출 전에 난 Kubeast 자신의 오류로 끝남. API 서버 자신의 오류 상태는 5xx라도 차단기를 닫음)입니다. 이미 열린 차단기는 다시 세지 않습니다 |
| `kubeast_k8s_cluster_breaker_refusals_total` | counter | `service` | 서비스 시작 이후 열린 차단기가 즉시 503 "currently unreachable"를 반환한 요청 수 |
| `kubeast_k8s_node_drains_running` | gauge | `service` | 이 레플리카가 지금 돌리는 노드 드레인 수(자기가 주인인 `node_drains` 행) |
| `kubeast_k8s_node_drains_holding` | gauge 0/1 | `service` | 드레인을 실행하는 레플리카가 데이터베이스에 15초 동안 생존 신호를 저장하지 못해 퇴거 작업을 일시 중지하면 1입니다. 생존 신호를 다시 저장하면 작업을 재개합니다. 대기 중에 다른 레플리카가 중단으로 표시했다면 작업을 종료합니다 |
| `kubeast_k8s_node_drains_ended_total` | counter | `service`, `status` | 기동 뒤 이 레플리카가 끝을 적은 노드 드레인 수(끝 `k8s.node.drain` 행), `status`별: `success`, `error`, `interrupted`(자기가 내려갈 때의 자기 드레인과, 낡은 행으로 찾은 사라진 서버의 드레인) |
| `kubeast_redis_refusals_total` | counter | `service`, `command` | 기동 뒤 k8s-service가 보낸 Redis 명령 가운데 Redis가 그 사용자의 ACL로 거절한 수(`NOPERM`, `redis.acl`), 명령별. 캐시는 이 거절을 없는 항목으로 읽고 클러스터에 물으므로 화면은 캐시 없이 돌고 다른 데에는 드러나지 않습니다. 로그에는 10초에 한 번까지 그 명령을 적습니다. go-redis가 연결할 때 스스로 보내는 `CLIENT`는 세지 않습니다([Redis 사용자](configuration.md#redis-사용자)) |
| `kubeast_shared_writes_without_place_total` | counter | `service` | 256 KiB를 넘는 노드 목록 · 노드 카드 · Pods 화면 · 노드 지도 응답과 묶음 조회 응답을 대상으로 합니다. 쓰기 자리 16개 중 하나를 기다린 누적 시간이 1초에 도달해 남은 본문을 자리 없이 전송한 횟수를 서비스 시작 시점부터 셉니다([아키텍처](architecture.md)). 1초 안에 처리할 수 있는 양보다 요청이 많이 몰리거나 느린 클라이언트의 누적 대기가 1초에 이르면 증가합니다. 부하가 적은데도 값이 오르면 자리를 점유한 채 응답을 읽지 않는 클라이언트가 있다는 뜻입니다 |
| `kubeast_shared_write_place_wait_seconds` | histogram | `service`, `places` | k8s-service가 응답 본문을 전송할 때 쓰기 자리 16개 중 하나를 확보하기까지 걸린 시간입니다(버킷 1 ms~60 s, 빈 자리가 있으면 몇 마이크로초). `places` 값은 `big_write`입니다. 첫 조각을 전송하기 전에 자리를 확보하고, 전송에 100 ms 넘게 걸린 조각은 자리를 반환한 뒤 다음 조각에서 다시 확보합니다. 따라서 느린 클라이언트의 응답은 여러 번 집계할 수 있습니다. 본문 전체의 대기 한도는 1초입니다. 한도에 닿으면 남은 본문을 자리 없이 쓰며 대기는 1초까지만 기록합니다. 한 번의 관측값은 1초를 넘지 않습니다(`le="1"` 버킷). 요청이 중단된 경우에도 실제 대기 시간은 포함합니다 |
| `kubeast_anomaly_checks_total` | counter | `service`, `check`, `outcome` | 기동 뒤 k8s-service의 네임스페이스 순위 매기기(`features.anomalyRank`: AI 도구 `anomaly_rank`와 `narrowFirst`를 켠 알림 조사의 0번째 걸음)가 돌린 검사 수. 순위 매기기 한 번에 `check` 열한 개를 하나씩 셉니다. `outcome`은 `anomalous`(무언가를 찾음), `normal`, `not_run`(까닭은 답의 `not_run`에 있음 — 예: Prometheus · 로그 · 트레이스 저장소 없음, 저장소 질의를 다 씀, 읽기가 실패하거나 거절됨)입니다. 조금 전 같은 질문의 답을 그대로 준 것(`cacheSeconds`)은 아무것도 돌리지 않았으므로 세지 않습니다. 스위치가 꺼져 있으면 시계열이 없습니다 |
| `kubeast_audit_sink_pending` | gauge | `service`, `sink`, `type` | 감사 싱크(`audit.sinks`)로 아직 전송하지 않은 기록 수입니다. 전송 담당 auth-service 레플리카만 이 값을 내보냅니다 |
| `kubeast_audit_sink_failures_total` | counter | 같음 | 담당 레플리카가 전송을 시작한 이후 실패한 전송 횟수 |
| `kubeast_audit_sink_last_success_timestamp_seconds` | gauge | 같음 | 싱크 커서가 마지막으로 전진한 시각입니다. 초기값은 전송 시작 시각입니다 |
| `kubeast_db_pool_connections` | gauge | `service`, `state` | 서비스(auth · ai · k8s · session)의 데이터베이스 풀 연결 수, 긁을 때마다 읽음: `in_use`, `idle`, 그리고 Go 서비스는 `opening`(여는 중). 풀과 따로 연 연결(k8s-service가 클러스터 상태를 쓰는 잠금)은 세지 않고, 풀에서 가져가 쥔 연결(auth-service 감사 싱크의 리더 잠금)은 `in_use`입니다 |
| `kubeast_db_pool_max_connections` | gauge | `service` | 연결 풀이 유지할 수 있는 최대 연결 수(`postgresql.pool.<service>.maxConns`) |
| `kubeast_db_pool_empty_acquires_total` | counter | `service` | 서비스 시작 이후 유휴 연결이 없어 기존 연결이 반환되거나 새 연결이 열리기를 기다린 횟수입니다. Go 서비스만 집계합니다. ai-service의 SQLAlchemy 풀은 이 값을 제공하지 않습니다 |
| `kubeast_db_pool_empty_acquire_wait_seconds_total` | counter | `service` | 유휴 연결이 없어 대기한 누적 시간(초, Go 서비스) |
| `kubeast_db_pool_canceled_acquires_total` | counter | `service` | 연결을 확보하기 전에 시간이 만료되거나 호출자가 연결을 종료해 취소된 요청 수(Go 서비스) |
| `kubeast_session_recording_pending_bytes` | gauge | `service` | 녹화했지만 아직 저장소에 올리지 못한 터미널 출력 바이트(`sessionRecording`) |
| `kubeast_session_recording_upload_failures_total` | counter | `service` | 기동 뒤 실패한 녹화 조각 업로드 수 |
| `kubeast_session_recording_last_upload_timestamp_seconds` | gauge | `service` | 녹화 조각을 마지막으로 올린 시각(처음 값은 기동 시각) |
| `kubeast_claude_code_runs` | gauge | `service`, `lane` | 현재 ai-service에서 실행 자리를 점유한 Claude Code 호출 수입니다(공급자 `claude-code`). `lane`이 `chat`이면 서버별 한도 `AI_CLAUDE_CODE_MAX_CONCURRENT`와 설치 전체 한도 `AI_CLAUDE_CODE_MAX_CONCURRENT_TOTAL`에서 각각 한 자리를 사용합니다. `investigation`은 서버마다 하나인 조사 자리입니다. 첫 실행 때 시계열이 생성됩니다 |
| `kubeast_claude_code_waiting` | gauge | `service` | 실행 자리를 기다리는 채팅 수입니다. 대기 중인 채팅 스트림은 `{"queued": true}`를 보냅니다 |
| `kubeast_claude_code_slot_wait_seconds` | histogram | `service` | 채팅이 서버별 자리와 설치 전체의 자리를 확보하기까지 대기한 시간입니다. 둘 다 비어 있으면 0입니다. 자리를 확보하지 못했거나 대기 중에 중단한 실행도 실제 대기 시간만큼 집계합니다 |
| `kubeast_claude_code_busy_total` | counter | `service` | 기동 뒤 바쁨으로 끝난 채팅 실행 수: `AI_CLAUDE_CODE_QUEUE_WAIT` 안에 자리가 나지 않음(채팅의 "Claude Code is busy") |
| `go_*`, `process_*` / `python_*` | 기본 수집기 | | 런타임·프로세스 |

`service` 값은 `auth`, `ai`, `k8s`, `session`, `tool-server` 중 하나이고, `modules.dashboards.enabled`를 켜면 `dashboards`도 있습니다.
사용자 id와 클러스터 id는 라벨에서 제외합니다. Prometheus 계측 지침도 라벨 집합을 작게 유지하고 식별자를 라벨에 넣지 않도록 권합니다.

## 긁어가기

```yaml
metrics:
  enabled: true
  serviceMonitor:
    enabled: true           # prometheus-operator CRD 필요
    interval: 30s
    labels: {release: monitoring}   # kube-prometheus-stack이 고르는 라벨
  networkPolicy:
    from:
      - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: monitoring}}
  prometheusRule:
    enabled: true           # 알람 5개, `alerting.mode: c`면 하나 더, AI를 켜면(기본) · 감사 앵커 싱크가 있으면 · 알림 조사를 켜면 하나씩 더
    labels: {release: monitoring}   # kube-prometheus-stack은 이 라벨이 있는 PrometheusRule만 읽음
```

ServiceMonitor 하나가 `kubeast.io/metrics: "true"` 라벨로 백엔드 Service를 고르고 포트 이름 `http`, 경로 `/metrics`에서 메트릭을 수집합니다. 대상은 auth-service, ai-service, k8s-service, session-service입니다. AI를 켜면 tool-server가, `streams.enabled`를 켜면 k8s-service-stream이, `modules.dashboards.enabled`를 켜면 dashboards-service도 대상에 들어가고, `modules.dashboards.queryPool.enabled`가 켜져 있으면 질의 풀 k8s-service-query도 들어갑니다. `alerting.mode: c`면 k8s-service-alert-engine도 들어갑니다.
Operator 없이 Prometheus를 쓴다면 `kubernetes_sd_configs`(role `endpoints`)로 같은 라벨을 고르면 됩니다.

kube-prometheus-stack은 기본적으로 `release` 라벨을 보고 ServiceMonitor와 PrometheusRule을 고릅니다(`serviceMonitorSelectorNilUsesHelmValues`, `ruleSelectorNilUsesHelmValues`). `metrics.prometheusRule.labels`가 없으면 규칙을 만들어도 알람이 하나도 올라가지 않습니다. 이때는 오류도 나오지 않으므로 Prometheus의 `/api/v1/rules`에서 `kubeast` 그룹을 확인하세요.

## 알람 (`metrics.prometheusRule.enabled`)

| 이름 | 식 | 뜻 |
|---|---|---|
| `KubeastAuditStoreDown` | `min by (service) (kubeast_audit_store_up) == 0` 2분 | 2분 동안 수집할 때마다 서비스의 파드 중 하나 이상이 감사 DB로부터 500 ms 안에 응답을 받지 못했습니다. 파드는 자체 준비 확인에도 응답이 없으면 감사 대상 동작을 거절합니다 |
| `KubeastHighErrorRate` | 5xx 비율 > `errorRatio`(0.05) 10분 | 콘솔 오류율. 데이터베이스 장애가 그보다 길면 로그인한 사람의 읽기만으로도 울립니다. 세션을 읽을 수 없는 요청은 503으로 답하기 때문입니다(0.7.7은 이 알림이 세지 않는 4xx인 401로 답했습니다). API 서버가 20초 안에 답을 시작하지 않는 클러스터 읽기도 k8s-service의 503이므로, 끊긴 클러스터 하나의 화면을 사람들이 계속 열어 두면 그것만으로 울 수 있습니다. 클라이언트가 떠나서 끊긴 읽기(화면을 닫거나 새로 고침, 채팅을 멈춤)는 `499`(위)라 전체에는 들어가고 오류에는 들어가지 않으므로, 사람들이 5초 안에 새로 고치는 장애에서는 비율이 조금 낮게 나옵니다. Kubeast의 자격 증명을 거절하는 클러스터 읽기도 k8s-service의 502이므로, 그 클러스터의 화면을 열어 두면 이 알림이 울릴 수 있습니다. |
| `KubeastSlowRequests` | p95 > `p95Seconds`(2 s) 10분 | 콘솔 지연 |
| `KubeastAuditSinkStalled` | `kubeast_audit_sink_pending > 0`이고 마지막 전송 성공 뒤 10분이 넘게 지남, 5분 | 감사 싱크 전송이 멈췄습니다. 오류는 auth-service 로그에 남고 보존 작업은 미전송 행을 삭제하지 않습니다 |
| `KubeastSessionRecordingUploadStalled` | `kubeast_session_recording_pending_bytes > 0`이고 마지막 업로드 뒤 10분이 넘게 지남, 5분 | 세션 녹화 업로드가 멈췄습니다. 출력은 k8s-service 스풀에 쌓이며 세션은 계속됩니다 |
| `KubeastAuditAnchorStalled` | `time() - max by (service) (kubeast_audit_anchor_last_timestamp_seconds)`가 `audit.integrity.anchor.hours`의 두 배를 넘음, 30분. `audit.integrity.anchor.sink`가 있을 때만 | 두 주기 동안 감사 앵커가 쓰이지 않음: 쓰기가 실패하거나 앵커 작업이 돌지 않음. 실패한 앵커는 auth-service 로그와 `audit.chain.anchor` 행에 남음([security-audit.md](security-audit.md)) |
| `KubeastAlertEngineStalled` | `time() - max by (cluster, namespace) (kubeast_alert_engine_last_eval_timestamp_seconds) > 120` 또는 그 시계열이 없음, 5분. `alerting.mode: c`일 때만 | 한 설치에서 5분 동안 일하는 것이 보인 엔진 파드가 없거나, 긁히는 엔진 파드가 없습니다. 엔진의 알림이 생기지 않거나 안 나갈 수 있습니다. 엔진 파드마다 긁혀야 합니다(ServiceMonitor, 또는 위처럼 role `endpoints`의 `kubernetes_sd_configs`. `networkPolicy.enabled`면 `metrics.networkPolicy.from`에 긁는 쪽을 적습니다). 아니면 울립니다. Service의 주소 하나는 평가하지 않는 파드에 닿을 수 있고 그 값은 0입니다. 설치는 `cluster` · `namespace` 레이블로 나눠 봅니다. 못 보는 경우가 하나 있습니다. 같은 Prometheus가 긁는 다른 설치의 엔진은 떠 있는데 한 설치의 엔진 파드가 다 사라진 때입니다. 그때를 위해서는 `absent(kubeast_alert_engine_last_eval_timestamp_seconds{namespace="<릴리스 네임스페이스>"})` 규칙을 따로 만드세요. `c`로 처음 바꿀 때 파드가 뜨는 데 5분이 넘으면 한 번 울립니다 |
| `KubeastAIModelUnreachable` | 10분 동안 `kubeast_ai_model_requests_total`이 `ok` 아닌 것 3개 이상이고 `ok`는 0, 10분. `ai.enabled`일 때만 | 모델 제공자에 보낸 요청이 하나도 답을 받지 못함: 만료된 키나 토큰, 크레딧 없음, 제공자 장애, 또는 허용 목록에서 빠진 주소(`networkPolicy.aiEgress`). 어느 것인지는 `outcome` 라벨이 말하고, 채팅은 모델 오류로 끝나며 알림 조사는 실패합니다 |
| `KubeastAIInvestigationsFailing` | 1시간 동안 `kubeast_ai_investigations_total`이 `failed` 3개 이상이고 `done`과 `failed`의 절반을 넘음, 15분. `features.alertInvestigation.enabled`일 때만 | 알림 조사 대부분이 실패함. 각 조사의 오류는 Admin → Investigations에 있고, `skipped`는 세지 않습니다 |

자주 쓰는 식:

- 서비스별 요청률 `sum by (service) (rate(kubeast_http_requests_total[5m]))`
- 파드마다 쓰는 데이터베이스 풀 비율 `kubeast_db_pool_connections{state="in_use"} / ignoring(state) kubeast_db_pool_max_connections`. 몇 분째 1에 가깝고 `rate(kubeast_db_pool_empty_acquire_wait_seconds_total[5m])`가 0보다 크면 요청이 연결을 기다리는 중입니다. `postgresql.pool.<service>.maxConns`와 `postgresql.maxConnections`를 보세요
- 라우트별 p95 `histogram_quantile(0.95, sum by (route, le) (rate(kubeast_http_request_duration_seconds_bucket{service="k8s"}[5m])))`
- 큰 묶음 응답의 쓰기 자리 대기 p95 `histogram_quantile(0.95, sum by (le) (rate(kubeast_shared_write_place_wait_seconds_bucket[5m])))`. 0에 가까우면 노드 목록, 노드 카드, Pods 화면, 노드 지도, 묶인 읽기를 늦추는 것은 쓰기 자리가 아닙니다. 본문 하나에서 대기 시간이 총 1초에 이르면 남은 본문은 자리 없이 전송합니다(`kubeast_shared_writes_without_place_total`)
- 전체 목록 조회 중 kubeast:cache 공유 조회로 응답한 비율 `sum(rate(kubeast_shared_list_reads_total{result=~"ran|joined"}[5m])) / sum(rate(kubeast_shared_list_reads_total[5m]))`. 요청이 몰릴 때 이 비율이 낮으면 `person_path`의 사유를 확인하세요. `alone`은 같은 목록을 동시에 여는 사용자가 적다는 뜻이고, `refused` · `scope`는 사용자 신원으로 직접 조회해야 하는 경우입니다
- 첫 행을 보낸 차례의 비율 `sum(rate(kubeast_shared_first_rows_total{result="sent"}[5m])) / sum(rate(kubeast_shared_first_rows_total[5m]))`. 몰릴 때 낮으면 `none` · `dropped`의 까닭을 봅니다. `noroute` · `nohub`는 전처럼 읽는 목록이고, `failed` · `behind`는 읽기나 소켓이 따라가지 못한 것입니다
- 클러스터로 가는 클라이언트 속도 대기 p95 `histogram_quantile(0.95, sum by (limiter, le) (rate(kubeast_k8s_client_rate_wait_seconds_bucket[5m])))`. 0에 가까우면 화면을 늦추는 것은 이 속도가 아닙니다. API 서버가 429 없이 답하는데 몇 초씩 나오면 `multicluster.clientQPS`·`clientBurst`(접근 확인이면 `reviewQPS`)를 보세요
- `multicluster.flowSchemas`를 켜면 클러스터 API 서버가 Kubeast의 기다림과 거절을 자기 지표에 따로 셉니다(그 API 서버를 Prometheus가 읽을 때): `histogram_quantile(0.95, sum by (flow_schema, le) (rate(apiserver_flowcontrol_request_wait_duration_seconds_bucket{flow_schema=~"kubeast.*"}[5m])))`, `sum by (flow_schema, reason) (rate(apiserver_flowcontrol_rejected_requests_total{flow_schema=~"kubeast.*"}[5m]))`. 기다림이 15초에 가깝거나 거절이 하나라도 있으면 `cachePriorityLevel`이나 `priorityLevel`이 적은 수준이 찬 것입니다([대상 클러스터 요구 사항](cluster-requirements.md) §1)
- 클러스터 읽기 자리 대기 p95 `histogram_quantile(0.95, sum by (places, le) (rate(kubeast_k8s_read_place_wait_seconds_bucket[5m])))`. `limiter="cache"` 대기는 0에 가까운데 `node_pods`가 몇 초씩이면 노드 카드의 지연 원인은 토큰 버킷이 아니라 읽기 자리 대기입니다
- 읽기 자리를 기다린 다중 페이지 조회 수(초당) `sum(rate(kubeast_k8s_read_place_wait_seconds_count{places="big_read"}[5m])) - sum(rate(kubeast_k8s_read_place_wait_seconds_bucket{places="big_read",le="0.001"}[5m]))`. `limiter="user"` 대기는 0에 가까운데 이 값이 0보다 크면 타임라인 등 페이지 단위 조회는 API 서버에 도달하기 전에 대기 중입니다. k8s-service 메모리를 보호하는 `multicluster.bigReadConcurrency` 전체 한도 또는 클러스터별로 할당된 절반의 한도에 도달한 경우입니다
- AI의 바뀐 것 보기, 이상 순위 매기기, 호출 관계가 읽는 라우트의 5xx 비율 `sum by (route) (rate(kubeast_http_requests_total{service="k8s", route=~".*/(anomalies|timeline/changes|resource-graph)", code=~"5.."}[5m])) / sum by (route) (rate(kubeast_http_requests_total{service="k8s", route=~".*/(anomalies|timeline/changes|resource-graph)"}[5m]))`. `KubeastHighErrorRate`는 이 라우트들을 k8s-service의 나머지와 함께 셉니다. `anomalies`와 `timeline/changes`는 스위치가 꺼져 있으면 404로 답합니다. `resource-graph`는 Resource Graph 화면도 읽고, 호출 관계는 `features.callGraph`일 때만 읽습니다
- 같은 라우트의 p95 `histogram_quantile(0.95, sum by (route, le) (rate(kubeast_http_request_duration_seconds_bucket{service="k8s", route=~".*/(anomalies|timeline/changes|resource-graph)"}[5m])))`. 순위 매기기는 `features.anomalyRank.timeoutSeconds`(20초)까지 걸릴 수 있으므로 이 p95가 `KubeastSlowRequests`의 2초를 넘어도 정상일 수 있습니다
- 지난 1시간 동안 실패한 AI 도구 호출(도구별) `sum by (tool) (increase(kubeast_ai_tool_calls_total{outcome="error"}[1h]))`. 모델의 실수(Kubeast에 없는 도구, 빠진 인자)도 여기 들어가므로 이 값을 읽는 알람은 없습니다
- 반복이라 막힌 AI 도구 호출의 비율 `sum(rate(kubeast_ai_tool_calls_total{outcome="repeated"}[1h])) / sum(rate(kubeast_ai_tool_calls_total[1h]))`. `ai.refuseRepeatedReads`가 꺼져 있으면 0입니다
- 이상 검사별로 돌지 못한 비율 `sum by (check) (increase(kubeast_anomaly_checks_total{outcome="not_run"}[1d])) / sum by (check) (increase(kubeast_anomaly_checks_total[1d]))`. 클러스터에 그 저장소가 없는 검사(로그 · 트레이스 저장소 없음)는 1에 머뭅니다. 0에서 올라가면 저장소가 답하지 않게 되었거나 `features.anomalyRank.maxQueries`가 모자란 것입니다

## 확인

```bash
kubectl -n kubeast port-forward svc/k8s-service 18002:8002 &
curl -s localhost:18002/metrics | grep -E '^kubeast_'
```
