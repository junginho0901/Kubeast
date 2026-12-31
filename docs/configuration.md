**English** | [한국어](ko/configuration.md)

# Configuration (values.yaml)


Frequently used values:

```yaml
global:
  # The released chart already holds its own version. Set this only to run another build.
  imageTag: "vX.Y.Z"

# Initial admin account — leave password empty to generate a random one at install
admin:
  email: admin
  password: ""          # generated automatically when empty (look it up in the secret)
  enabled: true         # false turns this account off ("Turning off the built-in admin" below)

# JWT signing key. When empty, it is generated at install, kept in a Secret (kubeast-auth-keys) and reused on upgrade.
# Set this if you manage your own Secret (key name jwt_private.pem).
# The key is RSA of 2048 bits or more: auth-service stops at start with a smaller one. The chart makes a 4096-bit key.
# Tokens last 15 minutes (the UI renews them automatically while you are active).
# Self sign-up and demo accounts are off by default.
auth:
  signingKey:
    existingSecret: ""
  tokenTTLMinutes: 15
  allowRegistration: false
  bootstrapDemoUsers: false
  passwordMinLength: 12
  # Hours a temporary password signs in (0 = no limit).
  tempPasswordHours: 72
  # Minutes a sign-in counts where Kubeast asks again who you are (0 asks nothing).
  recentSignInMinutes: 15
  # Single sign-on (oidc.md). Groups that give an addon on top of a person's role on a cluster (oidc.md "Addons from groups").
  # A group named <prefix><cluster id>:<addon>, or listed as <group>=<cluster id>:<addon>. With both empty, single sign-on leaves addons alone.
  oidc:
    clusterAddonGroupPrefix: ""  # "kubeast:addon:"
    clusterAddonGroupMapping: []  # [dev=alpha:dashboard-write]
  # Session cookie Secure flag (the cookie is sent only over HTTPS). Keep true behind TLS (Ingress or Gateway API).
  # Set false only when you use a non-localhost address over plain http; otherwise the login cookie is dropped.
  # With true the sign-in cookie is named __Host-kubeast.token, with false kubeast.token (security-audit.md).
  cookieSecure: true
  # Impersonates the logged-in user (email) on the cluster. The cluster RBAC makes
  # the final decision, and the user shows up in the K8s audit log.
  # Apply the RBAC below to every cluster you register:
  #   helm template kubeast helm/kubeast -s templates/impersonation-rbac.yaml | kubectl --context <cluster> apply -f -
  # Or apply it together with the custom roles, Read proxy and log file permissions below in one go
  # (unused templates are skipped, docs/cluster-requirements.md §1):
  #   scripts/render-target-rbac.sh -f values.yaml -f <that cluster's values> | kubectl --context <cluster> apply -f -
  # Kubeast credentials need only the ClusterRole kubeast-impersonator. It also lets them get the kube-system
  # namespace, whose UID refuses a second entry for one cluster and a registered cluster's kubeconfig replaced
  # by another cluster's; a credential without that get is registered without a UID or a duplicate check, and replacing the kubeconfig asks first.
  # The k8s-service and tool-server ServiceAccounts in the cluster Kubeast is installed in also get only this,
  # plus a Role to read the kubeconfig Secret. When false, they get cluster-admin as before. auth-service may
  # get the kube-system namespace of that cluster (its UID, so a kubeconfig of the same cluster is not
  # registered twice).
  # A custom role (other than Read/Write/Admin) granted on a cluster acts as the group kubeast:role:<slug>.
  # The RBAC above allows impersonating only the 4 fixed groups, so list the role in customRoles:
  # that group is then allowed and bound to the listed ClusterRoles.
  # Apply the same render on each registered cluster:
  #   helm template kubeast helm/kubeast -s templates/impersonation-custom-roles.yaml -f values.yaml | kubectl --context <cluster> apply -f -
  # Namespace-scoped grants (group kubeast:role:<slug>, whether Read/Write/Admin or custom)
  # are bound with a RoleBinding in each namespace when you list namespaces in the entry.
  # Read (kubeast:viewer) is plain view with no proxy access, so the Prometheus and OpenCost screens are refused.
  # Listing that cluster's Services in viewerProxyServices creates a Role in that Namespace that
  # allows only GET on "<service>:<port>". Other Services, POST and NS-scoped grants are still refused.
  # Apply it per cluster, with that cluster's values:
  #   helm template kubeast helm/kubeast -s templates/impersonation-viewer-proxy.yaml -f values.yaml | kubectl --context <cluster> apply -f -
  impersonation:
    enabled: true
    clusterRoles: true
    alertEditor: false  # (alpha) true: ClusterRole kubeast:alert-editor (PrometheusRules) for the Write group, for alerting.mode b (cluster-requirements §1)
    alertReceiverEditor: false  # (alpha) true: ClusterRole kubeast:alert-receiver-editor, bound to no group, for a custom role (cluster-requirements §1)
    userPrefix: ""  # e.g. kubeast:user: — before a person's address; moves User bindings to a new name (cluster-requirements §1)
    # A screen served from kubeast:cache asks whether the person may list or get what it shows. On, that read check
    # goes out once per group set as kubeast:group-check:<made at each start> and its allow stands for everyone with
    # those groups up to a minute (less when the cluster's RBAC takes the right away: the RBAC watch drops it at once);
    # a refusal is asked again as the person. The cluster's audit log then names that
    # name for those checks. It relies on every authorizer allowing a person what it allows that name with the
    # person's groups: list a cluster with an authorizer that answers by user name (ahead of RBAC or after it), or
    # that limits the user names Kubeast may act as, and never bind the name (cluster-requirements §1).
    sharedReadChecks:
      enabled: false
      excludeClusters: []  # registered cluster ids that keep asking each person
    customRoles: []
    #  - name: Read
    #    namespaces: [team-a, team-b]
    #    clusterRoles: [view]
    #  - name: sre-readonly
    #    clusterRoles: [view, "kubeast:cluster-reader"]
    viewerProxyServices: []
    #  - {namespace: monitoring, service: prometheus, port: 9090}
    #  - {namespace: opencost, service: opencost, port: 9003}
    #  - {namespace: loki, service: loki, port: 3100}                     # a log store Service (cluster-requirements §14)
    #  - {namespace: loki, service: loki-gateway, port: 443, https: true}  # "https:loki-gateway:443", reached over TLS
  # Temporary access requests (off by default). When on:
  # - In Settings → Cluster access, users request a higher role (up to Write by default) on a cluster
  #   they already have access to, for up to maxHours, with a reason.
  # - An admin (other than the requester) approves or rejects it in Admin → Access requests.
  # - Once approved, the requester logs in again and comes in with that role. When the time is up,
  #   it automatically goes back to the previous role (audit log access.request.* / access.grant.expire).
  # It takes effect only on clusters whose RBAC binds that role's group: on a production cluster
  # that binds only viewer, the user still gets 403 after elevation.
  # roles names each role exactly; an entry that is a built-in's name in other capitals (WRITE) stands for the built-in.
  accessRequests:
    enabled: false
    maxHours: 8
    roles: [Write]
  # "Where do I request access" for users with no cluster at all, shown under "No accessible cluster"
  # on the dashboard and in Settings: one line of text and an http(s) link (an internal request form, etc.).
  # Quote the text if it contains # (a YAML comment). When empty, only the generic text is shown.
  accessHelp:
    text: ""
    url: ""
  # One-time codes for registering a cluster from a laptop. Register cluster → CLI makes a code and shows one command:
  # kubeast-cluster-add.sh (served at /downloads/) applies the target RBAC (the same text Register cluster shows), creates
  # a service account token, hands the kubeconfig it made to Kubeast with the code and waits for the window to register.
  # The three routes the script calls take no sign-in, only the code in the X-Kubeast-Register-Code header, so this is off
  # unless you turn it on; off, they and the CLI tab answer 404. A code is 256 random bits, kept as a hash, works once,
  # expires after ttlMinutes (1 to 120), and the kubeconfig sent with it is deleted once the registration used it or the
  # code expired. Needs auth.impersonation.enabled for the install text. The routes count requests per source address
  # (30 a minute); behind an Ingress or load balancer set gateway.trustedProxies, or every caller is one source.
  # Register cluster shows its CLI tab only while this and auth.impersonation.enabled are on (GET /system/deployment-mode).
  clusterRegisterCodes:
    enabled: false
    ttlMinutes: 15

# EKS: the IRSA role the k8s-service and tool-server pods use to run aws-iam-authenticator, and the STS region
aws:
  irsaRoleArn: ""
  region: ""
# Per-service annotations for the service's own role (IRSA) or another cloud's workload identity.
# The audit S3 sink uses authService, and S3 session recording uses k8sService (overrides aws.irsaRoleArn).
serviceAccounts:
  authService:
    annotations: {}   # eks.amazonaws.com/role-arn: arn:aws:iam::<account>:role/kubeast-audit-sink
  k8sService:
    annotations: {}

# The console's own metrics. The 5 backends each expose Prometheus metrics at /metrics on their own port:
# request count, latency, requests in flight, audit store status and WebSocket subscriptions (docs/metrics.md).
# The gateway does not proxy /metrics. With prometheus-operator, use a ServiceMonitor.
# With networkPolicy.enabled, list the scraper in from to open the port. The 5 alerts are in prometheusRule, one more each with the AI on (the default), an audit anchor sink and alert investigations.
metrics:
  enabled: true
  serviceMonitor:
    enabled: false
    interval: 30s
    labels: {}            # kube-prometheus-stack: {release: <that release name>}
  networkPolicy:
    from: []
  prometheusRule:
    enabled: false

# Service-to-service token. k8s-service's /internal routes (tool-server's kubeconfig lookup,
# auth-service's validate and invalidate) require, besides the user JWT, INTERNAL_API_TOKEN from the
# Secret kubeast-secrets as X-Internal-Token. The chart generates and keeps it.
# To rotate it, replace the value, then roll out auth-service, k8s-service and tool-server.
# If you use secrets.existingSecret, put it in that Secret.
# It, AI_APPROVAL_SECRET and (with the alert investigation on) ALERT_WEBHOOK_TOKEN are 32 bytes or more:
# a service that reads one stops at start when it is shorter. The chart makes each 40 characters.
# No service reads that Secret (kubeast-secrets or secrets.existingSecret) whole; each takes the keys it uses by name
# (the table in "Secrets you keep yourself" below lists them per service). A key a service does not use is not in its environment.
# A Secret you keep yourself (secrets.existingSecret, ai.apiKeysSecret, auth.signingKey.existingSecret), for example
# one that External Secrets Operator writes, is read when each pod starts, and the chart's checksum annotation covers
# only the Secrets the chart renders. A value changed in it reaches a service once its pods start again, for example
#   kubectl -n kubeast rollout restart deploy/auth-service deploy/ai-service
# (auth-service reads the signing key, ai-service the AI keys, and every Kubeast backend reads secrets.existingSecret).

# Node shell (privileged debug pod), off by default. When on, it uses a dedicated namespace and an image
# allow list (the first entry is the default). Images are pulled with IfNotPresent, so pin the version
# (or use an internal mirror address): nodes that already have the image do not go to the registry.
# An empty list (images: []) allows no image: every node shell is refused, saying the list is empty.
# Turn the shell off with enabled: false.
# Off, the screens leave out the node's Debug button and the Account page's Node Shell card.
# A shell's pod is deleted when the shell ends. When the k8s-service that opened it is killed (out of memory,
# a node lost), another k8s-service deletes it one to two minutes later (table node_shells); at the latest
# it ends at nodeShell.timeoutSeconds (3600), and its row goes 150 s after that. A k8s-service that cannot
# write its node shells to the database for 45 s closes them itself, also when the whole database is out
# that long (a failover included), and a shell whose row the database does not take is refused before its
# pod is made.
nodeShell:
  enabled: false
  # An empty list (`[]`) allows no image: every node shell is refused.
  images:
    - docker.io/library/busybox:1.38.0

# Debug containers on a pod (an ephemeral container), off by default. When on, a pod's Debug button adds a
# container to that pod as the person, with an image from this allow list (the first entry is the default;
# an image outside it is refused, and an empty list refuses every image; enabled: false turns the feature off).
# The cluster cannot remove an ephemeral container: it stays listed until
# the pod is replaced. The container runs without root, with no added capabilities and the RuntimeDefault
# seccomp profile, as the same user as the target program (so it can read that program's environment and files,
# Secrets included, and stop it). Its shell ends at podDebug.timeoutSeconds (3600) after it opened; one whose window
# left before it opened is ended once the container is up, unless this server restarts first, the image takes longer than the start limit, or the program in it ignores Ctrl-C and Ctrl-D (an editor, say). The user is the one the pod names for the target program; a pod that names none gets 65532. Needs the key resource.pod.debug,
# which no built-in role but Admin holds, and the cluster role's patch on pods/ephemeralcontainers and create on pods/attach
# (docs/cluster-requirements.md). Images are pulled with IfNotPresent: pin the version.
podDebug:
  enabled: false
  images:
    - docker.io/library/busybox:1.38.0
  timeoutSeconds: 3600

# Pod security (Pod Security Standards restricted by default). On clusters that do not support
# user namespaces (kernel below 6.3), set hostUsers: true. enabled: false sets no securityContext, leaving
# the uids and fsGroup to the platform, and Secret files then mount 0444 instead of 0440. A PVC you give
# audit.fileSinkVolume or sessionRecording.spoolVolume / fileVolume must then be writable by uid 65532
# by itself, unless the platform adds an fsGroup (OpenShift's restricted SCCs do)
podSecurity:
  enabled: true
  hostUsers: false
  readOnlyRootFilesystem: true

# Availability: a Deployment you raise to 2 or more replicas, or whose autoscaling keeps minReplicas 2 or more, gets a PodDisruptionBudget (pdb.maxUnavailable, 1; pdb.enabled: false leaves them out), and every rollout starts the new pod and stops an old one only once the new one is ready (the old postgres and redis pods start stopping first)
# So sessionRecording.fileVolume (storage: file) is mounted by two k8s-service pods while one is replaced: a ReadWriteOnce volume is mounted on one node at a time, so on more than one node give it a ReadWriteMany volume, or use storage s3 or database (docs/operations.md)
# Probes: liveness asks /livez, which reads nothing else; readiness asks /readyz, which answers 503 from SIGTERM on and never asks the database (a shared database down would take every pod out at once); the database's state is in auth-service's and session-service's /health and k8s-service's kubeast_audit_store_up
# podShutdown.preStopSeconds: a pod behind a Service (not the bundled PostgreSQL and Redis, which have no preStop wait and the Kubernetes default grace period of 30 s) answers that long after it is told to stop (preStop sleep, Kubernetes 1.30 or later; below 1.30 the render stops while it is above 0), then has 30 s to shut down (a server holding terminals: the drain's wait and close wait more); behind a load balancer that sends to pod IPs, longer than the load balancer takes to stop sending new requests to a leaving pod. The gateway takes gateway.preStopSeconds (below) instead: behind an AWS Application Load Balancer that sends to pod IPs the chart gives it 25 s and the target group a 20 s deregistration delay (with these, set by hand on 0.7.8, no request failed in 18 gateway pod replacements, and with the default 5 s and the default delay of 300 s requests failed in 3 of 18, and in none of 12 more with the pod readiness gate on; a podShutdown.preStopSeconds of 25 and a delay written in ingress.annotations, as 0.7.8 asked, can stay, and the delay is kept as written; see docs/high-availability.md)
# podStartup.quickReady: Kubeast's servers (not the bundled PostgreSQL and Redis) get a startup probe asked every second and readiness every 3 s with no initial delay; the kubelet asks readiness the moment the startup probe passes, so a pod that replaces the only one (deleted, or evicted by a node drain) is ready about a second after it listens. false keeps 0.7.8's probes (a startup probe every 5 s for auth-service, k8s-service and session-service and none for the others, readiness every 10 s after a delay), which left about 6 s with nothing to answer for ai-service, the frontend and the gateway and about 1 s for those three
replicas:
  gateway: 1
# One HPA per service, off by default; k8sService and toolServer above 1 pod need redis.enabled (docs/high-availability.md)
autoscaling:
  gateway: { enabled: false, minReplicas: 2, maxReplicas: 3, targetCPUUtilizationPercentage: 80, behavior: {} }
pdb:
  enabled: true
  maxUnavailable: 1
# Terminals and followed logs on a server of their own, off by default (docs/operations.md
# "Terminals and followed logs on their own server")
streams:
  enabled: false
  replicas: 1            # stays 1: more than one stream server is not supported yet
  drainSeconds: 60       # how long open terminals get to end when their server is replaced (k8s-service when off)
  preStopSeconds: 10     # k8s-service-stream leaves the Service's endpoints this long before the drain starts (a preStop sleep: the render stops streams on Kubernetes below 1.30, and 0 below 1.33)
topologySpread:
  enabled: true
podShutdown:
  preStopSeconds: 5
podStartup:
  quickReady: true
podAnnotations:          # (alpha) annotations on each service's pods, after the chart's own; keys: authService, aiService, k8sService, k8sServiceStream, sessionService, frontend, toolServer, modelConfigController, dashboardsService, gateway, postgres, redis; values are strings (with --set, use --set-string)
  aiService: {}          # e.g. {karpenter.sh/do-not-disrupt: "true"} or {cluster-autoscaler.kubernetes.io/safe-to-evict: "false"}: a pod holding a chat stream is not moved by the node autoscaler's consolidation (spot reclaim and node expiry can still move it)
  authService: {}
  k8sService: {}
  k8sServiceStream: {}
  sessionService: {}
  frontend: {}
  toolServer: {}
  modelConfigController: {}
  gateway: {}
  postgres: {}
  redis: {}
resources:               # per-container requests / memory limit (the full list is in values.yaml)
  aiService:
    requests: { cpu: 100m, memory: 256Mi }
    limits: { memory: 1Gi }
  k8sServiceStream:      # streams.enabled only; 0.8.1's k8sService numbers for a start, not measured yet
    requests: { cpu: 100m, memory: 128Mi }
    limits: { memory: 512Mi }
  dashboardsService:     # modules.dashboards.enabled only; measured at 256Mi: 155Mi with 52 clients sending dashboards of up to 1 MiB without a pause; dashboards near the 100,000-value cap read, exported and patched at once reach the limit (no OOM kill seen)
    requests: { cpu: 50m, memory: 64Mi }
    limits: { memory: 256Mi }

# Kubeast's parts (core-and-modules.md), one switch each. console is what this chart runs and stays on: false stops the render.
modules:
  console: { enabled: true }
  dashboards:                      # (alpha) on runs dashboards-service (images.dashboardsService) behind the gateway's /api/v1/dashboards, and the screens show Observability > Dashboards and Explore (dashboards.md)
    enabled: false
    replicas: 1                    # dashboards-service's pods (1 or more); 2 or more gets a PodDisruptionBudget with pdb.enabled
    autoscaling: { enabled: false, minReplicas: 2, maxReplicas: 3, targetCPUUtilizationPercentage: 80, behavior: {} }  # an HPA on CPU in place of replicas
    trash: { keepDays: 30 }  # days a deleted dashboard stays in Recently deleted (1 or more) before the service removes it for good
    aiFeedback: { keepDays: 90 }  # marks on the AI help's answers (fixed values, no text) are kept this many days (1 or more)
    versions: { keep: 50, maxAgeDays: 30 }  # each dashboard keeps its newest 50 versions and the others younger than 30 days (0: none of them), dropped at its next save
    temporary: { enabled: false, maxHours: 168 }  # (alpha) on: a new dashboard may be made temporary, ending after 1 to maxHours hours, and dashboards-service marks each ended one deleted (one pod at a time, an audit row each)
    queryPool:                     # (alpha) with the module: k8s-service-query, k8s-service's image as SERVER_ROLE query, behind the gateway's /api/v1/obs/; false sends /api/v1/obs/ to k8s-service. Turned on in an upgrade, the Service selects the new pods at once: /api/v1/obs/ answers 502 until one is ready (a pod that cannot start keeps it going; false ends it)
      enabled: true
      replicas: 1                  # autoscaling below replaces it; 2 or more (or minReplicas 2) gets a PodDisruptionBudget with pdb.enabled
      resources: { requests: { cpu: 100m, memory: 128Mi }, limits: { memory: 512Mi } }
      autoscaling: { enabled: false, minReplicas: 2, maxReplicas: 3, targetCPUUtilizationPercentage: 80, behavior: {} }
      perPersonPerMinute: 240      # Prometheus reads a person may make a minute on each of its pods (429 past it)
      storeTimeoutSeconds: 13      # the timeout sent to Prometheus with each instant and range read, which stops a query too heavy for it there (its own query.timeout is 2 minutes); 13 at most, since the pool's store clients wait 15 s and the store has to answer before they give up
      maxRangeSteps: 11000         # the most steps (range / step) a range read may ask, refused before Prometheus is asked (its own limit is 11,000)
      slowReadSeconds: 5           # a store read this slow leaves one log line (route, range, samples, a hash of the query; no person)
      namespaceScope: false        # true: a grant limited to namespaces reads its namespaces' series and log streams on the pool, the namespace matcher in every selector beside the query's own; false refuses it, as the console's Prometheus routes do
      logReadsPerMinute: 60        # log reads made for a dashboard the person may read, a minute on each of its pods, in place of features.logSearch.perUserPerMinute (429 with Retry-After past it); 0 keeps that limit. Any other log read on the pool keeps the console's limit
      logAuditWindowMinutes: 5     # one k8s.pod.logs.logql row for a person's same log read for a dashboard and outcome in each window, and one at its end counting the reads it folded (0: a row a read). Any other log read on the pool writes a row each
    signalLinks:                   # (alpha) the signal links on the query pool: a logs panel's line to its trace and pod, a span to its logs, metrics and pod, a pod drawer's Traces to its service's traces (docs/dashboards.md "Signal links")
      mode: "off"                  # each cluster's but those in clusters: "off", "manual" or "auto" (the console's trace links, log labels and trace store attributes, manual's rules laid over them); quote off
      clusters: {}                 # a cluster's own mode: { <cluster id>: "auto" }
      kinds: {}                    # logToTrace, logToPod, spanToLogs, spanToMetrics, spanToPod, podToTraces, exemplarToTrace or spanToAddress false turns that link off for every cluster
      manual:                      # the rules of manual; traceIdPattern holds one capture group, traceUrl {{traceId}} after its host, as features.tracing.traceUrl
        traceIdLabels: []
        traceIdPattern: ""
        traceUrl: ""
        namespaceLabel: ""
        podLabel: ""
        logs: { tags: [], spanStartTimeShift: "", spanEndTimeShift: "", spanIdLabel: "", query: "", title: "" }  # Grafana's trace to logs: tags [{key, value}], shifts (-2s, 2s), filterByTraceId, filterBySpanId, a query with ${__tags} or an ID placeholder, in the language of the installation's log store (LogQL for Loki, LogsQL for VictoriaLogs; a cluster whose log store is of the other kind gets no link and the reason)
        metrics: { tags: [], spanStartTimeShift: "", spanEndTimeShift: "", queries: [], title: "" }  # Grafana's trace to metrics: tags, shifts (-2m, 2m), queries [{name, query}] holding $__tags or a ${__span.…} placeholder
        valueLinks: []             # a span attribute's value as a link: [{attribute, title, url}], at most 20, url http(s) with {{value}} once after its host and no user@; a click sends that value to that address
  deploy: { enabled: false }       # (alpha) on names it to the screens (MODULES_ON); no gateway location or screen yet
  ci: { enabled: false }           # (alpha) on names it to the screens (MODULES_ON); no gateway location or screen yet

# AI keys: injected only as ai-service environment variables and not stored in the DB.
# Model settings (UI/CRD) point only to the variable name (api_key_env).
# If you have a Secret created by ESO or the like, set it in apiKeysSecret.
ai:
  openaiApiKey: ""
  anthropicApiKey: ""
  geminiApiKey: ""
  claudeCodeOAuthToken: ""  # Claude subscription setup-token (provider claude-code, personal use; see "4. Enable AI")
  apiKeysSecret: ""
  model: "gpt-6-luna"
  baseUrlAllowedHosts: []  # register a host here when a model setting's base_url is a private address
                           # (in-cluster Ollama, internal LLM gateway).
                           # api_key_env is OPENAI/ANTHROPIC/GEMINI_API_KEY, CLAUDE_CODE_OAUTH_TOKEN (claude-code only) or KUBEAST_AI_KEY_*
  redaction:
    enabled: true          # credentials found by key name or form are masked in what leaves for the model: tool results, log analysis, resource explanations and the floating
                           # chat's page. A Secret's data is stripped either way, and the screens are not affected
    pii: false             # true: e-mail addresses and phone, resident registration and card numbers too
    numbered: false        # (alpha) with redaction.pii: every personal-data kind as its kind and a number per chat answer or investigation (<PHONE_1>),
                           # writes holding those refused, the asker's chat answer shows the values in their place;
                           # off: <EMAIL_n> within one text, <REDACTED:phone>, <REDACTED:rrn>, <REDACTED:card>, no value shown
    disable: []            # rules left out: key_name, private_key, url_credentials, authorization, jwt, aws_key, provider_key, email, phone, rrn, card. private_key also covers the <REDACTED:pem> lines of a log (base64 lines shaped like a key body with no BEGIN mark, counted as pem).
                           # Error messages on screen and in the audit log, and the debugDump lines, get every credential rule whatever
                           # enabled and disable say
  timelineChanges: true   # (alpha) offer the AI tool timeline's changes view (what changed in a window, no value read) and the chat's instruction to read it first
  timelineChangesMore: true # (alpha) that view also lists, in a named namespace, Jobs made, NetworkPolicy and Service writes and replica counts
                             # (causeMode's incident brief asks for them in its reads either way)
                           # set (metadata only, four or five more lists a call); alone it opens nothing; off: as before
  quietChanges: true      # (alpha) that view also answers each ConfigMap and Secret write's keys (names only) and earlier writers and the
                           # workloads whose running pods use the object, nearest a time the model gives first, from the lists it reads
                           # anyway, and the chat checks there before naming a failure that began earlier (features.md); in a named
                           # namespace also replica count changes from kube-state-metrics (one Prometheus range query); issues names a
                           # Service with no ready endpoint (NoReadyEndpoints) whether or not the view is on
  causeQuestions: false    # (alpha) the chat's rules for why questions: what to check before answering, and an answer of cause found,
                           # no fault found or cannot tell (features.md); best on together with toolResultDetails, without which the result
                           # of a name not found still says to stop searching and ask; off: as before
  faultOnset: true        # (alpha) the chat and alert investigations say when each failure began and list one that was there before apart from
                           # the cause; issues and anomaly_rank answer since when a failing object's state is known, first_seen and
                           # background (listed last), and timeline's changes say symptom_after (features.md); off: as before
  causeNaming: false       # (alpha) how an answer names its causes in AI Chat and in an investigation's rca block: the object that holds
                           # what is wrong and not the one the symptom shows on, its kind with one line of meaning each, every independent
                           # cause, and two ends of a call the results do not tell apart as candidates, not causes; k8s_get_resource_yaml
                           # answers as with yamlSpecFirst, and a block whose main cause is a workload while its calls show what that
                           # workload reads changed is asked about once more, one model call at most (features.md, ai-alerts.md);
                           # off: as before
  edgeGap: false           # (alpha) where a call's time went: resource_graph's calls carry edge_gaps (each call whose time grew against
                           # the window before, the caller's and the callee's means and the gap between, where it went, and whether the
                           # other calls of either end grew too; 4 Prometheus queries more a read), traces_get the trace's calls by caller
                           # and callee (no read more), and a call slowed between its two ends is one cause "<caller> -> <callee>" in the
                           # chat and an investigation's rca block (features.md, ai-alerts.md); off: as before
  causeCounterCheck: false # (alpha) with causeMode, in AI Chat: an answer whose hypotheses name a main cause while another is left open
                           # or the checks found something gets one model call more before it is kept, without tools and without the
                           # answer's text (the claim, the other hypotheses, the places not read, parts of the results, between markers);
                           # refuted or needs_read is one note and one more turn within the two notes (features.md, ai-alerts.md); once
                           # per answer, an API key and a subscription alike; nothing without causeMode; off: no call more, as before
  causeBriefPath: true    # (alpha) with causeMode, in AI Chat: the incident brief gets a section for the path of the asked workload (the
                           # Service in front of it, the Services it calls: ready pods, NetworkPolicy, Warning events, changes; two reads
                           # more, within the tool result length, 12,000 characters by default) and the hypotheses rules ask for one Service on that path, which call 0 can
                           # close; no read is forced, no note is added; nothing without causeMode; off: as before
  causePathObjects: false  # (alpha) with causeMode: the objects on the symptom's way that the results so far name (the Service in front of
                           # the failing pods, the Services it calls and their workloads' logs, the failing workload's spec, the admission
                           # webhook configurations when a result shows admission changing or refusing an object, the cluster DNS ConfigMap
                           # when names do not resolve, the objects issue rows mark, the spec of the other workloads on the way, the
                           # ConfigMaps the failing workload's spec reads) are counted by name: a list of the kind or a read of
                           # another object of that kind no longer reads that axis, and the note before the answer names up to four not
                           # opened; no read of its own, within the two notes an answer may get; nothing without causeMode; off: as before
  decisiveLines: false     # (alpha) AI Chat does not set aside a log line that says what failed for when it was written or how often it came alone (a container's first minute, one time); only a result that shows the object works now, or another result that explains it, does.
  causeReadScope: false    # (alpha) with causeMode: the answer in AI Chat ends with a section the server writes from the calls' arguments
                           # and the heads of their results (what each log, metric, event, timeline and trace read covered: lines, window,
                           # cut; how many reads of the state now), an alert investigation's report ends with the same lines, and one rule
                           # line asks to write a step of the cause no result shows as inferred; no call or read more; nothing without
                           # causeMode; off: no section, no rule, as before. The server's section is the answer's last block, or comes just before `ai.causeNaming`'s paragraph;
                           # a false head line of the model's that already streamed to the screen stays there (the saved answer drops it)
  causeNoiseGuard: false   # (alpha) with causeMode: three rule lines after the cause rules in AI Chat and in alert investigations. A start-up
                           # race or a node-level fault is set beside what still happens now before it is named the
                           # main cause, a line is set aside as unrelated only with a call that shows it, and a main cause no call tried to
                           # refute is said to be a guess. With causeCounterCheck on too, the last four model calls of an AI Chat answer are
                           # kept for a note's run and for it: the loop offers no tool at the two calls that write a draft. No read more; nothing without causeMode; off: as before
  causeTraceFirst: false   # (alpha) with causeMode, where the cluster has a trace store: the prompt asks for the requests before the objects
                           # (traces_tags for the service names, traces_search or traces_compare on the failing service, traces_get for one
                           # trace, then the logs and state of the service it points at) and traces_tags is offered inside the 24 tools;
                           # for a symptom on the requests' way (a failing or slow request, a refused or timed-out connection) the reads of
                           # the trace tools count as an axis of their own, not as logs, so the note before the answer names the traces when
                           # no call read them; nothing without causeMode or a trace store; off: as before
  causeLeanNote: true     # (alpha) with causeMode, in AI Chat: a note of axes no call read (or objects of the way not opened) alone is not
                           # given when the draft's hypotheses block is closed, its main cause is one of them in the state cause and none is
                           # blocked, so the run after the note, which sends every tool result again, does not come; a note that is given
                           # (in AI Chat and in an alert investigation) and the notes of the second check tell the model its reader has not
                           # seen the draft and ask for the whole answer again, the cause first, then the chain, then the evidence (an
                           # investigation's report again under its own headings); no call or read more; nothing without causeMode; off: the
                           # notes are as before
  causeOneNote: true      # (alpha) with causeMode, in AI Chat and in an alert investigation: one note before an answer at most (two
                           # without it), and none for axes no call read, or objects of the way not opened, alone; a note comes only for what
                           # the checks found or a hypothesis left open, with the unread axes in it, and the second check (causeCounterCheck)
                           # comes only while no note was given; each note is one more run that sends every tool result again; no call or
                           # read more; nothing without causeMode; off: the notes are as before
  causeMetricsFallback: true  # (alpha) with causeMode: when Prometheus cannot be read the answer says so in one line, and a latency percentile or a
                           # rate comes from traces_metrics where it is offered; one rule line; nothing without causeMode; off: as before
  causeReverted: true     # (alpha) with causeMode: the incident brief marks a change that the same object's same field followed (changed_again,
                           # and reverted where the later change put the earlier value back); a reverted change does not put its candidate
                           # first, and one rule line says it is no cause of a symptom that goes on after it, unless a container still runs with its env; a write that names no field and
                           # no value is never marked; nothing without causeMode; off: as before
  causeShortTail: true    # (alpha) with causeMode: independent reads go out in one step and, in AI Chat, the closing hypotheses block is asked
                           # short; two rule lines; nothing without causeMode; off: as before
  causeValueLight: false   # (alpha) with causeMode, in AI Chat: a question for a value, a ranking or a count with no word of a cause goes without
                           # the mode (no brief, no notes, no tool limit); nothing without causeMode; off: every cause question goes to the mode
  causeNoteKeepsForm: true  # (alpha) with causeMode: a note's request for the whole answer again also says that a form the question set (how it
                           # ends, a table, a block) is the form the new answer ends in; one sentence, not in a report's; off: as before
  causeNoteDraftAtLimit: true  # (alpha) with causeMode, on a Claude subscription: a run after a note that stops at its turn limit leaves the draft
                           # as the answer instead of the closing call; the record says note_run_limit; off: as before
  windowValues: true      # (alpha) a figure over the last N minutes is one value counted over the whole window (an instant query), a percentile
                           # or a ratio comes from the Prometheus histogram or counter when there is one, trace quantiles are estimates; three
                           # prompt lines in AI Chat, two tool descriptions in AI Chat and alert investigations; off: as before
  windowValuesScoped: true  # (alpha) with windowValues: a figure over a window is told apart from the highest point in it (range top or
                           # max_over_time), a ranking keeps the label it ranks by, the current CPU or memory comes from get_pod_metrics and
                           # get_node_metrics, and a source the question names is the one counted; nothing without windowValues; off: as before
  causeNoteTargetOnly: true  # (alpha) with causeMode and causeOneNote: a note comes only for a check that doubts the main cause or a hypotheses
                           # block with no main cause, a main that is not a cause or two causes; the kinds left out are in note_skipped when no note came and in note_dropped when one did; off: as before
  causeNoteKeepDraft: true  # (alpha) with causeMode: the note asks for the whole answer again only when what was checked changes the cause, the chain
                           # or what went wrong, else for KEEP_DRAFT alone, which leaves the draft as the answer (record: note_kept); not in a report's; off: as before
  causeToolDiscovery: true  # (alpha) with causeMode: metrics_names and metrics_labels come with metrics_query, traces_tags with traces_search,
                           # logs_labels with logs_query, where offered, past the 24-tool limit (at most 3 more); nothing without causeMode; off: as before
  causeQuestionWider: false  # (alpha) with causeMode: more ways of asking for a cause start the mode (bottleneck, responsible for, culprit, what makes or
                           # triggered it, which is causing or slowing, and Korean forms); a value or a ranking does not, and a noun that opens a sentence is not a
                           # request for a change; nothing without causeMode; off: as before
  causeNoteTurns: true    # (alpha) with causeMode, on a Claude subscription: the note, the check of the main cause and the question once more are given the
                           # turns Claude Code has left, counted as Claude Code counts them, and the run after a note is limited by them; nothing without causeMode; off: as before
  causeTimeMatch: true    # (alpha) with causeMode: a cause begins before its symptom, what has ended is an earlier event unless what it left is still there (a
                           # container keeps its env until it restarts), the newest failure and the newest change still in place are read and that change is weighed as a
                           # hypothesis, a change is compared with when the failing asked about began, and an empty log, a Running pod or fast spans do not rule out a
                           # workload whose own resource metrics are abnormal; the check cause_ended notes a failure that ended; nothing without causeMode; off: as before
  windowValuesGaugeAverage: true  # (alpha) with windowValuesScoped: a ranking over a window goes by the average over it (a gauge's by avg_over_time, a counter's by rate), the highest
                           # point only when the question asks for it, and a value asked for now is the value now; nothing without windowValuesScoped; off: as before
  causeDefectNamed: true  # (alpha) with causeMode: what is wrong in the cause object is told as the value that is wrong there (an env value, a command, a probe, a limit, a port,
                           # a DNS setting, a reference to a missing key), and what it led to as the chain to the symptom; nothing without causeMode; off: as before
  alertWhyOrder: true     # (alpha) the chat's prompt says why an alert did not come is told apart in order: the rule fires, the silences, then the inhibition and the route read from the
                           # Alertmanager configuration, and the cause is that rule, not the ConfigMap holding it; needs no causeMode; off: as before
  issuesEndedByObject: true # (alpha) with causeDiscovery: an issues row only an event made, about a Pod, Node, Deployment, StatefulSet, DaemonSet or PersistentVolumeClaim the list does not hold, is over
                           # (timing.still no, background stopped, ended_because gone), and a ReplicaSet row too when a newer revision of its Deployment holds and it is not short of its pods (superseded) or it is scaled to
                           # zero (scaled_to_zero); an event less than a minute old is not read as its object gone (it may be made after the lists); a list that cannot be read changes nothing; off: as before
  silenceScopeAll: true   # (alpha) alerts_list silences=true counts a silence of scope all (it names no cluster, so it mutes this cluster's alerts too) as this cluster's, and each row says applies_here
                           # (so does one of scope pattern, which k8s-service lists only when this cluster's label value meets it); off: as before
  alertWhyTiming: true    # (alpha) with alertWhyOrder: one sentence at the end of its line: a receiver failing for every alert is an old fault only if it failed before this alert stopped, why this alert did not come is told from its last
                           # delivery attempt (the Alertmanager log) or when its last alert stopped against a silence's start or the start of the alert that inhibits it, and a silence of scope all, pattern
                           # or this cluster blocks the alert when its matchers meet the alert's labels; nothing without alertWhyOrder; off: as before
  latencySourceFind: false # (alpha) with windowValuesScoped: one sentence after the trend words: when the question names no source, a service's latency percentile is found first in the _bucket histograms, one that carries the service's label,
                           # no histogram is claimed from one metric name, a trace sample's maximum is not a percentile, and with several histograms each value and name is written with the one taken;
                           # nothing without windowValuesScoped; the tool descriptions do not change; off: as before
  endedAcrossTools: true  # (alpha) with causeDiscovery and issuesEndedByObject: a finding of anomaly_rank (the issues check's, and a restarts or crash_reasons one whose pod is not among the pods read and whose last record is over a minute old)
                           # and a timeline events row about a Pod or ReplicaSet that is gone say ended_because, and a finding is background stopped; the two tools' descriptions say what it means; the timeline's rows are marked from the lists of at most ten namespaces read within three seconds, past that none is marked; nothing without the other two; off: as before
  changeLimitEffect: true # (alpha) the timeline's changes view gives a rollout row that changed a container's resources (limits or requests) a limit_effect: what the pods of its new ReplicaSet measured after the rollout from the cluster's Prometheus as the person
                           # (the share of CPU periods throttled, the highest working set against the memory limit, the restarts of containers last ended by OOMKilled) beside the ReplicaSet before it over a window of the same length;
                           # the newest three such rows, queries side by side at two seconds each and three in all, limit_effect_not_read says why when it cannot be read (no series for the pods, no Prometheus, a grant limited to namespaces unless namespaceScopedReads is on); only the containers whose resources changed are measured; symptom_after is not changed; off: as before
  metricsAbsentPrometheus: true # (alpha) where a read of usage finds no metrics-server and the cluster has a Prometheus that answers, the answer says Prometheus is connected and to read container CPU, memory and throttling from its container series with metrics_query
                           # (names with metrics_names, requests and limits with k8s_describe_resource); no metric name or number in the words; without a Prometheus the words are as before; off: as before
  metricNameParts: true   # (alpha) metrics_names with a pattern that holds an underscore or a space also gives the names that hold all its parts in order, after the names the whole pattern matches (k8s-service keeps the names over all it has, within the same limit); a list cut at its limit takes a few names of each first word, says how many names it leaves out, by the word they start with, and that a name missing from it is not a name missing from the store; the pattern is searched without its plural ending, so that names written for one and for many are both found;
                           # a search that finds none says the search matches name text and does not say the series or its exporter is missing; off: as before
  causeNoNote: true       # (alpha) with causeMode: no axes, checks or open-hypotheses note is given before an answer: the draft of the first run is the answer (AI Chat on an API key or a Claude subscription, alert investigations); the notes of causeEndedNote and causeClosingJson are their own and still come; the note switches (causeLeanNote, causeOneNote,
                           # causeNoteKeepsForm, causeNoteDraftAtLimit, causeNoteTargetOnly, causeNoteKeepDraft, causeNoteTurns) keep their values and do nothing while no note comes; the cause record's note_gate says no_note (with causeNoteTurns); with no note left to give, causeCounterCheck's second check and causeNoiseGuard's turn reservation do nothing either; nothing without causeMode; off: as before
  causeEndedNote: false    # (alpha) with causeNoNote: the one note that stays: a draft whose main cause the answer's own calls mark as ended (rows of issues, anomaly_rank and timeline that say ended_because or background stopped of it, its pods or its ReplicaSets, and no row of those calls that shows it failing now) is given back once, asking to check whether it fails now (and keep the answer with that call) or to name what fails now or to say why an ended failure is the cause; AI Chat and alert investigations both;
                           # nothing is read for it; while the note can still come a cause question's answer waits for its run to end, as before causeNoNote; causeNoteKeepDraft, causeNoteKeepsForm, causeNoteDraftAtLimit and causeNoteTurns apply to it; nothing without causeNoNote; off: as before
  causeClosingObject: true # (alpha) with causeMode: one line in AI Chat's cause question mode rules (not alert investigations): when the question asks for a closing line or object that names one cause, it is the object the text gives as the answer to what was asked, of the kind the question asks about; a failure found beside it goes in the text only, and the hypotheses block keeps all its entries;
                           # no object, name or outcome is in the words; nothing without causeMode; off: as before
  causeEvidenceVerbatim: true # (alpha) one line in AI Chat's general system prompt, after the Prometheus line (a value or ranking question gets it too, a cause question once): a line the answer gives as evidence is copied from a result as it is, with its own names, quotes and punctuation, not rewritten as name=value or in the model's words;
  causeClosingJson: true # (alpha) with causeMode, AI Chat only: a question that is recognized as asking for its answer in JSON (the word JSON with words that set the form of an answer, in Korean or English: "answer in JSON", "JSON으로 답해줘", "JSON only"; not a question about JSON errors, a name such as nightly-report-json, code, a refusal such as "not JSON", a clause where the JSON fails or errs in its words or a thing is only described in JSON, or one that is unclear) gets an ending JSON object or array that parses; a draft with none that parses (its hypotheses block aside) is given back once with the server's words (missing, or does not parse and where), and a question that only names JSON gets the note for an object that does not parse but not the one for a missing object; a run after any note that writes none (or nothing) where the draft had one leaves that draft as the answer, and so does a call that fails after the note with an API key; the ruled-out hypotheses go in front of the closing object, and the read-scope section (causeReadScope) still goes after it, so the answer then does not end with the object; while it is on, an answer to a question that names JSON is held until its run ends, and the object note is one note of its own, outside `causeNoNote` and the notes' count, so a turn has two notes at most, and it does not offer KEEP_DRAFT; with `causeNoNote` off and `causeNoteKeepDraft` on, an axes note's run that writes KEEP_DRAFT keeps a draft whose object does not parse;
  causeEndedFirst: false # (alpha) with causeEndedNote: the ended check runs before the conditions that give no note (the record's `ended_missed` names a found ended cause that had no model call left; the order changes the record of alert investigations too), and on a Claude subscription AI Chat's first run stops two turns early (the record's `reserve_cut` says it stopped there), a run stopped there writing its draft with no tool, so the note has its calls;
  causeJsonQuotes: true # (alpha) with causeMode: one line in AI Chat's general system prompt, after the evidence line: a line copied from a result into a JSON string has its double quotes and backslashes escaped, so the ending object parses.
                           # no object, name or outcome is in the words; no cause mode needed; off: as before
  causeJsonFirst: true # (alpha) with causeClosingJson (and causeNoNote, else another note may come first; and causeEndedFirst, else the turns left stay in Claude Code's own count): a run after a note that writes no ending object where the draft had one is given the note for the object first while two model calls are left; the draft stands only when that note cannot come.
  causeClosingLabel: true # (alpha) with causeMode: one line in AI Chat's cause question mode rules (not alert investigations): when the question asks to pick from a list the label for how an object failed and none fits exactly, pick the label closest to the failure of the object you name; a label that stands for no failure goes only with an answer that names no failed object.
  causeEndedSaid: false # (alpha) with causeEndedNote: when the draft's own sentence on the ended main cause already says it ended (a fixed list of English and Korean words), no ended note is given.
  anomalyWorkloadPeaks: true # (alpha) anomaly_rank's metric checks (restarts, memory near the limit, CPU throttling) compare by the workload that owns the pods (the highest of its pods, restarts also as the sum over its pods; a pod with no owner keeps its pod), the throttled share also counts as the highest five-minute stretch it stayed past its value over five minutes in a row, a check that finds nothing shows its three highest values (`highest`), and a workload whose CPU or memory limit changed since the window before is named (`limit_changes`); the findings cut from the list are counted by their check (`findings_cut_by_check`); the thresholds are as they were.
  causeAnswerShort: true # (alpha) with causeMode: one line in AI Chat's cause question mode rules (not alert investigations): write the cause and the calls that show it in a paragraph or two, with at most four lines of evidence, one for each of the calls that show it best, and no command to fix it unless asked; the closing block and the JSON are as the rules have them.
  causeCurrentStateFirst: true # (alpha) with causeMode: in the incident brief of AI Chat's cause question mode, each candidate's pods are a table of how they are now (up to six: ready count, status, node; a group of pods its count and how many restarted), from the resource graph the brief already read; no read is added.
  emptyResultWhy: true # (alpha) an empty answer of metrics_query and logs_query carries one line, `empty_why`: for metrics_query whether the store holds series of the metric the query names (one more read), for logs_query whether a line filter or the selector alone can have matched nothing, with the window read.
  toolResultsCompact: false # (alpha) a tool result that is JSON goes to the model on one line, with the same keys in the same order and no indentation, so a result cut at the model's length holds more of it; the screen, the saved message and `ai.toolResultsJSON`'s shape are as they were. The cause record also keeps what the results, the first request and the answer's console links took (`result_chars`, `input_parts`, `answer_links`), numbers only.
  emptyResultKube: true # (alpha) with emptyResultWhy: the `empty_why` line of an empty metric, log or trace answer holds the namespace and the pod the query names against the cluster, as the person: a namespace the cluster does not have (with readable namespaces of a similar name), a pod that is not there (with the pods of the same workload now and when they were made), a log store that labels its streams k8s_namespace_name where the selector wrote namespace. A namespace the person may not read is never named.
  emptyResultWhyRead: true # (alpha) with emptyResultWhy: the `empty_why` line reads the store once or twice more (each within 2 seconds, as the person) and says which reading holds: the metric name is not there (and up to three names that hold its parts, as candidates), a selector matches nothing now (and the labels the metric has), every selector matches and the comparison or join after them removed everything, the log selector matches no stream or the line filter removed every line, a trace attribute of the query is not in the window's list; logsearch, traces_search and traces_metrics get the line too. A confirming sentence comes only when a count says it. For a selector (or a log selector, or a `metrics_labels`/`logs_labels` read) that matched nothing it also says which label is not there and which value is not one of its label's, with the values there are (all of them up to 8, else the 5 closest and how many there are): the label names once and the values of at most two labels.
  storeWarnings: true  # (alpha) metrics_query carries what a metrics store says of data it left out (a partial response) as `store_warnings`, two lines of 200 characters at most, with one sentence saying the series may be a part of the data and asking an answer that rests on them to say so once; an answer whose store sent no warning is the bytes it was.
  traceInsights: true     # (alpha) where the cluster has a trace store: traces_search takes group "exceptions" (the failed spans of up to 10 of the
                           # matching traces, counted by service, span name and what failed, with the earliest and latest failed span read and a sample trace ID; a trace
                           # that cannot be read is left out and counted in traces_unread) and traces_compare takes slow_trace_id and
                           # base_trace_id (two traces compared by service and span name); read as the person and masked, no new tool;
                           # nothing without a trace store; off: as before
  alertRouting: true      # (alpha) with features.alertStore: alerts_list takes routing=true, which reads where the store sends alerts (route tree,
                           # receivers by name and kind with their listed non-secret settings, never a password, token, key or URL; with an alert name and labels, the routes it takes);
                           # mail addresses among them go to the model provider as they are unless ai.redaction.pii is on (off by default);
                           # the configuration's structure is kept 30 s; with an alert name or labels the cluster's alerts and the silences are read
                           # at each call; one read of the alert read budget; off: the tool and its requests are as before
  serviceKnowledge: false # (alpha) needs serviceKnowledge.enabled (the render stops without it): k8s_describe_resource of a workload or a pod
                           # starts with one marked line of the owner, tier, lifecycle, runbook and SLO its author and the authors of
                           # its SLO resources declared, read from k8s-service as the caller (3 seconds; without an answer the describe
                           # is as before; MCP clients and the floating chat get the line too; it is at most 1,000 characters, SLOs that do not fit left out and said so), and the chat's
                           # and an investigation's instructions say how to read it; off: as before
  causeDiscovery: true    # (alpha) a cause past the first failure: issues and anomaly_rank add Service rows (pods of several apps, a
                           # target port not declared, a selector not as last applied; one Services list) and each row's timing, issues
                           # with a namespace what changed near each row (the changes view over 24 hours, one NetworkPolicy list),
                           # logsearch and logs_query group lines by shape, k8s_check_service_connectivity adds the Service's path and
                           # broken_at (one pod read each), and the chat reads them for a why question; two rule cards change
                           # (features.md); off: as before
  causeMode: true         # (alpha) true: a question of AI Chat that asks why something fails or is slow, its root cause or what is wrong, or
                           # for the problems of a cluster or namespace, and every alert investigation: no "few calls, one source, stop
                           # searching" lines, a short rule to gather evidence from several places, at most 24 read tools, the places
                           # each call read counted by code and, once before the answer, the places no call read named to the model
                           # (one model call more at least; that answer appears when it is finished). The saved answer keeps them in
                           # its usage (cause_axes), an investigation in its result. k8s_find_resource's answer of nothing found says
                           # the search ended, not the work. Its tool results are read up to 12,000 characters unless the model sets
                           # its own, and issues answers a summary, root-cause candidates, then symptoms by workload, within that
                           # (features.md, ai-alerts.md). The chat's incident brief reads the timeline's changes view, whose
                           # routes k8s-service then serves: they answer when and what changed, never a value, as the person
                           # who asked. The model gets the view only with timelineChanges; the brief's reads of a named namespace
                           # also ask for timelineChangesMore's lists. Off: as before.
                           # The chart turns it on; Compose leaves it off (AI_CAUSE_MODE is false there unless you set it) for ai-service, tool-server and k8s-service
  refuseRepeatedReads: true # (alpha) true: a read made again with the same tool and arguments in one chat answer or investigation, less
                             # than 60 s after the first answered, is not run and the model is told where it has the result; off: as before
  toolResultDetails: true # (alpha) true: tool results say "M of N" for a cut answer, the window read when the call named none, why an empty
                           # one may be empty and the console paths of the objects they name, from what they hold (features.md);
                           # traces_metrics keeps the points timed before the window start and says how many there are;
                           # k8s_find_resource looks among namespace names too, and one line of an investigation's prompt says an empty
                           # search does not end it (ai-alerts.md); off: as before
  findNamespaces: true    # (alpha) true: a k8s_find_resource search of no label and no one namespace that matched nothing looks among the
                           # namespaces' names too (one namespace list more) and says to list what is in the one it found; the rest of
                           # the answer is as it is without toolResultDetails, which does this already (features.md); off: as before
  askOnceMore: false       # (alpha) true: AI Chat asks once more about an answer that called no tool and only says what it will read: told
                           # that nothing was read yet, its tool loop goes on within chat.maxSteps; on a Claude subscription one more run
                           # of Claude Code, within what providers.claudeCode.maxTurns leaves (features.md); off: as before
  pastHints: true         # (alpha) true: an event read that holds nothing, or nothing but PolicyViolation events, names the log query and the
                           # metrics that reach further back; a pod log read without a line says from when to when its lines run; issues
                           # lists the PolicyViolation findings last (features.md); off: as before
  logReadWhole: true      # (alpha) true: k8s_get_pod_logs reads the whole log line by line (64 MiB, 1,000,000 lines or 20 s at most, then the
                           # newest lines) and answers what it read, the line shapes errors first with their first and last time, and the
                           # newest lines; grep counts the whole log and gives its first and last matches (features.md); false: the last
                           # 2,000 lines at most, as before. The chart turns it on; Compose leaves it off (AI_LOG_READ_WHOLE is false there unless you set it)
  traceSpanTable: false    # (alpha) true: traces_get answers one line per span in call order (start, duration, self time, the time a client
                           # span spent outside the server span it called) instead of the spans with their attributes (features.md);
                           # off: as before
  yamlSpecFirst: true     # (alpha) true: k8s_get_resource_yaml gives the spec first, then the metadata without managedFields and the
                           # last-applied annotation, then the status, and last a line of what differs from what was last applied
                           # (features.md); what names a Secret stays as kubectl prints it; off: as before
  ruleCards:               # per kind of failure, the checks that often find its cause and their tools (features.md "Rule cards")
    chat: false            # (alpha) true: a chat question naming a failure a card knows gets at most two cards for that turn
    investigations: true   # (alpha) true: an alert investigation's first message holds at most two, picked by the alert's name and labels
                           # off, both: the cards file is not read and the chat and investigations are as before
    symptoms: false        # (alpha) true: a card is also picked by what is said to be wrong, in English or Korean, in the question or in an alert's
                           # name, summary and description, and the cards error_rate, latency and resource_pressure are added; needs chat or investigations
    cards: []              # more cards of the same shape (a kind already there is replaced); the defaults are app/services/rule_cards.json
    remove: []             # default kinds left out, e.g. [network_policy]
  chat:
    maxSteps: 20           # (beta) the model calls one chat answer may make, 1 to 100 (a number outside is the nearer end); the last may call
                           # no tool and answers from what was read. More steps can cost more tokens: the chat token budgets are checked when
                           # a turn starts (features.md). A Claude subscription: providers.claudeCode.maxTurns, then one call without tools
  attachments:             # (alpha) files in a chat question, AI Chat and the floating chat (features.md "Files in a chat question")
    enabled: false         # true: images and text files may be added to a question; off: no button, a request holding a file is a 400,
                           # and nothing of these values renders (no env, no gateway location)
    maxImages: 8           # images per question
    maxImageMB: 20         # one image as picked, before the browser shrinks it
    imageMaxEdge: 2576     # the long side the browser shrinks an image to, 200 to 8000
    maxTextFiles: 10       # text files (.log .txt .yaml .yml .json .csv .md) per question
    maxTextFileMB: 2       # one text file
    maxTextChars: 200000   # what the model reads of a text file, after masking: the start, with how many lines that was
    maxRequestMB: 25       # the body the two chat routes take at the gateway and in ai-service, 1 to 100; the other routes keep theirs (1 MiB, k8s-service 4 MiB)
    resendTurns: 0         # the earlier questions whose files the tab sends again; 0: every question the model still reads word for word
  debugDump: false         # true: model responses, tool arguments and tool results go to ai-service's log, masked and cut in length. For debugging only
  providers:
    claudeCode: { enabled: false, maxConcurrent: 2, maxConcurrentTotal: 0, memoryLimit: 2Gi, queueWaitSeconds: 60, turnTimeoutSeconds: 600, maxTurns: 20 }
    # maxConcurrent: Claude Code runs per ai-service server (memory); maxConcurrentTotal: across every replica
    # (0 = maxConcurrent); queueWaitSeconds: how long a turn waits for a slot before it ends as busy;
    # memoryLimit: ai-service's memory limit while the provider is on, if larger than resources.aiService.limits.memory
  toolResultsJSON: false   # (alpha) true: the model reads each tool result as one JSON object, cluster text as JSON strings (ai-alerts.md "Planted instructions")

# Built-in PostgreSQL (false = external DB) and Redis (false = k8s-service caches in memory; tool-server only listens there for cluster changes)
postgresql:
  enabled: true
  user: kubeast
  password: ""          # when empty, generated at install and kept across upgrades (look it up in the secret). Required for an external DB (enabled: false)
  database: kubeast
  sessionLimits: { statementTimeoutMs: 30000, lockTimeoutMs: 15000, idleInTransactionTimeoutMs: 300000 }  # PostgreSQL statement_timeout, lock_timeout and idle_in_transaction_session_timeout each service SETs on its connections once connected (migrations always run without the first two, also when the role sets them); 0 sets nothing. Behind RDS Proxy a SET pins the session: set 0 and put them in the proxy's initialization query or on the database role. dashboards-service also turns PostgreSQL's JIT off on its connections, and sends nothing with all three at 0 (put `jit = off` on the role there) or when the database URL sets `jit` itself. Through PgBouncer use session pooling only: transaction pooling hands a server connection to other clients between transactions, so a SET or a session advisory lock (the migrations', the audit dispatcher's, the retention purge's, k8s-service's health status lock) does not stay with its client
  pool: { authService: { maxConns: 20 }, sessionService: { maxConns: 20 }, k8sService: { maxConns: 10 }, aiService: { maxConns: 15 }, modelConfigController: { maxConns: 4 }, dashboardsService: { maxConns: 5 }, k8sServiceQuery: { maxConns: 3 } }  # connections per pod; with the chart's PostgreSQL the install stops when the pods (a rollout's extra pod and autoscaling's maxReplicas counted) could open more than maxConnections, for an external database NOTES prints the sum to compare with its max_connections; dashboardsService counts only with modules.dashboards.enabled, k8sServiceQuery only with its queryPool too (3 pods of each service and the module come to 306: raise maxConnections)
  maxConnections: 300   # the chart's PostgreSQL max_connections
# Days the database keeps rows; older ones are deleted once at the service's start and then daily, the chats by session-service and the others by auth-service. 0 keeps them (database-backup-restore.md "Retention")
retention:
  auditDays: 0            # audit rows and finished session recordings
  chatDays: 0             # AI conversations by last activity, and tool approval requests by when they were made
  reviewDays: 1095        # access review and cluster hygiene sign-offs
  investigationDays: 90   # alert investigations, and Alerts inbox rows by the last notification
# An upgrade starts stopping Redis before its new pod is made (maxSurge 0): the new pod starts with an empty cache, and for the few seconds the old one takes to end both may exist, sharing no data (emptyDir). While Redis does not answer, k8s-service reads the cluster: a cache command gives up within 0.5 s, then the cache leaves Redis out for 3 s.
redis:
  enabled: true
  password: ""          # requirepass while the Redis users are off — generated when empty (REDIS_PASSWORD)
  acl:
    enabled: true       # one Redis user per service ("Redis users" below); false = one password as before
    existingSecretHasKeys: false  # with secrets.existingSecret: true once that Secret holds the users' passwords
    existingSecret: ""            # a Secret of the users' keys alone; each service then reads only its own key
networkPolicy:
  enabled: true         # default deny, plus only the flows the services use. Harmless on CNIs that do not enforce NetworkPolicy (Flannel, etc.); kind's kindnet enforces it since kind 0.24
  aiEgress:
    allowListOnly: false  # (alpha) true (needs networkPolicy.enabled): ai-service connects out only to allowExternalEgressCIDRs, tool-server only to clusterAPIs, stsEndpoints and apiserverCIDR (cluster-requirements.md §15)
    clusterAPIs: []       # the API servers of the registered clusters, this one's too, as VPC or subnet CIDRs (never a /32 on EKS): a CIDR opens 443 and 6443, {cidr, port} another port
    stsEndpoints: []      # when tool-server holds an IRSA role: the subnets of the STS VPC interface endpoint, {cidr, port: 443}

# Gateway exposure
gateway:
  service:
    type: NodePort        # NodePort | ClusterIP | LoadBalancer
    nodePort: 30333
  trustedProxies: []      # CIDRs of front proxies (Ingress controller, LB) — the client address in the audit log is read from behind them
  allowedOrigins: []      # browser origins to open the API and WebSocket to besides the gateway's own host and the Ingress host (none = same host only)
  servedByHeader: false   # (alpha) true: every answer carries X-Kubeast-Gateway with the gateway pod's name, for rollout tests (off: clients would see the pod names)
  accessLog:
    upstreamTimes: false  # true: each access log line also gives the request's time, the service's connect, header and response times (s), its address and the client's port
  preStopSeconds: null    # the gateway pods' preStop wait (grace period = this + 30; 0 = none); null = podShutdown.preStopSeconds, raised to 25 while above 0 behind an AWS ALB that sends to pod IPs (ingress below with alb.ingress.kubernetes.io/target-type: ip)

# Ingress (optional)
ingress:
  enabled: false
  className: ""
  host: kubeast.example.com
  tls: false
  # annotations as written; with alb.ingress.kubernetes.io/target-type: ip the chart adds
  # deregistration_delay.timeout_seconds=20 to alb.ingress.kubernetes.io/target-group-attributes
  # (after the attributes written there), unless that annotation names a deregistration_delay.timeout_seconds
  # annotations:
  #   alb.ingress.kubernetes.io/target-type: ip

# AI switches added in 0.7.9. With all of them off, the model's prompts and tool definitions are as in 0.7.8, but for the changes with no
# switch: an alert reaches the model as its rule's expression, a chat question is held to one output form's tools only when it asks for that
# form, a Gemini model's calls go back with their thought signatures, on provider anthropic a call after a tool loop keeps the loop's tools
# and calls none of them, on a Claude subscription an alert investigation's closing call and second ask hold the tool results between
# markers, a chat answer's last model call calls no tool and is told to answer (ai.chat.maxSteps), the request for the rest of a chat
# answer cut at its length is in other words, and Claude Code receives every prompt as written. What the AI tools get_pod_metrics,
# issues, logsearch, alerts_inbox, investigations and k8s_get_pod_logs answer changed with no switch too
# (upgrade-0.7.9.md section 4).
# (alpha): may change or go without notice. More in ai-alerts.md and features.md
features:
  alertInvestigation:
    rules: true              # (alpha) true: the time windows below, the scope groups, facts kept apart from hypotheses and the report's
                             # six headings, in the prompt (ai-alerts.md)
    changesFirst: true       # (alpha) true: step 0 reads the timeline's changes over the change window before the first model call (an
                             # audited tool call, no model step), given as that call's tool result; writes the windows too
    narrowFirst: true        # (alpha) true: step 0, after the changes, reads anomaly_rank (features.anomalyRank) over the metrics window,
                             # given the same way; writes the windows too
    ledger: true             # (alpha) true: the report ends with a block of causes, path, ruled out and hypotheses, each closed with the
                             # calls for and against it, kept apart and shown under the report (asked once more while one is open)
    evidenceCheck: true      # (alpha) true: the server checks that the calls each cause names answered and hold its name, asks once more,
                             # with no tool to call, otherwise and lists what still fails as not verified; with ledger, one block and one ask
    verdict: true            # (alpha) true, with evidenceCheck or ledger: the block also says a cause was found, no fault was found or it
                             # cannot tell, held to the calls; the server lists what was checked and normal and what was not looked at
    networkPolicy: false     # (alpha) true: the investigator's token holds resource.networkpolicy.read, so an investigation is offered
                             # network_policy_check and network_policy_effective, and its prompt says to check a call that times out or is
                             # refused with them (ai-alerts.md); the kubeast:investigator ClusterRole already reads NetworkPolicies
    pastReports:             # the same alert's earlier investigations, the last 30 days' (ai-alerts.md); no new table or column
      window: false          # (alpha) true: the alert's window in Alerts lists at most five, with their outcome, causes and report;
                             # nothing of them reaches a model
    window:                  # counted from the alert's start; ends are never past now
      metricsMinutes: 15     # metrics this long either side of the start (1–360)
      logsMinutes: 5         # logs from this long before the start (0–1440)
      changesHours: 4        # changes from this long before the start (1–168)
  anomalyRank:
    enabled: true            # (beta) true: the AI tool anomaly_rank and GET /namespaces/{namespace}/anomalies, what differs in one
                             # namespace from the window before, ranked (cluster-requirements.md); off: the route answers 404, reads nothing
    maxQueries: 12           # store queries one answer may make, every one counted; a metric check is one query over both windows, from 12
                             # up three are kept for the call order (features.callGraph), and the log checks' reads of one line (at most
                             # two) come from what is left: 14 makes room for all of them when every store answers
    checkTimeoutSeconds: 5   # each check
    timeoutSeconds: 20       # the whole answer
    concurrency: 4           # checks at once
    cacheSeconds: 60         # the same caller, namespace and window answered from memory
    logMaxBytes: 10737418240 # the log checks ask the log store's index first and read no more than this over both windows (10 GiB)
  traceStore:
    backend: tempo           # (alpha) tempo | jaeger | victoriatraces: what features.traceStore reads. jaeger: Jaeger's query api_v3 over HTTP, tested with Jaeger
                             # 1.57 only (2.x unconfirmed), at features.traceStore.url or through the Services below; a search asks for
                             # min(maxTraces, 20) traces and says so when that number is reached; at a URL no service list is given; tempo: as before.
                             # victoriatraces: VictoriaTraces through its Tempo API at /select/tempo, tested with v0.13.0 only; tenant
                             # AccountID or AccountID:ProjectID. url, jaeger.services and clusters all empty: every cluster names its own store in
                             # Admin → Clusters → Edit (tempo+, jaeger+ or victoriatraces+ prefix, cluster-requirements.md §14)
    jaeger:
      services: []           # (alpha) <namespace>/<service>:<port>[/path], at most 5, with backend: jaeger: each cluster's API server reads them
                             # as the person (services/proxy get, cluster-requirements.md); a listed Service must hold only this cluster's spans,
                             # since the service list is not scoped; empty: features.traceStore.url is read; both, or with tempo: refused
  nodeNeighbors:
    enabled: false           # (alpha) true: the AI tool get_node_metrics takes a node and GET /nodes/{name}/neighbors answers, what used that
                             # node's CPU from the window before and whom to suspect (cluster-requirements.md); off: the route answers 404
    busiestCPU: false        # (alpha) true, with enabled: get_node_metrics without a node adds one line, the nodes' busiest CPU in the last
                             # hour and the pods that used the most CPU on its node (GET /metrics/nodes/busiest-cpu), and a node's window is
                             # cut in steps of at most a thirtieth of it; alone it opens nothing; off: the route answers 404
  timelineDiff:
    enabled: false           # (alpha) true: a workload's Rollback window and the Timeline's rollout rows show what differs between the pod
                             # templates of two revisions (GET /namespaces/{namespace}/{kind}/{name}/revisions/diff). Nothing is stored: the
                             # revisions are the ReplicaSets and ControllerRevisions Kubernetes keeps (revisionHistoryLimit). Environment
                             # values, credential-looking command words and the last-applied annotation are masked before the comparison.
                             # Off: the route answers 404 and the screens show nothing new
  networkPath:
    enabled: false           # (alpha) true: Cluster → Network Path in the sidebar and GET /api/v1/cluster/networkpath, which follows an Ingress,
                             # Gateway, route or Service through Service, EndpointSlices, pods and NetworkPolicy from the objects the person
                             # can read (resource.networkpolicy.read and resource.objects.read). Nothing is sent or stored. Off: the route
                             # answers 404, /cluster/features does not name it and the sidebar has no entry
  cost:
    currency: ""             # (alpha) the currency your OpenCost prices in (KRW, EUR); it only labels the Cost amounts, nothing is converted. One value for every cluster. "": USD
  prometheus:
    tenant: ""               # (alpha) the tenant k8s-service sends as X-Scope-OrgID to features.prometheus.url, for a Grafana Mimir with
                             # multi-tenancy on, its default (cluster-requirements.md §3); "": no header, as before
    namespaceScopedReads: false  # (alpha) true: a grant limited to namespaces reads the cluster's Prometheus (queries, metric names, label values,
                             # the AI's metrics_query, metrics_names, metrics_labels) narrowed to those namespaces; rules, targets and
                             # alerts stay refused; off: all refused to it, as before
    namespaceLabel: namespace  # (alpha) the label a series keeps its namespace in (an OpenTelemetry collector may write k8s_namespace_name),
                             # read by the dashboards' query pool with modules.dashboards.queryPool.namespaceScope only
    exportedNamespaceLabel: ""  # (alpha) the label a collector scraped with honor_labels: false moves the object's namespace to
                             # (exported_namespace); set, a read held to namespaces also keeps to series whose value of it is one of
                             # the grant's or that have none (cluster-requirements.md §3); "": none. With namespaceScope only
  logFiles:
    bindings: true           # false: the release renders the pods/exec ClusterRole of the log files view but no RoleBinding in
                             # features.logFiles.namespaces, for namespaces that are on other clusters; scripts/render-target-rbac.sh always
                             # renders them (cluster-requirements.md §1); true: as before
  logSearch:
    backend: loki            # (alpha) victorialogs: the installation's log store is VictoriaLogs v1.55.0 or later, for every cluster whose own store
                             # value has no loki+ or victorialogs+ prefix (Admin → Clusters → Edit); labels take the dotted
                             # OpenTelemetry names, queryMaxBytes stays 0 (cluster-requirements.md §14); loki: as before
    queryMaxBytes: 0         # (alpha) a number of bytes: the AI's logs_query asks the store's index first and is refused past it, with how
                             # to narrow it (operations.md); 0: not asked, the query runs as before
    maxRangeSelector: ""     # the longest range selector a LogQL metric query may hold ([30d] reads that much for every point), as Loki's
                             # max_query_range; a longer one is a 400 naming this value; "" or 0: no limit (maxRange bounds the request's start and end)
    labels:
      podInMetadata: false   # (alpha) true: the pod label (labels.pod) is structured metadata, not a stream label, as Grafana's k8s-monitoring
                             # chart writes it by default, so a pod or workload search matches it after the selector, {…} | pod="…"
                             # (cluster-requirements.md §14); off: in the selector, as before
  clusterStores:
    maxPerSignal: 5          # 1 to 10: how many metrics, log, trace or profile stores one cluster may have each (Admin → Clusters → Stores); a
                             # cluster that already has more keeps them and can add none, another number is 5
  profileStore:
    enabled: false           # (alpha) true: a Pyroscope (its HTTP API) is the profile store of the clusters in clusters, and a cluster may name its own;
                             # read only while modules.dashboards.enabled is on (the Profiles screen, the AI tool dashboards_profiles). Off: no profile read
    url: ""                  # the store's http:// or https:// address; set with clusters, or both empty (each cluster names its own store in
                             # Admin → Clusters → Stores); one of the two alone stops the render
    auth:
      existingSecret: ""     # a Secret with the key "authorization", the whole header value k8s-service sends; empty: none
    tenant: ""               # sent as X-Scope-OrgID; empty: no header
    labels:
      cluster: cluster       # the profile label that holds the Kubeast cluster's value (clusters, below); k8s-service puts it in every selector
      namespace: namespace   # the label a limited grant is held to; the caller's own matches may not name the scope labels (400)
      service: service_name
    clusters: {}             # Kubeast cluster ID: the value of labels.cluster its profiles carry
    defaultRange: 1h         # the range a read takes when the screen or the tool names none
    maxRange: 24h            # a longer range is refused
    maxNodes: 2048           # the flame graph's nodes kept; the rest is cut and the answer says so
    timeout: 15s             # one read of the store; with the dashboards module on, 2 x (the wait for a place, the Service access check included, + timeout) is at most 50 s (with the 2 s scope lookup before it the server's worst is 52 s, and the screen waits 55 s),
                             # so the traceStore and profileStore timeouts are at most 25 s, and logSearch's at most 15 s with its default wait for a place
                             # (proxy.queueSeconds is counted, 0 as the default 10 s), or the render stops
    perUserPerMinute: 20     # reads a person may make a minute
    egressCIDRs: []          # {cidr, port} past 443 and 6443 for the NetworkPolicy; a Service of this cluster: its ClusterIP on EKS VPC CNI
  callGraph:
    enabled: false           # (alpha) true: the AI tool resource_graph takes include calls, who calls whom from the traces' service graph
                             # metrics and Hubble (cluster-requirements.md); off: include calls reads nothing and the AI is not offered it
    clientLatency: false     # (alpha) true, with enabled: each call also has the p90 its caller measured, beside its callee's, one query
                             # more a read (cluster-requirements.md §20); off: that query is not made and the answer is as without it
  helmReleases:
    maxHistory: 10           # (beta) the revisions of a release left after Kubeast's own upgrade (its Values tab) or rollback (its History
                             # tab), the oldest deleted as helm upgrade --history-max deletes them; 0: no limit, every revision kept. Only
                             # the releases Kubeast upgrades or rolls back: one upgraded with helm or a GitOps tool keeps that tool's limit
                             # Deleting the oldest revisions takes delete on the release's Secrets; a role that can upgrade but not delete
                             # them fails the upgrade once the release is past the limit (0 deletes none)
    hookTimeout: 5m          # (beta) how long an upgrade, rollback, uninstall or test waits for each hook run and each delete of a hook,
                             # like helm --timeout; no limit on the whole action. A hook that takes longer fails the action
  sharedWatch:
    enabled: false           # (alpha) with nodes: the Nodes page's live list of a cluster reads the overview's one node watch
    nodes: false             # (kubeast:cache) instead of a watch per person; each person gets its events only while the cluster answers,
                             # asked as them, that they may both list and watch nodes, asked again before that answer's minute ends, and a
                             # refusal or a failed question sends their list back to a watch of its own; a list with a selector watches as
                             # before. Needs auth.impersonation.enabled and multicluster.reviewQPS above 0 (the chart stops otherwise)
    clusterScoped: false     # (alpha) with nodes on (the chart stops it alone): the live lists of the cluster's other kinds — namespaces,
                             # persistentvolumes (also on the pvs path), storageclasses, volumeattachments, ingressclasses, priorityclasses,
                             # runtimeclasses, customresourcedefinitions, validating and mutating webhook configurations, clusterroles,
                             # clusterrolebindings, gatewayclasses, deviceclasses, resourceslices — share one watch per kind and cluster,
                             # opened as kubeast:cache from the cluster's version at that moment and holding no object (the namespaces read
                             # the overview's own watch); each person is asked as above for that kind, a list joining reads its list again,
                             # and a kind kubeast:cache may not watch keeps a watch per person for 5 minutes before it is tried again
    namespaced: false        # (alpha) with clusterScoped on (the chart stops it alone): the live lists of the namespaced kinds — pods,
                             # services, events, persistentvolumeclaims (also on the pvcs path), configmaps, endpoints, serviceaccounts,
                             # limitranges, resourcequotas, deployments, statefulsets, daemonsets, replicasets, jobs, cronjobs, ingresses,
                             # networkpolicies, endpointslices, gateways, httproutes, grpcroutes, referencegrants, backendtlspolicies, roles,
                             # rolebindings, horizontal and vertical pod autoscalers, resourceclaims, resourceclaimtemplates, leases,
                             # poddisruptionbudgets; never secrets — share one watch per kind and namespace, opened as kubeast:cache in that
                             # namespace alone (a list of every namespace: one watch across the cluster), as above; each person is asked for
                             # that kind in the namespace the list names. A ConfigMap watch reads the key names alone, never a value
    excludeKinds: []         # kinds of the clusterScoped and namespaced groups (the names above) whose lists keep a watch per person; any
                             # other name, and secrets, stop the chart
    excludeClusters: []      # registered cluster ids whose node lists keep a watch per person (an authorizer that answers by selector or
                             # by condition)
    listReads: false         # (alpha) with clusterScoped on (the chart stops it otherwise): a list screen's read of a kind whose live
                             # lists share a watch (the list, and its read again after a RESYNC) is read once as kubeast:cache for
                             # everyone asking the same list of the same cluster at the same moment, on each k8s-service; each person is
                             # asked first as themselves whether they may list that kind there (the answer kept up to a minute), and a
                             # read started before they asked does not answer them. A read with a selector or any parameter but the
                             # cluster and force_refresh, a list of every namespace or of a kind of no namespace by a grant limited to
                             # namespaces and a recorded AI tool call read as the person as before; pods, events and namespaces have
                             # reads of their own. A read kubeast:cache is refused, or that fails, leaves each person to read as themselves. Whatever
                             # turns a kind's watch back to each person (excludeKinds, excludeClusters, the off list) turns its reads
                             # back too, and the off list's listReads turns them off alone while the servers run (operations.md).
                             # The kept answers are also dropped at once when the cluster's RoleBindings, ClusterRoleBindings, Roles
                             # or ClusterRoles take the right away (a watch each k8s-service keeps wherever auth.impersonation is on,
                             # whatever this switch says): a person whose binding is removed is asked again at once; a right
                             # given outside those objects counts for up to a minute
    firstRows: false         # (alpha) with listReads on (the chart stops it otherwise): a live list of a kind whose reads are shared
                             # gets its first rows over its open WebSocket, from that one read as kubeast:cache, instead of the screen
                             # reading the list itself (its first read, and its read again after a RESYNC). Each person passes the
                             # checks of the shared list read first (their Kubeast grant reaches the whole list, and the cluster
                             # answers, asked as themselves, that they may list and watch the kind there), and only a read started
                             # after the RESYNC that opened their turn reaches them. A list with a selector or any parameter but
                             # watch, a list on a watch of its own, the kinds with no shared list read (pods, events, namespaces,
                             # nodes), a check that does not pass, a read that fails and a
                             # list longer than 2 MiB each get ROWS_NONE, and the screen reads the list as before; so does a screen
                             # that hears nothing within 15 s (5 s on a socket that has carried no frame, not even its ALIVE, since it
                             # opened), or no end of the rows within 20 s of their start. A list whose watch was refused (the limit,
                             # the grant) reads at once each time, until the server answers its watch otherwise. A list longer than
                             # 256 KiB comes in several ROWS of whole rows, with the socket's ALIVE frames between them, so a slow
                             # link keeps its socket while it comes. The screens ask only where
                             # /api/v1/cluster/features says firstRows; off, k8s-service ignores the ask and every frame is the bytes
                             # it was. Whatever turns a kind's list reads back to each person turns its first rows back too, and the
                             # off list's firstRows turns them off alone while the servers run (operations.md)
    firstRowsCheck: false    # (alpha) with firstRows on (the chart stops it otherwise): before first rows go, the same list is read
                             # again as the person, and they go only when the two reads are the same bytes; otherwise ROWS_NONE and
                             # one log line (the two lengths and row counts and where they first differ, no row). Each list is read
                             # twice, so the memory firstRows saves is spent again: it is for a first try of firstRows. The off
                             # list's checkFirstRows turns it on while the servers run

# Service knowledge (alpha): GET /api/v1/cluster/service-context?resource_type=&resource_name=&namespace= answers who owns a workload,
# its tier (0 to 3), lifecycle (experimental, production, deprecated), runbook (an https address) and SLO ("99.9/30d") as its author
# declared them in an annotation, else a label of the same name, on the Deployment, StatefulSet, DaemonSet, CronJob, Job or
# ReplicaSet; a pod is followed up to it and its template is not read. Read as the signed-in user. A value of the wrong form, or
# one that looks like a credential, is named as invalid and its text is left out; so is a runbook whose query or fragment gives a value to a name such as key, auth, token, secret, password or signature. A value with hidden characters is of the wrong
# form, as is an owner with spaces around it; a runbook's domain in non-ASCII letters is written in its xn-- form. Turning the
# switch on or off changes the ConfigMap, so the Deployments that read it restart. The values are the author's text: they take part
# in no permission. A deploy module's Score file annotations are not copied onto the objects it makes; set these on the objects
# with a patches entry (metadata.annotations....). The SLOs of Sloth and Pyrra resources in the workload's own namespace are
# listed too (docs/cluster-requirements.md); with slo=false on the request they are not read. On, a workload's and a pod's window show these under "Service context", with a button
# that copies the annotation names; a workload that declares nothing shows neither. Off: the route answers 404, the windows ask nothing and the ConfigMap is unchanged.
# With features.alertInvestigation on, an investigation reads them once, as the investigator, as it starts and its report window keeps them
serviceKnowledge:
  enabled: false             # (alpha)
  keys:                      # (alpha) the annotation or label name of each fact; "" reads nothing for it, kubeast.io/owner is never read
    owner: service.kubeast.io/owner
    tier: service.kubeast.io/tier
    lifecycle: service.kubeast.io/lifecycle
    runbook: service.kubeast.io/runbook
    slo: service.kubeast.io/slo

# Multi-cluster load/failure isolation tuning
multicluster:
  maxClusters: 20
  timelineFollow: true      # the Timeline reads a cluster's list of more than 500 events, Deployments, ReplicaSets or ControllerRevisions once and then follows it with a watch; false reads the lists again each time; see architecture.md "Many users"
  maxClustersPerPanel: 10   # the most clusters one panel of a `*` dashboard (dashboards module) reads at a time, and Fleet's Resources tab where there is one, each counted on its own; Fleet's overview reads every cluster the person can reach; sent with the module off too; not a limit of permissions
  healthcheckIntervalSec: 60   # 0 = no health check; a cluster then reads "unknown", not "healthy"
  rateLimitQPS: 0           # 0 = off
  breakerConsecutiveFails: 5  # requests in a row that could not reach the API server (no response to any call) that open a cluster's breaker; 0 = off, no request fails fast
  breakerOpenSec: 30        # an open breaker answers 503 this long, then lets one request try the cluster (0 = 30)
  clusterHeaderWaitSec: 20  # a read of a cluster (GET, HEAD, an access review) whose response headers do not come this long ends; a list's body, a watch, a followed log, exec and writes are not timed; 0 = no limit, 1 to 4 is refused (the health check waits 5 s itself), and under 8 the search for a cluster's Prometheus and OpenCost ends early too; see architecture.md "Many users"
  clientQPS: 100            # client-go's rate to each cluster's API server
  clientBurst: 200
  reviewQPS: 0              # 0 = the access checks share clientQPS; see architecture.md "Many users"
  reviewBurst: 0
  wsWatchOpeningConcurrency: 8  # live lists of every cluster receiving their first objects at once, one cluster half of them while another waits; see architecture.md "Many users"
  wsWatchStreamWindowKiB: 1024  # HTTP/2 window of each live list's stream: memory a slow browser's watch holds against how fast a list comes over a long round trip; see architecture.md "Many users"
  maxTerminalsPerAccount: 20     # terminals (pod exec, node shell) one account may hold open at once on each k8s-service (k8s-service-stream with streams on); one past it is refused before it opens and the screen says why; 0 = no cap, below 0 the chart refuses
  maxFollowedLogsPerAccount: 20  # followed logs (a container's output, a log file) the same way
  maxStreamsPerServer: 443       # terminals and followed logs of every account together on each k8s-service (k8s-service-stream with streams on); one past it is refused before it opens and the screen says the server is full; 0 = no cap, below 0 the chart refuses. About 0.37 MiB each on a kind node: 443 is half of what took a pod at 512 Mi to 80 % of its memory
  flowSchemas:                   # off; on, FlowSchemas on each cluster place kubeast:cache and every person in these API Priority and Fairness levels (cluster-requirements §1, architecture.md "Many users")
    enabled: false
    cachePriorityLevel: workload-low  # kubeast:cache, a flow per namespace: the level of a Pod's service account
    priorityLevel: global-default     # every person and the alert investigator, a flow each: where the cluster's other users are
```

