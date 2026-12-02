**English** | [한국어](ko/upgrade-0.8.3.md)

# Upgrading from 0.8.2 to 0.8.3

**Changes you must act on: none in the chart's values.** The new switches, `features.sharedWatch.listReads` and `ai.attachments`, are off by default, and `ai.causeMode` and `ai.logReadWhole` stay off. A role that holds `resource.<kind>.edit` for a Deployment, StatefulSet or DaemonSet sees new Restart, Scale and Set image buttons as soon as the upgrade is done ([1.4](#14-who-sees-the-workload-buttons)). A script that runs several Helm actions through Kubeast at once, or that reads their audit rows, may meet a 503 or a new field ([1.5](#15-scripts-that-run-helm-actions-through-kubeast)).

This page is for an install of 0.8.2 going to 0.8.3: what to check first, what changes by itself, which values are new, how to turn the new switches on and off, what the upgrade does once, and how to go back.
The upgrade command is the one in [Getting started](getting-started.md#upgrade), with `--version 0.8.3`.

The commands below use the release name `kubeast` in the namespace `kubeast`; put yours in their place.

## In short

- Run the dry run in [1.2](#12-rehearse-with-a-dry-run) first. Every check that can stop the upgrade stops it there, and nothing changes.
- From 0.8.1 or earlier, upgrade to 0.8.2 first ([1.1](#11-where-you-are)).
- `features.sharedWatch.listReads` is new and off. On, a list screen's read of a kind whose live lists share a watch is read once for everyone asking it who may list it ([5](#5-turning-the-new-switches-on-and-off)).
- `ai.attachments` is new and off. On, AI Chat and the floating chat take images and text files in a question, on a Claude subscription too ([5](#5-turning-the-new-switches-on-and-off)).
- `ai.causeMode` and `ai.logReadWhole` stay off by default, as in 0.8.2 ([3](#3-values-you-must-change)).
- A Deployment, StatefulSet or DaemonSet has Restart, Scale and Set image in its row's menu and its drawer, for the roles that may edit it. There is no switch ([1.4](#14-who-sees-the-workload-buttons)).
- A cluster's own Prometheus URL can name a Grafana Mimir tenant in Admin → Clusters → Edit. Empty sends none, as 0.8.2 did ([4](#4-what-changes-by-itself)).
- The database goes from schema 36 to 37: migration 00037 adds the column `clusters.prometheus_tenant` and changes nothing else ([2](#2-upgrade)).
- k8s-service gains one variable, `SHARED_WATCH_LIST_READS: "false"`, so its pods roll once, as every Kubeast pod does for its new image ([3](#3-values-you-must-change)).
- With an external database and `networkPolicy.enabled`, ai-service's NetworkPolicy also names the database port ([1.6](#16-an-external-database-with-networkpolicy)).
- Back up the database first ([1.3](#13-back-up-the-database)). A rollback to 0.8.2 keeps the 0.8.3 database, which 0.8.2 runs on; the backup is what takes you back to the data of before ([8](#8-rolling-back-to-082)).

## 1. Before you upgrade

### 1.1 Where you are

```bash
helm list -n kubeast                          # CHART kubeast-0.8.2
helm get values kubeast -n kubeast -o yaml    # the values you set yourself
```

From 0.8.1 or earlier, upgrade to 0.8.2 first with [Upgrading from 0.8.1 to 0.8.2](upgrade-0.8.2.md), and let it settle.

### 1.2 Rehearse with a dry run

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

It renders 0.8.3 with your values and changes nothing. A check that stops it makes Helm print an error saying what to change. 0.8.3 adds these, and none of them stops the chart's defaults:

- `features.sharedWatch.listReads` without `enabled` and `clusterScoped` stops the render.
- With `ai.attachments.enabled`, `maxRequestMB` outside 1 to 100, `maxImageMB` or `maxTextFileMB` below 1, `imageMaxEdge` outside 200 to 8000, `maxTextChars` below 1000, and `maxImages` and `maxTextFiles` both 0 stop it.

### 1.3 Back up the database

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
```

With an external database, use its own backup. [Database: TLS, backup and restore](database-backup-restore.md#backing-up-the-in-cluster-database) has both ways and the restore.

### 1.4 Who sees the workload buttons

A Deployment, a StatefulSet and a DaemonSet have Restart, Scale and Set image in their list row's menu and in their drawer's header (a DaemonSet has no Scale). Each asks `resource.<kind>.edit` on that cluster, what the AI's `k8s_rollout` restart, `k8s_scale` and `k8s_patch_resource` already ask, and goes to the cluster as the person.

- Write and Admin hold that permission and see the buttons; Read does not. A custom role sees them with the kind's edit. The role editor's Restart key (`resource.workload.restart`) does not open them.
- There is no switch for the buttons. A role that should not restart, scale or change images in the console should not hold `resource.<kind>.edit` either, since the AI and the YAML editor already take it.
- For a workload an Argo CD Application manages, the window says the next sync reverts the change (`gitops.argocd.mode: warn`). In `block` mode the drawer shows no buttons and the server refuses the change with 409, as it refuses every write there.
- Each change is an audit row: `k8s.<kind>.restart`, `k8s.<kind>.scale` and `k8s.<kind>.set_image` ([Features](features.md#workload-buttons), [Audit log plan](audit-log-plan.md)).

### 1.5 Scripts that run Helm actions through Kubeast

- A Helm upgrade or its preview, a rollback or an uninstall through Kubeast waits for one of 2 places in each k8s-service, as Helm reads every revision of the release for it. When none is free within 10 s it is answered 503 with a reason to try again. A release of 157 revisions held 110 to 175 MiB for each such action, and three at once took k8s-service past its memory limit. A script that runs several at once can get that 503 and try again.
- The audit row of a Helm upgrade or rollback made in Kubeast names in `after.deletedRevisions` the revisions Helm deleted to keep the newest `features.helmReleases.maxHistory`, a failed one too when they were deleted before it failed. A row that deleted none is as before. A script that reads those rows finds one more field.

### 1.6 An external database with NetworkPolicy

With an external database (`postgresql.enabled: false`) and `networkPolicy.enabled`, ai-service's NetworkPolicy also names the database port on the private ranges its 443 rule leaves out and on each `networkPolicy.allowExternalEgressCIDRs` block. On EKS with VPC CNI network policy, which was seen to read an address against the longest block that holds it, ai-service alone reached no PostgreSQL Service of another namespace and answered 503 `audit unavailable`. The upgrade changes that policy only; with the chart's PostgreSQL it is as before ([Cluster requirements](cluster-requirements.md)).

### 1.7 The bundled PostgreSQL image

The chart's PostgreSQL image, `images.postgres`, stays `postgres:18-alpine`. Its `gosu` is reported for CVE-2025-68121 (critical, in Go's `crypto/tls`), which cannot reach Kubeast: `gosu` holds no `crypto/tls` code, and the chart runs PostgreSQL as uid 70, so the image's entrypoint does not start it. The image's high findings in Alpine's libxml2 and in the Go standard library `gosu` is built with stay until the image is rebuilt upstream; Kubeast's own images do not hold them. For production, run an external PostgreSQL (`postgresql.enabled: false`; [Running more than one replica](high-availability.md#which-services-can-run-more-than-one), [Database: TLS, backup and restore](database-backup-restore.md#tls-to-the-database)).

## 2. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values
```

- auth-service applies migration 00037 at boot, or the migration Job does with `migrations.mode: job`. It adds the column `clusters.prometheus_tenant`, empty for every cluster, and changes no other table. auth-service, session-service, k8s-service and ai-service wait for schema 37. In the rehearsals below it took 3 to 207 ms on a nearly empty database.
- `helm upgrade` without `--wait` ends before the pods are ready. Look at them afterwards ([7](#7-after-you-upgrade)): a migration that fails leaves the new pods of the other services beside the old pods of the four services that wait for it, and shows only in those pods and in auth-service's log. With `migrations.mode: job` the Job fails and none of the services change.
- Each Kubeast Deployment gets its new image and rolls one pod at a time. Terminals and followed logs open on a pod that stops end as in 0.8.2; a terminal's Reconnect that reaches the k8s-service being replaced opens once more by itself 1.5 s later.
- No 0.8.3 change touches the bundled PostgreSQL and Redis pods or the gateway's.
- `--reuse-values` stops with a hint, as in 0.8.2.
- In six rehearsals of this upgrade from 0.8.2 on kind (Kubernetes 1.37.0, Helm 4.2.4: the chart's defaults, `secrets.existingSecret` with and without another key, an external database, three replicas, and the AI off), `helm upgrade` took 30 to 33 s, and the 0.8.2 pods were gone 13 to 16 s after the first of them was deleted. Six routes asked once a second through it (the gateway, the sign-in keys, the console's page, a list of a cluster, the chat sessions and the signed-in account) got no answer but 200 and none hung, the slowest in 0.47 s; the bundled PostgreSQL pod stayed, and migration 00037 ran once. On Kubernetes 1.29.14 an install of 0.8.2 with `podShutdown.preStopSeconds: 0` upgraded and every Deployment became ready.

## 3. Values you must change

None.

These values are new and **off** by default, also with values kept from 0.8.2 (`--reset-then-reuse-values`):

- `features.sharedWatch.listReads` (alpha). It needs `features.sharedWatch.enabled`, `nodes` and `clusterScoped` on, and `namespaced` for the namespaced kinds. With it off, every list screen reads as the person, as in 0.8.2.
- `ai.attachments.enabled`, with `maxImages` (8), `maxImageMB` (20), `imageMaxEdge` (2576), `maxTextFiles` (10), `maxTextFileMB` (2), `maxTextChars` (200000), `maxRequestMB` (25) and `resendTurns` (0) (alpha). With it off, nothing of them renders, the chats show no file button, and a request with a file is a 400.

`ai.causeMode` and `ai.logReadWhole` stay off by default. In 0.8.3's AI gate, run with both on against 0.8.2 with both off, the answers found the cause more often on the cause questions and on the questions whose cause shows in a container's log, and solved about as many fault scenarios of a second set as with them off, short of what turning them on by default had to gain. Each is still for an install to turn on ([5](#5-turning-the-new-switches-on-and-off)).

With the chart's defaults the render changes in one line beside the images' version: k8s-service gains `SHARED_WATCH_LIST_READS: "false"`, so its pods roll once, as they do for their new image. The ConfigMap is as in 0.8.2. With `modules.dashboards`, `modules.deploy` or `modules.ci` on, the ConfigMap names them in `MODULES_ON`; their screens are not there yet, so the console shows the same. 0.8.3 adds no chart object, ClusterRole or Role.

## 4. What changes by itself

**Workloads**

- Restart, Scale and Set image for a Deployment, StatefulSet or DaemonSet, for the roles that may edit it ([1.4](#14-who-sees-the-workload-buttons)). The Scale window names the HorizontalPodAutoscaler that targets the workload and says it may soon set the replicas back.
- Revisions and rollback read the workload's kind from the route, so in a namespace named `deployments` or `daemonsets` they reach the workload asked for.

**Clusters and metrics**

- Admin → Clusters → Edit has "Tenant (X-Scope-OrgID)" for a cluster's own Prometheus URL (`prometheus_tenant` of `PATCH /api/v1/clusters/{id}`: one tenant ID, or several joined by `|` for Mimir's tenant federation). k8s-service sends it as `X-Scope-OrgID` with every request to that URL. Empty sends none, as in 0.8.2, and the deployment-wide store keeps `features.prometheus.tenant`. `admin.cluster.update` keeps it in its `after` ([Operations](operations.md)).

**Helm releases**

- Helm actions that read every revision take one of 2 places in each k8s-service, else 503 ([1.5](#15-scripts-that-run-helm-actions-through-kubeast)).
- The audit row of an upgrade or rollback names the revisions Helm deleted (`after.deletedRevisions`).

**Servers**

- A request ai-service's shutdown cuts before its answer, 20 s after SIGTERM, is answered 503 with the reason ("ai-service stopped before it answered this request; reload the page to see what it did") and one line in the pod's log, where it was a 500 with a traceback. An approval whose run was cut still ends failed as interrupted ([High availability](high-availability.md)).
- k8s-service reads a live list's watch stream straight into client-go's event buffer: decoding 1 000 pod events takes 21 ms and 6.8 MB where it took 49 ms and 10.5 MB. The frames are the same ([Architecture](architecture.md#many-different-people-on-a-large-cluster)).
- `GET /api/v1/cluster/features` names the modules turned on in `modules.enabled`, `["console"]` with the defaults ([Core and modules](core-and-modules.md)).

**Screens**

- A screen, the detail drawer or the floating chat that stops on an error while it draws shows the error in its place with Retry, where the whole console went blank until a reload.
- A chat question the server refuses with an HTTP error (a 503, a 413 past a limit) is back in the input under the reason, unless something was typed there meanwhile.
- The AI chat's charts take their colours from new colour tokens set to the colours they had, so they look as they did.

**AI, with the switches of 0.8.2 on**

- With `ai.causeMode`, a cause question on a Claude subscription gets the incident brief, the notes and the cause conclusion, as with an API key. A note goes through one more run of Claude Code within what `ai.providers.claudeCode.maxTurns` leaves, and when that run fails the answer it had written stands ([Features](features.md), [AI alerts](ai-alerts.md)).
- With `ai.logReadWhole`, a read of a restarted container's run now also gives the run before's last lines and first error and warning shapes, and a line that writes its own level, also one that starts with a space, is the head of the stack lines after it ([Features](features.md)).

## 5. Turning the new switches on and off

**Shared list reads** (`features.sharedWatch.listReads`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values \
  --set features.sharedWatch.enabled=true --set features.sharedWatch.nodes=true \
  --set features.sharedWatch.clusterScoped=true --set features.sharedWatch.namespaced=true \
  --set features.sharedWatch.listReads=true
```

- A list screen's read of a kind whose live lists share a watch is read once as `kubeast:cache` for everyone asking the same list of the same cluster at the same moment. Each person is first asked as themselves whether they may list that kind there, the answer kept up to a minute, and a 403 to a person's own read drops that answer.
- A read with a selector or any parameter but `cluster` and `force_refresh`, a list of every namespace by a grant limited to namespaces, a recorded AI tool call and the kinds read through the dynamic client read as the person, as with it off. `kubeast_shared_list_reads_total` counts which way each read went ([Metrics](metrics.md)).
- What it saves: with 100 and 700 people opening lists at once on a 1,000-node simulated cluster, the requests sent as each person were 22 to 61 % fewer than with the shared watch alone, and the time until every list opened did not grow. The peak memory of k8s-service was 3 to 8 MiB lower at 700 people than with the shared watch alone, so it saves requests to the API server more than memory ([Configuration](configuration.md#stages-of-new-values)).
- To turn the list reads off alone while the servers run, a global admin sends `{"off": {"listReads": true}, "reason": "…"}` to `PUT /api/v1/sharedwatch/off`. From the next read a list screen reads as its person again, and the watches stay shared ([Operations](operations.md#shared-live-lists-turning-them-off-while-the-servers-run)). Or set `features.sharedWatch.listReads=false` with another `helm upgrade`, which rolls k8s-service.

**Files in a chat question** (`ai.attachments`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --set ai.attachments.enabled=true
```

- AI Chat and the floating chat take images (PNG, JPEG, WebP, a GIF's first frame) and text files (`.log`, `.txt`, `.yaml`, `.yml`, `.json`, `.csv`, `.md`) by a button, a paste or a drop. A text file is masked as tool results are and cut at `maxTextChars`. **Images are not masked**: a screen that shows a secret sends it to the model, and the input says so while an image is attached.
- A Claude subscription model gets them too: the text files in the same blocks, the images as image blocks of the request Claude Code starts from. Claude Code writes each run's transcript, the question's files among it, into the run's temporary directory on ai-service's `/tmp` volume until the run ends.
- The server keeps no file: the question is saved with one line per file, and the browser tab that sent them sends them again with the next questions of that conversation. The `ai.chat.send` audit row lists each file's kind, name, size and sha256 head, never its content.
- The two chat routes, `/api/v1/ai/sessions/{id}/chat` and `/floating-chat`, take a body of up to `maxRequestMB` (25) at the gateway and in ai-service; the other routes keep their limits. In a measured turn with a 25 MB question, ai-service's memory peaked at 351 MiB of its 1 GiB and the gateway's at 41 MiB of its 256 MiB. Many at once need a larger `resources.aiService.limits.memory` or a smaller `maxRequestMB` ([Features](features.md)).
- The ConfigMap gains the `AI_ATTACHMENTS_*` lines and the gateway the chat routes' location, so the pods that read them roll once. Set `ai.attachments.enabled=false` with another `helm upgrade` to turn it off: nothing of it renders again, and the saved questions keep their one line per file.

**The AI switches of 0.8.2** (`ai.causeMode`, `ai.logReadWhole`)

They are turned on as [Upgrading from 0.8.1 to 0.8.2](upgrade-0.8.2.md#5-turning-the-ai-changes-on) says, and off by setting them back to `false`.

## 6. One-time effects of this upgrade

- The Kubeast pods are replaced, one at a time, for their new images; k8s-service's for its new variable too.
- A 0.8.2 console page left open during the upgrade draws the 0.8.2 screens, without the buttons, until it is loaded again.
- Migration 00037 adds `clusters.prometheus_tenant`, empty.
- The bundled PostgreSQL, Redis and the gateway keep their pods.

## 7. After you upgrade

```bash
helm list -n kubeast                 # CHART kubeast-0.8.3
kubectl -n kubeast get pods          # every pod Running and ready
helm get notes kubeast -n kubeast    # the install notes
```

Where a pod does not become ready, `kubectl -n kubeast logs deploy/<service>` says why, and `kubectl -n kubeast logs deploy/auth-service` says whether a migration failed.

## 8. Rolling back to 0.8.2

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.2
helm rollback kubeast <revision> -n kubeast
```

- **Database**: `helm rollback` runs no Down migration, so `clusters.prometheus_tenant` stays. The 0.8.2 services wait for schema 36 or later, which schema 37 meets, and read the other columns by name. A backup taken before 0.8.3 is restored as [Database: TLS, backup and restore](database-backup-restore.md#restoring) says; migration 00037 adds the column only where it is not there. In three rehearsals `helm rollback` took 17 to 39 s, 0.8.2 started on the schema 37 database with no migration error, its own end-to-end tests of the main screens passed there, the column and an off list of the shared live lists stayed through the rollback and the upgrade back, and the upgrade back to 0.8.3 had nothing to migrate.
- **Tenants**: 0.8.2 does not read `prometheus_tenant`, so a cluster's own Mimir URL is asked without a tenant again. The tenants stay in the database and are read again after an upgrade to 0.8.3.
- **Workload buttons**: 0.8.2's screens have none, and its k8s-service has no such routes. The audit rows they wrote stay.
- **Shared list reads and files**: 0.8.2 reads neither switch. Every list screen reads as the person, and a question saved with files keeps its one line per file as text.
- **Helm**: 0.8.2 takes no place for a Helm action, and its audit rows name no deleted revisions.
- **Servers**: a request ai-service's shutdown cuts is a 500 again.

## 9. Docker Compose

Upgrade from the checkout. The script keeps the passwords and keys in `.env`; a line you added goes, so add it again after the script, or run the script with `--skip-env`. Give it the gateway port you use:

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
git fetch --tags && git checkout v0.8.3
./install-docker.sh --port <your port>
```

If you set `KUBEAST_TAG`, set it to `v0.8.3` or unset it.

- **Shared list reads**: Compose sets `SHARED_WATCH_LIST_READS` to `false`, as the chart does.
- **Files in a chat question**: Compose sets none of the `AI_ATTACHMENTS_*` variables, so they stay off, and its gateway keeps 1 MiB for the chat routes.
- **The same as the chart**: the migration, the workload buttons, the tenant field, the Helm places and audit field, the screens and the AI changes.
- **Rollback**: `git checkout v0.8.2 && ./install-docker.sh --port <your port>`.
