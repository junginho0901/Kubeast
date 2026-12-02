**English** | [한국어](ko/upgrade-0.8.2.md)

# Upgrading from 0.8.1 to 0.8.2

You can keep your current chart values. Both new AI switches are off by default, so the AI answers as it did in 0.8.1. See [5](#5-turning-the-ai-changes-on) for what each switch changes and how to enable it. If your role lets you upgrade a Helm release through Kubeast but lacks permission to delete the release's Secrets, the upgrade fails once the release exceeds 10 revisions ([1.4](#14-helm-releases-kubeast-upgrades)). Check scripts and tests that locate console elements by their English text ([1.5](#15-scripts-and-tests-that-read-the-screens-english-text)). If your nodes use an image mirror or allow list, add the new gateway image before upgrading ([1.6](#16-the-gateways-new-image)).

When upgrading from 0.8.1 to 0.8.2, check the prerequisites first. The sections below cover automatic and one-time changes, new values, how to disable the AI changes and how to roll back.
Use the upgrade command in [Getting started](getting-started.md#upgrade) with `--version 0.8.2`.
Each item names the pull request that made the change.

The examples use release `kubeast` in namespace `kubeast`. Substitute your release name and namespace.

## In short

- Run the dry run in [1.2](#12-rehearse-with-a-dry-run) first. It runs every check that could stop the upgrade without changing anything.
- If you run 0.8.0 or earlier, upgrade to 0.8.1 first ([1.1](#11-where-you-are)).
- `ai.logReadWhole` and `ai.causeMode` are new. Both are off by default, even if you keep your 0.8.1 values. With both off, the AI tools, prompts and answers are the same as in 0.8.1 ([3](#3-values-you-must-change), #1218, #1220, #1221, #1222).
- Set either switch to `true` to enable it. The first lets the AI read a pod's whole log. The second uses cause question mode for questions about why something fails and for every alert investigation. In that mode, the AI reads more and Kubeast checks its answer against its tool calls ([5](#5-turning-the-ai-changes-on), #1218, #1220).
- For a cause question in AI Chat with an API key, this mode uses your permissions to gather an incident brief before the first model call. AI Chat weighs hypotheses, and Kubeast checks them against the tool calls. You can choose the model that writes the answer in Admin → AI Models under the cause conclusion setting ([5](#5-turning-the-ai-changes-on), #1219).
- When `ai.causeMode` is on, k8s-service serves the timeline changes routes for the incident brief even if `ai.timelineChanges` is off. These routes use the permissions of the person asking. They report what changed and when, without returning any values ([5](#5-turning-the-ai-changes-on), #1219).
- The ConfigMap has three new lines. The pods that read it roll once for this change, as they do for their new images ([3](#3-values-you-must-change)).
- The k8s-service memory limit increases to `768Mi` from `512Mi`. You get the new limit even if you keep your 0.8.1 values, unless those values specify a limit ([3](#3-values-you-must-change), #1221).
- When Kubeast upgrades or rolls back a Helm release, it keeps 10 revisions and deletes the oldest ones ([1.4](#14-helm-releases-kubeast-upgrades), #1215).
- The console now uses sentence case for English text ([1.5](#15-scripts-and-tests-that-read-the-screens-english-text), #1215).
- Migration 00036 upgrades the database from schema 35 to 36. It adds the `shared_watch_switch` table and leaves all other tables unchanged (#1214).
- `features.sharedWatch` enables shared live lists. This new switch is off by default, so live lists keep watching as they did in 0.8.1 ([3](#3-values-you-must-change), #1214).
- The gateway now runs NGINX 1.31.10 on Alpine 3.24. Its new image also serves as the base for the console image ([1.6](#16-the-gateways-new-image), #1219).
- Back up the database first ([1.3](#13-back-up-the-database)). A rollback to 0.8.1 keeps the 0.8.2 database. Version 0.8.1 can use that database. Restore the backup if you need the data as it was before the upgrade ([8](#8-rolling-back-to-081)).

## 1. Before you upgrade

### 1.1 Where you are

```bash
helm list -n kubeast                          # CHART kubeast-0.8.1
helm get values kubeast -n kubeast -o yaml    # the values you set yourself
```

From 0.8.0 or earlier, upgrade to 0.8.1 first with [Upgrading from 0.8.0 to 0.8.1](upgrade-0.8.1.md), and let it settle.

### 1.2 Rehearse with a dry run

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

The dry run renders 0.8.2 with your values without changing the release. If a check fails, Helm prints an error explaining what to change. The chart defaults pass all the new 0.8.2 checks below.

- The render fails if `features.helmReleases.maxHistory` is below 0 or is not a whole number.
- The chart requires `nodes` for `features.sharedWatch.clusterScoped` and `clusterScoped` for `namespaced`. It rejects `secrets` and any kind outside the shared kinds in `excludeKinds`.
- `features.sharedWatch.enabled` with `nodes` stops when the clusters are not read as each person, or with `multicluster.reviewQPS` at 0, and the error names the value to set.

### 1.3 Back up the database

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.2.dump
```

For an external database, use its own backup procedure. [Database: TLS, backup and restore](database-backup-restore.md#backing-up-the-in-cluster-database) covers both backup methods and how to restore.

### 1.4 Helm releases Kubeast upgrades

Upgrading from a release's Values tab or rolling back from its History tab keeps 10 revisions. Before writing a revision, Helm deletes the oldest ones and preserves the deployed revision, as `helm upgrade --history-max 10` does. In 0.8.1, Kubeast kept every revision in a separate Secret. The first upgrade of a release with more than 10 revisions removes the excess (#1215).

- Deleting old revisions requires `delete` on the release's Secrets. If your role allows upgrades but lacks permission to delete those Secrets, the upgrade fails once the release exceeds the limit. Grant the role `delete` on the Secrets, or set `features.helmReleases.maxHistory` to `0` to retain all revisions.
- Releases upgraded with `helm` or a GitOps tool keep that tool's limit. The chart setting applies only to upgrades and rollbacks through Kubeast.
- An upgrade preview deletes nothing.

### 1.5 Scripts and tests that read the screens' English text

Buttons, menu items, tabs, labels, column heads and titles take a capital only on their first word and on names ("New chat", "Add model", "Load logs", "Run now", "Last seen"). A few labels now name the kind they point at ("ServiceAccount", "PriorityClass", "Create LimitRange"). The names of screens (the sidebar items and their page titles), Kubernetes kinds, products and acronyms keep their capitals, and the Korean screens change only where they showed an English label. Update scripts, tests and browser extensions that locate elements by English text. Those that use roles, test IDs or addresses can stay as they are (#1215).

### 1.6 The gateway's new image

The chart now sets `images.gateway` to `nginx/nginx-unprivileged:1.31.10-alpine3.24`, which runs NGINX 1.31.10 on Alpine 3.24. Version 0.8.1 used `nginxinc/nginx-unprivileged:1.31-alpine`. NGINX has published the image as `nginx/nginx-unprivileged` since 1.31.7. The archived `nginxinc` repository remains at 1.31.7 (#1219).

- If you set `images.gateway`, your installation keeps that image. Compare it with the chart's image before upgrading.
- If your nodes use an image mirror or allow list, add `nginx/nginx-unprivileged:1.31.10-alpine3.24` before upgrading. Otherwise the new gateway pods cannot start.
- The console image, `kubeast-frontend`, uses the same base. Its user (101), port and paths stay the same. You can keep your existing values file.

### 1.7 The bundled PostgreSQL image

The chart still uses `postgres:18-alpine` for `images.postgres`. Alpine's libxml2 and the Go standard library used to build `gosu` have high findings with fixes available. These remain in the bundled image until it is rebuilt upstream. Kubeast's own images do not contain them. For production, use external PostgreSQL (`postgresql.enabled: false`, [Running more than one replica](high-availability.md#which-services-can-run-more-than-one), [Database: TLS, backup and restore](database-backup-restore.md#tls-to-the-database)). The release after 0.8.2 pins `images.postgres` to a fixed version.

## 2. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values
```

- auth-service applies migration 00036 at boot, or the migration Job does with `migrations.mode: job`. It adds the table `shared_watch_switch`, which only k8s-service reads and writes, and only with `features.sharedWatch` on. auth-service, session-service, k8s-service and ai-service wait for schema 36. In the rehearsals below it took 6 to 229 ms on a nearly empty database.
- Without `--wait`, `helm upgrade` finishes before the pods are ready. Check them afterwards ([7](#7-after-you-upgrade)). If the migration fails, the four services waiting for it keep their old pods alongside the other services' new pods. Only the waiting pods and the auth-service log show the failure. With `migrations.mode: job`, the Job fails and none of the services change.
- Each Kubeast Deployment gets its new image and rolls one pod at a time. The gateway's pods roll once, for their new image and location. As in 0.8.1, stopping a pod ends its open terminals and followed logs.
- No 0.8.2 change touches the bundled PostgreSQL and Redis pods.
- `--reuse-values` stops with a hint, as in 0.8.1.
- We rehearsed the upgrade from 0.8.1 six times on kind with Kubernetes 1.37.0 and Helm 4.2.4. The runs covered the defaults, `secrets.existingSecret` with and without another key, an external database, three replicas and AI disabled. In these runs, `helm upgrade` took 33 to 34 s. All 0.8.1 pods were gone 16 to 18 s after the first deletion. We requested six routes once a second throughout the upgrade (gateway, sign-in keys, console page, cluster list, chat sessions and signed-in account). Every request returned 200, none hung, and the slowest took 1.04 s. The bundled PostgreSQL pod stayed in place. Account passwords, API keys and roles worked as before. On Kubernetes 1.29.14, we also upgraded a 0.8.1 installation with `podShutdown.preStopSeconds: 0`. Every Deployment became ready.

## 3. Values you must change

None.

Both new alpha switches, `ai.logReadWhole` and `ai.causeMode`, are off by default, including when you reuse values from 0.8.1 (#1218, #1220, #1221, #1222). In the 0.8.2 AI evaluation, cause question mode fell short on questions whose cause was visible in a container log. Each installation can choose whether to enable either switch. See [5](#5-turning-the-ai-changes-on) for instructions and what each switch changes.

The new `features.helmReleases.maxHistory` setting controls how many revisions Kubeast keeps after a Helm upgrade or rollback. The default is 10. Set it to `0` to keep every revision (beta, #1215).

The new `features.sharedWatch.enabled`, `nodes`, `clusterScoped` and `namespaced` switches are off by default. Both `excludeKinds` and `excludeClusters` start empty (alpha, #1214). With sharing off, each live list keeps its own watch, `PUT /api/v1/sharedwatch/off` returns 404, and k8s-service pods do not read the new table. See [Configuration](configuration.md) for each setting and its test coverage under "Stages of new values". In a k8s-service restart test with sharing on and 700 people connected, 690 screens reconnected. The remaining 10 received their first update only after a reload.

The incident brief, hypotheses and cause conclusion all use `ai.causeMode` and need no additional chart value. Choose the conclusion model in Admin → AI Models under "Which model answers", or use `PUT /api/v1/ai/model-configs/uses/cause_conclusion`. The upgrade leaves that choice unset (#1219).

`images.gateway` changes to the new image ([1.6](#16-the-gateways-new-image), #1219).

The default `resources.k8sService.limits.memory` increases to `768Mi` from `512Mi`. With 500 concurrent users on a laptop kind cluster, k8s-service used 502 to 506 MiB of its 512Mi limit without restarting. An upgrade with `--reset-then-reuse-values` applies the new limit unless your values specify one. The k8s-service Go collector follows the pod limit (85 %, or 653 MiB). The `resources.k8sServiceStream` limit stays at `512Mi`. For many users on a large cluster, keep using `1Gi` ([Architecture](architecture.md#many-different-people-on-a-large-cluster), #1221).

The chart's ConfigMap gains three lines: `AI_LOG_READ_WHOLE: "false"`, `AI_CAUSE_MODE: "false"` and `HELM_MAX_HISTORY: "10"`. Its checksum changes, so the Kubeast pods that read it roll once, as they do for the new images. k8s-service also gains six variables. `SHARED_WATCH_ENABLED`, `SHARED_WATCH_NODES`, `SHARED_WATCH_CLUSTER_SCOPED` and `SHARED_WATCH_NAMESPACED`are all `"false"`. Both `SHARED_WATCH_EXCLUDE_KINDS` and `SHARED_WATCH_EXCLUDE_CLUSTERS`are empty. The gateway adds a location for `/api/v1/sharedwatch`. With the chart's defaults 0.8.2 adds no chart object, ClusterRole or Role.

## 4. What changes by itself

**Helm releases**

- Kubeast's own upgrade and rollback leave 10 revisions ([1.4](#14-helm-releases-kubeast-upgrades), #1215).
- A Helm release's live updates decode only the summary fields. Previously, each event decoded the chart, values and manifest. The screens show the same information (#1214, #1215).

**Lists**

- The Deployment, ConfigMap, PersistentVolumeClaim and pod list GETs and the CRD list read the API server's JSON one item at a time and decode only what each row reads, which cuts k8s-service memory use while reading a list. The resulting rows match the full decode. Requests still use the same clients and rate limiter (#1214, #1215).
- A ConfigMap's live updates decode the keys of its data only, never a value (#1214, #1215).

**Screens**

- English text is in sentence case ([1.5](#15-scripts-and-tests-that-read-the-screens-english-text), #1215).
- In drawer tags, the colon between a label or annotation key and its value uses muted text with enough contrast in every colour mode. Screen readers skip the colon and read the key and value (#1215).
- The floating chat button now hides when you scroll down a page or drawer with the mouse wheel. It already did this for the scroll bar and keyboard (#1215).

**GPU**

- The GPU Dashboard and the `gpu` AI tool report MIG as off when a node has `nvidia.com/mig.capable=false`, regardless of its MIG strategy. The GPU Operator applies this label to a T4 (#1215).
- A GPU memory temperature of 0, which dcgm-exporter 4.8.4 writes for a GPU that reports none, reads as not reported, as under 4.9.0 (#1215).

## 5. Turning the AI changes on

Both `ai.logReadWhole` and `ai.causeMode` are off by default. With both off, the tools, prompts and answers are byte-for-byte identical to those in 0.8.1. In the 0.8.2 AI evaluation, cause question mode fell short on questions whose cause was visible in a container log. Once the upgrade has settled, use another `helm upgrade` to enable either switch for your installation.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values --set ai.logReadWhole=true --set ai.causeMode=true
```

- With `ai.logReadWhole: true`, `k8s_get_pod_logs` reads a container's whole log as described below. With the switch off, it reads at most the last 2,000 lines as before.
- With `ai.causeMode: true`, cause questions and every alert investigation use cause question mode. Each tool result can contain up to 12,000 characters, as described below. With the switch off, all questions and investigations run as in 0.8.1.
- A later upgrade with `--reset-then-reuse-values` keeps the switches enabled. If you supply a values file instead, include them in that file. The ConfigMap changes, so the AI pods roll once.
- The incident brief, hypotheses and cause conclusion all follow `ai.causeMode`. Set it to `false` to disable the entire mode. The k8s-service changes routes then return 404 unless `ai.timelineChanges` or an alert investigation's `changesFirst` enables them. To disable only the separate conclusion model, clear the selection in Admin → AI Models or send `{"config_id": null}` to `PUT /api/v1/ai/model-configs/uses/cause_conclusion`.
- For Docker Compose, add `AI_LOG_READ_WHOLE=true` and `AI_CAUSE_MODE=true` to `.env` and run `docker compose up -d`. `install-docker.sh` writes `.env` again and drops lines you added, so add them again after it, or run it with `--skip-env` ([9](#9-docker-compose)).

Turned on, they change the following.

**AI: the pod log tool** (`ai.logReadWhole`, #1218, #1220, #1221)

- `k8s_get_pod_logs` reads a container's whole log line by line instead of only the last 2,000 lines. It stops at 64 MiB, 1,000,000 lines or 20 s, then reads the newest lines again. It keeps only what the answer needs.
- The answer first describes what it read. For a container run that ended, it includes the kubelet's exit code, reason and message. By default it gives the log's line shapes as a sequence: errors, then warnings, each in the order they first came, then the shapes of at most 3 lines in the log's order, then the rest by count. For each shape, the answer gives its count, first and last line number and time, seconds after the container started, whether it still comes and up to three numbers its first and last lines differ in. It then shows the earliest error with surrounding lines and the newest lines. `grep` counts the whole log and gives its first and last matches with line numbers. `head_lines`, `summary`, `since_time`, `until_time` and `around_line` are new arguments.
- An indented line following an unindented one belongs to that line's stack, as in a stack trace. It gets no separate shape. For an error or warning shape spanning multiple lines, the answer counts the distinct values of each of its first `<_>` placeholders without showing the values. If the first line read is more than 5 minutes after the run started, the answer warns that earlier lines may have rotated out.
- Longer logs take tool-server more time to read, up to 20 s. Memory use stays the same ([Features](features.md)).

**AI: questions that ask for a cause** (`ai.causeMode`, #1218, #1220, #1221)

- Cause question mode applies to every alert investigation and to English or Korean chat questions about failures, slowness, root causes, what is wrong, or problems in a cluster or namespace. It excludes questions that also ask to restart, delete, scale, roll back, patch or fix something. Other questions, the floating chat and the MCP server work as before.
- The prompt no longer tells the model to stop after a few calls or one source. Kubeast offers at most 20 read tools and tracks which sources each call read. Once before the answer, it tells the model which available sources it missed. Before saving the answer, Kubeast checks the main cause against the tool results and tells the model once which checks failed. It sends at most two such notes. On that turn, the answer appears when complete.
- The prompt tells the model to read every container's log for the workload in question, include the previous run and explain error and warning lines as symptoms. Kubeast checks those reads with `logs_not_read` and `previous_not_read`. AI Chat also checks `log_errors_unweighed`, `log_read_once` and `ruled_out_against_log`. All use the same two notes. If the grant covers only namespaces that exclude `kube-system`, the note on unread sources omits cluster DNS. When names or connections fail, the answer explains in one line that DNS could not be checked.
- The notes and follow-up reads can add one or two model calls. Unless the model sets `tool_result_chars`, each result can contain up to 12,000 characters instead of 6,000. A question can therefore use more tokens than in 0.8.1. Within that limit, `issues` lists a summary, root-cause candidates and then symptoms.
- For every question, an empty `k8s_find_resource` result tells the model that the search for that name is complete and work on the question can continue.
- Chat saves `cause_axes` and `cause_checks` in the answer's usage. An investigation saves them in its result ([Features](features.md), [AI alerts](ai-alerts.md)).

**AI: the incident brief, the hypotheses and the cause conclusion** (`ai.causeMode`, #1219)

- For a cause question in AI Chat with an API key, the server prepares a brief before the first model call. It reads `issues`, the timeline's changes view with its Warning events and rollouts, the changes view of one named namespace and the resource graph of up to three namespaces. The brief allows at most seven reads in 15 seconds. Each read runs as the person, through the same permission tables, with its own `ai.tool.call` row (iteration 0) and tool block on the screen. The model gets what they found as one tool result, call 0, within the tool result length. A Claude subscription gets no brief.
- The brief reads the changes view whenever `ai.causeMode` is on. For that reason, k8s-service serves both timeline changes routes (`/api/v1/timeline/changes`, `/api/v1/namespaces/{namespace}/timeline/changes`) even with `ai.timelineChanges` off. Both routes read with the caller's existing `list` permissions and read only metadata for ConfigMaps and Secrets ([Cluster requirements](cluster-requirements.md)). They report what changed and when, including times, managers, names, images and field and key names. They never return a value. In one named namespace, the brief also requests metadata for Jobs, NetworkPolicies, Services, Deployments and StatefulSets even if `ai.timelineChangesMore` is off. The model itself gets the view only with `ai.timelineChanges` on and those lists only with `ai.timelineChangesMore` on. With `ai.causeMode` off, the routes behave as in 0.8.1.
- The model weighs 2 to 4 hypotheses. Before saving the answer, Kubeast checks them against its tool calls within the same two-note limit. Under "Ruled out", the answer lists each rejected hypothesis with the calls that ruled it out. The answer stores `cause_brief` and `cause_ledger` in its usage.
- Under Admin → AI Models → "Which model answers", you can now select a model for the cause conclusion. The chat or investigation model gathers evidence. The chosen model gets one call with the same messages and no tools to write the cause answer or alert investigation report. If that model is disabled, cannot run, fails or returns an empty answer, Kubeast keeps the reading model's answer. Leaving the choice unset preserves existing behavior. A Claude subscription cannot serve as the conclusion model.
- A cause question can use more tokens than in 0.8.1 because the brief adds a tool result and a separate conclusion model adds a call. Chat budgets include both models ([Features](features.md), [AI alerts](ai-alerts.md)).

## 6. One-time effects of this upgrade

- Kubeast replaces its pods one at a time for the new images and ConfigMap entries. The gateway pods roll for their new image and location. The new k8s-service pods start with the `768Mi` limit.
- If a 0.8.1 console page stays open during the upgrade, it keeps showing the 0.8.1 screens until you reload it.
- Migration 00036 adds `shared_watch_switch` (#1214).
- The first Kubeast upgrade or rollback of a release past 10 revisions deletes the oldest of them ([1.4](#14-helm-releases-kubeast-upgrades)).
- The bundled PostgreSQL keeps its pod.

## 7. After you upgrade

```bash
helm list -n kubeast                 # CHART kubeast-0.8.2
kubectl -n kubeast get pods          # every pod Running and ready
helm get notes kubeast -n kubeast    # the install notes
```

If a pod does not become ready, check `kubectl -n kubeast logs deploy/<service>` for the reason. Check `kubectl -n kubeast logs deploy/auth-service` for migration failures.

## 8. Rolling back to 0.8.1

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.1
helm rollback kubeast <revision> -n kubeast
```

- **Database**: `helm rollback` runs no Down migration, so `shared_watch_switch` stays. The 0.8.1 services wait for schema 35 or later, which schema 36 meets, and none of them reads the table. To restore a backup taken before 0.8.2, follow [Database: TLS, backup and restore](database-backup-restore.md#restoring). Migration 00036 creates the table only if it is missing. In rehearsals, `helm rollback` took 16 to 38 s. Version 0.8.1 started on schema 36 without a migration error and passed its end-to-end tests for the main screens. The shared live lists' off list saved on 0.8.2 survived rollback and re-upgrade. The second upgrade to 0.8.2 had nothing to migrate.
- Version 0.8.1 ignores both AI switches. Its log tool reads the last 2,000 lines and every question runs as before. The answers 0.8.2 saved keep `cause_axes` and `cause_checks` in their usage as written.
- Helm upgrades and rollbacks through 0.8.1 keep every revision again. A rollback cannot recover revisions already deleted by 0.8.2.
- The 0.8.1 frontend displays the 0.8.1 screens with their original capitalization.
- Version 0.8.1 ignores `features.sharedWatch`. The global admin's saved off list remains in the table, unread.
- Version 0.8.1 ignores the conclusion model setting, so the model that gathers evidence also writes the answer. The choice stays in the database and is read again after an upgrade to 0.8.2. The answers 0.8.2 saved keep `cause_brief`, `cause_ledger` and `cause_conclusion` in their usage as written.
- In 0.8.1, k8s-service serves the changes routes only with `ai.timelineChanges` or an alert investigation's `changesFirst`, as before.
- A rollback restores the gateway image from 0.8.1.
- A rollback restores the `512Mi` k8s-service limit from 0.8.1.

## 9. Docker Compose

Run the upgrade from your checkout and supply your gateway port. The script preserves passwords and keys in `.env` but rewrites the file. Add any custom lines again afterwards, or use `--skip-env` to keep the file.

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.2.dump
git fetch --tags && git checkout v0.8.2
./install-docker.sh --port <your port>
```

If you set `KUBEAST_TAG`, set it to `v0.8.2` or unset it.

- Compose sets `AI_LOG_READ_WHOLE` and `AI_CAUSE_MODE` to `false`, as the chart does. To turn either on, add it as `true` to `.env` after the script and run `docker compose up -d` ([5](#5-turning-the-ai-changes-on)).
- Compose disables sharing through the `SHARED_WATCH_*` variables.
- **The changes routes**: Compose sets `AI_CAUSE_MODE` for k8s-service too, so with it on k8s-service serves them for the incident brief, as in the chart.
- Docker Compose matches the chart for the migration, Helm revision retention on Kubeast upgrades and rollbacks, list reads, screens, console image and GPU readings. Compose keeps its own gateway image. It sets no memory limit, so the new k8s-service limit applies only to the chart.
- **Rollback**: `git checkout v0.8.1 && ./install-docker.sh --port <your port>`.
