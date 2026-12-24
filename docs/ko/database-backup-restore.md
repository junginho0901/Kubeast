[English](../database-backup-restore.md) | **한국어**

# 데이터베이스: TLS, 백업과 복원

Kubeast는 장기간 보관할 데이터를 PostgreSQL 데이터베이스 하나에 저장합니다. 사용자, 역할, 등록한 클러스터, 채팅 세션과 메시지, 도구 승인, 모델 설정, 감사 로그가 여기에 들어갑니다.
서비스의 데이터베이스 연결에는 TLS를 설정할 수 있습니다. 아래 백업과 복원 절차는 차트가 기본으로 설치하는 클러스터 안 데이터베이스를 기준으로 합니다.
kind에서 덤프를 만든 뒤 uninstall하고 PVC를 삭제했습니다. 다시 설치해 `pg_restore --clean --if-exists`로 복원한 다음 로그인, 행 수, 등록한 클러스터를 확인했습니다. 아래처럼 스키마를 먼저 비우는 명령은 PostgreSQL 18에서 0.7.5~0.7.9의 덤프로 확인했습니다.

## 무엇이 어디에 있나 (What lives where)

| 데이터 | 위치 | 백업 수단 |
|---|---|---|
| 테이블(`services/pkg/dbmigrate/migrations` 참고) | PostgreSQL | `pg_dump` / 볼륨 스냅샷 |
| 관리자 비밀번호, JWT 서명 키 | Secret `kubeast-secrets`, `kubeast-auth-keys`(uninstall 후에도 유지) 또는 `secrets.existingSecret` / `auth.signingKey.existingSecret`으로 지정한 직접 만든 Secret | 해당 Secret의 원천(ESO, sealed-secrets, …) — 데이터베이스 덤프에는 **들어 있지 않습니다** |
| 등록한 클러스터의 kubeconfig | auth-service가 릴리스 네임스페이스에 만드는 Secret(`clusters.kubeconfig_secret_name`). in-cluster(`self`) 모드에는 없습니다 | 위와 같음 — Secret 없이 데이터베이스만 복원하면 등록한 클러스터를 다시 등록해야 합니다 |
| LLM API 키 | `model_configs.api_key_secret_name`이 가리키는 Secret | 위와 같음 |

데이터베이스를 복원하면 사용자와 권한, 감사 및 채팅 이력, 클러스터 등록 정보까지 복구됩니다. 데이터베이스에 저장하지 않는 Secret은 원본을 관리하는 곳(source of truth)에서 따로 가져오세요.

## 데이터베이스 TLS (TLS to the database)

모든 서비스는 `DATABASE_URL`에서 접속 주소를 읽습니다. Go 서비스(pgx)와 ai-service(asyncpg) 모두 URL에 지정한 libpq `sslmode`와 `sslrootcert`를 따릅니다. ai-service에서는 `app/db_ssl.py`가 설정을 변환합니다.

| 값 | 효과 |
|---|---|
| `postgresql.sslMode: ""` (기본) | 파라미터를 붙이지 않으므로 드라이버 기본값 `prefer`가 적용됩니다. 서버가 TLS를 제공하면 TLS로, 아니면 평문으로 접속하고 인증서는 검증하지 않습니다. 파드 네트워크에서 쓰는 클러스터 안 데이터베이스에는 이것으로 충분합니다. |
| `postgresql.sslMode: require` | TLS를 강제하고, 인증서는 검증하지 않습니다 |
| `postgresql.sslMode: verify-full` + `postgresql.sslRootCert.secretName` | TLS로 접속하고, 지정한 Secret의 CA로 인증서 체인과 호스트 이름을 검증합니다. CA는 모든 데이터베이스 클라이언트 파드와 마이그레이션 Job의 `/etc/kubeast/db-ca/<key>`에 마운트됩니다 |

예시: 외부 데이터베이스로 RDS for PostgreSQL을 쓸 때의 설정입니다. 버전 15부터는 `rds.force_ssl`이 기본으로 켜져 있습니다.

```yaml
postgresql:
  enabled: false
  externalHost: kubeast.abc123.ap-northeast-2.rds.amazonaws.com
  sslMode: verify-full
  sslRootCert:
    secretName: rds-ca          # kubectl create secret generic rds-ca --from-file=ca.crt=global-bundle.pem
    key: ca.crt
```

