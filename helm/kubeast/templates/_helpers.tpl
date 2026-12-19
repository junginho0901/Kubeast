{{- define "kubeast.namespace" -}}
{{ .Release.Namespace }}
{{- end -}}

{{/* Group slug of a Kubeast role name, as services/pkg/auth/impersonation.go
     computes it: A-Z, U+0130 and U+212A lowered, a-z 0-9 . _ - kept, other
     ASCII "-", any other character "~" and its code point in four hex digits
     ("~~" and six above U+FFFF), read from printf's %+q escape. */}}
{{- define "kubeast.roleSlug" -}}
{{- range $c := splitList "" (trim .) -}}
{{- if regexMatch `^[a-z0-9._-]$` $c -}}{{ $c }}
{{- else if regexMatch `^[A-Z]$` $c -}}{{ lower $c }}
{{- else if eq $c "\u0130" -}}i
{{- else if eq $c "\u212a" -}}k
{{- else if regexMatch `^[\x00-\x7f]$` $c -}}-
{{- else -}}
{{- $q := printf "%+q" $c -}}
{{- if regexMatch `^"\\u[0-9a-f]{4}"$` $q -}}~{{ substr 3 7 $q }}
{{- else if regexMatch `^"\\U00[0-9a-f]{6}"$` $q -}}~~{{ substr 5 11 $q }}
{{- else -}}~fffd
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{- define "kubeast.labels" -}}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/part-of: kubeast
{{- end -}}

{{- /* The Secret every service reads its credentials from. */ -}}
{{- define "kubeast.secretsName" -}}
{{ .Values.secrets.existingSecret | default "kubeast-secrets" }}
{{- end -}}

{{- /* env entries for the named keys of one Secret (dict "root" . "keys" (list ...) "optional" (list ...) "secret" name, which defaults to kubeast.secretsName): a key not in "optional" stops the pod when the Secret lacks it. */ -}}
{{- define "kubeast.secretKeyEnv" -}}
{{- $secret := .secret | default (include "kubeast.secretsName" .root) -}}
{{- range $i, $key := .keys }}
{{- if $i }}{{ "\n" }}{{ end -}}
- name: {{ $key }}
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: {{ $key }}
      {{- if has $key $.optional }}
      optional: true
      {{- end }}
{{- end }}
{{- end -}}

{{- /* "true" when the chart's Redis runs one user per service (redis.acl): with the chart's own Secrets, with
       redis.acl.existingSecret, or with secrets.existingSecret once redis.acl.existingSecretHasKeys says it holds
       the users' passwords. Values only, never whether a key exists. */ -}}
{{- define "kubeast.redisAcl" -}}
{{- if and .Values.redis.enabled .Values.redis.acl.enabled (or (not .Values.secrets.existingSecret) .Values.redis.acl.existingSecretHasKeys .Values.redis.acl.existingSecret) }}true{{ end -}}
{{- end -}}

{{- /* The Secret holding the Redis users' passwords: redis.acl.existingSecret, else secrets.existingSecret, else the
       chart's kubeast-redis-users. */ -}}
{{- define "kubeast.redisUsersSecretName" -}}
{{ .Values.redis.acl.existingSecret | default .Values.secrets.existingSecret | default "kubeast-redis-users" }}
{{- end -}}

{{- /* The other way out of a missing Redis user key, for the acl container's message. */ -}}
{{- define "kubeast.redisUsersWayOut" -}}
{{- if .Values.redis.acl.existingSecret -}}
unset redis.acl.existingSecret
{{- else if .Values.secrets.existingSecret -}}
set redis.acl.existingSecretHasKeys=false
{{- else -}}
set redis.acl.enabled=false
{{- end -}}
{{- end -}}

{{/*
The chart's Redis users (Valkey ACL file). The redis pod's first container adds each password's SHA-256 where
${k8s_service} and ${probe} stand, so no password is in this text, the pod spec or Valkey's arguments.
- default: off and allowed nothing, so a connection that has not signed in as a user below gets NOAUTH. AUTH and
  HELLO, which sign in, take no rule.
- k8s-service: keys and channels under kubeast: only, and the commands of internal/cache and internal/clustersync —
  single-key reads, writes and deletes, SCAN for the pattern deletes, publish and subscribe (the cluster change
  notices), PING and SELECT (REDIS_DB). The cluster versions are in the database, so no hash or MULTI/EXEC. go-redis's CLIENT SETINFO and CLIENT MAINT_NOTIFICATIONS on connect are
  refused, which it ignores. No FLUSHALL, FLUSHDB, KEYS, CONFIG, DEBUG, ACL, MONITOR, EVAL or SCRIPT.
- probe: PING, for the readiness and liveness probes.
- tool-server (with the AI on): the cluster change notice channel, to listen to, and no key — SUBSCRIBE, UNSUBSCRIBE,
  PING (go-redis checks a subscription with it) and SELECT. It publishes nothing and reads no cache key.
Every command named must exist in the image's Valkey, or Valkey refuses the file and does not start. A command the
code starts to use is added here with a case in tests/redis_test.yaml; the services' tests hold what their code sends
to these lines (services/pkg/redisacl).
*/}}
{{/*
maxmemory of the chart's Redis, in bytes: 80% of resources.redis.limits.memory, so Valkey evicts before the container
reaches its limit (the rest is Valkey's own memory and the allocator's). Without a limit, 80% of 128Mi, the chart's
default limit. The quantity is bytes or a number with a Kubernetes suffix (Ki Mi Gi Ti Pi Ei, k M G T P E, m).
*/}}
{{- define "kubeast.redisMaxmemory" -}}
{{- $limit := "128Mi" -}}
{{- with index .Values.resources "redis" }}{{ with .limits }}{{ with .memory }}{{ $limit = toString . }}{{ end }}{{ end }}{{ end -}}
{{- $re := "^([0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E|m)?$" -}}
{{- if not (regexMatch $re $limit) }}{{ fail (printf "resources.redis.limits.memory %q is not a memory quantity (bytes, or a number with Ki, Mi, Gi, k, M, G …)" $limit) }}{{ end -}}
{{- $units := dict "" 1 "m" 0.001 "k" 1000 "M" 1000000 "G" 1000000000 "T" 1000000000000 "P" 1000000000000000 "E" 1000000000000000000 "Ki" 1024 "Mi" 1048576 "Gi" 1073741824 "Ti" 1099511627776 "Pi" 1125899906842624 "Ei" 1152921504606846976 -}}
{{- mulf (regexReplaceAll $re $limit "${1}" | float64) (index $units (regexReplaceAll $re $limit "${2}")) 0.8 | floor | int64 -}}
{{- end -}}

