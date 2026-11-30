[English](../database-backup-restore.md) | **한국어**

# 데이터베이스: TLS, 백업과 복원

Kubeast는 오래 보존할 상태를 PostgreSQL 데이터베이스 하나에 저장합니다. 사용자, 역할, 등록한 클러스터, 채팅 세션과 메시지, 도구 승인, 모델 설정, 감사 로그가 여기에 들어갑니다.
이 문서는 서비스가 TLS로 이 데이터베이스에 접속하는 방법과, 차트가 기본으로 설치하는 클러스터 안 데이터베이스를 백업하고 복원하는 방법을 설명합니다.
아래 절차는 kind에서 덤프 → uninstall + PVC 삭제 → 재설치 → 복원 → 로그인, 행 수, 등록한 클러스터 확인 순서로 리허설했습니다. 그 리허설은 `pg_restore --clean --if-exists`로 했고, 스키마를 먼저 비우는 아래 명령은 PostgreSQL 18에서 0.7.5~0.7.9의 덤프로 돌려 보았습니다.

## 무엇이 어디에 있나 (What lives where)

| 데이터 | 위치 | 백업 수단 |
|---|---|---|
| 테이블(`services/pkg/dbmigrate/migrations` 참고) | PostgreSQL | `pg_dump` / 볼륨 스냅샷 |
| 관리자 비밀번호, JWT 서명 키 | Secret `kubeast-secrets`, `kubeast-auth-keys`(uninstall 후에도 유지) 또는 `secrets.existingSecret` / `auth.signingKey.existingSecret`으로 지정한 직접 만든 Secret | 그 Secret의 원천(ESO, sealed-secrets, …) — 데이터베이스 덤프에는 **들어 있지 않습니다** |
| 등록한 클러스터의 kubeconfig | auth-service가 릴리스 네임스페이스에 만드는 Secret(`clusters.kubeconfig_secret_name`). in-cluster(`self`) 모드에는 없습니다 | 위와 같음 — Secret 없이 데이터베이스 행만 복원하면 그 클러스터를 다시 등록해야 합니다 |
| LLM API 키 | `model_configs.api_key_secret_name`이 가리키는 Secret | 위와 같음 |

따라서 데이터베이스를 복원하면 사용자, 권한, 감사 이력, 채팅 이력, 클러스터 등록이 돌아옵니다. 데이터베이스 밖의 Secret은 각자의 원천(source of truth)에서 가져와야 합니다.

## 데이터베이스 TLS (TLS to the database)

모든 서비스는 URL 하나, `DATABASE_URL`을 읽습니다. Go 서비스(pgx)와 ai-service(asyncpg, `app/db_ssl.py`에서 변환) 모두 이 URL에 든 libpq `sslmode`·`sslrootcert`를 따릅니다.

| 값 | 효과 |
|---|---|
| `postgresql.sslMode: ""` (기본) | 파라미터를 붙이지 않으므로 드라이버 기본값 `prefer`가 적용됩니다. 서버가 TLS를 제공하면 TLS로, 아니면 평문으로 접속하고 인증서는 검증하지 않습니다. 파드 네트워크에서 쓰는 클러스터 안 데이터베이스에는 이것으로 충분합니다. |
| `postgresql.sslMode: require` | TLS를 강제하고, 인증서는 검증하지 않습니다 |
| `postgresql.sslMode: verify-full` + `postgresql.sslRootCert.secretName` | TLS로 접속하고, 그 Secret의 CA로 인증서 체인과 호스트 이름을 검증합니다. CA는 모든 데이터베이스 클라이언트 파드와 마이그레이션 Job의 `/etc/kubeast/db-ca/<key>`에 마운트됩니다 |

외부 데이터베이스(RDS for PostgreSQL) 예시입니다. RDS for PostgreSQL은 15 버전부터 `rds.force_ssl`이 기본으로 켜져 있습니다:

```yaml
postgresql:
  enabled: false
  externalHost: kubeast.abc123.ap-northeast-2.rds.amazonaws.com
  sslMode: verify-full
  sslRootCert:
    secretName: rds-ca          # kubectl create secret generic rds-ca --from-file=ca.crt=global-bundle.pem
    key: ca.crt
```