Kubeast는 `DATABASE_URL`에 지정한 사용자 이름과 비밀번호로 접속합니다. 비밀번호 대신 단기 토큰을 쓰는 RDS IAM 데이터베이스 인증은 지원하지 않으므로 데이터베이스 사용자에게 비밀번호를 설정하세요.

PgBouncer를 거친다면 session 풀링을 쓰거나 직접 연결하세요. k8s-service와 auth-service는 연결 하나에 잡은 세션 advisory lock으로 작업할 서버 한 대를 고릅니다. transaction 풀링에서는 잠금이 한 서버 세션에 남지 않습니다.

## 클러스터 안 데이터베이스 백업 (Backing up the in-cluster database)

볼륨 스냅샷과 논리 덤프는 복구할 수 있는 범위가 다릅니다. 백업할 때는 두 가지를 모두 준비하세요.

1. PVC `kubeast-postgres-data`의 볼륨 스냅샷을 만드세요. 차트는 uninstall할 때 이 PVC를 남깁니다(`postgresql.persistence.resourcePolicy: keep`). EKS에서는 AWS Backup 계획에서 태그로 EBS 볼륨을 선택해 매일 백업하고 정책에 따라 보존 기간을 정합니다. 복원하면 고른 AZ에 *새* 볼륨이 생깁니다.
2. 서버에 들어 있는 `pg_dump`로 논리 덤프를 만드세요. 메이저 버전은 서버와 같아야 합니다. `pg_restore`로 필요한 항목만 골라 복원할 수 있도록 custom 포맷을 쓰세요.

   ```bash
   kubectl -n <ns> exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-$(date -u +%Y%m%dT%H%M%SZ).dump
   ```

   덤프에는 시작 시점의 데이터가 일관된 상태로 담기며 그동안에도 서비스는 계속 동작합니다. 덤프 파일은 클러스터 밖에서 object lock / 버전 관리를 켠 S3에 보관하세요.

## 복원 (Restoring)

### 논리 덤프에서 복원 (리허설 완료)

새로 설치한 Kubeast와 덤프를 만든 데이터베이스 모두 같은 순서로 복원합니다. 먼저 스키마를 비우므로 복원이 끝나면 기존 데이터는 덤프의 내용으로 바뀝니다.

```bash
NS=<ns>
POD=$(kubectl -n $NS get pod -l app=postgres -o name | head -1)
# 1. 백업 파일이 있고 읽히는지 먼저 확인 (아무것도 바꾸지 않음). 실패하면 더 진행하지 않음
kubectl -n $NS exec -i $POD -c postgres -- pg_restore --list < kubeast-<stamp>.dump > /dev/null && echo "백업이 읽힘"
# 2. 쓰기를 하는 것을 모두 멈춤 (마이그레이션 Job이 있다면 이미 끝났음).
#    streams.enabled면 k8s-service-stream도, modules.dashboards.enabled면 dashboards-service도 멈춤:
#    여기와 4번의 목록에 더함
for d in auth-service session-service k8s-service ai-service model-config-controller-go; do
  kubectl -n $NS scale deploy/$d --replicas=0
done
# 3. 스키마를 비우고 그 안에 복원 (지금 데이터베이스에 든 것은 사라짐)
kubectl -n $NS exec -i $POD -c postgres -- psql -U kubeast -d kubeast -v ON_ERROR_STOP=1 -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
kubectl -n $NS exec -i $POD -c postgres -- pg_restore --exit-on-error --no-owner -U kubeast -d kubeast < kubeast-<stamp>.dump
# 4. 서비스 시작: auth-service가 덤프에 없는 마이그레이션을 적용함
for d in auth-service session-service k8s-service ai-service model-config-controller-go; do
  kubectl -n $NS scale deploy/$d --replicas=1
done
```

복원이 끝난 뒤에는 다음 항목을 확인하세요.

- 덤프에는 비밀번호 해시도 들어 있으므로 데이터 유실 전에 쓰던 비밀번호로 admin 계정에 로그인할 수 있어야 합니다.
- `auth_users` / `auth_audit_logs` / `clusters` 행 수가 원본과 같습니다.
- `GET /api/v1/clusters`가 등록한 클러스터를 돌려줍니다.
- 스키마 버전 테이블의 버전이 이전과 같습니다.

