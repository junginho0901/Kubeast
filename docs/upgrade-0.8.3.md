**English** | [한국어](ko/upgrade-0.8.3.md)

# Upgrading from 0.8.2 to 0.8.3

**You can keep your current chart values.** The new switches `features.sharedWatch.listReads` and `ai.attachments` are off by default. Both `ai.causeMode` and `ai.logReadWhole` stay off by default. On a Claude subscription, Claude Code's turn and time limits have new defaults, 20 turns and 600 s ([3](#3-values-you-must-change)). As soon as you upgrade, a role with `resource.<kind>.edit` for a Deployment, StatefulSet or DaemonSet sees Restart and Set image for that kind. Deployments and StatefulSets also have Scale ([1.4](#14-who-sees-the-workload-buttons)). A script that runs several Helm actions through Kubeast at once may get a 503. A script that reads their audit rows may see a new field ([1.5](#15-scripts-that-run-helm-actions-through-kubeast)).

For an upgrade from 0.8.2 to 0.8.3, check the prerequisites below. The guide covers automatic and one-time changes, the new values, how to enable or disable each switch, and how to roll back.
Use the upgrade command in [Getting started](getting-started.md#upgrade) with `--version 0.8.3`.

The commands use release `kubeast` in namespace `kubeast`. Substitute your own release and namespace.

## In short

- Start with the dry run in [1.2](#12-rehearse-with-a-dry-run). It runs every check that can stop the upgrade without changing anything.
- If you're running 0.8.1 or earlier, upgrade to 0.8.2 first ([1.1](#11-where-you-are)).
- The new `features.sharedWatch.listReads` switch is off by default. Enable it to share reads for kinds whose live lists already share a watch. When people open the same list at the same time, Kubeast can read it once for everyone who has permission to list that kind there ([5](#5-turning-the-new-switches-on-and-off)).
- The new `ai.attachments` switch is off by default. Enable it to attach images and text files to questions in AI Chat or the floating chat, including when you use a Claude subscription ([5](#5-turning-the-new-switches-on-and-off)).
- As in 0.8.2, `ai.causeMode` and `ai.logReadWhole` are off by default ([3](#3-values-you-must-change)).
- On a Claude subscription, Claude Code now allows 20 turns and 600 s per run by default, up from 10 and 300 s. Values you set yourself are kept ([3](#3-values-you-must-change)).
- If your role lets you edit a Deployment, StatefulSet or DaemonSet, you'll see Restart and Set image in its row menu and drawer. Deployments and StatefulSets also have Scale. The buttons have no switch ([1.4](#14-who-sees-the-workload-buttons)).
- To set a Grafana Mimir tenant for a cluster's own Prometheus URL, go to Admin → Clusters → Edit. Leave the field empty to send requests without a tenant, as in 0.8.2 ([4](#4-what-changes-by-itself)).
- Migration 00037 takes the database from schema 36 to 37. Its only change is to add the `clusters.prometheus_tenant` column ([2](#2-upgrade)).
- The chart adds one k8s-service variable, `SHARED_WATCH_LIST_READS: "false"`, and changes two ConfigMap lines for the new Claude Code limits. The pods pick these up when they roll once for their new images. The gateway's live list location now times out after 75 s, so the gateway pods roll once too ([3](#3-values-you-must-change)).
- If you use an external database with `networkPolicy.enabled`, the ai-service NetworkPolicy also includes the database port ([1.6](#16-an-external-database-with-networkpolicy)).
- Back up the database first ([1.3](#13-back-up-the-database)). A rollback to 0.8.2 keeps the 0.8.3 database. You can run 0.8.2 on that database or restore the backup if you need the data as it was before the upgrade ([8](#8-rolling-back-to-082)).

## 1. Before you upgrade

### 1.1 Where you are

```bash
helm list -n kubeast                          # CHART kubeast-0.8.2
helm get values kubeast -n kubeast -o yaml    # the values you set yourself
```

If you're running 0.8.1 or earlier, follow [Upgrading from 0.8.1 to 0.8.2](upgrade-0.8.2.md) to reach 0.8.2 first. Wait for that upgrade to settle before continuing.

### 1.2 Rehearse with a dry run

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

The dry run renders 0.8.3 with your values without changing anything. If a check fails, Helm reports what to change. The chart defaults pass the new checks in 0.8.3.

- To turn on `features.sharedWatch.listReads`, you must also turn on both `enabled` and `clusterScoped`. Otherwise the render stops.
- When `ai.attachments.enabled` is on, the render stops if `maxRequestMB` is outside 1 to 100 or either `maxImageMB` or `maxTextFileMB` is below 1. It also stops if `imageMaxEdge` is outside 200 to 8000, `maxTextChars` is below 1000, or both `maxImages` and `maxTextFiles` are 0.

### 1.3 Back up the database

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
```

For an external database, use its own backup procedure. See [Database: TLS, backup and restore](database-backup-restore.md#backing-up-the-in-cluster-database) for both backup methods and the restore procedure.

### 1.4 Who sees the workload buttons

The list row menu and drawer header offer Restart and Set image for Deployments, StatefulSets and DaemonSets. Deployments and StatefulSets also have Scale. Each action runs against the cluster as the person and requires `resource.<kind>.edit` on that cluster, just like the AI tools `k8s_rollout` (restart), `k8s_scale` and `k8s_patch_resource`.

- The Write and Admin roles have this permission and see the buttons. Read does not. A custom role sees them if it has edit permission for the kind. The role editor's Restart key (`resource.workload.restart`) alone does not grant access.
- The buttons have no switch. If a role should not restart, scale or change images in the console, keep `resource.<kind>.edit` out of that role. The AI and YAML editor already use that permission.
- For workloads managed by an Argo CD Application, the window warns that the next sync will revert the change (`gitops.argocd.mode: warn`). In `block` mode the drawer hides the buttons. The server returns 409 for the change, as it does for every write there.
- Each change creates an audit row under `k8s.<kind>.restart`, `k8s.<kind>.scale` or `k8s.<kind>.set_image` ([Features](features.md#workload-buttons), [Audit log plan](audit-log-plan.md)).

### 1.5 Scripts that run Helm actions through Kubeast

- Helm reads every revision for an upgrade, upgrade preview, rollback or uninstall through Kubeast. Each action waits for one of 2 slots in the k8s-service instance handling it. If no slot opens within 10 s, the request returns 503 with a reason to retry. With a release of 157 revisions, each action held 110 to 175 MiB. Three concurrent actions pushed k8s-service past its memory limit. Scripts that run several actions at once can retry after that 503.
- When a Helm upgrade or rollback in Kubeast deletes old revisions to keep the newest `features.helmReleases.maxHistory`, its audit row includes their revision numbers in `after.deletedRevisions`. This includes revisions Helm deleted before the action failed. Scripts that read the audit rows see the extra field only if revisions were deleted.

### 1.6 An external database with NetworkPolicy

If you use an external database (`postgresql.enabled: false`) with `networkPolicy.enabled`, the ai-service NetworkPolicy now includes the database port on the private ranges excluded by its 443 rule and on each `networkPolicy.allowExternalEgressCIDRs` block. In tests on EKS, VPC CNI network policy matched an address against the longest block containing it. Only ai-service failed to reach a PostgreSQL Service in another namespace and returned 503 `audit unavailable`. Only that policy changes, and only for an external database. The policy for the chart's PostgreSQL stays the same ([Cluster requirements](cluster-requirements.md)).

### 1.7 The bundled PostgreSQL image

The chart keeps `postgres:18-alpine` for `images.postgres`. Its `gosu` binary is reported for CVE-2025-68121 (critical, in Go's `crypto/tls`). This advisory cannot reach Kubeast. The `gosu` binary contains no `crypto/tls` code, and the chart runs PostgreSQL as uid 70, so the image's entrypoint does not start the binary. High findings in Alpine's libxml2 and the Go standard library used to build `gosu` remain until upstream rebuilds the image. Kubeast's own images do not contain those findings. For production, use an external PostgreSQL (`postgresql.enabled: false`). See [Running more than one replica](high-availability.md#which-services-can-run-more-than-one) and [Database: TLS, backup and restore](database-backup-restore.md#tls-to-the-database).

## 2. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values
```

- At startup, auth-service applies migration 00037 unless you use `migrations.mode: job`, in which case the migration Job applies it. The migration adds `clusters.prometheus_tenant`, initially empty for every cluster. It changes no other table. The auth-service, session-service, k8s-service and ai-service pods wait for schema 37. In the rehearsals below, migration took 3 to 207 ms on a nearly empty database.
- Without `--wait`, `helm upgrade` finishes before the pods are ready. Check them afterward ([7](#7-after-you-upgrade)). If migration fails, old pods for the four services that wait for it remain alongside new pods for the other services. The failure shows only in the waiting pods and the auth-service log. With `migrations.mode: job`, the Job fails and none of the services change.
- Each Kubeast Deployment rolls one pod at a time to pick up its new image. As in 0.8.2, a terminal or followed log on a pod ends when that pod stops. If Reconnect reaches the k8s-service pod being replaced, the terminal retries automatically after 1.5 s.
- The bundled PostgreSQL, Redis and gateway pods stay in place during the 0.8.3 upgrade.
- As in 0.8.2, `--reuse-values` stops the upgrade and prints a hint.
- We rehearsed the upgrade from 0.8.2 six times on kind with Kubernetes 1.37.0 and Helm 4.2.4. We tested chart defaults, `secrets.existingSecret` with and without another key, an external database, three replicas and AI disabled. Each `helm upgrade` took 30 to 33 s. All 0.8.2 pods were gone 13 to 16 s after the first deletion. We requested six routes once a second throughout the upgrade (gateway, sign-in keys, console page, cluster list, chat sessions and signed-in account). Every response was 200. None hung, and the slowest took 0.47 s. The bundled PostgreSQL pod stayed in place and migration 00037 ran once. On Kubernetes 1.29.14, an installation of 0.8.2 with `podShutdown.preStopSeconds: 0` also upgraded and all Deployments became ready.

## 3. Values you must change

None.

The new switches are **off** by default, even when you keep your 0.8.2 values with `--reset-then-reuse-values`.

- The alpha switch `features.sharedWatch.listReads` requires `features.sharedWatch.enabled`, `nodes` and `clusterScoped`. For namespaced kinds, also enable `namespaced`. With shared reads off, every list screen reads as the person, as in 0.8.2.
- `ai.attachments.enabled` is in alpha. The attachment settings and their defaults are `maxImages` (8), `maxImageMB` (20), `imageMaxEdge` (2576), `maxTextFiles` (10), `maxTextFileMB` (2), `maxTextChars` (200000), `maxRequestMB` (25) and `resendTurns` (0). With the switch off, the chart renders nothing for attachments. Neither chat shows a file button, and a request with a file returns 400.

`ai.causeMode` and `ai.logReadWhole` stay off by default. We tested 0.8.3 with both on against 0.8.2 with both off. Answers identified the cause more often on cause questions and on questions where the cause appeared in a container log. On a second set of fault scenarios, the model solved about as many cases with the switches on as with them off. The gain was too small to enable them by default. You can enable either switch for your installation ([5](#5-turning-the-new-switches-on-and-off)).

Two Claude Code limits have new defaults. `ai.providers.claudeCode.maxTurns` is now 20, the same as `ai.chat.maxSteps`, instead of 10. `ai.providers.claudeCode.turnTimeoutSeconds` is now 600 instead of 300. On a Claude subscription, a chat answer can use up to twice as many model calls before its closing call, and one run can take up to 10 minutes. A run that does not end holds its slot until then, so with `maxConcurrent` at 2 another question may end as busy after `queueWaitSeconds` (60 s). Values you set yourself are kept. Set `maxTurns: 10` and `turnTimeoutSeconds: 300` to keep the 0.8.2 limits.

With default values, the rendered chart changes the image versions, one k8s-service line, two ConfigMap lines and the gateway's live list timeouts. The new variable is `SHARED_WATCH_LIST_READS: "false"`. The ConfigMap sets `AI_CLAUDE_CODE_MAX_TURNS: "20"` and `AI_CLAUDE_CODE_TURN_TIMEOUT: "600"`, so its checksum changes. The pods pick these up when they roll once for their new images. The gateway's nginx.conf gives the live list location 75 s read and send timeouts instead of 600 s, so its checksum changes and the gateway pods roll once. If you enable `modules.dashboards`, `modules.deploy` or `modules.ci`, the ConfigMap lists the enabled modules in `MODULES_ON`. These modules have no screens yet, so the console looks the same. The 0.8.3 chart adds no chart object, ClusterRole or Role.

## 4. What changes by itself

**Workloads**

- Roles that can edit a Deployment, StatefulSet or DaemonSet now see Restart and Set image for that kind ([1.4](#14-who-sees-the-workload-buttons)). Deployments and StatefulSets also have Scale. The Scale window names the HorizontalPodAutoscaler targeting the workload and warns that it may soon change the replica count back.
- Revisions and rollback now use the workload kind from the matched route. They reach the requested workload even in a namespace named `deployments` or `daemonsets`.

**Clusters and metrics**

- For a cluster's own Prometheus URL, set "Tenant (X-Scope-OrgID)" in Admin → Clusters → Edit or set `prometheus_tenant` through `PATCH /api/v1/clusters/{id}`. Enter one tenant ID or join several with `|` for Mimir tenant federation. k8s-service sends the value in `X-Scope-OrgID` with each request to that URL. If you leave it empty, it sends no tenant header, as in 0.8.2. The deployment-wide store still uses `features.prometheus.tenant`. The `admin.cluster.update` audit row records the cluster's tenant in `after` ([Operations](operations.md)).

**Helm releases**

- Helm actions that read every revision wait for one of 2 slots per k8s-service instance. If no slot opens in time, the request returns 503 ([1.5](#15-scripts-that-run-helm-actions-through-kubeast)).
- When Helm deletes revisions during an upgrade or rollback, the audit row lists their revision numbers in `after.deletedRevisions`. If Helm deletes none, the field is absent.

**Servers**

- If shutdown interrupts an ai-service request before it answers, 20 s after SIGTERM, the request now returns 503 with the reason "ai-service stopped before it answered this request; reload the page to see what it did". The pod logs one line. Previously the response was 500 and the log contained a traceback. An approval interrupted during its run still ends in failure as interrupted ([High availability](high-availability.md)).
- When a k8s-service pod shuts down, it now closes the connections the gateway keeps open to it. A followed log's reconnect and a terminal's Reconnect then go through the Service to a pod that stays. Previously the departing stream server could refuse them for up to 60 s.
- The gateway now closes a live list's socket when nothing has come from k8s-service on it for 75 s, the time of three pings. It used to wait 600 s. The other long-lived locations keep 600 to 3 600 s ([Cluster requirements](cluster-requirements.md)).
- k8s-service sends a live list's socket a frame first and one with each ping when the console asks for it. The console opens another socket when no frame has come for 60 s, or none within 10 s of opening. A list whose socket stopped carrying anything now connects again by itself within a minute. A console in front of a k8s-service that sends no such frame, during an upgrade or after a rollback, keeps its sockets as before.
- The k8s-service watch reader now reads live lists directly into client-go's event buffer. Decoding 1 000 pod events took 21 ms and 6.8 MB, down from 49 ms and 10.5 MB. The frames are unchanged ([Architecture](architecture.md#many-different-people-on-a-large-cluster)).
- The `GET /api/v1/cluster/features` response lists enabled modules in `modules.enabled`. With default values the list is `["console"]` ([Core and modules](core-and-modules.md)).

**Screens**

- If a screen, detail drawer or floating chat fails to render, its area now shows the error and Retry. Previously the whole console went blank until you reloaded it.
- If the server rejects a chat question with an HTTP error such as a 503 or a 413 for exceeding a limit, the question returns to the input below the reason unless you've already typed something else there.
- AI chat charts use new colour tokens set to the previous colours, so the charts look the same.

**AI, with the switches of 0.8.2 on**

- With `ai.causeMode` on, cause questions on a Claude subscription use the same incident brief, notes and cause conclusion as questions sent with an API key. Each note goes to a follow-up Claude Code run within the turns left under `ai.providers.claudeCode.maxTurns`. If that run fails, the draft answer stands ([Features](features.md), [AI alerts](ai-alerts.md)).
- With `ai.causeMode` on, alert investigations on a Claude subscription also get the notes and the cause conclusion. Each note goes to a follow-up Claude Code run within the investigation's `maxSteps`, less the closing call. If that run fails, the report stands and `result.cause_checks.note_run_failed` records why ([AI alerts](ai-alerts.md)).
- With `ai.askOnceMore` on, AI Chat on a Claude subscription gets the same reminder as with an API key when an answer called no tool and only says what it will read. The reminder goes to a follow-up Claude Code run. If that run fails, the turn ends with its error ([Features](features.md)).
- With `ai.logReadWhole`, reading a restarted container's current run also returns the last lines and first error and warning shapes from its previous run. A line with its own log level starts a new stack even if the line begins with a space ([Features](features.md)).

## 5. Turning the new switches on and off

**Shared list reads** (`features.sharedWatch.listReads`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values \
  --set features.sharedWatch.enabled=true --set features.sharedWatch.nodes=true \
  --set features.sharedWatch.clusterScoped=true --set features.sharedWatch.namespaced=true \
  --set features.sharedWatch.listReads=true
```

- For kinds whose live lists share a watch, Kubeast reads once as `kubeast:cache` for people requesting the same list on the same cluster at the same time. It first checks whether each person may list that kind there as themselves. It keeps the permission answer for up to a minute. A 403 on the person's own read clears their cached answer.
- Requests still run as the person if they include a selector or a parameter other than `cluster` and `force_refresh`. The same applies to all-namespace reads with a namespace-limited grant, recorded AI tool calls and reads of kinds through the dynamic client. The counter `kubeast_shared_list_reads_total` records which path each read took ([Metrics](metrics.md)).
- On a 1,000-node simulated cluster, 100 and 700 people opened lists at the same time. Compared with watch sharing alone, the number of requests sent as each person fell by 22 to 61 %, with no increase in the time until all lists opened. At 700 people, peak k8s-service memory was 3 to 8 MiB lower than with watch sharing alone. The main savings were in API server requests ([Configuration](configuration.md#stages-of-new-values)).
- To turn off shared reads alone at runtime, a global admin can send `{"off": {"listReads": true}, "reason": "…"}` to `PUT /api/v1/sharedwatch/off`. Starting with the next read, list screens read as the person while watches stay shared ([Operations](operations.md#shared-live-lists-turning-them-off-while-the-servers-run)). You can also set `features.sharedWatch.listReads=false` in another `helm upgrade`, which rolls k8s-service.

**Files in a chat question** (`ai.attachments`, alpha)

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.3 \
  -n kubeast --reset-then-reuse-values --set ai.attachments.enabled=true
```

- In AI Chat or the floating chat, use the attachment button, paste or drag and drop to attach images (PNG, JPEG, WebP or a GIF's first frame) and text files (`.log`, `.txt`, `.yaml`, `.yml`, `.json`, `.csv`, `.md`). Text files use the same masking as tool results and are truncated at `maxTextChars`. **Images are not masked.** While an image is attached, the input warns you that any secret visible in it goes to the model.
- Claude subscription models also receive attachments. Claude Code's initial request carries text files in the same blocks and each image in an image block. Claude Code writes the run transcript, including the question's files, to the run's temporary directory on ai-service's `/tmp` volume. The transcript is removed when the run ends.
- The server saves only one line per attachment with the question. The tab that sent the files resends them with later questions in that conversation. The `ai.chat.send` audit row lists each file's kind, name, size and sha256 prefix. It never records file contents.
- At the gateway and ai-service, the two chat routes `/api/v1/ai/sessions/{id}/chat` and `/floating-chat` accept request bodies up to `maxRequestMB` (25). Other routes keep their limits. With one 25 MB question, ai-service memory peaked at 351 MiB of its 1 GiB limit and the gateway at 41 MiB of its 256 MiB limit. For many concurrent requests, increase `resources.aiService.limits.memory` or lower `maxRequestMB` ([Features](features.md)).
- The ConfigMap gains the `AI_ATTACHMENTS_*` lines and the gateway gains a location for the chat routes. Pods that read the changes roll once. To turn attachments off, set `ai.attachments.enabled=false` in another `helm upgrade`. The chart then renders nothing for attachments. Saved questions keep their one line per file.

**The AI switches of 0.8.2** (`ai.causeMode`, `ai.logReadWhole`)

Follow [Upgrading from 0.8.1 to 0.8.2](upgrade-0.8.2.md#5-turning-the-ai-changes-on) to enable these switches. To turn them off, set them back to `false`.

## 6. One-time effects of this upgrade

- Kubeast replaces pods one at a time for their new images. The k8s-service pods also pick up their new variable, and the pods that read the ConfigMap pick up the new Claude Code limits.
- A 0.8.2 console page left open during the upgrade keeps showing the 0.8.2 screens without workload buttons until you reload it.
- Migration 00037 adds `clusters.prometheus_tenant` with an empty value.
- The bundled PostgreSQL and Redis keep their pods. The gateway pods roll once for their changed nginx.conf.

## 7. After you upgrade

```bash
helm list -n kubeast                 # CHART kubeast-0.8.3
kubectl -n kubeast get pods          # every pod Running and ready
helm get notes kubeast -n kubeast    # the install notes
```

If a pod doesn't become ready, check `kubectl -n kubeast logs deploy/<service>` for the reason. Use `kubectl -n kubeast logs deploy/auth-service` to see whether a migration failed.

## 8. Rolling back to 0.8.2

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.2
helm rollback kubeast <revision> -n kubeast
```

- For the **database**, `helm rollback` runs no Down migration, so `clusters.prometheus_tenant` stays. The 0.8.2 services wait for schema 36 or later and read the other columns by name. Schema 37 meets that requirement. To restore a backup taken before 0.8.3, follow [Database: TLS, backup and restore](database-backup-restore.md#restoring). Migration 00037 adds the column only if it is missing. In three rehearsals, `helm rollback` took 17 to 39 s. Version 0.8.2 started on the schema 37 database without a migration error and passed its end-to-end tests of the main screens. The column and the shared live lists' off list survived rollback and re-upgrade. The upgrade back to 0.8.3 had nothing to migrate.
- For Mimir **tenants**, version 0.8.2 ignores `prometheus_tenant`. Requests to a cluster's own Mimir URL again go out without a tenant. The tenant values stay in the database and take effect again after you upgrade to 0.8.3.
- Version 0.8.2 has no **workload buttons** or corresponding k8s-service routes. Existing audit rows remain.
- Version 0.8.2 ignores both switches for **shared list reads and files**. Each list screen reads as the person. Questions saved with attachments keep their one line per file as text.
- Version 0.8.2 runs **Helm** actions without reserving a slot. Its audit rows omit deleted revision numbers.
- If shutdown interrupts an **ai-service** request, the response is 500 again.

## 9. Docker Compose

Upgrade from the checkout. The script keeps the passwords and keys in `.env` but drops any lines you added. Restore those lines after running the script or pass `--skip-env`. Use your gateway port.

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.3.dump
git fetch --tags && git checkout v0.8.3
./install-docker.sh --port <your port>
```

If you set `KUBEAST_TAG`, set it to `v0.8.3` or unset it.

- For **shared list reads**, Compose follows the chart and sets `SHARED_WATCH_LIST_READS` to `false`.
- For **files in a chat question**, Compose sets none of the `AI_ATTACHMENTS_*` variables, so attachments stay off. Its gateway keeps the 1 MiB limit on the chat routes.
- The migration, workload buttons, tenant field, Helm concurrency slots and audit field, screens and AI changes all work **the same as in the chart**.
- **Rollback**: `git checkout v0.8.2 && ./install-docker.sh --port <your port>`.