{{- define "kubeast.redisUsersAcl" -}}
user default off resetkeys resetchannels -@all
user k8s-service on #${k8s_service} resetkeys ~kubeast:* resetchannels &kubeast:* -@all +ping +select +get +set +del +unlink +scan +publish +subscribe +unsubscribe
user probe on #${probe} resetkeys resetchannels -@all +ping
{{- if .Values.ai.enabled }}
user tool-server on #${tool_server} resetkeys resetchannels &kubeast:clusters:changed:* -@all +ping +select +subscribe +unsubscribe
{{- end }}
{{- end -}}

{{- /* The keys of the Redis users' passwords the redis pod reads, space-separated: tool-server's with the AI on. */ -}}
{{- define "kubeast.redisUserKeys" -}}
REDIS_K8S_SERVICE_PASSWORD REDIS_PROBE_PASSWORD{{ if .Values.ai.enabled }} REDIS_TOOL_SERVER_PASSWORD{{ end }}
{{- end -}}

{{/*
DATABASE_URL — the one URL every service reads. The Go services (pgx) and the
ai-service (asyncpg, via app/db_ssl.py) both take libpq's sslmode / sslrootcert
from it; with postgresql.sslMode unset the drivers use their default (prefer).
Called with (dict "Values" .Values "password" <the password secret.yaml
settled on>): the value may be generated, so the caller passes it in.
*/}}
{{- /*
ALLOWED_ORIGINS: the Ingress host as an origin (scheme from ingress.tls) and
every entry of gateway.allowedOrigins, comma-joined; empty with neither.
*/ -}}
{{- define "kubeast.allowedOrigins" -}}
{{- $list := list -}}
{{- if and .Values.ingress.enabled .Values.ingress.host -}}
{{- $list = append $list (printf "%s://%s" (ternary "https" "http" (eq (toString .Values.ingress.tls) "true")) .Values.ingress.host) -}}
{{- end -}}
{{- range .Values.gateway.allowedOrigins -}}
{{- $list = append $list . -}}
{{- end -}}
{{- join "," $list -}}
{{- end -}}

{{- /*
The gateway's accesslog.conf with gateway.accessLog.upstreamTimes: nginx's
"combined" fields, then the request's time, the service's connect, header and
response times, the service's address and the client's port, to the same
place as nginx's default log. Empty when off, so the ConfigMap and the pods'
checksum stay as without it. dig: the values of an earlier release, kept by
--reuse-values, have no gateway.accessLog.
*/ -}}
{{- define "kubeast.gatewayAccessLog" -}}
{{- if eq (toString (dig "accessLog" "upstreamTimes" false .Values.gateway)) "true" -}}
log_format upstream_times '$remote_addr - $remote_user [$time_local] '
                          '"$request" $status $body_bytes_sent '
                          '"$http_referer" "$http_user_agent" '
                          '$request_time $upstream_connect_time $upstream_header_time '
                          '$upstream_response_time $upstream_addr $remote_port';
access_log /var/log/nginx/access.log upstream_times;
{{- end -}}
{{- end -}}

{{- define "kubeast.databaseUrl" -}}
{{- $p := .Values.postgresql -}}
{{- $host := ternary "postgres" ($p.externalHost | default "") $p.enabled -}}
{{- $port := ternary 5432 ($p.externalPort | default 5432) $p.enabled -}}
postgresql+asyncpg://{{ $p.user }}:{{ .password }}@{{ $host }}:{{ $port }}/{{ $p.database }}
{{- if $p.sslMode -}}
?sslmode={{ $p.sslMode }}
{{- if $p.sslRootCert.secretName -}}
&sslrootcert={{ include "kubeast.dbCAPath" . }}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Server CA for TLS verification of the database (postgresql.sslRootCert):
mounted read-only from a Secret into every database client pod.
*/}}
{{- define "kubeast.dbCAPath" -}}
/etc/kubeast/db-ca/{{ .Values.postgresql.sslRootCert.key | default "ca.crt" }}
{{- end -}}

{{- define "kubeast.dbCAVolumeMount" -}}
{{- if .Values.postgresql.sslRootCert.secretName }}
- name: db-ca
  mountPath: /etc/kubeast/db-ca
  readOnly: true
{{- end }}
{{- end -}}

{{- define "kubeast.dbCAVolume" -}}
{{- if .Values.postgresql.sslRootCert.secretName }}
- name: db-ca
  secret:
    secretName: {{ .Values.postgresql.sslRootCert.secretName }}
{{- end }}
{{- end -}}

{{/* Same, with the volumeMounts: / volumes: keys, for pods that have none otherwise. */}}
{{- define "kubeast.dbCAVolumeMountsBlock" -}}
{{- if .Values.postgresql.sslRootCert.secretName }}
volumeMounts:
  {{- include "kubeast.dbCAVolumeMount" . | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "kubeast.dbCAVolumesBlock" -}}
{{- if .Values.postgresql.sslRootCert.secretName }}
volumes:
  {{- include "kubeast.dbCAVolume" . | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
customCAs: extra certificate authorities for outbound TLS, every entry's keys
merged into /etc/kubeast/ca. Go reads every file of SSL_CERT_DIR on top of the
image's bundle file; ai-service (httpx) gets CUSTOM_CA_DIR instead, because
httpx would let SSL_CERT_DIR replace its bundle.
*/}}
{{- define "kubeast.customCAVolumeMount" -}}
{{- if .Values.customCAs }}
- name: custom-ca
  mountPath: /etc/kubeast/ca
  readOnly: true
{{- end }}
{{- end -}}

{{- define "kubeast.customCAVolume" -}}
{{- if .Values.customCAs }}
- name: custom-ca
  projected:
    sources:
      {{- range .Values.customCAs }}
      {{- if and .secret .configMap }}
      {{- fail "customCAs: an entry names a secret or a configMap, not both" }}
      {{- else if .secret }}
      - secret:
          name: {{ .secret | quote }}
      {{- else if .configMap }}
      - configMap:
          name: {{ .configMap | quote }}
      {{- else }}
      {{- fail "customCAs: every entry needs secret or configMap" }}
      {{- end }}
      {{- end }}
{{- end }}
{{- end -}}

{{- define "kubeast.customCAGoEnv" -}}
{{- if .Values.customCAs }}
- name: SSL_CERT_DIR
  value: /etc/kubeast/ca
{{- end }}
{{- end -}}

