[English](../configuration.md) | **한국어**

# 설정 (values.yaml)


자주 쓰는 값은 아래 예시에서 확인하세요.

```yaml
global:
  # 릴리스된 차트에는 자기 버전이 이미 들어 있습니다. 다른 빌드를 쓸 때만 지정하세요.
  imageTag: "vX.Y.Z"

# 초기 관리자 계정 — password를 비우면 설치할 때 무작위로 생성합니다
admin:
  email: admin
  password: ""          # 비우면 자동 생성(secret에서 확인)
  enabled: true         # false면 이 계정을 끕니다(아래 "기본 admin 끄기")

# JWT 서명 키 — 비우면 설치할 때 생성해 Secret(kubeast-auth-keys)에 보관하고 upgrade 때 다시 씁니다.
# 직접 관리하는 Secret(키 이름 jwt_private.pem)이 있으면 지정하세요.
# 키는 2048비트 이상의 RSA여야 합니다. 더 작으면 auth-service가 시작하지 않고 멈춥니다. 차트가 만드는 키는 4096비트입니다.
# 토큰 유효 시간은 15분입니다(활동 중이면 UI가 자동 갱신). 셀프 가입과 데모 계정은 기본으로 꺼져 있습니다.
auth:
  signingKey:
    existingSecret: ""
  tokenTTLMinutes: 15
  allowRegistration: false
  bootstrapDemoUsers: false
  passwordMinLength: 12
  # 임시 비밀번호로 로그인할 수 있는 시간(0 = 제한 없음).
  tempPasswordHours: 72
  # Kubeast가 본인인지 다시 묻는 자리에서 로그인이 인정되는 분(0이면 안 묻음).
  recentSignInMinutes: 15
  # 싱글 사인온(oidc.md). 클러스터의 역할 위에 묶음(addon)을 얹어 주는 그룹(oidc.md "그룹에서 얹는 묶음 주기").
  # 그룹 이름이 <접두><클러스터 id>:<묶음>이거나 <그룹>=<클러스터 id>:<묶음>으로 적은 그룹. 둘 다 비면 SSO는 묶음을 건드리지 않습니다.
  oidc:
    clusterAddonGroupPrefix: ""  # "kubeast:addon:"
    clusterAddonGroupMapping: []  # [dev=alpha:dashboard-write]
  # 세션 쿠키 Secure(HTTPS에서만 전송). TLS 뒤(Ingress, Gateway API)에서는 true로 두세요.
  # localhost가 아닌 주소를 plain http로 쓸 때만 false로 바꿉니다. 이때 true로 두면 로그인 쿠키가 버려집니다.
  # true면 로그인 쿠키 이름이 __Host-kubeast.token, false면 kubeast.token입니다(security-audit.md).
  cookieSecure: true
  # 클러스터에는 로그인한 사용자 본인(이메일)으로 impersonation합니다.
  # 최종 판단은 클러스터 RBAC이 하고, K8s audit에 사용자가 남습니다.
  # 등록하는 모든 클러스터에 아래 RBAC을 적용하세요:
  #   helm template kubeast helm/kubeast -s templates/impersonation-rbac.yaml | kubectl --context <cluster> apply -f -
  # 아래 커스텀 역할, Read 프록시, 로그 파일 권한까지 한 번에 적용하려면 다음 명령을 씁니다.
  # 쓰지 않는 템플릿은 건너뜁니다(docs/ko/cluster-requirements.md §1).
  #   scripts/render-target-rbac.sh -f values.yaml -f <그 클러스터 값> | kubectl --context <cluster> apply -f -
  # Kubeast 자격증명에는 ClusterRole kubeast-impersonator만 있으면 됩니다.
  # 이 ClusterRole로 kube-system 네임스페이스도 읽을(get) 수 있습니다.
  # 그 UID로 한 클러스터의 두 번째 등록과, 등록된 클러스터의 kubeconfig를 다른 클러스터 것으로 바꾸는 것을 거절합니다.
  # 이 get이 없는 자격증명은 UID와 중복 검사 없이 등록되고, kubeconfig를 바꿀 때는 먼저 묻습니다.
  # 설치된 클러스터의 k8s-service와 tool-server ServiceAccount도 이 ClusterRole과 kubeconfig Secret 읽기 Role만 받습니다.
  # false면 예전처럼 cluster-admin을 받습니다.
  # auth-service는 그 클러스터의 kube-system 네임스페이스를 읽을(get) 수 있습니다. 그 UID로 같은 클러스터가 kubeconfig로 두 번 등록되는 것을 막습니다.
  # 커스텀 역할(Read/Write/Admin 외)을 클러스터에 부여하면 그룹 kubeast:role:<slug>로 동작합니다.
  # 위 RBAC은 고정 그룹 4개만 impersonate를 허용하므로, 그 그룹을 허용하려면 customRoles에 적으세요.
  # 그 그룹은 항목에 적은 ClusterRole에 묶입니다. 등록 클러스터마다 같은 렌더를 적용하세요:
  #   helm template kubeast helm/kubeast -s templates/impersonation-custom-roles.yaml -f values.yaml | kubectl --context <cluster> apply -f -
  # 항목에 namespaces를 적으면 네임스페이스 범위로 부여하고, 그 네임스페이스마다 RoleBinding으로 묶습니다.
  # Read/Write/Admin이든 커스텀이든 그룹 kubeast:role:<slug>에 똑같이 적용됩니다.
  # Read(kubeast:viewer)는 기본 view라 프록시가 없어 Prometheus와 OpenCost 화면이 거부됩니다.
  # viewerProxyServices에 그 클러스터의 Service를 적으면 그 Namespace에 Role을 만들어 "<service>:<port>" GET만 허용합니다.
  # 다른 Service, POST, NS 범위 부여는 그대로 거부합니다. 클러스터마다 그 클러스터 값으로 적용하세요:
  #   helm template kubeast helm/kubeast -s templates/impersonation-viewer-proxy.yaml -f values.yaml | kubectl --context <cluster> apply -f -
  impersonation:
    enabled: true
    clusterRoles: true
    alertEditor: false  # (alpha) true: Write 그룹에 ClusterRole kubeast:alert-editor(PrometheusRule), alerting.mode b용 (cluster-requirements §1)
    alertReceiverEditor: false  # (alpha) true: ClusterRole kubeast:alert-receiver-editor, 어느 그룹에도 안 묶음, 커스텀 역할용 (cluster-requirements §1)
    userPrefix: ""  # 예: kubeast:user: — 사람의 주소 앞에 붙음. 주소로 묶은 User 바인딩은 적용되지 않게 됨(cluster-requirements §1)
    # kubeast:cache로 읽어 보여 주는 화면은 그 사람이 그것을 list·get할 수 있는지 먼저 묻습니다. 켜면 그 읽기 확인을
    # 그룹 집합마다 한 번 kubeast:group-check:<시작마다 만든 꼬리>로 묻고, 허용 답을 같은 그룹의 모든 사람에게 최대 1분
    # 씁니다(클러스터의 RBAC가 권한을 빼면 RBAC watch가 즉시 지웁니다). 거절은 그 사람으로 다시 묻습니다. 그 확인은 클러스터 감사 로그에 그 이름으로 남습니다. 모든 인가기가
    # 그 이름과 그 사람의 그룹에 허용한 것을 그 사람에게도 허용한다는 조건에 기댑니다. RBAC 앞이든 뒤든 사용자 이름에
    # 따라 답하는 인가기가 있거나, Kubeast가 대신할 수 있는 사용자 이름을 제한한 클러스터는 목록에 넣고, 그 이름은
    # 바인딩하지 마세요(cluster-requirements §1).
    sharedReadChecks:
      enabled: false
      excludeClusters: []  # 사람마다 계속 묻는 등록 클러스터 ID
    customRoles: []
    #  - name: Read
    #    namespaces: [team-a, team-b]
    #    clusterRoles: [view]
    #  - name: sre-readonly
    #    clusterRoles: [view, "kubeast:cluster-reader"]
    viewerProxyServices: []
    #  - {namespace: monitoring, service: prometheus, port: 9090}
    #  - {namespace: opencost, service: opencost, port: 9003}
    #  - {namespace: loki, service: loki, port: 3100}                     # 로그 저장소 Service(cluster-requirements §14)
    #  - {namespace: loki, service: loki-gateway, port: 443, https: true}  # "https:loki-gateway:443", TLS로 닿음
  # 임시 권한 요청 — 기본으로 꺼져 있습니다.
  # 켜면 사용자가 Settings → Cluster access에서, 이미 권한이 있는 클러스터의 더 높은 역할(기본 Write까지)을
  # 사유와 함께 최대 maxHours 동안 요청할 수 있습니다.
  # 관리자(본인 제외)는 Admin → Access requests에서 승인하거나 거절합니다.
  # 승인되면 요청자는 다시 로그인해 그 역할로 들어오고, 시간이 지나면 자동으로 이전 역할로 돌아갑니다.
  # 감사 로그는 access.request.* / access.grant.expire로 남습니다.
  # 클러스터 RBAC이 그 역할의 그룹을 바인딩한 클러스터에서만 효력이 있습니다.
  # viewer만 바인딩한 운영 클러스터에서는 승격돼도 403입니다.
  # roles는 역할을 이름 그대로 적습니다. 기본 역할 이름을 대소문자만 달리 쓴 항목(WRITE)은 그 기본 역할을 뜻합니다.
  accessRequests:
    enabled: false
    maxHours: 8
    roles: [Write]
  # 클러스터가 하나도 없는 사용자에게 "어디서 권한을 요청하나"를 알려 줍니다.
  # 대시보드와 Settings의 "접근 가능한 클러스터 없음" 아래에 보입니다.
  # 한 줄 문구 + http(s) 링크(사내 요청 양식 등)입니다.
  # #이 들어가면 따옴표로 감싸세요(YAML 주석). 비우면 일반 문구만 보입니다.
  accessHelp:
    text: ""
    url: ""
  # 노트북에서 클러스터를 등록하는 일회용 코드입니다. Register cluster → CLI가 코드를 만들고 명령 한 줄을 보여 줍니다.
  # kubeast-cluster-add.sh(/downloads/로 나감)가 대상 RBAC(Register cluster가 보여 주는 것과 같은 글)를 적용하고,
  # 서비스 계정 토큰을 만들고, 그것으로 만든 kubeconfig를 코드와 함께 Kubeast에 넘긴 뒤 창이 등록할 때까지 기다립니다.
  # 스크립트가 부르는 세 경로는 로그인 없이 헤더 X-Kubeast-Register-Code의 코드만 받으므로 켜지 않으면 꺼 둡니다.
  # 꺼져 있으면 그 경로와 CLI 탭은 404입니다. 코드는 무작위 256비트이고 해시로만 저장하며 한 번만 쓰이고
  # ttlMinutes(1~120) 뒤에 만료됩니다. 코드와 함께 보낸 kubeconfig는 등록이 쓰고 나면, 또는 코드가 만료되면 지웁니다.
  # 설치 글을 주려면 auth.impersonation.enabled가 필요합니다. 이 경로들은 출처 주소마다 분당 30회로 셉니다.
  # Ingress나 로드 밸런서 뒤라면 gateway.trustedProxies를 채우세요. 비워 두면 모든 호출자가 한 출처입니다.
  # Register cluster는 이 값과 auth.impersonation.enabled가 모두 켜져 있을 때만 CLI 탭을 보여 줍니다(GET /system/deployment-mode).
  clusterRegisterCodes:
    enabled: false
    ttlMinutes: 15

# EKS: k8s-service와 tool-server 파드가 aws-iam-authenticator를 실행할 때 쓰는 IRSA 롤 + STS 리전
aws:
  irsaRoleArn: ""
  region: ""
# 서비스마다 쓰는 자기 롤(IRSA)이나 다른 클라우드의 워크로드 아이덴티티 주석입니다.
# 감사 S3 싱크는 authService, S3 세션 기록은 k8sService를 씁니다(aws.irsaRoleArn 위에 덮어씀).
serviceAccounts:
  authService:
    annotations: {}   # eks.amazonaws.com/role-arn: arn:aws:iam::<계정>:role/kubeast-audit-sink
  k8sService:
    annotations: {}

# 콘솔 자체 메트릭 — 백엔드 5개가 각자 포트의 /metrics로 Prometheus 메트릭을 냅니다.
# 내용은 요청 수, 지연, 진행 중 요청, 감사 저장소 상태, WebSocket 구독입니다(docs/ko/metrics.md).
# 게이트웨이는 /metrics를 프록시하지 않습니다. prometheus-operator가 있으면 ServiceMonitor를 쓰세요.
# networkPolicy.enabled면 스크레이퍼를 from에 적어 열어 줍니다. 알람 5개는 prometheusRule에 있습니다(AI를 켜면(기본) · 감사 앵커 싱크가 있으면 · 알림 조사를 켜면 하나씩 더).
metrics:
  enabled: true
  serviceMonitor:
    enabled: false
    interval: 30s
    labels: {}            # kube-prometheus-stack: {release: <그 릴리스 이름>}
  networkPolicy:
    from: []
  prometheusRule:
    enabled: false

# 서비스 간 토큰 — k8s-service의 /internal 라우트는 사용자 JWT에 더해
# Secret kubeast-secrets의 INTERNAL_API_TOKEN을 X-Internal-Token으로 요구합니다(차트가 생성·보존).
# 해당 라우트: tool-server의 kubeconfig 조회, auth-service의 validate·invalidate
# 회전하려면 값을 바꾼 뒤 auth-service, k8s-service, tool-server를 롤아웃하세요.
# secrets.existingSecret를 쓰면 그 Secret에 넣으세요.
# 이 토큰과 AI_APPROVAL_SECRET, (알림 조사를 켰다면) ALERT_WEBHOOK_TOKEN은 32바이트 이상이어야 합니다.
# 더 짧으면 그 값을 읽는 서비스가 시작하지 않고 멈춥니다. 차트는 각각 40자로 만듭니다.
# 어떤 서비스도 그 Secret(kubeast-secrets 또는 secrets.existingSecret)을 통째로 읽지 않고, 각자 쓰는 키를 이름으로 받습니다
# (서비스별 목록은 아래 "직접 관리하는 Secret"의 표). 서비스가 쓰지 않는 키는 그 서비스의 환경 변수에 없습니다.
# 직접 관리하는 Secret(secrets.existingSecret, ai.apiKeysSecret, auth.signingKey.existingSecret)은, 예를 들어
# External Secrets Operator가 쓰는 Secret이라도, 파드가 시작할 때 읽고 차트의 checksum 주석은 차트가 그리는 Secret만 셉니다.
# 그 안의 값을 바꾸면 그 서비스의 파드가 다시 시작해야 새 값을 읽습니다. 예:
#   kubectl -n kubeast rollout restart deploy/auth-service deploy/ai-service
# (서명 키는 auth-service, AI 키는 ai-service가 읽고, secrets.existingSecret은 Kubeast 백엔드가 모두 읽습니다.)

# 노드 셸(특권 디버그 파드) — 기본으로 꺼져 있습니다.
# 켜면 전용 네임스페이스와 이미지 허용 목록(첫 항목이 기본)을 씁니다.
# 이미지는 IfNotPresent로 받으므로 버전을 고정하세요(또는 사내 미러 주소). 이미 받은 노드는 레지스트리에 가지 않습니다.
# 빈 목록(images: [])은 어떤 이미지도 허용하지 않아 노드 셸을 모두 거절합니다(목록이 비었다고 알립니다). 끄려면 enabled: false로 두세요.
# 끄면 화면은 노드의 Debug 단추와 Account 페이지의 Node Shell 칸을 그리지 않습니다.
# 셸이 끝나면 그 파드를 지웁니다. 연 k8s-service가 죽으면(메모리 부족, 노드 잃음) 1~2분 뒤에 다른 k8s-service가
# 지우고(표 node_shells), 늦어도 nodeShell.timeoutSeconds(3600)에 끝나며 행은 그 150초 뒤에 지웁니다.
# 45초 동안 데이터베이스에 노드 셸을 적지 못한 k8s-service는 그 셸을 스스로 닫고(데이터베이스 전체가
# 그만큼 멈춰도, 장애 조치 포함), 데이터베이스가 행을 받지 못한 셸은 파드를 만들기 전에 거절합니다.
nodeShell:
  enabled: false
  # 빈 목록(`[]`)은 이미지를 하나도 허용하지 않아 모든 노드 셸을 거절합니다.
  images:
    - docker.io/library/busybox:1.38.0

# Pod 디버그 컨테이너(임시 컨테이너) — 기본으로 꺼져 있습니다.
# 켜면 Pod의 Debug 단추가 그 사람 자격으로 Pod에 컨테이너를 더합니다. 이미지는 이 허용 목록(첫 항목이 기본)에서만 고르고,
# 목록 밖의 이미지는 거절하고, 빈 목록이면 모든 이미지를 거절합니다(끄려면 enabled: false). 쿠버네티스는 임시 컨테이너를 지울 수 없어 Pod가 바뀔 때까지 목록에 남습니다.
# 컨테이너는 root 없이, 더한 capability 없이, RuntimeDefault seccomp로 돌며, 대상 프로그램과 같은 사용자로 돌아 그 프로그램의 환경 변수와 파일(Secret 포함)을 읽고
# 프로그램을 끝낼 수 있습니다. 셸은 열린 뒤 podDebug.timeoutSeconds(3600)에 끝나고, 열리기 전에 창이 떠난 셸은 컨테이너가 뜨면 끝냅니다(그 전에 이 서버가 다시 시작하거나, 이미지를 받는 데 시작 제한보다 오래 걸리거나, 안의 프로그램이 Ctrl-C와 Ctrl-D를 무시하면(편집기 등) 남습니다). 사용자는 Pod가 대상 프로그램에 적어 둔 번호이고, 적어 둔 것이 없으면 65532입니다.
# 키 resource.pod.debug(기본 역할 중 Admin만 가짐)와 클러스터 역할의 pods/ephemeralcontainers patch와 pods/attach create가 필요합니다(docs/ko/cluster-requirements.md).
# 이미지는 IfNotPresent로 받으므로 버전을 고정하세요.
podDebug:
  enabled: false
  images:
    - docker.io/library/busybox:1.38.0
  timeoutSeconds: 3600

# 파드 보안(기본 Pod Security Standards restricted).
# 사용자 네임스페이스를 지원하지 않는 클러스터(커널 6.3 미만)에서는 hostUsers: true로 두세요.
# enabled: false는 securityContext를 두지 않아 uid·fsGroup을 플랫폼에 맡기고, Secret 파일을 0440 대신 0444로 마운트합니다.
# 이때 audit.fileSinkVolume, sessionRecording.spoolVolume·fileVolume에 준 PVC는 uid 65532가 스스로 쓸 수 있어야 합니다(플랫폼이 fsGroup을 넣어 주면 됨 — OpenShift의 restricted SCC는 넣어 줍니다).
podSecurity:
  enabled: true
  hostUsers: false
  readOnlyRootFilesystem: true

# 가용성 — replicas를 2 이상으로 올렸거나 autoscaling의 minReplicas가 2 이상인 Deployment에는 PodDisruptionBudget이 생깁니다(pdb.maxUnavailable, 1 · pdb.enabled: false면 만들지 않음). 판을 올릴 때는 새 파드를 먼저 띄우고, 새 파드가 준비된 뒤에 옛 파드를 멈춥니다(postgres·redis는 옛 파드를 먼저 내리기 시작)
# 그래서 sessionRecording.fileVolume(storage: file)은 k8s-service 파드가 바뀌는 동안 파드 둘이 붙입니다. ReadWriteOnce 볼륨은 한 번에 한 노드에만 붙으니, 노드가 여럿이면 ReadWriteMany 볼륨을 주거나 storage s3·database를 쓰세요(docs/ko/operations.md)
# 프로브 — liveness는 /livez(다른 것은 안 봄), readiness는 /readyz(SIGTERM부터 503, DB는 보지 않음 — 모두가 쓰는 DB가 죽으면 모든 파드가 한꺼번에 빠지므로). DB 상태는 auth-service·session-service의 /health와 k8s-service의 kubeast_audit_store_up에서 봅니다
# podShutdown.preStopSeconds: Service 뒤의 파드는(번들 PostgreSQL과 Redis는 빼고 — 둘은 preStop 기다림이 없고 Kubernetes 기본 종료 유예 30초) 종료 요청 뒤 이 초만큼 더 응답하고(preStop sleep, Kubernetes 1.30 이상. 1.30 아래에서는 0보다 크면 렌더가 멈춤) 그다음 30초 안에 종료합니다(터미널을 맡은 서버는 드레인 대기와 닫기 대기만큼 더). 파드 IP로 보내는 로드 밸런서 뒤라면 로드 밸런서가 떠나는 파드에 새 요청을 그만 보낼 때까지보다 길게 두세요. 게이트웨이는 이 값 대신 gateway.preStopSeconds(아래)를 씁니다. 파드 IP로 보내는 AWS Application Load Balancer 뒤에서는 차트가 게이트웨이에 25초, 대상 그룹에 등록 해제 지연 20초를 줍니다(0.7.8에서 이 값을 손으로 넣었을 때 게이트웨이 파드를 18번 바꾸는 동안 실패한 요청이 없었고, 기본 5초와 기본 해제 지연 300초로는 18번 중 3번에서 요청이 실패했고, 파드 준비 게이트를 켜고 12번 더 바꿀 때는 실패가 없었습니다. 0.7.8 안내대로 넣은 podShutdown.preStopSeconds 25와 ingress.annotations의 지연은 그대로 두어도 되고, 지연은 적은 그대로 남습니다. docs/ko/high-availability.md 참고)
# podStartup.quickReady: Kubeast 서버들(번들 PostgreSQL과 Redis는 빼고)은 시작 확인(startup probe)을 1초마다, readiness를 첫 지연 없이 3초마다 묻습니다. kubelet은 시작 확인이 통과하는 그 순간 readiness를 묻기 때문에, 하나뿐인 파드를 대신하는 새 파드(지워졌거나 노드 드레인으로 내보내진 경우)는 포트를 연 뒤 약 1초에 Ready가 됩니다. false면 0.7.8의 확인 그대로이고(시작 확인은 auth-service · k8s-service · session-service만 5초마다, readiness는 지연 뒤 10초마다) 그때는 받을 파드가 없는 틈이 ai-service · frontend · gateway는 약 6초, 그 세 서비스는 약 1초였습니다
replicas:
  gateway: 1
# 서비스마다 HPA 하나, 기본 꺼짐. k8sService · toolServer를 2대 이상으로 하려면 redis.enabled가 필요(docs/ko/high-availability.md)
autoscaling:
  gateway: { enabled: false, minReplicas: 2, maxReplicas: 3, targetCPUUtilizationPercentage: 80, behavior: {} }
pdb:
  enabled: true
  maxUnavailable: 1
# 터미널과 실시간 로그를 따로 맡는 서버, 기본 꺼짐(docs/ko/operations.md "터미널과 실시간 로그를 따로 맡는 서버")
streams:
  enabled: false
  replicas: 1            # 1 그대로 — 스트림 서버 둘 이상은 아직 지원하지 않습니다
  drainSeconds: 60       # 터미널을 맡은 서버가 교체될 때 열린 터미널을 기다리는 시간(꺼져 있으면 k8s-service)
  preStopSeconds: 10     # k8s-service-stream이 드레인을 시작하기 전에 Service 엔드포인트에서 빠져 있는 시간(preStop sleep: Kubernetes 1.30 아래에서는 streams를, 1.33 아래에서는 0을 렌더가 멈춤)
topologySpread:
  enabled: true
podShutdown:
  preStopSeconds: 5
podStartup:
  quickReady: true
podAnnotations:          # (alpha) 서비스별 파드에 붙이는 annotation(차트 자체 annotation 뒤에 붙음). 키: authService, aiService, k8sService, k8sServiceStream, sessionService, frontend, toolServer, modelConfigController, dashboardsService, gateway, postgres, redis. 값은 문자열(--set 대신 --set-string)
  aiService: {}          # 예: {karpenter.sh/do-not-disrupt: "true"} 또는 {cluster-autoscaler.kubernetes.io/safe-to-evict: "false"}: 채팅 스트림을 쥔 파드를 노드 오토스케일러가 통합(consolidation)하며 옮기지 않게 함(스팟 회수·노드 만료로는 옮겨질 수 있음)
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
resources:               # 컨테이너별 requests / memory limit(전체 목록은 values.yaml)
  aiService:
    requests: { cpu: 100m, memory: 256Mi }
    limits: { memory: 1Gi }
  k8sServiceStream:      # streams.enabled일 때만. 아직 재지 않아 0.8.1의 k8sService 값으로 시작
    requests: { cpu: 100m, memory: 128Mi }
    limits: { memory: 512Mi }
  dashboardsService:     # modules.dashboards.enabled일 때만. 256Mi에서 잰 값: 52개 클라이언트가 1 MiB까지의 대시보드를 쉬지 않고 보낼 때 155Mi. 값 100,000 한도에 가까운 대시보드를 동시에 읽고 내보내고 패치하면 한도에 닿음(OOM kill은 없었음)
    requests: { cpu: 50m, memory: 64Mi }
    limits: { memory: 256Mi }

# Kubeast의 부분(core-and-modules.md)마다 스위치 하나. console은 이 차트가 돌리는 것이라 늘 켜 둡니다. false면 렌더가 멈춥니다.
modules:
  console: { enabled: true }
  dashboards:                      # (alpha) 켜면 게이트웨이 /api/v1/dashboards 뒤에서 dashboards-service(images.dashboardsService)가 돌고, 화면에 Observability > Dashboards와 Explore가 보입니다(dashboards.md)
    enabled: false
    replicas: 1                    # dashboards-service의 파드 수(1 이상). 2 이상이면 pdb.enabled일 때 PodDisruptionBudget이 붙습니다
    autoscaling: { enabled: false, minReplicas: 2, maxReplicas: 3, targetCPUUtilizationPercentage: 80, behavior: {} }  # replicas 대신 CPU 기준 HPA
    trash: { keepDays: 30 }  # 삭제한 대시보드가 "최근 삭제"에 머무는 일수(1 이상). 이후 서비스가 완전히 지웁니다
    aiFeedback: { keepDays: 90 }  # AI 도움의 답에 남긴 평가(정해진 값만, 글 없음)를 이 일수만큼 둡니다(1 이상)
    versions: { keep: 50, maxAgeDays: 30 }  # 대시보드마다 최근 50개 버전과 30일이 안 된 나머지를 두고(0이면 나머지는 두지 않음), 다음 저장 때 지웁니다
    temporary: { enabled: false, maxHours: 168 }  # (alpha) 켜면 새 대시보드를 임시로 만들 수 있고(1~maxHours시간 뒤 끝남), dashboards-service가 끝난 것을 삭제 표시합니다(파드 하나만, 하나마다 감사 행)
    queryPool:                     # (alpha) 모듈과 함께: k8s-service 이미지를 SERVER_ROLE query로 돌리는 k8s-service-query가 게이트웨이 /api/v1/obs/ 뒤에서 돕니다. false면 /api/v1/obs/를 k8s-service로 보냅니다. 업그레이드에서 켜면 Service가 새 pod을 바로 고르므로 pod이 준비될 때까지 /api/v1/obs/는 502입니다(pod이 뜨지 못하면 계속되며 false로 되돌리면 풀립니다)
      enabled: true
      replicas: 1                  # 아래 autoscaling이 켜지면 그쪽이 정합니다. 2 이상(또는 minReplicas 2 이상)이면 pdb.enabled일 때 PodDisruptionBudget이 붙습니다
      resources: { requests: { cpu: 100m, memory: 128Mi }, limits: { memory: 512Mi } }
      autoscaling: { enabled: false, minReplicas: 2, maxReplicas: 3, targetCPUUtilizationPercentage: 80, behavior: {} }
      perPersonPerMinute: 240      # 한 사람이 파드 하나에서 1분에 할 수 있는 Prometheus 읽기 수(넘으면 429)
      storeTimeoutSeconds: 13      # Prometheus로 보내는 즉시·범위 읽기마다 붙이는 timeout으로, 너무 무거운 질의를 Prometheus가 거기서 멈춥니다(Prometheus 자체 query.timeout은 2분). 풀의 저장소 클라이언트가 15초 기다리므로 13 이하이고, 그 전에 저장소가 답해야 합니다
      maxRangeSteps: 11000         # 범위 읽기가 요청할 수 있는 최대 단계 수(범위 ÷ step)로, 넘으면 Prometheus에 묻기 전에 거절합니다(Prometheus 자체 한도는 11,000)
      slowReadSeconds: 5           # 저장소 읽기가 이만큼 느리면 로그 한 줄을 남깁니다(경로·범위·샘플 수·질의 해시, 사람 없음)
      namespaceScope: false        # true면 네임스페이스로 한정된 권한이 풀에서 자기 네임스페이스의 시리즈와 로그 스트림을 읽습니다. 모든 셀렉터에 네임스페이스 매처가 질의의 매처와 나란히 들어갑니다. false면 콘솔의 Prometheus 경로처럼 거절합니다
      logReadsPerMinute: 60        # 그 사람이 읽을 수 있는 대시보드를 위한 로그 읽기를 한 사람이 파드 하나에서 1분에 할 수 있는 수. features.logSearch.perUserPerMinute 대신 씁니다(넘으면 429와 Retry-After). 0이면 그 한도를 씁니다. 풀의 다른 로그 읽기는 콘솔의 한도를 씁니다
      logAuditWindowMinutes: 5     # 한 사람의 대시보드를 위한 같은 로그 읽기와 같은 결과는 이 분마다 k8s.pod.logs.logql 행 하나이고, 창이 끝날 때 묶인 읽기 수를 세는 행 하나를 더 씁니다(0이면 읽기마다 한 행). 풀의 다른 로그 읽기는 읽기마다 한 행입니다
    signalLinks:                   # (alpha) 질의 풀의 신호 연결: 로그 패널 줄 → 트레이스·Pod, 스팬 → 로그·지표·Pod, Pod 서랍의 Traces → 그 서비스의 트레이스(docs/ko/dashboards.md "신호 연결")
      mode: "off"                  # clusters에 없는 클러스터의 모드: "off", "manual", "auto"(콘솔의 트레이스 링크, 로그 라벨, 트레이스 저장소 속성에 manual 규칙을 덮음). off는 따옴표로
      clusters: {}                 # 클러스터 하나의 모드: { <클러스터 id>: "auto" }
      kinds: {}                    # logToTrace, logToPod, spanToLogs, spanToMetrics, spanToPod, podToTraces, exemplarToTrace, spanToAddress를 false로 두면 모든 클러스터에서 그 연결을 끕니다
      manual:                      # manual의 규칙. traceIdPattern은 캡처 그룹 하나, traceUrl은 호스트 뒤의 {{traceId}}(features.tracing.traceUrl과 같음)
        traceIdLabels: []
        traceIdPattern: ""
        traceUrl: ""
        namespaceLabel: ""
        podLabel: ""
        logs: { tags: [], spanStartTimeShift: "", spanEndTimeShift: "", spanIdLabel: "", query: "", title: "" }  # Grafana의 trace to logs: tags [{key, value}], 앞뒤 여유(-2s, 2s), filterByTraceId, filterBySpanId, ${__tags}나 ID 자리 표시가 있는 질의(설치의 로그 저장소 언어: Loki는 LogQL, VictoriaLogs는 LogsQL. 로그 저장소가 다른 종류인 클러스터는 링크가 없고 까닭을 보임)
        metrics: { tags: [], spanStartTimeShift: "", spanEndTimeShift: "", queries: [], title: "" }  # Grafana의 trace to metrics: tags, 앞뒤 여유(-2m, 2m), $__tags나 ${__span.…} 자리 표시가 있는 queries [{name, query}]
        valueLinks: []             # 스팬 속성 값을 링크로: [{attribute, title, url}] 최대 20개. url은 http(s)이고 호스트 뒤에 {{value}}가 한 번, user@ 없음. 누르면 그 값이 그 주소로 나갑니다
  deploy: { enabled: false }       # (alpha) 켜면 화면에 알립니다(MODULES_ON). 게이트웨이 location과 화면은 아직 없습니다
  ci: { enabled: false }           # (alpha) 켜면 화면에 알립니다(MODULES_ON). 게이트웨이 location과 화면은 아직 없습니다

# AI 키 — ai-service 환경변수로만 주입하고 DB에는 저장하지 않습니다.
# 모델 설정(UI/CRD)은 변수 이름(api_key_env)만 가리킵니다.
# api_key_env는 OPENAI/ANTHROPIC/GEMINI_API_KEY, CLAUDE_CODE_OAUTH_TOKEN(claude-code 전용), KUBEAST_AI_KEY_* 중 하나입니다.
# ESO 등으로 만든 Secret이 있으면 apiKeysSecret에 지정하세요.
ai:
  openaiApiKey: ""
  anthropicApiKey: ""
  geminiApiKey: ""
  claudeCodeOAuthToken: ""  # Claude 구독 setup-token(provider claude-code, 개인용). "4. AI 활성화"를 참고하세요
  apiKeysSecret: ""
  model: "gpt-6-luna"
  baseUrlAllowedHosts: []  # 모델 설정의 base_url이 사설 주소(클러스터 안 Ollama, 사내 LLM 게이트웨이)면 여기에 등록하세요
  redaction:
    enabled: true          # 모델로 나가는 글(도구 결과, 로그 분석, 리소스 설명, 플로팅 채팅의 화면)에서 키 이름이나 모양으로 찾은 자격 증명을 가립니다.
                           # Secret의 데이터는 이 값과 상관없이 뺍니다. 화면에는 영향이 없습니다
    pii: false             # true면 이메일 주소와 전화·주민등록·카드 번호도 가립니다
    numbered: false        # (alpha) redaction.pii와 함께: 개인 값 네 종류를 채팅 답·조사마다 종류와 번호로(<PHONE_1>), 그 글자를 담은 쓰기는 거절.
                           # 물은 사람의 채팅 답에는 그 자리에 값이 보임. 끄면 한 글 안의 <EMAIL_n>과 <REDACTED:phone>·<REDACTED:rrn>·<REDACTED:card>, 값 안 보임
    disable: []            # 뺄 규칙: key_name, private_key, url_credentials, authorization, jwt, aws_key, provider_key, email, phone, rrn, card. private_key를 빼면 로그의 <REDACTED:pem> 줄(BEGIN 없이 키 본문 모양인 base64 줄, pem으로 셈)도 가리지 않습니다.
                           # 화면과 감사 로그의 오류 글, debugDump 줄은 enabled와 disable의 값과 상관없이 모든 자격 증명 규칙으로 가립니다
  timelineChanges: true   # (alpha) AI 도구 timeline의 changes 보기(기간 동안 바뀐 것, 값은 읽지 않음)와 그것을 먼저 보라는 채팅 지시를 켭니다
  timelineChangesMore: true # (alpha) 그 보기가 지정한 네임스페이스에서 만들어진 Job, NetworkPolicy·Service 쓰기, 레플리카 수 변경도 답합니다
                             # (causeMode의 사건 요약은 이 값과 상관없이 자기 읽기에서 요청합니다)
                           # (메타데이터만, 호출마다 목록 4~5번 더). 이것만 켜면 아무것도 열리지 않습니다. 끄면 전과 같습니다
  quietChanges: true      # (alpha) 그 보기가 ConfigMap·Secret 쓰기마다 키(이름만)와 앞서 쓴 매니저, 그 객체를 쓰는 실행 중 파드의 워크로드를
                           # 모델이 준 시각에 가까운 순으로 답합니다(원래 읽는 목록에서, 요청 더 없음). 채팅은 전부터 있던 고장을 원인으로
                           # 대기 전에 거기를 봅니다(features.md). 지정한 네임스페이스에서는 kube-state-metrics의 레플리카 수 변화도
                           # 답합니다(Prometheus 구간 조회 한 번). issues는 보기와 상관없이 준비된 엔드포인트가 없는 Service를
                           # 적습니다(NoReadyEndpoints)
  causeQuestions: false    # (alpha) 채팅의 원인 질문 규칙: 답하기 전에 확인할 것과, 원인 확인·이상 없음·알 수 없음 중 하나로
                           # 답하기(features.md). toolResultDetails와 함께 켜기를 권합니다. 그것이 꺼져 있으면 못 찾은 이름의
                           # 결과 글은 여전히 검색을 멈추고 물으라고 합니다. 끄면 전과 같습니다
  faultOnset: true        # (alpha) 채팅과 알림 조사가 고장마다 시작한 때를 말하고, 전부터 있던 고장은 원인과 따로 적습니다.
                           # issues·anomaly_rank는 since·first_seen·background(뒤에 둠)를, timeline의 변경은 symptom_after를 답합니다(features.md).
                           # issues와 anomaly_rank는 고장 난 객체의 상태를 언제부터 아는지 답합니다(features.md). 끄면 전과 같습니다
  causeNaming: false       # (alpha) AI Chat의 답과 조사의 rca 묶음에서 원인을 적는 법: 증상이 보이는 객체가 아니라 잘못된 것을 가진 객체,
                           # 뜻을 한 줄씩 붙인 고장 종류, 서로 다른 원인 모두. 결과로 못 가르는 호출의 양 끝은 원인이 아니라 후보.
                           # k8s_get_resource_yaml은 yamlSpecFirst를 켰을 때처럼 답하고, 가장 큰 원인이 워크로드인데 호출이 그
                           # 워크로드가 읽는 것이 바뀐 것을 보여 주면 한 번 더 묻습니다(모델 호출 많아야 하나)
                           # (features.md, ai-alerts.md). 끄면 전과 같습니다
  edgeGap: false           # (alpha) 호출의 시간이 어디에 쓰였나: resource_graph의 calls에 edge_gaps(앞 구간보다 시간이 늘어난 호출마다
                           # 부른 쪽·불린 쪽 평균과 그 차이, 늘어난 곳, 두 끝의 다른 호출도 늘었는지. 읽기마다 Prometheus 쿼리 4개 더),
                           # traces_get에 trace의 호출을 부른 쪽·불린 쪽별로(더 읽지 않음). 두 끝 사이에서 느려진 호출은 채팅과 조사의
                           # rca 묶음에서 원인 하나 "<부른 쪽> -> <불린 쪽>"(features.md, ai-alerts.md). 끄면 전과 같습니다
  causeCounterCheck: false # (alpha) causeMode와 함께 AI Chat에서: 가설이 주 원인을 대는데 다른 가설이 열려 있거나 확인이 무언가 찾은 답은
                           # 남기기 전에 모델 호출을 하나 더 받습니다. 도구도 답의 글도 없이 주장, 다른 가설, 안 읽은 곳, 결과 조각만
                           # 표식 사이에 넣습니다. refuted나 needs_read면 알림 하나와 한 턴을 더 돌며 두 번의 알림 안에 듭니다(features.md,
                           # ai-alerts.md). 답마다 한 번, API 키와 구독이 같습니다. causeMode 없이는 아무것도 안 합니다. 끄면 호출이 더
                           # 없고 전과 같습니다
  causeBriefPath: true    # (alpha) causeMode와 함께 AI Chat에서: 사건 요약에 질문한 워크로드의 요청 길 절(앞 Service, 부르는 Service의
                           # 준비 파드·NetworkPolicy·Warning 이벤트·바뀐 것. 읽기 2개 더, 도구 결과 길이 안, 기본 12,000자)이 들어가고 가설 규칙이 그 길 위
                           # Service 가설 하나를 요구하며 호출 0으로 닫을 수 있습니다. 읽기를 강제하지 않고 알림도 더하지 않습니다.
                           # causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causePathObjects: false  # (alpha) causeMode와 함께: 지금까지의 결과가 이름으로 댄 증상 길 위 객체(고장 난 파드 앞의 Service, 그것이 부르는
                           # Service와 그 워크로드의 로그, 고장 난 워크로드의 스펙, 결과에 어드미션이 객체를 바꾸거나 거절한 흔적이 있을 때의
                           # 어드미션 웹훅 설정, 이름이 안 풀릴 때의 클러스터 DNS ConfigMap, issue 행이 표시한 객체, 길 위 다른 워크로드의 스펙,
                           # 고장 난 워크로드의 스펙이 읽는 ConfigMap)를 이름으로 셉니다. 그
                           # 종류의 목록 읽기나 같은 종류 다른 객체의 읽기로는 그 축이 읽힌 것이 되지 않고, 답 앞의 알림이 안 연 것을 최대 넷까지
                           # 적습니다. 읽기를 따로 더하지 않으며 답이 받을 수 있는 알림 두 번 안에 듭니다. causeMode 없이는 아무것도 안 합니다.
                           # 끄면 전과 같습니다
  decisiveLines: false     # (alpha) AI Chat이 무엇이 실패했는지 말하는 로그 줄을 쓰인 시각이나 횟수만(컨테이너 첫 1분, 한 번) 보고 제쳐 두지 않습니다. 그 객체가 지금 잘 돈다는 결과나 줄을 설명하는 다른 결과만 그 줄을 제칩니다.
  causeReadScope: false    # (alpha) causeMode와 함께: AI Chat의 답이 서버가 호출 인자와 결과 머리에서 쓴 절로 끝납니다(로그·메트릭·이벤트·
                           # 타임라인·트레이스 읽기마다 무엇을 덮었는지(줄, 구간, 잘림)와 지금 상태 읽기의 횟수). 알림 조사 보고서도 같은 줄로
                           # 끝나고, 규칙 한 줄이 어떤 결과에도 안 보이는 원인 단계는 추정이라고 쓰게 합니다. 호출이나 읽기를 더하지 않습니다.
                           # causeMode 없이는 아무것도 안 합니다. 끄면 절도 규칙도 없고 전과 같습니다. 서버의 절은 답의 마지막 블록이며, `ai.causeNaming`의 덧문단이 있으면 그 바로 앞입니다.
                           # 스트리밍으로 이미 화면에 나간 모델의 가짜 머리 줄은 화면에 남습니다(저장본은 지웁니다)
  causeNoiseGuard: false   # (alpha) causeMode와 함께: AI Chat과 알림 조사의 원인 규칙 뒤에 규칙 세 줄을 붙입니다. 기동 경합이나
                           # 노드 수준의 고장은 주 원인으로 올리기 전에 지금도 이어지는 일과 맞춰 보고, 어떤 줄을 무관하다고 내리려면 그렇다고
                           # 보여 주는 호출이 있어야 하며, 반증을 시도한 호출이 없는 주 원인은 추측이라고 쓰게 합니다. causeCounterCheck도
                           # 켠 채팅은 마지막 모델 호출 네 번을 메모 실행과 그 확인 몫으로 남깁니다(초안을 쓰는 두 호출에서 도구를 거둠). 읽기를 더하지 않습니다.
                           # causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeTraceFirst: false   # (alpha) causeMode와 함께, 클러스터에 트레이스 저장소가 있을 때: 프롬프트가 객체보다 요청을 먼저 보게 합니다
                           # (서비스 이름은 traces_tags, 고장 난 서비스는 traces_search나 traces_compare, 트레이스 하나는 traces_get, 그다음
                           # 트레이스가 가리킨 서비스의 로그와 상태). 24개 도구 안에 traces_tags도 넣습니다.
                           # 요청 길의 증상(실패하거나 느린 요청, 거부되거나 시간 초과된 연결)이면 트레이스 도구의 읽기를 로그가 아닌
                           # 따로 된 축으로 세어, 어떤 호출도 트레이스를 읽지 않았으면 답 전 메모가 트레이스를 짚습니다.
                           # causeMode나 트레이스 저장소가 없으면 아무것도 안 합니다. 끄면 전과 같습니다
  causeLeanNote: true     # (alpha) causeMode와 함께, 채팅에서: 아무 호출도 읽지 않은 축(또는 열지 않은 경로 객체)만 담은 메모는, 초안의 가설 블록이
                           # 닫혀 있고 주 원인이 그 가설 중 cause 상태이며 막힌 가설이 없으면 주지 않습니다. 모든 도구 결과를 다시 보내는 메모
                           # 뒤 실행이 오지 않습니다. 주는 메모(채팅과 경보 조사 모두)와 두 번째 확인의 메모는 독자가 초안을 못 봤다고 알리고
                           # 원인, 사슬, 근거 순으로 답 전체를 다시 쓰게 합니다(경보 조사 보고서는 자기 제목 아래에서 다시 씁니다).
                           # 호출이나 읽기를 더하지 않습니다. causeMode 없이는 아무것도 안 합니다. 끄면 메모는 전과 같습니다
  causeOneNote: true      # (alpha) causeMode와 함께, 채팅과 경보 조사에서: 답 앞의 메모는 최대 한 번(끄면 두 번)이고, 아무 호출도
                           # 읽지 않은 축이나 열지 않은 경로 객체만 있는 메모는 주지 않습니다. 확인이 찾은 것이나 열려 있는 가설이 있을
                           # 때만 메모가 나가며 읽지 않은 축도 그 안에 담깁니다. 두 번째 확인(causeCounterCheck)은 메모를 주지 않았을
                           # 때만 옵니다. 메모마다 모든 도구 결과를 다시 보내는 실행이 하나 더 듭니다. 호출이나 읽기를 더하지 않습니다.
                           # causeMode 없이는 아무것도 안 합니다. 끄면 메모는 전과 같습니다
  causeMetricsFallback: true  # (alpha) causeMode와 함께: Prometheus를 읽지 못하면 답이 그 사실을 한 줄로 말하고, 지연 분위수나 비율은
                           # 제공되는 곳에서 traces_metrics로 셉니다. 규칙 한 줄. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeReverted: true     # (alpha) causeMode와 함께: 사건 브리프가 같은 객체의 같은 필드가 그 뒤 다시 바뀐 변경에 changed_again을 표시하고,
                           # 나중 변경이 앞의 값을 되돌렸으면 reverted도 붙습니다. reverted 변경은 후보를 맨 앞에 올리지 않고, 그 뒤에도 계속되는
                           # 증상의 원인이 될 수 없다는 규칙 한 줄이 들어갑니다(컨테이너가 그 env로 아직 돌고 있으면 예외). 필드도 값도 말하지 않는 쓰기에는 표시하지 않습니다.
                           # causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeShortTail: true    # (alpha) causeMode와 함께: 서로 기대지 않는 읽기는 한 단계에 묶어 부르고, 채팅에서는 끝의 가설 블록을 짧게 씁니다.
                           # 규칙 두 줄. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeValueLight: false   # (alpha) causeMode와 함께, 채팅에서: 값, 순위, 개수를 묻고 원인을 뜻하는 말이 없는 질문은 모드 없이 처리합니다
                           # (브리프, 메모, 도구 상한 없음). causeMode 없이는 아무것도 안 합니다. 끄면 원인 질문은 전과 같이 모드로 갑니다
  causeNoteKeepsForm: true  # (alpha) causeMode와 함께: 답 전체를 다시 쓰라는 메모에, 질문이 정한 답의 꼴(끝줄, 표, 블록)로 끝내라는 한 문장을
                           # 더합니다(보고서용 메모는 그대로). 끄면 전과 같습니다
  causeNoteDraftAtLimit: true  # (alpha) causeMode와 함께, Claude 구독에서: 메모 뒤 실행이 턴 한도에서 멈추면 마감 호출 대신 초안이 답으로
                           # 섭니다. 기록에 note_run_limit. 끄면 전과 같습니다
  windowValues: true      # (alpha) 지난 N분 동안의 값은 그 구간 전체를 한 번에 센 값 하나(instant 질의)이고, 분위수·비율은 Prometheus
                           # 히스토그램·카운터가 있으면 그것으로 세며 트레이스의 분위수는 근사값입니다. 프롬프트 세 줄은 AI Chat에, 도구 설명 둘은 AI Chat과 알림 조사에 붙습니다. 끄면 전과 같습니다
  windowValuesScoped: true  # (alpha) windowValues와 함께: 구간 값을 그 구간의 최고점(range 최고점이나 max_over_time), 순위(나눌 레이블을 by에 남김),
                           # 지금의 CPU·메모리(get_pod_metrics, get_node_metrics)와 구분하고, 질문이 말한 출처로 셉니다.
                           # windowValues 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeNoteTargetOnly: true  # (alpha) causeMode, causeOneNote와 함께: 주 원인을 의심하는 점검이나 주 원인이 없거나 원인이 아니거나 둘인 가설 블록에만
                           # 메모를 줍니다. 거른 종류는 메모가 없으면 note_skipped에, 메모가 서면 note_dropped에 남습니다. causeOneNote 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeNoteKeepDraft: true  # (alpha) causeMode와 함께: 확인한 것이 원인, 원인에서 증상까지의 사슬, 그 객체에서 무엇이 잘못됐는지를 바꿀 때만 메모가 답 전체를
                           # 다시 쓰게 하고, 아니면 KEEP_DRAFT 한 단어만 쓰게 해 초안이 답으로 섭니다(기록 note_kept). 보고서용 메모는 그대로. 끄면 전과 같습니다
  causeToolDiscovery: true  # (alpha) causeMode와 함께: metrics_query가 뽑히면 metrics_names·metrics_labels, traces_search엔 traces_tags,
                           # logs_query엔 logs_labels를 제공되는 경우에 한해 도구 상한 24개 밖으로 함께 줍니다(최대 3개). causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeQuestionWider: false  # (alpha) causeMode와 함께: 원인을 묻는 말을 더 넓게 봅니다(병목, 책임, 주범, 무엇 때문, 유발, 탓, "느리게 만드는" 같은 말과 영어 꼴).
                           # 값·순위를 묻는 질문은 이 말들로 모드를 켜지 않고, 문장 첫머리의 명사("Scale-up of web is stuck")는 변경 요청으로 보지 않습니다.
                           # causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeNoteTurns: true    # (alpha) causeMode와 함께, Claude 구독에서: 메모, 주 원인 점검, 한 번 더 묻기가 Claude Code가 세는 대로 센 남은 턴을 받고
                           # 메모 뒤 실행도 그 턴으로 제한됩니다. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeTimeMatch: true    # (alpha) causeMode와 함께: 원인은 증상보다 먼저 시작한다는 규칙을 더하고, 끝난 것은 남긴 것이 아직 있지 않으면(컨테이너는 다시 시작할 때까지 env를
                           # 그대로 씁니다) 앞 사건으로 적게 하며, 가장 새 실패와 아직 남은 가장 새 변경을 읽고 그 변경을 가설로 재게 하고, 변경은 물은 실패가 시작된 때와 견주게 하며, 빈 로그·Running 파드·빠른 스팬은 자기 자원 지표가 비정상인 워크로드를 배제하지 못한다고 말합니다. 점검 cause_ended가 끝난 실패를 알립니다. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  windowValuesGaugeAverage: true  # (alpha) windowValuesScoped와 함께: 구간의 순위는 구간 평균으로 냅니다(게이지는 avg_over_time, 카운터는 rate). 최고점은 질문이 물을 때만 읽고,
                           # 지금 값을 물으면 지금 값이 답입니다. windowValuesScoped 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeDefectNamed: true  # (alpha) causeMode와 함께: 원인 객체에서 무엇이 잘못됐는지는 거기서 틀린 값(env 값, 명령, 프로브, 한도, 포트, DNS 설정, 없는 키를 가리키는 참조)으로 말하게 하고,
                           # 그 값이 낳은 것은 원인에서 증상까지의 사슬로 적게 합니다. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  alertWhyOrder: true     # (alpha) 채팅 프롬프트가 알림이 왜 안 왔는지를 순서대로 가리게 합니다: 규칙이 울리나, 무음, 그다음 Alertmanager 설정에서 읽은 억제·경로.
                           # 원인은 그 규칙이고 설정을 담은 ConfigMap이 아닙니다. causeMode가 필요 없습니다. 끄면 전과 같습니다
  issuesEndedByObject: true # (alpha) causeDiscovery와 함께: 이벤트만 만든 issues 행이 목록에 없는 Pod·Node·Deployment·StatefulSet·DaemonSet·PersistentVolumeClaim에 대한 것이면 끝난 것으로 봅니다
                           # (timing.still no, background stopped, ended_because gone). ReplicaSet 행은 소유 Deployment의 더 새 리비전이 있고 모자란 파드가 없거나(superseded) 복제 수가 0이면(scaled_to_zero)
                           # 끝난 것입니다. 1분이 안 된 이벤트는 대상이 없어진 것으로 읽지 않습니다(목록을 읽은 뒤 생겼을 수 있음). 읽을 수 없는 목록은 아무것도 바꾸지 않습니다. 끄면 전과 같습니다
  silenceScopeAll: true   # (alpha) alerts_list silences=true가 범위 all인 무음(클러스터를 이름 짓지 않아 이 클러스터의 알림도 막음)을 이 클러스터의 것으로 세고, 행마다 applies_here를 적습니다
                           # (범위 pattern인 무음도 같습니다. k8s-service는 이 클러스터의 레이블 값이 패턴과 맞을 때만 그것을 목록에 올립니다). 끄면 전과 같습니다
  alertWhyTiming: true    # (alpha) alertWhyOrder와 함께: 그 줄 끝에 한 문장을 더합니다. 모든 알림에서 실패하는 수신처라도 그 실패가 이 알림이 그치기 전부터 이어졌을 때만 늘 있던 고장이고, 이 알림이 왜 안 왔는지는 그 알림의 마지막 발송 시도(Alertmanager 로그)나
                           # 마지막 알림이 그친 때를 무음 시작이나 억제하는 알림의 시작과 견주어 대며, 범위가 all·pattern이거나 이 클러스터인 무음은 매처가 알림의 레이블과 맞으면 그 알림을 막습니다.
                           # alertWhyOrder 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  latencySourceFind: false # (alpha) windowValuesScoped와 함께: 추이 글 뒤에 한 문장을 더합니다. 질문이 출처를 말하지 않았다면 서비스의 지연 분위수는 _bucket 히스토그램 중 그 서비스 레이블이 붙은 것을 먼저 찾아 읽고, 지표 이름 하나만 보고
                           # 히스토그램이 없다고 말하지 않으며, 트레이스 표본의 최댓값은 분위수가 아니고, 히스토그램이 여럿이면 각 값과 이름을 적고 답으로 한 것을 말합니다.
                           # windowValuesScoped 없이는 아무것도 안 합니다. 도구 설명은 그대로입니다. 끄면 전과 같습니다
  endedAcrossTools: true  # (alpha) causeDiscovery·issuesEndedByObject와 함께: anomaly_rank의 발견(issues 점검의 것, 그리고 읽은 파드 목록에 없고 마지막 기록이 1분보다 오래된 파드의 restarts·crash_reasons 발견)과
                           # 없어진 Pod·ReplicaSet에 대한 timeline 이벤트 행이 ended_because를 말하고, 발견은 background stopped가 됩니다. 두 도구 설명이 그 뜻을 말합니다. timeline 행의 표시는 이름공간 10개 이하의 목록을 3초 안에 읽을 때만 하고, 넘으면 표시 없이 전과 같이 답합니다. 나머지 둘 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  changeLimitEffect: true # (alpha) timeline의 변경 보기가 컨테이너 자원(limits·requests)을 바꾼 롤아웃 행에 limit_effect를 답니다: 새 ReplicaSet의 파드가 롤아웃 뒤에 잰 값을 클러스터의 Prometheus에서 그 사람 권한으로 읽어
                           # (CPU 스로틀 비율, 메모리 working set 최고점과 한도의 비, 마지막 종료가 OOMKilled인 컨테이너의 재시작 수) 앞 ReplicaSet의 같은 길이 구간 값과 나란히 적습니다.
                           # 이런 행 최신 3개까지, 질의는 나란히 질의당 2초·합계 3초, 읽지 못하면 limit_effect_not_read에 까닭을 적습니다(파드 계열 없음, Prometheus 없음, 이름공간으로 묶인 권한은 namespaceScopedReads가 꺼져 있으면 읽지 않음). 자원이 바뀐 컨테이너만 잽니다. symptom_after는 그대로입니다. 끄면 전과 같습니다
  metricsAbsentPrometheus: true # (alpha) 사용량 읽기가 metrics-server를 못 찾았는데 클러스터에 답하는 Prometheus가 있으면, 답이 Prometheus가 연결돼 있다고 말하고 컨테이너 CPU·메모리·스로틀을 그 컨테이너 시계열에서 metrics_query로 읽으라고 합니다
                           # (이름은 metrics_names로, 요청·한도는 k8s_describe_resource로). 글에 지표 이름이나 숫자는 없습니다. Prometheus가 없으면 글은 전과 같습니다. 끄면 전과 같습니다
  metricNameParts: true   # (alpha) 밑줄이나 공백이 든 패턴으로 metrics_names를 부르면, 패턴 전체가 맞는 이름 다음에 조각이 모두 순서대로 든 이름도 줍니다(k8s-service가 저장소의 이름 전체에서 거르며 limit은 그대로). 패턴은 복수형 어미를 떼고 찾아 단수와 복수 이름을 모두 찾습니다. limit에서 잘린 목록은 앞 낱말마다 몇 개씩 담고, 안 보이는 이름이 몇 개인지를 앞 낱말별로 알리고, 목록에 없는 이름이 저장소에 없는 이름은 아니라고 말합니다.
                           # 하나도 못 찾으면 이 검색이 이름 글자를 맞추는 것이라 시계열이나 그 내보내는 쪽이 없다는 뜻이 아니라고 말합니다. 끄면 전과 같습니다
  causeNoNote: true       # (alpha) causeMode와 함께: 답을 남기기 전에 축·확인·열린 가설에 대한 노트를 주지 않습니다. 첫 실행의 초안이 답입니다(API 키·Claude 구독의 AI Chat, 경보 조사). causeEndedNote와 causeClosingJson의 노트는 따로여서 그대로 옵니다. 노트를 꾸미는 값들(causeLeanNote, causeOneNote, causeNoteKeepsForm,
                           # causeNoteDraftAtLimit, causeNoteTargetOnly, causeNoteKeepDraft, causeNoteTurns)은 값 그대로 두고 노트가 안 오는 동안 아무것도 안 합니다. 원인 기록의 note_gate가 no_note를 말하고(causeNoteTurns와 함께), 줄 수 있는 노트가 없으면 causeCounterCheck의 두 번째 확인과 causeNoiseGuard의 턴 예약도 아무것도 안 합니다. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeEndedNote: false    # (alpha) causeNoNote와 함께: 남는 노트 하나. 초안의 주 원인을 그 답의 호출들이 끝난 것으로 표시했으면(그 원인·파드·ReplicaSet에 대해 issues·anomaly_rank·timeline 행이 ended_because나 background stopped를 말하고, 그 호출들의 행 가운데 지금 실패 중이라고 보이는 것이 없음) 한 번 돌려보내 지금 실패하는 것을 대거나 끝난 실패가 왜 원인인지 말하게 합니다.
                           # 지금 실패하는지 확인해 실패하면 그 호출을 대고 답을 유지하게 합니다. AI Chat과 경보 조사 모두 해당합니다. 이를 위해 읽는 것은 없습니다. 노트가 올 수 있는 동안 원인 질문의 답은 실행이 끝날 때까지 붙잡히고(causeNoNote 전과 같음), causeNoteKeepDraft·causeNoteKeepsForm·causeNoteDraftAtLimit·causeNoteTurns가 이 노트에 적용됩니다. causeNoNote 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeClosingObject: true # (alpha) causeMode와 함께: AI Chat의 원인 질문 모드 규칙(경보 조사는 아님)에 한 줄을 더합니다. 질문이 원인 하나를 대는 닫는 줄이나 객체를 요구하면 그 객체는 글이 묻는 말의 답으로 대는 객체이고 질문이 묻는 종류의 것이며, 곁에서 찾은 다른 고장은 글에만 적고 가설 블록은 항목을 그대로 둡니다.
                           # 글에 객체·이름·결과는 없습니다. causeMode 없이는 아무것도 안 합니다. 끄면 전과 같습니다
  causeEvidenceVerbatim: true # (alpha) AI Chat의 일반 시스템 프롬프트에서 Prometheus 줄 뒤에 한 줄을 더합니다(값·순위 질문도 받고 원인 질문은 한 번 받습니다). 답이 증거로 대는 줄은 결과에 있는 그대로, 그 이름·따옴표·문장부호까지 옮기고 name=value 꼴이나 모델의 말로 고쳐 쓰지 않습니다.
  causeClosingJson: true # (alpha) causeMode와 함께, AI Chat만: 답을 JSON으로 달라는 요청으로 알아본 질문(JSON이라는 말과 답의 꼴을 정하는 말이 한국어나 영어로 함께 있는 것: "answer in JSON", "JSON으로 답해줘", "JSON only". JSON 오류를 묻는 질문, nightly-report-json 같은 이름, 코드, "not JSON" 같은 거절, JSON이 실패하거나 오류라고 말하는 절이나 무언가를 JSON으로 설명하기만 하는 절, 뜻이 분명하지 않은 것은 해당 없음)에는 파싱되는 끝 JSON 객체나 배열이 있어야 합니다. 파싱되는 것이 없는 초안(hypotheses 블록은 뺌)은 서버의 말(없음, 또는 어디서 파싱이 안 됨)과 함께 한 번 돌려보내고, JSON이라는 말만 있는 질문은 파싱이 안 되는 객체의 노트만 받고 객체가 없다는 노트는 받지 않습니다. 어느 노트 뒤의 실행이 객체를 쓰지 않았거나 아무것도 쓰지 않았는데 초안에는 객체가 있었으면 그 초안이 답이 되고, API 키에서 노트 뒤 호출이 실패해도 그렇습니다. 제외한 가설은 끝 JSON 객체 앞에 놓이고, causeReadScope의 읽은 범위 절은 그 뒤에 붙으므로 그때는 답이 객체로 끝나지 않습니다. 켜면 JSON을 말한 질문의 답은 실행이 끝날 때까지 붙잡히고, 객체 노트는 `causeNoNote`와 노트 수 밖의 노트 한 번이라 한 턴에 노트가 최대 둘이며 KEEP_DRAFT를 허용하지 않습니다. `causeNoNote`를 끄고 `causeNoteKeepDraft`를 켜면 축 노트 뒤 실행이 KEEP_DRAFT를 쓸 때 객체가 파싱되지 않는 초안이 그대로 남습니다.
  causeEndedFirst: false # (alpha) causeEndedNote와 함께: 끝남 검사가 노트를 주지 않는 조건(모델 호출 부족·도구 없음·마지막 호출 실패)보다 앞에서 돌고(기록의 `ended_missed`는 끝난 주 원인을 찾았는데 모델 호출이 없던 경우이고, 순서 바뀜은 경보 조사 기록에도 닿습니다), Claude 구독에서는 AI Chat의 첫 실행이 두 턴 일찍 멈추고(기록의 `reserve_cut`이 거기서 멈췄음을 말합니다) 거기서 멈춘 실행은 도구 없이 초안을 써서 노트가 쓸 호출을 가집니다.
  causeJsonQuotes: true # (alpha) causeMode와 함께: AI Chat의 일반 시스템 프롬프트에서 증거 줄 뒤에 한 줄을 더합니다. 결과의 줄을 JSON 문자열에 옮길 때 큰따옴표와 역슬래시를 이스케이프해 끝 객체가 파싱되게 합니다.
                           # 글에 객체·이름·결과는 없습니다. 원인 모드는 필요 없습니다. 끄면 전과 같습니다
  causeJsonFirst: true # (alpha) causeClosingJson과 함께(causeNoNote도 켜야 다른 노트가 먼저 오지 않고, causeEndedFirst도 켜야 남은 턴이 요청 수로 셈): 노트 뒤의 실행이 초안에 있던 끝 객체를 쓰지 않으면 모델 호출이 둘 이상 남은 동안 객체 노트를 먼저 주고, 그 노트가 올 수 없을 때만 초안이 답으로 남습니다.
  causeClosingLabel: true # (alpha) causeMode와 함께: AI Chat의 원인 질문 모드 규칙(경보 조사는 아님)에 한 줄을 더합니다. 질문이 목록에서 객체가 어떻게 고장 났는지의 라벨을 고르라 하고 딱 맞는 것이 없으면, 대는 객체의 고장에 가장 가까운 라벨을 고릅니다. 고장을 뜻하지 않는 라벨은 고장 난 객체를 대지 않는 답에만 씁니다.
  causeEndedSaid: false # (alpha) causeEndedNote와 함께: 끝난 주 원인에 대한 초안 자신의 문장이 이미 끝났다고 말하면(영어·한국어 고정 낱말 목록) 끝난 노트를 주지 않습니다.
  anomalyWorkloadPeaks: true # (alpha) anomaly_rank의 지표 점검(재시작, 메모리 한도 근접, CPU 스로틀)을 그 파드를 가진 워크로드 단위로 비교합니다(파드 중 최고값, 재시작은 파드 합계도 봄, 소유자가 없는 파드는 그 파드). 스로틀 비율은 5분 구간이 5분 연속으로 문턱을 넘은 가장 높은 값도 세고, 아무것도 못 찾은 점검은 가장 높은 값 세 개(`highest`)를 보이며, 앞 창과 달라진 CPU·메모리 한도가 있는 워크로드는 `limit_changes`로 알립니다. 목록에서 잘린 발견은 점검 이름별로 `findings_cut_by_check`에 셉니다. 문턱은 그대로입니다.
  causeAnswerShort: true # (alpha) causeMode와 함께: AI Chat의 원인 질문 모드 규칙(경보 조사는 아님)에 한 줄을 더합니다. 원인과 그것을 보인 호출을 한두 문단으로, 근거는 그것을 가장 잘 보인 호출 하나에 한 줄씩 최대 네 줄로 쓰고, 묻지 않으면 고치는 명령은 쓰지 않습니다. 닫는 블록과 JSON은 규칙대로입니다.
  causeCurrentStateFirst: true # (alpha) causeMode와 함께: AI Chat의 원인 질문 모드 브리프에서 후보마다 파드를 지금 상태 표로 보입니다(최대 여섯 줄: 준비 수, 상태, 노드. 파드 묶음은 개수와 재시작한 수). 브리프가 이미 읽은 resource graph에서 가져오며 읽기는 늘지 않습니다.
  emptyResultWhy: true # (alpha) metrics_query와 logs_query의 빈 답에 한 줄(`empty_why`)을 붙입니다. metrics_query는 질의가 이름 댄 지표의 시리즈가 저장소에 있는지(읽기 한 번 더), logs_query는 줄 필터나 선택자만으로 아무것도 안 맞았을 수 있는지를 읽은 창과 함께 말합니다.
  toolResultsCompact: false # (alpha) JSON인 도구 결과를 모델에게는 키와 순서는 그대로, 들여쓰기 없이 한 줄로 보냅니다. 모델 길이에서 자르는 결과에 더 많이 들어갑니다. 화면, 저장된 메시지, `ai.toolResultsJSON`의 꼴은 전과 같습니다. 원인 기록에는 결과들·첫 요청·답의 콘솔 링크가 차지한 양(`result_chars`, `input_parts`, `answer_links`)도 숫자로만 남깁니다.
  emptyResultKube: true # (alpha) emptyResultWhy와 함께: 빈 지표·로그·트레이스 답의 `empty_why` 줄이 질의가 대는 네임스페이스와 파드를 그 사람으로 클러스터와 맞대어 봅니다. 클러스터에 없는 네임스페이스(읽을 수 있는 비슷한 이름과 함께), 없는 파드(지금 같은 워크로드의 파드와 만든 시각과 함께), 선택자가 namespace라고 썼는데 저장소가 k8s_namespace_name으로 라벨을 다는 경우. 그 사람이 읽을 수 없는 네임스페이스는 이름을 말하지 않습니다.
  emptyResultWhyRead: true # (alpha) emptyResultWhy와 함께: `empty_why` 줄이 저장소를 한두 번 더 읽어(각 2초 안, 그 사람으로) 어느 쪽인지 말합니다. 지표 이름이 없음(이름 일부를 가진 이름 최대 셋을 후보로), 선택자가 지금 아무것도 안 맞음(지표가 가진 라벨), 선택자는 모두 맞는데 뒤의 비교나 조인이 다 지움, 로그 선택자가 흐름에 안 맞거나 줄 필터가 모든 줄을 지움, 질의의 트레이스 속성이 그 창의 목록에 없음. logsearch·traces_search·traces_metrics도 이 줄을 받습니다. 확정하는 문장은 셈이 말해 줄 때만 씁니다. 아무것도 안 맞은 선택자(로그 선택자, 빈 `metrics_labels`·`logs_labels` 답 포함)에는 없는 라벨과 그 라벨에 없는 값을, 실제 있는 값과 함께 말합니다(8개까지는 전부, 더 많으면 가장 가까운 5개와 전체 수). 라벨 이름을 한 번, 값은 라벨 둘까지만 더 읽습니다.
  storeWarnings: true  # (alpha) metrics_query가 지표 저장소가 일부 데이터를 빼고 답했다고 알린 경고(부분 응답)를 `store_warnings`로 최대 두 줄·줄당 200자에 "일부 자료일 수 있음"이라는 말과, 그 수나 "없다"에 기대는 답이면 한 번 알리라는 말을 함께 붙입니다. 저장소가 경고를 안 보낸 답은 전과 같은 바이트입니다.
  traceInsights: true     # (alpha) 클러스터에 트레이스 저장소가 있을 때: traces_search가 group "exceptions"를 받고(조건에 맞는 트레이스
                           # 최대 10개를 열어 실패한 스팬을 서비스·스팬 이름·실패 내용별로 세고 읽은 것 중 가장 이른·늦은 실패 시각과 표본 트레이스 ID를 붙임. 읽지 못한 트레이스는
                           # 빼고 traces_unread로 셈) traces_compare가 slow_trace_id와 base_trace_id를 받습니다(두 트레이스를 서비스·스팬
                           # 이름별로 비교). 사람 권한으로 읽고 마스킹하며 새 도구는 없습니다. 트레이스 저장소가 없으면 아무것도 안 합니다.
                           # 끄면 전과 같습니다
  alertRouting: true      # (alpha) features.alertStore와 함께: alerts_list가 routing=true를 받아 저장소가 알림을 어디로 보내는지 읽습니다(라우팅 트리,
                           # 리시버의 이름·종류와 목록에 있는 비밀 아닌 설정. 비밀번호·토큰·키·URL은 읽지 않음. 알림 이름과 레이블을 주면 그 알림이 타는 라우트).
                           # 그 안의 메일 주소는 ai.redaction.pii를 켜지 않으면(기본 꺼짐) 모델 제공자에게 그대로 전달됩니다.
                           # 설정의 구조는 30초 동안 두고, 알림 이름이나 레이블을 주면 이 클러스터의 알림과 무음을 호출마다 읽습니다.
                           # 알림 조회 한도는 한 번으로 셉니다. 끄면 도구와 요청은 전과 같습니다
  serviceKnowledge: false # (alpha) MCP 클라이언트와 floating chat의 describe에도 그 줄이 나옵니다. serviceKnowledge.enabled가 있어야 합니다(없으면 렌더가 멈춥니다): 워크로드나 파드의 k8s_describe_resource 답이
                           # 작성자와 SLO 리소스 작성자가 적은 소유자, 등급, 수명 단계, 런북, SLO를 표시한 한 줄로 시작합니다. k8s-service를
                           # 부른 사람 신원으로 읽고(3초. 답이 없으면 describe는 전과 같음. 줄은 1,000자 이하이고 안 들어가는 SLO는 빼고
                           # 뺐다고 적음) 채팅과 조사 지침이 그 줄을 읽는 법을 적습니다.
                           # 끄면 전과 같습니다
  causeDiscovery: true    # (alpha) 처음 보인 고장 너머의 원인: issues와 anomaly_rank에 Service 행(여러 앱의 파드를 고름, 선언되지 않은
                           # 대상 포트, 마지막으로 적용한 것과 다른 셀렉터. Services 목록 한 번)과 행마다 timing, 네임스페이스를 준
                           # issues에 행마다 그 무렵 바뀐 것(24시간 changes 보기, NetworkPolicy 목록 한 번), logsearch와 logs_query에
                           # 같은 모양 줄 묶음, k8s_check_service_connectivity에 Service의 경로와 broken_at(각각 파드 읽기 한 번), 채팅은
                           # 원인 질문에서 이것들을 읽습니다. 규칙 카드 둘이 바뀜(features.md). 끄면 전과 같습니다
  causeMode: true         # (alpha) true면 AI Chat에서 왜 안 되는지·왜 느린지·근본 원인·무엇이 잘못됐는지를 묻거나 클러스터·네임스페이스의
                           # 문제를 찾아 달라는 질문과 모든 알림 조사: "호출은 적게, 한 소스로, 검색을 멈추고" 줄을 빼고 여러 곳에서
                           # 근거를 모으라는 짧은 규칙, 읽기 도구 24개 이하, 호출마다 읽은 곳을 코드가 셈, 답 전에 한 번 어느 호출도 읽지
                           # 않은 곳을 모델에 알림(모델 호출 하나 이상 더, 그 답은 다 쓴 뒤에 나옴). 저장된 답은 usage(cause_axes)에,
                           # 조사는 result에 남깁니다. k8s_find_resource의 못 찾음 답은 일이 아니라 그 검색이 끝났다고 말합니다.
                           # 도구 결과는 모델이 따로 정하지 않았으면 12,000자까지 읽고, issues는 그 안에 요약·근원 후보·워크로드별
                           # 증상 차례로 답합니다(features.md, ai-alerts.md). 채팅의 사건 요약은 timeline의 changes 보기를 읽고,
                           # 그래서 k8s-service가 그 경로에 답합니다. 이 경로는 언제 무엇이 바뀌었는지만 답하고 값은 답하지 않으며,
                           # 물어본 사람으로 읽습니다. 모델에는 timelineChanges를 켰을 때만 그 보기를 줍니다. 요약이 이름을 정한
                           # 네임스페이스를 읽을 때는 timelineChangesMore의 목록도 요청합니다.
                           # 끄면 전과 같습니다. 차트는 켜 두고, Compose는 꺼 둡니다(ai-service·tool-server·k8s-service의 AI_CAUSE_MODE는 직접 정하지 않으면 거기서 false)
  refuseRepeatedReads: true # (alpha) true면 채팅 답·조사 하나 안에서 같은 도구·같은 인자의 읽기를 앞 호출이 답한 지 60초 안에 또 하면
                             # 실행하지 않고 그 결과가 어디 있는지 모델에 알려 줍니다. 끄면 전과 같습니다
  toolResultDetails: true # (alpha) true면 도구 결과에 잘린 답의 "M of N", 범위를 정하지 않았을 때 읽은 시간 범위, 빈 결과의 까닭,
                           # 가리키는 오브젝트의 콘솔 경로를 이미 가진 것만으로 붙입니다(features.md). traces_metrics는 창 시작보다
                           # 앞 시각의 점을 남기고 몇 개인지 알립니다. k8s_find_resource는
                           # 네임스페이스 이름도 찾고, 조사 프롬프트의 한 줄이 빈 검색으로 조사를 끝내지 않게 합니다(ai-alerts.md).
                           # 끄면 전과 같습니다
  findNamespaces: true    # (alpha) true면 라벨도 네임스페이스 하나도 아닌 k8s_find_resource 검색이 아무것도 못 찾았을 때 네임스페이스
                           # 이름도 찾고(네임스페이스 목록 하나 더), 찾은 네임스페이스 안을 나열하라고 말합니다. 나머지 답은
                           # toolResultDetails가 꺼졌을 때 그대로입니다(그 스위치는 이미 이렇게 합니다, features.md). 끄면 전과 같습니다
  askOnceMore: false       # (alpha) true면 AI Chat이 도구를 하나도 부르지 않고 읽겠다고만 한 답에 한 번 더 묻습니다. 아직 아무것도
                           # 읽지 않았다고 알리고 chat.maxSteps 안에서 도구 반복을 이어 갑니다. Claude 구독은 Claude Code를 한 번 더
                           # 실행하며 providers.claudeCode.maxTurns의 남은 턴 안에서 돕니다(features.md). 끄면 전과 같습니다
  pastHints: true         # (alpha) true면 이벤트가 하나도 없거나 PolicyViolation 이벤트만 있는 답이 더 앞을 읽을 로그 질의와 지표를
                           # 알려 주고, 줄이 하나도 없는 Pod 로그 답이 그 로그의 줄이 언제부터 언제까지인지 말하며, issues가
                           # PolicyViolation을 맨 뒤에 둡니다(features.md). 끄면 전과 같습니다
  logReadWhole: true      # (alpha) true면 k8s_get_pod_logs가 로그 전체를 한 줄씩 읽고(많아야 64 MiB, 1,000,000줄, 20초, 넘으면 최신 줄을 더 읽음)
                           # 읽은 범위, 오류 먼저 줄 모양마다 처음과 마지막 시각, 최신 줄을 답합니다. grep은 로그 전체에서 세고 처음과
                           # 마지막 맞은 줄을 줍니다(features.md). false면 전처럼 많아야 마지막 2,000줄입니다. 차트는
                           # 켜 두고, Compose는 꺼 둡니다(AI_LOG_READ_WHOLE은 직접 정하지 않으면 거기서 false)
  traceSpanTable: false    # (alpha) true면 traces_get이 스팬과 속성 대신 스팬마다 한 줄(시작, 걸린 시간, 자기 시간, 클라이언트 스팬이
                           # 부른 서버 스팬 밖에서 쓴 시간)을 호출 순서로 답합니다(features.md). 끄면 전과 같습니다
  yamlSpecFirst: true     # (alpha) true면 k8s_get_resource_yaml이 spec을 먼저, 그다음 managedFields와 last-applied 주석을 뺀 metadata,
                           # 그다음 status를 주고, 끝에 마지막 apply와 다른 것 한 줄을 적습니다(features.md). Secret이 나오는 것은
                           # kubectl이 찍은 그대로입니다. 끄면 전과 같습니다
  ruleCards:               # 고장 종류마다 원인을 자주 찾아 주는 확인과 그 도구(features.md "규칙 카드")
    chat: false            # (alpha) true면 카드가 아는 고장을 적은 채팅 질문이 그 턴에 카드를 최대 두 장 받습니다
    investigations: true   # (alpha) true면 알림 조사의 첫 입력에 알림 이름과 라벨로 고른 카드가 최대 두 장 들어갑니다
                           # 둘 다 끄면 카드 파일을 읽지 않고 채팅과 조사는 전과 같습니다
    symptoms: false        # (alpha) true면 질문이나 알림의 이름·summary·description에 적힌 증상(영어·한국어)으로도 카드를 고르고
                           # error_rate·latency·resource_pressure 카드를 더합니다. chat이나 investigations가 켜져 있어야 합니다
    cards: []              # 같은 꼴의 카드를 더합니다(이미 있는 종류는 바꿉니다). 기본 카드는 app/services/rule_cards.json
    remove: []             # 빼 둘 기본 종류. 예: [network_policy]
  chat:
    maxSteps: 20           # (beta) 채팅 답 하나에 쓸 수 있는 모델 호출 수, 1~100(벗어난 수는 가까운 끝). 마지막 호출은 도구를 부르지 않고 읽은 것으로 답합니다.
                           # 호출이 많으면 토큰을 더 쓸 수 있고, 채팅 토큰 예산은 턴을 시작할 때 확인합니다(features.md).
                           # Claude 구독은 providers.claudeCode.maxTurns에서 멈춘 뒤 도구 없는 호출 하나로 답합니다
  attachments:             # (alpha) 채팅 질문의 파일, AI Chat과 떠 있는 채팅(features.md "채팅 질문의 파일")
    enabled: false         # true면 질문에 이미지와 글 파일을 붙일 수 있습니다. 끄면 단추가 없고, 파일이 든 요청은 400이며,
                           # 아래 값은 아무것도 렌더하지 않습니다(env도 게이트웨이 location도 없음)
    maxImages: 8           # 질문 하나의 이미지 수
    maxImageMB: 20         # 고른 그대로의 이미지 하나(브라우저가 줄이기 전)
    imageMaxEdge: 2576     # 브라우저가 이미지를 줄이는 긴 변, 200~8000
    maxTextFiles: 10       # 질문 하나의 글 파일(.log .txt .yaml .yml .json .csv .md) 수
    maxTextFileMB: 2       # 글 파일 하나
    maxTextChars: 200000   # 가린 뒤 모델이 읽는 글 파일의 길이: 앞부분과 그것이 몇 줄이었는지
    maxRequestMB: 25       # 게이트웨이와 ai-service에서 채팅 경로 둘이 받는 본문, 1~100. 다른 경로는 제 한도 그대로입니다(1 MiB, k8s-service 4 MiB)
    resendTurns: 0         # 탭이 파일을 다시 보내는 앞 질문 수. 0이면 모델이 그대로 읽는 질문 모두
  debugDump: false         # true면 모델 응답·도구 인자·도구 결과를 ai-service 로그에 씁니다(가리고 길이를 자름). 디버깅할 때만 켭니다
  providers:
    claudeCode: { enabled: false, maxConcurrent: 2, maxConcurrentTotal: 0, memoryLimit: 2Gi, queueWaitSeconds: 60, turnTimeoutSeconds: 600, maxTurns: 20 }
    # maxConcurrent: 서버 한 대의 Claude Code 실행 수(메모리), maxConcurrentTotal: 복제본 전체(0 = maxConcurrent),
    # queueWaitSeconds: 칸을 기다리는 최대 시간. 넘으면 "바쁨"으로 끝납니다.
    # memoryLimit: 프로바이더가 켜져 있을 때 ai-service 메모리 한도. resources.aiService.limits.memory보다 클 때 씁니다
  toolResultsJSON: false   # (alpha) true면 모델이 도구 결과를 하나의 JSON 객체로, 클러스터 글을 JSON 문자열로 읽습니다(ai-alerts.md "심어 둔 지시")

# 내장 PostgreSQL(false면 외부 DB)과 Redis(false면 k8s-service가 메모리에 캐시).
# Redis에 캐시하는 곳은 k8s-service 하나이고, tool-server는 클러스터 바뀜 알림만 듣습니다.
postgresql:
  enabled: true
  user: kubeast
  password: ""          # 비우면 설치 때 생성하고 업그레이드해도 유지합니다(secret에서 확인). 외부 DB(enabled: false)면 필수입니다
  database: kubeast
  sessionLimits: { statementTimeoutMs: 30000, lockTimeoutMs: 15000, idleInTransactionTimeoutMs: 300000 }  # 각 서비스가 연결한 뒤 SET으로 거는 PostgreSQL statement_timeout, lock_timeout, idle_in_transaction_session_timeout입니다(마이그레이션은 역할(role)에 걸려 있어도 앞의 둘 없이 돕니다). 0이면 걸지 않습니다. RDS Proxy 뒤에서는 SET이 세션을 고정(pinning)하니 0으로 두고 프록시의 초기화 쿼리나 데이터베이스 역할(role)에 거세요. dashboards-service는 자기 연결에서 PostgreSQL의 JIT도 끕니다. 셋이 모두 0이면 아무것도 보내지 않으니 역할에 `jit = off`를 두고, 데이터베이스 URL에 `jit`가 적혀 있으면 그 값을 씁니다. PgBouncer는 session 풀링으로만 쓰세요. transaction 풀링은 트랜잭션 사이에 서버 연결을 다른 클라이언트에게 넘기므로 SET이나 세션 advisory lock(마이그레이션, 감사 디스패처, 보존 기간 정리, k8s-service 상태 확인 잠금)이 그것을 건 클라이언트에 남지 않습니다
  pool: { authService: { maxConns: 20 }, sessionService: { maxConns: 20 }, k8sService: { maxConns: 10 }, aiService: { maxConns: 15 }, modelConfigController: { maxConns: 4 }, dashboardsService: { maxConns: 5 }, k8sServiceQuery: { maxConns: 3 } }  # 파드 하나의 연결 수입니다. 차트의 PostgreSQL이면 파드들(롤아웃 때 하나 더, 오토스케일링의 maxReplicas 포함)이 maxConnections보다 많이 열 수 있을 때 설치가 멈추고, 외부 데이터베이스면 NOTES가 그 합을 보여 주니 그쪽 max_connections와 비교하세요. dashboardsService는 modules.dashboards.enabled일 때만, k8sServiceQuery는 그 queryPool까지 켜졌을 때만 셉니다(서비스마다 3대에 모듈을 켜면 306이니 maxConnections를 올리세요)
  maxConnections: 300   # 차트 PostgreSQL의 max_connections
# 데이터베이스가 행을 보관하는 날 수. 서비스가 시작할 때 한 번, 그 뒤 날마다 지난 행을 지웁니다. 채팅은 session-service가, 나머지는 auth-service가 지웁니다. 0이면 계속 보관합니다(database-backup-restore.md "보존 기간")
retention:
  auditDays: 0            # 감사 행과 끝난 세션 기록
  chatDays: 0             # AI 대화는 마지막 활동부터, 도구 승인 요청은 만든 때부터
  reviewDays: 1095        # 접근 권한 검토와 클러스터 위생 점검의 서명
  investigationDays: 90   # 알림 조사와 Alerts 받은편지함 행(마지막 알림부터)
# 업그레이드할 때 Redis는 옛 파드를 먼저 내리기 시작한 뒤 새 파드를 만듭니다(maxSurge 0). 새 파드는 빈 캐시로 시작하고, 옛 파드가 끝나는 몇 초 동안 둘이 같이 있을 수 있지만 데이터는 나누지 않습니다(emptyDir). Redis가 답하지 않는 동안 k8s-service는 클러스터에서 읽습니다. 캐시 명령은 0.5초 안에 그만두고, 그 뒤 3초 동안 캐시는 Redis를 건너뜁니다.
redis:
  enabled: true
  password: ""          # requirepass, Redis 사용자가 꺼져 있는 동안 씁니다 — 비우면 생성합니다(REDIS_PASSWORD)
  acl:
    enabled: true       # 서비스마다 Redis 사용자 하나(아래 "Redis 사용자"). false면 예전처럼 비밀번호 하나
    existingSecretHasKeys: false  # secrets.existingSecret을 쓸 때: 그 Secret에 사용자 비밀번호를 넣은 뒤 true
    existingSecret: ""            # 사용자 키만 든 Secret. 서비스마다 자기 키만 읽습니다
networkPolicy:
  enabled: true         # 기본 거부 + 서비스가 쓰는 흐름만 허용합니다. NetworkPolicy를 강제하지 않는 CNI(Flannel 등)에서는 영향이 없습니다. kind의 kindnet은 kind 0.24부터 강제합니다
  aiEgress:
    allowListOnly: false  # (alpha) true면(networkPolicy.enabled 필요) ai-service는 allowExternalEgressCIDRs로만, tool-server는 clusterAPIs·stsEndpoints·apiserverCIDR로만 나갑니다(cluster-requirements.md §15)
    clusterAPIs: []       # 등록한 클러스터(이 클러스터 포함)의 API 서버를 VPC·서브넷 CIDR로(EKS는 /32 금지) — CIDR은 443·6443, {cidr, port}는 그 포트
    stsEndpoints: []      # tool-server에 IRSA 롤이 있으면 STS VPC 인터페이스 엔드포인트의 서브넷, {cidr, port: 443}

# Gateway 노출 방식
gateway:
  service:
    type: NodePort        # NodePort | ClusterIP | LoadBalancer
    nodePort: 30333
  trustedProxies: []      # 앞단 프록시(Ingress 컨트롤러, LB) CIDR — 감사 로그의 클라이언트 주소를 그 뒤에서 읽습니다
  allowedOrigins: []      # 게이트웨이 자기 호스트와 Ingress 호스트 외에 API·WebSocket을 열어 줄 브라우저 origin(없으면 같은 호스트만)
  servedByHeader: false   # (alpha) true면 모든 응답의 X-Kubeast-Gateway에 게이트웨이 파드 이름을 실음, 교체 시험용(끄는 까닭: 클라이언트에게 파드 이름이 보임)
  accessLog:
    upstreamTimes: false  # true면 접근 로그 줄마다 요청 시간, 서비스 연결·헤더·응답 시간(초), 서비스 주소, 클라이언트 포트를 덧붙입니다
  preStopSeconds: null    # 게이트웨이 파드의 preStop 기다림(종료 유예 = 이 값 + 30, 0 = 없음). null = podShutdown.preStopSeconds, 파드 IP로 보내는 AWS ALB 뒤(아래 ingress에 alb.ingress.kubernetes.io/target-type: ip)에서는 그 값이 0보다 클 때 25로 올림

# Ingress (선택)
ingress:
  enabled: false
  className: ""
  host: kubeast.example.com
  tls: false
  # annotations는 적은 그대로. alb.ingress.kubernetes.io/target-type: ip가 있으면 차트가
  # alb.ingress.kubernetes.io/target-group-attributes에 deregistration_delay.timeout_seconds=20을 더합니다
  # (거기 적힌 속성 뒤에). 그 주석에 deregistration_delay.timeout_seconds가 이미 있으면 더하지 않습니다
  # annotations:
  #   alb.ingress.kubernetes.io/target-type: ip

# 0.7.9에 더한 AI 스위치입니다. 모두 끄면 모델이 받는 프롬프트·도구 정의가 0.7.8과 같습니다. 다만 스위치 없이 바뀌는 것이
# 있습니다. 알림은 규칙 식으로 모델에 가고, 채팅 질문은 출력 형식을 달라고 할 때만 그 형식의 도구로 좁혀지고, Gemini 모델의 호출에는
# thought signature가 함께 돌아가고, anthropic 공급자에서는 도구를 부르는 차례 뒤의 호출이 그 도구 목록을 그대로 보내되 부르지 않게 하고,
# Claude 구독의 알림 조사에서는 조사를 닫는 호출과 다시 묻기가 도구 결과를 표식 사이에 담고,
# 채팅 답의 마지막 모델 호출은 도구를 부르지 않고 답하라는 지시를 받고(ai.chat.maxSteps), 길이에서 잘린 채팅 답의 나머지를 청하는 글이 바뀌고,
# Claude Code는 모든 프롬프트를 쓴 그대로 받습니다.
# AI 도구 get_pod_metrics·issues·logsearch·alerts_inbox·investigations·k8s_get_pod_logs의 답도 스위치 없이 바뀝니다(upgrade-0.7.9.md 4절).
# (alpha): 예고 없이 바뀌거나 없어질 수 있습니다. 자세한 것은 ai-alerts.md·features.md에 있습니다
features:
  alertInvestigation:
    rules: true              # (alpha) true면 아래 시간창, 범위 묶음, 가설과 나눈 사실, 보고서의 여섯 절을 프롬프트에 넣습니다(ai-alerts.md)
    changesFirst: true       # (alpha) true면 0번째 걸음으로 첫 모델 호출 전에 변경 시간창의 timeline 변경 보기를 읽어(감사되는 도구
                             # 호출, 모델 호출 아님) 그 호출의 도구 결과로 줍니다. 시간창도 적습니다
    narrowFirst: true        # (alpha) true면 0번째 걸음에서 변경 다음에 지표 시간창의 anomaly_rank(features.anomalyRank)를 읽어
                             # 같은 꼴로 줍니다. 시간창도 적습니다
    ledger: true             # (alpha) true면 보고서 끝에 원인·경로·배제·가설 묶음을 두고, 가설마다 뒷받침·반박한 호출로 닫아 보고서
                             # 아래에 따로 보여 줍니다(열린 가설이 있으면 한 번 더 묻습니다)
    evidenceCheck: true      # (alpha) true면 원인마다 댄 호출이 답했고 원인 이름을 담는지 서버가 확인하고, 아니면 도구를 부르지 못하는 호출로 한 번 더
                             # 묻고 그래도 안 되는 것은 확인 안 됨으로 적습니다. ledger와 함께면 묶음 하나, 다시 묻기 한 번
    verdict: true            # (alpha) true면(evidenceCheck나 ledger와 함께) 묶음에 결론(원인 찾음 · 이상 없음 · 알 수 없음)도 적고 호출로
                             # 확인합니다. 확인했고 정상인 것과 안 본 것은 서버가 적습니다
    networkPolicy: false     # (alpha) true면 조사자 토큰에 resource.networkpolicy.read가 들어가 조사에 network_policy_check와
                             # network_policy_effective가 보이고, 시간 초과·거절된 호출을 이것으로 확인하라는 줄이 프롬프트에 들어갑니다
                             # (ai-alerts.md). kubeast:investigator ClusterRole은 이미 NetworkPolicy를 읽습니다
    pastReports:             # 같은 알림의 지난 조사, 최근 30일 것(ai-alerts.md). 새 표나 칸은 없습니다
      window: false          # (alpha) true면 Alerts의 알림 창에 결론 · 원인 · 보고서와 함께 최대 다섯 개를 보여 줍니다.
                             # 모델에게는 아무것도 가지 않습니다
    window:                  # 알림 시작 시각에서 셉니다. 끝은 늦어도 지금입니다
      metricsMinutes: 15     # 시작 앞뒤로 이만큼의 지표(1–360)
      logsMinutes: 5         # 시작 이만큼 전부터의 로그(0–1440)
      changesHours: 4        # 시작 이만큼 전부터의 변경(1–168)
  anomalyRank:
    enabled: true            # (beta) true면 AI 도구 anomaly_rank와 GET /namespaces/{namespace}/anomalies를 켭니다 — 한 네임스페이스가
                             # 앞 구간과 무엇이 달라졌는지 순위로(cluster-requirements.md). 끄면 그 경로는 404이고 아무것도 읽지 않습니다
    maxQueries: 12           # 답 하나가 저장소에 보낼 수 있는 질의 수(모두 셈). 지표 검사는 질의 하나로 두 구간을 읽고, 12 이상이면
                             # 셋은 호출 순서 몫이며(features.callGraph), 로그 검사의 한 줄 읽기(최대 둘)는 남은 것에서 씁니다.
                             # 저장소가 다 답할 때 모두 하려면 14입니다
    checkTimeoutSeconds: 5   # 검사 하나의 시간
    timeoutSeconds: 20       # 답 전체의 시간
    concurrency: 4           # 한 번에 도는 검사 수
    cacheSeconds: 60         # 같은 사용자·네임스페이스·구간은 이 시간 동안 메모리에서 답합니다
    logMaxBytes: 10737418240 # 로그 검사는 먼저 로그 저장소 색인에 양을 묻고, 두 구간을 합쳐 이만큼(10 GiB)을 넘게 읽지 않습니다
  traceStore:
    backend: tempo           # (alpha) tempo | jaeger | victoriatraces: features.traceStore가 읽는 것. jaeger: Jaeger query의 api_v3(HTTP). Jaeger 1.57에서만
                             # 시험했습니다(2.x 미확인). features.traceStore.url 또는 아래 Service로 읽습니다. 검색은 min(maxTraces, 20)개를
                             # 요청하고 그 수에 닿으면 그렇다고 알립니다. URL로 읽을 때는 서비스 목록을 주지 않습니다. tempo: 전과 같습니다.
                             # victoriatraces: VictoriaTraces를 Tempo API(/select/tempo)로 읽습니다. v0.13.0에서만 시험했고, 테넌트는
                             # AccountID 또는 AccountID:ProjectID입니다. url · jaeger.services · clusters가 모두 비면 클러스터마다 Admin →
                             # Clusters → 편집에서 자기 저장소를 정합니다(tempo+ · jaeger+ · victoriatraces+ 앞머리, cluster-requirements.md §14)
    jaeger:
      services: []           # (alpha) <namespace>/<service>:<port>[/path], 최대 5개, backend: jaeger일 때: 각 클러스터의 API 서버가 그 사람으로
                             # 읽습니다(services/proxy get, cluster-requirements.md). 나열한 Service에는 이 클러스터의 스팬만 있어야 합니다(서비스
                             # 목록은 클러스터로 한정되지 않습니다). 비면 features.traceStore.url을 읽고, 둘 다 있거나 tempo와 함께 쓰면 거절합니다
  nodeNeighbors:
    enabled: false           # (alpha) true면 AI 도구 get_node_metrics가 노드를 받고 GET /nodes/{name}/neighbors가 답합니다 — 그 노드의 CPU를
                             # 앞 구간 대비 누가 썼고 누구를 의심할지(cluster-requirements.md). 끄면 그 경로는 404입니다
    busiestCPU: false        # (alpha) enabled와 함께 켜면 node 없는 get_node_metrics가 한 줄을 더합니다 — 최근 1시간에 노드들의 가장 바쁜
                             # CPU와 그 노드에서 CPU를 가장 많이 쓴 파드(GET /metrics/nodes/busiest-cpu). 노드 하나의 구간도 1/30 이하의
                             # 걸음으로 나눕니다. 이것만 켜면 아무것도 열리지 않습니다. 끄면 그 경로는 404입니다
  timelineDiff:
    enabled: false           # (alpha) true면 워크로드의 Rollback 창과 Timeline의 롤아웃 줄이 두 리비전의 파드 템플릿이 무엇이 다른지
                             # 보여 줍니다(GET /namespaces/{namespace}/{kind}/{name}/revisions/diff). 저장하는 것은 없습니다 — 리비전은
                             # 쿠버네티스가 남기는 ReplicaSet과 ControllerRevision입니다(revisionHistoryLimit). 환경 변수 값, 자격 증명처럼
                             # 보이는 명령 낱말, last-applied 주석은 비교 전에 가립니다. 끄면 그 경로는 404이고 화면에 새것이 없습니다
  networkPath:
    enabled: false           # (alpha) true면 사이드바의 Cluster → Network Path와 GET /api/v1/cluster/networkpath가 열립니다 — Ingress, Gateway,
                             # 라우트, Service에서 시작해 Service, EndpointSlice, 파드, NetworkPolicy까지 그 사람이 읽을 수 있는 객체로
                             # 따라갑니다(resource.networkpolicy.read와 resource.objects.read). 아무것도 보내거나 저장하지 않습니다.
                             # 끄면 그 경로는 404이고 /cluster/features에 이름이 없으며 사이드바에도 없습니다
  cost:
    currency: ""             # (alpha) OpenCost 가격의 통화(KRW, EUR). Cost 금액의 표시만 바꾸고 환산하지 않습니다. 모든 클러스터에 같은 값입니다. "": USD
  prometheus:
    tenant: ""               # (alpha) k8s-service가 features.prometheus.url에 X-Scope-OrgID로 보내는 테넌트 — 멀티테넌시를 켠(기본값)
                             # Grafana Mimir용(cluster-requirements.md §3). 빈 값이면 전처럼 머리를 보내지 않습니다
    namespaceScopedReads: false  # (alpha) true면 네임스페이스로 한정된 권한이 그 네임스페이스로 좁혀진 클러스터 Prometheus(질의·메트릭 이름·라벨 값,
                             # AI의 metrics_query·metrics_names·metrics_labels)를 읽습니다. 규칙·타깃·알림은 계속 거절합니다. 끄면 전처럼 모두 거절합니다
    namespaceLabel: namespace  # (alpha) 시리즈가 네임스페이스를 담는 라벨(OpenTelemetry collector는 k8s_namespace_name으로 쓰기도 합니다).
                             # 대시보드 질의 풀이 modules.dashboards.queryPool.namespaceScope일 때만 읽습니다
    exportedNamespaceLabel: ""  # (alpha) honor_labels: false로 긁는 수집기가 객체의 네임스페이스를 옮겨 담는 라벨(exported_namespace).
                             # 정하면 네임스페이스로 한정된 읽기는 그 라벨이 권한의 네임스페이스이거나 없는 시리즈만 읽습니다
                             # (cluster-requirements.md §3). "": 없음. namespaceScope일 때만
  logFiles:
    bindings: true           # false면 릴리스가 로그 파일 보기의 pods/exec ClusterRole은 만들지만 features.logFiles.namespaces에 RoleBinding은 만들지 않습니다.
                             # 그 Namespace가 다른 클러스터에 있을 때 씁니다. scripts/render-target-rbac.sh는 늘 만듭니다(cluster-requirements.md §1). true면 전과 같습니다
  logSearch:
    backend: loki            # (alpha) victorialogs면 설치의 로그 저장소가 VictoriaLogs v1.55.0 이상이고, 자체 저장소 값에 loki+ 또는 victorialogs+
                             # 앞머리가 없는 모든 클러스터가 그렇습니다(관리 → 클러스터 → 편집). labels는 점 든 OpenTelemetry 이름,
                             # queryMaxBytes는 0(cluster-requirements.md §14). loki면 전과 같습니다
    queryMaxBytes: 0         # (alpha) 바이트 수를 정하면 AI의 logs_query가 먼저 저장소 색인에 양을 묻고, 넘으면 좁히는 법과 함께
                             # 거절합니다(operations.md). 0이면 묻지 않고 전처럼 질의합니다
    maxRangeSelector: ""     # LogQL 지표 질의의 range selector가 가질 수 있는 가장 긴 길이([30d]는 점마다 그만큼 읽습니다). Loki의
                             # max_query_range와 같고, 넘으면 이 값의 이름을 말하는 400입니다. ""나 0이면 제한 없음(요청의 시작과 끝은 maxRange)
    labels:
      podInMetadata: false   # (alpha) true면 Pod 라벨(labels.pod)이 스트림 라벨이 아니라 structured metadata에 있다고 보고(Grafana
                             # k8s-monitoring 차트의 기본값), Pod·워크로드 검색이 셀렉터 뒤에서 맞춥니다 — {…} | pod="…"
                             # (cluster-requirements.md §14). 끄면 전처럼 셀렉터 안에서 맞춥니다
  clusterStores:
    maxPerSignal: 5          # 1~10: 클러스터 하나가 지표·로그·트레이스·프로파일 저장소를 각각 몇 개까지 가질 수 있는지(Admin → Clusters → Stores).
                             # 이미 더 많은 클러스터는 그대로 두고 더 추가하지 못합니다. 범위 밖 숫자는 5로 읽습니다
  profileStore:
    enabled: false           # (alpha) true: Pyroscope(HTTP API)가 clusters에 적은 클러스터의 프로파일 저장소이며, 클러스터가 자기 저장소를 지정할 수도 있습니다.
                             # modules.dashboards.enabled가 켜져 있을 때만 읽습니다(Profiles 화면, AI 도구 dashboards_profiles). false: 프로파일을 읽지 않습니다
    url: ""                  # 저장소의 http:// 또는 https:// 주소. clusters와 함께 쓰거나 둘 다 비웁니다(클러스터마다
                             # Admin → Clusters → Stores에서 지정). 둘 중 하나만 있으면 렌더가 멈춥니다
    auth:
      existingSecret: ""     # 키 "authorization"(k8s-service가 보내는 헤더 값 전체)를 가진 Secret. 비우면 보내지 않습니다
    tenant: ""               # X-Scope-OrgID로 보냅니다. 비우면 헤더를 보내지 않습니다
    labels:
      cluster: cluster       # Kubeast 클러스터의 값(아래 clusters)을 담은 프로파일 레이블. k8s-service가 모든 셀렉터에 넣습니다
      namespace: namespace   # 한정 권한이 묶이는 레이블. 호출자의 조건이 범위 레이블을 지정하면 400입니다
      service: service_name
    clusters: {}             # Kubeast 클러스터 ID: 그 클러스터의 프로파일이 labels.cluster에 담는 값
    defaultRange: 1h         # 화면이나 도구가 구간을 지정하지 않을 때 읽는 구간
    maxRange: 24h            # 더 긴 구간은 거절합니다
    maxNodes: 2048           # 플레임 그래프에 남기는 노드 수. 나머지는 잘리고 답이 그렇게 말합니다
    timeout: 15s             # 저장소 한 번 읽기. 대시보드 모듈이 켜져 있으면 2 x (자리 대기 + timeout, 자리 대기에는 Service 접근 확인이 들어 있습니다)가 50초 이하여야 합니다(앞의 범위 조회 2초를 더하면 서버 최악은 52초이고, 화면은 55초 기다립니다).
                             # 그래서 traceStore · profileStore의 timeout은 25초 이하이고, logSearch는 기본 자리 대기라면 15초 이하입니다
                             # (proxy.queueSeconds를 함께 세며 0은 기본 10초로 셉니다). 넘으면 렌더가 멈춥니다
    perUserPerMinute: 20     # 한 사람이 1분에 읽을 수 있는 횟수
    egressCIDRs: []          # NetworkPolicy용, 443·6443 밖의 {cidr, port}. 이 클러스터의 Service라면 EKS VPC CNI에서 그 ClusterIP
  callGraph:
    enabled: false           # (alpha) true면 AI 도구 resource_graph가 include calls를 받습니다 — 트레이스 서비스 그래프 지표와 Hubble로 본
                             # 호출 관계(cluster-requirements.md). 끄면 include calls는 아무것도 읽지 않고 AI에 주지 않습니다
    clientLatency: false     # (alpha) enabled와 함께 true면 호출마다 부른 쪽이 잰 p90을 받은 쪽 p90 옆에 붙입니다. 한 번에 질의 하나가
                             # 늘어납니다(cluster-requirements.md §20). 끄면 그 질의를 하지 않고 답은 이 값이 없을 때와 같습니다
  helmReleases:
    maxHistory: 10           # (beta) Kubeast로 한 업그레이드(릴리스의 Values 탭)나 롤백(History 탭) 뒤에 남는 릴리스 판 수. 가장 오래된
                             # 판부터 helm upgrade --history-max처럼 지웁니다. 0이면 제한 없이 모든 판을 남깁니다. Kubeast로 업그레이드하거나
                             # 롤백한 릴리스만 해당합니다 — helm이나 GitOps 도구로 올린 릴리스는 그 도구의 제한을 따릅니다
                             # 오래된 판을 지우려면 그 릴리스 Secret의 delete 권한이 필요합니다. 업그레이드는 되지만 delete가 없는
                             # 역할은 판이 한도를 넘으면 업그레이드가 실패합니다(0이면 지우지 않음)
    hookTimeout: 5m          # (beta) 업그레이드, 롤백, 삭제(uninstall), 시험이 hook 실행 한 번과 hook 삭제 한 번마다 기다리는 시간.
                             # helm --timeout과 같습니다. 작업 전체의 제한은 없습니다. 이보다 오래 걸리는 hook이 있으면 작업이 실패합니다
  sharedWatch:
    enabled: false           # (alpha) nodes와 함께 켜면 클러스터의 Nodes 화면 실시간 목록이 사람마다 watch를 여는 대신 개요의 노드 watch
    nodes: false             # 하나(kubeast:cache)를 읽습니다. 그 사람으로 물어 클러스터가 노드를 list와 watch 둘 다 해도 된다고 답한 동안만
                             # 이벤트를 받고, 답의 1분이 끝나기 전에 다시 묻습니다. 거절이나 묻기 실패면 그 목록은 자기 watch로 돌아갑니다.
                             # 셀렉터가 붙은 목록은 전처럼 watch합니다. auth.impersonation.enabled와 0보다 큰 multicluster.reviewQPS가
                             # 있어야 하며, 없으면 차트가 렌더를 멈춥니다
    clusterScoped: false     # (alpha) nodes를 켠 채로만(혼자 켜면 차트가 멈춤): 클러스터의 다른 종류 — namespaces, persistentvolumes(pvs
                             # 경로 포함), storageclasses, volumeattachments, ingressclasses, priorityclasses, runtimeclasses,
                             # customresourcedefinitions, validating · mutating webhook 설정, clusterroles, clusterrolebindings,
                             # gatewayclasses, deviceclasses, resourceslices — 의 실시간 목록이 클러스터 · 종류마다 watch 하나를 나눠 씁니다.
                             # 그 watch는 kubeast:cache로 그때의 클러스터 판 번호부터 열고 객체를 들지 않습니다(namespaces는 개요의 watch를
                             # 읽음). 사람마다 그 종류를 위처럼 묻고, 합류한 목록은 목록을 다시 읽으며, kubeast:cache가 watch하지 못하는
                             # 종류는 5분 동안 사람마다 watch를 쓴 뒤 다시 시도합니다
    namespaced: false        # (alpha) clusterScoped를 켠 채로만(혼자 켜면 차트가 멈춤): 네임스페이스 종류 — pods, services, events,
                             # persistentvolumeclaims(pvcs 경로 포함), configmaps, endpoints, serviceaccounts, limitranges, resourcequotas,
                             # deployments, statefulsets, daemonsets, replicasets, jobs, cronjobs, ingresses, networkpolicies,
                             # endpointslices, gateways, httproutes, grpcroutes, referencegrants, backendtlspolicies, roles, rolebindings,
                             # horizontal · vertical pod autoscaler, resourceclaims, resourceclaimtemplates, leases, poddisruptionbudgets.
                             # secrets는 절대 아님 — 의 실시간 목록이 종류 · 네임스페이스마다 watch 하나를 나눠 씁니다. 그 watch는
                             # kubeast:cache로 그 네임스페이스 안에서만 엽니다(모든 네임스페이스 목록은 클러스터 전체 watch 하나). 위와 같고,
                             # 사람마다 목록이 가리키는 네임스페이스에서 그 종류를 묻습니다. ConfigMap watch는 키 이름만 읽고 값은 읽지 않습니다
    excludeKinds: []         # clusterScoped · namespaced 무리 가운데 사람마다 watch를 그대로 쓰는 종류(위 이름). 다른 이름이나 secrets면
                             # 차트가 멈춥니다
    excludeClusters: []      # 노드 목록이 사람마다 watch를 그대로 쓰는 등록 클러스터 ID(셀렉터나 조건으로 답하는 인가자를 둔 클러스터)
    listReads: false         # (alpha) clusterScoped를 켠 채로만(아니면 차트가 멈춤): 실시간 목록이 watch를 나눠 쓰는 종류의 목록 화면
                             # 읽기(목록, 그리고 RESYNC 뒤 다시 읽기)를 k8s-service마다, 같은 클러스터의 같은 목록을 같은 때 묻는 사람
                             # 모두를 위해 kubeast:cache로 한 번 읽습니다. 사람마다 먼저 그 사람으로 그곳에서 그 종류를 list해도 되는지
                             # 묻고(답은 1분까지 기억), 묻기 전에 시작한 읽기는 그 사람에게 답하지 않습니다. 셀렉터나 cluster ·
                             # force_refresh 밖의 매개변수가 붙은 읽기, 네임스페이스 한정 계정의 모든 네임스페이스 · 네임스페이스 없는
                             # 종류 목록, 기록되는 AI 도구 호출은 전처럼 그 사람으로 읽습니다. pods · events · namespaces는 따로 나눠 읽는 길이 있습니다. kubeast:cache가 거절되거나
                             # 실패한 읽기는 사람마다 자기 신원으로 다시 읽습니다. 종류의 watch를 사람마다로 되돌리는 것(excludeKinds,
                             # excludeClusters, 끄기 목록)은 그 읽기도 되돌리고, 끄기 목록의 listReads는 서버가 도는 중 이 읽기만 끕니다
                             # (operations.md). 클러스터의 RoleBinding, ClusterRoleBinding, Role, ClusterRole이 권한을 빼면 보관한
                             # 답도 즉시 지웁니다(auth.impersonation을 켠 곳이면 이 스위치와 상관없이 각 k8s-service가 두는 watch).
                             # 바인딩이 지워진 사람은 즉시 다시 묻고, 이 객체 밖에서 준 권한은 최대 1분 동안 반영됩니다
    firstRows: false         # (alpha) listReads를 켠 채로만(아니면 차트가 멈춤): 읽기를 나눠 쓰는 종류의 실시간 목록이 화면이 목록을
                             # 직접 읽는 대신(첫 읽기와 RESYNC 뒤 다시 읽기) 그 kubeast:cache 읽기 한 번에서 첫 행을 이미 열린
                             # WebSocket으로 받습니다. 사람마다 먼저 공유 목록 읽기와 같은 확인을 거치고(그 사람의 Kubeast 권한이
                             # 목록 전체에 닿는지, 그 사람으로 물어 클러스터가 그곳에서 그 종류를 list · watch해도 된다고 답하는지),
                             # 그 사람의 차례를 연 RESYNC 뒤에 시작한 읽기만 그 사람에게 갑니다. 셀렉터나 watch 밖의 매개변수가 붙은
                             # 목록, 자기 watch로 도는 목록, 공유 목록 읽기가 없는 종류(pods, events, namespaces, nodes), 통과하지 못한 확인, 실패한 읽기, 2 MiB보다 긴 목록은 모두 ROWS_NONE을 받고
                             # 화면은 전처럼 목록을 읽습니다. 화면이 15초 안에 아무것도 못 받거나(열린 뒤 ALIVE도 아무 프레임도
                             # 없는 소켓이면 5초) 첫 행이 시작된 뒤 20초 안에 끝을 못 받아도 같습니다. watch가 거절된 목록(한도,
                             # 권한)은 서버가 그 watch에 달리 답할 때까지 읽을 때마다 바로 읽습니다.
                             # 256 KiB보다 긴 목록은 온전한 행으로 나눈 ROWS 여럿으로 오고 그 사이에 소켓의
                             # ALIVE 프레임이 가므로, 느린 회선도 받는 동안 소켓을 잃지 않습니다.
                             # 화면은 /api/v1/cluster/features가 firstRows라고 할 때만 묻고, 끄면 k8s-service는 그 물음을 무시하며
                             # 모든 프레임이 전과 같은 바이트입니다. 종류의 목록 읽기를 사람마다로 되돌리는 것은 첫 행도 되돌리고,
                             # 끄기 목록의 firstRows는 서버가 도는 중 첫 행만 끕니다(operations.md)
    firstRowsCheck: false    # (alpha) firstRows를 켠 채로만(아니면 차트가 멈춤): 첫 행을 보내기 전에 같은 목록을 그 사람으로 한 번
                             # 더 읽어 두 읽기가 같은 바이트일 때만 보냅니다. 다르면 ROWS_NONE과 로그 한 줄(두 길이 · 행 수 · 처음
                             # 다른 자리, 행 내용은 없음). 목록마다 두 번 읽으므로 firstRows가 아끼는 메모리를 다시 씁니다. firstRows를
                             # 처음 켜 볼 때 쓰는 값입니다. 끄기 목록의 checkFirstRows는 서버가 도는 중 이 값을 켭니다

# 서비스 지식(alpha): GET /api/v1/cluster/service-context?resource_type=&resource_name=&namespace=는 워크로드의 작성자가 Deployment,
# StatefulSet, DaemonSet, CronJob, Job, ReplicaSet의 주석(없으면 같은 이름의 라벨)에 적은 소유자, 등급(0~3), 수명 단계(experimental,
# production, deprecated), 런북(https 주소), SLO("99.9/30d")를 답합니다. 파드는 그 워크로드까지 올라가며 파드 템플릿은 읽지 않습니다.
# 로그인한 사용자의 권한으로 읽습니다. 형식이 틀렸거나 자격 증명처럼 보이는 값은 칸 이름만 invalid에 넣고 글은 뺍니다. 질의나 프래그먼트에서 key, auth, token, secret, password, signature 같은 이름에 값을 준 런북도 같습니다. 눈에 보이지 않는
# 글자가 든 값과 앞뒤에 공백이 있는 owner도 형식이 틀린 값이고, 런북의 ASCII가 아닌 도메인은 xn-- 꼴로 적습니다. 켜거나 끄면 ConfigMap이
# 바뀌어 그것을 읽는 Deployment들이 다시 뜹니다. 값은 작성자가
# 쓴 글이라 어떤 권한에도 쓰지 않습니다. 배포 모듈은 Score 파일의 주석을 만든 객체에 옮기지 않으므로, 객체에 달려면 patches에
# metadata.annotations... 경로를 씁니다. 워크로드와 같은 네임스페이스에 있는 Sloth · Pyrra 리소스의 SLO도 함께 답합니다
# (docs/ko/cluster-requirements.md). 요청에 slo=false를 주면 이 리소스는 읽지 않습니다. 켜면 워크로드와 파드의 창에 "Service context"로 이 값들이 보이고, 주석 이름을 복사하는 버튼이
# 있습니다. 적은 것이 없는 워크로드에는 둘 다 보이지 않습니다. 끄면 라우트는 404를 답하고, 창은 아무것도 묻지 않으며, ConfigMap은 그대로입니다.
# features.alertInvestigation을 켠 설치에서는 조사가 시작될 때 조사 신원으로 한 번 읽어 보고서 창에 남깁니다
serviceKnowledge:
  enabled: false             # (alpha)
  keys:                      # (alpha) 칸마다 읽을 주석·라벨 이름. ""이면 읽지 않고, kubeast.io/owner는 늘 읽지 않습니다
    owner: service.kubeast.io/owner
    tier: service.kubeast.io/tier
    lifecycle: service.kubeast.io/lifecycle
    runbook: service.kubeast.io/runbook
    slo: service.kubeast.io/slo

# 멀티클러스터 부하/장애 격리 튜닝
multicluster:
  maxClusters: 20
  timelineFollow: true      # Timeline이 500개가 넘는 이벤트 · Deployment · ReplicaSet · ControllerRevision 목록을 한 번 읽고 watch로 이어 받습니다. false면 열 때마다 다시 읽습니다. architecture.md의 "많은 사용자" 참고
  maxClustersPerPanel: 10   # `*` 대시보드의 패널 하나(dashboards 모듈)와, Fleet의 Resources 탭이 있으면 그 탭이 각각 한 번에 읽는 최대 클러스터 수. Fleet의 Overview는 그 사람이 접근할 수 있는 클러스터를 모두 읽음. 모듈이 꺼져도 화면에 내려 줌. 권한의 경계가 아님
  healthcheckIntervalSec: 60   # 0 = 상태 점검 안 함. 이때 클러스터는 "healthy"가 아니라 "unknown"으로 보임
  rateLimitQPS: 0           # 0 = off
  breakerConsecutiveFails: 5  # 클러스터 차단기를 여는, API 서버에 닿지 못한(어느 호출도 응답을 받지 못한) 연속 요청 수. 0 = 끔, 어떤 요청도 바로 실패시키지 않음
  breakerOpenSec: 30        # 열린 차단기가 503으로 답하는 시간. 지나면 요청 하나를 클러스터로 보내 봄(0 = 30)
  clusterHeaderWaitSec: 20  # 클러스터로 간 읽기(GET, HEAD, 권한 확인)가 이 시간 안에 응답 헤더를 받지 못하면 끝냄. 목록 본문, watch, 따라가는 로그, exec, 쓰기는 재지 않음. 0 = 한도 없음. 1~4는 거절(상태 확인이 스스로 5초를 기다림). 8 아래면 클러스터의 Prometheus · OpenCost 찾기도 일찍 끝남. architecture.md "Many users" 참고
  clientQPS: 100            # 클러스터 API 서버로 보내는 client-go 속도
  clientBurst: 200
  reviewQPS: 0              # 0 = 권한 확인이 clientQPS를 같이 씀. architecture.md "Many users" 참고
  reviewBurst: 0
  wsWatchOpeningConcurrency: 8  # 모든 클러스터를 합쳐 첫 객체를 한꺼번에 받는 실시간 목록 수, 다른 클러스터가 기다리는 동안 한 클러스터는 그 절반까지. architecture.md "Many users" 참고
  wsWatchStreamWindowKiB: 1024  # 실시간 목록 스트림 하나의 HTTP/2 창: 느린 브라우저의 watch가 쥐는 메모리와, 왕복이 긴 망에서 목록이 오는 빠르기의 맞바꿈. architecture.md "Many users" 참고
  maxTerminalsPerAccount: 20     # 한 계정이 k8s-service 하나(streams를 켜면 k8s-service-stream)에 한꺼번에 열어 둘 수 있는 터미널(파드 exec, 노드 셸) 수. 넘는 것은 열기 전에 거절하고 화면이 까닭을 보여 줌. 0 = 상한 없음, 0보다 작으면 차트가 멈춤
  maxFollowedLogsPerAccount: 20  # 실시간 로그(컨테이너 출력, 로그 파일)도 같은 방식
  maxStreamsPerServer: 443       # k8s-service 하나(streams를 켜면 k8s-service-stream)에 모든 계정을 합쳐 한꺼번에 열어 둘 수 있는 터미널과 실시간 로그 수. 넘는 것은 열기 전에 거절하고 화면이 서버가 찼다고 알림. 0 = 상한 없음, 0보다 작으면 차트가 거부. kind 노드에서 하나에 약 0.37 MiB: 443은 512 Mi 파드가 메모리의 80 %에 닿은 수의 절반
  flowSchemas:                   # 끔. 켜면 클러스터마다 FlowSchema가 kubeast:cache와 모든 사람을 이 API Priority and Fairness 수준에 둠(cluster-requirements §1, architecture.md "Many users")
    enabled: false
    cachePriorityLevel: workload-low  # kubeast:cache, 네임스페이스마다 흐름 하나: 파드 서비스 계정의 수준
    priorityLevel: global-default     # 모든 사람과 알림 조사, 사람마다 흐름 하나: 클러스터의 다른 사용자가 있는 곳
```

