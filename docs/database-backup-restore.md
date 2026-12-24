**English** | [한국어](ko/database-backup-restore.md)

# Database: TLS, backup and restore

One PostgreSQL database holds Kubeast's users, roles, registered clusters, chat sessions and messages, tool approvals, model configs and audit log. You can use TLS for service connections to PostgreSQL. By default the chart installs PostgreSQL in the cluster, where you can back it up and restore it.

In the kind rehearsal, we dumped the database, uninstalled Kubeast, deleted the PVC, reinstalled and restored the dump. We checked login, row counts and cluster registrations afterward. That run used `pg_restore --clean --if-exists`. The restore commands below empty the schema first. They were tested on PostgreSQL 18 with dumps from 0.7.5 to 0.7.9.

## What lives where

| Data | Where | Backed up by |
|---|---|---|
| Tables (see `services/pkg/dbmigrate/migrations`) | PostgreSQL | `pg_dump` / volume snapshot |
| Admin password, JWT signing keys | Secrets `kubeast-secrets`, `kubeast-auth-keys` (kept on uninstall; or your own via `secrets.existingSecret` / `auth.signingKey.existingSecret`) | your Secret source (ESO, sealed-secrets, …) — **not** in the database dump |
| kubeconfigs of registered clusters | Secrets created by auth-service in the release namespace (`clusters.kubeconfig_secret_name`); in-cluster (`self`) mode has none | same — a restored database row without its Secret needs the cluster re-registered |
| LLM API keys | Secret named by `model_configs.api_key_secret_name` | same |

Restoring the database recovers users, permissions, audit history, chat history and cluster registrations. Restore the corresponding Secrets separately from the source that manages them.

## TLS to the database

All services read `DATABASE_URL`. Set libpq's `sslmode` and `sslrootcert` in that URL. The Go services use pgx, and ai-service translates those settings for asyncpg in `app/db_ssl.py`.

| values | effect |
|---|---|
| `postgresql.sslMode: ""` (default) | no parameter → the drivers' default `prefer`: TLS if the server offers it, otherwise plaintext, no certificate verification. Fine for the in-cluster database on the pod network. |
| `postgresql.sslMode: require` | TLS mandatory, certificate not verified |
| `postgresql.sslMode: verify-full` + `postgresql.sslRootCert.secretName` | TLS, certificate chain and host name verified against the CA in that Secret (mounted at `/etc/kubeast/db-ca/<key>` in every database client pod and the migration Job) |

External database example (RDS for PostgreSQL, where `rds.force_ssl` is on by
default from version 15):

```yaml
postgresql:
  enabled: false
  externalHost: kubeast.abc123.ap-northeast-2.rds.amazonaws.com
  sslMode: verify-full
  sslRootCert:
    secretName: rds-ca          # kubectl create secret generic rds-ca --from-file=ca.crt=global-bundle.pem
    key: ca.crt
```

Kubeast connects using the username and password in `DATABASE_URL`. Give the database user a password even on RDS. Kubeast does not use RDS IAM database authentication with short-lived tokens.

Behind PgBouncer, use session pooling or connect directly. k8s-service and auth-service each elect a replica for a job by holding a session advisory lock on one connection. Transaction pooling can move that connection between server sessions.

## Backing up the in-cluster database

Two independent layers; use both.

1. **Volume snapshot** of the PVC `kubeast-postgres-data` (the chart keeps it on
   uninstall, `postgresql.persistence.resourcePolicy: keep`). On EKS: AWS Backup
   plan on the EBS volume (tag-based selection, daily, retention per your
   policy). Restores create a *new* volume in the AZ you choose.
2. **Logical dump** with the server's own `pg_dump` (same major version, custom
   format so `pg_restore` can restore selectively):

   ```bash
   kubectl -n <ns> exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-$(date -u +%Y%m%dT%H%M%SZ).dump
   ```

   The dump is a consistent snapshot taken at the start; the services keep
   running. Store it outside the cluster (S3 with object lock / versioning).

## Restoring

### From a logical dump (rehearsed)

The dump takes the place of what the database holds, in a fresh install or over
the database it came from: the schema is emptied first.

```bash
NS=<ns>
POD=$(kubectl -n $NS get pod -l app=postgres -o name | head -1)
# 1. the backup is there and reads (this changes nothing); do not go on if it fails
kubectl -n $NS exec -i $POD -c postgres -- pg_restore --list < kubeast-<stamp>.dump > /dev/null && echo "the backup reads"
# 2. stop everything that writes (the migration Job, if any, has already run);
#    with streams.enabled, k8s-service-stream too, and with modules.dashboards.enabled, dashboards-service:
#    add them to the list here and in 4
for d in auth-service session-service k8s-service ai-service model-config-controller-go; do
  kubectl -n $NS scale deploy/$d --replicas=0
done
# 3. empty the schema, then restore into it: what the database holds now is gone
kubectl -n $NS exec -i $POD -c postgres -- psql -U kubeast -d kubeast -v ON_ERROR_STOP=1 -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
kubectl -n $NS exec -i $POD -c postgres -- pg_restore --exit-on-error --no-owner -U kubeast -d kubeast < kubeast-<stamp>.dump
# 4. start the services; auth-service applies the migrations the dump does not hold
for d in auth-service session-service k8s-service ai-service model-config-controller-go; do
  kubectl -n $NS scale deploy/$d --replicas=1
done
```

Check that:

- admin login works with the password from **before** the loss (it is in the
  dump, hashed);
- `auth_users` / `auth_audit_logs` / `clusters` counts match the source;
- `GET /api/v1/clusters` lists the registrations;
- the schema version table shows the same versions as before.