{{/* The database CA and the custom CAs, with the volumeMounts: / volumes: keys, for pods that have none otherwise. */}}
{{- define "kubeast.serviceVolumeMountsBlock" -}}
{{- if or .Values.postgresql.sslRootCert.secretName .Values.customCAs }}
volumeMounts:
  {{- with include "kubeast.dbCAVolumeMount" . }}{{ . | trim | nindent 2 }}{{ end }}
  {{- with include "kubeast.customCAVolumeMount" . }}{{ . | trim | nindent 2 }}{{ end }}
{{- end }}
{{- end -}}

{{- define "kubeast.serviceVolumesBlock" -}}
{{- if or .Values.postgresql.sslRootCert.secretName .Values.customCAs }}
volumes:
  {{- with include "kubeast.dbCAVolume" . }}{{ . | trim | nindent 2 }}{{ end }}
  {{- with include "kubeast.customCAVolume" . }}{{ . | trim | nindent 2 }}{{ end }}
{{- end }}
{{- end -}}

{{/*
Pod-level security (Pod Security Standards "restricted"). Every workload runs
as a fixed non-root uid; images carry the matching USER. Usage:
  {{ include "kubeast.podSecurityContext" (dict "root" $ "uid" 65532 "fsGroup" 70) }}
*/}}
{{- define "kubeast.podSecurityContext" -}}
{{- if .root.Values.podSecurity.enabled }}
securityContext:
  runAsNonRoot: true
  runAsUser: {{ .uid }}
  runAsGroup: {{ .uid }}
  {{- if .fsGroup }}
  fsGroup: {{ .fsGroup }}
  {{- end }}
  seccompProfile:
    type: {{ .root.Values.podSecurity.seccompProfile }}
{{- if and (hasKey .root.Values.podSecurity "hostUsers") (not .root.Values.podSecurity.hostUsers) (not .skipHostUsers) }}
hostUsers: false
{{- end }}
{{- end }}
{{- end -}}

{{/* Secret volume file mode: 0440 is read through the fsGroup above, which podSecurity off leaves to the platform. */}}
{{- define "kubeast.secretMode" -}}
{{- if .Values.podSecurity.enabled }}0440{{ else }}0444{{ end }}
{{- end -}}

