**English** | [한국어](ko/high-availability.md)

# Running more than one replica

Every Kubeast service runs one pod by default.
For services that support multiple replicas, you can set the pod count yourself or use a HorizontalPodAutoscaler (HPA). The requirements and effects on console users depend on the service.

## Which services can run more than one

| Service | More than one pod | What a pod keeps | What it needs |
| --- | --- | --- | --- |
| gateway | yes | nothing; a WebSocket stays on the upstream connection it opened | — |
| frontend | yes | nothing (static files) | — |
| auth-service | yes | its audit store check, in its own memory (`audit.Guarded`: a pass stands 2 s, a failure is refused without waiting for a check for up to 30 s after the last check, the one check under way, `broken`, `failSeen`, which counts failed writes and probes, and `rowsRefused`, which counts rows refused for their text or begun past their caller's deadline); the count and time of its last log line of token version reads cut at 2 s, kept for each place (`where`), so each pod writes at most one line every 10 s for each place (`docs/audit-log-plan.md` D4); its background jobs take turns through database locks. Retention runs on one pod at a time: a run holds a PostgreSQL advisory lock on a connection of its own, outside the pod's pool, until its `admin.retention.purge` row is written, a pod whose daily turn comes meanwhile skips it, and a run after another pod's finds nothing left | `migrations.mode: job` (below) |
| session-service | yes | its audit store check, in its own memory (`audit.Guarded`: a pass stands 2 s, a failure is refused without waiting for a check for up to 30 s after the last check, the one check under way, `broken`, `failSeen`, which counts failed writes and probes, and `rowsRefused`, which counts rows refused for their text or begun past their caller's deadline); sessions and messages are in the database. With `retention.chatDays` set, the chat retention purge runs on one pod at a time: a run holds a PostgreSQL advisory lock on a connection of its own, outside the pod's pool, until its `admin.retention.purge` row is written, a pod whose daily turn comes meanwhile skips it, and a run after another pod's finds nothing left | — |
| ai-service | yes | its answer streams; a queued alert investigation is a database row one pod takes; Claude Code runs have a cap per pod (`ai.providers.claudeCode.maxConcurrent`) and one for the install; its audit readiness, in the process (a check's answer for 2 s, the one check under way and up to two let go (at most three check tasks per pod), `_write_broken`, `_fail_seen`, the count of failed writes and probes, and `_rows_refused`, the count of rows refused for their text) | — |
| k8s-service | yes, with Redis | the lists and watches of the clusters it serves, in its own memory, and the AI's node neighbours' answers for a minute (at most 256, with `features.nodeNeighbors` on, and 256 lines of the nodes' busiest CPU with its `busiestCPU`); the list, YAML and Helm caches are in Redis; a cluster's change reaches every pod within 10 s; a node drain's progress is in the database; its audit store check, in its own memory (`audit.Guarded`: a pass stands 2 s, a failure is refused without waiting for a check for up to 30 s after the last check, the one check under way, `broken`, `failSeen`, which counts failed writes and probes, and `rowsRefused`, which counts rows refused for their text or begun past their caller's deadline) | `redis.enabled: true` |
| tool-server | yes, with Redis | a cluster's kubeconfig for up to 10 s; it hears of a cluster's change through Redis | `redis.enabled: true` |
| ModelConfig controller | no, one pod | nothing; one pod works at a time (leader election), so the chart runs one | — |
| postgres (the chart's) | no, one pod | the data | for a database that outlives a node, use an external PostgreSQL (`postgresql.enabled: false`) |
| redis (the chart's) | no, one pod | caches and change notices only; a new pod starts empty and the caches fill again. While it does not answer, k8s-service's screens read the cluster: a cache command gives up within 0.5 s, and the cache then leaves Redis out for 3 s; a removal of cached entries Redis did not take is made up for by a flush before the cache reads Redis again | — |

The chart rejects `replicas.k8sService` or `replicas.toolServer` above 1 when `redis.enabled: false` and reports the reason.
The chart also rejects `sessionRecording.storage: file` with multiple k8s-service pods because they would all mount the same file volume. This applies when `replicas.k8sService` exceeds 1 or `autoscaling.k8sService` allows `maxReplicas` above 1. Use `s3` or `database` for recording with multiple pods. See [Operations](operations.md#terminals-and-followed-logs-on-their-own-server) for the file store's rollout behaviour.
`values-minimal.yaml` turns Redis off, so it runs one of each.

## Before you start

- Keep `redis.enabled: true`, the chart default, when you run more than one k8s-service or tool-server pod.
- With `topologySpread.enabled`, the chart prefers to spread each service across zones and nodes (`ScheduleAnyway`). Two pods can use separate nodes only if both nodes can host them. On a single node, they run together.
- Set `migrations.mode: job` if the database is large or you run at least two auth-service pods. With `startup`, pods that start together wait for the migration lock. If a pod waits longer than the 180 s startup probe allows, it restarts.
- If your load balancer sends traffic to pod IPs, as the AWS Load Balancer Controller does in IP mode, label the namespace `elbv2.k8s.aws/pod-readiness-gate-inject: enabled`. A new pod then receives traffic only when its target is healthy. Set the gateway's `preStop` wait long enough for the load balancer to stop sending new requests to a departing pod (docs/configuration.md). Run at least two controller pods. The controller chart defaults `replicaCount` to 2. If the only controller pod is evicted, target updates stop until it runs again on another node. With the readiness gate enabled on EKS 1.35 and AWS Load Balancer Controller v3.6.2, every second measured had a healthy gateway target.
  - When `ingress.enabled` is on and `ingress.annotations` sets `alb.ingress.kubernetes.io/target-type: ip`, the chart configures both the gateway and the AWS Application Load Balancer target group. Gateway pods wait 25 s before shutdown within a 55 s grace period. A longer `podShutdown.preStopSeconds` extends the wait, and 0 removes it. Use `gateway.preStopSeconds` for a separate gateway value.

    The Ingress requests a 20 s deregistration delay by appending `deregistration_delay.timeout_seconds=20` to `alb.ingress.kubernetes.io/target-group-attributes`. If the annotation already sets `deregistration_delay.timeout_seconds`, the chart preserves it. Other services keep `podShutdown.preStopSeconds` because the gateway reaches them through Kubernetes Services. You can keep `podShutdown.preStopSeconds: 25` and the delay you set manually for 0.7.8. The gateway still waits 25 s and the target group uses the specified delay. You can also return `podShutdown.preStopSeconds` to 5 for the other services while the gateway keeps 25 s.
  - We tested 0.7.8 with the 25 s wait on every pod and a 20 s deregistration delay, both set manually. Across two days and 18 gateway pod replacements, no requests failed, with either one or two gateway pods. None failed during a node drain that evicted only Kubeast pods with two pods per service.

    With the 0.7.8 defaults (5 s wait, 300 s deregistration delay), the load balancer sent new requests to a departing gateway after its wait ended, even though its target was already draining. This happened in 3 of 18 replacements and in none of 12 more with the readiness gate on. New requests arrived up to about 8 s after pod deletion. A third to half the requests during those 2–3 s returned 502 or 504. The cluster ran EKS 1.35 and AWS Load Balancer Controller v3.6.2 with one controller pod.

    Requests also failed during a drain with default settings, but the node held the only controller pod. The gateway target started draining 38 s after its pod was deleted, longer than even a 25 s gateway wait ([Measured on EKS](#measured-on-eks)). If a drain evicts the only controller pod, the load balancer can keep a target registered after the gateway finishes waiting.
  - The chart can inspect only the Ingress it renders. Configure `gateway.preStopSeconds: 25` and a 20 s target group deregistration delay yourself when the IP target type comes from IngressClassParams or the controller's `--default-target-type` flag. That flag defaults to `instance` and supplies `ip` only when configured that way and the Ingress specifies no target type. The same manual settings are needed with gateway Service annotations or your own TargetGroupBinding. Removing the annotation, including by rolling back to 0.7.8, can leave the delay at 20 s. To restore the load balancer default, set `deregistration_delay.timeout_seconds=300` in the annotation. A Network Load Balancer targeting pod IPs may behave similarly. That case hasn't been measured and the chart doesn't change its settings.
- Each pod opens its own database pool. Use the table below to add up the connections for all your pods. Keep the total below `max_connections`.

| Service | Connections per pod, at most | Where the number comes from |
| --- | --- | --- |
| auth-service | 20, plus 1 | `postgresql.pool.authService.maxConns`, and the retention lock (`internal/retention`), which holds a connection of its own outside the pool while a purge runs |
| session-service | 20, plus 1 with `retention.chatDays` set | `postgresql.pool.sessionService.maxConns`, and the chat retention lock (`internal/retention`), which holds a connection of its own outside the pool while a purge runs |
| k8s-service | 10, plus 1 | `postgresql.pool.k8sService.maxConns`, and the health status lock (`services/pkg/pglock`), which holds a connection of its own outside the pool; k8s-service-stream has the pool only |
| ai-service | 15 | `postgresql.pool.aiService.maxConns` |
| ModelConfig controller | 4 | `postgresql.pool.modelConfigController.maxConns`; one pod |
| migrations | 4, while they run | the migration pool (`dbsession.MigrationPoolMaxConns`) |
| tool-server, frontend, gateway | 0 | — |

The chart's postgres sets `max_connections` to `postgresql.maxConnections` (300), and an install stops when the pods could hold more: each pool times the pods while a rollout runs (one more than the count, each Deployment's `maxSurge` being 1, and autoscaling's `maxReplicas` where it is on), plus 4 for the migrations and 10 kept for psql and PostgreSQL's superuser slots (`templates/checks/db-connections.yaml`).
A token version read that auth-service cuts at 2 s keeps its connection's place in the pool until pgx has sent the cancel request and closed the connection, at most 15 s after the cut (`docs/audit-log-plan.md` D4): until then no new connection takes that place, so the pod holds no more than the table says, and after a pause of the database that cut many reads at once the pod's other reads and writes of the database wait for a place that much longer. Only a query whose cancel request did not reach the server can go on there after those 15 s, until `statement_timeout` (30 s), beside the new connection in its place; this sum does not count such queries.
For an external database, compare the total printed in NOTES with the database connection limit. The chart cannot read that limit. By default, 3 connections are reserved for superusers when the Kubeast user is not a superuser.
For example, one pod of each service can hold up to 156 connections with a rollout's extra pod counted, and three pods of each 290; `streams.enabled` adds k8s-service's pool for the stream server and its rollout's extra pod (20 by default), 310 with three pods of each, past the default 300. `retention.chatDays` adds one for each session-service pod and its rollout's extra pod: 294 with three pods of each.
Raise `postgresql.maxConnections`, lower the pools or the pod counts, or use a database that takes more connections.
The auth-service, session-service and k8s-service pools give a connection attempt 5 s to connect, set up TLS and sign in for each address the host name gives, where pgxpool alone gives two minutes, so while the database does not answer an attempt to one address ends at 5 s.
A `connect_timeout` above 0 in `DATABASE_URL`, or, when the URL has no `connect_timeout`, a `PGCONNECT_TIMEOUT` above 0 in a service's environment, gives those pools another limit.
Of the two, `PGCONNECT_TIMEOUT` is the safer: ai-service leaves the URL's query parameters other than `sslmode` and `sslrootcert` in the URL, and SQLAlchemy's asyncpg dialect passes them as keyword arguments to `asyncpg.connect()`, which has no `connect_timeout` (`services/ai-service/app/db_ssl.py`), so the parameter in the one URL every service reads can stop ai-service from connecting.

## Set the count

```yaml
replicas:
  k8sService: 2
  toolServer: 2
  gateway: 2
  frontend: 2
```

- With `pdb.enabled` (on by default), a service gets a PodDisruptionBudget when it runs at least two pods or autoscaling keeps `minReplicas` at 2 or higher. The budget allows `pdb.maxUnavailable` pods (1) to be evicted at once. A single-pod service gets no budget and won't block a drain.
- With a single pod, deleting or evicting it (including a node drain) leaves the service unavailable from the end of its preStop wait until the replacement is ready. Unlike a rollout, deletion doesn't start the replacement first. The screens get 502, 503 or 504 during this interval. With at least two pods, the others continue serving and the PDB prevents a drain from evicting them together.

  Each server has a startup probe that runs every second (`podStartup.quickReady`, docs/configuration.md). The replacement becomes ready about a second after it starts listening. With `podStartup.quickReady: false`, kind measurements showed about 1 s for auth-service, k8s-service and session-service, whose startup probe ran every 5 s. For ai-service, the frontend and the gateway, readiness ran every 10 s and the measured delay was about 6 s, or about 16 s if the first probe arrived before the new pod was up.

## Let an HPA set the count

```yaml
autoscaling:
  k8sService:
    enabled: true
    minReplicas: 2
    maxReplicas: 3
    targetCPUUtilizationPercentage: 80
```

- One `autoscaling/v2` HorizontalPodAutoscaler per service turned on, off by default. The keys are those of `replicas`.
- While it is on, the chart leaves `spec.replicas` out of that Deployment, so the HPA and the chart do not set the count in turn. `replicas.<service>` is not read.
- It scales on CPU only, as a share of `resources.<service>.requests.cpu`. The chart refuses autoscaling for a service without a CPU request, since the HPA then does nothing.
- There is no memory target: each k8s-service pod holds the lists of the clusters it serves, so more pods do not lower the memory of each.
- 80 is Kubernetes' own default target. Set yours from a load test of your install.
- `maxReplicas` above 1 for k8s-service or tool-server needs `redis.enabled: true`, as `replicas` does.
- The cluster needs metrics-server (`kubectl top pods` answers when it is there).
- The HPA sets a new pod's CPU aside until the pod is ready, so the CPU a k8s-service pod spends on its first lists does not count.

`behavior` goes into the HPA as written. Empty, Kubernetes scales down after 300 s of lower use.
A pod that leaves closes the WebSockets it holds, so for k8s-service you may want slower scale-down, for example:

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

Turning autoscaling on in a running release removes `spec.replicas` from the Deployment.
Kubernetes then sets the count to its default of 1 until the HPA's first sync (every 15 s by default) raises it to `minReplicas`, so all pods but one start to stop.
Turn it on at a quiet time, or follow "Migrating Deployments and StatefulSets to horizontal autoscaling" in the Kubernetes HPA documentation first.
Turning it off puts `replicas.<service>` back, unless the Deployment keeps the HPA's count.
The Deployment keeps that count on a release Helm 4 applies server-side, when the HPA has set a count other than `replicas.<service>`; with the defaults (`minReplicas` 2, `replicas` 1) it always has.
Helm 4 installs server-side by default, and later upgrades and rollbacks keep that mode.
`spec.replicas` then stays held by kube-controller-manager.
The `helm upgrade` or `helm rollback` that turns autoscaling off, or the next one, stops with a conflict over that field (`conflict with "kube-controller-manager" with subresource "scale" using apps/v1: .spec.replicas`).
Run that one command with `--force-conflicts`.
For an upgrade, setting `replicas.<service>` to the current pod count (`kubectl -n <namespace> get deploy`) also gets it through, until `replicas.<service>` is changed again.

Check it with `kubectl -n <namespace> get hpa`.

## What changes with more than one pod

- Any pod can handle a request, so neither the gateway nor an upstream load balancer needs session affinity (sticky sessions).
- A WebSocket (the live lists, a terminal) stays on the pod it opened. When that pod leaves — a rollout, a scale-down, a node drain — the browser connects again and reads the lists again; a followed log goes on after the last line it showed; a terminal ends, as it does on a restart with one pod. Reconnect can still reach the departing pod, which refuses new terminals. In a rollout on 2026-11-30, new connections reached it for 16 to 60 s. After a refusal, the terminal retries automatically 1.5 s later.
- A node shell's pod is written in the database (`node_shells`) with the k8s-service pod that opened it, which writes every 15 s that it is alive, over one connection it keeps from its pool while it holds a node shell. When that pod is killed (out of memory, a node lost), another k8s-service pod, or the restarted container of the same pod, deletes the shell's pod once the row has had no such write for a minute, looking every 30 s. A shell whose k8s-service pod is alive and reaches the database is never deleted by another: a pod that cannot write the heartbeat for 45 s (the database down, or its own way to it cut) closes its node shells itself first. The `k8s.session.end` rows of those shells stay in that pod's memory until the audit store takes rows again, then that pod writes them (at most 256 kept); a pod that stops first leaves them in its log's audit lines only.
- An approved AI write runs on the ai-service pod that took the approval, which keeps its runs in its own memory (`approval_runs`) only to close them: when its shutdown cuts a run (uvicorn cancels a request still running 20 s after SIGTERM), the pod ends it failed as interrupted with an `ai.tool.interrupt` row at once, and its lifespan's end waits up to 4 s for that. The approval request and any other request interrupted before it gets an answer return 503 with the reason "ai-service stopped before it answered this request; reload the page to see what it did". The pod logs one line for each such request. When the pod is killed before the outcome is written, or that close did not finish, the card says "running" until 10 minutes after the approval; then the first ai-service pod to look (a new approval card, the card opened, a pod's first database use) ends it failed as interrupted with an `ai.tool.interrupt` row, one pod for each approval since each ends it, with that row, in one transaction that holds the approval's row. A run takes far less than 10 minutes, so no pod ends a run another pod is still on. Whether the write changed the cluster is not known; nothing runs it again.
- A conversation keeps the answers of its reads for five minutes, in the ai-service pod that read them and, once an answer ends, in the database. An approved write drops them in the database and in the pod that took the approval, for an answer still being written there too. The other pods learn of it from the message the run leaves in the conversation, so an answer begun after that message reads the cluster again, whichever pod writes it. An answer another pod was writing meanwhile may use what it kept until it ends, and a run cut before its message leaves what the other pods kept; either was read at most five minutes before.
- Each k8s-service pod watches the clusters for itself, so two requests that land on two pods can be a watch event apart for a moment.
- Each k8s-service pod keeps the policy reports it read in its own memory for 60 s. A new policy report can take up to a minute to show in a drawer or a list read from the other pod; Refresh on the Policy Reports page reads them again on the pod it reaches.
- Each k8s-service pod reads and watches the clusters it serves: its informers start each kind with a watch list, which the API server counts as a watch, and an API server that does not serve watch lists gets one LIST of each kind instead. The API server sees that once per pod.
- Each k8s-service pod takes the memory one pod takes; the total grows with the pods.
- With `features.sharedWatch` on, each k8s-service pod maintains its own watches, subscriber lists and permission checks. Nodes and namespaces use the pod's informers. With `clusterScoped`, the API server sees up to one watch per pod for each other cluster-scoped kind open on that pod. With `namespaced`, the limit is one per kind, namespace and pod. Each pod checks its users with the cluster independently. N pods make N times as many checks, and the results for the same person on two pods can be up to a minute apart. The runtime settings a global admin turns off occupy one database row. Every pod reads it every 5 s, give or take a fifth, and immediately on a Redis notification. Replicas can differ for a few seconds. Each still shows only what its users may read. With `listReads` on, each pod makes its own shared read as `kubeast:cache`. A crowd spread across N pods can trigger up to N reads of the same list. Each pod keeps its own answer to the permission check for each person. With `firstRows` on, each pod sends the first rows of the lists on its own sockets from its own shared read and keeps nothing once they have gone; a person whose tabs are on two pods gets each pod's read.
- Where requests go out as the person (`auth.impersonation.enabled`), whether or not `features.sharedWatch` is on, each k8s-service pod keeps its own RBAC watch for each cluster it keeps access answers about and drops its own kept answers when a binding or role takes a right away. Each pod hears a change on its own, a moment apart, and a person whose tabs are on two pods is stopped on each as it hears it.
- Each k8s-service pod answers Cluster View's node boxes from its own informers and keeps the answers it gave the people who may see every namespace: at most 256 nodes and 8 MiB of answers (about 300 bytes a pod), and no pod row. A node's box is made once in each pod while the node's pods stay the same.
- Each k8s-service pod keeps the Prometheus answers it read for `multicluster.queryCacheTTLSec` (30 s), those read through the API server's proxy for each person apart: at most 8 192 answers and 16 MiB of them, the oldest leaving first, and an answer leaves once its time is up. Each pod asks Prometheus for itself.
- Each k8s-service pod makes its own reads for everyone asking at one moment (a drawer's events, a node's pods, the Timeline's and the events API's events, the Timeline's rollouts, the Pods page's and the node map's answers): a crowd makes about two of them in each pod, the one under way and one more for those who came during it, so up to about 2N over N pods.
- Limits that protect a pod — memory, work at once, live watches (`multicluster.wsMaxSubscriptions`) and their openings (`multicluster.wsWatchOpeningConcurrency`) — are per pod. So is the client rate to a cluster (`multicluster.clientQPS`): N pods can send N times as much.
- Each k8s-service pod has a separate circuit breaker for each registered cluster. If the API server sends no response headers, an in-flight read ends within `multicluster.clusterHeaderWaitSec` (20 s). After `multicluster.breakerConsecutiveFails` requests fail to reach the cluster, or a health check fails (checks run every 60 s), requests to that cluster immediately return 503. Each pod allows one retry per `multicluster.breakerOpenSec`, so N pods allow N retries per interval. Other clusters continue normally. Until the breaker opens, each read of that cluster can wait the whole `multicluster.clusterHeaderWaitSec`. One person reading alone, one read at a time, reaches `multicluster.breakerConsecutiveFails` only after about 100 s (5 × 20 s), so it is usually the next health check, within about one `multicluster.healthcheckIntervalSec` (60 s), that opens the breaker first.
- The turns of a log store that is a Loki Service read through its cluster's API server ([cluster requirements §14](cluster-requirements.md#14-log-store-log-search)) are per pod too: each k8s-service pod sends at most `features.logSearch.proxy.concurrency` (8) such reads to one cluster at once, so that cluster's API server holds up to 8 × the k8s-service pods (16 with two). Those reads are outside the API server's own request limits, so this is the whole of what Kubeast puts on it; lower the value when the pods grow. A read that finds every turn of its pod taken waits up to `features.logSearch.proxy.queueSeconds` (10 s), even when another pod has a free turn.
- On each pod, k8s-service counts the terminals (pod exec and node shell) and followed logs that each account keeps open. It refuses a new one above `multicluster.maxTerminalsPerAccount` or `multicluster.maxFollowedLogsPerAccount` (20 each). The counts are local to k8s-service, or to k8s-service-stream with `streams.enabled`. If the Service distributes connections over N pods, an account can hold up to N times each limit. Size for the per-pod limit. After a rollout, scale-down or node loss, followed logs move to surviving pods, which refuse connections beyond their own limits.
- Each pod also limits terminals and followed logs across all accounts to `multicluster.maxStreamsPerServer` (443). N pods can accept up to N times that many. On a kind node on 2026-11-22, each stream used about 0.37 MiB of pod memory. Raising the limit to about 1 160 can exhaust a 512 Mi pod. The chart uses that size for k8s-service-stream and gives k8s-service 768 Mi from v0.8.2. Followed logs from a departing pod move to the remaining pods, each subject to its own limit.

## Measured on EKS

These were measured on an EKS 1.35 cluster of three t3.medium on-demand nodes, behind an internal AWS Application Load Balancer that sends to pod IPs (AWS Load Balancer Controller v3.6.2), with the defaults of the 0.7.8 chart (a `preStop` wait of 5 s on the gateway too) and of the load balancer, and no pod readiness gate, unless a line names other values.
The same cluster's numbers for the upgrade from 0.7.7 are in [Upgrading from 0.7.7 to 0.7.8](upgrade-0.7.8.md#2-upgrade), and those for the `preStop` wait in [What changes by itself](upgrade-0.7.8.md#4-what-changes-by-itself).

- **Node drain**: on 2026-11-17, with two pods of each of the seven services that can run more than one, and their PodDisruptionBudgets, draining a node that held one pod of each and the Redis pod (the chart's PostgreSQL was on another node) with `kubectl drain` took 10 s, and the PodDisruptionBudgets held back no eviction. While the node was drained and its instance replaced by a new node, no request through the load balancer failed, reading `/healthz` and the dashboard overview through it once a second had no second without an answer, and the live list was back within 1.1 s. On 2026-11-21, on another EKS 1.35 cluster behind an AWS Application Load Balancer, a drain with the same defaults had 4 s without an answer, requests through the load balancer that failed and the live list cut for 23.1 s, but the node it emptied also held the only pod of the AWS Load Balancer Controller (that cluster ran one, so the targets were not updated until it ran again; its Helm chart's default `replicaCount` is 2) and pods of CoreDNS, the EBS CSI controller and metrics-server, and the gateway target became draining 38 s after its pod was deleted, so these numbers are not those of the defaults alone. A drain with `podShutdown.preStopSeconds: 25` and a 20 s deregistration delay evicted only Kubeast pods, its gateway target was draining within 1 s, and it had none of these. The two settings compare in the gateway pod replacements of [Before you start](#before-you-start).
- **HPA**: with an HPA on k8s-service and gateway at the chart's autoscaling defaults (2 to 3 pods at 80 % CPU, `behavior` empty), 32 clients in the cluster reading lists through the gateway for 240 s took both to 3 pods within 58 s, and both were back to 2 pods 337 s after the load ended. Turning the HPAs on took each Deployment to one pod until the HPA's first sync, as above, and closed the live list once, which was back within 1.2 s. No request through the load balancer failed while pods were added and removed, nor when the HPAs were turned on and off.

## Sizing

On 2026-11-21 we used the same setup as "Many users" in [Architecture](architecture.md#many-users). We ran kind on one node with KWOK simulating 50 000 pods and 1 001 nodes. The k8s-service limit was 512 Mi, the chart default at the time.
They compare pod counts with each other; on a real cluster the seconds differ.
T3 is the run of 500 different people keeping the Dashboard, Pods and Cluster View open for 6 minutes, then 100 of them opening those screens at the same instant; its p95 is that of the 6 minutes.
In T5, where pods were replaced while live lists were open, one pod's memory went up to 415, 356 and 298 MiB with 1, 2 and 3 pods.

| k8s-service pods | Memory per pod, idle / busy | Memory in total | Watches the API server holds for Kubeast | p95 of 500 people's usual use | Answers other than 200 during a rollout |
| --- | --- | --- | --- | --- | --- |
| 1 | idle p90 113 / busy max in T3 416 MiB | 416 MiB (most at one second of T3, all pods) | informers 7 · at most 1731 during T3 | 17 ms (T3) | 0 of 656 (none) |
| 2 | idle p90 112 · 109 / busy max in T3 322 · 289 MiB | 603 MiB (most at one second of T3, all pods) | informers 14 · at most 1738 during T3 | 31 ms (T3) | 0 of 730 (none) |
| 3 | idle p90 107 · 106 · 103 / busy max in T3 239 · 245 · 265 MiB | 736 MiB (most at one second of T3, all pods) | informers 21 · at most 1745 during T3 | 33 ms (T3) | 0 of 806 (none) |
