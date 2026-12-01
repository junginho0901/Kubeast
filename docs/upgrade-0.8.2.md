**English** | [한국어](ko/upgrade-0.8.2.md)

# Upgrading from 0.8.1 to 0.8.2

**Changes you must act on: none in the chart's values.** Two AI switches are new and off by default, so the AI answers as in 0.8.1; [5](#5-turning-the-ai-changes-on) says how to turn them on and what they change. A role that lets a person upgrade a Helm release through Kubeast but not delete the release's Secrets fails that upgrade once the release is past 10 revisions ([1.4](#14-helm-releases-kubeast-upgrades)). A script or test that finds the console's elements by their English text may have to change ([1.5](#15-scripts-and-tests-that-read-the-screens-english-text)). The gateway runs a new image, so an install whose nodes pull images through a mirror or an allow list adds it first ([1.6](#16-the-gateways-new-image)).

This page is for an install of 0.8.1 going to 0.8.2: what to check first, what changes by itself, which values are new, how to turn the AI changes off, what the upgrade does once, and how to go back.
The upgrade command is the one in [Getting started](getting-started.md#upgrade), with `--version 0.8.2`.
Each item names the pull request that made the change.

The commands below use the release name `kubeast` in the namespace `kubeast`; put yours in their place.

## In short

- Run the dry run in [1.2](#12-rehearse-with-a-dry-run) first. Every check that can stop the upgrade stops it there, and nothing changes.
- From 0.8.0 or earlier, upgrade to 0.8.1 first ([1.1](#11-where-you-are)).
- `ai.logReadWhole` and `ai.causeMode` are new and off, also with values kept from 0.8.1, so the AI's tools, prompts and answers are those of 0.8.1 ([3](#3-values-you-must-change), #1218, #1220, #1221, #1222).
- Set either to `true` to turn its part on: the AI reads a pod's whole log, and a question that asks why something fails, and every alert investigation, is answered in a cause question mode that reads more and checks its answer against its calls ([5](#5-turning-the-ai-changes-on), #1218, #1220).
- In that mode a cause question in AI Chat with an API key gets an incident brief, read as you before the first model call, weighs hypotheses that code holds to its calls, and can be written by a model you choose for the cause conclusion in Admin → AI Models ([5](#5-turning-the-ai-changes-on), #1219).
- With `ai.causeMode` on, k8s-service serves the timeline's changes routes also while `ai.timelineChanges` is off, for the incident brief. They answer when and what changed, never a value, as the person who asked ([5](#5-turning-the-ai-changes-on), #1219).
- The ConfigMap gains three lines, so the pods that read it roll once, as they do for their new images ([3](#3-values-you-must-change)).
- k8s-service's memory limit is `768Mi`, where it was `512Mi`, also with values kept from 0.8.1 unless they set one ([3](#3-values-you-must-change), #1221).
- Kubeast's own Helm upgrade and rollback of a release leave 10 revisions and delete the oldest ([1.4](#14-helm-releases-kubeast-upgrades), #1215).
- English text on the screens is in sentence case ([1.5](#15-scripts-and-tests-that-read-the-screens-english-text), #1215).
- The database goes from schema 35 to 36: migration 00036 adds one table, `shared_watch_switch`, and changes no other table (#1214).
- `features.sharedWatch`, the shared live lists, is new and off. With it off the live lists watch as in 0.8.1 ([3](#3-values-you-must-change), #1214).
- The gateway runs NGINX 1.31.10 on Alpine 3.24 from a new image, and the console's image is built on it ([1.6](#16-the-gateways-new-image), #1219).
- Back up the database first ([1.3](#13-back-up-the-database)). A rollback to 0.8.1 keeps the 0.8.2 database, which 0.8.1 runs on; the backup is what takes you back to the data of before ([8](#8-rolling-back-to-081)).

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

It renders 0.8.2 with your values and changes nothing. A check that stops it makes Helm print an error saying what to change. 0.8.2 adds these, and none of them stops the chart's defaults:

- `features.helmReleases.maxHistory` below 0, or not a whole number, stops the render.
- `features.sharedWatch.clusterScoped` without `nodes`, and `namespaced` without `clusterScoped`, stop it, as does a kind in `excludeKinds` that is `secrets` or not one of the shared kinds.
- `features.sharedWatch.enabled` with `nodes` stops when the clusters are not read as each person, or with `multicluster.reviewQPS` at 0, and the error names the value to set.

### 1.3 Back up the database

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.2.dump
```

With an external database, use its own backup. [Database: TLS, backup and restore](database-backup-restore.md#backing-up-the-in-cluster-database) has both ways and the restore.

### 1.4 Helm releases Kubeast upgrades

An upgrade through a release's Values tab, or a rollback through its History tab, leaves 10 revisions of the release: before Helm writes the new revision it deletes the oldest ones but the deployed one, as `helm upgrade --history-max 10` does. In 0.8.1 they kept every revision, a Secret each, so the first such upgrade of a release past 10 revisions deletes the ones past the limit (#1215).

- Deleting them takes `delete` on the release's Secrets. On a cluster whose role lets a person upgrade the release but not delete its Secrets, that upgrade fails once the release is past the limit. Give that role `delete` on the Secrets, or set `features.helmReleases.maxHistory` to `0`, which deletes none.
- A release upgraded with `helm` or a GitOps tool keeps that tool's limit. Only the releases Kubeast upgrades or rolls back are concerned.
- An upgrade preview deletes nothing.

### 1.5 Scripts and tests that read the screens' English text

Buttons, menu items, tabs, labels, column heads and titles take a capital only on their first word and on names ("New chat", "Add model", "Load logs", "Run now", "Last seen"). A few labels now name the kind they point at ("ServiceAccount", "PriorityClass", "Create LimitRange"). The names of screens (the sidebar items and their page titles), Kubernetes kinds, products and acronyms keep their capitals, and the Korean screens change only where they showed an English label. A script, a test or a browser extension that finds the console's elements by their English text finds them by the new text; one that finds them by their role, test id or address needs nothing (#1215).

### 1.6 The gateway's new image

The chart's gateway image, `images.gateway`, is `nginx/nginx-unprivileged:1.31.10-alpine3.24`, NGINX 1.31.10 on Alpine 3.24, where 0.8.1 ran `nginxinc/nginx-unprivileged:1.31-alpine`. NGINX publishes this image as `nginx/nginx-unprivileged` from 1.31.7 on, and the `nginxinc` repository is archived and stays at 1.31.7 (#1219).

- An install that sets `images.gateway` itself keeps its own image. Compare it with the chart's before you upgrade.
- An install whose nodes pull images through a mirror or an allow list adds `nginx/nginx-unprivileged:1.31.10-alpine3.24` before the upgrade, or the gateway's new pods cannot start.
- The console's image, `kubeast-frontend`, is built on the same image. Its user (101), port and paths are the same, and a values file needs nothing for it.

### 1.7 The bundled PostgreSQL image

The chart's PostgreSQL image, `images.postgres`, stays `postgres:18-alpine`, which still holds high findings with a fixed version, in Alpine's libxml2 and in the Go standard library its `gosu` is built with, until that image is rebuilt upstream; Kubeast's own images do not hold them. For production, run an external PostgreSQL (`postgresql.enabled: false`; [Running more than one replica](high-availability.md#which-services-can-run-more-than-one), [Database: TLS, backup and restore](database-backup-restore.md#tls-to-the-database)). The release after 0.8.2 pins `images.postgres` to a fixed version.

## 2. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values
```

- auth-service applies migration 00036 at boot, or the migration Job does with `migrations.mode: job`. It adds the table `shared_watch_switch`, which only k8s-service reads and writes, and only with `features.sharedWatch` on. auth-service, session-service, k8s-service and ai-service wait for schema 36. In the rehearsals below it took 6 to 229 ms on a nearly empty database.
- `helm upgrade` without `--wait` ends before the pods are ready. Look at them afterwards ([7](#7-after-you-upgrade)): a migration that fails leaves the new pods of the other services beside the old pods of the four services that wait for it, and shows only in those pods and in auth-service's log. With `migrations.mode: job` the Job fails and none of the services change.
- Each Kubeast Deployment gets its new image and rolls one pod at a time. The gateway's pods roll once, for their new image and location. Terminals and followed logs open on a pod that stops end as in 0.8.1.
- No 0.8.2 change touches the bundled PostgreSQL and Redis pods.
- `--reuse-values` stops with a hint, as in 0.8.1.
- In six rehearsals of this upgrade from 0.8.1 on kind (Kubernetes 1.37.0, Helm 4.2.4: the chart's defaults, `secrets.existingSecret` with and without another key, an external database, three replicas, and the AI off), `helm upgrade` took 33 to 34 s, and the 0.8.1 pods were gone 16 to 18 s after the first of them was deleted. Six routes asked once a second through it (the gateway, the sign-in keys, the console's page, a list of a cluster, the chat sessions and the signed-in account) got no answer but 200 and none hung, the slowest in 1.04 s; the bundled PostgreSQL pod stayed, and the accounts' passwords, API keys and roles worked after it as before. On Kubernetes 1.29.14 an install of 0.8.1 with `podShutdown.preStopSeconds: 0` upgraded and every Deployment became ready.

## 3. Values you must change

None.

These values are new and **off** by default, also with values kept from 0.8.1: `ai.logReadWhole` and `ai.causeMode` (alpha, #1218, #1220, #1221, #1222). 0.8.2's AI gate found the cause question mode short on the questions whose cause shows in a container's log, so each is for an install to turn on. [5](#5-turning-the-ai-changes-on) says how and what they change.

`features.helmReleases.maxHistory` is new, 10 by default, the revisions Kubeast's own Helm upgrade and rollback leave of a release; `0` keeps every revision (beta, #1215).

These are new and off: `features.sharedWatch.enabled`, `nodes`, `clusterScoped` and `namespaced`, and the lists `excludeKinds` and `excludeClusters`, empty (alpha, #1214). With them off no live list is shared, the route `PUT /api/v1/sharedwatch/off` answers 404 and no k8s-service pod reads the new table. [Configuration](configuration.md) says what each does, and "Stages of new values" there what has been run with each. With shared watch on, after a k8s-service restart with 700 people connected, 690 screens reconnected and 10 did not receive their first update until reloaded.

The incident brief, the hypotheses and the cause conclusion add no value: they come with `ai.causeMode`. The cause conclusion's model is a choice in Admin → AI Models ("Which model answers", or `PUT /api/v1/ai/model-configs/uses/cause_conclusion`), and no model is chosen for it after the upgrade (#1219).

`images.gateway` changes to the new image ([1.6](#16-the-gateways-new-image), #1219).

`resources.k8sService.limits.memory` is `768Mi`, where it was `512Mi`: 500 people at once on a laptop kind cluster took k8s-service to 502 to 506 MiB of its 512Mi without a restart. An upgrade with `--reset-then-reuse-values` takes the new limit unless your values set one, and k8s-service's Go collector limit follows it (85 %, 653 MiB). `resources.k8sServiceStream` keeps `512Mi`. For many people on a large cluster, `1Gi` is still the value to set ([Architecture](architecture.md#many-different-people-on-a-large-cluster), #1221).

The chart's ConfigMap gains three lines: `AI_LOG_READ_WHOLE: "false"`, `AI_CAUSE_MODE: "false"` and `HELM_MAX_HISTORY: "10"`. Its checksum changes, so the Kubeast pods that read it roll once, as they do for the new images. k8s-service also gains six variables, `SHARED_WATCH_ENABLED`, `SHARED_WATCH_NODES`, `SHARED_WATCH_CLUSTER_SCOPED` and `SHARED_WATCH_NAMESPACED`, each `"false"`, and `SHARED_WATCH_EXCLUDE_KINDS` and `SHARED_WATCH_EXCLUDE_CLUSTERS`, each empty, and the gateway a location for `/api/v1/sharedwatch`. With the chart's defaults 0.8.2 adds no chart object, ClusterRole or Role.

## 4. What changes by itself

**Helm releases**

- Kubeast's own upgrade and rollback leave 10 revisions ([1.4](#14-helm-releases-kubeast-upgrades), #1215).
- A Helm release's live updates decode the fields of its summary only, where each event decoded the release's chart, values and manifest. What the screens show is the same (#1214, #1215).

**Lists**

- The Deployment, ConfigMap, PersistentVolumeClaim and pod list GETs and the CRD list read the API server's JSON one item at a time and decode only what each row reads, so a list holds far less of k8s-service's memory while it is read. The rows are the ones the whole decode made, and a request still goes through the same clients and rate limiter (#1214, #1215).
- A ConfigMap's live updates decode the keys of its data only, never a value (#1214, #1215).

**Screens**

- English text is in sentence case ([1.5](#15-scripts-and-tests-that-read-the-screens-english-text), #1215).
- A drawer tag's separator, the colon between a label's or an annotation's key and value, is muted text that keeps its contrast in every colour mode, and a screen reader reads the key and the value without it (#1215).
- The floating chat's button hides while a page or a drawer is read down with the mouse wheel, as it did with the scroll bar and the keys (#1215).

**GPU**

- A node labelled `nvidia.com/mig.capable=false`, as the GPU Operator labels a T4, reads as MIG off on the GPU Dashboard and in the AI tool `gpu`, whatever its MIG strategy (#1215).
- A GPU memory temperature of 0, which dcgm-exporter 4.8.4 writes for a GPU that reports none, reads as not reported, as under 4.9.0 (#1215).

## 5. Turning the AI changes on

`ai.logReadWhole` and `ai.causeMode` are off by default: off, the tools, the prompts and the answers are the bytes they were in 0.8.1. 0.8.2's AI gate found the cause question mode short on the questions whose cause shows in a container's log, so each is for an install to turn on. Turn either on with another `helm upgrade` once this one has settled:

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.2 \
  -n kubeast --reset-then-reuse-values --set ai.logReadWhole=true --set ai.causeMode=true
```

- `ai.logReadWhole: true`: `k8s_get_pod_logs` reads a container's whole log (below); off, at most the last 2,000 lines, as before.
- `ai.causeMode: true`: a question that asks for a cause and every alert investigation run in the cause question mode, with tool results of up to 12,000 characters (below); off, every question and every alert investigation runs as in 0.8.1.
- A later upgrade with `--reset-then-reuse-values` keeps them on; one with a values file of its own needs them in that file. The ConfigMap's lines change, so the AI pods roll once.
- The incident brief, the hypotheses and the cause conclusion have no switch of their own: they come with `ai.causeMode`. Set back to `false`, it turns them off with the rest of the mode, and k8s-service answers the changes routes 404 again unless `ai.timelineChanges` or an alert investigation's `changesFirst` serves them. To stop only the cause conclusion's model, clear its choice in Admin → AI Models, or send `{"config_id": null}` to `PUT /api/v1/ai/model-configs/uses/cause_conclusion`.
- Docker Compose: add `AI_LOG_READ_WHOLE=true` and `AI_CAUSE_MODE=true` to `.env` and run `docker compose up -d`. `install-docker.sh` writes `.env` again and drops lines you added, so add them again after it, or run it with `--skip-env` ([9](#9-docker-compose)).

Turned on, they change the following.

**AI: the pod log tool** (`ai.logReadWhole`, #1218, #1220, #1221)

- `k8s_get_pod_logs` reads a container's whole log line by line instead of its last 2,000 lines, at most 64 MiB, 1,000,000 lines or 20 s, then the newest lines again, holding only what its answer needs.
- Its answer starts with what was read and how a run of the container that ended ended (the kubelet's exit code, reason and message). By default it gives the log's line shapes as a sequence: errors, then warnings, each in the order they first came, then the shapes of at most 3 lines in the log's order, then the rest by count, each with its count, first and last line number and time, seconds after the container started, whether it still comes and up to three numbers its first and last lines differ in; then the earliest error with the lines around it, and the newest lines. `grep` counts the whole log and gives its first and last matches with line numbers. `head_lines`, `summary`, `since_time`, `until_time` and `around_line` are new arguments.
- A line that starts with a space or a tab after a line that does not, as a stack trace's frames, is that line's stack and gets no shape of its own. An error or a warning shape of more than one line says how many different values each of its first `<_>` took, never a value, and an answer whose first line came more than 5 minutes after its run started says earlier lines may have been rotated out.
- A long log costs tool-server more time to read, up to the 20 s, and no more memory ([Features](features.md)).

**AI: questions that ask for a cause** (`ai.causeMode`, #1218, #1220, #1221)

- A chat question that asks why something fails or is slow, its root cause or what is wrong, or for the problems of a cluster or namespace (English or Korean, not one that also asks to restart, delete, scale, roll back, patch or fix), and every alert investigation, run in a cause question mode. Other questions, the floating chat and the MCP server are as before.
- The prompt leaves out the lines that end the reading after a few calls or one source, at most 20 read tools are offered, and code counts the places each call read. Once before the answer the model is told the places it could read and no call read, and before the answer is kept code checks its main cause against the calls' results and tells the model once what failed. At most two such notes; on that turn the answer appears when it is finished rather than as it is written.
- The prompt also says how the logs of the workload asked about are read and weighed (the run before, every container, error and warning lines as symptoms to explain), and the checks hold the answer's log reads to it: `logs_not_read` and `previous_not_read`, and in AI Chat `log_errors_unweighed`, `log_read_once` and `ruled_out_against_log`, within the same two notes. With a grant limited to namespaces without `kube-system`, cluster DNS is left out of the places the model is told it did not read, and the answer says in one line that DNS could not be checked when names or connections fail.
- Such a question can take a model call or two more, for the notes and the reads they lead to, and its tool results are read up to 12,000 characters instead of 6,000 unless the model's own `tool_result_chars` is set, so it can cost more tokens than in 0.8.1. `issues` answers a summary, the root-cause candidates and then the symptoms within that length.
- `k8s_find_resource`'s answer of nothing found says the search for that name ended, not the work, for every question.
- The saved answer keeps `cause_axes` and `cause_checks` in its usage, an investigation in its result ([Features](features.md), [AI alerts](ai-alerts.md)).

**AI: the incident brief, the hypotheses and the cause conclusion** (`ai.causeMode`, #1219)

- Before the first model call of a cause question in AI Chat with an API key, the server reads for it: `issues`, the timeline's changes view with its Warning events and rollouts, the changes view of one named namespace and the resource graph of up to three namespaces, at most seven reads in 15 seconds. Each read runs as the person, through the same permission tables, with its own `ai.tool.call` row (iteration 0) and tool block on the screen. The model gets what they found as one tool result, call 0, within the tool result length. A Claude subscription gets no brief.
- The brief reads the changes view whenever `ai.causeMode` is on, so k8s-service serves the timeline's changes routes (`/api/v1/timeline/changes`, `/api/v1/namespaces/{namespace}/timeline/changes`) also with `ai.timelineChanges` off. They answer when and what changed (times, managers, names, images, field and key names), never a value, read ConfigMaps and Secrets as metadata only, and read as the person who asked, with the same `list` permissions ([Cluster requirements](cluster-requirements.md)). The brief's read of one named namespace also asks for the lists of `ai.timelineChangesMore` (Jobs, NetworkPolicies, Services, Deployments and StatefulSets, as metadata) with that switch off. The model is still offered the view only with `ai.timelineChanges`, and its own calls get those lists only with `ai.timelineChangesMore`. With `ai.causeMode` off the routes are those of 0.8.1.
- The model weighs 2 to 4 hypotheses, and before the answer is kept code holds them to the answer's calls, within the same two notes. The answer shows the hypotheses ruled out under "Ruled out", one line each with the calls that ruled it out. The saved answer keeps `cause_brief` and `cause_ledger` in its usage.
- Admin → AI Models → "Which model answers" has a new use, the cause conclusion. With a model chosen there, the chat's or the investigation's model reads and the chosen model writes the answer to a cause question and every alert investigation's report, in one call from the same messages, with no tool. A choice that is disabled or cannot run, a call that fails and an empty answer keep the reading model's answer. With no choice, nothing changes. A Claude subscription cannot be chosen for it.
- A cause question can cost more tokens than in 0.8.1: the brief is one more tool result, and a chosen conclusion model one more call. The chat budgets count both models ([Features](features.md), [AI alerts](ai-alerts.md)).

## 6. One-time effects of this upgrade

- The Kubeast pods are replaced, one at a time, for their new images and the ConfigMap's new lines, and the gateway's pods for their new image and location. k8s-service's new pods start with the `768Mi` limit.
- A 0.8.1 console page left open during the upgrade draws the 0.8.1 screens until it is loaded again.
- Migration 00036 adds `shared_watch_switch` (#1214).
- The first Kubeast upgrade or rollback of a release past 10 revisions deletes the oldest of them ([1.4](#14-helm-releases-kubeast-upgrades)).
- The bundled PostgreSQL keeps its pod.

## 7. After you upgrade

```bash
helm list -n kubeast                 # CHART kubeast-0.8.2
kubectl -n kubeast get pods          # every pod Running and ready
helm get notes kubeast -n kubeast    # the install notes
```

Where a pod does not become ready, `kubectl -n kubeast logs deploy/<service>` says why, and `kubectl -n kubeast logs deploy/auth-service` says whether a migration failed.

## 8. Rolling back to 0.8.1

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.1
helm rollback kubeast <revision> -n kubeast
```

- **Database**: `helm rollback` runs no Down migration, so `shared_watch_switch` stays. The 0.8.1 services wait for schema 35 or later, which schema 36 meets, and none of them reads the table. A backup taken before 0.8.2 is restored as [Database: TLS, backup and restore](database-backup-restore.md#restoring) says; migration 00036 creates the table only where it is not there. In the rehearsals `helm rollback` took 16 to 38 s, 0.8.1 started on the schema 36 database with no migration error, its own end-to-end tests of the main screens passed there, an off list of the shared live lists stored on 0.8.2 stayed through the rollback and the upgrade back, and the upgrade back to 0.8.2 had nothing to migrate.
- **AI**: 0.8.1 reads neither switch: its log tool reads the last 2,000 lines and every question runs as before. The answers 0.8.2 saved keep `cause_axes` and `cause_checks` in their usage as written.
- **Helm releases**: 0.8.1's upgrade and rollback keep every revision again. The revisions 0.8.2 deleted stay deleted.
- **Screens**: 0.8.1's frontend draws the 0.8.1 screens, in their capitals.
- **Shared live lists**: 0.8.1 reads none of `features.sharedWatch`, and the off list a global admin stored stays in the table unread.
- **Cause conclusion**: 0.8.1 does not read the cause conclusion's choice, so the model that reads writes the answer again. The choice stays in the database and is read again after an upgrade to 0.8.2. The answers 0.8.2 saved keep `cause_brief`, `cause_ledger` and `cause_conclusion` in their usage as written.
- **Changes routes**: 0.8.1's k8s-service serves them only with `ai.timelineChanges` or an alert investigation's `changesFirst`, as before.
- **Gateway**: the rollback puts back 0.8.1's gateway image.
- **Memory**: the rollback puts back k8s-service's `512Mi` limit of 0.8.1.

## 9. Docker Compose

Upgrade from the checkout. The script keeps the passwords and keys in `.env`; a line you added goes, so add it again after the script, or run the script with `--skip-env`. Give it the gateway port you use:

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.2.dump
git fetch --tags && git checkout v0.8.2
./install-docker.sh --port <your port>
```

If you set `KUBEAST_TAG`, set it to `v0.8.2` or unset it.

- **The AI switches**: Compose sets `AI_LOG_READ_WHOLE` and `AI_CAUSE_MODE` to `false`, as the chart does. To turn either on, add it as `true` to `.env` after the script and run `docker compose up -d` ([5](#5-turning-the-ai-changes-on)).
- **The shared live lists**: Compose sets the `SHARED_WATCH_*` variables off.
- **The changes routes**: Compose sets `AI_CAUSE_MODE` for k8s-service too, so with it on k8s-service serves them for the incident brief, as in the chart.
- **The same as the chart**: the migration, the Helm revisions Kubeast's upgrade and rollback leave, the list reads, the screens, the console's image and the GPU readings. The Compose gateway is not the chart's gateway image and does not change, and Compose sets no memory limit, so k8s-service's new limit is the chart's alone.
- **Rollback**: `git checkout v0.8.1 && ./install-docker.sh --port <your port>`.