{{- define "kubeast.containerSecurityContext" -}}
{{- if .Values.podSecurity.enabled }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: {{ .Values.podSecurity.readOnlyRootFilesystem }}
  capabilities:
    drop: ["ALL"]
{{- end }}
{{- end -}}

{{/* zone + hostname spread, both soft — meaningful once replicas > 1 */}}
{{- define "kubeast.topologySpread" -}}
{{- if .root.Values.topologySpread.enabled }}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: topology.kubernetes.io/zone
    whenUnsatisfiable: ScheduleAnyway
    matchLabelKeys: ["pod-template-hash"]
    labelSelector:
      matchLabels:
        app: {{ .app }}
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway
    matchLabelKeys: ["pod-template-hash"]
    labelSelector:
      matchLabels:
        app: {{ .app }}
{{- end }}
{{- end -}}

{{/*
Pods that read kubeast-config / kubeast-secrets (envFrom, or keys by name) roll when either
changes (Helm "automatically roll deployments" pattern). The Secret template's
generated values (admin password, signing key) are reused across upgrades, so
the checksum only moves when a value really changed.
*/}}
{{- define "kubeast.configChecksum" -}}
{{ print (include (print $.Template.BasePath "/configmap.yaml") .) (include (print $.Template.BasePath "/secret.yaml") .) | sha256sum }}
{{- end -}}

{{- define "kubeast.resources" -}}
{{- $r := index .root.Values.resources .key }}
{{- if $r }}
resources:
  {{- toYaml $r | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
A memory quantity as bytes ("2Gi", "512Mi", "1500M", "1073741824"), or -1 for a form it does not read.
*/}}
{{- define "kubeast.memoryBytes" -}}
{{- $q := toString . | trim -}}
{{- $num := regexFind "^[0-9]+(\\.[0-9]+)?" $q -}}
{{- $unit := trimPrefix $num $q -}}
{{- $mult := dict "" 1.0 "k" 1000.0 "M" 1000000.0 "G" 1000000000.0 "T" 1000000000000.0 "Ki" 1024.0 "Mi" 1048576.0 "Gi" 1073741824.0 "Ti" 1099511627776.0 -}}
{{- if and $num (hasKey $mult $unit) -}}{{ mulf (float64 $num) (index $mult $unit) }}{{- else -}}-1{{- end -}}
{{- end -}}

{{/*
ai-service's resources: resources.aiService, and while the Claude subscription provider is on a memory limit of at
least ai.providers.claudeCode.memoryLimit, since each Claude Code run is a process of its own in the container. A limit
already larger stays, no limit stays none, and memoryLimit "" turns the rule off.
*/}}
{{- define "kubeast.aiServiceResources" -}}
{{- $r := deepCopy (.Values.resources.aiService | default dict) -}}
{{- $cc := .Values.ai.providers.claudeCode -}}
{{- $floor := toString (dig "memoryLimit" "2Gi" $cc) -}}
{{- $limits := get $r "limits" | default dict -}}
{{- $have := toString (get $limits "memory" | default "") -}}
{{- if and $cc.enabled $floor $have -}}
{{- $haveBytes := include "kubeast.memoryBytes" $have | float64 -}}
{{- if and (ge $haveBytes 0.0) (gt (include "kubeast.memoryBytes" $floor | float64) $haveBytes) -}}
{{- $_ := set $limits "memory" $floor -}}
{{- $_ := set $r "limits" $limits -}}
{{- end -}}
{{- end -}}
{{- if $r }}
resources:
  {{- toYaml $r | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
startupProbe: liveness and readiness start once it passes, and the kubelet runs readiness the moment it does. 180 s
covers the longest wait of a service that opens its port only after the database (auth-service and session-service:
60 s for the database, at most 5 s a ping, then 60 s for the schema; k8s-service: AUDIT_DB_WAIT_SEC 90 s, then up to
10 s in k8s.NewService) and 60 s of migrations. It asks every second with podStartup.quickReady, every 5 s without.
Usage:
  {{ include "kubeast.startupProbe" (dict "root" $ "path" "/health" "port" 8004) }}
*/}}
{{- define "kubeast.startupProbe" -}}
{{- $period := 5 -}}
{{- if .root.Values.podStartup.quickReady }}{{ $period = 1 }}{{ end -}}
startupProbe:
  httpGet:
    path: {{ .path }}
    port: {{ .port }}
  periodSeconds: {{ $period }}
  failureThreshold: {{ div 180 $period }}
{{- end -}}

{{/*
readinessProbe. With podStartup.quickReady it has no initial delay, which the kubelet counts from the container's
start: a delay longer than the startup probe took would skip the readiness run made the moment that probe passes, and
the pod would wait a whole period. It then asks every 3 s. Off, it is 0.7.8's: after "delay" s and every 10 s. Usage:
  {{ include "kubeast.readinessProbe" (dict "root" $ "path" "/readyz" "port" 8004 "delay" 3) }}
*/}}
{{- define "kubeast.readinessProbe" -}}
readinessProbe:
  httpGet:
    path: {{ .path }}
    port: {{ .port }}
  {{- if .root.Values.podStartup.quickReady }}
  periodSeconds: 3
  {{- else }}
  initialDelaySeconds: {{ .delay }}
  periodSeconds: 10
  {{- end }}
{{- end -}}

{{/*
Startup and readiness probes of a service that answers as soon as it listens and had no startup probe in 0.7.8
(ai-service, the frontend, the gateway, tool-server, the ModelConfig controller): with podStartup.quickReady a startup
probe on the readiness path, then kubeast.readinessProbe. Usage:
  {{ include "kubeast.quickReadiness" (dict "root" $ "path" "/" "port" 5173 "delay" 2) }}
*/}}
{{- define "kubeast.quickReadiness" -}}
{{- if .root.Values.podStartup.quickReady -}}
{{ include "kubeast.startupProbe" . }}
{{ end -}}
{{ include "kubeast.readinessProbe" . }}
{{- end -}}

{{/* A pod behind a Service answers podShutdown.preStopSeconds more while its endpoint leaves, then gets SIGTERM with the 30 s its shutdown fits in. */}}
{{- define "kubeast.preStopSeconds" -}}
{{- $s := .Values.podShutdown.preStopSeconds -}}
{{- if or (not (or (kindIs "float64" $s) (kindIs "int64" $s) (kindIs "int" $s))) (lt (float64 $s) 0.0) (ne (float64 $s) (float64 (int $s))) -}}
{{- fail (printf "podShutdown.preStopSeconds must be a whole number of seconds, 0 or more (0 = no wait): %v" $s) -}}
{{- end -}}
{{- int $s -}}
{{- end -}}

{{- define "kubeast.preStop" -}}
{{- include "kubeast.preStopSleep" (int (include "kubeast.preStopSeconds" .)) -}}
{{- end -}}

{{/* A preStop sleep of the seconds given as the context, none at 0. */}}
{{- define "kubeast.preStopSleep" -}}
{{- if gt (int .) 0 -}}
lifecycle:
  preStop:
    sleep:
      seconds: {{ int . }}
{{- end -}}
{{- end -}}

{{/* "true" when the AWS Load Balancer Controller sends to the gateway pods' IPs: the chart's Ingress is on and its
     annotation alb.ingress.kubernetes.io/target-type is ip. The controller's default, instance, sends to the nodes'
     ports, and a gateway pod that leaves is then taken out by kube-proxy as behind any Service. Not read here: a
     targetType in an IngressClassParams, the controller's --default-target-type flag, annotations on the gateway
     Service, a TargetGroupBinding of your own. */}}
{{- define "kubeast.albPodTargets" -}}
{{- if and .Values.ingress.enabled (eq (toString (index (.Values.ingress.annotations | default dict) "alb.ingress.kubernetes.io/target-type")) "ip") -}}
true
{{- end -}}
{{- end -}}

{{/* The gateway's preStop wait: gateway.preStopSeconds when set; unset (null), podShutdown.preStopSeconds, raised to
     25 s behind an AWS ALB that sends to pod IPs (kubeast.albPodTargets) while that wait is on. There the load balancer
     still sent new requests to a leaving gateway pod for up to about 8 s after the pod was deleted, its target already
     draining; with 25 s and a 20 s deregistration delay (kubeast.ingressAnnotations) none of 18 replacements failed
     (EKS 1.35, AWS Load Balancer Controller v3.6.2). The other services are reached through the gateway and a Service. */}}
{{- define "kubeast.gatewayPreStopSeconds" -}}
{{- $s := .Values.gateway.preStopSeconds -}}
{{- if kindIs "invalid" $s -}}
{{- $all := int (include "kubeast.preStopSeconds" .) -}}
{{- if and (gt $all 0) (include "kubeast.albPodTargets" .) -}}
{{- max $all 25 -}}
{{- else -}}
{{- $all -}}
{{- end -}}
{{- else -}}
{{- if or (not (or (kindIs "float64" $s) (kindIs "int64" $s) (kindIs "int" $s))) (lt (float64 $s) 0.0) (ne (float64 $s) (float64 (int $s))) -}}
{{- fail (printf "gateway.preStopSeconds must be a whole number of seconds, 0 or more (0 = no wait), or null for podShutdown.preStopSeconds (25 at least behind an AWS ALB that sends to pod IPs): %v" $s) -}}
{{- end -}}
{{- int $s -}}
{{- end -}}
{{- end -}}

{{/* The Ingress's annotations as YAML, empty when there are none: ingress.annotations, and behind an AWS ALB that sends
     to pod IPs (kubeast.albPodTargets) a target group deregistration delay of 20 s, under the gateway's 25 s wait, so the
     load balancer is done with a leaving pod before the pod closes its connections. A deregistration_delay.timeout_seconds
     already in alb.ingress.kubernetes.io/target-group-attributes is left as written; other attributes there stay, and the
     delay goes after them. */}}
{{- define "kubeast.ingressAnnotations" -}}
{{- $a := .Values.ingress.annotations | default dict -}}
{{- if include "kubeast.albPodTargets" . -}}
{{- $key := "alb.ingress.kubernetes.io/target-group-attributes" -}}
{{- $set := trimAll ", " (toString (index $a $key | default "")) -}}
{{- if not (regexMatch "(^|,)\\s*deregistration_delay\\.timeout_seconds\\s*=" $set) -}}
{{- $a = set (deepCopy $a) $key (trimPrefix "," (printf "%s,deregistration_delay.timeout_seconds=20" $set)) -}}
{{- end -}}
{{- end -}}
{{- if $a -}}
{{- toYaml $a -}}
{{- end -}}
{{- end -}}

{{/* "true" when the chart itself set both behind an AWS ALB that sends to pod IPs: gateway.preStopSeconds is unset and
     the gateway's wait was raised to 25 s, and kubeast.ingressAnnotations added the 20 s deregistration delay (its YAML
     differs from ingress.annotations). NOTES.txt says so then; values you set yourself print nothing. */}}
{{- define "kubeast.albShutdownSetByChart" -}}
{{- if and (include "kubeast.albPodTargets" .) (kindIs "invalid" .Values.gateway.preStopSeconds) (ne (include "kubeast.gatewayPreStopSeconds" .) (include "kubeast.preStopSeconds" .)) (ne (include "kubeast.ingressAnnotations" .) (toYaml (.Values.ingress.annotations | default dict))) -}}
true
{{- end -}}
{{- end -}}

{{/* A grace period: the preStop wait, what the process waits for after SIGTERM — a drain's wait and close wait (.drain)
     and the 25 s its shutdown takes (k8s-service: the node drains' marking 3 s, the server 12 s, the recorder 10 s) — and
     5 s to spare. services/k8s-service-go/cmd/server shutdown_test holds the same sum. */}}
{{- define "kubeast.graceSeconds" -}}
{{- add .preStop (.drain | default 0) 25 5 -}}
{{- end -}}

{{- define "kubeast.terminationGrace" -}}
terminationGracePeriodSeconds: {{ include "kubeast.graceSeconds" (dict "preStop" (include "kubeast.preStopSeconds" .)) }}
{{- end -}}

{{/* A rollout starts one new pod and stops an old one only once the new one is ready, so the Service always has a ready pod (postgres keeps Recreate, two must not share its volume; redis has maxSurge 0, see redis.yaml). */}}
{{- define "kubeast.rollingUpdate" -}}
strategy:
  type: RollingUpdate
  rollingUpdate:
    maxSurge: 1
    maxUnavailable: 0
{{- end -}}

{{/*
Annotations of one of the chart's ServiceAccounts: serviceAccounts.<key>.annotations,
over the aws.irsaRoleArn role when eksAuth (k8s-service and tool-server run
aws-iam-authenticator with the credentials the EKS pod identity webhook injects).
Empty when neither is set.
*/}}
{{- define "kubeast.serviceAccountAnnotations" -}}
{{- $a := dict -}}
{{- if and .eksAuth .root.Values.aws.irsaRoleArn -}}
{{- $_ := set $a "eks.amazonaws.com/role-arn" .root.Values.aws.irsaRoleArn -}}
{{- $_ := set $a "eks.amazonaws.com/sts-regional-endpoints" "true" -}}
{{- end -}}
{{- $a = mergeOverwrite $a (dig .key "annotations" dict (.root.Values.serviceAccounts | default dict)) -}}
{{- with $a -}}
annotations:
  {{- toYaml . | nindent 2 }}
{{- end -}}
{{- end -}}

{{- define "kubeast.awsEnv" -}}
{{- if .Values.aws.region }}
- name: AWS_REGION
  value: {{ .Values.aws.region | quote }}
- name: AWS_STS_REGIONAL_ENDPOINTS
  value: "regional"
{{- end }}
{{- end -}}

{{/* "true" when any audit sink writes files (auth-service then mounts audit.fileSinkVolume). */}}
{{- define "kubeast.auditFileSinks" -}}
{{- range .Values.audit.sinks }}{{ if eq (toString .type) "file" }}true{{ end }}{{ end }}
{{- end -}}

{{/* k8s-service volumes for terminal session recording (spool, file store, store Secret): (dict "root" $ "spool" bool).
     The spool is where the terminals open (SERVER_ROLE all or stream); k8s-service of role api only reads the store. */}}
{{- define "kubeast.recordingVolumeMounts" -}}
{{- with .root }}
{{- if .Values.sessionRecording.enabled }}
{{- if $.spool }}
- name: recording-spool
  mountPath: /var/lib/kubeast-recordings
{{- end }}
{{- if eq (toString .Values.sessionRecording.storage) "file" }}
- name: recording-store
  mountPath: /var/lib/kubeast-recordings-store
{{- end }}
{{- if .Values.sessionRecording.secret }}
- name: recording-secret
  mountPath: /etc/kubeast/recording-secret
  readOnly: true
{{- end }}
{{- end }}
{{- end }}
{{- end -}}

{{- define "kubeast.recordingVolumes" -}}
{{- with .root }}
{{- if .Values.sessionRecording.enabled }}
{{- if $.spool }}
- name: recording-spool
  {{- toYaml (.Values.sessionRecording.spoolVolume | default (dict "emptyDir" (dict))) | nindent 2 }}
{{- end }}
{{- if eq (toString .Values.sessionRecording.storage) "file" }}
- name: recording-store
  {{- toYaml .Values.sessionRecording.fileVolume | nindent 2 }}
{{- end }}
{{- if .Values.sessionRecording.secret }}
- name: recording-secret
  secret:
    secretName: {{ .Values.sessionRecording.secret }}
    defaultMode: {{ include "kubeast.secretMode" . }}
{{- end }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
"true" when auth-service reads Google Workspace groups at sign-in (auth.oidc.googleGroups).
*/}}
{{- define "kubeast.googleGroups" -}}
{{- with .Values.auth.oidc -}}
{{- if and .enabled .googleGroups.enabled -}}
{{- if not .googleGroups.credentialsSecret -}}
{{- fail "auth.oidc.googleGroups needs credentialsSecret: a Secret with credentials.json (external_account or service_account)" -}}
{{- end -}}
true
{{- end -}}
{{- end -}}
{{- end }}