이전 버전의 Kubeast에서 만든 덤프도 `goose_db_version`이 더 낮을 뿐 복원 명령은 같습니다. `MIGRATIONS_MODE=startup`이면 auth-service가 시작할 때 남은 마이그레이션을 적용합니다. 그 밖에는 다음 upgrade 때 hook Job이 적용합니다.

스키마를 먼저 비우세요. `pg_restore --clean --if-exists`만 실행하면 덤프에 포함된 객체만 지웁니다. 복원 대상의 Kubeast 버전이 더 높으면 덤프에 없는 테이블이 덤프에 포함된 테이블을 참조할 수 있습니다. 이 경우 pg_restore는 참조 대상 테이블을 교체하지 못하고 오류를 기록한 뒤 계속 진행합니다. 0.7.7 이하의 덤프를 0.7.8 이상의 데이터베이스에 이 방식으로 복원하면 `ended_sign_ins`가 `auth_users`를 참조하므로 `auth_users`가 교체되지 않습니다.

### 볼륨 스냅샷에서 복원

1. 스냅샷을 postgres가 도는 노드 그룹과 같은 AZ의 새 볼륨으로 복원합니다(AWS Backup → "Restore to EBS volume").
2. 복원한 볼륨을 가리키는 PV를 만들고, 릴리스 네임스페이스에 해당 PV에 묶인 PVC를 만듭니다.
3. 차트가 그 PVC를 쓰도록 지정하고 upgrade합니다:

   ```yaml
   postgresql:
     persistence:
       existingClaim: kubeast-postgres-restored
   ```

   차트는 자체 PVC를 렌더링하지 않고 지정한 PVC를 마운트합니다. 데이터 디렉터리가 완전한 PostgreSQL 클러스터이므로 `pg_restore` 없이 서버가 해당 디렉터리에서 바로 시작합니다. 앞의 절차대로 로그인과 행 수를 확인하세요.

## PostgreSQL 메이저 버전 올리기 (Upgrading the PostgreSQL major version)

PostgreSQL은 메이저 버전이 다른 데이터 디렉터리를 열면 "database files are incompatible with server" 오류를 내고 시작하지 않습니다. `images.postgres`의 메이저 버전을 올릴 때는 기존 볼륨을 롤백용으로 보관하고 데이터를 새 볼륨으로 옮기세요. 다음 절차는 15에서 18로 올리면서 확인했습니다.

```bash
NS=<ns>
# 1. 돌고 있는 서버로 덤프
kubectl -n $NS exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-upgrade.dump
# 2. 새 claim (크기와 StorageClass는 지금 것과 같게)
kubectl -n $NS apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: kubeast-postgres-data-new}
spec: {accessModes: [ReadWriteOnce], resources: {requests: {storage: 5Gi}}}
EOF
# 3. 새 이미지로 그 claim에 upgrade: 새 서버가 빈 볼륨을 초기화함
helm upgrade kubeast <chart> -n $NS --reset-then-reuse-values \
  --set images.postgres=<new image> --set postgresql.persistence.existingClaim=kubeast-postgres-data-new
# 4. 위 "논리 덤프에서 복원"처럼 복원: 쓰는 서비스를 멈추고, 스키마를 비우고, pg_restore, 다시 시작
```

복원이 끝나면 앞의 확인 절차를 따르세요.

롤백할 때는 `postgresql.persistence.existingClaim`으로 보관해 둔 claim을 지정하고 이전 이미지를 사용하세요. 기존 claim은 직접 삭제할 때까지 남습니다.

docker-compose에서는 다음 순서로 옮깁니다.

1. 같은 방법으로 덤프합니다(`docker compose exec postgres pg_dump …`).
2. `postgres_data` 볼륨을 따로 옮겨 둡니다.
3. 새 볼륨에서 새 이미지를 시작합니다.
4. `docker compose exec -T postgres pg_restore --clean --if-exists --no-owner -U kubeast -d kubeast < kubeast-before-upgrade.dump`로 복원합니다.

## 보존 기간 (Retention)