## Secrets you keep yourself

Use `secrets.existingSecret` and `ai.apiKeysSecret` for Secrets you create yourself or manage with External Secrets Operator or sealed-secrets. Pods load the values into their environment at startup. Because the chart can't see an externally managed Secret, changing a value there has no effect on running pods. Restart the Deployments that read it with `kubectl -n <namespace> rollout restart deployment/<name>`, or use a tool such as Stakater Reloader to restart them on change. For the chart's own Secret (`kubeast-secrets`), the chart rolls the pods when a value changes.

**Keys each service reads from the main Secret** (`kubeast-secrets`, or the Secret of `secrets.existingSecret`), by name. No service takes the main Secret whole as environment. A key under "Required" that the Secret lacks keeps that service's pod in `CreateContainerConfigError`; a key under "Optional" may be missing.

| Service | Required | Optional |
| --- | --- | --- |
| k8s-service, k8s-service-stream | `DATABASE_URL`, `INTERNAL_API_TOKEN` | `REDIS_PASSWORD` (while the Redis users are off), `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` |
| auth-service | `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `INTERNAL_API_TOKEN`, `OIDC_CLIENT_SECRET` (only with `auth.oidc.enabled` and no `auth.oidc.existingSecret`) | the proxy keys |
| ai-service | `DATABASE_URL`, `INTERNAL_API_TOKEN` | `AI_APPROVAL_SECRET` (without it the AI's write tools are refused with 503), `ALERT_WEBHOOK_TOKEN`, the proxy keys, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` |
| tool-server | `INTERNAL_API_TOKEN` | `AI_APPROVAL_SECRET` (same), `REDIS_PASSWORD` (while the Redis users are off), the proxy keys |
| session-service, ModelConfig controller, migration Job | `DATABASE_URL` | none |