{{/*
"true" when auth-service makes Teams from the sign-in groups (auth.oidc.teamSync). A setting that cannot work stops the render:
an empty prefix and mapping is every group, so the groups of the cluster grants are left out by name, a prefix or a
mapping key that reaches into clusterGroupPrefix would make them teams, a mapping entry that is not <group>=<name> would
be dropped and widen the sync to every group, and two groups of one team name would leave one of their people out.
*/}}
{{- define "kubeast.teamSync" -}}
{{- with .Values.auth.oidc -}}
{{- $t := default dict .teamSync -}}
{{- if and .enabled (dig "enabled" false $t) -}}
{{- $cg := .clusterGroupPrefix | default "" -}}
{{- $p := dig "prefix" "" $t | default "" -}}
{{- if and $p $cg (or (hasPrefix $cg $p) (hasPrefix $p $cg)) -}}
{{- fail (printf "auth.oidc.teamSync.prefix %q overlaps auth.oidc.clusterGroupPrefix %q: a cluster group would be a team" $p $cg) -}}
{{- end -}}
{{- $names := dict -}}
{{- range (dig "mapping" (list) $t) -}}
{{- $parts := splitList "=" (toString .) -}}
{{- $k := $parts | first | trim -}}
{{- $n := (join "=" (rest $parts)) | trim -}}
{{- if or (lt (len $parts) 2) (not $k) (not $n) (contains "," (toString .)) -}}
{{- fail (printf "auth.oidc.teamSync.mapping entry %q: want <group>=<team name>, with no comma (the service reads the list split at commas)" .) -}}
{{- end -}}
{{- if hasKey $names $n -}}
{{- fail (printf "auth.oidc.teamSync.mapping: groups %q and %q are both the team %q; a team has one group" (get $names $n) $k $n) -}}
{{- end -}}
{{- $_ := set $names $n $k -}}
{{- if and $cg (hasPrefix $cg $k) -}}
{{- fail (printf "auth.oidc.teamSync.mapping group %q starts with auth.oidc.clusterGroupPrefix %q: a cluster group would be a team" $k $cg) -}}
{{- end -}}
{{- end -}}
{{- if lt (int (dig "maxGroups" 200 $t)) 1 -}}
{{- fail "auth.oidc.teamSync.maxGroups must be at least 1" -}}
{{- end -}}
{{- if and (not .claims.groups) (not .googleGroups.enabled) -}}
{{- fail "auth.oidc.teamSync needs groups: set auth.oidc.claims.groups, or auth.oidc.googleGroups for Google" -}}
{{- end -}}
true
{{- end -}}
{{- end -}}
{{- end }}