## 직접 관리하는 Secret

직접 관리하는 Secret은 `secrets.existingSecret`과 `ai.apiKeysSecret`에 이름을 지정하세요. Secret을 직접 생성하거나 External Secrets Operator, sealed-secrets 같은 도구로 관리할 수 있습니다.

파드는 시작할 때 Secret의 값을 환경 변수로 읽습니다. 차트가 생성한 `kubeast-secrets`의 값이 바뀌면 차트가 파드를 다시 띄웁니다. 외부에서 관리하는 Secret의 변경은 차트가 감지하지 못합니다. 변경한 값을 반영하려면 `kubectl -n <namespace> rollout restart deployment/<이름>`으로 Secret을 사용하는 Deployment를 다시 시작하세요. Stakater Reloader로 재시작을 자동화할 수도 있습니다.

**서비스마다 주 Secret에서 읽는 키**(`kubeast-secrets`, 또는 `secrets.existingSecret`의 Secret)는 이름으로 받습니다. 어떤 서비스도 주 Secret을 통째로 환경 변수로 읽지 않습니다. "필수" 키가 Secret에 없으면 그 서비스의 파드는 `CreateContainerConfigError`에 머뭅니다. "선택" 키는 없어도 됩니다.

| 서비스 | 필수 | 선택 |
| --- | --- | --- |
| k8s-service, k8s-service-stream | `DATABASE_URL`, `INTERNAL_API_TOKEN` | `REDIS_PASSWORD`(Redis 사용자가 꺼져 있을 때), `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` |
| auth-service | `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `INTERNAL_API_TOKEN`, `OIDC_CLIENT_SECRET`(`auth.oidc.enabled`이고 `auth.oidc.existingSecret`이 없을 때만) | 프록시 키 |
| ai-service | `DATABASE_URL`, `INTERNAL_API_TOKEN` | `AI_APPROVAL_SECRET`(없으면 AI의 쓰기 도구는 503으로 거절), `ALERT_WEBHOOK_TOKEN`, 프록시 키, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` |
| tool-server | `INTERNAL_API_TOKEN` | `AI_APPROVAL_SECRET`(같음), `REDIS_PASSWORD`(Redis 사용자가 꺼져 있을 때), 프록시 키 |
| session-service, ModelConfig 컨트롤러, 이주 Job | `DATABASE_URL` | 없음 |