With `ai.apiKeysSecret` set, ai-service takes that Secret whole and reads no model key from the main Secret. It holds the model keys only, including any `KUBEAST_AI_KEY_<NAME>` a model setting names, and only ai-service reads it.

## MCP sign-in in the browser (`mcp.oauth`)

```yaml
mcp:
  enabled: true
  oauth:
    enabled: false                      # off; on, an agent can sign in through the browser instead of pasting an API key
    issuer: https://kubeast.example.com # the gateway's public origin, no path, as people reach it
```

The API key flow stays as it is. With `mcp.oauth.enabled` the chart adds the gateway locations `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`, the rate limit on the token, registration and revocation routes, and the consent page and the account list of grants. With it off, none of these exist and the render is the same as before. The gateway gives registration a rate limit of its own (6 a minute per address, burst 5), and auth-service deletes registrations nobody signed in with after a day, so the registry empties by itself. The render stops without `mcp.enabled` or with an `issuer` that has a path or is plain `http` (only `localhost`, `127.0.0.1` and `[::1]` may be `http`, for development). The consent page offers Write only with `mcp.writeTools: true`; without it every grant is Read. The agent's side is in [AI alerts](ai-alerts.md#signing-in-through-the-browser-oauth). Compose has no OAuth: it is chart-only.