{{/*
The gateway's locations of the turned-on modules (modules.<name>.enabled), made from the api of each module's contract,
files/modules/<name>.yaml: one location per entry, its prefix to http://<service>:<port>, with ^~ so no regex location
of files/nginx.conf takes its requests. Empty while no turned-on module has an api, as now; console's locations are
files/nginx.conf's own, which docker-compose mounts too. kubeast.gatewayNginxConf adds the server block's include when it
is not empty, and gateway.yaml mounts it as conf.d/kubeast/server/module-locations.conf. scripts/chart-module-locations.sh
renders a contract with an api.
*/}}
{{- define "kubeast.moduleLocations" -}}
{{- range $path, $_ := .Files.Glob "files/modules/*.yaml" -}}
{{- $contract := $.Files.Get $path | fromYaml -}}
{{- $name := base $path | trimSuffix ".yaml" -}}
{{- if ne (toString $contract.name) $name -}}
{{- fail (printf "%s: name is %q, not %q, the file's name" $path (toString $contract.name) $name) -}}
{{- end -}}
{{- if eq (toString (dig $name "enabled" false ($.Values.modules | default dict))) "true" -}}
{{- range $contract.api -}}
{{- $prefix := toString .prefix -}}
{{- $service := toString .service -}}
{{- $port := toString .port -}}
{{- if not (regexMatch `^(/[a-z0-9_-]+){2,}/?$` $prefix) -}}
{{- fail (printf "%s: api prefix %q is not two or more lowercase path segments, such as /api/v1/%s/" $path $prefix $name) -}}
{{- end -}}
{{- if not (regexMatch `^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$` $service) -}}
{{- fail (printf "%s: api service %q is not the name of a Service" $path $service) -}}
{{- end -}}
{{- if not (and (regexMatch `^[1-9][0-9]{0,4}$` $port) (le (atoi $port) 65535)) -}}
{{- fail (printf "%s: api port %q is not a port number" $path $port) -}}
{{- end }}
        # The {{ $name }} module ({{ $path }}).
        location ^~ {{ $prefix }} {
            proxy_pass http://{{ $service }}:{{ $port }};
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
{{- if eq (include "kubeast.mcpOAuth" $) "true" }}
            proxy_set_header X-Internal-Token "";
{{- end }}
        }
{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
kubeast.mcpOAuth: "true" while mcp.enabled and mcp.oauth.enabled are both on, empty otherwise; nothing of the OAuth sign-in
renders (no env value, no gateway location) while it is empty.
*/}}
{{- define "kubeast.mcpOAuth" -}}
{{- $oauth := dig "oauth" (dict) (.Values.mcp | default dict) -}}
{{- if and (eq (toString (dig "enabled" false (.Values.mcp | default dict))) "true") (eq (toString (dig "enabled" false $oauth)) "true") -}}
true
{{- end -}}
{{- end -}}

{{/*
ai.attachments with ai.enabled and ai.attachments.enabled on: its values as YAML, each read with dig so values an earlier
chart's --reuse-values lacks render as this chart's defaults; empty otherwise, so nothing of it renders. The ConfigMap's
AI_ATTACHMENTS_* and the gateway's chat location (kubeast.gatewayNginxConf) read it.
*/}}
{{- define "kubeast.attachments" -}}
{{- $a := dig "attachments" (dict) .Values.ai -}}
{{- if and .Values.ai.enabled (eq (toString (dig "enabled" false $a)) "true") -}}
{{- $v := dict
  "maxImages" (dig "maxImages" 8 $a | int64)
  "maxImageMB" (dig "maxImageMB" 20 $a | int64)
  "imageMaxEdge" (dig "imageMaxEdge" 2576 $a | int64)
  "maxTextFiles" (dig "maxTextFiles" 10 $a | int64)
  "maxTextFileMB" (dig "maxTextFileMB" 2 $a | int64)
  "maxTextChars" (dig "maxTextChars" 200000 $a | int64)
  "maxRequestMB" (dig "maxRequestMB" 25 $a | int64)
  "resendTurns" (dig "resendTurns" 0 $a | int64) -}}
{{- if or (lt $v.maxRequestMB 1) (gt $v.maxRequestMB 100) -}}
{{- fail "ai.attachments.maxRequestMB is from 1 to 100" -}}
{{- end -}}
{{- if or (lt $v.maxImageMB 1) (lt $v.maxTextFileMB 1) -}}
{{- fail "ai.attachments.maxImageMB and maxTextFileMB are 1 or more" -}}
{{- end -}}
{{- if or (lt $v.imageMaxEdge 200) (gt $v.imageMaxEdge 8000) -}}
{{- fail "ai.attachments.imageMaxEdge is from 200 to 8000" -}}
{{- end -}}
{{- if lt $v.maxTextChars 1000 -}}
{{- fail "ai.attachments.maxTextChars is 1000 or more" -}}
{{- end -}}
{{- if and (eq $v.maxImages 0) (eq $v.maxTextFiles 0) -}}
{{- fail "ai.attachments.maxImages and maxTextFiles are both 0: set enabled false instead" -}}
{{- end -}}
{{- toYaml $v -}}
{{- end -}}
{{- end -}}