감사 로그와 AI 대화는 보존 기간을 정하지 않으면 계속 보관합니다. 기간을 `0`으로 설정한 항목도 계속 보관합니다.
검토 서명과 알림 조사에는 아래 표의 기본 기간이 있습니다. 스키마 소유자인 auth-service는 부팅할 때 한 번 정리하고, 이후 24시간마다 보존 기간이 지난 데이터를 지웁니다. 네 기간이 모두 `0`이면 정리를 실행하지 않습니다.
정리할 때마다 감사 액션 `admin.retention.purge`를 남깁니다. actor는 `system`이고 `after`에는 보존 기간, 기준 시각, 삭제한 개수를 기록합니다.
`retention.chatDays`를 설정하면 session-service도 같은 주기로 AI 채팅을 삭제합니다. session-service는 같은 감사 액션에 채팅 보존 기간을 기록합니다. 따라서 채팅 보존 기간이 설정된 날에는 두 서비스가 각각 감사 기록을 하나씩 남깁니다.
기간별 정리는 서로 독립적으로 실행합니다. 한 기간의 정리에 실패하면 이름을 `after.failed_windows`에 남기고 레코드를 `failure`로 기록한 뒤, 다음 기간의 정리는 계속합니다.
한 번에 삭제하는 데이터는 최대 5000행입니다. 대화는 최대 5000개까지 관련 메시지와 함께 한 트랜잭션에서 삭제합니다. 삭제 중 데이터베이스의 구문 실행 제한 시간(`postgresql.sessionLimits.statementTimeoutMs`, 30초)을 넘기면 처리 중인 묶음을 롤백합니다. 같은 정리 작업에서 묶음 크기를 절반으로 줄여 계속 삭제합니다.
비워진 공간은 PostgreSQL의 autovacuum이 다시 쓰며, 파일 크기는 줄지 않습니다.

| 값 | env | 지우는 것 |
|---|---|---|
| `retention.auditDays` (0) | `RETENTION_AUDIT_DAYS` | N일보다 오래된 `auth_audit_logs` 행. 각 레코드의 stdout 사본(`audit.stdout` 참고)이 로그 파이프라인에 그쪽 보존 기간만큼 남으므로, 데이터베이스가 유일한 사본은 아닙니다. `audit.sinks`가 있으면 싱크가 아직 보내지 않은 행은 보낼 때까지 지우지 않습니다. N일보다 오래된, 이미 끝난 세션 기록(`session_recordings`, `database` 저장소면 그 조각까지)도 지워져 콘솔 목록에서 빠집니다. S3나 파일에 있는 기록은 그 저장소의 수명주기가 지울 때까지 남습니다. |
| `retention.chatDays` (0) | `RETENTION_CHAT_DAYS` | 마지막 활동(`sessions.updated_at`)이 N일보다 오래된 AI 채팅 세션과 그 메시지·컨텍스트, 그리고 N일보다 오래된 도구 승인 요청. 승인 결정은 이미 감사 레코드로 남아 있고, 아직 `approved`라 그 호출의 결과 행이 없는 승인은 session-service의 `admin.retention.purge` 행에 `open_approvals`로 남습니다. 지운 계정의 대화와 등록을 뺀 클러스터의 대화는 이 기간이 지날 때까지 남습니다. |
| `retention.reviewDays` (1095) | `RETENTION_REVIEW_DAYS` | N일보다 오래된 검토 서명과 그 안에 저장한 보고서. 접근 권한 검토(`access_reviews`)와 클러스터 위생 점검(`hygiene_reviews`)입니다. |
| `retention.investigationDays` (90) | `RETENTION_INVESTIGATION_DAYS` | 받은 지 N일이 지난 알림 조사(`alert_investigations`, 보고서가 파드 로그를 인용할 수 있음)와 마지막으로 받은 지 N일이 지난 Alerts 받은편지함 행(`alert_inbox`). |

예시 — 접속 기록은 1년, 채팅은 6개월 보존:

```yaml
retention:
  auditDays: 365
  chatDays: 180
```

감사 보존 기간은 적용받는 규제 기준에 맞춰 정하세요. 예를 들어 한국의 개인정보의 안전성 확보조치 기준은 접속기록을 최소 1년, 일부 처리자에게는 2년 보관하도록 요구합니다. auth-service나 session-service의 replica가 둘 이상이어도 서비스별 정리는 한 번에 하나의 replica만 실행합니다. 실행 중인 replica는 감사 레코드를 쓸 때까지 해당 서비스의 PostgreSQL advisory lock을 유지하고, 다른 replica가 이미 실행 중이면 차례가 온 replica는 건너뜁니다. 다른 replica가 먼저 정리했다면 삭제할 데이터가 없으므로 replica별 감사 레코드는 하루에 최대 하나이고, 한 실행의 삭제 수가 여러 레코드로 나뉘지 않습니다.