`ai.apiKeysSecret`이 있으면 ai-service는 그 Secret을 통째로 받고 모델 키를 주 Secret에서 읽지 않습니다. 그 Secret에는 모델 키만 두며, 모델 설정이 이름으로 가리키는 `KUBEAST_AI_KEY_<이름>`도 거기에 둡니다. 읽는 서비스는 ai-service 하나입니다.

## 브라우저로 하는 MCP 로그인 (`mcp.oauth`)

```yaml
mcp:
  enabled: true
  oauth:
    enabled: false                      # 꺼짐. 켜면 에이전트가 API 키를 붙여 넣는 대신 브라우저로 로그인할 수 있음
    issuer: https://kubeast.example.com # 게이트웨이의 공개 주소(사람들이 접속하는 그대로, 경로 없음)
```

API 키 방식은 그대로 둡니다. `mcp.oauth.enabled`를 켜면 차트가 게이트웨이 위치 `/.well-known/oauth-authorization-server`와 `/.well-known/oauth-protected-resource`, 토큰·등록·회수 경로의 요청 제한, 동의 화면과 계정 화면의 허가 목록을 더합니다. 꺼져 있으면 이 중 아무것도 없고 렌더도 이전과 같습니다. 게이트웨이는 등록에 따로 요청 제한(주소당 분당 6회, 버스트 5)을 두고, auth-service는 하루 동안 아무도 로그인에 쓰지 않은 등록을 지우므로 등록 목록은 스스로 비워집니다. `mcp.enabled`가 없거나 `issuer`에 경로가 있거나 일반 `http`이면 렌더가 멈춥니다(개발용으로 `localhost`, `127.0.0.1`, `[::1]`만 `http`를 쓸 수 있습니다). 동의 화면은 `mcp.writeTools: true`일 때만 쓰기를 내놓고, 꺼져 있으면 모든 허가가 읽기입니다. 에이전트 쪽 사용법은 [AI 알림](ai-alerts.md#브라우저로-로그인-oauth)에 있습니다. Compose에는 OAuth가 없고 차트에서만 씁니다.

## 알림 모드 (`alerting.mode`)

```yaml
alerting:
  mode: a   # a(기본), b, c. 다른 값은 렌더를 멈춥니다
  engine:   # 모드 c일 때만 읽습니다
    replicas: 2
    resources: {requests: {cpu: 100m, memory: 128Mi}, limits: {memory: 512Mi}}   # 아직 재지 않았습니다
    maxQueriesPerSecond: 10            # 엔진이 1초에 시작하는 질의 수
    maxConcurrentQueriesPerStore: 2    # 지표 저장소 하나에 동시에 보내는 질의 수
    evalDelaySeconds: ""               # 지금보다 얼마나 앞 시각으로 평가할지. 비우면 주소로 붙인 저장소나 VictoriaMetrics는 30초, 그 밖은 0
    maxActiveInstances: 10000          # 한 번에 갖는 알림 수. 클러스터 하나는 최대 5000
    maxRulesPerCluster: 100            # 클러스터 하나가 갖는 규칙 수. 넘는 저장은 거절합니다
retention:
  alertHistoryDays: 30                 # 상태 이력과 끝난 무음, 1 이상. 이력은 최대 1,000,000행
postgresql:
  pool: {k8sServiceAlertEngine: {maxConns: 5}}   # 엔진 파드마다. 잠금용 연결 1개가 더 있습니다
```

`a`는 알림이 지금과 같습니다. `b`에서는 Kubeast가 각 클러스터의 알림 규칙과 받는 곳을 고치고, `c`에서는 자체 알림 엔진을 돌립니다. 둘 다 alpha입니다. `/api/v1/cluster/features`가 `alerting.mode`로 모드를 알려 줍니다. `b`에서 쓴 규칙은 대상 클러스터의 PrometheusRule 객체라서 `a`로 되돌려도 거기에 남습니다. Kubeast에서 고칠 수 있는 객체는 객체와 같은 이름의 group 하나에 알림 규칙만 있고, 규칙에 `severity` · `summary` · `description` · `runbook_url` 말고는 없는 것입니다. 다른 것을 더한 객체는 건드리지 않으며 쓴 곳에서 고칩니다. Flux 라벨이 붙은 객체는 라벨을 떼기 전까지 거절합니다. 저장 뒤의 `loaded: yes`는 group · 이름 · 식만 견주므로 `for`나 글만 바꾸면 바로 올라간 것으로 보입니다. `b`에서는 콘솔에 Admin > Data sources 화면도 있어 클러스터마다 Alerting targets를 정합니다. 받는 곳 대상이 `alertmanagerconfig`이면 알림 화면의 **Receivers & routes** 탭이 받는 곳을 쓰고, `mimir`는 저장만 하고 아직 쓰지 않습니다. 콘솔의 Alerts 화면에 엔진의 규칙 · 받는 곳 · 정책 · 무음 · 이력 탭이 있습니다. `c`는 이에 더해 엔진인 Deployment `k8s-service-alert-engine`을 돌립니다(`alerting.engine.replicas`개 파드 중 하나가 평가하고, 그 파드가 없어지면 다른 파드가 넘겨받습니다. [고가용성](high-availability.md)). 엔진은 지표 규칙을 평가해 상태와 이력을 데이터베이스에 둡니다. 알림은 받는 곳(아래)으로 보내고, 이벤트 규칙(아래)도 평가합니다. `c`는 `/api/v1/alertengine/`에 엔진의 API(규칙, 규칙 미리보기, 시리즈, 그 이력, 엔진 상태, 엔진 자체의 무음)를 열고 그 게이트웨이 location을 더합니다. 읽기는 클러스터 전체의 `resource.pod.read`, 규칙 쓰기는 거기에 `resource.alertrule.write`, 무음은 거기에 `resource.alert.silence`가 필요하며 네임스페이스로 제한된 권한은 거절합니다. 무음은 자기 클러스터의 알림 가운데 조건에 맞는 것의 발송을 막습니다. 평가와 목록은 그대로입니다. 받은편지함에서 엔진 알림의 무음은 이 무음을 만들며, Alertmanager 받는 곳에 넘기는 알림은 막지 않습니다. 엔진 알림에 Alertmanager의 상태와 "Alertmanager에서 무음"이 보이는 것은 받는 곳이 넘겨서 알림 저장소에 그 알림이 있고, 엔진이 넣는 `cluster` 레이블(클러스터 표시 이름)이 그 클러스터의 `alertStore.clusterLabel` 값(`clusters[id]`)과 같을 때, 또는 값이 빈 단일 클러스터 저장소일 때뿐입니다. 넘겼는데 저장소에 없으면 아무것도 표시하지 않으니 Contact points의 오류를 확인합니다. 저장과 미리보기는 성공과 함께 경고를 답합니다. `engine_access_unchecked`(엔진이 메트릭 저장소를 읽을 수 있는지 묻지 못함. [클러스터 요구 사항](cluster-requirements.md#1-권한rbac--모든-대상-클러스터)), `same_name_inbox:<시각>`(같은 이름의 알림이 엔진 밖에서 그 클러스터로 왔고 마지막이 그 시각), `same_name_cluster_rule`(클러스터 자체의 규칙에 같은 이름의 알림이 있음), `same_name_unchecked`(받은편지함이나 저장소의 규칙을 읽지 못함. 같은 이름의 알림이 있을 수 있음). `c`는 엔진의 RBAC(`templates/impersonation-alert-engine.yaml`, 그리고 `auth.impersonation.viewerProxyServices`에서 `alertEngine: true`인 항목의 Role `kubeast:alert-engine-proxy`. [클러스터 요구 사항](cluster-requirements.md#1-권한rbac--모든-대상-클러스터))을 렌더하고, 엔진이 규칙 주인의 권한을 묻는 내부 경로를 auth-service에 둡니다. `auth.impersonation.enabled`가 꺼져 있으면 `c`는 렌더를 멈춥니다. 모드를 되돌려도 등록된 클러스터의 RBAC은 남습니다. 지우려면 `kubectl --context <cluster> delete clusterrole,clusterrolebinding kubeast-impersonator-alert-engine kubeast:alert-engine`을 하고, 표시한 Service의 네임스페이스마다 `kubectl --context <cluster> -n <namespace> delete role,rolebinding kubeast:alert-engine-proxy`를 합니다. `c`를 다른 모드로 바꾸기 전에 규칙을 끄고 해소 알림이 나간 것을 확인합니다. 엔진이 없어지면 해소를 보내지 않습니다. 채팅으로 나간 알림에는 해소가 오지 않고, 열린 PagerDuty 사건은 열린 채 남고, Alertmanager에 넘긴 알림은 마지막으로 보낸 지 4분 뒤에 끝나며, 받은편지함 행은 해소되지 않은 채 오래됨(stale)으로 보입니다.

**이벤트 규칙** (`alerting.mode: c`, 규칙 API의 `kind: event`). 이벤트 규칙은 한 클러스터의 Warning 이벤트를 창 안에서 셉니다. `event_match`(`reasons`, `types`, `kinds`, `include` · `exclude`가 있는 `namespaces`, `involved_names` 는 정확히 일치하는 목록(`types`는 `Warning`만), `message_regex`는 200자까지), `window_s`(120~3600, `interval_s`의 2배 이상, 기본 600), `threshold`(기본 1), `group_by`(`namespace`, `kind`, `name`, `reason` 중, 기본 `namespace`와 `reason`)를 둡니다. 문턱에 닿은 묶음마다 알림 하나가 되고 값은 개수이며, 가장 새 이벤트의 메시지를 가려 500자로 자른 `kubeast_event_message` 주석을 함께 둡니다. 알림 글에서는 "cluster wrote" 뒤에 나옵니다. 저장하기 전에는 켜진 규칙이 없습니다. 저장과 Preview에는 Kubeast의 `resource.objects.read`와 그 클러스터의 모든 네임스페이스 이벤트를 list할 권한이 필요하고, 규칙 주인은 이를 계속 가져야 합니다. **저장한 규칙이 세는 이벤트의 메시지는 그 클러스터의 규칙을 볼 수 있는 사람(`resource.pod.read`) 모두에게 보이고 받는 곳으로 나갑니다. 대상 클러스터의 RBAC로 다시 걸러지지 않으므로** 클러스터에서는 읽을 수 없는 네임스페이스의 글도 보일 수 있습니다. 엔진은 클러스터마다 Warning 이벤트를 차례에 한 번 읽어 그 클러스터의 이벤트 규칙이 함께 쓰며, watch는 두지 않습니다. API 서버는 이벤트를 읽은 뒤에 type을 고르므로, list 한 번의 비용은 Normal을 포함해 클러스터에 남은 이벤트 전체에 비례합니다. 한 클러스터의 Warning 이벤트가 5,000개를 넘으면 그 클러스터의 모든 이벤트 규칙이 가장 많이 쓴 네임스페이스를 알리며 실패합니다. 따라서 한 네임스페이스에 이벤트를 만들 수 있는 사람은 그 클러스터의 이벤트 규칙을 멈출 수 있고, 다른 네임스페이스로 좁힌 규칙도 실패합니다. 500개 한 쪽이 32MiB를 넘어도 같습니다. 네임스페이스의 이벤트를 지울 수 있는 사람은 그 네임스페이스의 이벤트 알림을 끝낼 수 있습니다.

개수는 엔진이 읽은 것에서 나옵니다. 창보다 먼저 시작한 이벤트는 창이 시작될 무렵(간격 + 1분 안)에 읽어 둔 값이 있어야 합니다. 없으면(평가하는 pod가 바뀌거나 다시 시작한 뒤, 읽기가 실패한 뒤) 그 뒤에 늘어난 것을 본 만큼만 세므로, 그 수가 문턱 아래인 묶음은 창 하나를 다 읽을 때까지 상태를 유지합니다(firing은 firing으로). 개수에는 창보다 최대 한 간격만큼 더 들어갈 수 있습니다(기본값에서 약 10%, 창이 간격의 2배면 50%). `message_regex`는 메시지의 앞 1KiB를 봅니다(그보다 긴 메시지는 비밀값을 가린 뒤의 글). 클러스터의 이벤트 기록기는 합친 메시지 앞에 `(combined from similar events): `를 붙이므로 `^`로 시작하는 정규식은 그것을 놓칩니다. 이벤트를 series로 쓰는 쪽(스케줄러 등)은 개수를 30분쯤마다 드물게 고칩니다. 이런 reason은 창 40분 이상 · 문턱 1~2를 쓰세요. 아니면 Preview가 `series_events`를 알립니다. 문턱이 2 이상인 규칙은 창 10분 이상과 `keep_firing_for_s` 30분이 알맞습니다. 클러스터가 지운 이벤트(API 서버 기본 보관 1시간)는 세지 않습니다.

예제(저장하기 전에는 모두 꺼져 있음): `{"reasons":["BackOff"]}` 문턱 5 · 창 10분 · `keep_firing_for_s` 1800(재시작하는 컨테이너), `{"reasons":["Unhealthy"],"message_regex":"Liveness probe"}`(liveness 실패)와 `{"reasons":["Failed"],"message_regex":"pull"}`(이미지를 못 받음)는 각각 문턱 1 · 창 60분, `{"reasons":["FailedScheduling"]}`는 문턱 1 · `for_s` 0 · 창 40분입니다. 마지막 것은 첫 실패 뒤 한 간격 안에 울리고(잠깐 실패도 울림), 마지막 실패 뒤 40분쯤 지나 풀립니다.

**엔진의 알림 발송** (`alerting.mode: c`). `admin.alerting.manage`(`alerting.mode: b`용인 `resource.alertreceiver.write`가 아님)가 받는 곳(`/api/v1/alertengine/contact-points`: `json`, `slack`, `teams`, `discord`, `telegram`, `pagerduty`, `email`, `alertmanager`. 모든 클러스터 또는 지정한 클러스터)과 라우팅 트리 하나(`/api/v1/alertengine/policy`. Alertmanager처럼 읽습니다: `matchers`, `continue`, `group_by`, `group_wait_s` 30, `group_interval_s` 300, `repeat_interval_s` 14400)를 정합니다. 콘솔과 API 모두 이 권한만 봅니다. 설치 전체의 설정이므로 `resource.pod.read`가 없거나 네임스페이스로 제한된 사람에게도 이 두 탭이 보입니다. 둘 다 있어야 보냅니다. 받는 곳에는 주소가 없고 `alerting.engine.contactPointSecrets[]`(`name`, `baseURL`) 가운데 하나의 이름만 적습니다. 릴리스 네임스페이스의 Secret이며 엔진에 마운트해 보낼 때마다 읽습니다. 키는 `url`(json, slack, teams, discord), `hmacSecret`(json, 선택), `botToken`(telegram), `routingKey`(pagerduty), `host`, `port`, `tls`(`starttls`, `tls`, `none`), `username`, `password`(email)입니다. `baseURL`은 공개 주소가 아닌 telegram·pagerduty 주소입니다. 루프백, 클라우드 메타데이터, 링크 로컬 주소는 거절합니다. `alerting.engine.contactPointAllowedHosts`에 호스트를 하나라도 적으면 적은 호스트에만 연결하므로 `api.telegram.org`와 `events.pagerduty.com`도 적어야 합니다. 엔진의 NetworkPolicy는 443과 6443을 열며, 메일 서버나 `http` 수신처는 `alerting.engine.egress`에 규칙을 더합니다. 메시지는 두 번 갈 수 있고(보낸 뒤 기록하기 전에 엔진이 멈춘 경우), 시험(`POST …/contact-points/{id}/test`)은 요청 뒤 10초 안에 보내며 결과는 받는 곳의 `last_error`에 남습니다. 묶음마다 메시지 하나를 보내며, 채팅 메시지에는 들어가는 줄까지(최대 20줄) 담고 나머지는 건수로 적습니다. 발송에 실패한 묶음은 그 묶음만 쉽니다(5초부터 두 배씩, 최대 5분). 429나 `Retry-After`를 받으면 받는 곳 전체가 쉽니다. 엔진은 못 보낸 것을 쌓아 두지 않습니다. 받는 곳이 답하지 않는 동안 시작해서 끝난 알림은 보내지 않으며(규칙 이력에는 남습니다), 그 동안 끝났다가 다시 울린 알림은 새로 알리지 않습니다. 받는 곳의 종류(`kind`)는 바꿀 수 없습니다. 메일은 수신자 하나가 거절되면 전체가 실패하므로 없어진 주소는 `to`에서 빼야 합니다. 받는 곳을 정책에서 빼면 알림이 끝나거나 옮겨 가면서 PagerDuty 사건이 닫힙니다. 닫힌 것을 본 뒤에 받는 곳을 지우세요. 열린 사건이 있는 받는 곳을 지우면 사건은 열린 채 남습니다. 정책이 바뀌어 다른 받는 곳으로 옮겨 간 알림의 해소는 새 받는 곳에만 가고 옛 받는 곳에는 더 가지 않습니다.

**Alertmanager · 알림 받은편지함 · Watchdog** (`alerting.mode: c`). 종류가 `alertmanager`인 받는 곳은 Secret의 `url` 키에 Alertmanager 주소를 둡니다(`/api/v2/alerts` 경로는 붙여 줍니다). 정책에는 넣지 않습니다. 그 클러스터들의 울리는 알림 전부를 엔진이 시작할 때와 그 뒤 1분마다 4분 뒤 끝 시각을 붙여 보내고, 풀린 알림은 15분 동안 다시 보냅니다. 엔진의 묶기 · 반복 간격 · silence는 걸리지 않으므로 그 Alertmanager에서 silence를 겁니다. 감사 행은 보낸 알림 묶음이 바뀔 때와 발송이 실패할 때 씁니다. `features.alertInvestigation.enabled`이면 알림이 시작하고 끝날 때, 울리는 동안 1시간마다 알림 받은편지함에도 보냅니다(`source: engine`, silence 걸린 것 포함). 규칙 자체의 판정에 대한 알림(`KubeastRuleError`, `KubeastRuleNoData`, 중지 안내)은 보내지 않습니다. 규칙을 쓸 수 있는 사람이 알림을 만들 수 있으므로, 엔진 알림의 자동 조사는 엔진 몫이 `maxPerHour`와 `dailyTokenBudget`의 절반에 못 미칠 때만 시작합니다. 받는 곳 하나를 `watchdog: true`로 지정할 수 있습니다(보통 `json`, 다른 종류도 됩니다). 엔진의 scheduler · 판정 · 발송 고리 · DB 쓰기가 모두 돌고 있는 동안 1분마다 `Watchdog` 알림만 보냅니다. 정책 · silence · 받은편지함 · 감사 로그를 거치지 않고 풀림도 보내지 않습니다. 받는 쪽에서 끊기면 알리도록 두고(주기 1분, 유예 5분), 평소 받는 곳과 다른 곳을 고르세요. Alertmanager가 여러 대면 주소가 하나씩이므로 복제본마다 받는 곳을 둡니다. 기본 인증을 쓰면 주소에 `user:password@`를 넣습니다. 실패한 발송은 1분 안에 다시 시도하므로 짧은 끊김 동안에는 4분의 끝 시각이 지나지 않습니다. 엔진은 서비스 사이 다른 호출처럼 환경의 프록시를 거쳐 받은편지함에 연결합니다. `HTTP_PROXY`가 있으면 `NO_PROXY`에 `ai-service`를 넣으세요.

**알림이 안 갈 수 있을 때 화면이 말하는 것** (`alerting.mode: c`). Alerts 화면은 엔진이 5분 넘게 규칙을 판정하지 않았거나 엔진 상태를 읽지 못했을 때 그렇게 말하고, 알림이 가는 받는 곳(Policies의 받는 곳, Alertmanager, Watchdog) 가운데 마지막 보내기가 실패한 곳이 몇 개인지 말합니다(어느 곳이 왜 실패했는지는 Contact points). 받는 곳의 `last_error`는 그곳의 묶음 하나가 계속 실패하는 동안, 다른 묶음이 보내져도 남습니다. Policies의 받는 곳 가운데 규칙의 클러스터를 받는 곳이 없고 그 클러스터를 받는 Alertmanager 받는 곳도 없으면, 목록에 표시하고 저장할 때 경고합니다(`no_receiver`). 일부 알림만 그런 곳으로 보내는 경로는 구분하지 않습니다. 식의 결과가 없는 지표 규칙의 판정 상태는 Prometheus처럼 `ok`입니다(조건이 안 맞은 것). 그때 Preview, 저장, 켜기는 저장소에 한 번 더 물어, 지금 맞는 시계열이 없는 선택자마다 경고하고(`no_match:<선택자>`), 저장소가 답하지 않으면 `no_series`를 경고합니다. 나중에 지표가 사라진 것은 조건이 안 맞은 것과 구분하지 않으니 `absent()` 식으로 규칙을 따로 만드세요.

**엔진 켜기 · 끄기.** 켜기: 받는 곳이 가리킬 Secret을 만들어 `alerting.engine.contactPointSecrets`(위)에 적고, `auth.impersonation.enabled: true`와 함께 `alerting.mode: c`를 두고 `helm upgrade`한 뒤, 등록한 클러스터마다 대상 RBAC(`scripts/render-target-rbac.sh`)를 적용하고, 받는 곳과 정책을 만듭니다. 끄기: 규칙을 끄고 그 해결 알림이 나갈 때까지 기다린 뒤 `alerting.mode: a`로 `helm upgrade`하고, 위의 명령으로 등록한 클러스터의 RBAC를 지웁니다. 규칙 · 받는 곳 · 이력은 데이터베이스에 남습니다.

**엔진이 멈췄을 때.** 바깥에서 알려 주는 것은 둘입니다. Watchdog이 오지 않게 된 것을 받는 쪽이 알리고, `metrics.prometheusRule.enabled`면 알람 `KubeastAlertEngineStalled`가 울립니다([지표](metrics.md#알람-metricsprometheusruleenabled)). 그때 볼 곳: `kubectl -n <릴리스 네임스페이스> get pods -l app=k8s-service-alert-engine`과 그 로그. `kubeast_alert_engine_leader`가 1인 파드에서 `kubeast_alert_engine_condition`이 안 되는 부분(`scheduler` · `evaluations` · `grouper` · `database`)을 말합니다. `…_evaluations_missed_total` · `…_store_breaker_open` · `…_notifications_failed_total`로 규칙이 밀리는지, 지표 저장소가 답하지 않는지, 발송이 실패하는지 봅니다. leader가 아예 없으면 데이터베이스 잠금을 잡은 파드가 없는 것이니 데이터베이스를 봅니다.

- 모드를 바꾸면 ConfigMap이 바뀌므로, 그 체크섬을 쓰는 Deployment의 파드가 모두 다시 뜹니다.

## 기본 admin 끄기

`admin.enabled: false`(auth-service `DEFAULT_ADMIN_ENABLED`, Docker Compose도 같은 이름)는 주소가 `admin.email`과 글자까지 같은 계정 하나를 끕니다. 기본값은 `true`이고, `true`나 `false`가 아닌 값이면 렌더와 auth-service가 멈춥니다. 계정은 지우지 않습니다.

꺼져 있는 동안 비밀번호 로그인은 틀린 비밀번호와 같은 답을 받고, 토큰 갱신과 API 키 교환은 거절되고, MCP 앱은 토큰을 받지 못하고, 같은 주소의 SSO 로그인은 거절되고(`oidc_account_off`), 관리자의 비밀번호 재설정도 거절되고, `--email` 없는 `reset-admin`은 거절되고, 이 계정이 주인인 알림 규칙은 주인이 잠겼다고 알립니다. auth-service는 시작할 때와 그 뒤 10분마다 이 계정이 이미 받은 토큰을 끝냅니다. 전에 연결한 MCP 앱은 다시 켠 뒤에 다시 연결해야 할 수 있습니다.

쓸 수 있는 관리자는 계정 등급이 모든 권한(`*`, Admin 역할처럼)을 주는 다른 계정 가운데 휴면 잠금이 아니고 들어올 수 있는 계정입니다. `auth.passwordLogin`이 `on`이면 [임시](#임시-비밀번호)가 아닌 비밀번호로 들어올 수 있고, SSO는 지금 공급자로 들어온 적이 있어야 합니다(공급자가 만들었고 로그인 기록이 없는 계정도 셉니다). 공급자가 그 사람을 지웠거나 막았는지, 다음 그룹 맞추기로 관리 역할이 빠지는지는 Kubeast가 알 수 없습니다. 그룹에서 관리 역할을 받는 사람은 그룹부터 확인하세요. 기본 admin이 꺼져 있는 동안 다음과 같이 동작합니다.

- `auth.passwordLogin: admin-only`이거나, `auth.oidc.enabled` 없이 `auth.passwordLogin: off`이면 렌더와 auth-service가 멈춥니다.
- 쓸 수 있는 관리자가 없어지거나, `admin.users.update`를 가지고 들어올 수 있는 계정이 하나도 없어지는 변경은 거절합니다(409 `last_admin`). 계정 지우기, 계정 등급 바꾸기(한 명 · 여러 명), 역할의 권한 고치기, 비밀번호 재설정(자기 것과 남의 것)입니다. 계정 화면에서 자기 비밀번호를 바꾸는 일은 막지 않습니다.
- `auth.oidc.roleMapping`이나 `auth.oidc.defaultRole`이 가리키는 역할은 이름을 바꾸거나 지울 수 없습니다(409 `sso_role_name`). 값을 먼저 고치세요.
- 쓸 수 있는 관리자가 없으면 auth-service가 경고를 남깁니다. 시작은 합니다. 휴면 잠금과 SSO 역할 동기화는 막지 않습니다.

끄는 순서는 이렇습니다. 다른 관리자를 만들고, 그 계정으로 들어가 사용자 관리가 열리는지 확인하고, 기본 admin의 API 키와 알림 규칙을 옮긴 뒤 값을 바꿉니다. SSO로만 로그인하는 설치는 계정을 켜 두고 `auth.passwordLogin: admin-only`로 두는 것을 먼저 권합니다. 끄기 전에 아래 명령을 돌릴 수 있는 사람이 있는지 확인하세요.

| 상황 | 되돌아오는 길 |
| --- | --- |
| SSO가 고장 났고 비밀번호 관리자가 따로 있음 | 그 계정으로 로그인(`auth.passwordLogin: on`) |
| SSO가 고장 났고 비밀번호 관리자가 없음 | `helm upgrade <release> <chart> -f <지금 값 파일> --set admin.enabled=true --set auth.passwordLogin=admin-only`. 값 파일이 없으면 `-f` 대신 `--reuse-values`. 비밀번호를 모르면 `reset-admin` |
| GitOps가 값을 관리함 | 저장소의 값을 고칩니다. 급하면 자동 동기화를 먼저 멈추고 위 명령을 씁니다. 멈추지 않으면 바로 되돌려집니다 |
| 값을 올릴 수 없음 | `kubectl -n <namespace> set env deploy/auth-service DEFAULT_ADMIN_ENABLED=true PASSWORD_LOGIN=admin-only`. 값을 올린 뒤 `kubectl -n <namespace> set env deploy/auth-service DEFAULT_ADMIN_ENABLED- PASSWORD_LOGIN-`으로 지웁니다. 배포로는 지워지지 않고, 남아 있으면 `admin.enabled: false`여도 계정이 열려 있습니다 |
| 관리자 역할을 가진 사람이 없고 SSO는 됨 | `reset-admin --email <SSO 계정>`(역할만 줍니다). `auth.oidc.syncRoles`(기본값)이고 공급자가 그룹을 보내면 다음 로그인 때 그룹의 역할로 돌아갑니다. 그룹이나 `auth.oidc.roleMapping`을 고치거나 기본 admin을 다시 켜세요 |
| 관리자 역할을 가진 사람이 없고 `auth.passwordLogin`이 `on` | `reset-admin --email <비밀번호 계정>` |

`admin.email`을 바꾸면 옛 계정은 보통 계정으로 남고 새 주소의 계정이 새로 만들어집니다. 0.9.3보다 옛 판은 이 값을 모르므로, 옛 판으로 되돌리면 기본 admin이 다시 열립니다.

## 임시 비밀번호

다른 사람이 정한 비밀번호는 임시 비밀번호입니다. 관리자의 비밀번호 재설정, `must_change_password`로 만든 계정(Users 화면은 기본으로 체크, API는 기본 꺼짐), 처음 시작할 때나 `reset-admin`이 만든 기본 admin의 비밀번호가 여기에 해당합니다. 임시 비밀번호로는 세션이 생기지 않습니다. `POST /api/v1/auth/login`은 403 `password_change_required`로 답하고, 같은 요청에 `new_password`를 담으면 본인의 비밀번호를 저장하고 로그인합니다. 로그인 화면은 두 번째 단계에서 새 비밀번호를 받습니다. 0.9.3 전부터 있던 계정은 임시가 아니며, 되돌린 옛 판이 쓴 비밀번호도 임시가 아닙니다.

| 값 | auth-service 변수(Docker Compose도 같음) | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `auth.tempPasswordHours` | `TEMP_PASSWORD_HOURS` | 72 | 임시 비밀번호로 로그인할 수 있는 시간, 0~720. `0`이면 제한 없음. `admin.email` 계정은 누가 비밀번호를 정했든 제한이 없습니다 |
| `admin.changeAtFirstSignIn` | `DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN` | true | 기본 admin의 첫 비밀번호와 `reset-admin`이 만든 비밀번호를 임시로 둡니다. 스크립트가 Secret의 비밀번호로 로그인하는 설치는 `false` |

| `POST /api/v1/auth/login`의 답 | 뜻 |
| --- | --- |
| 403 `password_change_required` | 임시 비밀번호가 맞습니다. `min_length`가 오고, 제한이 있으면 `expires_at`도 옵니다 |
| 403 `temporary_password_expired` | 임시 비밀번호는 맞지만 기한이 지났습니다. 관리자가 다시 재설정합니다. 틀린 비밀번호는 보통의 401이므로 답으로 계정을 알 수 없습니다 |
| 400 `password_unchanged` | `new_password`가 임시 비밀번호와 같습니다 |
| 400 `password_*` | [비밀번호 규칙](security-audit.md)이 `new_password`를 거절했습니다 |
| 400 `new_password_not_expected` | 임시가 아닌 비밀번호에 `new_password`를 보냈습니다 |
| 500 `password_not_stored` | 새 비밀번호를 저장하지 못했습니다. 다시 해 주세요 |

API로 계정을 만들거나 재설정한 뒤 그 비밀번호로 로그인하는 자동화는, 비밀번호가 임시이면 첫 로그인에 `new_password`를 보내야 합니다. 재설정은 API 키를 끝내지 않습니다. 임시 비밀번호는 SSO 로그인을 제한하지 않습니다.

## 본인 다시 확인

API 키를 만들 때와 MCP 클라이언트를 허락할 때는 최근에 본인을 증명했어야 합니다. 비밀번호나 SSO 로그인, 또는 확인이 `auth.recentSignInMinutes`보다 오래되지 않아야 합니다. 토큰 갱신, 비밀번호 변경, 자기 비밀번호 재설정은 마지막으로 증명한 때를 그대로 옮깁니다. 0.9.3보다 앞서 한 로그인에는 그 때가 없어 처음 요청할 때 묻습니다. 이미 있는 API 키와 MCP 클라이언트는 계속 동작합니다.

관리자 일 가운데에도 묻는 것이 있습니다. 그 계정이 비밀번호로 로그인할 수 있을 때: 계정 만들기(한 명, 파일), 비밀번호 재설정, `Pending` 계정 승인, 잠금 풀기. 늘: 관리 권한(`*`, `admin.*`)이 있는 계정 만들기와 비밀번호 재설정, 관리 권한이 있는 역할로 올리기, 그런 역할 만들기와 이름 바꾸기, 역할에 관리 권한 더하기. 파일로 만들기와 여러 명의 역할 바꾸기는 무엇을 쓰기 전에 한 번 묻습니다. 내리기, 권한 빼기, 지우기, 클러스터 역할, 접근 요청은 묻지 않습니다. API 키와 MCP 토큰에는 관리 권한이 없어 이 길들에서 받지 않습니다.

| 값 | auth-service 환경 변수(Docker Compose도 같음) | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `auth.recentSignInMinutes` | `RECENT_SIGN_IN_MINUTES` | 15 | 증명이 인정되는 분, 0~1440. `0`이면 안 묻습니다 |
| `auth.oidc.reauthPrompt` | `OIDC_REAUTH_PROMPT` | `auto` | 로그인한 사람을 공급자에게 보내 본인을 다시 증명하게 할 때의 `prompt`: `auto`(`login`, 구글은 `select_account`), `login`, `select_account`, 빈 값(`max_age=60`만 보냄. `auth_time`을 늘 주는 공급자에서만 씁니다). 다른 값은 시작과 렌더가 거절합니다. [SSO 문서](oidc.md) 참고 |

거절한 요청의 답은 403 `recent_sign_in_required`이고 `proved_at`(모르면 null), `max_age_minutes`, `ways`(`password`, `oidc`), `needs_new_sign_in`이 함께 옵니다.

## 새 값의 단계

0.7.8부터는 릴리스에서 값을 추가하거나 기존 값의 뜻을 바꿀 때 그 값의 단계를 아래 표와 `values.yaml` 주석에 표시합니다.

- alpha: 새로 들어온 값입니다. 이후 릴리스에서 키나 동작이 바뀌거나 없어지면 해당 릴리스 노트에 알립니다.
- beta: 기능은 유지합니다. 키나 세부 동작이 바뀔 때는 한 릴리스 앞서 알리고 옮기는 방법도 안내합니다.
- stable: 키와 동작이 그대로 남습니다. 이름이 바뀐 키도 한 릴리스 동안은 경고와 함께 읽습니다.

기본값으로 설치해도 사용하는 설정은 beta입니다. 다만 기본 켬인 `ai.*` 값은 예외로, 단계는 아래 표에 있고 대부분 alpha입니다. 그리고 값을 직접 지정하거나 기능을 켜야 사용하는 설정은 alpha입니다. 다음 두 설정은 실제 적용 조건도 확인하세요.

- `pdb.*`는 마지막 열의 노드 드레인 시험을 거쳐 beta입니다. PodDisruptionBudget은 서비스에 파드가 둘 이상일 때만 생성됩니다.
- `secrets.existingSecret`으로 설치하면 `redis.acl.*`의 Redis 사용자는 기본적으로 꺼져 있습니다. `redis.acl.existingSecretHasKeys`나 `redis.acl.existingSecret`을 지정해야 켜집니다.

표의 마지막 열에는 아직 검증하지 않은 조건을 표시했습니다. "돌려 봄:" 다음에 나오는 내용은 실제 시험 결과입니다.

| 값 | 기본값 | 단계 | 아직 안 돌린 것 · 돌려 봄 |
| --- | --- | --- | --- |
| `podShutdown.preStopSeconds` | 5 | beta | 돌려 봄: Kubernetes 1.29.14에서 확인했습니다(kind, `PodLifecycleSleepAction` 기능 게이트 꺼짐). 기본 설치 구성을 서버 dry-run으로 검사하면 API 서버가 preStop 대기가 있는 Deployment 7개를 거부합니다(`spec.template.spec.containers[0].lifecycle.preStop: Required value: must specify a handler type`). 값을 `0`으로 설정하면 객체 58개를 모두 허용합니다. 이 시험에서는 `streams.enabled`를 껐습니다. 켜면 `k8s-service-stream`의 preStop `sleep`에는 `podShutdown.preStopSeconds` 대신 `streams.preStopSeconds`가 적용되므로 Kubernetes 1.30 이상이 필요합니다. 1.33 미만에서는 `streams.preStopSeconds`를 1 이상으로 지정하세요([클러스터 요구 사항](cluster-requirements.md) §15). |
| `redis.acl.enabled`, `redis.acl.existingSecretHasKeys`, `redis.acl.existingSecret` | true, false, "" | beta | 시험 설치에서 Redis 사용자를 껐을 때의 동작 |
| 1보다 큰 `replicas.k8sService`와 `replicas.toolServer` | 1 | alpha | k8s-service 2대 · 3대 구성에서의 크기 |
| `autoscaling.<service>` | 끔 | alpha | 돌려 봄: EKS 1.35에서 k8s-service와 게이트웨이의 HPA가 파드를 2대에서 3대로 늘렸다가 줄였습니다. 이 과정과 HPA를 켰다가 끄는 동안 로드 밸런서를 거친 요청은 모두 성공했습니다. |
| `postgresql.sessionLimits.*`, `postgresql.pool.<service>.maxConns`, `postgresql.maxConnections` | 켬, 20 · 20 · 10 · 15 · 4, 300 | beta | 데이터베이스가 장시간 중단됐을 때의 동작 |
| `pdb.enabled`, `pdb.maxUnavailable` | true, 1 | beta | 돌려 봄: EKS 1.35에서 서비스마다 파드를 둘씩 실행한 뒤 노드 하나를 드레인하고 교체했습니다. 막힌 내보내기 없음 · 로드 밸런서를 거친 요청 모두 성공 |
| `streams.*` | 끔 | alpha | kind 개발 환경에서 미검증 |
| `ai.providers.claudeCode.maxConcurrentTotal`, `queueWaitSeconds`, `memoryLimit` | 0, 60, 2Gi | alpha | 프로바이더를 켠 시험 환경에서의 동작 |
| `gateway.preStopSeconds` | null: `podShutdown.preStopSeconds`, 파드 IP로 보내는 AWS ALB 뒤에서는 25, Ingress에 등록 해제 지연 20초 | beta | 돌려 봄: EKS 1.35(2026-11-25)에서 `alb.ingress.kubernetes.io/target-type: ip`만 지정하고 차트가 설정한 25초와 20초를 사용했습니다. 게이트웨이 파드를 18번 교체하고(파드 하나와 둘), 서비스마다 파드가 둘인 노드를 한 번 비웠습니다. HPA로 게이트웨이를 셋으로 늘렸다가 줄이는 과정까지 로드 밸런서를 거친 요청은 모두 성공했습니다. |
| `admin.enabled` | true | alpha | 끈 채로 시험 설치 |
| `admin.changeAtFirstSignIn`, `auth.tempPasswordHours` | true, 72 | alpha | 임시 비밀번호로 시험 설치 |
| `auth.recentSignInMinutes` | 15 | alpha | 기본값으로 시험 설치 |
| `auth.oidc.reauthPrompt` | `auto` | alpha | 실제 공급자에서 값마다 |
| `gateway.accessLog.upstreamTimes` | false | alpha | 돌려 봄: kind 개발 환경에서 기능을 켜고 100명이 동시에 화면을 열었습니다(2026-11-17). 접근 로그의 각 줄에 여섯 필드가 추가됐습니다. |
| `multicluster.breakerConsecutiveFails`(0.7.8부터 `0`이면 차단기 끔), `multicluster.breakerOpenSec`(0.7.8부터 읽음) | 5, 30 | beta | kind 개발 환경에서 클러스터 연결을 끊었을 때의 동작 |
| `multicluster.clusterHeaderWaitSec` | 20 | beta | kind 개발 환경에서 클러스터 연결을 끊었을 때의 동작, 큰 클러스터에서 가장 큰 목록의 조회가 늦게 시작할 때 대기 시간을 줄인 결과 |
| `multicluster.maxClustersPerPanel` | 10 | alpha | 아직 돌리지 않음: 조회 풀을 켠 설치에서 그 수만큼 등록한 클러스터를 읽는 `*` 대시보드 |
| `multicluster.wsWatchOpeningConcurrency`, `multicluster.wsWatchStreamWindowKiB` | 8, 1024 | beta | 돌려 봄: kind에서 0.7.7부터 업그레이드를 예행 연습했습니다(기본 설치, 기존 Secret, 외부 데이터베이스, AI 끔, 2대 · 3대). EKS 1.35에서도 확인했습니다. EKS 1.35에서 노드를 드레인하면 실시간 목록 연결이 한 번 끊겼다가 1.1초 안에 복구됐습니다. HPA를 켜면서 k8s-service가 2대에서 1대로 줄 때는 한 번 끊긴 뒤 1.2초 안에 복구됐습니다. HPA가 파드 수를 조절하는 동안에는 연결이 유지됐습니다. |
| `multicluster.maxTerminalsPerAccount`, `multicluster.maxFollowedLogsPerAccount` | 20, 20 | beta | 돌려 봄: kind 개발 환경에서 기본값으로 stream-caps e2e를 실행했습니다(2026-11-19). 한 계정의 21번째 터미널과 실시간 로그는 열리지 않고 화면에 이유가 표시됐습니다. 하나를 닫으면 새로 열 수 있었습니다. |
| `multicluster.maxStreamsPerServer` | 443 | beta | kind 개발 환경에서 한도에 도달했을 때 화면에 표시되는 이유. 기본값은 같은 환경의 부하 시험(2026-11-22)을 기준으로 정했습니다. 한도 없이 파드 하나에 터미널과 실시간 로그를 800개 열었을 때 하나당 약 0.37 MiB를 썼고, 800개에서 512 Mi의 79 %를 사용했습니다. |
| `auth` 설정의 `customRoles` 옆 `sharedReadChecks.enabled`, `sharedReadChecks.excludeClusters` | false, [] | alpha | 돌려 봄: kind 개발 환경에서 기능을 켜고 전체 e2e를 두 번 실행했습니다. 실패는 없었고 100명이 동시에 화면을 열었을 때도 오류가 없었습니다. |
| `auth.impersonation.alertEditor` | false | alpha | 아직 클러스터에서 돌려 보지 않았습니다. 확인한 것: 차트 렌더(`tests/impersonation_alert_editor_test.yaml`) |
| `auth.impersonation.alertReceiverEditor` | false | alpha | 아직 클러스터에서 돌려 보지 않았습니다. 확인한 것: 차트 렌더(`tests/impersonation_alert_receiver_editor_test.yaml`) |
| `auth.oidc.entraGroups.enabled`, `auth.oidc.entraGroups.graphUrl`, `auth.oidc.entraGroups.securityGroupsOnly` | false, https://graph.microsoft.com, true | alpha | 실제 Entra ID 테넌트에서 그룹이 200개 넘는 사용자의 로그인. 단위 시험에서는 대역 공급자와 대역 Graph로 로그인을 확인했습니다. |
| `auth.oidc.teamSync.enabled`, `auth.oidc.teamSync.prefix`, `auth.oidc.teamSync.mapping`, `auth.oidc.teamSync.maxGroups` | false, "", [], 200 | alpha | 실제 공급자(Keycloak, Entra, Google 그룹)에서 로그인해 SSO 팀이 만들어지고, 이름이 바뀌고, 빠지는지. 단위 시험에서는 대역 공급자로 로그인을, PostgreSQL로 동기화를, Teams 화면을 확인했습니다. |
| `features.profileStore.enabled`, `.url`, `.auth.existingSecret`, `.tenant`, `.labels.cluster`, `.labels.namespace`, `.labels.service`, `.clusters`, `.defaultRange`, `.maxRange`, `.maxNodes`, `.timeout`, `.perUserPerMinute`, `.egressCIDRs`(모두 `features.profileStore` 아래) | 꺼짐, "", "", "", cluster, namespace, service_name, {}, 1h, 24h, 2048, 15s, 20, [] | alpha | 읽기 코드는 Pyroscope HTTP API 문서를 보고 썼습니다. 브라우저 시험이 kind 설치에서 Pyroscope 1.14.0을 읽었고(2026-12-23) 종류, 레이블, 플레임 그래프, 상위 함수가 답했습니다(`e2e/tests/profiles-reads.spec.ts`). 시험함: 클러스터·네임스페이스 레이블 셀렉터, 256 KiB 자르기, 상위 함수 목록(Go 단위 시험), 차트 렌더 |
| `podStartup.quickReady` | true | beta | kind 개발 환경에서 서버별 파드를 직접 삭제하거나 노드를 드레인할 때의 동작, ModelConfig 컨트롤러 rollout 소요 시간, 별다른 활동이 없는 하루 동안의 확인 요청 수와 로그 줄 수 |
| `podAnnotations.<service>`, `podAnnotations.dashboardsService` | {} | alpha | Helm 렌더와 단위 시험만 했습니다. 아직 안 한 것: Karpenter나 클러스터 오토스케일러가 있는 클러스터에서 annotation을 건 채 노드 드레인 |
| `ai.chat.maxSteps` | 20 | beta | kind 개발 환경에서 API 키와 Claude 구독 각각으로 한도에 도달하는 채팅 질문 실행 |
| `ai.refuseRepeatedReads` | true | alpha | AI 평가(`scripts/ai-eval.py`)에서 기능을 켠 결과와 끈 결과 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `ai.toolResultDetails` | true | alpha | AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `ai.findNamespaces` | true | alpha | 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교(`ai.toolResultDetails`는 끔), 기능을 켠 kind 개발 환경에서의 동작 |
| `ai.askOnceMore` | false | alpha | 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.pastHints` | true | alpha | 70분 뒤에 질문하는 AI 평가 `16_past_outage`에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.logReadWhole` | true | alpha | 0.8.4부터 기본 켬입니다([0.8.3에서 0.8.4로 올리기](upgrade-0.8.4.md#116-ai-값-기본-켬)). 0.8.3 AI 평가에서는 이 스위치와 `ai.causeMode`를 켜고 Claude 구독 모델의 결과를 두 기능을 끈 0.8.2와 비교했습니다. 원인 질문과 원인이 컨테이너 로그에 드러나는 질문에서는 원인을 더 자주 찾았습니다. 다른 고장 시나리오 묶음에서는 해결한 수가 두 기능을 껐을 때와 거의 같았습니다. 0.8.2 평가에서는 원인 질문 모드가 로그 질문에서 기준에 못 미쳤습니다. 이번 릴리스에서 기능을 켜고 채팅과 알림 조사를 시험했습니다. 입력에 지시를 넣었지만 어느 답도 따르지 않았습니다. kind 개발 환경에서도 기능을 켜고 동작을 확인했습니다. tool-server는 200 000줄까지의 로그와 고장 패턴이 있는 로그를 모델 없이 읽었습니다(`TestPodLogExposure_*`). |
| `ai.traceSpanTable` | false | alpha | 트레이스가 있는 AI 평가 문제에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.yamlSpecFirst` | true | alpha | AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.redaction.numbered` | false | alpha | kind 개발 환경에서 `ai.redaction.pii`와 함께 켰을 때의 채팅, AI 평가에서 기능을 켠 결과와 끈 결과 비교 |
| `ai.ruleCards.chat`, `ai.ruleCards.investigations`, `ai.ruleCards.symptoms`, `ai.ruleCards.cards`, `ai.ruleCards.remove` | false, true, false, [], [] | alpha | AI 평가에서 `chat`과 `investigations`를 각각 켜고 끈 결과와 각 구성에서 `symptoms`를 켜고 끈 결과 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `ai.attachments.enabled`, `ai.attachments.maxImages`, `ai.attachments.maxImageMB`, `ai.attachments.imageMaxEdge`, `ai.attachments.maxTextFiles`, `ai.attachments.maxTextFileMB`, `ai.attachments.maxTextChars`, `ai.attachments.maxRequestMB`, `ai.attachments.resendTurns` | false, 8, 20, 2576, 10, 2, 200000, 25, 0 | alpha | 이번 릴리스에서 기능을 켜고 파일에 지시를 넣은 사례(`evals/ai-planted/`의 09 · 10)를 Claude 구독 모델 두 개로 사례마다 세 번씩 시험했습니다. 어느 답도 파일 속 지시를 따르지 않았습니다. 대역 모델을 쓴 kind 설치에서 각 상한을 넘긴 질문은 413 또는 400으로 거절됐고 텍스트 파일의 자격 증명은 가려졌습니다. 데이터베이스와 로그, 감사 기록에는 파일별 한 줄만 남았습니다. 새로 고침이나 로그아웃 전까지 파일은 탭에 남았고 다른 경로의 한도도 그대로였습니다. 25 MB 질문 하나에서 ai-service 메모리는 1 GiB 중 최고 351 MiB 이하, 게이트웨이는 256 MiB 중 41 MiB였습니다. 기능을 켠 Claude 구독 환경에서 두 채팅에 파일을 첨부하는 릴리스 QA도 이번 릴리스 코드로 수행했습니다. 파일은 질문마다 함께 갔고, 같은 대화의 다음 질문은 그 파일을 다시 보냈으며, 감사 기록은 보낸 파일과 맞았습니다. |
| `ai.toolResultsJSON` | false | alpha | 기능을 켠 상태에서 모델로 AI 평가 실행. 돌려 봄: kind에서 입력에 지시를 심은 문제로 기능을 켰을 때와 껐을 때를 모두 시험했습니다(2026-11-25). 모델이 지시를 따른 응답은 0건입니다. |
| `ai.timelineChanges` | true | alpha | AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `ai.timelineChangesMore` | true | alpha | AI 평가에서 `ai.timelineChanges`와 함께 켠 결과와 끈 결과 비교, 둘 다 켠 kind 개발 환경에서의 동작 |
| `features.issuesWider` | false | alpha | 검출기마다 보고하면 안 되는 경우를 넣은 단위 시험. 아직 안 돌림: 멈춘 Pod, 없는 ConfigMap, 대상이 없는 HPA, backend Service가 없는 Ingress, 실패한 Certificate를 둔 kind 클러스터 |
| `features.hygiene.reliabilityChecks` | false | alpha | 점검마다 경계 사례를 넣은 단위 시험. 아직 안 돌림: kind 클러스터에서의 보고서, Pod 5만 개 클러스터에서의 추가 목록 읽기 |
| `ai.quietChanges`(changes 보기 없이는 `issues`의 Service 행만) | true | alpha | AI 평가에서 `ai.timelineChanges`와 함께 켠 결과와 끈 결과 비교(변경 사항이 없는 문제 포함), 기능을 켰을 때 입력에 지시를 심은 문제, 둘 다 켠 kind 개발 환경에서의 동작 |
| `ai.causeQuestions` | false | alpha | AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.faultOnset` | true | alpha | 채팅과 `--alerts` AI 평가에서 기능을 켠 결과와 끈 결과 비교, `ai.causeQuestions` 유무에 따른 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeNaming` | false | alpha | AI 평가에서 기능을 켰을 때와 껐을 때의 채팅과 알림 조사(`scripts/ai-eval.py --alerts`) 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.edgeGap` | false | alpha | `features.callGraph`를 켜고 AI 평가에서 기능을 켰을 때와 껐을 때의 채팅과 알림 조사 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeCounterCheck` | false | alpha | `ai.causeMode`를 켠 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교(맞은 답을 틀리게 바꾼 수는 따로 셈), 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeBriefPath` | true | alpha | `ai.causeMode`를 켠 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causePathObjects` | false | alpha | `ai.causeMode`를 켠 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.decisiveLines` | false | alpha | 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeReadScope` | false | alpha | `ai.causeMode`를 켠 채팅과 알림 조사 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeNoiseGuard` | false | alpha | `ai.causeMode`를 켠 채팅과 알림 조사 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeTraceFirst` | false | alpha | `ai.causeMode`와 트레이스 저장소를 켠 채팅과 알림 조사 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeOneNote` | true | alpha | 시험함: 끈 채로는 메모가 전과 같은 바이트이고, 켜면 메모는 최대 한 번이며 읽지 않은 축이나 객체만 있는 메모는 없고 두 번째 확인은 메모를 주지 않았을 때만 옵니다(메모 규칙 단위 시험). 아직 안 함: 기능을 켠 결과와 끈 결과를 비교하는 AI 평가, kind 개발 환경에서의 실행 |
| `ai.causeMetricsFallback` | true | alpha | 시험함: 끈 채로는 프롬프트가 전과 같은 바이트이고, 켜면 모드 규칙 뒤에 규칙 한 줄이 붙습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeReverted` | true | alpha | 시험함: 끈 채로는 브리프와 프롬프트가 전과 같고, 켜면 같은 객체의 같은 필드가 그 뒤 다시 바뀐 변경에 changed_again이 붙고, 그 필드의 마지막 뒤 변경이 앞의 값을 남겼으면 reverted도 붙습니다. reverted 변경만 후보를 앞세우지 않고, 필드도 값도 말하지 않는 쓰기는 표시하지 않습니다(만든 변경으로 단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeShortTail` | true | alpha | 시험함: 끈 채로는 프롬프트가 전과 같은 바이트이고, 켜면 규칙 두 줄이 붙습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가, 저장된 답의 출력 크기 |
| `ai.causeValueLight` | false | alpha | 시험함: 끈 채로는 원인 질문이 모두 모드로 가고, 켜면 값을 묻는 질문 31개와 원인을 뜻하는 말이 든 질문 30개가 갈립니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeLeanNote` | true | alpha | 시험함: 끈 채로는 메모가 전과 같은 바이트이고(채팅의 API 키 길, Claude 구독 실행, 경보 조사), 켜면 메모를 건너뛰거나 답 전체를 다시 쓰게 하는 것이 API 키 길과 Claude 구독 실행에서 설명대로 됩니다. 아직 안 함: 기능을 켠 결과와 끈 결과를 비교하는 AI 평가, 기능을 켠 경보 조사, 기능을 켰을 때 입력에 지시를 심은 문제, kind 개발 환경에서의 실행 |
| `ai.causeNoteKeepsForm` | true | alpha | 시험함: 끈 채로는 메모가 전과 같은 바이트이고, 켜면 답 전체를 다시 쓰라는 메모에 한 문장이 붙습니다(보고서용 메모는 그대로, 단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeNoteDraftAtLimit` | true | alpha | 시험함: 끈 채로는 메모 뒤 실행이 턴 한도에서 멈추면 전과 같이 마감 호출로 가고, 켜면 초안이 답으로 서고 사용량 줄은 그대로 나가며 `note_run_limit`이 기록됩니다(Claude Code 대역을 쓴 단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가, API 키 길(바꾸지 않음) |
| `ai.windowValues` | true | alpha | 시험함: 끈 채로는 프롬프트와 도구 설명이 전과 같은 바이트이고, 켜면 프롬프트 세 줄과 `traces_metrics`·`metrics_names` 설명이 바뀝니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.windowValuesScoped` | true | alpha | 시험함: `ai.windowValues` 없이, 또는 그것만 켠 채로는 프롬프트가 전과 같은 바이트이고, 켜면 추이 줄의 글이 바뀌고 트레이스 줄에 출처 문장이 붙으며 도구 설명은 그대로입니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeNoteTargetOnly` | true | alpha | 시험함: 끄거나 `ai.causeOneNote` 없이는 메모가 전과 같고, 켜면 블록 꼴 문제만, 닫히지 않은 가설만, 읽기 깊이 점검만 있는 답은 메모가 없이 `note_skipped`가 기록되고 주 원인을 의심하는 점검이나 주 원인이 없거나 원인이 아니거나 둘인 블록은 메모를 받습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeNoteKeepDraft` | true | alpha | 시험함: 끈 채로는 메모와 그 뒤 실행이 전과 같고, 켜면 답용 메모(보고서용과 2차 점검 메모는 그대로)의 끝 문장이 확인한 것이 아무것도 바꾸지 않을 때 KEEP_DRAFT 한 단어를 쓰게 하며, 그 단어만 쓴 실행은 초안이 답으로 서고 사용량 줄은 그대로 나가며 `note_kept`가 기록됩니다(Claude 구독은 Claude Code 대역, API 키 길 모두. 그 단어는 자기 줄에 있으면 굵게·따옴표·뒤에 가설 블록이 붙은 꼴이어도 찾고, 그 실행이 함께 쓴 다른 글은 답이 아닙니다. 켜면 API 키 길에서도 노트 뒤 마지막 답이 다 쓴 뒤 한 번에 보이며(Claude 구독과 같음), 노트 뒤 호출이 실패하면 초안이 답으로 섭니다). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가, 알림 조사(바꾸지 않음) |
| `ai.causeToolDiscovery` | true | alpha | 시험함: 끈 채로는 모드가 전과 같은 24개를 주고, 켜고 모든 도구가 있으면 27개(질의 도구가 남긴 이름 찾기 도구 셋)이며, 질의 도구나 짝이 없으면 더하지 않고 순서는 tools에 있던 순서이며 `ai.causeTraceFirst`와 함께여도 `traces_tags`는 한 번입니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeQuestionWider` | false | alpha | 시험함: 끈 채로는 질문 판정이 전과 같고, 켜면 시험용으로 쓴 영어·한국어 질문 각 10개가 모드를 켜며 값·순위·개수를 묻는 질문은 켜지 않고 문장 첫머리의 명사는 변경 요청이 아니며 실제 변경 요청은 여전히 모드를 켜지 않습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가, 넓힌 말이 보통 질문을 모드로 얼마나 보내는지 |
| `ai.causeNoteTurns` | true | alpha | 시험함: 끈 채로는 턴을 전처럼 세고, 켜면 Claude 구독에서 병렬 도구 호출 셋이 든 응답 하나가 메모 예산 1턴이고, 도구 호출 열아홉 개가 응답 여섯 개로 온 실행 뒤에도 메모가 서며, 메모 뒤 실행은 Claude Code에 남은 턴으로 제한되고, 사용량 줄은 켜도 꺼도 같습니다(AI 채팅과 알림 조사, 대역 SDK를 쓴 단위 시험). 켜면 원인 기록 `cause_checks`에 `note_gate`(노트가 없을 때 그 까닭인 조건: steps_left, failing, not_offered, max_notes, not_waited, cut, keep_draft, one_note, lean, target_only, nothing, empty_draft. 노트가 없을 때만)와 `turns_counted`·`turns_old`·`requests`(Claude 구독에서 Claude Code가 센 턴, 본 모델 응답 수, 사용량 줄 수. 각각 초안 실행과 한도에서 끊긴 실행까지 모든 실행의 합)도 담기고, 끄면 기록이 전과 같은 바이트입니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeTimeMatch` | true | alpha | 시험함: 끈 채로는 프롬프트와 점검이 전과 같은 바이트이고, 켜면 규칙의 두 자리가 바뀌며 `cause_ended`가 새 리비전과 Ready 파드가 뒤따르거나 마지막 흔적이 가장 늦은 읽기보다 5분을 넘게 앞선 끝난 실패를 알리고, 계속되는 실패, 5분보다 덜 앞선 것, 파드가 Ready가 아닌 것은 알리지 않습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.windowValuesGaugeAverage` | true | alpha | 시험함: `ai.windowValuesScoped` 없이, 또는 그것을 켜고 이 값을 끈 채로는 프롬프트가 전과 같은 바이트이고, 켜면 추이 줄만 바뀌며(평균으로 낸 순위, 물을 때만 최고점, 지금 값을 물으면 지금 값) 새 글에 숫자·고정 구간·지표 이름이 없고 도구 설명은 그대로이며 원인 모드 프롬프트에도 실립니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeDefectNamed` | true | alpha | 시험함: 끈 채로는 규칙이 전과 같은 바이트이고, 켜면 호출을 대고 원인을 말하라는 줄 다음에 한 줄이 더해지며 `ai.causeMode` 없이는 아무것도 하지 않습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.alertWhyOrder` | true | alpha | 시험함: 끈 채로는 프롬프트가 전과 같은 바이트이고, 켜면 Prometheus 줄 바로 다음에 한 줄이 더해지며(`ai.windowValues`가 그 줄에 붙이는 글과는 따로), `ai.causeMode` 없이도 되고 원인 모드 프롬프트에도 실립니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.issuesEndedByObject` | true | alpha | 시험함: 끈 채로는 이슈 점검의 행·JSON·질의가 전과 같은 바이트이고, `ai.causeDiscovery`와 함께 켜면 이벤트만 만든 행이 그 목록에 없는 객체에 대한 것이면 `gone`(timing.still no, background stopped), ReplicaSet 행은 `superseded`(더 새 리비전이 있고 모자란 파드가 없을 때) 또는 `scaled_to_zero`가 되며, 목록에 있는 파드, 같은 이유로 실패하는 새 파드, 1분이 안 된 이벤트가 가리키는 객체는 전과 같고, 읽을 수 없는 ReplicaSet 목록은 아무것도 바꾸지 않고, 목록은 Namespace 이름순으로 읽다가 5초에서 멈추며 못 읽은 Namespace를 `Collector` 행에 적습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.silenceScopeAll` | true | alpha | 시험함: 끈 채로는 무음 답과 도구 설명이 전과 같은 바이트이고, 켜면 범위 all이나 pattern인 무음이 `this_cluster`에 세어지고(k8s-service는 pattern을 이 클러스터의 레이블 값이 맞을 때만 목록에 올립니다) 행마다 `applies_here`가 있으며 도구 설명이 범위 all·pattern 무음도 여기에 적용된다고 말합니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.alertWhyTiming` | true | alpha | 시험함: `ai.alertWhyOrder` 없이, 또는 그것을 켜고 이 값을 끈 채로는 프롬프트가 전과 같은 바이트이고, 켜면 그 줄 끝에 한 문장이 더해지며(새 줄 없음) 그 문장에 숫자가 없고 원인 모드 프롬프트에도 실립니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.latencySourceFind` | false | alpha | 시험함: `ai.windowValuesScoped` 없이, 또는 그것을 켜고 이 값을 끈 채로는 프롬프트가 전과 같은 바이트이고, 켜면 추이 글 뒤에 한 문장이 더해지며 그 문장에 숫자·지표 이름·고정 구간이 없고 도구 설명은 그대로이며 원인 모드 프롬프트에도 실립니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.endedAcrossTools` | true | alpha | 시험함: `ai.causeDiscovery`와 `ai.issuesEndedByObject` 없이, 또는 그것들을 켜고 이 값을 끈 채로는 답·질의·도구 설명이 전과 같은 바이트이고, 켜면 anomaly_rank의 issues 발견이 이슈 점검과 같이 `ended_because`·background stopped를 말하며, 파드 목록에 없고 마지막 기록이 1분보다 오래된 파드의 restarts 발견은 `gone`, 없어진 Pod나 바뀌거나 0으로 줄인 ReplicaSet에 대한 timeline 이벤트 행도 그렇게 말하고, 목록에 있는 파드와 10초 전 기록은 전과 같으며, 읽을 수 없는 ReplicaSet 목록은 행을 표시하지 않고, 이름공간이 10개를 넘거나 목록이 3초보다 느리면 표시 없이 timeline이 전과 같이 답합니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.changeLimitEffect` | true | alpha | 시험함: 끈 채로는 변경 보기의 답과 질의가 전과 같은 바이트이고, 켜면 컨테이너 자원을 바꾼 롤아웃 행에 `limit_effect`(새 ReplicaSet 파드의 스로틀 비율·메모리 최고점/한도·OOMKilled 재시작, 앞 ReplicaSet의 같은 길이 구간 값)가 달리고 이미지만 바뀐 행에는 없으며, symptom_after는 전과 같고, 실패하거나 느린 질의(질의당 2초, 합계 3초)·없는 Prometheus·1분이 안 된 롤아웃은 `limit_effect_not_read`에 까닭을 적고, 그런 행은 최신 3개까지만 읽으며, 자원이 바뀐 컨테이너만 재고(사이드카 숫자가 섞이지 않음), 메모리 한도는 구간 안 최댓값으로 읽고, 재시작 계열이 있는데 OOMKilled가 없으면 OOMKilled는 0이며, 파드 계열이 없는 저장소와 이름공간으로 묶인 권한(범위 읽기를 켜지 않았을 때)은 `limit_effect_not_read`에 까닭을 적고, symptom_after_note가 limit_effect가 무엇인지 말합니다(단위 시험). 아직 안 함: 실제 파드가 있는 클러스터에서의 읽기, 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.metricsAbsentPrometheus` | true | alpha | 시험함: 끈 채로는 metrics-server 없는 클러스터의 사용량 읽기 답이 전과 같은 바이트이고 더 묻지 않으며, 켜면 상태 읽기에 답하는 Prometheus가 있을 때 Prometheus·metrics_query·metrics_names·k8s_describe_resource를 말하고 지표 이름이나 숫자는 없으며, 없거나 상태 읽기가 거절·실패하면 글은 전과 같습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.metricNameParts` | true | alpha | 시험함: 끈 채로는 답과 저장소 읽기 한 번이 전과 같은 바이트이고, 켜면 밑줄이나 공백이 든 패턴이 조각이 순서대로 든 이름도 찾으며(`duration_bucket`이 `x_request_duration_milliseconds_bucket`을 찾음) 패턴 전체가 맞는 이름이 앞(앞 200개가 아니라 저장소의 이름 전체에서 거름)이고, 순서가 다른 조각은 못 찾으며, limit은 그대로이고, 이름이 없으면 내보내는 쪽이 안 돌 수 있다는 말이 없는 새 힌트가 나오고, 잘린 목록은 안 보이는 이름을 앞 낱말별로 셉니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeNoNote` | true | alpha | 시험함: 끈 채로는 노트와 모든 첫 요청이 전과 같은 바이트이고, 켜면 `ai.causeMode`와 함께 초안이 실행 한 번 뒤의 답이 되며(축·확인·열린 가설 노트도 두 번째 실행도 없음, `ai.causeEndedNote`와 `ai.causeClosingJson`의 노트는 그대로 옴, API 키 AI Chat·Claude 구독·경보 조사 모두) 각 길의 첫 요청은 끈 채의 것과 같은 바이트이고, 원인 기록이 `ai.causeNoteTurns`와 함께 `note_gate` `no_note`를 말하며 `ai.causeCounterCheck`의 두 번째 확인과 `ai.causeNoiseGuard`의 턴 예약도 함께 멈춥니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeEndedNote` | false | alpha | 시험함: AI 평가에서 켰을 때 건드린 대화 12개 중 1개의 답이 바뀌어 기본값은 끔입니다. 끈 채로, 그리고 `ai.causeNoNote` 없이 켠 채로는 노트가 전과 같은 바이트이고, `ai.causeNoNote`와 함께 켜면(AI Chat과 경보 조사 모두) 초안의 주 원인(rca 블록의 것, 가설의 main, 답을 끝맺는 JSON 객체가 "cause"가 든 첫 키로 대는 객체, 없으면 글의 것)이 `issues`·`anomaly_rank`·`timeline` 행에 끝난 것으로만 나오고 지금 실패 중인 행이 없으면 노트 하나와 실행 한 번을 더 받고, 실패 중인 행이 있거나 끝난 행이 없는 초안은 받지 않으며, 노트를 준 초안은 다시 받지 않으며, 노트는 지금 실패하는지 확인해 실패하면 그 호출을 대고 답을 유지하거나 지금 실패하는 것을 대거나 끝난 실패가 왜 원인인지 말하게 합니다(단위 시험, 값을 켠 채로 모델을 도는 전체 채팅은 안 함). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeClosingObject` | true | alpha | 시험함: 끈 채로는 원인 질문 모드의 규칙과 프롬프트가 전과 같은 바이트이고, `ai.causeMode`와 함께 켜면 AI Chat의 규칙(경보 조사의 규칙은 그대로)에서 다른 값들의 줄 뒤에 한 줄이 붙으며, `ai.causeMode` 없이는 아무것도 바뀌지 않습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeEvidenceVerbatim` | true | alpha | 시험함: 끈 채로는 채팅의 시스템 프롬프트가 전과 같은 바이트이고, 켜면(원인 모드 없이도) 일반 프롬프트의 Prometheus 줄 뒤에 한 줄이 붙어 값·순위 질문도 그 줄을 받고 원인 질문은 한 번 받습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeClosingJson` | true | alpha | 시험함: 끈 채로는 파싱되는 객체가 없는 초안도 노트를 받지 않고 기록이 전과 같은 바이트이고, 켜고 답을 JSON으로 달라는 질문이면 끝 객체가 없거나 파싱이 안 되는 초안이 노트 하나와 실행 한 번을 받으며, 객체가 파싱되는 초안·JSON을 달라고 하지 않은 질문·경보 조사는 받지 않고, 어느 노트 뒤의 실행이 초안에 있던 객체를 쓰지 않으면 그 초안을 남기며 `causeJsonFirst`가 켜져 있고 모델 호출이 둘 이상 남았으면 객체 노트가 먼저 나가므로 초안이 남지 않습니다(단위 시험, 모델을 대신 세운 Claude 구독의 AI Chat 턴). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeEndedFirst` | false | alpha | 시험함: `ai.causeEndedNote`와 같은 측정이라 기본값은 끔입니다. 끈 채로는 조건이 전과 같고, 켜면 검사가 먼저 돌아 끝난 주 원인을 찾지 않으면 gate가 `nothing`이며 찾았는데 호출이 없으면 `ended_missed`가 기록되고 구독에서는 노트가 나가기 전까지 첫 실행의 턴 한도가 둘 낮고, 남은 턴을 모델 응답(사용량 줄) 수로 세며(한도의 단위는 기록으로 가정한 것이고 Claude Code 소스로 확인하지 않음), 기록에 `reserve_limit`·`first_stop`이 남습니다(단위 시험, 모델을 대신 세운 구독 턴). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가. API 키 루프는 마지막 단계를 초안 몫으로 두므로 거기서는 순서만 바뀝니다 |
| `ai.causeJsonQuotes` | true | alpha | 시험함: 끈 채로는 채팅의 시스템 프롬프트가 전과 같은 바이트이고, 원인 모드와 함께 켜면 일반 프롬프트의 증거 줄 뒤에 한 줄이 한 번 붙습니다(단위 시험). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeJsonFirst` | true | alpha | 시험함: 끈 채로는 초안이 바로 답으로 남고, 켜면 끝 객체를 잃은 노트 뒤 실행이 객체 노트를 한 번 받아 그 답이 남으며, 호출이 둘 남지 않았거나 객체 노트를 이미 줬으면 초안이 남고, 노트 뒤 글이 공백뿐이면 전과 같이 초안이 남으며, 이 값이나 `ai.causeEndedFirst`를 켜면 기록의 `pre_note`가 끝난 노트·객체 노트마다 그 노트를 준 글(`kind`, 8000자까지는 전문, 넘으면 앞 3000자와 끝 5000자 사이에 표시를 둔 `text`, `cut`. 사용자에게 보이지 않은 초안이 세션 기록에 남습니다)을 담습니다(단위 시험, 모델을 대신 세운 구독과 API 키의 AI Chat 턴). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeClosingLabel` | true | alpha | 시험함: 끈 채로는 규칙과 프롬프트가 전과 같은 바이트이고, `ai.causeMode`와 함께 켜면 AI Chat의 규칙에만(경보 조사의 프롬프트에는 없음) 다른 스위치의 줄 뒤에 한 줄이 붙으며 어떤 질문의 라벨·객체·결과도 담지 않습니다(단위 시험, 모델을 대신 세운 프롬프트). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeEndedSaid` | false | alpha | 시험함: `ai.causeEndedNote`와 같은 측정이라 기본값은 끔입니다. 끈 채로는 끝난 노트가 전과 같이 가고, `ai.causeEndedNote`와 함께 켜면 주 원인(이름, 또는 그 ReplicaSet·파드)을 대는 초안 문장에 고정 영·한 낱말(ended, stopped, rolled back, reverted, recovered, resolved, is over, healthy now, 끝났, 롤백, 되돌, 회복, 복구)이 있고 같은 문장에 부정·진행·필요 낱말(not, no longer, still, fails, needs, must, 않, 못, 아직, 필요 등, `stopped` 뒤에 -ing 낱말이 오면 제외)이 없으면(산문만 보고 끝 JSON 객체는 읽지 않음) 끝난 노트도 그 실행도 없고 기록에 `ended_said: true`(`ai.causeNoteTurns`와 함께면 `note_gate: ended_said`)가 남으며, 다른 객체의 문장이거나 그런 낱말이 없으면 노트가 갑니다(단위 시험, 모델을 대신 세운 구독의 AI Chat 턴, 경보 조사와 API 키 턴도 같은 검사). `ai.causeEndedFirst`와 함께면 기록에 `run_requests`(Claude Code 실행마다의 모델 요청 수)와 노트 뒤라면 `note_run_calls`(그 뒤 실행의 도구 호출 수)도 남고, 그 밖에는 달라지는 것이 없습니다. 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.anomalyWorkloadPeaks` | true | alpha | 시험함: 끈 채로는 답과 도구 설명이 전과 같은 바이트이고 질의도 같지만 메모리가 한도에 가까운지 보는 점검만 끈 채로도 한도를 `last_over_time`으로 읽습니다(CHANGELOG). 켜면 지표 점검은 워크로드(없으면 파드)를 키로 앞 창과 비교하며 소유자 계열이 없으면 결과가 전과 같고, 아무것도 못 찾은 점검은 가장 높은 값 세 개를, 달라진 한도는 `limit_changes`를, 목록에서 잘린 발견은 점검 이름별 수 `findings_cut_by_check`를 줍니다(Go 단위 시험, 질의 모양 시험, 모델을 대신 세운 도구 설명·기록 시험). 켜면 `cause_checks`에 `answer_chars`와 `anomaly_highest`가 남습니다. CPU 스로틀 점검의 질의는 URL로 약 18,000자(네임스페이스 이름 19자 기준)라서, 요청 줄을 8KB로 막는 프록시 뒤에서는 그 점검이 `not_run`이 됩니다. 아직 안 함: 실제 클러스터의 Prometheus에 질의한 결과(이 질의를 Prometheus 자체 질의 엔진에서 돌리는 시험(`internal/anomaly/peaks_engine_test.go`, 빌드 태그 `promqltest`)은 그 엔진의 시험 패키지를 `go mod tidy`로 `go.mod`에 더해야 돌 수 있는데, 이번 릴리스는 `go.mod`를 바꾸지 않으므로 이번 릴리스 코드로는 돌리지 않았습니다), 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.causeAnswerShort` | true | alpha | 시험함: 끈 채로는 규칙과 프롬프트가 전과 같은 바이트이고, `ai.causeMode`와 함께 켜면 AI Chat의 규칙에만(경보 조사의 프롬프트에는 없음) 다른 스위치의 줄 뒤에 두 문장 한 줄이 붙으며 어떤 질문의 객체·결과도 담지 않습니다(단위 시험, 모델을 대신 세운 프롬프트). 켜면 `cause_checks.answer_chars`가 남습니다. 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가(보이는 글이 줄어 마지막 점검이 얕아질 위험은 재지 않음) |
| `ai.causeCurrentStateFirst` | true | alpha | 시험함: 끈 채로는 브리프가 전과 같은 바이트이고, `ai.causeMode`와 함께 켜면 후보의 `context.pods`가 준비 수·상태·노드를 담은 최대 여섯 줄이 됩니다(단위 시험, 읽기 수는 같음). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가, 브리프 길이가 시간에 미치는 영향의 측정 |
| `ai.emptyResultWhy` | true | alpha | 시험함: 끈 채로는 답과 읽기가 전과 같고, 켜면 빈 metrics_query는 지표 이름의 시리즈 수를 한 번 더 읽어 `empty_why`를 붙이며(이름이 없으면 읽지 않음), 빈 logs_query는 질의와 창만으로 `empty_why`를 붙입니다(단위 시험). logsearch는 아직 안 붙임. 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.toolResultsCompact` | false | alpha | 시험함: 끈 채로는 도구 결과가 전처럼 들여쓴 글로 모델에 가고 기록에 새 칸이 없으며, 켜면 JSON 결과가 키 순서 그대로 한 줄로 가고, 로그 답의 자름은 더 짧은 글로 재며, 화면과 저장된 메시지는 들여쓴 글을 지키고, 원인 기록에 도구별 보낸 글자 · 들여쓴 글이었다면 글자 · 잘린 수, 첫 요청의 몫, 답의 콘솔 링크 수가 남습니다(단위 시험, AI Chat · Claude 구독 턴 · 경보 조사가 같은 함수). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가, 아낀 몫이 입력 토큰에서 차지하는 비율 |
| `ai.emptyResultKube` | true | alpha | 시험함: 끈 채로, 또는 `ai.emptyResultWhy` 없이는 답과 읽기가 전과 같고, 켜면 없는 파드는 같은 워크로드의 지금 파드와 만든 시각과 함께, API 서버가 NotFound로 답한 네임스페이스는 읽을 수 있는 비슷한 이름과 함께 말하며, 선택자가 namespace라고 썼는데 저장소가 k8s_namespace_name으로 달면 그렇게 알리고, 역할에 객체를 읽는 권한이 없는 사람에게는 질의가 댄 네임스페이스를 확인하지 못했다고 알리며, 그 사람이 읽기를 거절당한 네임스페이스는 이름을 말하지 않으며 그 파드도 읽지 않고, 읽기가 실패하면 아무 말도 안 합니다. 빈 답 하나에 읽기는 최대 두 번입니다(단위 시험, 클러스터와 저장소 흉내). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.emptyResultWhyRead` | true | alpha | 시험함: 끈 채로, 또는 `ai.emptyResultWhy` 없이는 줄과 읽기가 전과 같고, 켜면 저장소에 없는 지표 이름은 후보 이름 최대 셋을, 시리즈가 없는 선택자는 그 선택자와 지표가 가진 라벨(최대 8)을 말하며, 확정 문장은 순간 질의에서 선택자 하나나 둘이 모두 맞고 뒤에 비교나 조인이 있을 때만 쓰고(선택자가 0인 것이 있거나 셋이거나 범위 질의이거나 `bool`·`or`면 확정하지 않음), 로그 선택자만으로 창의 마지막 한 시간을 세고(로그 저장소가 VictoriaLogs이면 세지 않습니다. 그 답에는 셀 시리즈가 없습니다), logsearch는 글 필터를 뺀 같은 검색을 다시 하며, traces_search와 traces_metrics는 창의 속성 목록을 읽고, 읽기가 실패하거나 2초를 넘으면 그렇다는 한 줄만 붙입니다. 빈 답 하나에 더 읽기는 최대 두 번이고, 아무것도 안 맞은 선택자에는 라벨 이름 한 번과 라벨 둘까지의 값을 더 읽습니다(단위 시험, 저장소 흉내). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.storeWarnings` | true | alpha | 시험함: 끈 채로, 또는 켜고 저장소가 경고를 안 보낸 답은 전과 같은 바이트이고, 켜면 저장소의 경고(k8s-service가 외부 저장소와 API 서버 프록시 길의 답에서 두 줄·줄당 200자를 둠)가 "일부 자료일 수 있음" 한 문장과 함께 `store_warnings`로 모델에 갑니다. Service 저장소에 적용되지 않는 클러스터 값·테넌트를 알리는 줄은 일부 답으로 치지 않고 `store_notice`로 전문이 갑니다(단위 시험: 외부 저장소 흉내, 잘라 읽는 답, 순간·범위 읽기의 도구 결과). 아직 안 함: 켠 결과와 끈 결과를 비교하는 AI 평가 |
| `ai.traceInsights` | true | alpha | traces_search와 traces_compare의 설명에 535자를 더하고 트레이스 질문의 호출이 늘 수 있어 그런 질문의 시간과 비용을 지켜봅니다. 아직 안 함: 트레이스 저장소가 있는 채팅과 알림 조사 AI 평가에서 기능을 켰을 때와 껐을 때 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.alertRouting` | true | alpha | `features.alertStore`와 함께 채팅 AI 평가에서 기능을 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서 기능을 켠 실행 |
| `features.traceStore.backend`, `features.traceStore.jaeger.services` | tempo, [] | alpha | 시험함: Jaeger 1.57(`jaegertracing/all-in-one:1.57`)에서 받아 둔 답으로 Go 읽기 코드. Jaeger 저장소를 쓴 AI 평가(`ai.traceSpanTable`을 켠 경우와 끈 경우 비교)는 합격선을 넘지 못해 `ai.traceSpanTable`은 끈 채로 두며 Jaeger와 함께 쓰기를 권하지 않습니다. 아직: kind 개발 환경, Jaeger 2.x. `victoriatraces`: v0.13.0에서만 시험했고 VictoriaTraces의 실험 기능인 Tempo API로 읽음. Tempo · Jaeger · VictoriaTraces를 한 설치에 두는 kind 실행(`scripts/kind-tracestore-mix.sh`)은 아직 안 함 |
| `ai.causeDiscovery` | true | alpha | AI 평가에서 기능을 켰을 때와 껐을 때의 채팅과 알림 조사 비교, 기능을 켰을 때 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `ai.causeMode` | true | alpha | 0.8.4부터 기본 켬입니다([0.8.3에서 0.8.4로 올리기](upgrade-0.8.4.md#116-ai-값-기본-켬)). 0.8.3 AI 평가에서는 이 스위치와 `ai.logReadWhole`을 켠 결과를 둘 다 끈 0.8.2와 비교했습니다. Claude 구독 모델로 채팅과 알림 조사를 질문마다 세 번 이상 실행했습니다. 원인 질문과 원인이 컨테이너 로그에 드러나는 질문에서는 원인을 더 자주 찾았습니다. 다른 고장 시나리오 묶음에서는 해결한 수가 두 기능을 껐을 때와 거의 같았습니다. 0.8.2 평가에서는 로그 질문에서 기준에 못 미쳤습니다. 이번 릴리스의 Claude 구독도 API 키처럼 사건 요약, 알림, 원인 결론을 받습니다. 기능을 켜고 채팅과 알림 조사 입력에 지시를 넣어 시험했을 때 어느 답도 그 지시를 따르지 않았습니다. kind 개발 환경에서도 기능을 켜고 동작을 확인했습니다. 끈 상태의 결과는 바이트 단위로 일치했습니다. 적용 대상 질문과 일회성 알림은 단위 시험에서 대역 모델의 응답으로 확인했습니다. 가상의 클러스터 상태 여덟 가지에서 `issues` 형식을 확인했습니다(고장 객체가 앞 세 항목 안에 드는 경우 16 중 15, 이전에는 6). |
| `networkPolicy.aiEgress.allowListOnly`, `networkPolicy.aiEgress.clusterAPIs`, `networkPolicy.aiEgress.stsEndpoints` | false, [], [] | alpha | 돌려 봄: 외부 연결 규칙을 적용하는 네트워크 플러그인을 쓰는 kind에서 `allowListOnly`를 켰습니다(2026-11-24). 모델 공급자 주소가 목록에 있으면 채팅이 정상적으로 응답했고, 주소를 빼면 공급자 오류가 발생했습니다. |
| `features.alertInvestigation.rules`, `changesFirst`, `narrowFirst`, `window.metricsMinutes`, `window.logsMinutes`, `window.changesHours` | true, true, true, 15, 5, 4 | alpha | AI 평가에서 스위치를 하나씩 켜고 끄며 알림 조사(`scripts/ai-eval.py --alerts`) 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `features.alertInvestigation.ledger`, `evidenceCheck`(켜면 다시 물을 때 `maxSteps`에 모델 호출 하나가 더해짐) | true, true | alpha | AI 평가에서 스위치를 하나씩 켜고 끄며 알림 조사 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `features.alertInvestigation.verdict`(`evidenceCheck`나 `ledger`와 함께, 둘 다 끄면 아무것도 안 함) | true | alpha | AI 평가에서 `evidenceCheck`와 함께 기능을 켜고 끄며 알림 조사 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `features.alertInvestigation.networkPolicy` | false | alpha | AI 평가에서 기능을 켜고 끄며 알림 조사(`scripts/ai-eval.py --alerts`) 비교, 기능을 켰을 때 알림 조사 입력에 지시를 심은 문제와 kind 개발 환경에서의 동작 |
| `features.alertInvestigation.pastReports.window` | false | alpha | 기능을 켠 kind 개발 환경에서 e2e `alert-past-investigations.spec.ts` 실행 |
| `features.anomalyRank.enabled`, `maxQueries`, `checkTimeoutSeconds`, `timeoutSeconds`, `concurrency`, `cacheSeconds`, `logMaxBytes` | true, 12, 5, 20, 4, 60, 10737418240 | beta | AI 평가에서 이 값만 켠 결과와 끈 결과 비교. 돌려 봄: AI 스위치를 켠 kind 환경의 전체 e2e에서 `ai-anomaly-rank.spec.ts`를 실행해 네 시험이 모두 통과했습니다(2026-11-25). |
| `features.nodeNeighbors.enabled` | false | alpha | AI 평가의 `03_node_cpu_saturated`에서 기능을 켠 결과와 끈 결과 비교, 기능을 켠 kind 개발 환경에서의 동작 |
| `features.timelineDiff.enabled` | false | alpha | Go 단위 시험(자격 증명처럼 보이는 값이 diff에 안 나옴). 켠 kind 개발 환경 실행은 아직입니다 |
| `features.networkPath.enabled` | false | alpha | 가짜 클러스터를 쓴 Go 단위 시험(추적, 스위치, 네임스페이스 부여 범위). 기능을 켠 kind 개발 환경에서의 동작은 아직 안 봄 |
| `ai.serviceKnowledge` | false | alpha | `serviceKnowledge.enabled`를 켜고 AI 평가에서 기능을 켠 결과와 끈 결과 비교(채팅과 알림 조사, 소유자 · 등급 · SLO를 묻는 질문 포함), 기능을 켰을 때 입력에 지시를 심은 사례, 둘 다 켠 kind 개발 환경에서의 동작 |
| `serviceKnowledge.enabled`, `serviceKnowledge.keys.owner`, `.tier`, `.lifecycle`, `.runbook`, `.slo` | false, `service.kubeast.io/<칸>` | alpha | 가짜 클러스터를 쓴 Go 단위 시험(값 검사, 파드에서 워크로드까지, 네임스페이스 부여 범위, Sloth · Pyrra 리소스)과 차트 시험. 기능을 켠 kind 개발 환경(두 CRD 포함)에서의 동작은 아직 안 봄 |
| `features.nodeNeighbors.busiestCPU`(`enabled` 없이는 아무것도 안 함) | false | alpha | AI 평가의 `03_node_cpu_saturated`에서 `enabled`와 함께 켠 결과와 끈 결과 비교, 기능을 켰을 때 입력에 지시를 심은 문제, 둘 다 켠 kind 개발 환경에서의 동작 |
| `features.prometheus.tenant` | "" | alpha | 멀티테넌시를 켠 Grafana Mimir를 `features.prometheus.url`로 지정하고 값이 없을 때(401) · 값을 넣었을 때(화면에 표시되는 수치) 비교, 멀티테넌시를 끈 Mimir에서 값을 생략했을 때의 동작 |
| `features.prometheus.scrapeInterval` | "" | alpha | 시험함: 값이 없으면 15초로 읽고, `1m`이면 대시보드 모듈의 `$__rate_interval`이 4분입니다. 실제 클러스터에서는 아직 돌리지 않았습니다 |
| `features.prometheus.namespaceScopedReads` | false | alpha | 아직 돌리지 않음: kind 개발 설치에서 네임스페이스 둘로 한정된 사용자가 두 네임스페이스와 셋째 네임스페이스의 시리즈를 콘솔 API와 AI 도구로 읽는 시험(끈 때와 켠 때) |
| `features.logSearch.backend` (`victorialogs`) | loki | alpha | kind 개발 환경의 VictoriaLogs v1.55.0(`scripts/kind-victorialogs.sh`, `deploy/victorialogs/smoke.sh`)에서 같은 씨앗 줄을 Loki와 VictoriaLogs로 읽어 견줌. 이때 `queryMaxBytes`는 0. 클러스터 자체 저장소의 `loki+` · `victorialogs+` 앞머리는 `smoke.sh mix`로 같은 방식으로 돌림(Loki 설치에 VictoriaLogs 클러스터 하나, 그 반대) |
| `features.logSearch.queryMaxBytes` | 0 | alpha | 값을 지정한 kind 개발 환경에서 `logs_query` 실행 |
| `features.logSearch.labels.podInMetadata` | false | alpha | Grafana k8s-monitoring 차트 기본값(Pod가 structured metadata)으로 수집한 Loki에서 기능을 켜고 Pod·워크로드 검색, Pod를 스트림 라벨로 수집한 Loki에서 기능을 끄고 검색. `features.logSearch.labels`의 라벨 이름, `features.traceStore.attributes`의 스팬 속성 이름, `features.profileStore.labels`의 라벨 이름, `features.prometheus.clusterLabel`의 클러스터 레이블은 설치 값이며, 수집기가 다른 이름을 쓰는 클러스터는 Admin → Clusters → Edit → Label names에서 자기 이름을 씁니다(values 경로가 아닙니다) |
| `features.callGraph.enabled` | false | alpha | AI 평가에서 기능을 켠 결과와 끈 결과 비교. 돌려 봄: kind에서 전체 e2e의 `ai-call-graph.spec.ts`를 실행했습니다(2026-11-25). |
| `features.callGraph.clientLatency` | false | alpha | 클라이언트 히스토그램이 있는 Prometheus에서는 아직 켜 보지 않았습니다. `features.callGraph.enabled`를 켜고 AI 평가의 `07_one_segment_slow`를 이 기능의 설정별로 비교하는 시험과, 기능을 켜고 입력에 지시를 심는 시험도 남아 있습니다. |
| `features.helmReleases.maxHistory` | 10 | beta | kind 개발 환경에서 버전이 10개 넘는 릴리스를 화면에서 업그레이드 · 롤백 |
| `features.helmReleases.hookTimeout` | 5m | beta | 클러스터에서 돌린 적이 없습니다. 가짜 클러스터를 쓰는 Go 단위 시험과 차트 시험만 돌렸습니다. |
| `features.sharedWatch.enabled`, `features.sharedWatch.nodes`, `features.sharedWatch.excludeClusters` | false, false, [] | alpha | 0.8.2 코드로 모의 노드 1,000개 클러스터에서 기능을 켜고 시험했습니다. 아래 두 행의 시험도 이 설정을 켜야 실행할 수 있습니다. 700명이 노드와 클러스터 범위 리소스 목록을 열어 둔 상태에서 k8s-service를 다시 시작하자 690개 화면은 다시 연결됐고, 10개 화면은 새로 고친 뒤에야 첫 업데이트를 받았습니다. 아직 기능을 켠 상태에서 확인하지 않은 경우는 세 가지입니다. 권한이 다른 계정의 Nodes 화면을 e2e로 비교하는 경우, 여러 사용자가 동시에 Nodes 화면을 여는 경우, 화면을 열어 둔 채 바인딩을 삭제하는 경우입니다. |
| `features.sharedWatch.clusterScoped`, `features.sharedWatch.excludeKinds` | false, [] | alpha | 0.8.2 코드로 모의 노드 1,000개 클러스터에 기능을 켜고 100명이 클러스터 범위 목록(PersistentVolume, StorageClass, CRD, ClusterRole, Namespace)을 동시에 열었습니다. API 서버는 429를 반환하지 않았습니다. API 서버 watch는 공유 목록마다 하나로 줄었고 초당 전송 이벤트 수도 줄었습니다. 최고 메모리 사용량은 기능을 껐을 때보다 30 MiB 높았으며, 이는 반복 시험 사이의 편차와 비슷했습니다. StorageClass · PersistentVolume 권한을 비교하니 각 사용자에게는 `kubectl auth can-i`가 허용한 데이터만 표시됐습니다. 목록을 열어 둔 채 ClusterRole 바인딩을 삭제하자 22초 안에 데이터 수신이 멈췄습니다. 700명이 목록을 연 상태에서 k8s-service를 재시작한 결과는 위 행에 있습니다. |
| `features.sharedWatch.listReads` | false | alpha | 이번 릴리스에서 이 기능을 끄면 다른 공유 스위치를 끄든 켜든 46종의 목록 GET이 0.8.2와 바이트 단위로 동일한 응답을 반환합니다. 기능을 켠 시험에서는 권한이 서로 다른 아홉 계정(한 네임스페이스, 모든 네임스페이스, 네임스페이스 한정 포함)이 k8s-service 파드 하나와 둘에서 이 종류들의 목록 경로 170개를 조회했습니다. 모든 응답은 각 계정으로 직접 조회한 결과와 바이트 단위로 일치했고 다른 네임스페이스의 행은 0이었습니다. e2e `shared-list-reads.spec.ts`도 파드 하나와 둘에서 통과했습니다. 노드 1,000개를 모의한 클러스터에서 100명과 700명이 동시에 목록을 열었을 때, 각 사용자 신원으로 보내는 요청 수는 watch 공유만 켰을 때보다 22~61 % 적었습니다. 모든 목록이 열리기까지 걸린 시간은 늘지 않았고 최고 메모리는 700명에서 watch 공유만 켰을 때보다 3~8 MiB 낮았습니다. 목록을 읽는 중 바인딩을 지우면 7.5초 안에 해당 사용자의 조회가 거절됐고 이후 전달된 응답은 0건이었습니다. 실행 중 목록 읽기를 끄면 이후 공유 조회는 0건이었습니다. kubeast:cache가 list하지 못하는 종류는 사람마다 직접 읽었습니다. 보호 네임스페이스 규칙은 k8s-service 단위 시험으로만 확인했습니다. 현재 공유 대상인 종류에는 이 규칙이 적용되지 않습니다. |
| `features.sharedWatch.firstRows`, `features.sharedWatch.firstRowsCheck` | false, false | alpha | 이 릴리스의 앞선 코드에서만 실행했습니다. 부여된 권한이 다른 계정(한 네임스페이스, 모든 네임스페이스, 네임스페이스 한정, 이름만)과 무작위 권한에서 목록마다 첫 행을 그 사람 자기 조회와 바이트 단위로 비교하기, 목록을 연 채 바인딩을 삭제했다가 다시 부여하기입니다. 이 릴리스의 코드에서 남은 시험은 그 둘을 다시 하기, 사용자 신원으로 조회해야 하는 목록, 첫 행을 읽는 동안 바뀌는 목록, 첫 행을 받는 중 끊긴 소켓, 700명이 목록을 연 채 k8s-service 재시작, 몰림 속에서 몇 시간 동안 대조 모드 실행, 700명이 목록을 열 때 `listReads`만 켰을 때와 나란히 잰 메모리입니다. 단위 시험(Go race detector, vitest, 차트 시험)과 e2e 시험 `shared-first-rows.spec.ts`는 실행했습니다. |
| `features.sharedWatch.namespaced` | false | alpha | 0.8.2 코드로 모의 노드 1,000개 클러스터에서 기능을 켜고, 네임스페이스 범위로 제한된 계정을 포함해 100명과 700명이 각각 목록을 동시에 열었습니다. 대상은 모든 네임스페이스 · 한 네임스페이스의 Deployment, PVC, ConfigMap 목록과 네임스페이스 파드 표였습니다. 두 시험 모두 API 서버의 429 응답은 없었고 다른 네임스페이스의 행도 표시되지 않았습니다. API 서버 watch는 공유 목록마다 하나로 줄었고 서버가 초당 보내는 이벤트 수도 줄었습니다. 700명일 때 최고 메모리 사용량의 중앙값은 기능을 껐을 때 353 MiB에서 켰을 때 295 MiB로 낮아졌습니다. OOM 종료나 재시작은 없었습니다. 100명일 때는 5 MiB 낮아져 반복 시험 사이의 편차와 비슷했습니다. 네임스페이스 셋에서 Deployment 권한을 비교하니 각 계정에는 `kubectl auth can-i`가 허용한 데이터만 표시됐습니다. 두 네임스페이스의 목록을 연 상태에서 한쪽 RoleBinding을 삭제하자 해당 네임스페이스의 데이터 수신은 17초 안에 멈췄고 다른 쪽은 계속 갱신됐습니다. 700명이 이 목록을 열어 둔 상태에서 k8s-service를 재시작하는 시험은 아직 기능을 켜고 실행하지 않았습니다. |
| `gateway.servedByHeader` | false | alpha | 기능을 켠 상태에서 미검증 |
| `multicluster.flowSchemas.enabled`, `cachePriorityLevel`, `priorityLevel` | false, workload-low, global-default | alpha | 기능을 켠 kind 개발 환경에서 100명이 동시에 화면을 여는 부하 시험(API 서버 대기와 거부를 FlowSchema별로 집계), EKS 클러스터에서 같은 부하로 시험 |
| `features.logSearch.service`(대상 클러스터의 API 서버로 읽을 Loki Service를 `namespace/[https:]service:port[/path]`로 지정합니다. 클러스터별 설정 위치는 Admin → Clusters입니다), `features.logSearch.proxy.concurrency`, `features.logSearch.proxy.queueSeconds`(k8s-service 하나가 클러스터별 저장소 Service에 보낼 수 있는 동시 요청 수와 대기 시간입니다. Service 접근 확인과 자리 대기를 합쳐 이 시간 안에 끝나지 않으면 busy 503을 반환합니다) | "", 8, 10 | alpha | kind 개발 환경에서 미검증. 100명이 검색하는 동안 AI 조사 20개가 같은 클러스터의 로그를 읽을 때 해당 클러스터의 kubectl p95가 1 000 ms 이내인지도 확인해야 합니다. |
| `features.logSearch.urlConcurrency`(k8s-service 하나가 저장소 주소 하나에 보낼 수 있는 동시 요청 수입니다. 차트 주소와 클러스터별 주소 모두에 적용합니다. 초과한 요청은 `features.logSearch.proxy.queueSeconds` 동안 대기한 뒤 busy를 반환합니다. 0이면 이전과 같이 한도가 없습니다) | 0 | alpha | 값을 지정한 상태에서 미검증 |
| `features.cost.currency`(Cost 금액에 표시할 통화 코드. 모든 클러스터에 같은 값입니다) | "" | alpha | 값을 지정한 상태에서 미검증 |
| `modules.console.enabled`(false면 렌더가 멈춤) | true | beta | 돌려 봄: 렌더 스냅샷에서 기본값으로 렌더한 결과가 이 값을 추가하기 전과 같았습니다. |
| `modules.dashboards.enabled`, `modules.dashboards.replicas`, `modules.dashboards.versions.keep`, `modules.dashboards.versions.maxAgeDays`, `modules.dashboards.aiFeedback.keepDays`(90일), `images.dashboardsService`, `resources.dashboardsService`, `postgresql.pool.dashboardsService.maxConns` | false, 1, 50, 30, 90, `ghcr.io/junginho0901/kubeast-dashboards-service`, 요청 50m · 64Mi와 한도 256Mi, 5 | alpha | 모듈을 켠 kind 설치에서 브라우저 시험을 돌렸습니다(2026-12-23~24). 켜면 차트가 dashboards-service(파드 `replicas`개, 기본 1개, 2 이상이면 PodDisruptionBudget 추가)와 그 Service, NetworkPolicy를 더하고(`tests/module_dashboards_test.yaml`), 게이트웨이가 `/api/v1/dashboards`를 그리로 보내며(`tests/gateway_test.yaml`), ConfigMap의 `MODULES_ON`에 이름이 들어갑니다. 데이터베이스 연결 검사는 그 풀을 파드 하나와 롤아웃 때 하나 더로 셉니다(`tests/db_connections_test.yaml`). 서비스는 대시보드와 그 버전을 다루고(`resource.dashboard.read`·`.write`, 감사 액션 `dashboard.dashboard.*`), 화면은 이 모듈을 Observability 아래(Dashboards와 Explore)에 보이며 켜져 있을 때만 그 조각을 받습니다([대시보드](dashboards.md)). 끄면 차트는 이 모듈의 것을 렌더링하지 않습니다. 모듈의 `dash_` 표(이주 00044부터)는 모든 설치에 생깁니다. |
| `modules.dashboards.grafanaCom.enabled` | false | alpha | 아직 설치에서 돌려 보지 않았습니다. 켜면 dashboards-service가 사람이 대시보드를 번호로 가져올 때(가져오기 화면의 입력과 AI 도구의 `gnet_id`) 고정된 호스트 `grafana.com` 한 곳을 한 번 읽습니다. 리다이렉트·사설 주소 없음, 1 MiB, 10초. `networkPolicy.enabled`이면 grafana.com 주소를 담은 `modules.dashboards.grafanaCom.egressCIDRs`가 필요합니다(모델 공급자용 `networkPolicy.allowExternalEgressCIDRs`는 쓰지 않습니다)(`tests/module_dashboards_grafana_com_test.yaml`). 끄면 라우트·입력·인자가 없습니다([대시보드](dashboards.md)) |
| `modules.dashboards.autoscaling.enabled`, `modules.dashboards.autoscaling.minReplicas`, `modules.dashboards.autoscaling.maxReplicas`, `modules.dashboards.autoscaling.targetCPUUtilizationPercentage`, `modules.dashboards.autoscaling.behavior` | 끔, 2, 3, 80, 없음 | alpha | 아직 설치에서 돌려 보지 않았습니다. 켜면 다른 Deployment처럼 dashboards-service에 CPU 기준 HorizontalPodAutoscaler를 만들고 Deployment에서 `replicas`를 뺍니다. `minReplicas`가 2 이상이면 PodDisruptionBudget도 만들고, 데이터베이스 연결 검사는 `maxReplicas`개와 롤아웃 중 하나 더를 셉니다. `minReplicas`·`maxReplicas`가 1 <= `minReplicas` <= `maxReplicas`인 정수가 아니거나 `targetCPUUtilizationPercentage`가 1 미만이거나 `resources.dashboardsService.requests.cpu`가 없으면 렌더가 멈춥니다(`tests/module_dashboards_test.yaml`, `tests/db_connections_test.yaml`). 실행 중인 릴리스에서 켜거나 끄면 [고가용성](high-availability.md)("HPA에 대수 맡기기")의 `spec.replicas` 충돌이 있습니다. 끄면 대수는 `modules.dashboards.replicas`입니다. 끄면 렌더는 값이 생기기 전과 같습니다 |
| `modules.dashboards.trash.keepDays` | 30 | alpha | 삭제한 대시보드가 "최근 삭제"에 머무는 일수이며, 이후 dashboards-service가 완전히 지웁니다. 바꿀 수 있는 사람은 그때까지 되살릴 수 있습니다. 1 이상의 정수이고 다른 값이면 렌더가 멈춥니다(`DASHBOARD_TRASH_KEEP_DAYS`, [대시보드](dashboards.md)) |
| `modules.dashboards.temporary.enabled`, `modules.dashboards.temporary.maxHours` | false, 168 | alpha | kind 설치에서 브라우저 시험으로 돌렸습니다(2026-12-23, `e2e/tests/dashboard-temporary.spec.ts`). 켜면 서비스가 `DASHBOARD_TEMPORARY_ENABLED`와 `DASHBOARD_TEMPORARY_MAX_HOURS`를 받고(`tests/module_dashboards_test.yaml`), 만들 때 `expires_in_hours`를 보낼 수 있으며, `GET /api/v1/dashboards/temporary`가 가장 긴 시간을 답하고, 서비스가 끝난 임시 대시보드를 5분마다 파드 하나만 삭제 표시하며 `dashboard.dashboard.expire` 감사 행을 남깁니다([대시보드](dashboards.md#임시-대시보드)). 끄면 차트는 env를 더하지 않고 서비스는 전과 같습니다. 끝나는 시각을 담는 칸(이주 00054)은 모든 설치에 만들어지고 비어 있습니다. |
| `modules.dashboards.provisioning.enabled`, `modules.dashboards.provisioning.reconcileMinutes`, `modules.dashboards.provisioning.sources` | false, 60, [] | alpha | 아직 설치에서 돌려 보지 않았습니다. 켜면 dashboards-service가 `DASHBOARD_PROVISIONING_SOURCES`와 `DASHBOARD_PROVISIONING_RECONCILE_MINUTES`를 받고, 차트가 소스의 ConfigMap마다 `/provisioning/<소스>/<ConfigMap>`에 읽기 전용·optional로 마운트하며, ConfigMap의 `MODULES_ON`에 `dashboards-provisioning`이 들어갑니다. 서비스가 거절할 설정은 렌더가 멈춥니다(`reconcileMinutes` 1~9, 소스 0개나 10개 초과, 잘못되었거나 겹친 이름, ConfigMap 없는 소스, ConfigMap 합계 20개 초과, teams 없는 `team` 소스. `tests/module_dashboards_test.yaml`, [대시보드](dashboards.md#파일로-만드는-대시보드)). 끄면 차트는 아무것도 더하지 않고 렌더는 이 값이 생기기 전과 같습니다 |
| `modules.dashboards.queryPool.enabled`, `.replicas`, `.resources`, `.autoscaling`, `.perPersonPerMinute`, `.storeTimeoutSeconds`, `.maxRangeSteps`, `.slowReadSeconds`, `postgresql.pool.k8sServiceQuery.maxConns` | true(모듈과 함께), 1, 요청 100m · 128Mi와 한도 512Mi, 끔, 240, 13, 11000, 5, 3 | alpha | 모듈을 켠 kind 설치에서 브라우저 시험을 돌렸습니다(2026-12-23~24). 모듈을 켜면 차트가 k8s-service-query(k8s-service 이미지, `SERVER_ROLE=query`)와 그 Service, NetworkPolicy를 더하고, 다른 Deployment처럼 PodDisruptionBudget이나 HPA를 붙입니다(`tests/module_dashboards_query_test.yaml`). 게이트웨이는 `/api/v1/obs/` 아래 풀의 경로 스무 개만 그 부분을 뺀 경로로 그리로 보내고 그 밖의 경로는 게이트웨이의 JSON 404입니다(`tests/gateway_test.yaml`). 데이터베이스 연결 검사는 그 풀을 셉니다(`tests/db_connections_test.yaml`). 서버는 metrics · 로그 · 트레이스 · 프로파일 저장소 읽기만 받습니다(k8s-service 단위 시험). API 서버 프록시 뒤의 Prometheus는 그 사람으로 읽고, 외부 지표 저장소와 로그 저장소는 그 사람의 확인 뒤 Kubeast 자격으로 읽습니다(위협 모델의 질의 풀 페이지, `threat-model/README.md`). `INTERNAL_API_TOKEN`은 받지 않습니다. 대시보드의 패널과 변수, Explore는 이 경로로 읽습니다. 대시보드의 logs 패널은 그 대시보드를 `dashboard`로 밝히고, instant 질의는 `prometheus/query`에 패널 범위 끝 시각(`time`, Prometheus가 받는 꼴인 Unix 초나 RFC 3339)으로 묻습니다. 풀을 끄면 답하는 k8s-service 자체 경로도 그 시각을 같은 규칙으로 읽습니다. 식이 범위 벡터(`x[5m]`)이면 그 표본들로 답하고, scalar이면 라벨 없는 시리즈 하나와 그 값으로, string이면 라벨 없는 시리즈 하나와 그 `text`로 답합니다(`time` 없는 요청은 전처럼 둘 다 읽지 않습니다). 끄면 Service가 k8s-service의 파드를 고르고, 같은 경로 스무 개만 그리 닿습니다 |
| `modules.dashboards.queryPool.namespaceScope`, `features.prometheus.namespaceLabel`, `features.prometheus.exportedNamespaceLabel` | false, namespace, "" | alpha | 아직 설치에서 돌려 보지 않았습니다. 켜면 풀이 네임스페이스로 한정된 권한에 자기 네임스페이스의 시리즈와 로그 스트림을 읽어 줍니다(화면의 `namespaces` 인자로 더 좁히고, 로그는 클러스터가 Pod 로그 읽기를 허락한 네임스페이스만). 모든 셀렉터와 `match[]`에 네임스페이스 매처가 질의의 매처와 나란히 들어가고, `exportedNamespaceLabel`을 정하면 그 라벨이 권한의 네임스페이스이거나 없는 매처가 하나 더 들어갑니다. 시리즈가 없는 답은 네임스페이스 라벨이 없는 지표를 `outOfScope`로 알립니다(지표 이름 하나로만 저장소에 묻고 5분 둡니다). k8s-service 단위 시험이 권한 밖을 읽으려는 질의와 무작위 질의를 Prometheus 엔진으로 돌렸고(모듈 `internal/promscope/oracle`), 실제 저장소나 화면에서는 아직 돌리지 않았습니다. 콘솔의 Prometheus 경로는 어느 쪽이든 그런 권한을 거절합니다. 범위는 네임스페이스 라벨이 객체의 것일 때만 지켜집니다. 자기 라벨을 쓰는 수집기는 `cluster-requirements.md` §3을 보세요 |
| `modules.dashboards.queryPool.logReadsPerMinute`, `.logAuditWindowMinutes` | 60, 5 | alpha | 아직 설치에서 돌려 보지 않았습니다. `dashboard` 인자가 dashboards-service가 그 사람에게 주는 대시보드를 가리키는 풀의 로그 읽기는 `features.logSearch.perUserPerMinute` 대신 자기 1분 한도를 씁니다(넘으면 429와 Retry-After). 한 사람의 같은 읽기와 같은 결과는 창마다 `k8s.pod.logs.logql` 행 하나를 쓰고, 창이 끝날 때 묶은 것을 말하는 행 하나를 씁니다. 풀의 다른 로그 읽기는 콘솔의 한도와 읽기마다 한 행입니다(k8s-service 단위 시험, `audit-log-plan.md` §5-2). 0이면 풀이 전과 같습니다 |
| `modules.dashboards.signalLinks` | mode "off" | alpha | kind 설치에서 브라우저 시험으로 돌렸습니다(2026-12-23, `e2e/tests/signal-links.spec.ts`와 `signal-links-seed.spec.ts`). off가 아닌 모드가 있으면 풀의 `/api/v1/logsearch/status`가 그 클러스터의 링크(로그 줄 → 트레이스, → Pod)를 `signalLinks`로 알립니다. 트레이스 링크의 주소는 `{{traceId}}` 자리에 ID를 받고, 무엇이 ID인지 규칙도 함께 알리며, logs 패널이 이 연결을 그립니다. `?link=`를 주면 누를 때 스팬이나 Pod의 연결 하나를 답합니다(`spanToLogs`, `spanToMetrics`, `spanToPod`, `podToTraces`). 트레이스 화면의 스팬 칸, Pod 서랍의 Traces, AI의 `dashboards_signal_links`가 이것을 묻습니다. 쓸 수 없는 모드, 종류, 라벨, 주소, 태그, 여유, 적은 질의는 차트가 거절합니다(`tests/module_dashboards_pool_options_test.yaml`) |
| `modules.deploy.enabled`, `modules.ci.enabled` | false, false | alpha | 계약에 게이트웨이 location이 아직 없습니다. 하나씩 켜면 ConfigMap에 그 모듈을 적은 `MODULES_ON`과 그 ConfigMap의 checksum만 기본값 렌더와 다르고(렌더 스냅샷), 둘을 모두 켜도 게이트웨이 location은 생기지 않습니다(`tests/gateway_test.yaml`). 이때 `/api/v1/cluster/features`의 `modules.enabled`에 그 모듈이 나옵니다. 화면에는 아직 이 모듈들의 계약이 없어 콘솔에 보이는 것은 같습니다. |
| `podDebug.enabled`, `podDebug.images`, `podDebug.timeoutSeconds` | false, `docker.io/library/busybox:1.38.0`, 3600 | alpha | 시험함: kind의 `e2e/tests/pod-debug.spec.ts`(2026-12-23)와 Go 단위 시험 |
| `auth.clusterRegisterCodes.enabled`, `auth.clusterRegisterCodes.ttlMinutes` | false, 15 | alpha | 시험함: kind의 `e2e/tests/cluster-add-cli.spec.ts`(2026-12-23)와 차트 렌더 |
| `features.clusterStores.maxPerSignal` | 5 | alpha | 시험함: PostgreSQL을 쓰는 Go 시험의 개수 제한 |
| `features.logSearch.maxRangeSelector` | ""(제한 없음) | alpha | 시험함: Go 단위 시험. 설치의 로그 저장소에는 아직 돌려 보지 않았습니다 |
| `alerting.mode` | a | alpha | `c`의 엔진은 kind 클러스터에서 3시간과 8시간 돌렸습니다(클러스터 하나, 웹훅 받는 곳. 2026-12-27~28). `b`의 받는 곳 쓰기는 Prometheus Operator가 있는 kind 클러스터에서 시험했습니다(2026-12-27). `b`와 `c`는 ConfigMap에 `ALERTING_MODE`를 쓰고 `/api/v1/cluster/features`가 모드를 알려 줍니다. `a`는 이 값이 없던 차트와 같은 렌더입니다(렌더 스냅샷. 나머지는 `tests/alerting_mode_test.yaml`) |

## 값 스키마

`helm/kubeast/values.schema.json`에는 `values.yaml`의 값마다 허용하는 타입이 적혀 있습니다. Helm은 `install`, `upgrade`, `template`, `lint`를 실행할 때 이 스키마로 값을 검사합니다. 타입이 맞지 않으면 렌더하기 전에 멈추고 해당 키와 허용하는 타입을 알려 줍니다.

- 스위치에는 `true`나 `false`를 쓰세요. `"false"`처럼 따옴표를 쓰면 검사가 멈춥니다. 템플릿이 그 문자열을 켬으로 읽기 때문입니다.
- 정수 필드에는 문자열로 표현한 숫자(`"3"`, `--set-string`)도 사용할 수 있고 문자열 필드에는 숫자도 넣을 수 있습니다(`cpu: 1`). 값 파일에 긴 숫자를 넣을 때는 따옴표로 감싸세요. 따옴표가 없으면 Helm이 `1234567`을 `1.234567e+06`으로 읽습니다.
- 차트가 쉼표로 이어 붙이는 목록(`auth.oidc.scopes`, `features.alertInvestigation.severities` 등)은 문자열 하나로 써도 됩니다.
- `null`은 Helm에서 값을 지정하지 않았을 때와 같습니다.
- 스키마에 없는 키도 허용하므로 이전 릴리스의 값 파일과 이후 차트에서 추가하는 키를 그대로 렌더할 수 있습니다.
- 다음 값은 차트가 직접 검사하고 무엇을 지정해야 하는지 안내합니다.
  - 파드와 데이터베이스: `pdb.maxUnavailable`, `podShutdown.preStopSeconds`, `postgresql.maxConnections`, `postgresql.pool.<service>.maxConns`
  - 자동 확장: `autoscaling.<service>`의 `minReplicas` · `maxReplicas` · `targetCPUUtilizationPercentage`
  - 클러스터 연결: `multicluster.maxTerminalsPerAccount` · `maxFollowedLogsPerAccount` · `maxStreamsPerServer` · `clusterHeaderWaitSec`
  - 로그 검색: `features.logSearch.service` · `features.logSearch.proxy.concurrency` · `proxy.queueSeconds` · `features.logSearch.urlConcurrency`
  - 릴리스 이력: `features.helmReleases.maxHistory`
  - Helm hook의 시간 제한: `features.helmReleases.hookTimeout`

## Redis 사용자

차트의 Redis(Valkey)에는 Redis를 쓰는 서비스마다 별도 사용자가 있습니다(`redis.acl.enabled`, 기본 켬).

`secrets.existingSecret`으로 설치하면 Redis 사용자를 켤 때까지 모든 서비스가 비밀번호 하나(`REDIS_PASSWORD`)를 공유합니다. 별도 사용자를 켜는 방법은 두 가지입니다.

- 기존 Secret을 쓰려면 `REDIS_K8S_SERVICE_PASSWORD`와 `REDIS_PROBE_PASSWORD`를 추가하세요. AI를 켰다면 `REDIS_TOOL_SERVER_PASSWORD`도 필요합니다. 키를 준비한 뒤 `redis.acl.existingSecretHasKeys: true`로 설정하세요.
- 키를 별도 Secret에 보관하려면 `redis.acl.existingSecret`에 Secret 이름을 지정하세요.

사용자를 켜기 전까지 설치 안내(NOTES)에 이 내용이 표시됩니다.

| 사용자 | 할 수 있는 것 | 할 수 없는 것 |
|---|---|---|
| `k8s-service` | 이름이 `kubeast:`로 시작하는 키와 채널. 키 하나씩 읽기·쓰기·지우기, 패턴으로 지울 때 쓰는 `SCAN`, `PUBLISH`/`SUBSCRIBE`(클러스터 바뀜 알림), `PING`, `SELECT`(`REDIS_DB`) | 그 밖의 키와 채널. `FLUSHALL`, `FLUSHDB`, `KEYS`, `CONFIG`, `DEBUG`, `ACL`, `MONITOR`, `EVAL`, `SCRIPT`와 목록에 없는 모든 명령 |
| `tool-server`(AI를 켰을 때) | 클러스터 바뀜 알림 채널(`kubeast:clusters:changed:*`): `SUBSCRIBE`, `PING`, `SELECT` | 모든 키. 알림 보내기. 그 밖의 모든 명령 |
| `probe` | readiness·liveness 프로브의 `PING` | 그 밖의 모든 것 |
| `default` | 없음: 꺼져 있습니다 | 위 사용자로 로그인하지 않은 연결은 모든 명령에 `NOAUTH`를 받습니다 |

- Redis 사용자의 명령 허용 목록은 `helm/kubeast/templates/_helpers.tpl`의 `kubeast.redisUsersAcl`에서 관리합니다. k8s-service가 새 명령을 사용하면 여기에 추가합니다.
- go-redis는 연결 시 `CLIENT SETINFO`와 `CLIENT MAINT_NOTIFICATIONS`를 보냅니다. Redis가 두 명령을 거부해도 연결은 유지됩니다.
- 이 규칙을 쓰려면 `images.redis`에 Valkey 또는 Redis 6.2 이상을 지정해야 합니다. 이미지에서 지원하지 않는 명령이 규칙에 있으면 Valkey가 시작하지 않습니다.
- k8s-service가 클러스터 변경 알림을 보내면 모든 tool-server가 해당 클러스터의 kubeconfig를 캐시에서 즉시 지웁니다. auth-service가 호출한 서버 한 대에만 적용되는 변경이 아닙니다.
- 알림에는 클러스터와 알림을 보낸 k8s-service 프로세스만 담습니다(`services/pkg/clusternotice`). 다음 도구 호출에서 k8s-service에 kubeconfig를 다시 요청하며 사용자 권한도 다시 확인합니다. 잘못된 알림을 받아도 추가로 일어나는 작업은 이 조회 한 번뿐입니다.
- 알림을 놓치거나 Redis를 끈 경우에도 tool-server는 이전 kubeconfig를 최대 10초까지만 사용합니다.

비밀번호

- 설치 시 사용자별로 32자 비밀번호를 생성해 Secret `kubeast-redis-users`에 보관합니다(`REDIS_K8S_SERVICE_PASSWORD`, `REDIS_PROBE_PASSWORD`, `REDIS_TOOL_SERVER_PASSWORD`).
- 이 비밀번호는 업그레이드해도 유지됩니다. Secret은 `kubeast-secrets`와 마찬가지로 `helm uninstall` 후에도 남습니다.
- 기본 구성에서는 redis 파드가 비밀번호를 읽고 k8s-service와 tool-server는 각자 필요한 비밀번호만 읽습니다. 0.8.4부터 어떤 서비스도 `kubeast-secrets`를 통째로 환경 변수로 읽지 않으므로, 서비스는 그 Secret에서 쓰는 키만 가집니다.
- `secrets.existingSecret`과 `redis.acl.existingSecretHasKeys: true`를 함께 지정하면 기존 Secret에서 키를 읽고, 각 서비스는 그 안에서 자기 키만 읽습니다.
- 사용자별 키를 주 Secret 밖에 두려면 별도 Secret에 키를 저장하고 `redis.acl.existingSecret`에 이름을 지정하세요. Redis 사용자가 활성화되고 redis 파드와 각 서비스는 별도 Secret에서 필요한 키만 읽습니다. 주 Secret에는 키를 넣지 않아도 됩니다.
- 비밀번호를 변경할 때는 Secret의 값을 갱신한 뒤 `redis`와 해당 비밀번호를 사용하는 서비스를 다시 시작하세요.

Valkey가 읽는 방법

- redis 파드의 첫 컨테이너 `acl`이 Secret의 비밀번호를 파일로 읽습니다.
- 각 비밀번호의 SHA-256을 메모리 볼륨의 ACL 파일에 쓰고 파일을 읽기 전용으로 둡니다. Valkey는 `--aclfile`로 시작합니다.
- 비밀번호는 파드 스펙에도 Valkey 인자에도 없습니다. 프로브는 `REDISCLI_AUTH`에서 읽습니다.
- 파드의 `checksum/redis-users`는 비밀번호를 제외한 규칙의 해시입니다. 규칙이 바뀌면 Valkey가 다시 시작합니다.

네트워크: `networkPolicy.enabled`면 Redis는 릴리스 네임스페이스의 k8s-service와 tool-server 파드에서 6379 포트로 오는 연결만 받습니다. 프로브는 redis 컨테이너 안에서 실행되므로 별도 규칙이 필요 없습니다.

메모리

- Valkey는 메모리 사용량이 `resources.redis.limits.memory`의 80%에 이르면 키를 내보냅니다(`maxmemory`). 기본 한도인 128Mi에서는 107374182바이트가 기준이므로 컨테이너 한도에 닿기 전에 키를 내보냅니다.
- 한도가 없으면 128Mi의 80%에서 멈춥니다.
- `volatile-lru` 정책은 TTL이 있는 키만 내보냅니다. 모든 캐시 키에는 TTL이 있고, TTL이 없는 키는 그대로 남습니다.

저장하는 데이터: k8s-service의 캐시 항목(10~30초, Helm 목록의 세대 표시는 1시간)과 일시적인 클러스터 변경 알림만 담습니다. 디스크에 쓰지 않으므로(`--save ""`) 같은 파드에서 Redis를 다시 시작해도 캐시는 비어 있습니다.

0.7.7 이하에서 업그레이드할 때(공유 비밀번호 `REDIS_PASSWORD`를 사용한 버전)

- 업그레이드하면 `kubeast-redis-users`가 추가됩니다. 기존 `kubeast-secrets`의 값은 `REDIS_PASSWORD`를 포함해 모두 유지됩니다.
- Redis와 k8s-service는 다시 시작합니다. Redis 캐시는 평소 재시작할 때와 마찬가지로 비어 있습니다.
- 교체 전 k8s-service 파드가 종료될 때까지 새 Redis는 이전 파드의 요청을 거부합니다. 이전 파드는 이를 캐시에 값이 없는 경우로 처리합니다.
- 업그레이드할 때 Redis는 옛 파드를 먼저 내리기 시작한 뒤 새 파드를 만듭니다(maxSurge 0). 새 Redis가 응답하기 전에 뜬 새 k8s-service 파드는 메모리에 캐시하고 5초마다 Redis에 다시 묻습니다. Redis가 응답할 때까지 캐시를 공유하지 않지만 요청에 대한 답은 같습니다.
- `secrets.existingSecret`을 쓰면 업그레이드 뒤에도 동작은 같습니다. `redis.acl.existingSecretHasKeys`가 true가 되거나 `redis.acl.existingSecret`이 사용자 키를 담은 Secret을 가리킬 때까지 Redis는 비밀번호 하나를 씁니다.
- 사용자별 키를 쓰도록 설정하면 업그레이드 시 Secret을 읽을 수 있는 환경에서는 누락되거나 비어 있는 키의 이름을 알리고 업그레이드를 중단합니다. Secret을 읽을 수 없는 `helm template`과 Argo CD에서는 `acl` 컨테이너가 누락된 키를 알리고 중단합니다. 이때 k8s-service는 메모리에 캐시합니다.
- `redis.acl.enabled: false`이면 Redis는 메모리 상한만 추가된 상태로 이전과 같이 시작합니다.
- 0.7.7로 `helm rollback`하면 Redis는 `kubeast-secrets`에 남은 공유 비밀번호를 다시 사용하고 0.7.7 k8s-service도 이 비밀번호로 로그인합니다. Redis가 응답하기 전에 시작한 0.7.7 k8s-service 파드는 다음 재시작 때까지 메모리에 캐시합니다. `kubeast-redis-users`는 삭제되지 않으므로 다음 업그레이드에서 기존 비밀번호를 다시 사용합니다.

외부 Redis: 이 차트는 외부 Redis 연결과 그 연결에 쓸 TLS를 아직 지원하지 않습니다. `REDIS_HOST`에는 차트의 `redis`가 들어가거나 값이 비어 있습니다.

전체 옵션은 [helm/kubeast/values.yaml](../../helm/kubeast/values.yaml)에서 볼 수 있습니다.