{{/*
The gateway's nginx.conf: files/nginx.conf as written, or with streams.enabled the terminals' and followed logs'
locations (the ones holding exec/ws, logs/stream, logfiles/stream and debug-shell/ws, each with its 3600 s timeouts)
sent to k8s-service-stream, plus a location for a node shell as API clients open it. The upstream is in
conf.d/kubeast/streams.conf. tests/streams_test.yaml counts the locations that changed, so an edit of the file that
this no longer matches fails there. gateway.servedByHeader adds X-Kubeast-Gateway: $hostname (the pod's name) after
the server's Content-Security-Policy line; tests/gateway_test.yaml fails on a location with an add_header of its own.
*/}}
{{- define "kubeast.gatewayNginxConf" -}}
{{- $conf := .Files.Get "files/nginx.conf" -}}
{{- if .Values.streams.enabled -}}
{{- $conf = regexReplaceAll `(location ~ \^/api/v1/[^\n]*(?:\(exec/ws\|logs/stream\|logfiles/stream\)|debug-shell/ws)\$ \{\n(?:[ \t]*rewrite [^\n]*\n)?[ \t]*proxy_pass http://)k8s-service;` $conf "${1}k8s-service-stream;" -}}
{{- $nodeShell := `        # A node shell as API clients open it (streams.enabled): to the stream server, kept open while quiet.
        location ~ ^/api/v1/nodes/[^/]+/debug-shell/ws$ {
            proxy_pass http://k8s-service-stream;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection 'upgrade';
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
            proxy_cache_bypass $http_upgrade;
            proxy_read_timeout 3600s;
            proxy_send_timeout 3600s;
        }

` -}}
{{- $conf = replace "        location /api/v1/nodes {\n" (print $nodeShell "        location /api/v1/nodes {\n") $conf -}}
{{- end -}}
{{- with include "kubeast.attachments" . | fromYaml -}}
{{- /* ai.attachments: the two chat routes take bodies up to maxRequestMB; /api/v1/ai keeps 1m (a regex location wins
       over that prefix one). The rest is the /api/v1/ai location's. */}}
{{- $chat := printf `        # The two chat routes with ai.attachments on: bodies up to ai.attachments.maxRequestMB.
        location @body-too-large-chat {
            default_type application/json;
            return 413 '{"detail":"The request body is larger than %d MiB, the most this address takes"}';
        }
        location ~ ^/api/v1/ai/sessions/[^/]+/(chat|floating-chat)$ {
            error_page 502 503 504 = @ai-unavailable;
            client_max_body_size %dm;
            error_page 413 @body-too-large-chat;
            proxy_intercept_errors off;
            proxy_pass http://ai-service;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection 'upgrade';
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
            proxy_cache_bypass $http_upgrade;
            proxy_buffering off;
            proxy_cache off;
            chunked_transfer_encoding on;
            tcp_nodelay on;
            gzip off;
            proxy_read_timeout 600s;
        }
` (int64 .maxRequestMB) (int64 .maxRequestMB) -}}
{{- if not (contains "        location /api/v1/ai {\n" $conf) -}}
{{- fail "ai.attachments: files/nginx.conf has no \"location /api/v1/ai {\" line to put the chat routes' location before" -}}
{{- end -}}
{{- $conf = replace "        location /api/v1/ai {\n" (print $chat "        location /api/v1/ai {\n") $conf -}}
{{- end -}}
{{- if eq (include "kubeast.mcpOAuth" .) "true" -}}
{{- /* mcp.oauth.enabled: the discovery documents at the gateway's root and the OAuth endpoints a client reaches without a
       token, the token ones at the sign-in rate. Off, none of this is in the file. */}}
{{- $oauth := `        # MCP OAuth sign-in (mcp.oauth.enabled): the authorization server's metadata (auth-service), the MCP resource's (ai-service)
        # and the endpoints that take no token, at the sign-in rate.
        # A token made for an OAuth grant (its JWT header starts with the marked characters, anywhere in the Authorization
        # header or the Cookie header) goes to the MCP address only; every other address answers 401. The services' calls
        # between themselves do not pass the gateway, and no location sends on an X-Internal-Token a client sent.
        if ($oauth_token_refused) {
            return 401;
        }
        error_page 401 @oauth-token-not-for-this-address;
        location @oauth-token-not-for-this-address {
            default_type application/json;
            return 401 '{"detail":"A token made for an AI agent sign-in works at the MCP address only"}';
        }
        location = /.well-known/oauth-authorization-server {
            proxy_pass http://auth-service;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
        }
        location ^~ /.well-known/oauth-protected-resource {
            proxy_pass http://ai-service;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
        }
        location = /api/v1/auth/oauth/register {
            limit_req zone=auth_signin burst=20 nodelay;
            limit_req zone=oauth_register burst=5 nodelay;
            limit_req_status 429;
            client_max_body_size 1m;
            error_page 413 @body-too-large-1m;
            proxy_pass http://auth-service;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
        }
        location ~ ^/api/v1/auth/oauth/(token|revoke)$ {
            limit_req zone=auth_signin burst=20 nodelay;
            limit_req_status 429;
            client_max_body_size 1m;
            error_page 413 @body-too-large-1m;
            proxy_pass http://auth-service;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $forwarded_proto;
        }
` -}}
{{- if not (contains "        location /api/v1/ai {\n" $conf) -}}
{{- fail "mcp.oauth: files/nginx.conf has no \"location /api/v1/ai {\" line to put the OAuth locations before" -}}
{{- end -}}
{{- $conf = replace "        location /api/v1/ai {\n" (print $oauth "        location /api/v1/ai {\n") $conf -}}
{{- $zone := "    limit_req_zone $binary_remote_addr zone=auth_signin:1m rate=10r/s;\n" -}}
{{- if not (contains $zone $conf) -}}
{{- fail "mcp.oauth: files/nginx.conf has no auth_signin limit_req_zone line to put the registration zone after" -}}
{{- end -}}
{{- $maps := `    map $http_authorization $oauth_token_in_header { default 0; "~eyJLdWJlYXN0LVRva2VuLVVzZSI6Im9hdXRoIiwiYWxn" 1; }
    map $http_cookie $oauth_token_in_cookie { default 0; "~eyJLdWJlYXN0LVRva2VuLVVzZSI6Im9hdXRoIiwiYWxn" 1; }
    map $uri $oauth_mcp_address { default 0; "~^/api/v1/ai/mcp/?$" 1; }
    map "$oauth_token_in_header$oauth_token_in_cookie$oauth_mcp_address" $oauth_token_refused { default 0; 100 1; 010 1; 110 1; }
` -}}
{{- $conf = replace $zone (print $zone "    limit_req_zone $binary_remote_addr zone=oauth_register:1m rate=6r/m;\n" $maps) $conf -}}
{{- /* A service takes a token made for an OAuth grant, in the Authorization header, only with the services' internal token
       beside it, so no location passes an X-Internal-Token a client sent: each gets an empty one, which nginx does not send. */}}
{{- $conf = regexReplaceAll `(?m)^([ \t]*)(proxy_set_header X-Forwarded-Proto \$forwarded_proto;\n)` $conf "${1}${2}${1}proxy_set_header X-Internal-Token \"\";\n" -}}
{{- end -}}
{{- $moduleLocations := include "kubeast.moduleLocations" . -}}
{{- if $moduleLocations -}}
{{- range $prefix := regexFindAll `(?m)^        location \^~ \S+ \{$` $moduleLocations -1 -}}
{{- $p := trimSuffix " {" (trimPrefix "        location ^~ " $prefix) -}}
{{- if regexMatch (printf `(?m)^[ \t]*location (= |\^~ )?%s \{` (regexQuoteMeta $p)) $conf -}}
{{- fail (printf "a module's contract (files/modules) takes %s, which files/nginx.conf has a location of already" $p) -}}
{{- end -}}
{{- end -}}
{{- $include := "\n\n        # The turned-on modules' locations, made from the api of their contracts (kubeast.moduleLocations).\n        include /etc/nginx/conf.d/kubeast/server/*.conf;\n    }\n}\n" -}}
{{- if not (regexMatch `\n    \}\n\}\n*$` $conf) -}}
{{- fail "files/nginx.conf does not end with its server block's and the http block's closing braces, where the modules' include goes" -}}
{{- end -}}
{{- $conf = regexReplaceAll `\n    \}\n\}\n*$` $conf $include -}}
{{- end -}}
{{- if eq (toString (dig "servedByHeader" false .Values.gateway)) "true" -}}
{{- $conf = regexReplaceAll `(?m)^([ \t]*)(add_header Content-Security-Policy "[^"\n]*"[^\n]*\n)` $conf "${1}${2}${1}add_header X-Kubeast-Gateway $$hostname always;\n" -}}
{{- if not (contains "add_header X-Kubeast-Gateway" $conf) -}}
{{- fail "gateway.servedByHeader: files/nginx.conf has no one-line add_header Content-Security-Policy to put X-Kubeast-Gateway after" -}}
{{- end -}}
{{- end -}}
{{- $conf -}}
{{- end -}}