## Alerting mode (`alerting.mode`)

```yaml
alerting:
  mode: a   # a (default), b or c; another value stops the render
  engine:   # read with mode c only
    replicas: 2
    resources: {requests: {cpu: 100m, memory: 128Mi}, limits: {memory: 512Mi}}   # not measured yet
    maxQueriesPerSecond: 10            # queries the engine starts a second
    maxConcurrentQueriesPerStore: 2    # and at once on one metrics store
    evalDelaySeconds: ""               # how far behind now a query is evaluated; empty: 30 s for a store at an address or VictoriaMetrics, else 0
    maxActiveInstances: 10000          # alerts held at once; one cluster holds at most 5000
    maxRulesPerCluster: 100            # rules one cluster may hold; a save past it is refused
retention:
  alertHistoryDays: 30                 # state history and ended silences, 1 or more; at most 1,000,000 history rows
postgresql:
  pool: {k8sServiceAlertEngine: {maxConns: 5}}   # each engine pod, plus one connection for its lock
```

`a` leaves alerting as it is. With `b` Kubeast edits each cluster's alert rules and receivers, and with `c` it runs its own alert engine. Both are alpha. `/api/v1/cluster/features` names the mode, as `alerting.mode`. A rule written with `b` is a PrometheusRule object of the target cluster: it stays there after you switch back to `a`. An object is edited through Kubeast only while it holds one group named as the object, with alerting rules that carry nothing but `severity`, `summary`, `description` and `runbook_url`; anything else added to it is left alone and it is edited where it was written. An object with Flux's labels is refused until the labels are gone. `loaded: yes` after a save compares the group, the name and the expression only, so a change of `for` or of a text reads as loaded at once. With `b` the console also has Admin > Data sources, where each cluster's alerting targets are set; where the receivers target is `alertmanagerconfig`, the **Receivers & routes** tab of the Alerts screen writes them, and `mimir` is stored and not used yet. The console's Alerts screen has tabs for the engine's rules, contact points, policy, silences and history. `c` also runs the engine, the Deployment `k8s-service-alert-engine` (of its `alerting.engine.replicas` pods one evaluates and the others take over when it goes; [high availability](high-availability.md)). The engine evaluates metric rules and keeps their state and history in the database. It sends notifications to contact points (below), and it evaluates event rules (below). `c` also serves the engine's API under `/api/v1/alertengine/` (rules, a preview of one, its series, their history, the engine's status and its own silences) and adds that gateway location: reading needs `resource.pod.read` on the whole of a cluster, writing a rule `resource.alertrule.write` with it, a silence `resource.alert.silence` with it, and a grant limited to namespaces is refused. A silence holds back the notifications of its own cluster's alerts that it matches; the alerts themselves go on being evaluated and listed. In the alert inbox, Silence on an engine alert makes one of these; it does not stop what an Alertmanager contact point is handed. An engine alert shows what Alertmanager says of it, and offers "Silence in Alertmanager", only when the alert store holds it because a contact point handed it over, and only when the `cluster` label the engine puts on it (the cluster's display name) equals the value of `alertStore.clusterLabel` for that cluster (`clusters[id]`), or the store is a single-cluster one with an empty value. One that was handed over and is not found shows nothing: look for the error on Contact points. A save or a preview answers warnings beside its success: `engine_access_unchecked` (whether the engine may read the metrics store could not be asked; [cluster requirements](cluster-requirements.md#1-permissions-rbac--every-target-cluster)), `same_name_inbox:<time>` (an alert of this name came to the cluster from outside the engine, last at that time) `same_name_cluster_rule` (the cluster's own rules hold an alert of this name) and `same_name_unchecked` (the alert inbox or the store's rules could not be read, so there may be one of this name). `c` also renders the engine's RBAC (`templates/impersonation-alert-engine.yaml`, and for each `auth.impersonation.viewerProxyServices` entry with `alertEngine: true` a Role `kubeast:alert-engine-proxy`; [cluster requirements](cluster-requirements.md#1-permissions-rbac--every-target-cluster)) and gives auth-service the internal route the engine asks for a rule owner's grants. `c` stops the render when `auth.impersonation.enabled` is off. Registered clusters keep that RBAC after the mode is changed back; remove it with `kubectl --context <cluster> delete clusterrole,clusterrolebinding kubeast-impersonator-alert-engine kubeast:alert-engine` and, in each namespace of a marked Service, `kubectl --context <cluster> -n <namespace> delete role,rolebinding kubeast:alert-engine-proxy`. Before changing `c` back, disable the rules and wait until their resolutions have gone out. Once the engine is gone it sends none: chat messages get no resolution, open PagerDuty incidents stay open, an alert handed to an Alertmanager ends 4 minutes after it was last sent, and its alert inbox row stays unresolved and shows as stale.

**Event rules** (`alerting.mode: c`, `kind: event` in the rules API). An event rule counts the Warning events of one cluster over a window: `event_match` (`reasons`, `types`, `kinds`, `namespaces` with `include` and `exclude`, `involved_names`, each an exact list (`types` takes only `Warning`), and `message_regex` of at most 200 characters), `window_s` (120 to 3600, at least twice `interval_s`, 600 by default), `threshold` (1 by default) and `group_by` (of `namespace`, `kind`, `name` and `reason`; `namespace` and `reason` by default). Each group at the threshold is one alert, whose value is the count, and the newest event's message goes with it, masked and cut to 500 characters, as the annotation `kubeast_event_message`; a notification shows it after "cluster wrote". No rule is on until someone saves one. Saving or previewing one needs `resource.objects.read` in Kubeast and permission to list the events of every namespace of the cluster, and the rule's owner must keep it. **The messages of the events a saved rule counts are shown to everyone who may see the cluster's rules (`resource.pod.read` on it) and sent to its receivers; the target cluster's RBAC does not filter them again**, so a namespace they could not read in the cluster shows through. The engine lists each cluster's Warning events once a turn for all its event rules and keeps no watch. The API server picks events by type only after reading them, so each list costs in proportion to all the events the cluster still holds, Normal ones too. Past 5,000 Warning events in a cluster every event rule of it fails, naming the namespace that wrote most of them, so someone who can create events in one namespace can stop the cluster's event rules; a rule limited to other namespaces fails too. A page of 500 events past 32 MiB fails them the same way. Someone who can delete events in a namespace can end that namespace's event alerts.

The counts come from what the engine has read: for an event that began before the window, the engine needs to have read it at about the window's start (within an interval and a minute). Without that, after the evaluator changes or restarts, or after reads failed, it counts only what it has seen added since, so a group below its threshold by that count keeps its state (firing stays firing) until a window has been read. A count can include up to one interval more than the window (about 10% more with the defaults, 50% with a window of twice the interval). `message_regex` sees the first 1 KiB of a message (of a longer one, after credentials are masked), and the cluster's event recorder puts `(combined from similar events): ` before the messages it merges, so a pattern that starts with `^` misses those. A source that writes events as a series (the scheduler among them) updates its count seldom, about every half hour: for such a reason use a window of at least 40 minutes and a threshold of 1 or 2, or Preview warns `series_events`. A rule that needs a threshold of 2 or more does well with a window of at least 10 minutes and `keep_firing_for_s` of 30 minutes. Events the cluster has dropped (the API server keeps them for an hour by default) are not counted.

Examples, all off until saved: `{"reasons":["BackOff"]}` with a threshold of 5, a window of 10 minutes and `keep_firing_for_s` 1800 (restarting containers), `{"reasons":["Unhealthy"],"message_regex":"Liveness probe"}` (failing liveness probes) and `{"reasons":["Failed"],"message_regex":"pull"}` (images that cannot be pulled), each with a threshold of 1 and a window of 60 minutes, and `{"reasons":["FailedScheduling"]}` with a threshold of 1, `for_s` 0 and a window of 40 minutes: it fires within an interval of the first failure, a brief one too, and resolves about 40 minutes after the last.

**Notifications of the engine** (`alerting.mode: c`). `admin.alerting.manage` (not `resource.alertreceiver.write`, which is for `alerting.mode: b`) sets contact points (`/api/v1/alertengine/contact-points`: `json`, `slack`, `teams`, `discord`, `telegram`, `pagerduty`, `email` or `alertmanager`, for all clusters or those named) and one routing tree (`/api/v1/alertengine/policy`, read as Alertmanager reads its own: `matchers`, `continue`, `group_by`, `group_wait_s` 30, `group_interval_s` 300, `repeat_interval_s` 14400). The console and the API ask for this permission alone: a person without `resource.pod.read`, or with a grant limited to namespaces, has these two tabs too, since the settings are the whole installation's. Nothing is sent until both exist. A contact point holds no address: it names one of `alerting.engine.contactPointSecrets[]` (`name`, `baseURL`), a Secret of the release's namespace mounted into the engine and read at each send, with these keys: `url` (json, slack, teams, discord), `hmacSecret` (json, optional), `botToken` (telegram), `routingKey` (pagerduty), `host`, `port`, `tls` (`starttls`, `tls` or `none`), `username`, `password` (email). `baseURL` is the address of a telegram or pagerduty one other than the public one. Loopback, cloud metadata and link-local addresses are refused; once `alerting.engine.contactPointAllowedHosts` names a host, only the hosts it lists are reached, so `api.telegram.org` and `events.pagerduty.com` go on it too. The engine's NetworkPolicy opens 443 and 6443; `alerting.engine.egress` adds rules for a mail server or an `http` receiver. A message may be sent twice (the engine stops between a send and its note of it), and a test (`POST …/contact-points/{id}/test`) is sent within 10 s of the request with its result in the contact point's `last_error`. Each group goes as one message: a chat message holds the lines that fit, at most 20, and counts the rest. A group whose send failed waits by itself (5 s, doubling up to 5 minutes); a 429 or a `Retry-After` rests the whole contact point. The engine keeps no queue of what it could not send: an alert that began and ended while its receiver did not answer is not sent (the rule's history keeps it), and one that ended and fired again in that time is not announced again. The kind of a contact point cannot be changed. One refused recipient fails the whole mail, so keep addresses that no longer exist out of `to`. Taking a contact point out of the policy closes its PagerDuty incidents as their alerts end or move; delete it only after that, since an incident open when its contact point is deleted stays open. An alert that a changed policy sends to another contact point gets its resolution there, and the old one hears no more of it.

**Alertmanager, the alert inbox and the Watchdog** (`alerting.mode: c`). A contact point of the kind `alertmanager` takes the address of an Alertmanager in its Secret's `url` key (the `/api/v2/alerts` path is added) and is not named by the policy: it is sent every firing alert of its clusters when the engine starts and every minute after, with an end 4 minutes ahead, and each resolved one for 15 minutes. The engine's grouping, repeat interval and silences do not apply; silence an alert in that Alertmanager. An audit row is written when the alerts sent change and when a send fails. With `features.alertInvestigation.enabled` the engine also hands its alerts to the alert inbox (`source: engine`) when they start and end and every hour while they fire, silenced ones included; the alerts about a rule's own evaluation (`KubeastRuleError`, `KubeastRuleNoData`, suspensions) stay out. Alerts from the engine start automatic investigations only while the engine's own stay under half of `maxPerHour` and half of `dailyTokenBudget`, because whoever may write a rule can raise them. One contact point may be marked `watchdog: true` (`json` is the usual choice; any kind works): it is sent an alert named `Watchdog` every minute while the engine's scheduler, evaluations, notification loop and database writes all work, and nothing else, outside the policy, silences, inbox and audit log, never resolved. Have the receiving side raise an alarm when it stops (a period of 1 minute with 5 minutes of grace), and pick a destination other than your usual one. Alertmanager replicas each take a contact point of their own, since it is one address. A basic-auth Alertmanager is reached with `user:password@` in the address. A send that fails is tried again within a minute, so the 4-minute end does not pass during a short outage. The engine reaches the inbox through the environment's proxy like its other calls to the services: with `HTTP_PROXY` set, name `ai-service` in `NO_PROXY`.

**What the screens say when an alert may not arrive** (`alerting.mode: c`). The Alerts screen says when the engine has judged no rule for over 5 minutes or its status could not be read, and how many of the contact points alerts go to (the policy's, an Alertmanager, the Watchdog's) failed their last send (which and why: Contact points). A contact point's `last_error` stays while one of its groups still fails, whatever its other groups send. A rule whose cluster none of the policy's contact points takes, with no Alertmanager contact point taking it either, is marked in the list and warned of at a save (`no_receiver`); routes that send only some of its alerts to such a contact point are not told apart. A metric rule whose expression returns nothing is `ok`, as in Prometheus: its condition is not met. A preview, a save and turning a rule on then ask the store once more, and warn of each selector that matches nothing now (`no_match:<selector>`), or `no_series` when the store does not answer that. A metric that goes missing later is not told apart from a condition that is not met: write a rule with `absent()` for it.

**Turning the engine on and off.** On: make the Secrets the contact points will name and list them in `alerting.engine.contactPointSecrets` (above), set `alerting.mode: c` with `auth.impersonation.enabled: true`, run `helm upgrade`, apply the target RBAC (`scripts/render-target-rbac.sh`) to each registered cluster, then make a contact point and the policy. Off: disable the rules, wait until their resolutions have gone out, set `alerting.mode: a` and run `helm upgrade`, then remove the RBAC from the registered clusters as above. Rules, contact points and history stay in the database.

**When the engine stops.** Outside it, two things say so: the receiver of the Watchdog, when it stops arriving, and, with `metrics.prometheusRule.enabled`, the alert `KubeastAlertEngineStalled` ([metrics](metrics.md#alerts-metricsprometheusruleenabled)). Then look at `kubectl -n <release namespace> get pods -l app=k8s-service-alert-engine` and their logs; on the pod whose `kubeast_alert_engine_leader` is 1, `kubeast_alert_engine_condition` names the part that does not work (`scheduler`, `evaluations`, `grouper` or `database`); `…_evaluations_missed_total`, `…_store_breaker_open` and `…_notifications_failed_total` say whether rules fall behind, a metrics store does not answer or sends fail. No leader at all means no pod holds the database lock: look at the database.

- Changing the mode changes the ConfigMap, so every Deployment that carries its checksum restarts its pods.

## Turning off the built-in admin

`admin.enabled: false` (auth-service `DEFAULT_ADMIN_ENABLED`, the same name in Docker Compose) turns off one account, the one whose address equals `admin.email` character for character. The default is `true`, and a value other than `true` or `false` stops the render and auth-service. The account row stays.

While it is off, a password sign-in is answered as a wrong password, token refresh and API key exchange are refused, MCP apps get no token, single sign-on with that address is refused (`oidc_account_off`), an admin's password reset of it is refused, `reset-admin` without `--email` refuses, and an alert rule it owns reports a locked owner. auth-service ends the tokens the account already holds when it starts and every 10 minutes after that. An MCP app that was connected before may have to be connected again after the account is turned back on.

A usable admin is another account whose account level gives every permission (`*`, as the Admin role does), that is not locked as dormant, and that can get in: with a password that is not [temporary](#temporary-passwords) while `auth.passwordLogin` is `on`, or through single sign-on if it has signed in through the current provider (or the provider made it and no sign-in of it is recorded). Kubeast cannot tell that a provider has removed or blocked a person, or that the next group sync will take the admin role away: people who get the admin role from a group should check the group first. While the built-in admin is off:

- The render and auth-service stop with `auth.passwordLogin: admin-only`, and with `auth.passwordLogin: off` without `auth.oidc.enabled`.
- A change that would leave no usable admin, or no account that can get in with `admin.users.update` at all, is refused (409 `last_admin`): deleting the account, changing its account level (one or in bulk), editing a role's permissions and resetting a password (your own or another's). Changing your own password on the Account page is not held back.
- A role that `auth.oidc.roleMapping` or `auth.oidc.defaultRole` names cannot be renamed or deleted (409 `sso_role_name`). Change the value first.
- auth-service logs a warning when no admin is usable. It still starts. Dormant locking and single sign-on role sync are not held back.

Turn it off in this order: make another admin, sign in as that account and check that User Management opens, move the API keys and alert rules of the built-in admin to someone else, then set the value. Where people sign in through single sign-on only, keeping the account on with `auth.passwordLogin: admin-only` is the first choice. Before turning it off, check that someone can run the commands below.

| Situation | Way back |
| --- | --- |
| Single sign-on is broken and another admin has a password | Sign in with that account (`auth.passwordLogin: on`) |
| Single sign-on is broken and no other admin has a password | `helm upgrade <release> <chart> -f <values file> --set admin.enabled=true --set auth.passwordLogin=admin-only`. Without a values file use `--reuse-values` instead of `-f`. If the password is lost, run `reset-admin` |
| GitOps manages the values | Change the value in the repository. In an emergency stop automated sync first, then run the command above, or it is reverted at once |
| The values cannot be applied | `kubectl -n <namespace> set env deploy/auth-service DEFAULT_ADMIN_ENABLED=true PASSWORD_LOGIN=admin-only`. After the values are applied, remove them with `kubectl -n <namespace> set env deploy/auth-service DEFAULT_ADMIN_ENABLED- PASSWORD_LOGIN-`. A deployment does not remove them, and while they stay the account is open even with `admin.enabled: false` |
| No one holds the admin role and single sign-on works | `reset-admin --email <single sign-on account>` gives the role only. With `auth.oidc.syncRoles` (the default), if the provider sends groups, that person's next sign-in sets the role the groups give again: fix the group or `auth.oidc.roleMapping`, or turn the built-in admin on |
| No one holds the admin role and `auth.passwordLogin` is `on` | `reset-admin --email <password account>` |

Changing `admin.email` leaves the old account as an ordinary account and makes a new one at the new address. A release older than 0.9.3 does not know this value: rolling back to it opens the built-in admin again.

## Temporary passwords

A password someone else set is temporary: an admin's password reset, an account created with `must_change_password` (ticked by default in the Users screen, off by default in the API), and the built-in admin's first password, made by the first start or by `reset-admin`. A temporary password opens no session. `POST /api/v1/auth/login` answers 403 `password_change_required`, and the same request with `new_password` stores the person's own password and signs in. The sign-in page asks for it in a second step. Accounts that existed before 0.9.3 are not temporary, and a password written by an older release after a rollback is not temporary either.

| Value | auth-service variable (Docker Compose too) | Default | Meaning |
| --- | --- | --- | --- |
| `auth.tempPasswordHours` | `TEMP_PASSWORD_HOURS` | 72 | Hours a temporary password signs in, 0 to 720. `0` gives no limit. The account at `admin.email` has no limit, whoever set the password |
| `admin.changeAtFirstSignIn` | `DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN` | true | The built-in admin's first password, and `reset-admin`'s, are temporary. Set `false` for installs that sign in with the Secret's password from a script |

| Answer of `POST /api/v1/auth/login` | Meaning |
| --- | --- |
| 403 `password_change_required` | The temporary password is right. The answer has `min_length` and, with a limit, `expires_at` |
| 403 `temporary_password_expired` | The temporary password is right and past its limit. An admin resets it again. A wrong password gets the usual 401, so the answer tells nothing about an account |
| 400 `password_unchanged` | `new_password` is the temporary password |
| 400 `password_*` | The [password rules](security-audit.md) refuse `new_password` |
| 400 `new_password_not_expected` | `new_password` was sent for a password that is not temporary |
| 500 `password_not_stored` | The new password was not stored. Try again |

Automation that creates an account through the API or resets one and then signs in with that password must send `new_password` on its first sign-in when the password is temporary. A reset does not end API keys. A temporary password does not restrict single sign-on.

## Asking again who you are

Creating an API key and allowing an MCP client ask for a recent proof of who you are: a password or single sign-on sign-in, or a confirmation, no older than `auth.recentSignInMinutes`. A refresh, a password change and a reset of one's own password keep the time of the last proof. A sign-in from before 0.9.3 holds no time, so the first such request asks. API keys and MCP clients that exist already go on working.

Some administration asks too. Where the account can sign in with a password: creating it (one or a file), resetting its password, approving it while it is `Pending`, and unlocking it. Always: creating or resetting the password of an account with an admin permission (`*` or `admin.*`), raising an account to a role with one, creating or renaming such a role, and adding one to a role. A file of accounts or a bulk role change is asked once, before anything is written. Demoting, taking permissions out, deleting, cluster grants and access requests are not asked. API keys and MCP tokens carry no admin permission, so none of these routes takes them.

| Value | auth-service variable (Docker Compose too) | Default | Meaning |
| --- | --- | --- | --- |
| `auth.recentSignInMinutes` | `RECENT_SIGN_IN_MINUTES` | 15 | Minutes a proof counts, 0 to 1440. `0` asks nothing |
| `auth.oidc.reauthPrompt` | `OIDC_REAUTH_PROMPT` | `auto` | The `prompt` sent when a signed-in person is sent to the provider to prove who they are again: `auto` (`login`; `select_account` for Google), `login`, `select_account` or empty (`max_age=60` alone; only with a provider that always sends `auth_time`). Another value stops the start and the render. See [single sign-on](oidc.md) |

A refused request is answered 403 `recent_sign_in_required` with `proved_at` (null when not known), `max_age_minutes`, `ways` (`password`, `oidc`) and `needs_new_sign_in`.

## Stages of new values

Starting with 0.7.8, each release assigns a stage to every new value and every value whose meaning changes. The stages appear here and in the `values.yaml` comments.

- An alpha key or its behaviour may change or disappear in a later release. The release notes will say what changed.
- A beta feature stays. If a key or a detail changes, the release notes give notice and explain how to migrate.
- A stable key and its behaviour stay compatible. If the key is renamed, the chart accepts the old name for one release and issues a warning.

Values used by a default install are beta, except the `ai.*` values that are on by default: the table below gives their stage, and most are alpha. Values used only when you set them or enable the corresponding feature are alpha. `pdb.*` is beta based on the node drain recorded in the last column. It creates no PodDisruptionBudget until a service runs two pods. With `secrets.existingSecret`, the `redis.acl.*` users stay off until you set `redis.acl.existingSecretHasKeys` or `redis.acl.existingSecret`. The last column lists outstanding checks for each value. Entries after "Tested:" describe checks that have since run.

| Value | Default | Stage | Not run yet, or Tested |
| --- | --- | --- | --- |
| `podShutdown.preStopSeconds` | 5 | beta | Tested on kind with a server-side dry run of the default install on Kubernetes 1.29.14 and `PodLifecycleSleepAction` off. The API server rejected the seven Deployments with a preStop wait (`spec.template.spec.containers[0].lifecycle.preStop: Required value: must specify a handler type`). With `0`, it accepted all 58 objects. The test ran with `streams.enabled` off. With streams enabled, `k8s-service-stream` uses a preStop `sleep` of `streams.preStopSeconds` regardless of `podShutdown.preStopSeconds`. Streams therefore require Kubernetes 1.30 or later and, before 1.33, `streams.preStopSeconds` of at least 1 ([cluster requirements](cluster-requirements.md) §15). |
| `redis.acl.enabled`, `redis.acl.existingSecretHasKeys`, `redis.acl.existingSecret` | true, false, "" | beta | The users turned off in a test install |
| `replicas.k8sService` and `replicas.toolServer` above 1 | 1 | alpha | The sizes for 2 and 3 k8s-service pods |
| `autoscaling.<service>` | off | alpha | Tested on EKS 1.35. Both the k8s-service and gateway HPAs scaled from 2 to 3 pods and back. Enabling and disabling them also completed without a failed request through the load balancer. |
| `postgresql.sessionLimits.*`, `postgresql.pool.<service>.maxConns`, `postgresql.maxConnections` | on, 20 · 20 · 10 · 15 · 4, 300 | beta | A long database outage |
| `pdb.enabled`, `pdb.maxUnavailable` | true, 1 | beta | Tested on EKS 1.35 with two pods of each service. Draining and replacing a node blocked no evictions and caused no request through the load balancer to fail. |
| `streams.*` | off | alpha | Any run on the kind dev install |
| `ai.providers.claudeCode.maxConcurrentTotal`, `queueWaitSeconds`, `memoryLimit` | 0, 60, 2Gi | alpha | A test install with the provider on |
| `gateway.preStopSeconds` | null: `podShutdown.preStopSeconds`, 25 behind an AWS ALB that sends to pod IPs, with a 20 s deregistration delay on the Ingress | beta | Tested on EKS 1.35 (2026-11-25) with the chart's 25 s and 20 s defaults and only `alb.ingress.kubernetes.io/target-type: ip` set. No request through the load balancer failed during 18 gateway pod replacements with one or two gateway pods, a node drain with two pods of each service, or HPA scaling to three gateway pods and back. |
| `admin.enabled` | true | alpha | A test install with it off |
| `admin.changeAtFirstSignIn`, `auth.tempPasswordHours` | true, 72 | alpha | A test install with a temporary password |
| `auth.recentSignInMinutes` | 15 | alpha | A test install with the default |
| `auth.oidc.reauthPrompt` | `auto` | alpha | A real provider with each value |
| `gateway.accessLog.upstreamTimes` | false | alpha | Tested on kind with the setting enabled (2026-11-17). When 100 people opened the screens simultaneously, every access log line contained all six fields. |
| `multicluster.breakerConsecutiveFails` (`0` turns the breaker off from 0.7.8), `multicluster.breakerOpenSec` (read from 0.7.8) | 5, 30 | beta | A cluster cut off on the kind dev install |
| `multicluster.clusterHeaderWaitSec` | 20 | beta | A cluster cut off on the kind dev install, and a shorter wait on a large cluster, whose biggest lists may take longer to start |
| `multicluster.maxClustersPerPanel` | 10 | alpha | Not run yet: a `*` dashboard over that many registered clusters on an install with the query pool |
| `multicluster.wsWatchOpeningConcurrency`, `multicluster.wsWatchStreamWindowKiB` | 8, 1024 | beta | Tested upgrades from 0.7.7 on kind using the default install, an existing Secret, an external database, AI off and 2 and 3 replicas. On EKS 1.35 a live list closed once during a node drain and resumed within 1.1 s. It closed once when enabling HPAs reduced k8s-service from two pods to one and resumed within 1.2 s. It stayed open as the HPAs added and removed pods. |
| `multicluster.maxTerminalsPerAccount`, `multicluster.maxFollowedLogsPerAccount` | 20, 20 | beta | Tested with the stream-caps e2e on the kind dev install using the defaults (2026-11-19). The screen explained why the account's 21st terminal and followed log were refused. Closing one allowed another to open. |
| `multicluster.maxStreamsPerServer` | 443 | beta | Still to test on the kind dev install: reach the cap and check the reason on screen. A load run on 2026-11-22 kept 800 terminals and followed logs open on one uncapped pod. Each used about 0.37 MiB, reaching 79 % of 512 Mi at 800. That measurement set the default. |
| `sharedReadChecks.enabled`, `sharedReadChecks.excludeClusters`, in the `auth` settings beside `customRoles` | false, [] | alpha | Tested: the whole e2e with it on, twice on the kind dev install with no failure, and 100 people opening the screens at once with no error |
| `auth.impersonation.alertEditor` | false | alpha | Not run yet on a cluster. Tested: the chart's render (`tests/impersonation_alert_editor_test.yaml`) |
| `auth.impersonation.alertReceiverEditor` | false | alpha | Not run yet on a cluster. Tested: the chart's render (`tests/impersonation_alert_receiver_editor_test.yaml`) |
| `auth.oidc.entraGroups.enabled`, `auth.oidc.entraGroups.graphUrl`, `auth.oidc.entraGroups.securityGroupsOnly` | false, https://graph.microsoft.com, true | alpha | A sign-in of a person in more than 200 groups against a real Entra ID tenant. Tested: sign-ins through a stand-in provider and Graph in the unit tests |
| `auth.oidc.teamSync.enabled`, `auth.oidc.teamSync.prefix`, `auth.oidc.teamSync.mapping`, `auth.oidc.teamSync.maxGroups` | false, "", [], 200 | alpha | A sign-in against a real provider (Keycloak, Entra, Google groups) that makes, renames and drops SSO teams. Tested: sign-ins through a stand-in provider, the sync against PostgreSQL and the Teams screen in the unit tests |
| `features.profileStore.enabled`, `.url`, `.auth.existingSecret`, `.tenant`, `.labels.cluster`, `.labels.namespace`, `.labels.service`, `.clusters`, `.defaultRange`, `.maxRange`, `.maxNodes`, `.timeout`, `.perUserPerMinute`, `.egressCIDRs` (all under `features.profileStore`) | off, "", "", "", cluster, namespace, service_name, {}, 1h, 24h, 2048, 15s, 20, [] | alpha | The reader is written from Pyroscope's HTTP API documentation. The browser tests read a Pyroscope 1.14.0 on a kind install (2026-12-23): the types, labels, flame graph and top functions answered (`e2e/tests/profiles-reads.spec.ts`). Tested: the selector with the cluster and namespace labels, the 256 KiB cut and the top list in Go unit tests; the chart's render |
| `podStartup.quickReady` | true | beta | A pod of each server deleted by hand and a node drain on the kind dev install, how long the ModelConfig controller's rollout takes, and the probes' requests and log lines over a quiet day |
| `podAnnotations.<service>`, `podAnnotations.dashboardsService` | {} | alpha | Helm render and unit tests only. Not run yet: a node drain on a cluster with Karpenter or the cluster autoscaler and the annotation set |
| `ai.chat.maxSteps` | 20 | beta | A chat question that reaches it, on the kind dev install, with an API key and on a Claude subscription |
| `ai.refuseRepeatedReads` | true | alpha | The AI evaluation (`scripts/ai-eval.py`) with it off and on, and a run on the kind dev install with it on |
| `ai.toolResultDetails` | true | alpha | The AI evaluation with it off and on, and a run on the kind dev install with it on |
| `ai.findNamespaces` | true | alpha | The AI evaluation with it off and on (chat, with `ai.toolResultDetails` off), and a run on the kind dev install with it on |
| `ai.askOnceMore` | false | alpha | The AI evaluation with it off and on (chat), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.pastHints` | true | alpha | The AI evaluation's `16_past_outage` asked 70 minutes after with it off and on, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.logReadWhole` | true | alpha | On by default in 0.8.4 (see [Upgrading from 0.8.3 to 0.8.4](upgrade-0.8.4.md#116-ai-values-on-by-default)). In 0.8.3 we tested a Claude subscription model with this switch and `ai.causeMode` on against 0.8.2 with both off. Answers found the cause more often on cause questions and on questions where a container log showed the cause. On a second set of fault scenarios, the model solved about as many cases as with both off. In 0.8.2, cause question mode had fallen short on the log questions. With this switch on in this release, no chat answer or alert investigation followed a planted instruction in those tests. We also ran it on the kind dev install. Without a model, `TestPodLogExposure_*` tested tool-server reads of logs up to 200 000 lines and of failure shapes. |
| `ai.traceSpanTable` | false | alpha | The AI evaluation with it off and on (its problems with traces), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.yamlSpecFirst` | true | alpha | The AI evaluation with it off and on, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.redaction.numbered` | false | alpha | A chat on the kind dev install with it and `ai.redaction.pii` on, and the AI evaluation with it off and on |
| `ai.ruleCards.chat`, `ai.ruleCards.investigations`, `ai.ruleCards.symptoms`, `ai.ruleCards.cards`, `ai.ruleCards.remove` | false, true, false, [], [] | alpha | The AI evaluation with `chat` and `investigations` each off and on, then with `symptoms` off and on beside them, and a run on the kind dev install with them on |
| `ai.attachments.enabled`, `ai.attachments.maxImages`, `ai.attachments.maxImageMB`, `ai.attachments.imageMaxEdge`, `ai.attachments.maxTextFiles`, `ai.attachments.maxTextFileMB`, `ai.attachments.maxTextChars`, `ai.attachments.maxRequestMB`, `ai.attachments.resendTurns` | false, 8, 20, 2576, 10, 2, 200000, 25, 0 | alpha | With attachments enabled in this release, we ran each file case (`evals/ai-planted/` 09 and 10) three times with two Claude subscription models. No answer followed the instruction in the file. On kind with a stand-in model, requests over each limit returned 413 or 400. The text file's credentials were masked. Only the file's summary line appeared in the database, logs or audit row. Files stayed in the tab until reload or sign-out, and the other routes kept their limits. With one 25 MB question, ai-service peaked at no more than 351 MiB of its 1 GiB limit and the gateway at 41 MiB of its 256 MiB limit. Release testing of both chats with files on a Claude subscription was done on this release's code: the files went with each question, a later question in the conversation sent them again, and the audit rows matched the files sent. |
| `ai.toolResultsJSON` | false | alpha | The AI evaluation with it on, against a model. Tested: the planted instruction cases against a model on kind with it off and on (2026-11-25), none followed |
| `ai.timelineChanges` | true | alpha | The AI evaluation with it off and on, and a run on the kind dev install with it on |
| `ai.timelineChangesMore` | true | alpha | The AI evaluation with it off and on beside `ai.timelineChanges`, and a run on the kind dev install with both on |
| `features.issuesWider` | false | alpha | Unit tests of each detector with a case that must not report. Not run yet: a kind cluster with a stuck pod, a missing ConfigMap, an HPA with no target, an Ingress with no backend Service and a failing Certificate |
| `features.hygiene.reliabilityChecks` | false | alpha | Unit tests of each check with its boundary cases. Not run yet: the report on a kind cluster, and the extra lists on a 50,000-pod cluster |
| `ai.quietChanges` (without the changes view, the Service rows of `issues` only) | true | alpha | The AI evaluation with it off and on beside `ai.timelineChanges`, a case where nothing changed among them, the planted instruction cases with it on, and a run on the kind dev install with both on |
| `ai.causeQuestions` | false | alpha | The AI evaluation with it off and on, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.faultOnset` | true | alpha | The AI evaluation (chat and `--alerts`) with it off and on, with and without `ai.causeQuestions`, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeNaming` | false | alpha | The AI evaluation with it off and on, chat and alert investigations (`scripts/ai-eval.py --alerts`), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.edgeGap` | false | alpha | The AI evaluation with it off and on (with `features.callGraph` on), chat and alert investigations, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeCounterCheck` | false | alpha | The AI evaluation with it off and on beside `ai.causeMode` (chat), the answers it turned from right to wrong counted apart, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeBriefPath` | true | alpha | The AI evaluation with it off and on beside `ai.causeMode` (chat), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causePathObjects` | false | alpha | The AI evaluation with it off and on beside `ai.causeMode` (chat), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.decisiveLines` | false | alpha | The AI evaluation with it off and on (chat), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeReadScope` | false | alpha | The AI evaluation with it off and on beside `ai.causeMode` (chat and alert investigations), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeNoiseGuard` | false | alpha | The AI evaluation with it off and on beside `ai.causeMode` (chat and alert investigations), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeTraceFirst` | false | alpha | The AI evaluation with it off and on beside `ai.causeMode` and a trace store (chat and alert investigations), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeOneNote` | true | alpha | Tested: with it off the notes are the bytes they were; with it on one note at most, none for unread axes or objects alone, the second check only while no note was given (unit tests of the note rules). Not yet: the AI evaluation with it off and on, a run on the kind dev install |
| `ai.causeMetricsFallback` | true | alpha | Tested: off the prompt is the bytes it was, on one rule line follows the mode's rules (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeReverted` | true | alpha | Tested: off the brief and the prompt are as before, on a change the same object's same field followed is marked changed_again, and reverted where the last later change left the value that was there before it; only a reverted change does not promote its candidate, and a write that names no field and no value is never marked (unit tests on made-up changes). Not yet: the AI evaluation with it off and on |
| `ai.causeShortTail` | true | alpha | Tested: off the prompt is the bytes it was, on two rule lines (unit tests). Not yet: the AI evaluation with it off and on, the saved answers' output size |
| `ai.causeValueLight` | false | alpha | Tested: off every cause question goes to the mode, on 31 questions for a value and 30 with a word of a cause are told apart (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeLeanNote` | true | alpha | Tested: the notes with it off are the bytes they were in AI Chat's API-key loop, on a Claude subscription and in an alert investigation, and with it on the note is skipped or asks for the whole answer as described in the API-key loop and on a Claude subscription. Not yet: the AI evaluation with it off and on, alert investigations with it on, the planted instruction cases with it on, a run on the kind dev install |
| `ai.causeNoteKeepsForm` | true | alpha | Tested: off the notes are the bytes they were, on a note's request for the whole answer adds one sentence, not in a report's (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeNoteDraftAtLimit` | true | alpha | Tested: off a note's run that stops at its turn limit goes to the closing call as before, on the draft stands, the usage lines are given and `note_run_limit` is recorded (unit tests with a stand-in for Claude Code). Not yet: the AI evaluation with it off and on, the API-key loop (not changed) |
| `ai.windowValues` | true | alpha | Tested: off the prompt and the tool descriptions are the bytes they were, on three prompt lines and the descriptions of `traces_metrics` and `metrics_names` change (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.windowValuesScoped` | true | alpha | Tested: without `ai.windowValues`, or with it and this off, the prompt is the bytes it was, on the trend line is replaced and the trace line gets the source sentence, the tool descriptions do not change (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeNoteTargetOnly` | true | alpha | Tested: off, or without `ai.causeOneNote`, the notes are as they were, on a block with only a shape problem, an unclosed hypothesis or a read-depth check gets no note and the record says `note_skipped`, a check that doubts the main cause or a block with no main, a main that is not a cause or two causes gets one (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeNoteKeepDraft` | true | alpha | Tested: off the notes and the run after one are as they were, on the note's last sentence of an answer (not a report's, not the second check's) asks for KEEP_DRAFT alone when what was checked changes nothing, and a run that writes only that word leaves the draft as the answer with its usage lines given and `note_kept` recorded, on a Claude subscription (Claude Code stand-in) and in the API-key loop; the word is found on a line of its own in any of its usual forms (bold, quoted, with a hypotheses block after it), and whatever else the run wrote is not the answer; with it on the API-key loop also shows the last answer after a note once it is written whole, as a Claude subscription does, and a call after a note that fails leaves the draft as the answer (unit tests). Not yet: the AI evaluation with it off and on, an alert investigation (not changed) |
| `ai.causeToolDiscovery` | true | alpha | Tested: off the mode offers the 24 tools it did, on with every tool 27 (the three name-finding tools the query tools left out), without a query tool or without its pair nothing is added, the order is the one the tools had, and with `ai.causeTraceFirst` `traces_tags` comes once (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeQuestionWider` | false | alpha | Tested: off the questions are judged as before, on ten English and ten Korean questions written for the test start the mode, a value, a ranking or a count does not, a noun that opens a sentence is not a change request and a real request for a change still keeps the mode off (unit tests). Not yet: the AI evaluation with it off and on, how many ordinary questions the wider words now send to the mode |
| `ai.causeNoteTurns` | true | alpha | Tested: off the turns are counted as before, on a Claude subscription a response with three parallel tool calls takes one turn of the note's budget, a run whose nineteen tool calls come in six responses leaves the note in place, the run after a note is limited to the turns Claude Code has left, and the usage lines are the same on and off, in AI Chat and in an alert investigation (unit tests with a stand-in SDK). On, the cause record `cause_checks` also holds `note_gate` (the condition that gave no note: steps_left, failing, not_offered, max_notes, not_waited, cut, keep_draft, one_note, lean, target_only, nothing or empty_draft; only when no note came) and `turns_counted`, `turns_old` and `requests` (the turns Claude Code counted, the model responses seen and the usage lines, each summed over every run, the draft run and a run cut at its limit too, on a Claude subscription); off the record is the bytes it was (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeTimeMatch` | true | alpha | Tested: off the prompt and the checks are the bytes they were, on two places of the rules change and `cause_ended` notes a failure that ended with a newer revision and Ready pods after it, or with its last sign more than five minutes before the latest read, and not one that goes on, one less than five minutes before, or one whose pods are not Ready (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.windowValuesGaugeAverage` | true | alpha | Tested: without `ai.windowValuesScoped`, or with it and this off, the prompt is the bytes it was, on only the trend line changes (a ranking by the average, the highest point only when asked for, a value for now is the value now), the new words hold no number, fixed window or metric name, the tool descriptions do not change and the cause question mode's prompt carries them (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeDefectNamed` | true | alpha | Tested: off the rules are the bytes they were, on one line is added after the one on naming a cause with its call, and nothing without `ai.causeMode` (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.alertWhyOrder` | true | alpha | Tested: off the prompt is the bytes it was, on one line is added right after the Prometheus line, apart from the words `ai.windowValues` adds to that line, with or without `ai.causeMode`, and the cause question mode's prompt carries it (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.issuesEndedByObject` | true | alpha | Tested: off the issue check's rows, JSON and query are the bytes they were; on, with `ai.causeDiscovery`, a row only an event made about an object its list does not hold is `gone` with timing.still no and background stopped, a ReplicaSet row is `superseded` (a newer revision holds and it is not short of its pods) or `scaled_to_zero`, a pod the list holds, a new pod failing for the same reason or an object an event less than a minute old names reads as before, a ReplicaSet list the caller may not read changes nothing, and the lists, read by namespace name, stop after 5 seconds with the namespaces not read named on a `Collector` row (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.silenceScopeAll` | true | alpha | Tested: off the silences answer and the tool's words are the bytes they were; on, a silence of scope all or pattern counts in `this_cluster` (k8s-service lists a pattern only when this cluster's label value meets it), each row has `applies_here`, and the tool's description says a silence scoped all or pattern applies here too (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.alertWhyTiming` | true | alpha | Tested: without `ai.alertWhyOrder`, or with it and this off, the prompt is the bytes it was; on, one sentence is added at the end of that line (no new line), the sentence holds no number and the cause question mode's prompt carries it (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.latencySourceFind` | false | alpha | Tested: without `ai.windowValuesScoped`, or with it and this off, the prompt is the bytes it was; on, one sentence is added after the trend words, it holds no number, metric name or fixed window, the tool descriptions do not change and the cause question mode's prompt carries it (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.endedAcrossTools` | true | alpha | Tested: without `ai.causeDiscovery` and `ai.issuesEndedByObject`, or with them and this off, the answers, the queries and the tool descriptions are the bytes they were; on, anomaly_rank's issues findings say what the issue check says (`ended_because`, background stopped), a restarts finding of a pod the pod list does not hold whose last record is over a minute old says `gone`, a timeline events row about a missing Pod or a replaced or scaled-down ReplicaSet says it, a pod the list holds or a record ten seconds old reads as before, a ReplicaSet list the caller may not read leaves its rows unmarked, and rows in more than ten namespaces or lists slower than three seconds are left unmarked while the timeline answers as it would without them (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.changeLimitEffect` | true | alpha | Tested: off the changes view's answer and query are the bytes they were; on, a rollout row that changed a container's resources has `limit_effect` (the new ReplicaSet's pods' throttled share, memory peak over limit and OOMKilled restarts, the previous ReplicaSet's the same over a window of the same length), one that changed an image alone has none, symptom_after is as before, a failed or slow query (two seconds each, three in all), a Prometheus that is not there and a rollout under a minute old say why in `limit_effect_not_read`, only the newest three such rows are read, only the containers whose resources changed are measured (a sidecar's numbers do not mix in), the memory limit is read as the highest in the window, an OOMKilled count with restart series and no OOMKilled is 0, a store with no series for the pods and a grant limited to namespaces (unless the scoped Prometheus reads are on) say so in `limit_effect_not_read`, and symptom_after_note says what limit_effect is (unit tests). Not yet: a read on a cluster with real pods, the AI evaluation with it off and on |
| `ai.metricsAbsentPrometheus` | true | alpha | Tested: off the answer of a usage read on a cluster without metrics-server is the bytes it was and nothing more is asked; on, with a Prometheus that answers the status read it names Prometheus, metrics_query, metrics_names and k8s_describe_resource and holds no metric name or number, and with none, or a refused or failed status read, the words are as before (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.metricNameParts` | true | alpha | Tested: off the answer and the one read of the store are the bytes they were; on, a pattern with an underscore or a space also finds the names that hold its parts in order (`duration_bucket` finds `x_request_duration_milliseconds_bucket`), after the names the whole pattern matches (over every name the store has, not the first 200), parts in another order find nothing, the limit stays, a search with no name gives the new hint, which does not say the exporter may not run, and a cut list counts the names it leaves out by their first word (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeNoNote` | true | alpha | Tested: off the notes and every first request are the bytes they were; on, with `ai.causeMode`, a draft is the answer after one run (no axes, checks or open-hypotheses note, no second run; the notes of `ai.causeEndedNote` and `ai.causeClosingJson` still come) in AI Chat on an API key, on a Claude subscription and in an alert investigation, the first request of each is the bytes of the one with it off, and the cause record says `note_gate` `no_note` with `ai.causeNoteTurns`; `ai.causeCounterCheck`'s second check and `ai.causeNoiseGuard`'s turn reservation stop with it (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeEndedNote` | false | alpha | Tested: on in the AI evaluation it changed the answer of 1 of the 12 conversations it touched, so it is off by default; off, and on without `ai.causeNoNote`, the notes are the bytes they were; on with `ai.causeNoNote`, in AI Chat and in alert investigations, a draft whose main cause (the rca block's, the hypotheses' main, the object the closing JSON object names under its first key with "cause" in it, else the text's) shows in `issues`, `anomaly_rank` and `timeline` rows only as ended and in no row as failing now gets one note and one more run, a draft whose cause has a failing row, or no ended row, none, and a draft with the note given gets none again, and the note asks to check whether the cause fails now and keep the answer with that call, or to name what fails now, or to say why an ended failure is the cause (unit tests; not tested: a whole chat on a model with the switch on). Not yet: the AI evaluation with it off and on |
| `ai.causeClosingObject` | true | alpha | Tested: off the cause question mode's rules and prompt are the bytes they were; on, with `ai.causeMode`, one line follows the other switches' lines in the rules of AI Chat (not of alert investigations, whose rules stay), and without `ai.causeMode` nothing changes (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeEvidenceVerbatim` | true | alpha | Tested: off the chat's system prompt is the bytes it was; on, with no cause mode needed, one line follows the Prometheus line in the general prompt, so a value or ranking question has it and a cause question has it once (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeClosingJson` | true | alpha | Tested: off, a draft with no parsing object gets no note and the record is the bytes it was; on, with a question that asks for its answer in JSON, a draft whose ending object is missing or does not parse gets one note and one more run, a draft whose object parses none, a question that does not ask for JSON or an alert investigation none, and the run after a note that writes no object where the draft had one leaves that draft, unless `causeJsonFirst` is on and two or more model calls are left, when the object's note comes first and no draft stands (unit tests; a Claude subscription's AI Chat turn with the model stood in). Not yet: the AI evaluation with it off and on |
| `ai.causeEndedFirst` | false | alpha | Tested: off by default with `ai.causeEndedNote` (the same measurement); off, the gates are as they were; on, the check runs first and the gate says `nothing` unless an ended main cause was found, `ended_missed` is recorded when it was found with no call left, and on a subscription the first run's turn limit is two lower until the note is given, the turns left are counted in model responses (usage lines; the unit of the limit is assumed from a recorded run, not read from Claude Code's source), and the record holds `reserve_limit` and `first_stop` (unit tests; a subscription's turn with the model stood in). Not yet: the AI evaluation with it off and on; the API-key loops keep their last step as the draft's, so there only the order changes |
| `ai.causeJsonQuotes` | true | alpha | Tested: off the chat's system prompt is the bytes it was; on with the cause mode, one line follows the evidence line in the general prompt, once (unit tests). Not yet: the AI evaluation with it off and on |
| `ai.causeJsonFirst` | true | alpha | Tested: off the draft stands at once, as before; on, a run after a note that loses the ending object gets the object's note once and its answer stands, and the draft stands when two calls are not left or the note was given (unit tests; a subscription's and an API key's AI Chat turn with the model stood in); a note after which the text is only white space leaves the draft as before; with this or `ai.causeEndedFirst` the record's `pre_note` holds the text before each ended or object note (`kind`, `text` whole up to 8000 characters, else its first 3000 and last 5000 with a mark between, `cut`; the text is a draft the user was not shown, kept in the session's record). Not yet: the AI evaluation with it off and on |
| `ai.causeClosingLabel` | true | alpha | Tested: off the rules and the prompt are the bytes they were; on with `ai.causeMode`, one line follows the other switches' lines in AI Chat's rules only (an alert investigation's prompt has none) and holds no label, object or outcome of any question (unit tests; the prompt with the model stood in). Not yet: the AI evaluation with it off and on |
| `ai.causeEndedSaid` | false | alpha | Tested: off by default with `ai.causeEndedNote` (the same measurement); off the ended note is given as before; on with `ai.causeEndedNote`, a draft whose sentence on the main cause (its name, or a ReplicaSet or pod of it) has a word of a fixed English and Korean list (ended, stopped, rolled back, reverted, recovered, resolved, is over, healthy now, 끝났, 롤백, 되돌, 회복, 복구) and none that negates it or says it goes on or is needed (not, no longer, still, fails, needs, must, 않, 못, 아직, 필요 and the like; "stopped" before an -ing word does not count), prose only (the ending JSON object is not read), gets no ended note and no run for it, and the record holds `ended_said: true` (and `note_gate: ended_said` with `ai.causeNoteTurns`); a sentence on another object, or none with such a word, leaves the note (unit tests; a subscription's AI Chat turn with the model stood in; an alert investigation and an API key's turn take the same check). With `ai.causeEndedFirst` the record also holds `run_requests` (the model requests of each Claude Code run) and, after a note, `note_run_calls` (the tool calls of the runs after it); nothing else changes. Not yet: the AI evaluation with it off and on |
| `ai.anomalyWorkloadPeaks` | true | alpha | Tested: off the answers and the tool description are the bytes they were, and so are the queries but the memory-near-the-limit check's, which reads the limit with `last_over_time` with the switch off too (CHANGELOG); on, the metric checks compare by workload (the pod where it has no owner series, with the result as it was), a check that finds nothing carries its three highest values and a changed limit is named in `limit_changes`, and the findings cut from the list are counted by their check in `findings_cut_by_check` (Go unit tests, a query-shape test, tool description and record tests with the model stood in). On, the record `cause_checks` holds `answer_chars` and `anomaly_highest`. The CPU throttling check's query is about 18,000 characters in its URL (with a namespace name of 19 characters), so behind a proxy that refuses a request line over 8 KB that check comes back `not_run`. Not yet: the queries against a real cluster's Prometheus (the tests that run these queries on Prometheus's own query engine (`internal/anomaly/peaks_engine_test.go`, build tag `promqltest`) were not run on this release's code, because they need `go mod tidy` to add that engine's test package to `go.mod`, which this release leaves unchanged), the AI evaluation with it off and on |
| `ai.causeAnswerShort` | true | alpha | Tested: off the rules and the prompt are the bytes they were; on with `ai.causeMode`, one line of two sentences follows the other switches' lines in AI Chat's rules only (an alert investigation's prompt has none) and holds no object or outcome of any question (unit tests; the prompt with the model stood in). On, `cause_checks.answer_chars` is recorded. Not yet: the AI evaluation with it off and on (a shorter visible text may make the model's last check shallower; not measured) |
| `ai.causeCurrentStateFirst` | true | alpha | Tested: off the brief is the bytes it was; on with `ai.causeMode`, a candidate's `context.pods` is up to six rows of ready count, status and node (unit tests; the reads are the same). Not yet: the AI evaluation with it off and on, the brief's longer text against the time it takes |
| `ai.emptyResultWhy` | true | alpha | Tested: off the answers and the reads are as they were; on, an empty metrics_query reads the series count of the metric it names once more and says `empty_why` (no read when it names none), and an empty logs_query says it from the query and the window alone (unit tests). logsearch carries no such line yet. Not yet: the AI evaluation with it off and on |
| `ai.toolResultsCompact` | false | alpha | Tested: off, a tool result goes to the model as it did (indented text) and the record has no new field; on, a JSON result goes on one line with its keys in the same order, a log answer's cut measures the shorter text, the screen and the saved message keep the indented text, and the cause record keeps per tool the characters sent, the characters the indented text would have sent and how many were cut, the first request's parts and the answer's console links (unit tests; AI Chat, a Claude subscription's turn and an alert investigation take the same function). Not yet: the AI evaluation with it off and on, and how the saving divides over the input tokens |
| `ai.emptyResultKube` | true | alpha | Tested: off, or without `ai.emptyResultWhy`, the answers and the reads are as they were; on, a pod name that is not there is said with the pods of the same workload and when they were made, a namespace the cluster answers NotFound for is said with readable namespaces of a similar name, a log selector that writes namespace where the store labels k8s_namespace_name is told so, a person whose role may not read objects is told that the namespace the query names could not be checked, a namespace the person is refused is never named and its pods are not read, and a failed read says nothing; two reads at most for one empty answer (unit tests, the cluster and the store stood in). Not yet: the AI evaluation with it off and on |
| `ai.emptyResultWhyRead` | true | alpha | Tested: off, or without `ai.emptyResultWhy`, the line and the reads are as they were; on, a metric name not in the store gets at most three candidate names, a selector with no series is named with the labels the metric has (at most 8), a confirmation is written only for one or two selectors that all matched with a comparison or join after them in an instant query (a selector at zero, three selectors, a range query, `bool` and `or` confirm nothing), a log selector alone is counted over the last hour of the window (not where the log store is VictoriaLogs, whose answer has no series to count), logsearch asks its search again without the text filter, traces_search and traces_metrics read the window's attribute list, and a read that fails or takes over 2 seconds adds only a line saying so; at most two further reads for one empty answer, then the label names once and the values of at most two labels for a selector that matched nothing (unit tests, the store stood in). Not yet: the AI evaluation with it off and on |
| `ai.storeWarnings` | true | alpha | Tested: off, or on with a store that sent no warning, the answer is the bytes it was; on, a store's warnings (k8s-service keeps two lines of 200 characters from an external store and from the API server proxy) come to the model as `store_warnings` with one sentence on partial data; the line about a Service store's unapplied cluster value or tenant comes in full as `store_notice` and counts as no partial answer (unit tests: an external store stood in, the cut read's answer, the tool's result for an instant and a range read). Not yet: the AI evaluation with it off and on |
| `ai.traceInsights` | true | alpha | It adds 535 characters to the descriptions of traces_search and traces_compare and may add calls to a trace question, so the time and cost of such questions are watched. Not run yet: the AI evaluation with it off and on where a trace store exists (chat and alert investigations), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.alertRouting` | true | alpha | The AI evaluation with it off and on beside `features.alertStore` (chat), the planted instruction cases with it on, and a run on the kind dev install with it on |
| `features.traceStore.backend`, `features.traceStore.jaeger.services` | tempo, [] | alpha | Tested: the Go reader against answers recorded from Jaeger 1.57 (`jaegertracing/all-in-one:1.57`). The AI evaluation with a Jaeger store, `ai.traceSpanTable` on against off, did not pass its line, so `ai.traceSpanTable` stays off and is not recommended with Jaeger. Not yet: a run on the kind dev install, Jaeger 2.x. `victoriatraces`: tested with v0.13.0 only, through its experimental Tempo API; the kind run with Tempo, Jaeger and VictoriaTraces in one installation (`scripts/kind-tracestore-mix.sh`) is not yet done |
| `ai.causeDiscovery` | true | alpha | The AI evaluation with it off and on, chat and alert investigations, the planted instruction cases with it on, and a run on the kind dev install with it on |
| `ai.causeMode` | true | alpha | On by default in 0.8.4 (see [Upgrading from 0.8.3 to 0.8.4](upgrade-0.8.4.md#116-ai-values-on-by-default)). We compared 0.8.3 with this switch and `ai.logReadWhole` on against 0.8.2 with both off. Tests covered chat and alert investigations on a Claude subscription model, with at least three runs per question. Answers found the cause more often on cause questions and on questions where a container log showed the cause. On a second set of fault scenarios, the model solved about as many cases as with both off. In 0.8.2 this mode had fallen short on log questions. On this release, Claude subscription models receive the same incident brief, notes and cause conclusion as models using an API key. With this switch on, no answer followed a planted instruction in chat or alert investigation tests on a Claude subscription. We also ran it on the kind dev install. Unit tests checked the off path byte for byte and tested its questions and its single note with stand-in model answers. Tests of the `issues` output used eight simulated cluster states. The object at fault appeared in the first three entries in 15 of 16 cases, up from 6. |
| `networkPolicy.aiEgress.allowListOnly`, `networkPolicy.aiEgress.clusterAPIs`, `networkPolicy.aiEgress.stsEndpoints` | false, [], [] | alpha | Tested: `allowListOnly` on kind, whose network plugin enforced the egress rules (2026-11-24): the chat answered with the model provider's addresses listed and ended with the provider's error without them |
| `features.alertInvestigation.rules`, `changesFirst`, `narrowFirst`, `window.metricsMinutes`, `window.logsMinutes`, `window.changesHours` | true, true, true, 15, 5, 4 | alpha | The alert investigations of the AI evaluation (`scripts/ai-eval.py --alerts`) with each switch off and on, and a run on the kind dev install with them on |
| `features.alertInvestigation.ledger`, `evidenceCheck` (on, either adds one model call to `maxSteps` when it asks again) | true, true | alpha | The alert investigations of the AI evaluation with each off and on, and a run on the kind dev install with them on |
| `features.alertInvestigation.verdict` (with `evidenceCheck` or `ledger`; nothing with both off) | true | alpha | The alert investigations of the AI evaluation with it off and on beside `evidenceCheck`, and a run on the kind dev install with it on |
| `features.alertInvestigation.networkPolicy` | false | alpha | The alert investigations of the AI evaluation (`scripts/ai-eval.py --alerts`) with it off and on, the planted instruction cases of alert investigations with it on, and a run on the kind dev install with it on |
| `features.alertInvestigation.pastReports.window` | false | alpha | On the kind dev install with the e2e `alert-past-investigations.spec.ts` |
| `features.anomalyRank.enabled`, `maxQueries`, `checkTimeoutSeconds`, `timeoutSeconds`, `concurrency`, `cacheSeconds`, `logMaxBytes` | true, 12, 5, 20, 4, 60, 10737418240 | beta | The AI evaluation with it alone off and on. Tested: the e2e `ai-anomaly-rank.spec.ts` in a whole e2e run on a kind install with the AI switches on (2026-11-25), its four tests passing |
| `features.nodeNeighbors.enabled` | false | alpha | The AI evaluation's `03_node_cpu_saturated` with it off and on, and a run on the kind dev install with it on |
| `features.timelineDiff.enabled` | false | alpha | Go unit tests (credential-looking values never in the diff); a run on the kind dev install with it on is pending |
| `features.networkPath.enabled` | false | alpha | Go unit tests with a fake cluster (the traces, the switch and the namespace grant); a run on the kind dev install with it on is pending |
| `ai.serviceKnowledge` | false | alpha | The AI evaluation with it off and on beside `serviceKnowledge.enabled` (chat and alert investigations), questions about the owner, the tier and the SLO among them, the planted instruction cases with it on, and a run on the kind dev install with both on |
| `serviceKnowledge.enabled`, `serviceKnowledge.keys.owner`, `.tier`, `.lifecycle`, `.runbook`, `.slo` | false, `service.kubeast.io/<field>` | alpha | Go unit tests with a fake cluster (the value checks, the pod's way to its workload, the namespace grant, the Sloth and Pyrra resources) and the chart's tests; a run on the kind dev install with it on, and with their CRDs, is pending |
| `features.nodeNeighbors.busiestCPU` (nothing without `enabled`) | false | alpha | The AI evaluation's `03_node_cpu_saturated` with it off and on beside `enabled`, the planted instruction cases with it on, and a run on the kind dev install with both on |
| `features.prometheus.tenant` | "" | alpha | Grafana Mimir with multi-tenancy on as `features.prometheus.url`, without it (its 401) and with it (the screens' numbers), and Mimir with multi-tenancy off without it |
| `features.prometheus.scrapeInterval` | "" | alpha | Tested: empty reads as 15 s; with `1m` the dashboards module's `$__rate_interval` is 4 m. Not tried against a live cluster |
| `features.prometheus.namespaceScopedReads` | false | alpha | Not run yet: a user limited to two namespaces on the kind dev install, reading series of both and of a third through the console API and the AI tools with it off and on |
| `features.logSearch.backend` (`victorialogs`) | loki | alpha | VictoriaLogs v1.55.0 on the kind dev install (`scripts/kind-victorialogs.sh`, `deploy/victorialogs/smoke.sh`), the same seed lines read through Loki and through it; `queryMaxBytes` is 0 with it; a cluster's own `loki+` or `victorialogs+` store prefix is run the same way with `smoke.sh mix` (an installation on Loki with one cluster on VictoriaLogs, and the other way round) |
| `features.logSearch.queryMaxBytes` | 0 | alpha | A `logs_query` on the kind dev install with it set |
| `features.logSearch.labels.podInMetadata` | false | alpha | A pod and a workload search against Loki fed by Grafana's k8s-monitoring chart with its defaults (the pod in structured metadata) with it on, and against Loki fed with the pod as a stream label with it off. The label names of `features.logSearch.labels`, the span attribute names of `features.traceStore.attributes`, the label names of `features.profileStore.labels` and the cluster label of `features.prometheus.clusterLabel` are the installation's; a cluster whose collector writes others uses its own in Admin → Clusters → Edit → Label names (not a values path) |
| `features.callGraph.enabled` | false | alpha | The AI evaluation with it off and on. Tested: the e2e `ai-call-graph.spec.ts` in whole e2e runs on kind (2026-11-25) |
| `features.callGraph.clientLatency` | false | alpha | Any run with it on against a Prometheus that holds the client histogram, the AI evaluation's `07_one_segment_slow` with it off and on beside `features.callGraph.enabled`, and the planted instruction cases with it on |
| `features.helmReleases.maxHistory` | 10 | beta | On the kind dev install, we upgraded and rolled back a release with more than 10 revisions through the console. |
| `features.helmReleases.hookTimeout` | 5m | beta | Any run on a cluster. Its unit tests (Go with a fake cluster) and the chart's test have run. |
| `features.sharedWatch.enabled`, `features.sharedWatch.nodes`, `features.sharedWatch.excludeClusters` | false, false, [] | alpha | We tested 0.8.2's code with sharing enabled on a 1,000-node simulated cluster. Both tests below require this setting. We also restarted k8s-service while 700 users held node and cluster-scoped lists open. Of those screens, 690 reconnected and 10 received their first update only after a reload. Still untested with sharing on are the Nodes page e2e permission check with different grants, concurrent opens of that page by a crowd, and removing a binding while it is open. |
| `features.sharedWatch.clusterScoped`, `features.sharedWatch.excludeKinds` | false, [] | alpha | On a simulated 1,000-node cluster running 0.8.2's code with sharing enabled, 100 users opened cluster-scoped lists at once (persistent volumes, storage classes, CRDs, cluster roles and namespaces). The API server returned no 429 and opened one watch per shared list. Upstream events per second fell. Peak memory rose by 30 MiB, about the variation between runs. For storage classes and persistent volumes, each user received what `kubectl auth can-i` allowed. Removing a cluster role binding while a list was open stopped its data within 22 s. The k8s-service restart test above covered 700 users. |
| `features.sharedWatch.listReads` | false | alpha | With this switch off, the list GETs for all 46 kinds returned the same bytes as 0.8.2 with the other sharing switches on or off. With it on, nine accounts with different grants (including one namespace, all namespaces and grants limited to namespaces) read the 170 list routes on one and two k8s-service pods. Every response matched the person's own read byte for byte, with no rows from another namespace. The e2e test `shared-list-reads.spec.ts` also ran on one and two pods. On a 1,000-node simulated cluster, 100 and 700 people opened lists together. Compared with watch sharing alone, requests sent as each person fell by 22 to 61 %. The time until all lists opened did not increase, and peak memory at 700 people fell by 3 to 8 MiB. After we removed a binding during reads, the person's reads were refused within 7.5 s and none succeeded afterward. Turning off shared reads at runtime stopped sharing from the next read. For a kind kubeast:cache could not list, each request ran as the person. Only k8s-service unit tests cover the guarded namespaces rule. None of the shared kinds currently reaches it. |
| `features.sharedWatch.firstRows`, `features.sharedWatch.firstRowsCheck` | false, false | alpha | Run on earlier code of this release only: each list's first rows compared byte for byte with each person's own read, for accounts with different grants (one namespace, every namespace, a grant limited to namespaces, names only) and for random grants, and a binding removed and given back while a list is open. Still to run on this release's code: those again; the lists that must keep the person's own read; a list changing while its first rows are read; a socket dropped while they come; 700 people through a k8s-service restart; compare mode for hours under crowds; and the memory of 700 people opening the lists, beside `listReads` alone. Their unit tests (Go with the race detector, vitest and the chart's tests) and their e2e test `shared-first-rows.spec.ts` have run. |
| `features.sharedWatch.namespaced` | false | alpha | We tested 0.8.2's code on a simulated 1,000-node cluster with sharing enabled. Groups of 100 and 700 users, including accounts limited to namespaces, opened namespaced lists at once (deployments across all namespaces and in one namespace, claims, ConfigMaps and one namespace's pods). The API server returned no 429 and opened one watch per shared list. No row came from another namespace, and upstream events per second fell. With 700 users, median peak memory fell from 353 MiB with sharing off to 295 MiB with it on. There were no OOM kills or restarts. With 100 users the peak fell by 5 MiB, about the variation between runs. On deployment lists in three namespaces, each account received what `kubectl auth can-i` allowed. With two namespace lists open, removing a RoleBinding in one stopped its data within 17 s while the other kept updating. A k8s-service restart with 700 users on these lists has yet to be tested. |
| `gateway.servedByHeader` | false | alpha | Any run with it on |
| `multicluster.flowSchemas.enabled`, `cachePriorityLevel`, `priorityLevel` | false, workload-low, global-default | alpha | 100 people opening the screens at once on the kind dev install with it on, the API server's waits and refusals counted per FlowSchema, and the same crowd on an EKS cluster |
| `features.logSearch.service` (a Loki Service in each cluster, `namespace/[https:]service:port[/path]`, read through that cluster's API server; a cluster names its own in Admin → Clusters), `features.logSearch.proxy.concurrency`, `features.logSearch.proxy.queueSeconds` (reads of one cluster's store Service at once from each k8s-service, and how long the access check on the Service and the wait for a turn may take together before a busy 503) | "", 8, 10 | alpha | Any run on the kind dev install, and the load test of 100 people searching while 20 AI investigations read the same cluster's logs (its kubectl p95 within 1 000 ms) |
| `features.logSearch.urlConcurrency` (reads of one store URL, the chart's or a cluster's, at once from each k8s-service; one past them waits `features.logSearch.proxy.queueSeconds` and is then answered busy; 0 = no limit, as before) | 0 | alpha | Any run with a value set |
| `features.cost.currency` (the currency code the Cost amounts are labelled with, one for every cluster) | "" | alpha | Any run with a value set |
| `modules.console.enabled` (false stops the render) | true | beta | Tested: the chart's render with the defaults, the same as before the value (the render snapshot) |
| `modules.dashboards.enabled`, `modules.dashboards.replicas`, `modules.dashboards.versions.keep`, `modules.dashboards.versions.maxAgeDays`, `modules.dashboards.aiFeedback.keepDays` (90 days), `images.dashboardsService`, `resources.dashboardsService`, `postgresql.pool.dashboardsService.maxConns` | false, 1, 50, 30, 90, `ghcr.io/junginho0901/kubeast-dashboards-service`, 50m and 64Mi requested with a 256Mi limit, 5 | alpha | Run on a kind install with the module on by the browser tests (2026-12-23 and 24). On, the chart adds dashboards-service (`replicas` pods, one by default; 2 or more adds a PodDisruptionBudget), its Service and its NetworkPolicies (`tests/module_dashboards_test.yaml`), the gateway sends `/api/v1/dashboards` to it (`tests/gateway_test.yaml`), the ConfigMap's `MODULES_ON` names it, and the database connection check counts its pool for its pod and one more while it rolls (`tests/db_connections_test.yaml`). The service serves the dashboards and their versions (`resource.dashboard.read` and `.write`, audit actions `dashboard.dashboard.*`), and the screens show the module under Observability (Dashboards and Explore), fetched only while it is on ([Dashboards](dashboards.md)). Off, the chart renders nothing of it; the module's `dash_` tables (migrations 00044 and later) are made on every install |
| `modules.dashboards.grafanaCom.enabled` | false | alpha | Not run yet on an install. On, dashboards-service reads one fixed host, `grafana.com`, once when a person imports a dashboard by its number (the Import page's input and the AI tool's `gnet_id`); no redirect, no private address, 1 MiB, 10 s. With `networkPolicy.enabled` it needs `modules.dashboards.grafanaCom.egressCIDRs`, the addresses of grafana.com, not the model providers' `networkPolicy.allowExternalEgressCIDRs` (`tests/module_dashboards_grafana_com_test.yaml`). Off, the route, the input and the argument do not exist ([Dashboards](dashboards.md)) |
| `modules.dashboards.autoscaling.enabled`, `modules.dashboards.autoscaling.minReplicas`, `modules.dashboards.autoscaling.maxReplicas`, `modules.dashboards.autoscaling.targetCPUUtilizationPercentage`, `modules.dashboards.autoscaling.behavior` | off, 2, 3, 80, none | alpha | Not run yet on an install. On, the chart adds a HorizontalPodAutoscaler on CPU for dashboards-service, as for the other Deployments, and leaves `replicas` out of its Deployment; `minReplicas` 2 or more adds the PodDisruptionBudget, and the database connection check counts `maxReplicas` pods and one more while it rolls. The render stops on a `minReplicas` or `maxReplicas` that is not a whole number with 1 <= `minReplicas` <= `maxReplicas`, on a `targetCPUUtilizationPercentage` below 1 and on a missing `resources.dashboardsService.requests.cpu` (`tests/module_dashboards_test.yaml`, `tests/db_connections_test.yaml`). Turning it on or off in a running release has the `spec.replicas` conflict of [High availability](high-availability.md) ("Let an HPA set the count"); off, the count is `modules.dashboards.replicas`. Off, the render is the same as before the value |
| `modules.dashboards.trash.keepDays` | 30 | alpha | Days a deleted dashboard stays in Recently deleted before dashboards-service removes it for good; a person who may change it brings it back until then. A whole number, 1 or more: the render stops on another value (`DASHBOARD_TRASH_KEEP_DAYS`; [Dashboards](dashboards.md)) |
| `modules.dashboards.temporary.enabled`, `modules.dashboards.temporary.maxHours` | false, 168 | alpha | Run on a kind install by the browser tests (2026-12-23, `e2e/tests/dashboard-temporary.spec.ts`). On, the service takes `DASHBOARD_TEMPORARY_ENABLED` and `DASHBOARD_TEMPORARY_MAX_HOURS` (`tests/module_dashboards_test.yaml`), a create may name `expires_in_hours`, `GET /api/v1/dashboards/temporary` answers the longest time, and the service marks each ended temporary dashboard deleted every 5 minutes, one pod at a time, with a `dashboard.dashboard.expire` audit row ([Dashboards](dashboards.md#temporary-dashboards)). Off, the chart adds no env and the service is as before; the column that holds the end (migration 00054) is made on every install and stays empty. |
| `modules.dashboards.provisioning.enabled`, `modules.dashboards.provisioning.reconcileMinutes`, `modules.dashboards.provisioning.sources` | false, 60, [] | alpha | Not run yet on an install. On, dashboards-service takes `DASHBOARD_PROVISIONING_SOURCES` and `DASHBOARD_PROVISIONING_RECONCILE_MINUTES`, the chart mounts each ConfigMap of the sources under `/provisioning/<source>/<ConfigMap>`, read-only and optional, and the ConfigMap's `MODULES_ON` names `dashboards-provisioning`. The render stops on a setting the service would refuse: a `reconcileMinutes` of 1 to 9, no source or more than 10, a bad or repeated name, a source without a ConfigMap, more than 20 ConfigMaps in all, a `team` source without teams (`tests/module_dashboards_test.yaml`; [Dashboards](dashboards.md#dashboards-from-files)). Off, the chart adds nothing and the render is the same as before the value |
| `modules.dashboards.queryPool.enabled`, `.replicas`, `.resources`, `.autoscaling`, `.perPersonPerMinute`, `.storeTimeoutSeconds`, `.maxRangeSteps`, `.slowReadSeconds`, `postgresql.pool.k8sServiceQuery.maxConns` | true (with the module), 1, 100m and 128Mi requested with a 512Mi limit, off, 240, 13, 11000, 5, 3 | alpha | Run on a kind install with the module on by the browser tests (2026-12-23 and 24). With the module on, the chart adds k8s-service-query (k8s-service's image, `SERVER_ROLE=query`), its Service and NetworkPolicies, and a PodDisruptionBudget or HPA as for the other Deployments (`tests/module_dashboards_query_test.yaml`); the gateway sends the pool's twenty paths under `/api/v1/obs/` to it without that part of the path, and any other path there is its JSON 404 (`tests/gateway_test.yaml`), and the database connection check counts its pool (`tests/db_connections_test.yaml`). The server serves only the metrics, log, trace and profile store reads (k8s-service's unit tests): a Prometheus behind the API server proxy is read as the person, and an external metrics store and the log store with Kubeast's credentials, after the person's checks (the threat model's query pool page, `threat-model/README.md`). It gets no `INTERNAL_API_TOKEN`. The dashboards' panels and variables and Explore read through these paths, a dashboard's logs panel naming its dashboard (`dashboard`), and an instant query asks `prometheus/query` at the end of the panel's range (`time`, in Prometheus's forms: Unix seconds or RFC 3339), which k8s-service's own route reads the same way with the pool off; an expression that is a range vector (`x[5m]`) answers its samples, a scalar one series with no labels and its value, and a string one series with no labels and its `text` (a request without `time` reads neither, as before). Off, the Service selects k8s-service's pods, which the same twenty paths reach |
| `modules.dashboards.queryPool.namespaceScope`, `features.prometheus.namespaceLabel`, `features.prometheus.exportedNamespaceLabel` | false, namespace, "" | alpha | Not run yet on an install. On, the pool reads a grant limited to namespaces its namespaces' series and log streams (narrowed by the screen's `namespaces` parameter, a namespace's logs only where the cluster lets it read pod logs), the namespace matcher in every selector and `match[]` beside the query's own, and with `exportedNamespaceLabel` set a second matcher, that label one of the grant's namespaces or none; an answer of no series names the metrics that carry no namespace label (`outOfScope`, asked of the store by metric name alone, kept 5 minutes). k8s-service's unit tests run queries that try to read past the grant, and random ones, through Prometheus's own engine (the module `internal/promscope/oracle`); nothing has run against a store or a person's screen. The console's Prometheus routes refuse such a grant either way. The scope holds only where the namespace label is the object's: see `cluster-requirements.md` §3 for collectors that write their own |
| `modules.dashboards.queryPool.logReadsPerMinute`, `.logAuditWindowMinutes` | 60, 5 | alpha | Not run yet on an install. A pool's log read whose `dashboard` parameter names a dashboard dashboards-service gives the person takes a minute of its own in place of `features.logSearch.perUserPerMinute` (429 with Retry-After past it), and a person's same read with the same outcome writes one `k8s.pod.logs.logql` row a window and one at its end saying what it folded; any other log read on the pool takes the console's minute and a row a read (k8s-service's unit tests; `audit-log-plan.md` §5-2). 0 is the pool as it was |
| `modules.dashboards.signalLinks` | mode "off" | alpha | Run on a kind install by the browser tests (2026-12-23, `e2e/tests/signal-links.spec.ts` and `signal-links-seed.spec.ts`). With a mode other than off, the pool's `/api/v1/logsearch/status` says the cluster's links of a log line to its trace and to its pod (`signalLinks`), a trace link's address taking the ID at `{{traceId}}` and the rule of what an ID is, and the logs panels draw them; with `?link=` it answers one link of a span or a pod on a click (`spanToLogs`, `spanToMetrics`, `spanToPod`, `podToTraces`), which the trace view's span panel, the Pod drawer's Traces and the AI's `dashboards_signal_links` ask. The chart refuses a mode, a kind, a label, an address, a tag, a shift or a written query it cannot use (`tests/module_dashboards_pool_options_test.yaml`) |
| `modules.deploy.enabled`, `modules.ci.enabled` | false, false | alpha | Their contracts have no gateway location yet: each on alone renders what the defaults render but for the ConfigMap's `MODULES_ON`, which names it, and the checksum of that ConfigMap (the render snapshot), and both on together add no gateway location (`tests/gateway_test.yaml`). `/api/v1/cluster/features` then names it in `modules.enabled`; the screens hold no contract of these modules yet, so the console shows the same |
| `podDebug.enabled`, `podDebug.images`, `podDebug.timeoutSeconds` | false, `docker.io/library/busybox:1.38.0`, 3600 | alpha | Tested: `e2e/tests/pod-debug.spec.ts` on kind (2026-12-23) and Go unit tests |
| `auth.clusterRegisterCodes.enabled`, `auth.clusterRegisterCodes.ttlMinutes` | false, 15 | alpha | Tested: `e2e/tests/cluster-add-cli.spec.ts` on kind (2026-12-23) and the chart's render |
| `features.clusterStores.maxPerSignal` | 5 | alpha | Tested: the limit against PostgreSQL in Go tests |
| `features.logSearch.maxRangeSelector` | "" (no limit) | alpha | Tested: Go unit tests. Not run yet against a log store on an install |
| `alerting.mode` | a | alpha | The engine of `c` was run for 3 and 8 hours on a kind cluster, one cluster with a webhook receiver (2026-12-27 and 28), and writing the receivers of `b` was tested on a kind cluster with the Prometheus Operator (2026-12-27). `b` and `c` write `ALERTING_MODE` to the ConfigMap, and `/api/v1/cluster/features` names the mode; `a` renders what the chart rendered before the value (the render snapshot; the rest is `tests/alerting_mode_test.yaml`) |

## Values schema

Helm validates `values.yaml` against the types in `helm/kubeast/values.schema.json` during `install`, `upgrade`, `template` and `lint`. If a value has the wrong type, Helm stops before rendering and reports the key and expected type.

- Use `true` or `false` for a switch. The chart rejects a quoted `"false"` because a template would treat the string as on.
- Integer values also accept a string of digits, such as `"3"` with `--set-string`. Text values accept numbers such as `cpu: 1`. Quote long numbers in values files because Helm reads `1234567` as `1.234567e+06`.
- A list the chart joins with commas (`auth.oidc.scopes`, `features.alertInvestigation.severities` and the like) may be one string.
- `null` leaves a value unset, as Helm reads it.
- Helm accepts keys missing from the schema. This lets it render values from older releases and keys added by a later chart.
- `pdb.maxUnavailable`, `podShutdown.preStopSeconds`, `postgresql.maxConnections`, `postgresql.pool.<service>.maxConns`, `autoscaling.<service>` `minReplicas`, `maxReplicas` and `targetCPUUtilizationPercentage`, and `multicluster.maxTerminalsPerAccount`, `maxFollowedLogsPerAccount`, `maxStreamsPerServer` and `clusterHeaderWaitSec`, and `features.logSearch.service`, `features.logSearch.proxy.concurrency`, `proxy.queueSeconds` and `features.logSearch.urlConcurrency`, `features.helmReleases.maxHistory` and `features.helmReleases.hookTimeout` are checked by the chart itself. If a check fails, the chart reports what to set.

## Redis users

The chart's Redis (Valkey) gives each service that uses it a user of its own (`redis.acl.enabled`, on by default).

With `secrets.existingSecret`, all services initially share `REDIS_PASSWORD`. The install notes report this until you enable separate users. Add `REDIS_K8S_SERVICE_PASSWORD` and `REDIS_PROBE_PASSWORD` to that Secret, plus `REDIS_TOOL_SERVER_PASSWORD` if AI is enabled. Then set `redis.acl.existingSecretHasKeys: true`. You can also store the passwords in a separate Secret and point `redis.acl.existingSecret` to it.

| User | Can | Cannot |
|---|---|---|
| `k8s-service` | Keys and channels whose names start with `kubeast:`. Reads, writes and deletes of single keys, `SCAN` for the deletes by pattern, `PUBLISH`/`SUBSCRIBE` (the cluster change notices), `PING`, `SELECT` (`REDIS_DB`) | Any other key or channel. `FLUSHALL`, `FLUSHDB`, `KEYS`, `CONFIG`, `DEBUG`, `ACL`, `MONITOR`, `EVAL`, `SCRIPT` and every command not listed |
| `tool-server` (with the AI on) | The cluster change notice channel (`kubeast:clusters:changed:*`): `SUBSCRIBE`, `PING`, `SELECT` | Any key. Publishing. Every other command |
| `probe` | `PING`, for the readiness and liveness probes | Everything else |
| `default` | Nothing: it is off | A connection that has not signed in as a user above gets `NOAUTH` for every command |

- The rules are `kubeast.redisUsersAcl` in `helm/kubeast/templates/_helpers.tpl`. A command k8s-service starts to use goes there.
- When go-redis connects, it sends `CLIENT SETINFO` and `CLIENT MAINT_NOTIFICATIONS`. Redis rejects both commands, but go-redis continues.
- The rules need Valkey, or Redis 6.2 or later, in `images.redis`. A command the image does not know stops Valkey at start.
- Every tool-server replica listens for cluster change notices from k8s-service. When a notice arrives, all replicas drop that cluster's kubeconfigs at once, including the replica auth-service called.
- Each notice contains only the cluster and the k8s-service process that sent it (`services/pkg/clusternotice`). On the next tool call, tool-server fetches the kubeconfig again and k8s-service rechecks the user's access. A false notice therefore costs one extra read.
- A notice lost, or Redis down, costs at most the 10 s tool-server keeps a kubeconfig.

**Passwords.**

- At install, the chart generates a 32-character password for each user. It stores `REDIS_K8S_SERVICE_PASSWORD`, `REDIS_PROBE_PASSWORD` and `REDIS_TOOL_SERVER_PASSWORD` in `kubeast-redis-users`.
- Like `kubeast-secrets`, this Secret survives upgrades and `helm uninstall`.
- The redis pod reads the passwords. k8s-service and tool-server each read only their own. No service loads `kubeast-secrets` whole into its environment (from 0.8.4), so a service holds only the keys it reads from it.
- When you set both `secrets.existingSecret` and `redis.acl.existingSecretHasKeys: true`, Redis credentials come from the existing Secret, and each service still reads only its own key from it.
- To keep the users' keys out of the main Secret, store them in a separate Secret and point `redis.acl.existingSecret` to it. This enables the users. The redis pod and the services read their respective keys there, and the main Secret doesn't need to contain them.
- To rotate a password, update the Secret, then restart `redis` and the service that uses the password.

**How Valkey reads them.**

- The redis pod's first container, `acl`, reads the passwords from the Secret as files.
- The container writes the SHA-256 hashes to an ACL file on an in-memory volume, then makes the file read-only. Valkey loads it with `--aclfile`.
- No password is in the pod spec or in Valkey's arguments. The probes read theirs from `REDISCLI_AUTH`.
- Changes to the rules restart Valkey. The pod annotation `checksum/redis-users` hashes the rules and excludes passwords.

With `networkPolicy.enabled`, Redis accepts connections on port 6379 only from k8s-service and tool-server pods in the release namespace. The probes run inside the redis container, so they need no network rule.

**Memory.**

- Valkey evicts at 80% of `resources.redis.limits.memory` (`maxmemory`, 107374182 bytes for the default 128Mi), so it evicts before the container reaches its limit.
- Without a limit it stops at 80% of 128Mi.
- The policy is `volatile-lru`: only keys with a TTL are evicted. The cache's keys all have one. A key without one is never evicted.

Redis caches k8s-service entries for 10 s to 30 s and the Helm list generation mark for an hour. It also relays cluster change notifications. Persistence is off (`--save ""`), so Redis starts empty after a restart, even in the same pod.

**Upgrading from 0.7.7 or earlier**, which had one password (`REDIS_PASSWORD`):

- The upgrade adds `kubeast-redis-users` and keeps every value of `kubeast-secrets`, `REDIS_PASSWORD` included.
- Redis and k8s-service restart. The cache starts empty, as on any restart of Redis.
- Until the old k8s-service pod stops, the new Redis refuses its requests. k8s-service treats those refusals as cache misses.
- During an upgrade the old Redis pod starts shutting down before the new one is created (maxSurge 0). A new k8s-service pod that starts before Redis responds uses its in-memory cache and retries every 5 s. Responses are the same, but the cache isn't shared until Redis responds.
- An upgrade with `secrets.existingSecret` keeps the shared Redis password unless `redis.acl.existingSecretHasKeys` is true or `redis.acl.existingSecret` names a Secret containing the users' keys.
- With this setting, an upgrade checks the Secret if it can read it. A missing or empty key stops the upgrade, which reports the key name. `helm template` and Argo CD can't read the Secret. In that case the `acl` container stops and identifies the missing key, and k8s-service continues caching in memory.
- `redis.acl.enabled: false` renders Redis as before, with the memory cap.
- A `helm rollback` to 0.7.7 restores Redis with the shared password still stored in `kubeast-secrets`. k8s-service uses it to sign in. If a 0.7.7 k8s-service pod starts before Redis responds, it keeps its cache in memory until the pod restarts. The rollback preserves `kubeast-redis-users`, so the next upgrade reuses its passwords.

The chart doesn't yet support external Redis or TLS to an external instance. `REDIS_HOST` is either empty or points to the chart's `redis`.

See [helm/kubeast/values.yaml](../helm/kubeast/values.yaml) for all options.
