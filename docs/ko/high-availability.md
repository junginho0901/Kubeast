[English](../high-availability.md) | **한국어**

# 여러 대로 띄우기 (Running more than one replica)

Kubeast는 기본으로 서비스마다 파드를 1개씩 띄웁니다.
여러 대로 운영하려면 먼저 아래 표에서 서비스별 조건을 확인하세요. 대수는 직접 정하거나 HorizontalPodAutoscaler(HPA)에 맡길 수 있습니다. 파드 수에 따라 콘솔의 실시간 연결 동작도 달라집니다.

## 어느 서비스를 여러 대로 띄울 수 있나

| 서비스 | 2대 이상 | 파드가 들고 있는 것 | 필요한 것 |
| --- | --- | --- | --- |
| gateway | 됨 | 없음. WebSocket은 처음 연 업스트림 연결에 계속 붙어 있습니다 | — |
| frontend | 됨 | 없음(정적 파일) | — |
| auth-service | 됨 | 각 파드는 `audit.Guarded`의 상태를 메모리에 보관합니다. 확인에 성공하면 2초간 결과를 재사용하고 실패하면 마지막 확인 후 최대 30초 동안 재확인을 기다리지 않고 거부합니다. 진행 중인 확인은 하나입니다. `broken` 상태와 실패한 쓰기 및 시험 쓰기 횟수(`failSeen`), 내용 때문에 거부됐거나 호출자의 마감 시각이 지난 뒤 쓰기 시작한 레코드 수(`rowsRefused`)도 파드별로 관리합니다. 토큰 버전 읽기가 2초에 중단되면 위치(`where`)별로 로그 수와 마지막 출력 시각을 보관해 파드마다 위치별로 10초에 최대 한 줄만 출력합니다(`docs/audit-log-plan.md` D4). 백그라운드 작업은 데이터베이스 잠금으로 조율하며 보존 기간 정리는 한 번에 한 파드만 실행합니다. 정리 중에는 전용 연결 하나를 풀 밖에서 열고 `admin.retention.purge`를 기록할 때까지 PostgreSQL advisory lock을 유지합니다. 다른 파드의 일일 실행 시각이 겹치면 이번 실행을 건너뜁니다. 앞서 정리가 끝났으면 삭제할 데이터가 없습니다. `admin.enabled: false`이면 모든 파드가 시작할 때와 10분마다 기본 admin의 토큰을 끝내고(어느 파드가 해도 같습니다), 경고는 파드마다 직전에 센 수를 기억해 남깁니다. 마지막 쓸 수 있는 관리자를 없앨 수 있는 변경은 트랜잭션 advisory 잠금으로 차례를 지킵니다. | `migrations.mode: job`(아래) |
| session-service | 됨 | 각 파드는 `audit.Guarded`의 상태를 메모리에 보관합니다. 확인에 성공하면 2초간 결과를 재사용하고 실패하면 마지막 확인 후 최대 30초 동안 재확인을 기다리지 않고 거부합니다. 진행 중인 확인은 하나입니다. `broken` 상태와 실패한 쓰기 및 시험 쓰기 횟수(`failSeen`), 내용 때문에 거부됐거나 호출자의 마감 시각이 지난 뒤 쓰기 시작한 레코드 수(`rowsRefused`)도 파드별로 관리합니다. 세션과 메시지는 데이터베이스에 저장합니다. `retention.chatDays`를 지정하면 채팅 보존 기간 정리를 한 번에 한 파드만 실행합니다. 정리 중에는 전용 연결 하나를 풀 밖에서 열고 `admin.retention.purge`를 기록할 때까지 PostgreSQL advisory lock을 유지합니다. 다른 파드의 일일 실행 시각이 겹치면 이번 실행을 건너뜁니다. 앞서 정리가 끝났으면 삭제할 데이터가 없습니다 | — |
| ai-service | 됨 | 답 스트림. 대기 중인 알림 조사는 데이터베이스 행이고 한 파드가 가져갑니다. Claude Code 실행 수에는 파드당 상한(`ai.providers.claudeCode.maxConcurrent`)과 설치 전체 상한이 있습니다. 감사 준비 상태(프로세스 안, 확인 답 2초, 도는 확인 하나와 놓은 확인 최대 2개(파드당 확인 태스크 최대 3개), `_write_broken`, 실패한 쓰기와 시험 쓰기 수 `_fail_seen`, 글 때문에 거절된 행 수 `_rows_refused`) | — |
| k8s-service | Redis가 있으면 됨 | 각 파드가 담당 클러스터의 목록과 감시를 관리합니다. AI 노드 이웃 응답은 1분간 메모리에 보관합니다(`features.nodeNeighbors`를 켜면 최대 256개, `busiestCPU`도 켜면 가장 바쁜 CPU 항목도 최대 256개). 목록 · YAML · Helm 캐시는 Redis에 저장합니다. 클러스터 변경은 10초 안에 모든 파드에 반영되며 노드 드레인 진행 상태는 데이터베이스에 저장합니다. 각 파드는 `audit.Guarded`의 상태를 메모리에 보관합니다. 확인에 성공하면 2초간 결과를 재사용하고 실패하면 마지막 확인 후 최대 30초 동안 재확인을 기다리지 않고 거부합니다. 진행 중인 확인은 하나입니다. `broken` 상태와 실패한 쓰기 및 시험 쓰기 횟수(`failSeen`), 내용 때문에 거부됐거나 호출자의 마감 시각이 지난 뒤 쓰기 시작한 레코드 수(`rowsRefused`)도 파드별로 관리합니다. | `redis.enabled: true` |
| tool-server | Redis가 있으면 됨 | 클러스터의 kubeconfig를 길어야 10초. 클러스터가 바뀐 것을 Redis로 듣습니다 | `redis.enabled: true` |
| dashboards-service(`modules.dashboards.enabled`) | 됨: `modules.dashboards.replicas`(기본 1, 2 이상이고 `pdb.enabled`이면 PodDisruptionBudget이 붙음) 또는 `modules.dashboards.autoscaling` | 각 파드는 `audit.Guarded`의 상태(session-service와 같음)와 AI 평가를 마지막으로 정리한 시각(`aiFeedbackPruned`, 나이로만 지우므로 두 파드가 동시에 해도 문제없음)을 메모리에 보관합니다. 대시보드와 그 버전은 데이터베이스에 저장하고, 쓰기는 자기 트랜잭션에서 잠근 행으로 확인을 다시 합니다. 삭제한 대시보드의 보관 기간이 끝나 지우는 일은 쓰기 안에서 `FOR UPDATE SKIP LOCKED`로 행을 잡고 돕니다. `modules.dashboards.temporary.enabled`이면 끝난 임시 대시보드를 파드 하나씩 돌아가며 정리하며, 풀 밖의 자기 연결에 Postgres advisory lock을 쥡니다(`services/pkg/turnlock`). `modules.dashboards.provisioning`을 켜면 파드마다 따로 파일을 읽고, 소스별 마지막 상태(`GET /api/v1/dashboards/provisioning/status`는 요청을 받은 파드의 것을 답합니다), 늦은 파일이 남은 읽기가 연속 몇 번인지, 감사 행을 이미 남긴 실패를 메모리에 보관하며 다시 켠 파드는 빈 채로 시작합니다 | — |
| k8s-service-query(`modules.dashboards.queryPool`) | 됨: `modules.dashboards.queryPool.replicas` 또는 그 `autoscaling` | 각 파드는 Prometheus 답 캐시, 사람마다 1분 셈, 로그 읽기 감사 행의 창을 메모리에 보관합니다([아래](#2대-이상이면-달라지는-것)). informer와 상태 확인은 돌리지 않고 잠금도 쥐지 않습니다 | — |
| k8s-service-alert-engine(`alerting.mode: c`) | 됨: `alerting.engine.replicas`(기본 2). 풀 밖의 자기 연결로 PostgreSQL advisory lock을 쥔 파드 하나가 평가하고, 나머지는 넘겨받으려고 기다립니다 | 이끄는 동안 메모리에 보관: 규칙의 일정, 지표 저장소마다의 차단기, 규칙 주인에 대해 auth-service가 답한 것(10초, auth-service에 닿지 않는 동안은 5분까지), 갖고 있는 알림 수, 발송에 실패한 묶음이나 받는 곳의 대기 시간. 보낼 것은 쌓아 두지 않고 차례마다 데이터베이스에서 다시 읽으며, 최근 15초 안에 잠금을 쥐고 있음이 확인될 때만 보냅니다. 알림과 그 상태·이력은 데이터베이스에 있고, 주도권을 잃은 파드의 쓰기는 거기서 거절되므로 새 파드는 쓰인 것에서 이어 갑니다 | — |
| ModelConfig controller | 안 됨, 1대 | 없음. 한 번에 한 파드만 일하므로(리더 선출) 차트는 1대를 띄웁니다 | — |
| postgres(차트 내장) | 안 됨, 1대 | 데이터 | 노드가 죽어도 남는 데이터베이스가 필요하면 바깥 PostgreSQL을 쓰세요(`postgresql.enabled: false`) |
| redis(차트 내장) | 안 됨, 1대 | 캐시와 바뀜 알림뿐. 새 파드는 비어서 시작하고 캐시는 다시 찹니다. Redis가 답하지 않는 동안 k8s-service의 화면은 클러스터에서 읽습니다. 캐시 명령은 0.5초 안에 그만두고, 그 뒤 3초 동안 캐시는 Redis를 건너뜁니다. Redis가 받지 못한 캐시 항목 지우기는 캐시가 Redis를 다시 읽기 전에 통째로 비워서 메웁니다 | — |

`redis.enabled: false`인데 `replicas.k8sService`나 `replicas.toolServer`가 1보다 크면 차트가 이유를 표시하고 설치를 중단합니다.
`sessionRecording.storage: file`일 때도 k8s-service를 2대 이상 띄우는 설정을 차단합니다. `replicas.k8sService`가 1보다 크거나 `autoscaling.k8sService`의 `maxReplicas`가 1보다 큰 경우입니다. 모든 파드가 파일 볼륨 하나를 공유해야 하므로 여러 대에서 녹화하려면 `s3` 또는 `database`를 쓰세요. 파일 저장소를 사용하는 배포의 동작은 [운영](operations.md#터미널과-실시간-로그를-따로-맡는-서버)을 참고하세요.
`values-minimal.yaml`은 Redis를 끄므로 모두 1대입니다.

## 시작하기 전에

- Redis: k8s-service나 tool-server를 2대 이상 띄우려면 `redis.enabled: true`(차트 기본값)를 그대로 두세요.
- 노드: 차트는 한 서비스의 파드를 영역(zone)과 노드에 나눠 놓습니다(`topologySpread.enabled`). 이 배치 규칙은 권장 사항(`ScheduleAnyway`)입니다. 파드 2개를 노드 2개에 나눠 놓으려면 파드를 받을 수 있는 노드가 2개 있어야 하고, 노드가 1개면 두 파드 모두 그 노드에 배치됩니다.
- 마이그레이션: auth-service를 2대 이상 띄우거나 데이터베이스가 크면 `migrations.mode: job`으로 두세요. `startup`이면 같이 뜬 파드들이 마이그레이션 잠금을 서로 기다리고, 대기 시간이 시작 확인(startup probe) 한도인 180초를 넘으면 기다리던 파드가 다시 시작합니다.
- 로드 밸런서: AWS Load Balancer Controller가 파드 IP로 요청을 보내는 IP 모드라면 네임스페이스에 `elbv2.k8s.aws/pod-readiness-gate-inject: enabled` 라벨을 붙이세요. 새 파드는 로드 밸런서가 정상 대상으로 확인한 뒤에만 요청을 받습니다. 종료할 때는 로드 밸런서가 기존 파드에 새 요청을 보내지 않을 때까지 게이트웨이가 기다려야 합니다. `preStop` 대기 시간을 이보다 길게 설정하세요(docs/ko/configuration.md). 컨트롤러는 둘 이상 운영하세요. Helm 차트의 기본 `replicaCount`는 2입니다. 하나뿐인 컨트롤러 파드가 축출되면 다른 노드에서 다시 시작할 때까지 대상 목록이 갱신되지 않습니다. EKS 1.35와 AWS Load Balancer Controller v3.6.2에서 준비 게이트를 사용했을 때는 정상 게이트웨이 대상이 사라진 초가 없었습니다.
  - AWS Application Load Balancer: 차트의 Ingress(`ingress.enabled`)의 `ingress.annotations`에 `alb.ingress.kubernetes.io/target-type: ip`가 있으면 차트가 양쪽을 스스로 맞춥니다. 게이트웨이 파드는 멈추기 전에 25초를 기다리고 종료 유예는 55초입니다(`podShutdown.preStopSeconds`가 더 길면 그 값, 0이면 기다림 없음. `gateway.preStopSeconds`로 다른 값을 줄 수 있음). Ingress는 대상 그룹 등록 해제 지연(deregistration delay) 20초를 요청합니다. `alb.ingress.kubernetes.io/target-group-attributes`에 적힌 속성 뒤에 `deregistration_delay.timeout_seconds=20`이 붙고, 그 주석에 `deregistration_delay.timeout_seconds`가 이미 있으면 적힌 그대로 둡니다. 다른 서비스는 `podShutdown.preStopSeconds` 그대로입니다. 게이트웨이가 그 서비스들에 Service를 거쳐 닿기 때문입니다. 0.7.8 안내대로 손으로 넣은 `podShutdown.preStopSeconds: 25`와 지연은 그대로 두어도 됩니다. 어느 쪽이든 게이트웨이의 기다림은 25초이고, 대상 그룹은 적어 둔 지연을 받습니다. 다른 서비스를 위해 `podShutdown.preStopSeconds`를 5로 돌려도 게이트웨이는 25초를 지킵니다.
  - 이 값의 근거: 0.7.8에서 모든 파드에 25초, 그리고 20초를 손으로 넣었을 때, 두 날 게이트웨이 1개 · 2개에서 게이트웨이 파드를 18번 바꾸는 동안, 그리고 서비스마다 파드 2개인 노드를 한 번 비우는 동안(이때 내보낸 것은 Kubeast 파드뿐이었음) 실패한 요청이 없었습니다. 0.7.8 기본값(5초, 로드 밸런서의 등록 해제 지연 300초)에서는 떠나는 게이트웨이 파드의 기다림이 끝나고 대상이 이미 draining인데도 로드 밸런서가 그 파드로 새 요청을 보냈습니다. 18번 중 3번(준비 게이트를 켜고 12번 더 바꿀 때는 없었음), 파드를 지운 뒤 약 8초까지였고, 그 2~3초 동안 요청의 3분의 1에서 절반이 502나 504로 실패했습니다(EKS 1.35, AWS Load Balancer Controller v3.6.2, 컨트롤러 파드 1개). 기본값으로 노드를 비울 때는 요청이 실패했지만, 그 노드에는 AWS Load Balancer Controller의 하나뿐인 파드도 있었고 게이트웨이 대상은 파드를 지운 뒤 38초가 지나서야 draining이 되었습니다. 게이트웨이의 25초보다 깁니다([EKS에서 잰 것](#eks에서-잰-것)). 하나뿐인 컨트롤러 파드를 쫓아내는 드레인에서는 떠나는 게이트웨이 파드의 대상이 그 기다림이 끝난 뒤에도 등록되어 있을 수 있습니다.
  - 수동 설정: 차트는 직접 생성하는 Ingress만 검사합니다. 다음 중 하나에 해당하면 `gateway.preStopSeconds: 25`와 대상 그룹 등록 해제 지연 20초를 직접 설정하세요.
    - IngressClassParams에서 대상 유형을 지정합니다.
    - Ingress에서 대상 유형을 생략하고 컨트롤러의 `--default-target-type`을 `ip`로 지정합니다. 이 플래그의 기본값은 `instance`입니다.
    - 게이트웨이 Service에 주석을 지정하거나 TargetGroupBinding을 직접 생성합니다.

    0.7.8로 롤백할 때처럼 주석이 사라져도 대상 그룹에는 20초 설정이 남을 수 있습니다. 로드 밸런서 기본값으로 복원하려면 주석에 `deregistration_delay.timeout_seconds=300`을 지정하세요. 파드 IP를 대상으로 하는 Network Load Balancer에서도 같은 현상이 생길 수 있습니다. 이 구성은 측정하지 않았으며 차트도 설정을 변경하지 않습니다.
- 데이터베이스 연결: 파드마다 연결 풀을 따로 엽니다. 아래 표에서 서비스별 최대 연결 수에 띄울 파드 수를 곱해 모두 더하세요. 합계는 데이터베이스의 `max_connections`보다 작아야 합니다.

| 서비스 | 파드당 연결, 최대 | 수의 근거 |
| --- | --- | --- |
| auth-service | 20, 더하기 1 | `postgresql.pool.authService.maxConns`와, 정리가 도는 동안 풀 밖에서 연결을 따로 하나 쥐는 보존 기간 정리 잠금(`internal/retention`) |
| session-service | 20, `retention.chatDays`를 정하면 더하기 1 | `postgresql.pool.sessionService.maxConns`와, 정리가 도는 동안 풀 밖에서 연결을 따로 하나 쥐는 채팅 보존 기간 정리 잠금(`internal/retention`) |
| k8s-service | 10, 더하기 1 | `postgresql.pool.k8sService.maxConns`와, 풀 밖에서 연결을 따로 하나 쥐는 상태 확인 잠금(`services/pkg/pglock`). k8s-service-stream은 풀만 |
| ai-service | 15 | `postgresql.pool.aiService.maxConns` |
| dashboards-service | 5 | `postgresql.pool.dashboardsService.maxConns`, `modules.dashboards.enabled`일 때만. 차트는 파드 수(`modules.dashboards.replicas`, 기본 1. HPA를 켜면 `modules.dashboards.autoscaling.maxReplicas`)와 배포 중의 여분 파드까지 셉니다: (replicas + 1) × 5, 기본 10. `modules.dashboards.temporary.enabled`이면 그 파드마다 정리용 잠금 연결(풀 밖) 1개를 더 세어 기본 2가 늘어납니다 |
| k8s-service-query | 3 | `postgresql.pool.k8sServiceQuery.maxConns`, `modules.dashboards.queryPool`일 때만. 잠금 없음 |
| k8s-service-alert-engine | 5, 더하기 1 | `postgresql.pool.k8sServiceAlertEngine.maxConns`, `alerting.mode: c`일 때만. 그리고 풀 밖의 자기 연결을 쓰는 리더 잠금. 파드 수(`alerting.engine.replicas`)와 배포 중의 여분 파드까지 셉니다: (replicas + 1) × 6, 기본 18 |
| ModelConfig controller | 4 | `postgresql.pool.modelConfigController.maxConns`. 1대 |
| 마이그레이션 | 도는 동안 4 | 마이그레이션 풀(`dbsession.MigrationPoolMaxConns`) |
| tool-server, frontend, gateway | 0 | — |

차트 내장 postgres의 `max_connections`는 `postgresql.maxConnections`(300)로 정합니다. 파드가 사용할 수 있는 최대 연결 수를 계산해 이 값을 넘으면 설치를 중단합니다. 풀별 최대 연결 수에 배포 중의 파드 수를 곱해 합산하는데, Deployment마다 `maxSurge`가 1이므로 설정한 대수에 하나를 더합니다. autoscaling을 켰으면 `maxReplicas`에 하나를 더합니다. 마지막으로 마이그레이션용 연결 4개와 psql 및 PostgreSQL superuser용 연결 10개를 더합니다(`templates/checks/db-connections.yaml`).
auth-service가 2초 만에 토큰 버전 읽기를 중단해도 연결은 즉시 풀로 돌아가지 않습니다. pgx가 취소 요청을 보내고 연결을 닫을 때까지 자리를 차지하며, 읽기를 중단한 뒤 최대 15초가 걸립니다(`docs/audit-log-plan.md` D4). 그동안 새 연결이 그 자리를 쓰지 못하므로 파드의 연결 수는 위 표의 한도를 넘지 않습니다. 데이터베이스가 멈춰 여러 읽기를 한꺼번에 중단하면 같은 파드의 다른 읽기와 쓰기는 빈자리가 날 때까지 더 기다립니다. 취소 요청이 서버에 닿지 못한 질의만 그 15초 뒤에도 서버에서 `statement_timeout`(30초)까지 돌아 그 자리의 새 연결과 함께 있을 수 있고, 이 셈은 그런 질의를 세지 않습니다.
외부 데이터베이스의 연결 한도는 차트에서 읽을 수 없습니다. NOTES에 표시된 합계를 데이터베이스의 한도와 비교하세요. Kubeast 사용자가 superuser가 아니면 그중 3개는 기본으로 superuser 몫입니다.
예: 서비스마다 1대면 배포 중의 여분 파드까지 최대 156개, 서비스마다 3대면 290개입니다. `streams.enabled`를 켜면 스트림 서버와 그 여분 파드 몫으로 k8s-service 풀이 더해져(기본 20) 서비스마다 3대면 310개로 기본 300을 넘습니다. `retention.chatDays`를 정하면 session-service 파드와 그 여분 파드마다 하나씩 더해져 서비스마다 3대면 294개입니다.
`modules.dashboards.enabled`를 켜면 dashboards-service 파드와 그 여분 파드 몫의 풀((`modules.dashboards.replicas` + 1) × 5, 1대면 10)과 질의 풀 파드와 그 여분 파드 몫의 풀(1대면 6)이 더해져, 다른 서비스마다 1대면 172개, 3대면 306개로 기본 300을 넘습니다. `modules.dashboards.replicas: 3`(또는 `modules.dashboards.autoscaling.maxReplicas: 3`)이면 dashboards-service 몫이 10 대신 20이 되어 다른 서비스 3대씩일 때 316개이고, 질의 풀도 3대면(6 대신 12) 322개입니다.
`postgresql.maxConnections`를 올리거나, 풀이나 파드 수를 줄이거나, 연결을 더 받는 데이터베이스를 쓰세요.
auth-service, session-service, k8s-service의 풀은 접속부터 TLS와 로그인까지 주소 하나당 5초를 기다립니다. 이름 하나가 여러 주소로 풀리면 각 주소에 이 한도를 적용합니다. pgxpool만 쓰면 2분입니다. 그래서 데이터베이스가 답하지 않는 동안에도 주소 하나의 시도는 5초에 끝납니다.
연결 제한 시간을 바꾸려면 `DATABASE_URL`의 `connect_timeout`을 0보다 크게 지정하세요. URL에 `connect_timeout`이 없을 때는 서비스 환경의 `PGCONNECT_TIMEOUT` 값이 0보다 크면 이 값을 사용합니다.
둘 중 `PGCONNECT_TIMEOUT`이 더 안전합니다. ai-service는 `sslmode`와 `sslrootcert` 외의 쿼리 매개변수를 URL에 그대로 둡니다(`services/ai-service/app/db_ssl.py`). SQLAlchemy의 asyncpg 방언은 이 값을 `asyncpg.connect()`에 키워드 인자로 넘깁니다. 이 함수는 `connect_timeout`을 받지 않으므로 모든 서비스가 함께 쓰는 URL에 넣으면 ai-service가 연결하지 못할 수 있습니다.

## 대수 정하기

```yaml
replicas:
  k8sService: 2
  toolServer: 2
  gateway: 2
  frontend: 2
```

- 차트에서 `pdb.enabled`는 기본으로 켜져 있습니다. 파드가 2대 이상이거나 autoscaling의 `minReplicas`가 2 이상이면 서비스별로 PodDisruptionBudget을 생성합니다. 한 번에 내보낼 수 있는 파드는 최대 `pdb.maxUnavailable`개(1)입니다. 1대인 서비스에는 생성하지 않으므로 드레인을 막지 않습니다.
- 파드가 1개인 서비스에서는 기존 파드가 삭제되거나 축출되면(노드 드레인 포함) preStop 대기가 끝난 뒤부터 새 파드가 Ready가 될 때까지 요청을 받을 파드가 없습니다. rollout과 달리 삭제 시에는 대체 파드를 미리 띄우지 않습니다. 기본 설정에서는 각 서버의 시작 확인(startup probe) 주기가 1초여서 포트를 연 뒤 약 1초면 Ready가 됩니다(`podStartup.quickReady`, docs/ko/configuration.md).

  `podStartup.quickReady: false`로 측정한 kind 환경에서는 시작 확인 주기가 5초인 auth-service · k8s-service · session-service가 약 1초, readiness 주기가 10초인 ai-service · frontend · gateway가 약 6초 걸렸습니다. 새 파드가 뜨기 전에 첫 probe가 도착하면 약 16초까지 걸렸습니다. 이 공백 동안에는 화면에 502 · 503 · 504가 반환됩니다. 2대 이상이면 남은 파드가 요청을 처리하고 PDB가 모든 파드의 동시 축출을 방지합니다.

## HPA에 대수 맡기기

```yaml
autoscaling:
  k8sService:
    enabled: true
    minReplicas: 2
    maxReplicas: 3
    targetCPUUtilizationPercentage: 80
```

- 기본값은 꺼짐입니다. 켜면 서비스마다 `autoscaling/v2` HorizontalPodAutoscaler 하나를 만듭니다. 키는 `replicas`의 키와 같습니다.
- 차트와 HPA가 서로 대수를 덮어쓰지 않도록 autoscaling이 켜진 Deployment에서는 `spec.replicas`를 생략합니다. 이때 차트는 `replicas.<서비스>` 값을 읽지 않습니다.
- 파드 수는 CPU 사용량이 `resources.<서비스>.requests.cpu`의 얼마인지에 따라 조절합니다. CPU requests가 없으면 HPA가 동작하지 않으므로 차트는 그 서비스의 autoscaling을 허용하지 않습니다.
- 메모리 목표는 없습니다. k8s-service 파드는 맡은 클러스터의 목록을 저마다 들고 있어서, 파드를 늘려도 파드당 메모리가 줄지 않습니다.
- 80은 Kubernetes 자체의 기본 목표값입니다. 설치에 맞는 값은 부하 시험으로 정하세요.
- k8s-service나 tool-server의 `maxReplicas`가 1보다 크면 `replicas`와 같이 `redis.enabled: true`가 필요합니다.
- 클러스터에 metrics-server가 필요합니다. `kubectl top pods`로 파드 사용량을 조회할 수 있는지 확인하세요.
- HPA는 새 파드가 준비(ready)된 뒤부터 CPU 사용량을 계산에 포함합니다. 따라서 k8s-service가 시작하면서 목록을 읽는 데 쓴 CPU는 계산에서 빠집니다.

`behavior`에 지정한 정책은 HPA에 그대로 적용합니다. 비워 두면 Kubernetes 기본 정책에 따라 사용량이 300초 동안 낮게 유지된 뒤에 파드 수를 줄입니다.
종료하는 파드는 자신이 열어 둔 WebSocket을 닫습니다. 예를 들어 k8s-service의 파드 수를 더 천천히 줄이려면 다음과 같이 설정하세요.

```yaml
autoscaling:
  k8sService:
    enabled: true
    behavior:
      scaleDown:
        stabilizationWindowSeconds: 600
        policies:
          - type: Pods
            value: 1
            periodSeconds: 300
```

돌고 있는 릴리스에서 autoscaling을 켜면 Deployment에서 `spec.replicas`가 빠집니다.
그러면 HPA가 처음 맞출 때(기본 15초마다)까지 Kubernetes가 대수를 기본값 1로 두어, 파드 하나만 남고 나머지가 멈추기 시작합니다.
한가한 때 켜거나, Kubernetes HPA 문서의 "Migrating Deployments and StatefulSets to horizontal autoscaling"을 먼저 따르세요.
끄면 `replicas.<서비스>` 값으로 돌아갑니다. 다만 Deployment가 HPA가 맞춘 대수를 그대로 지니는 경우가 있습니다.
Helm 4가 server-side로 적용하는 릴리스에서 HPA가 맞춘 대수가 `replicas.<서비스>`와 다르면 kube-controller-manager가 `spec.replicas`를 계속 관리합니다. 기본값인 `minReplicas` 2와 `replicas` 1을 쓰면 두 대수는 늘 다릅니다. Helm 4는 기본으로 server-side로 설치하고 업그레이드와 롤백에도 같은 방식을 씁니다.
autoscaling을 끄는 `helm upgrade`나 `helm rollback`, 또는 그다음 명령이 그 필드의 충돌로 멈춥니다(`conflict with "kube-controller-manager" with subresource "scale" using apps/v1: .spec.replicas`).
충돌로 중단된 명령에만 `--force-conflicts`를 붙여 다시 실행하세요.
`modules.dashboards.autoscaling`과 `modules.dashboards.queryPool.autoscaling`도 같습니다. 끌 때의 대수는 각각 `modules.dashboards.replicas`와 `modules.dashboards.queryPool.replicas`(기본 1)입니다.
업그레이드라면 `replicas.<서비스>`를 지금 파드 수(`kubectl -n <네임스페이스> get deploy`)로 맞춰도 통과합니다. 다만 그 뒤 `replicas.<서비스>`를 다시 바꾸면 같은 충돌로 멈춥니다.

`kubectl -n <네임스페이스> get hpa`로 확인합니다.

## 2대 이상이면 달라지는 것

- 어느 파드든 어떤 요청이나 처리할 수 있어 게이트웨이와 앞단 로드 밸런서에 세션 고정(session affinity)을 설정할 필요가 없습니다.
- 실시간 목록과 터미널의 WebSocket은 처음 연결한 파드에서 유지됩니다. 업그레이드, 대수 축소, 노드 드레인으로 파드가 종료되면 브라우저가 다시 연결해 목록을 읽습니다. 실시간 로그는 마지막으로 표시한 줄 다음부터 이어지지만 터미널은 파드 1대를 재시작할 때처럼 종료됩니다. 터미널의 Reconnect 요청은 종료 중인 파드에 도착할 수 있습니다. 2026-11-30 롤아웃에서는 16~60초 동안 새 연결이 이 파드로 전달됐습니다. 파드가 새 터미널 연결을 거절하면 1.5초 뒤 자동으로 한 번 더 연결을 시도합니다.
- 노드 셸을 연 k8s-service는 셸 파드와 담당 파드를 데이터베이스(`node_shells`)에 기록합니다. 셸을 열어 둔 동안에는 풀에서 연결 하나를 확보해 15초마다 생존 상태를 갱신합니다.
  - 담당 파드가 메모리 부족이나 노드 장애로 중단되면 다른 k8s-service 파드 또는 같은 파드에서 재시작한 컨테이너가 정리합니다. 30초마다 마지막 갱신 후 1분이 지난 레코드를 찾아 셸 파드를 삭제합니다. 담당 파드가 살아 있고 데이터베이스에 연결할 수 있다면 다른 파드가 셸을 삭제하지 않습니다.
  - 데이터베이스가 중단되거나 담당 파드의 연결만 끊겨 45초 동안 상태를 갱신하지 못하면 담당 파드가 먼저 자신의 노드 셸을 닫습니다.
  - 셸 종료 기록(`k8s.session.end`)은 담당 파드가 메모리에 최대 256개까지 보관하다가 감사 저장소가 복구되면 기록합니다. 복구 전에 담당 파드가 종료되면 로그에 출력한 감사 기록만 남습니다.
- 승인을 받은 ai-service 파드가 AI 쓰기를 실행합니다. 파드 메모리의 `approval_runs`는 종료 시 실행을 정리하는 용도로만 사용합니다.
  - SIGTERM 이후 20초가 지나도 요청이 끝나지 않으면 uvicorn이 취소합니다. 담당 파드는 즉시 실패 처리하고 중단 기록(`ai.tool.interrupt`)을 남깁니다. lifespan 종료 시 이 처리를 최대 4초 기다립니다. 승인한 요청은 사유 "ai-service stopped before it answered this request; reload the page to see what it did"와 함께 503을 반환합니다. 응답 전에 종료된 다른 요청에도 같은 상태 코드와 사유를 반환합니다. 파드 로그에는 한 줄만 남습니다.
  - 결과를 쓰기 전에 파드가 중단되거나 종료 처리가 끝나지 않으면 승인 후 10분 동안 카드는 "실행 중"으로 보입니다. 이후 새 승인 카드를 만들거나 카드를 열거나 데이터베이스를 처음 사용하는 ai-service 파드 중 가장 먼저 실행 상태를 확인한 파드가 중단으로 처리합니다. 승인 레코드를 잠근 트랜잭션 안에서 실패 처리와 감사 기록(`ai.tool.interrupt`)을 함께 완료하므로 승인 하나를 두 파드가 끝내지 않습니다.
  - 실제 실행 시간은 10분보다 훨씬 짧아서 아직 실행 중인 작업을 다른 파드가 종료할 일은 없습니다. 중단된 쓰기가 클러스터에 반영됐는지는 알 수 없으며 다시 실행하지 않습니다.
- 채팅에서 읽은 결과는 그 질문 하나를 답하는 동안만, 답하는 ai-service 파드의 메모리에 둡니다. 다음 질문은 어느 파드에서든 클러스터를 새로 읽습니다. 같은 파드에서 답을 만드는 중에 승인한 쓰기가 실행되면 그 답이 보관한 결과를 비웁니다. 다른 파드에서 만드는 중인 답은 끝날 때까지 쓰기 전에 읽은 결과를 쓸 수 있습니다.
- k8s-service 파드는 저마다 클러스터를 감시하므로, 두 파드에 간 두 요청이 잠깐 감시 이벤트 하나만큼 다를 수 있습니다.
- `features.sharedWatch`를 켜도 공유 watch, 구독 목록, 사용자별 권한 확인 결과는 k8s-service 파드마다 따로 관리합니다. 각 파드가 클러스터에 직접 질의하므로 파드가 N개면 클러스터에 보내는 요청도 N배로 늘어납니다. 같은 사용자가 두 파드에 연결하면 최대 1분 동안 권한 확인 결과가 다를 수 있습니다.
- 사용자 본인으로 요청을 보내는 설치(`auth.impersonation.enabled`)에서는 `features.sharedWatch`를 켜든 말든 k8s-service 파드마다 권한 확인 답을 보관하는 클러스터별로 자기 RBAC watch를 두고, 바인딩이나 롤이 권한을 빼면 자기가 보관한 답을 직접 지웁니다. 파드마다 변경을 따로, 조금씩 다른 시각에 알게 되므로 탭이 두 파드에 걸친 사용자는 각 파드가 알게 되는 때에 각각 멈춥니다.
  - Node · Namespace 목록은 각 파드의 informer에서 읽습니다.
  - `clusterScoped`를 켜면 사용자가 해당 파드에서 열어 본 클러스터 범위 리소스 종류마다 watch를 하나씩 엽니다. API 서버가 받는 watch는 종류 · 파드마다 최대 하나입니다.
  - `namespaced`를 켜면 사용자가 열어 본 종류 · 네임스페이스 조합마다 watch를 하나씩 엽니다. API 서버 기준으로 종류 · 네임스페이스 · 파드마다 최대 하나입니다.

  전역 관리자가 실행 중에 공유를 끈 범위는 데이터베이스 한 행에 저장합니다. 각 파드는 5초 ±1/5마다 이 설정을 읽고 Redis 알림을 받으면 즉시 읽습니다. 설정이 반영되는 시점은 파드마다 몇 초 차이 날 수 있지만, 어느 파드에서든 사용자에게 허용된 목록만 표시합니다. `listReads`까지 켜면 여러 사용자가 동시에 요청한 같은 목록을 `kubeast:cache`로 파드마다 한 번씩 읽습니다. 파드가 N개면 여럿이 연 목록을 최대 N번 읽고, 사용자별 list 권한 확인 결과도 파드마다 따로 보관합니다. `firstRows`를 켜면 각 파드가 자기 소켓의 목록에 자기 공유 조회에서 첫 행을 보내고, 보낸 뒤에는 아무것도 보관하지 않습니다. 두 파드에 탭이 연결된 사용자는 파드마다의 조회를 받습니다.
- 정책 보고서는 조회한 k8s-service 파드의 메모리에 60초 동안 보관합니다. 다른 파드에서 드로어나 목록을 열면 새 보고서가 표시될 때까지 최대 1분이 걸릴 수 있습니다. Policy Reports 화면에서 Refresh를 누르면 요청을 받은 파드가 바로 다시 조회합니다.
- k8s-service 파드는 맡은 클러스터를 저마다 읽고 감시합니다. informer는 종류마다 watch list로 시작하고 API 서버는 이것을 감시로 셉니다. watch list를 내주지 않는 API 서버에는 종류마다 LIST 하나가 대신 갑니다. API 서버는 이것을 파드 수만큼 받습니다.
- k8s-service 파드 하나의 메모리는 1대일 때와 같고, 합은 파드 수만큼 늡니다.
- 각 k8s-service 파드는 자신의 informer를 사용해 Cluster View의 노드별 요약을 생성합니다. 모든 네임스페이스를 볼 수 있는 사용자에게 반환한 응답만 보관하며, 대상은 최대 256개 노드, 응답 크기는 총 8 MiB(파드당 약 300바이트)까지입니다. 파드 행은 저장하지 않습니다. 노드에 속한 파드가 바뀌지 않으면 각 k8s-service 파드는 노드별 요약을 한 번만 생성합니다.
- Prometheus 질의와 캐시는 k8s-service 파드별로 관리합니다. 결과는 `multicluster.queryCacheTTLSec`(30초) 동안 보관하고 API 서버 프록시를 거친 결과는 사용자별로 구분합니다. 최대 8 192개, 총 16 MiB까지 보관하며 한도를 넘으면 오래된 결과부터 삭제합니다. 만료된 결과도 삭제합니다.
- 동시에 들어온 요청은 k8s-service 파드마다 묶어서 읽습니다. 드로어의 이벤트, 노드의 파드, 타임라인과 이벤트 API의 이벤트, 타임라인의 롤아웃, Pods 화면 · 노드 지도 응답이 여기에 해당합니다. 한 파드에서는 진행 중인 읽기와 그사이에 들어온 요청을 위한 읽기를 합쳐 대략 두 번 읽습니다. 요청이 N대로 나뉘면 최대 약 2N번입니다. Timeline이 30초 들고 있는 두 쪽 이상의 읽기도 파드마다 따로라, N대면 30초에 최대 N번 읽습니다. 한 파드가 다시 읽는 동안에는 다른 파드가 이미 새로 읽은 목록 대신 최대 2분 지난 목록을 줄 수 있어, 새로고침한 뒤 읽은 시각이 더 이르게 보일 수 있습니다.
- 메모리와 동시 작업 수, 실시간 감시 수(`multicluster.wsMaxSubscriptions`)와 동시에 열 수 있는 감시 수(`multicluster.wsWatchOpeningConcurrency`)는 파드별로 제한합니다. 클러스터 요청 속도(`multicluster.clientQPS`)도 파드별 한도이므로 N대에서 보내는 총 요청 속도는 최대 N배입니다.
- Fleet → Resources의 읽기도 k8s-service 파드마다 제한합니다. 한 번에 클러스터 다섯 곳, 클러스터마다 두 건이고 Pod, Deployment, StatefulSet, DaemonSet이 함께 씁니다. 파드가 N개면 클러스터 하나가 이 읽기를 한 번에 2N건까지 받습니다. 네임스페이스로 제한된 사람의 읽기 하나는 네임스페이스 8곳까지의 LIST를 동시에 보냅니다.
- k8s-service 파드는 Admin → Clusters → Check의 답을 클러스터·관리자별로 30초 동안 자기 메모리에 둡니다([클러스터 요구사항 §1](cluster-requirements.md#1-권한rbac--모든-대상-클러스터)). 한 파드에 동시에 온 누름은 한 번의 실행입니다. 다른 파드로 간 누름은 클러스터에 다시 묻습니다(약 27회 요청, 많아야 약 50회). 한 관리자가 파드마다 누르면 30초 안에 파드 수만큼 곱해집니다. 배경에서 도는 일은 없습니다.
- 명령줄 등록의 일회용 코드(`auth.clusterRegisterCodes`)는 데이터베이스의 행(`cluster_register_codes`, 해시만)이고 도구가 보낸 kubeconfig는 비밀 저장소의 Secret이라, 도구·창·등록이 각각 다른 auth-service 파드에 닿을 수 있습니다. 코드의 상태는 조건이 붙은 문장 하나로 바뀌므로 동시에 온 두 요청 중 하나만 얻습니다. auth-service 파드가 들고 있는 것은 도구가 부르는 세 경로에 출처마다 보낸 요청 수(출처당 분당 30회, 기억하는 출처는 최대 10 000개이고 그 위의 출처는 하나의 수를 같이 씁니다)뿐이라 파드가 N개면 최대 N배입니다. 출처는 게이트웨이가 알려 주는 주소(`X-Real-IP`)라서, Ingress나 로드 밸런서 뒤에서 `gateway.trustedProxies`가 비어 있으면 모두가 Ingress 주소 하나가 되어 모든 도구가 auth-service 파드마다 분당 30회 한 칸을 같이 씁니다. 프록시를 적어 호출자를 나눠 세세요. 코드 모양을 갖춘 코드를 단 요청만 셉니다. 각 파드는 5분마다 락 없이 만료된 코드를 정리합니다. 만료된 코드의 Secret은 지우고(이미 없어도 오류가 아닙니다) 행은 만료 하루 뒤에 지웁니다.
- k8s-service는 파드마다 등록 클러스터별 차단기를 관리합니다. 클러스터가 응답하지 않으면 이미 보낸 읽기 요청은 응답 헤더를 `multicluster.clusterHeaderWaitSec`(20초)까지만 기다립니다. 클러스터에 도달하지 못한 요청이 `multicluster.breakerConsecutiveFails`번 발생하거나 60초 주기의 상태 확인이 실패하면 이후 요청에는 즉시 503을 반환합니다. 이 503은 응답한 연결을 닫으므로 게이트웨이의 다음 시도가 같은 파드에 묶이지 않습니다. 한 파드만 클러스터에 닿지 못하면 이어지는 시도가 다른 파드로 갈 수 있습니다. 차단기가 열린 동안 파드 하나가 `multicluster.breakerOpenSec`마다 요청 하나만 시험하므로 N대에서는 최대 N개를 보냅니다. 다른 클러스터에는 영향이 없습니다. 차단기가 열리기 전에는 그 클러스터를 읽는 요청마다 `multicluster.clusterHeaderWaitSec`(20초)를 다 기다릴 수 있습니다. 한 사람이 혼자 한 번에 하나씩 읽으면 `multicluster.breakerConsecutiveFails`(5)번에 닿기까지 약 100초(5 × 20초)가 걸리므로, 이때는 보통 약 한 주기(`multicluster.healthcheckIntervalSec`, 60초) 안에 오는 다음 상태 확인이 차단기를 먼저 엽니다.
- Loki Service 로그 저장소를 클러스터 API 서버 프록시로 조회할 때도 각 k8s-service 파드가 별도로 동시 요청 수를 제한합니다([클러스터 요구사항 §14](cluster-requirements.md#14-로그-저장소-로그-검색)). 클러스터마다 파드당 `features.logSearch.proxy.concurrency`(8)개이므로 API 서버가 받는 최대 요청 수는 8 × k8s-service 파드 수입니다. 두 대라면 16개입니다. 이 조회에는 API 서버 자체 요청 한도가 적용되지 않으므로 파드를 늘리면 파드별 값을 낮추세요. 요청을 받은 파드의 한도가 차면 다른 파드에 여유가 있어도 `features.logSearch.proxy.queueSeconds`(10초)까지 기다립니다.
- k8s-service는 파드마다 각 계정의 열린 터미널(파드 exec, 노드 셸)과 실시간 로그 수를 집계합니다. `multicluster.maxTerminalsPerAccount` 또는 `multicluster.maxFollowedLogsPerAccount`(각 20)를 초과하는 연결은 거부합니다. 파드 간에는 집계를 공유하지 않습니다. 연결을 받는 파드(k8s-service, `streams.enabled` 사용 시 k8s-service-stream)가 N대라면 Service의 분산 결과에 따라 한 계정에서 최대 N배까지 열 수 있습니다. 롤아웃, 축소, 노드 장애로 파드가 종료되면 실시간 로그는 남은 파드에 다시 연결하므로 한도를 넘는 연결은 거부됩니다. Dock에 내려 둔 터미널도 연결이 열려 있어 자리를 차지하고(브라우저 탭 하나에 최대 3개), 보이지 않는 로그 창은 자리를 차지하지 않습니다. 용량을 계획할 때는 N배가 아닌 파드 하나의 상한을 기준으로 삼으세요.
- 파드마다 모든 계정의 터미널과 실시간 로그를 합산해 `multicluster.maxStreamsPerServer`(443)를 넘는 연결을 거부합니다. 파드가 N대면 설치 전체에서 최대 N배까지 연결할 수 있습니다. 2026-11-22에 kind 노드에서 측정했을 때 스트림 하나가 파드 메모리를 약 0.37 MiB 사용했습니다. 상한을 약 1 160으로 높이면 512 Mi 파드는 메모리 한도에 도달할 수 있습니다. 차트에서 이 한도를 쓰는 서비스는 k8s-service-stream이고, k8s-service의 한도는 v0.8.2부터 768 Mi입니다. 파드가 종료되면 실시간 로그는 남은 파드로 다시 연결되며, 연결을 받는 파드의 상한을 적용합니다.
- 대시보드 질의 풀(k8s-service-query, `modules.dashboards.queryPool`)은 자기가 받는 읽기에 대해 k8s-service와 같은 파드별 상태를 둡니다. Prometheus 답 캐시(`multicluster.queryCacheTTLSec`)와 로그 검색 한도가 파드마다 따로입니다. 또 그 파드에서 사람마다 최근 1분의 Prometheus 읽기를 세므로(`perPersonPerMinute`, 240) 파드가 N개면 한 사람이 그 N배까지 읽을 수 있습니다. 이 파드는 informer와 상태 확인을 돌리지 않고 잠금도 잡지 않습니다. 로그 읽기 수(`logReadsPerMinute`, 60, 로그 검색 한도 대신)와 한 사람의 같은 로그 읽기의 감사 행 창(`logAuditWindowMinutes`)도 파드마다 셉니다. 파드가 N개면 한 사람의 읽기는 창마다 N행까지 남습니다.

## EKS에서 잰 것

t3.medium 온디맨드 노드 3대로 구성한 EKS 1.35 클러스터에서 측정했습니다. 내부 AWS Application Load Balancer가 트래픽을 파드 IP로 보냈고 AWS Load Balancer Controller 버전은 v3.6.2입니다. 별도 설정을 적은 항목 외에는 0.7.8 차트와 로드 밸런서의 기본값을 썼습니다. 게이트웨이의 `preStop` 대기도 5초였고 파드 준비 게이트는 사용하지 않았습니다.
같은 클러스터에서 0.7.7부터 올린 업그레이드의 숫자는 [0.7.7에서 0.7.8로 업그레이드](upgrade-0.7.8.md#2-업그레이드)에, `preStop` 기다림의 숫자는 [저절로 바뀌는 것](upgrade-0.7.8.md#4-저절로-바뀌는-것)에 있습니다.

- 노드 드레인: 2026-11-17에 2대 이상 띄울 수 있는 일곱 서비스를 2대씩과 그 PodDisruptionBudget으로 두고, 그 서비스마다 파드 하나씩과 Redis 파드가 있던 노드(차트 내장 PostgreSQL은 다른 노드에 있었음)를 `kubectl drain`으로 비우는 데 10초 걸렸고, PodDisruptionBudget이 막은 내보내기는 없었습니다. 노드를 비우고 그 인스턴스가 새 노드로 바뀌는 동안 로드 밸런서를 거친 요청 중 실패한 것은 없었고, 로드 밸런서를 거쳐 1초마다 `/healthz`와 대시보드 개요를 읽을 때 답이 없던 초는 없었으며, 실시간 목록은 1.1초 안에 다시 붙었습니다. 2026-11-21에 AWS Application Load Balancer 뒤의 다른 EKS 1.35 클러스터에서 같은 기본값으로 비웠을 때는 답이 없던 초가 4초 있었고, 로드 밸런서를 거친 요청이 실패했으며, 실시간 목록이 23.1초 끊겼습니다. 다만 그 노드에는 AWS Load Balancer Controller의 하나뿐인 파드(그 클러스터는 하나만 돌려 다시 뜰 때까지 대상이 갱신되지 않았고, 컨트롤러 Helm 차트의 기본 `replicaCount`는 2)와 CoreDNS, EBS CSI 컨트롤러, metrics-server 파드도 있었고, 게이트웨이 대상은 파드를 지운 뒤 38초가 지나서야 draining이 되었으므로 이 숫자는 기본값만의 결과가 아닙니다. `podShutdown.preStopSeconds: 25`와 등록 해제 지연 20초로 비웠을 때는 Kubeast 파드만 내보냈고, 게이트웨이 대상은 1초 안에 draining이 되었으며, 이런 일이 없었습니다. 두 설정은 [시작하기 전에](#시작하기-전에)의 게이트웨이 파드 교체로 견줍니다.
- HPA: k8s-service와 gateway에 차트의 autoscaling 기본값(파드 2~3개, CPU 80 %, `behavior` 비움)으로 HPA를 켜고, 클러스터 안의 클라이언트 32개가 240초 동안 gateway를 거쳐 목록을 읽자 둘 다 58초 안에 파드 3개가 되었고, 부하가 끝나고 337초 뒤 둘 다 2개로 돌아왔습니다. HPA를 켜자 위에 적은 대로 HPA가 처음 맞출 때까지 Deployment마다 파드가 하나가 되었고, 실시간 목록이 한 번 닫혔다가 1.2초 안에 다시 붙었습니다. 파드가 늘고 주는 동안에도, HPA를 켜고 끌 때도 로드 밸런서를 거친 요청 중 실패한 것은 없었습니다.

## 크기 표

2026-11-21에 [아키텍처](architecture.md#많은-사람이-큰-클러스터를-쓸-때)의 "많은 사람이 큰 클러스터를 쓸 때"와 같은 방식으로 측정했습니다. kind 노드 하나에 KWOK 파드 50 000개와 노드 1 001개를 두었습니다. 당시 k8s-service의 차트 메모리 한도는 512 Mi였으며 시험에도 같은 한도를 적용했습니다.
이 값으로 파드 수에 따른 차이를 비교할 수 있습니다. 실제 클러스터에서는 응답 시간이 달라집니다.
T3는 서로 다른 500명이 Dashboard, Pods, Cluster View를 6분 동안 켜 둔 뒤 그중 100명이 동시에 같은 화면들을 연 시험입니다. p95는 화면을 켜 둔 6분 동안 측정한 값입니다.
실시간 목록이 열린 채 파드를 갈아 끼운 T5에서 파드 하나의 최고 메모리는 파드가 1개, 2개, 3개일 때 각각 415, 356, 298 MiB였습니다.

| k8s-service 파드 | 파드당 메모리, 평소 / 바쁠 때 | 메모리 합 | API 서버가 Kubeast에 쥔 감시 수 | 500명 평소 사용 p95 | 업그레이드 중 200 이외의 응답 |
| --- | --- | --- | --- | --- | --- |
| 1 | 평소 p90 113 / 바쁠 때(T3) 최고 416 MiB | 416 MiB (T3 중 모든 파드 합이 가장 많던 한 초) | informer 7 · T3 동안 최고 1731 | 17 ms (T3) | 656개 중 0 (없음) |
| 2 | 평소 p90 112 · 109 / 바쁠 때(T3) 최고 322 · 289 MiB | 603 MiB (T3 중 모든 파드 합이 가장 많던 한 초) | informer 14 · T3 동안 최고 1738 | 31 ms (T3) | 730개 중 0 (없음) |
| 3 | 평소 p90 107 · 106 · 103 / 바쁠 때(T3) 최고 239 · 245 · 265 MiB | 736 MiB (T3 중 모든 파드 합이 가장 많던 한 초) | informer 21 · T3 동안 최고 1745 | 33 ms (T3) | 806개 중 0 (없음) |