Kubeast는 `DATABASE_URL`에 든 사용자와 비밀번호로 접속합니다. RDS IAM 데이터베이스 인증(비밀번호 대신 짧게 쓰는 토큰)은 쓰지 않으므로, 데이터베이스 사용자에게 비밀번호를 주세요.

PgBouncer를 거친다면 session 풀링을 쓰거나 직접 연결하세요. k8s-service와 auth-service는 연결 하나에 잡은 세션 advisory lock으로 일을 맡을 서버 한 대를 고르는데, transaction 풀링에서는 그 잠금이 한 서버 세션에 남지 않습니다.

## 클러스터 안 데이터베이스 백업 (Backing up the in-cluster database)

서로 독립된 두 겹으로 백업합니다. 둘 다 쓰세요.

1. PVC `kubeast-postgres-data`의 **볼륨 스냅샷**. 차트는 uninstall할 때 이 PVC를 남깁니다(`postgresql.persistence.resourcePolicy: keep`). EKS에서는 EBS 볼륨에 AWS Backup 계획을 겁니다(태그로 선택, 매일, 보존 기간은 정책대로). 복원하면 고른 AZ에 *새* 볼륨이 생깁니다.
2. 서버에 들어 있는 `pg_dump`로 만드는 **논리 덤프**. 메이저 버전이 서버와 같아야 하고, `pg_restore`로 골라서 복원할 수 있도록 custom 포맷을 씁니다:

   ```bash
   kubectl -n <ns> exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-$(date -u +%Y%m%dT%H%M%SZ).dump
   ```

   덤프는 시작 시점의 일관된 스냅샷이며, 덤프하는 동안에도 서비스는 계속 동작합니다. 덤프는 클러스터 밖(object lock / 버전 관리를 켠 S3)에 보관하세요.

## 복원 (Restoring)

### 논리 덤프에서 복원 (리허설 완료)

새로 설치한 Kubeast에도, 덤프를 뜬 데이터베이스에도 같은 방법으로 복원합니다. 스키마를 먼저 비우므로 덤프가 지금 들어 있는 것을 대신합니다.