{{/*
The services that run more than one pod when asked, as a JSON map of their values key to their Deployment's name:
replicas.<key> and autoscaling.<key> (templates/hpa.yaml, templates/checks/replicas.yaml).
*/}}
{{- define "kubeast.scaledServices" -}}
{{- $s := dict "authService" "auth-service" "k8sService" "k8s-service" "sessionService" "session-service" "frontend" "frontend" "gateway" "gateway" -}}
{{- if .Values.ai.enabled -}}
{{- $_ := set $s "aiService" "ai-service" -}}
{{- $_ := set $s "toolServer" "tool-server" -}}
{{- end -}}
{{- toJson $s -}}
{{- end -}}

{{/*
A Deployment's replicas: replicas.<key>, left out while autoscaling.<key>.enabled gives the count to its HPA.
  {{ include "kubeast.replicas" (dict "root" $ "key" "k8sService") }}
*/}}
{{- define "kubeast.replicas" -}}
{{- $hpa := index (.root.Values.autoscaling | default dict) .key | default dict -}}
{{- if not $hpa.enabled -}}
replicas: {{ index .root.Values.replicas .key }}
{{- end -}}
{{- end -}}

{{/* "true" for a whole number: an integer from --set, or a number with no fraction from a values file. */}}
{{- define "kubeast.wholeNumber" -}}
{{- if or (kindIs "int" .) (kindIs "int64" .) (and (kindIs "float64" .) (eq (float64 .) (float64 (int .)))) -}}
true
{{- end -}}
{{- end -}}

{{/*
The most database connections the pods can hold at once: for each service its pool (postgresql.pool.<key>.maxConns)
times its pods while a rollout runs — replicas.<key>, or autoscaling.<key>.maxReplicas while its HPA is on, plus one
(every Deployment's maxSurge 1, kubeast.rollingUpdate) — then the migration pool
(4, dbsession.MigrationPoolMaxConns) and 10 kept for psql and PostgreSQL's 3 superuser slots. Each k8s-service and
auth-service pod adds one: k8s-service's health status lock (services/pkg/pglock) and auth-service's retention lock
(internal/retention, while a purge runs) hold a connection of their own outside the pool, and so does each
session-service pod's chat retention lock (its internal/retention) with retention.chatDays set, the only case it
runs (read with dig, so values without retention render). ai-service and the
ModelConfig controller (one pod, two while it rolls) count with ai.enabled. With streams.enabled (read with dig, so
values without streams render), k8s-service-stream runs the k8s-service image with its pool: streams.replicas pods
plus one while it rolls (its strategy's maxSurge 1). templates/checks/db-connections.yaml, NOTES.txt.
*/}}
{{- define "kubeast.dbConnections" -}}
{{- $services := list "authService" "sessionService" "k8sService" -}}
{{- if .Values.ai.enabled -}}
{{- $services = append $services "aiService" -}}
{{- end -}}
{{- $pool := .Values.postgresql.pool | default dict -}}
{{- $total := 14 -}}
{{- range $key := $services -}}
{{- $pods := int (index $.Values.replicas $key) -}}
{{- $hpa := index ($.Values.autoscaling | default dict) $key | default dict -}}
{{- if dig "enabled" false $hpa -}}
{{- $pods = int (dig "maxReplicas" $pods $hpa) -}}
{{- end -}}
{{- $pods = add $pods 1 -}}
{{- $perPod := int (dig $key "maxConns" 0 $pool) -}}
{{- if has $key (list "k8sService" "authService") -}}
{{- $perPod = add $perPod 1 -}}
{{- else if and (eq $key "sessionService") (gt (int (dig "chatDays" 0 ($.Values.retention | default dict))) 0) -}}
{{- $perPod = add $perPod 1 -}}
{{- end -}}
{{- $total = add $total (mul $pods $perPod) -}}
{{- end -}}
{{- if .Values.ai.enabled -}}
{{- $total = add $total (mul 2 (int (dig "modelConfigController" "maxConns" 0 $pool))) -}}
{{- end -}}
{{- $streams := .Values.streams | default dict -}}
{{- if dig "enabled" false $streams -}}
{{- $total = add $total (mul (add (int (dig "replicas" 1 $streams)) 1) (int (dig "k8sService" "maxConns" 0 $pool))) -}}
{{- end -}}
{{- $total -}}
{{- end -}}