Use the same restore commands for a dump from an older Kubeast release with a lower `goose_db_version`. auth-service applies the missing migrations at startup with `MIGRATIONS_MODE=startup`. If you use the hook Job, it applies them at the next upgrade.

Empty the schema before restoring. `pg_restore --clean --if-exists` only drops objects included in the dump. A newer database can contain another table that references one of those objects and prevents pg_restore from replacing it. pg_restore reports the error and continues. For example, restoring a dump from 0.7.7 or earlier over a database from 0.7.8 or later leaves `auth_users` in place because `ended_sign_ins` refers to it.

### From a volume snapshot

1. Restore the snapshot to a new volume (AWS Backup → "Restore to EBS volume",
   same AZ as the node group that runs postgres).
2. Create a PV pointing at it and a PVC bound to that PV in the release
   namespace.
3. Point the chart at it and upgrade:

   ```yaml
   postgresql:
     persistence:
       existingClaim: kubeast-postgres-restored
   ```

    The chart stops rendering its PVC and mounts the one you supplied. PostgreSQL starts directly from the snapshot's complete data directory, so you can skip `pg_restore`. Repeat the login and row-count checks.

## Upgrading the PostgreSQL major version

A PostgreSQL server cannot open a data directory from another major version. It reports "database files are incompatible with server". When changing `images.postgres` to a new major version, migrate the data once to a new volume. Keep the old volume for rollback. The rehearsal upgraded from 15 to 18.

```bash
NS=<ns>
# 1. dump with the running server
kubectl -n $NS exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-upgrade.dump
# 2. a new claim (size and StorageClass as the current one)
kubectl -n $NS apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: kubeast-postgres-data-new}
spec: {accessModes: [ReadWriteOnce], resources: {requests: {storage: 5Gi}}}
EOF
# 3. upgrade onto it with the new image: the new server initializes the empty volume
helm upgrade kubeast <chart> -n $NS --reset-then-reuse-values \
  --set images.postgres=<new image> --set postgresql.persistence.existingClaim=kubeast-postgres-data-new
# 4. restore as in "From a logical dump" above: stop the writers, empty the schema, pg_restore, start them
```

Do the same checks.

- **Rollback**: the old image with the old claim
  (`postgresql.persistence.existingClaim`), untouched. The old claim stays
  until you delete it.
- **docker-compose**: dump the same way (`docker compose exec postgres
  pg_dump …`), move the `postgres_data` volume aside, start the new image on a new
  one, and restore with `docker compose exec -T postgres pg_restore --clean
  --if-exists --no-owner -U kubeast -d kubeast < kubeast-before-upgrade.dump`.

## Retention

Audit rows and AI conversations are kept forever unless you set a window; `0`
keeps a kind forever. Sign-offs and alert investigations have a window by
default (the table below), so auth-service (the schema owner) purges on every
install, once at boot and then every 24 hours, and records every run as the
audit action `admin.retention.purge` (actor `system`, with the windows, cutoffs
and deleted counts in `after`). With `retention.chatDays` set, session-service
purges the AI chats on the same schedule and records its runs with the same
action and the chat window's fields, so a day with that window set has a row
from each service. With all four windows `0` nothing runs.
Each window runs on its own: one that fails is named in `after.failed_windows`
and makes the record a `failure`, and the windows after it still delete.
Rows go in batches of at most 5000 (5000 conversations, each with its messages,
in one transaction). A batch that reaches the database's statement limit
(`postgresql.sessionLimits.statementTimeoutMs`, 30 s) is rolled back, and the
same run goes on with half as many. PostgreSQL's autovacuum reuses the freed
space; the files do not shrink.

| values | env | deletes |
|---|---|---|
| `retention.auditDays` (0) | `RETENTION_AUDIT_DAYS` | `auth_audit_logs` rows older than N days. The stdout copy of each record (see `audit.stdout`) stays in your log pipeline under its own retention, so the database is not the only copy. With `audit.sinks`, rows a sink has not sent yet are kept until it has. Finished session recordings (`session_recordings`, and their parts with the `database` store) older than N days go too, so they leave the console list; recordings in S3 or files stay until the store's own lifecycle removes them. |
| `retention.chatDays` (0) | `RETENTION_CHAT_DAYS` | AI chat sessions whose last activity (`sessions.updated_at`) is older than N days, with their messages and contexts, and tool approval requests older than N days (their decisions are already audit records; one still `approved`, whose call had no outcome row written, is named in session-service's `admin.retention.purge` row as `open_approvals`). Conversations of a deleted account or of a cluster that was removed stay until this window deletes them. |
| `retention.reviewDays` (1095) | `RETENTION_REVIEW_DAYS` | Sign-offs older than N days, with the report saved in each: access reviews (`access_reviews`) and cluster hygiene reviews (`hygiene_reviews`). |
| `retention.investigationDays` (90) | `RETENTION_INVESTIGATION_DAYS` | Alert investigations received more than N days ago (`alert_investigations`; a report can quote pod logs) and Alerts inbox rows last received more than N days ago (`alert_inbox`). |

Example — access-log retention of one year and six months for chat:

```yaml
retention:
  auditDays: 365
  chatDays: 180
```

Pick the audit window from your regulatory baseline (for example, Korea's
personal-information safety standard requires access records to be kept for
at least one year, two years for some processors). With more than one replica
of auth-service or session-service, each replica purges on its own daily
schedule, one at a time per service: a run holds that service's PostgreSQL
advisory lock until its audit record is written, and a replica whose turn
comes while another runs skips that turn. A run after another replica's finds
nothing left, so there is at most one audit record per replica per day, and
one run's counts are never split over two records.