```bash
NS=<ns>
POD=$(kubectl -n $NS get pod -l app=postgres -o name | head -1)
# 1. 백업 파일이 있고 읽히는지 먼저 확인 (아무것도 바꾸지 않음). 실패하면 더 진행하지 않음
kubectl -n $NS exec -i $POD -c postgres -- pg_restore --list < kubeast-<stamp>.dump > /dev/null && echo "백업이 읽힘"
# 2. 쓰기를 하는 것을 모두 멈춤 (마이그레이션 Job이 있다면 이미 끝났음).
#    streams.enabled면 k8s-service-stream도 멈춤: 여기와 4번의 목록에 더함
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

복원한 뒤 다음을 확인하세요.

- 유실 **전** 비밀번호로 admin 로그인이 됩니다(비밀번호 해시가 덤프에 들어 있습니다).
- `auth_users` / `auth_audit_logs` / `clusters` 행 수가 원본과 같습니다.
- `GET /api/v1/clusters`가 등록한 클러스터를 돌려줍니다.
- 스키마 버전 테이블의 버전이 이전과 같습니다.

덤프가 **더 오래된** Kubeast에서 나왔다면(`goose_db_version`이 더 낮다면) 같은 명령으로 복원하면 되고, 빠진 마이그레이션은 auth-service가 부팅할 때 적용하거나(`MIGRATIONS_MODE=startup`) 다음 upgrade 때 hook Job이 적용합니다.

스키마를 먼저 비우세요. `pg_restore --clean --if-exists`만 쓰면 덤프에 든 것만 지웁니다. 더 새로운 Kubeast의 데이터베이스 위라면, 덤프에 없는 테이블이 덤프에 있는 테이블을 가리킬 때 가리켜지는 테이블이 교체되지 않고, pg_restore는 오류를 알리고 계속합니다. 0.7.7 이하의 덤프를 이 방법으로 0.7.8 이상의 데이터베이스에 복원하면 `ended_sign_ins`가 `auth_users`를 가리키고 있어 `auth_users`가 교체되지 않습니다.

### 볼륨 스냅샷에서 복원

1. 스냅샷을 postgres가 도는 노드 그룹과 같은 AZ의 새 볼륨으로 복원합니다(AWS Backup → "Restore to EBS volume").
2. 그 볼륨을 가리키는 PV를 만들고, 릴리스 네임스페이스에 그 PV에 묶인 PVC를 만듭니다.
3. 차트가 그 PVC를 쓰도록 지정하고 upgrade합니다:

   ```yaml
   postgresql:
     persistence:
       existingClaim: kubeast-postgres-restored
   ```

   그러면 차트는 자체 PVC를 렌더링하지 않고 지정한 PVC를 마운트합니다. 데이터 디렉터리 자체가 완전한 PostgreSQL 클러스터이므로 `pg_restore` 없이 서버가 그 디렉터리로 바로 시작합니다. 위와 같이 로그인과 행 수를 확인하세요.

## PostgreSQL 메이저 버전 올리기 (Upgrading the PostgreSQL major version)

PostgreSQL 서버는 메이저 버전이 다른 데이터 디렉터리로는 시작하지 않습니다("database files are incompatible with server"). 그래서 `images.postgres`를 새 메이저 버전으로 바꾸려면 데이터를 한 번 옮겨야 합니다. 옛 볼륨은 롤백용으로 남겨 두고 새 볼륨으로 옮깁니다(15 → 18로 리허설했습니다):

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

확인도 위와 같이 하세요.

롤백하려면 손대지 않은 옛 claim(`postgresql.persistence.existingClaim`)에 옛 이미지를 지정합니다. 옛 claim은 지울 때까지 남아 있습니다.

docker-compose에서는 다음 순서로 옮깁니다.

1. 같은 방법으로 덤프합니다(`docker compose exec postgres pg_dump …`).
2. `postgres_data` 볼륨을 따로 옮겨 둡니다.
3. 새 볼륨에서 새 이미지를 시작합니다.
4. `docker compose exec -T postgres pg_restore --clean --if-exists --no-owner -U kubeast -d kubeast < kubeast-before-upgrade.dump`로 복원합니다.

## 보존 기간 (Retention)

감사 행과 AI 대화는 기간을 정하지 않으면 계속 보관합니다. `0`은 그 종류를 계속 보관한다는 뜻입니다.
검토 서명과 알림 조사는 기본 기간이 있어서(아래 표), 스키마 소유자인 auth-service는 어느 설치에서나 부팅할 때 한 번, 그 뒤 24시간마다 지웁니다. 네 기간이 모두 `0`이면 돌지 않습니다.
실행할 때마다 감사 액션 `admin.retention.purge`를 남깁니다(actor `system`, `after`에 기간, 기준 시각, 지운 개수).
`retention.chatDays`를 정하면 session-service가 같은 주기로 AI 채팅을 지우고 같은 액션으로 채팅 기간의 칸을 담은 자기 행을 남기므로, 그 기간을 정한 날에는 두 서비스의 행이 하나씩 남습니다.
기간마다 따로 지웁니다. 실패한 기간은 `after.failed_windows`에 이름이 남고 레코드가 `failure`가 되며, 뒤의 기간은 그대로 지웁니다.
한 번에 많아야 5000행씩 나눠 지웁니다(대화는 5000개와 그 메시지를 한 트랜잭션에서). 한 묶음이 데이터베이스의 문장 제한 시간(`postgresql.sessionLimits.statementTimeoutMs`, 30초)에 걸리면 되돌리고, 같은 실행이 절반으로 줄여 이어 갑니다.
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

감사 보존 기간은 적용받는 규제 기준에 맞춰 정하세요. 예를 들어 한국의 개인정보의 안전성 확보조치 기준은 접속기록을 최소 1년, 일부 처리자에게는 2년 보관하도록 요구합니다. auth-service나 session-service의 replica가 둘 이상이면 replica마다 자기 하루 주기로 삭제를 실행하되, 서비스마다 한 번에 하나씩만 돕니다. 실행은 감사 레코드를 쓸 때까지 그 서비스의 PostgreSQL advisory lock을 쥐고, 다른 replica가 도는 동안 차례가 온 replica는 그 차례를 건너뜁니다. 다른 replica가 먼저 돌았으면 지울 것이 없으므로 감사 레코드는 replica마다 하루에 많아야 하나이고, 한 실행의 개수가 두 레코드에 나뉘지 않습니다.
