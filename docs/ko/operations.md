[English](../operations.md) | **한국어**

# 운영 기능

## 정책 보고서 (Policy Reports)

Kyverno나 Trivy Operator 같은 정책 엔진은 리소스마다 `wgpolicyk8s.io/v1alpha2` 보고서를 작성합니다. Kubeast는 Namespace 리소스의 `PolicyReport`와 클러스터 리소스의 `ClusterPolicyReport`를 읽어 한곳에 보여 줍니다.
Kubeast는 정책을 만들거나 데이터를 저장하지 않습니다.

- 화면 — Security → Policy Reports:
  - fail·warn·error·pass·skip 합계
  - 정책별(분류·심각도·출처·Namespace 수) 탭과 Namespace별 탭
  - 결과 탭 — 결과·심각도·정책·Namespace·검색 필터가 있고, 행을 누르면 그 리소스 드로어가 열립니다.
  - 드로어의 "Policy violations"에는 리소스의 fail/warn/error 항목이 표시됩니다. 대부분의 정책은 Pod를 검사하므로 워크로드 드로어에는 소속 파드의 결과도 표시합니다.
  - 결과 하나가 여러 리소스를 가리키면 각 리소스의 드로어에 한 행씩 표시합니다.
  - 나머지 드로어(ConfigMap·Service·Namespace·커스텀 리소스 등)에서는 기존 섹션 다음에 정책 위반 결과를 표시합니다. 클러스터 범위 객체의 결과는 ClusterPolicyReport에서 읽습니다.
  - 보고서를 읽지 못하면 그 이유를 보여 줍니다.
  - CRD가 없는 클러스터에서는 "설치되어 있지 않습니다"라고 표시하고 드로어 절은 숨깁니다.
- API:
  - `GET /api/v1/cluster/policyreports/status` — 켜짐·CRD 유무
  - `…/summary?namespace=` — 보고서의 `summary`가 아니라 결과 행을 세어 만든 정책별·Namespace별 집계
  - `…/results?namespace=&policy=&result=fail,warn&severity=&kind=&search=&limit=` — 기본 fail·warn·error, 최대 2,000행, `total`은 자르기 전 수
  - `GET /api/v1/cluster/namespaces/{ns}/policyreports/resource?kind=&name=&api_version=` — `api_version`(선택)을 주면 Kind·이름이 같은 다른 그룹 개체의 행과 그 그룹 소유자의 파드(워크로드)를 뺌
  - `GET /api/v1/cluster/policyreports/resource?kind=&name=&api_version=` — 클러스터 범위 리소스의 행(ClusterPolicyReport에서)
  - CRD가 없으면 데이터 라우트는 빈 목록과 `X-Kubeast-Not-Installed`를 돌려줍니다.
- 신원·범위 — 로그인한 사용자 신원으로 보고서를 조회하므로 클러스터 RBAC에서 허용하는 범위까지만 읽을 수 있습니다.
  - Kyverno 차트 기본값(`rbac.roles.aggregate.view: true`)이 `view`에 보고서 읽기 권한을 붙이므로 Read(`kubeast:viewer`)로도 읽을 수 있습니다.
  - Namespace 범위로 권한을 받은 사용자는 전체 목록을 조회하지 않습니다. 허용된 Namespace마다 보고서를 따로 조회합니다.
  - ClusterPolicyReport는 클러스터 전체 보기에서만 보입니다. Namespace 범위로 부여받은 사용자가 클러스터 범위 개체의 드로어를 열면 그 보고서가 범위 밖이라고 알려 줍니다.
- 부하 — 화면을 열 때만 읽고, 결과를 클러스터·Namespace·사용자별로 60초 동안 캐시합니다.
  - 화면에서 새로고침(`force_refresh=true`)을 누르면 캐시를 사용하지 않고 보고서를 다시 읽어 캐시를 갱신합니다. 새 객체의 보고서를 Kyverno가 작성하기까지 Pod·Deployment는 약 20초, ReplicaSet은 약 40초가 걸립니다.
  - 보고서가 5,000개에 도달하거나 결과가 50,000행에 도달하면 조회를 중단하고 `truncated: true`를 반환합니다. 화면에서는 Namespace 또는 정책을 선택해 범위를 좁히도록 안내합니다.
  - 보고서는 500개씩 페이지로 받습니다.
- 설정·권한:
  - 권한: `resource.policyreport.read`(Read 역할의 `resource.*.read`에 포함)
  - 스위치: 차트의 `features.policyReports.enabled`는 기본으로 켜져 있습니다. 끄면 요청에 404를 반환하고 메뉴와 보고서 섹션을 숨깁니다.
  - 감사: 없음(일반 읽기)
  - dev 2번 클러스터의 Kyverno 설치와 정책은 `deploy/kind/kyverno-*.yaml`에 있습니다.

## 클러스터 위생 점검 (Cluster hygiene)

클러스터에서 실행 중인 리소스에 위험한 설정이 있는지 한 화면에서 확인하고 월간 점검을 마치면 서명을 남길 수 있습니다(ISMS-P 2.10.2 보안설정 모니터링, 2.11.2 정기 점검).
이슈 확인에서는 이미 발생한 문제를 다룹니다. 위생 점검에서는 리소스가 정상으로 동작하는 동안에도 설정상의 위험을 확인할 수 있습니다.

- 외부 스캐너는 설치하지 않습니다.
- Cluster → Cluster Hygiene에서 클러스터를 선택하면 k8s-service가 로그인한 사용자의 신원(impersonation)으로 파드·Namespace·NetworkPolicy·RBAC·`kubernetes.io/tls` Secret을 읽습니다. 점검은 조회 시점에 실행하며 별도의 백그라운드 작업은 없습니다.
- 읽지 못한 목록은 숨기지 않고 "건너뛴 점검"으로 보여 줍니다. 목록을 다 읽지 못한 점검의 건수는 0 대신 "읽지 못함"으로, 일부를 찾았으면 `N+`로 보입니다. 심각도와 예외 건수는 그 건수를 내는 점검 중 읽은 것이 있으면 `N+`(`0+` 포함)로, 하나도 못 읽었을 때만 "읽지 못함"으로 보입니다. API에서는 `counts.<이름>_not_read`(1 일부, 2 전부)와 `checks[].not_read`에 적힙니다. 0.9.2 전에 저장한 서명 기록의 0은 못 읽은 것일 수 있으니, 기록을 열어 읽지 못한 목록을 확인하세요.

| 점검 | 근거 | 심각도 |
|---|---|---|
| privileged · 호스트 네임스페이스(hostNetwork/PID/IPC) | Pod Security Standards baseline · CIS 5.2.2~5.2.5 | 치명 |
| hostPath · hostPort · baseline 밖 capability · 기타 baseline(HostProcess·프로브 host·AppArmor·SELinux·/proc·seccomp Unconfined·sysctl) | PSS baseline(v1.37 표의 허용값 그대로) · CIS 5.2.8~5.2.12 | 경고 |
| restricted 미충족(프로세스가 더 높은 권한을 얻도록 허용·non-root·seccomp·drop ALL·볼륨 종류) | PSS restricted · CIS 5.2.6/5.2.7 | 참고 |
| `:latest`·태그 없는 이미지(digest 고정은 통과) · 메모리 limit 없음 | Kubernetes Images · 보안 체크리스트 | 경고 |
| CPU·메모리 requests 없음 | 보안 체크리스트 | 참고 |
| PSS `enforce` 라벨 없는 Namespace · NetworkPolicy 없는 Namespace | 보안 체크리스트 · CIS 5.2.1/5.3.2 | 경고 |
| `default` Namespace 사용 · default ServiceAccount 토큰 마운트 | CIS 5.6.4 · 5.1.5/5.1.6 | 참고 |
| cluster-admin 바인딩(기본 `cluster-admin`·`kubeadm:cluster-admins`·`system:`·`eks:` 제외) · `*` 동사/리소스 Role·ClusterRole | CIS 5.1.1 · 5.1.3 | 경고 |
| TLS 인증서 만료(지남·`tlsCriticalDays` 이내 = 치명, `tlsWarnDays` 이내 = 경고) — 서버는 `tls.crt`만 파싱하고, 응답에는 만료일과 대상 이름만 담음 | 보안 체크리스트 · cert-manager는 수명 2/3에서 갱신 | 치명/경고 |
| **업그레이드 준비**(대상 = 지금 마이너 + 1, 화면 머리에 표시) — Helm 릴리스 매니페스트에 남은 제거 API(다음 `helm upgrade`가 깨짐) · CRD의 served 아닌 storedVersions · 아직 폐기 API를 부르는 클라이언트(`apiserver_requested_deprecated_apis`, `/metrics` 권한이 있을 때) · fail-closed 웹훅(백엔드 없음/준비된 엔드포인트 0 = 치명, 전부 매치·caBundle 없음 = 경고) · 드레인을 막는 PDB(`disruptionsAllowed 0`) · kubelet 버전 차이(서버보다 높음 = 치명, 대상보다 3 마이너 넘게 낮음 = 경고) · kube-proxy ipvs(1.35 폐기) · gitRepo 볼륨(1.36 기본 비활성) · Service `externalIPs`(1.36 폐기) · `scheduling.k8s.io/v1alpha2` 객체(1.37 제거) · cgroup v1 계열 노드 OS(1.35 폐기, 노드에서 `stat -fc %T /sys/fs/cgroup/`로 확인) | [Deprecated API Migration Guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/) · 릴리스 변경 로그 1.35~1.37 · [Version Skew Policy](https://kubernetes.io/releases/version-skew-policy/) · EKS는 콘솔 Upgrade insights도 함께 | 치명/경고/참고 |

- 같은 워크로드의 파드는 한 줄로 묶고 파드 수를 함께 표시합니다(Deployment·StatefulSet·DaemonSet·Job).
- 시스템 Namespace(`excludeNamespaces`, 기본 kube-system·kube-public·kube-node-lease)는 워크로드·Namespace·Role·TLS 점검에서 뺍니다.
- 예외: 객체나 소속 Namespace에 `kubeast.io/hygiene-exempt: "image.latest,pss.hostpath"`(또는 `*`)와 `kubeast.io/hygiene-exempt-reason: <사유>`를 지정하세요. 파드에는 템플릿에 지정합니다. 해당 항목은 "예외(사유)"로 표시하며 예외 건수로 따로 집계합니다.
  - 사유를 지정하지 않으면 예외를 적용하지 않고 점검 결과에 사유가 빠졌다고 표시합니다.
  - 차트가 만드는 `kubeast:admin` 바인딩은 이 방식으로 이미 예외 처리되어 있습니다.
- 내보내기·서명:
  - CSV(BOM·CRLF, 수식 문자 무력화)나 JSON으로 내려받을 수 있습니다.
  - 클러스터별로 메모를 첨부해 서명할 수 있습니다. 서명 시점의 보고서는 `hygiene_reviews`에 스냅샷으로 저장하고 `retention.reviewDays` 동안 보관합니다.
  - Kubeast가 실행 중인 클러스터에서 전역 관리자가 서명했더라도, 다른 사용자에게 스냅샷을 표시할 때는 [Kubeast 자체 Namespace](cluster-requirements.md#kubeast-자체-namespace에-누가-닿는가)의 TLS 인증서·Helm release 점검 결과와 건수를 제외합니다. 사용자가 직접 점검했을 때와 같은 범위입니다.
  - 화면에는 마지막 서명과 다음 기한(`intervalDays`, 기본 30일)이 보입니다.
  - 서명 이력은 최신순으로 페이지를 나눠 조회합니다. `GET /api/v1/cluster/hygiene/history?cluster=<id>&limit=<1–100>&offset=<n>`을 사용하세요.
  - 응답 헤더 `X-Kubeast-Total`은 클러스터에 보관 중인 서명의 총개수입니다. 이 값은 탭의 목록 표시와 AI 도구 `hygiene_history`에서도 확인할 수 있습니다.
  - n8n 같은 자동화는 API 키로 `GET /api/v1/cluster/hygiene?cluster=<id>&format=json`을 호출해 가져가면 됩니다.
  - 항목의 `message`는 영어 문장이고 CSV와 스냅샷에도 이 문장이 들어갑니다. 화면은 같은 내용을 `message_key`·`message_args`로 받아 화면 언어로 보여 줍니다.
- 권한:
  - 클러스터의 보고서와 이력을 읽으려면 해당 클러스터의 `resource.hygiene.scan`이 필요합니다. Admin 부여에는 포함되지만 Read·Write에는 없습니다. 보고서의 범위가 클러스터 전체이므로 네임스페이스로 제한한 부여로는 조회할 수 없습니다.
  - 전역 역할에 `admin.hygiene.read`가 있으면 모든 클러스터의 보고서를 읽을 수 있습니다.
  - 내보내기와 서명도 전역 작업입니다. 전체 관리자나 각각 `admin.hygiene.export`·`admin.hygiene.signoff` 권한을 가진 역할이 수행할 수 있습니다.
- 감사:
  - `k8s.hygiene.scan`은 Secret을 읽는 민감 조회입니다. 감사 기록을 남길 수 없으면 조회 요청에 503을 반환합니다.
  - `admin.hygiene.export` · `admin.hygiene.signoff` · `admin.hygiene.read`(스냅샷)
- 점검은 설정을 읽기만 합니다. 설정을 수정하려면 gitops를 쓰세요.

```yaml
features:
  hygiene:
    enabled: true            # false = 메뉴·API 404
    intervalDays: 30
    excludeNamespaces: [kube-system, kube-public, kube-node-lease]
    tlsWarnDays: 30
    tlsCriticalDays: 7
```

## Argo CD 가드 (GitOps)

Argo CD가 배포한 객체에는 추적 어노테이션(`argocd.argoproj.io/tracking-id`, 값 `<앱>:<group>/<Kind>:<ns>/<이름>`)이 붙습니다.
`gitops.argocd.enabled: true`이면 콘솔이 추적 어노테이션을 읽고 드로어 상단에 "Argo CD · <앱>" 배지를 표시합니다. `url`을 지정하면 배지에서 Argo CD 앱 페이지를 열 수 있습니다.
콘솔에서 해당 객체를 수정할 때의 동작은 모드에 따라 다릅니다.

- `mode: warn`(기본) — 확인창에서 "다음 동기화 때 되돌아갑니다, Git에서 바꾸세요"라고 알린 뒤 진행합니다.
- `mode: block` — k8s-service가 쓰기 요청을 409로 거부합니다(`managed by Argo CD application <앱>; change it in Git`).
  - AI 쓰기 도구(apply·delete·patch·annotate·label·scale·rollout)도 같은 이유로 거부합니다.
  - 드로어의 삭제·YAML 적용 버튼은 비활성화됩니다.
  - 가드는 요청 경로나 `resources/yaml/apply`의 JSON에서 실제 쓰기 대상을 확인합니다. YAML에 이름을 적은 객체도 확인해 그 객체가 관리 대상이면 쓰기를 거부합니다.
  - 대상을 읽지 못하면 쓰기도 거부합니다. 관리 여부를 확인할 수 없으므로 `could not check whether Argo CD manages …`와 함께 조회 실패 당시의 상태 코드를 반환합니다. 객체가 없거나 클러스터가 제공하지 않는 종류라면 관리 대상에서 제외하고 쓰기 요청의 응답을 그대로 반환합니다.
  - AI 도구로 특정 종류의 객체를 모두 삭제하려면 먼저 삭제 대상 목록을 확인합니다. 목록에 관리 대상이 하나라도 있거나 확인해야 할 객체가 5,000개를 넘으면 요청을 거부합니다.
  - 먼저 경로 권한을 확인합니다. 권한이 없으면 403을 반환하고 Application 이름을 공개하지 않으며 `k8s.gitops.refuse`도 기록하지 않습니다.

추적 어노테이션은 현재 객체를 가리킬 때만 유효합니다. 파드 템플릿에서 복사된 어노테이션은 무시합니다.
네임스페이스가 없는 객체(ClusterRole, StorageClass, PersistentVolume)도 해당합니다. Argo CD는 어노테이션에 Application의 대상 네임스페이스를 적으며, 이 부분은 비교하지 않습니다. Argo CD는 CRD에 어노테이션을 붙이지 않으므로 CRD는 관리 대상이 아닌 것으로 봅니다.
라벨로 추적하는 설치에서는 `instanceLabel`에 추적 키를 지정하세요. `app.kubernetes.io/instance` 또는 `argocd-cm`의 `application.instanceLabelKey`가 설정한 키를 사용합니다.
Helm 릴리스 작업과 새 객체 생성은 가드 대상이 아닙니다. 노드의 cordon, uncordon, drain은 Argo CD가 그 Node를 관리하면 다른 쓰기처럼 거절됩니다.

## 개요 빠른 작업 (이슈 · 최적화 · 스토리지)

세 카드에서 보는 수치는 k8s-service가 계산한 읽기 전용 결과입니다. AI 도구도 같은 수치를 봅니다.

- 이슈 확인 — `GET /api/v1/cluster/issues?window=<분>`은 아래 리소스에서 발견한 문제를 객체별로 정리합니다. 최근 `window`분 동안의 Warning 이벤트를 같은 객체 행에 표시하므로 "왜·언제·몇 번" 발생했는지 확인할 수 있습니다.
  - 파드: Phase·Ready·CrashLoopBackOff 등 대기/종료 사유·재시작
  - 워크로드: Deployment `ProgressDeadlineExceeded`·unavailable, StatefulSet·DaemonSet 미준비, Job 실패, CronJob 마지막 실행 실패, HPA 상한 도달
  - 노드: Ready≠True·압박 조건
  - PVC: 미바인딩
  - 기본 범위는 `features.issues.eventWindowMinutes`(60)이고, 화면에서 1h/6h/24h로 바꿀 수 있습니다.
  - `namespace=<이름>`을 지정하면 파드·워크로드·PVC·Warning 이벤트는 선택한 네임스페이스에서만 읽습니다. 노드의 조회 범위는 달라지지 않습니다. 네임스페이스 범위로 권한을 받은 사용자가 허용 목록 밖의 이름을 지정하면 403을 반환합니다. 이름을 생략하면 허용된 네임스페이스를 하나씩 조회합니다.
  - 행을 누르면 그 객체의 드로어가 열립니다.
- 최적화 제안 — `GET /api/v1/cluster/optimization?namespace=…&window=<시간>`은 실행 중인 파드의 컨테이너별로 다음을 표로 보여 줍니다.
  - requests/limits와 사용량: Prometheus가 있으면 최근 `window`시간의 지금 도는 Pod의 CPU 95퍼센타일·메모리 최대(메모리는 같은 워크로드의 이전 Pod까지. 저장소에 여러 클러스터가 있고 이 클러스터의 클러스터 값이 없으면 지금 도는 Pod만), 없으면 metrics-server 순간값, 둘 다 없으면 "없음"으로 표기
  - 추천값: CPU = p95, 메모리 = 최대+15%, 최소 10m/100Mi(Robusta KRR의 simple 전략)
  - 플래그: `cpu_over`·`cpu_under`·`mem_over`·`mem_under`·`no_cpu_request`·`no_mem_request`·`no_mem_limit`
  - 기본 범위는 `features.optimization.windowHours`(24)입니다.
  - "AI 설명"을 누르면 모델이 표의 수치를 그대로 받아 계산 결과의 이유와 먼저 바꿀 항목을 설명합니다. 모델은 수치를 변경하지 않습니다.
- 재시작 없이 적용 — `POST /api/v1/cluster/namespaces/{ns}/optimization/resize` 본문 `{kind, name, container, cpu_request_m?, mem_request_bytes?, api_version?}`(최적화 행 그대로, `api_version` = 워크로드의 것 — 그 그룹 소유자의 파드만)
  - 실행 중인 워크로드 파드를 하나씩 찾아 Pod의 `resize` 하위 리소스로 컨테이너 requests를 변경합니다.
  - Kubernetes 1.35+ GA이고, 차트 `features.inPlaceResize.enabled`는 기본 켬입니다. 서버 버전이 낮으면 버튼을 숨기고 API는 409를 돌려줍니다.
  - QoS 클래스는 유지합니다.
    - Guaranteed면 limits도 같이 바꿉니다.
    - Burstable이면 새 request보다 낮은 limit만 올립니다.
    - BestEffort는 건너뜁니다.
  - `resizePolicy`가 재시작을 요구하는 자원과 바뀌는 값이 없는 컨테이너도 건너뜁니다.
  - 파드마다 `resized`/`pending`(kubelet의 `PodResizePending`: Infeasible·Deferred)/`skipped`/`error`로 결과를 돌려줍니다.
  - 워크로드 템플릿은 바꾸지 않으므로 다음 롤아웃 때 원래 값으로 돌아갑니다.
  - 권한은 `resource.pod.edit`입니다.
  - Argo CD 가드는 워크로드를 기준으로 판단합니다.
  - 호출마다 `k8s.pod.resize` 감사 기록 하나에 파드별 결과를 함께 저장합니다.
  - Pod 드로어의 컨테이너 카드에서 "리소스 조정"을 선택하면 같은 요청을 `kind: Pod`로 보냅니다. 선택한 파드 하나에서 컨테이너 requests(CPU m·메모리 MiB)를 변경하며 권한·스위치·적용 규칙은 동일합니다.
- 비용(Cost 메뉴) — `GET /api/v1/cluster/cost?window=1h|6h|12h|24h|48h|7d|14d|30d&aggregate=namespace|controller`
  - 대상 클러스터 안 OpenCost의 `/allocation/compute`(누적 1구간, idle 제외) 결과를 행으로 보여 줍니다.
  - `opencost`·`kubecost`·`monitoring`·`cost` 네임스페이스에서 이름에 `opencost`가 들어 있고 포트가 9003인 Service를 찾고, 없으면 모든 네임스페이스에서 `app.kubernetes.io/name=opencost` 레이블로 찾습니다. `/healthz`로 OpenCost를 확인한 뒤 Prometheus와 마찬가지로 API 서버 프록시를 통해 질의합니다.
  - 열은 이름·Namespace·종류(워크로드일 때)·CPU/메모리/GPU/PV/네트워크/LB/합계 비용·코어시간·바이트시간·효율입니다.
  - 워크로드별 비용을 집계할 때는 OpenCost에 `namespace,controller` 기준으로 요청하므로 각 행에서 Namespace를 확인할 수 있습니다.
  - Namespace 범위로 권한을 받은 사용자는 허용된 Namespace의 행만 볼 수 있습니다. 합계도 표시된 행만으로 계산합니다(`scoped: true`).
  - 비용 할당 조회는 로그인한 사용자를 impersonate하므로 대상 클러스터의 RBAC이 허용해야 합니다.
    - 기본 `kubeast:viewer`(Read)는 `view`+`kubeast:cluster-reader`뿐이라 `services/proxy`가 없어서 클러스터가 403으로 거부합니다(Prometheus 프록시도 같음). 거절 글은 클러스터가 쓴 그대로 보입니다. 관리자가 어느 저장소를 열어야 하는지 알 수 있게 그 저장소의 Service 이름, 포트, Namespace가 나옵니다. 저장소의 주소나 데이터는 없습니다.
    - `kubeast:operator`(Write, `edit`)부터 읽을 수 있습니다.
    - Read에게 열어 주려면 차트 값 `auth.impersonation.viewerProxyServices`에 그 클러스터의 OpenCost·Prometheus Service를 적고 Role을 렌더링해 적용하세요(그 Namespace에서 `<service>:<port>` GET만 허용).
  - 조회 결과는 사용자 식별자별로 60초간 캐시합니다. OpenCost Service를 찾을 때는 개요 캐시 식별자를 사용합니다. 발견한 Service는 10분간 기억하고 발견하지 못한 결과는 5분간 기억합니다.
  - `GET /api/v1/cluster/cost/status`는 찾았는지와 그 주소를 알려 줍니다. 찾아보지 못한 경우(Service 목록 조회가 실패·거절되었거나 `/healthz`가 응답하지 않음)는 "없음"이 아니라 `available`이 `false`이고 `check_failed`가 `true`이며, `refused`(클러스터가 403으로 답함)와 `reason`이 함께 옵니다. 30초 뒤에 다시 찾습니다. 이때 `GET /api/v1/cluster/cost`는 404 대신 Kubeast가 정한 코드로 답하며 원인의 코드(검색의 404·401·400)는 그대로 쓰지 않습니다. 목록이 거절되면 403, 시간 초과면 504, API 서버가 그 Service의 endpoint를 못 찾으면 503, 그 밖에는 502입니다(목록·`/healthz` 실패, Service 자신의 401·403, 검색이 돌지 않았거나 끝나지 않음). 어느 답이든 메시지에 "could not check for OpenCost"가 들어 있고, "opencost allocation request failed"가 들어 있으면 OpenCost는 찾았지만 할당을 읽지 못한 경우입니다. AI `cost` 도구는 코드보다 이 글을 먼저 보고 `check_failed`로 답하며, `read_failed`는 뒤의 경우가 502·503·504일 때만이고 다른 실패는 이유만 전합니다. 콘솔도 같은 뜻으로 보여 줍니다. 거절된 목록 조회는 사람이 아니라 콘솔의 읽기 계정(클러스터 캐시 신원)의 것입니다. 클러스터가 Kubeast의 자격 증명을 거절한 경우는 여기에 들지 않고, 두 API 모두 `502`와 `code: cluster_credentials_refused`로 답합니다.
  - 권한은 `resource.cost.read`입니다(Read 역할의 `resource.*.read`에 포함).
  - 스위치는 차트 `features.cost.enabled`입니다(기본 켬, 끄면 404를 돌려주고 메뉴를 숨김).
  - 일반 조회이므로 감사 로그를 남기지 않습니다.
  - 단가는 OpenCost가 정합니다 — 클라우드에서는 가격 API를, kind·온프렘에서는 OpenCost 기본 단가(CPU 0.031611/core-h·RAM 0.004237/GB-h)를 씁니다.
  - OpenCost가 있으면 **최적화 표**는 같은 Namespace 할당에서 단가(비용 ÷ 시간)를 역산해 다음을 덧붙입니다.
    - 행마다 `cost_month_usd`(requests × 730h × 파드 수)와 `saving_month_usd`(추천값과의 차이, 음수면 0)
    - 응답에 `pricing`
  - Kubeast는 OpenCost를 직접 설치하지 않습니다(dev 2번 클러스터 매니페스트는 `deploy/kind/second-cluster.yaml`).
- 스토리지 분석 — PVC 목록(`?usage=true`)에 다음을 붙입니다.
  - Prometheus의 `kubelet_volume_stats_*`에서 얻은 사용률·용량
  - 6시간 추세로 계산한 "n일 뒤 가득 참"
  - `features.prometheus.enabled`가 켜져 있고 Prometheus가 kubelet `/metrics`를 수집해야 합니다.
  - CSI 드라이버가 볼륨 통계를 내지 않으면(hostPath·local-path 등) N/A로 표시합니다.
  - 85%/97% 색 경계와 "4일 내 가득 참"은 kube-prometheus의 `KubePersistentVolumeFillingUp` 규칙과 같습니다.
- Prometheus 소스(클러스터별) — 기본으로는 대상 클러스터 안에서 Prometheus Service를 찾아 API 서버 프록시로 질의합니다.
  - 먼저 모든 Namespace에서 레이블로 찾습니다: `kubeast.io/prometheus=true` → prometheus 차트 서버 → Operator의 `prometheus-operated`. `kubeast.io/prometheus=true`가 붙은 Service는 답하지 않는 동안에도 그것을 읽습니다.
  - 없으면 정해진 Namespace에서 이름에 `prometheus`가 든 9090 Service를 찾습니다.
  - 자동으로 찾지 못하면 Admin → Clusters → 편집의 **클러스터 안 Service**나 차트 `features.prometheus.service`에 직접 적으세요.
    - 형식은 `namespace/service:port`이고, API가 경로 아래 있으면 `…/경로`를 붙입니다.
    - 예: VictoriaMetrics 클러스터는 `monitoring/vmselect-<이름>:8481/select/0/prometheus`
    - API로는 `PATCH`의 `prometheus_service`
  - 적용 순서는 클러스터 주소 → 클러스터 Service → 차트 주소 → 차트 Service → 자동 발견입니다.
  - Service를 찾을 때는 개요 캐시 식별자(`kubeast:cache`, 그룹 `kubeast:viewer`)를 사용합니다. 발견한 결과는 클러스터별로 10분간 기억하고 찾지 못하거나 조회에 실패한 결과는 1분간 기억합니다.
    - `/-/healthy`가 403이어도 "있음"으로 칩니다. 그래서 누가 먼저 열었든 결과가 같습니다.
  - 실제 Prometheus 질의는 로그인한 사용자 신원으로 보냅니다. Read(`kubeast:viewer`) 사용자가 조회하려면 `auth.impersonation.viewerProxyServices`에 대상 Prometheus Service를 지정하세요. 지정하지 않으면 클러스터가 요청을 거부합니다([역할과 권한](features.md#역할과-권한--기본-역할이-무엇을-할-수-있고-클러스터에는-누구로-가나)의 Read 행).
  - Prometheus가 없으면 단일 VictoriaMetrics도 같은 방식으로 찾고, 상태 API가 저장소 종류(`flavor`)를 알려 줍니다.
    - 찾는 기준: VM operator `vmsingle`·`victoria-metrics-single` 차트 레이블, 이름이 `*vmsingle*`·`*victoria-metrics*`인 8428 Service
    - VictoriaMetrics에서 달라지는 점(규칙은 `-vmalert.proxyURL`, 대상은 `up`, 메타데이터는 v1.137+)은 [docs/ko/cluster-requirements.md](cluster-requirements.md) §3 VictoriaMetrics를 보세요.
  - 중앙 저장소(Thanos·Mimir·VictoriaMetrics 등 Prometheus 호환 API)를 사용하면 Admin → Clusters → 편집에서 아래 네 항목을 지정하세요. API로는 `PATCH /api/v1/clusters/{id}`의 `prometheus_url`·`prometheus_auth`·`prometheus_cluster_label`·`prometheus_tenant`에 해당합니다.
    - 주소
    - 인증(bearer/basic, `cluster-prometheus-<id>` Secret에 보관)
    - 클러스터 레이블 값
    - 테넌트: 멀티테넌트를 켠 Grafana Mimir(기본값)의 클러스터별 주소로 요청할 때 `X-Scope-OrgID` 헤더에 테넌트를 지정합니다(테넌트 페더레이션을 켰다면 `|`로 연결한 여러 테넌트). 비워 두면 헤더를 보내지 않습니다. 배포 전체 저장소의 테넌트는 `features.prometheus.tenant`이고, 클러스터별 주소에는 적용되지 않습니다.
  - **인증 정보와 그 주소**: 새 인증 정보를 보낼 때 읽었던 URL을 함께 보냅니다. `PATCH /api/v1/clusters/{id}`는 `prometheus_url_seen`, `log_search_url_seen`, `trace_store_url_seen`이고, `PATCH /api/v1/clusters/{id}/stores/{signal}/{name}`은 `url_seen`입니다. 없었으면 `""`입니다. 저장된 URL이 다르면 아무것도 바꾸지 않고 409와 `"code": "store_address_changed"`로 답합니다. 새 kubeconfig를 함께 보낸 저장은 kubeconfig를 바꾸기 전에 검사합니다. 그 뒤에 거절되면(그 사이 생긴 변경) kubeconfig는 저장된 채로 남고 답에 `"kubeconfig_replaced": "true"`가 있습니다. 클러스터 창과 저장소 창은 profile 저장소까지 모든 저장소에 이렇게 보냅니다. 이 칸이 없는 요청에는 적용하지 않습니다.
  - 레이블 값이 있으면 모든 PromQL의 벡터 셀렉터에 `cluster="<값>"`(이름은 `features.prometheus.clusterLabel`)을 파서로 주입해 그 클러스터 시리즈만 봅니다.
  - Grafana 데이터소스를 거쳐야만 저장소에 접근할 수 있다면 아래 주소와 인증 방식을 지정하세요. 로그 저장소에도 같은 설정을 적용할 수 있습니다([docs/ko/cluster-requirements.md](cluster-requirements.md) §3·§14, dev `scripts/kind-grafana.sh`).
    - 주소: Grafana 데이터소스 프록시(`https://<Grafana>/api/datasources/proxy/uid/<데이터소스 UID>`)
    - 인증: Grafana 서비스 계정 토큰(Viewer, bearer)
  - 노드 값(대시보드의 CPU·메모리·디스크, 노드 드로어 카드·24시간 추세)은 node-exporter 이름을 읽고, 없으면 OpenTelemetry Collector `hostmetrics` 이름(`system_*`, 노드는 `k8s_node_name` 레이블)을 읽습니다.
    - 둘 중 고르는 설정은 없고, 맞춰야 할 것(`system.memory.limit` 켜기 등)은 [docs/ko/cluster-requirements.md](cluster-requirements.md) §3에 있습니다.
  - 차트 값:
    - `features.prometheus.url`·`auth.existingSecret`(키 `authorization`) — 자기 주소가 없는 클러스터가 쓰는 기본값
    - `discover: false` — 클러스터 안 자동 발견 끄기
    - `egressCIDRs` — NetworkPolicy가 켜진 설치에서 443·6443 밖 포트의 저장소로 가는 k8s-service 송신을 여는 목록(`{cidr, port}`)
    - `features.clusterStoreAllowedHosts` — 클러스터별 저장소 주소에 쓸 수 있는 곳을 좁히는 목록([docs/ko/cluster-requirements.md](cluster-requirements.md) §3)
  - `GET /api/v1/cluster/prometheus/status?cluster=<id>`는 다음을 돌려줍니다.
    - `source`(external/proxy/none)·주소·인증 여부·레이블·`configured`(Service를 적었는지)·저장소 종류(`flavor`)·연결 상태
    - 못 찾았으면 이유(`reason`: `not_found`·`discover_off`)
    - 편집 화면에서 연결을 확인하면 응답 값에 따라 현재 화면 언어로 결과를 표시합니다. VictoriaMetrics를 사용하면 결과 끝에 저장소 종류도 표시합니다.

## 컨테이너 안 로그 파일 (Log files)

kubelet은 stdout/stderr만 수집합니다. 앱이 stdout 대신 파일에 로그를 쓰면 `kubectl logs`에서도 Kubeast의 Logs 탭이나 AI 로그 툴에서도 그 로그를 볼 수 없습니다.
`features.logFiles.enabled`(기본 off)를 켜면 Pod 상세의 Logs 탭과 Pod 드로어의 Logs 영역에 **컨테이너 출력 | 로그 파일** 전환이 표시됩니다. 허용된 경로에서 파일을 선택하면 마지막 N줄을 읽거나 새로 추가되는 줄을 실시간으로 볼 수 있습니다.
AI 도구 `logfiles`도 허용된 같은 경로에서 파일 목록과 내용을 읽습니다. 사용자에게 적용되는 권한과 경로 제한, 감사 기록 방식이 동일합니다. AI 도구에서는 다른 로그와 마찬가지로 자격 증명을 가리며 실시간으로 파일을 구독하지는 않습니다.

- 실행 명령: k8s-service는 사용자 신원으로 `pods/exec`를 호출해 `ls`·`tail`만 실행합니다. 인자를 배열로 전달하므로 셸을 거치지 않습니다.
  - 목록: `ls -1p -- <디렉터리>`
  - 읽기: `tail -n N -- <파일>`
  - 실시간: `ls -lindL -- <파일>`(크기·inode) + `tail -c +<오프셋> -- <파일>`
  - `paths`에는 절대 경로를 지정하고 파일 이름에서만 `*`·`?`를 사용할 수 있습니다(예: `/var/log/app/*.log`). 패턴과 일치하는 파일만 읽을 수 있으며 `..`·`.`·연속된 `/`가 포함된 경로는 거부합니다.
  - 패턴이 잘못되어 있으면 k8s-service가 시작되지 않습니다.
- 사용 범위: `namespaces`를 지정하면 허용된 네임스페이스의 파드에서만 사용할 수 있습니다. 다른 네임스페이스에서 요청하면 403을 반환합니다.
  - impersonation을 켜면 차트가 `pods/exec`의 create·get을 허용하는 ClusterRole `kubeast:logfile-reader`를 생성합니다. RoleBinding은 지정한 네임스페이스에만 생성해 Read·Write 그룹(`kubeast:viewer`·`kubeast:operator`)에 연결합니다.
    - Admin 그룹은 이미 cluster-admin이고, Write 그룹은 기본 `edit` 권한으로 원래 exec할 수 있습니다.
  - 다른 등록 클러스터에도 같은 렌더링 결과를 적용하세요: `scripts/render-target-rbac.sh -f <values> -f <그 클러스터 values> | kubectl --context <클러스터> apply -f -`(설치 values에 `features.logFiles.bindings: false`가 있어도 RoleBinding을 렌더합니다).
- 권한·감사: 권한은 `resource.pod.logfile`(Read·Write에 포함, 클러스터별)입니다.
  - 파일 내용을 읽거나 실시간 연결을 열 때마다 `k8s.pod.logfile.read`를 기록합니다. 민감 조회이므로 기록할 수 없으면 503을 반환합니다. `after`에는 컨테이너·경로·줄 수·follow를 기록합니다.
  - 파일 목록은 이름만 보여 주므로 기록하지 않습니다.
  - 권한이 있어도 허용 경로·네임스페이스를 벗어나거나 실행에 실패하면 시도를 failure로 기록합니다.
- 안 되는 경우:
  - `tail`·`ls`가 없는 이미지(distroless)는 422 "이 컨테이너에선 볼 수 없음"
  - 컨테이너 사용자가 읽을 수 없는 파일은 422
  - 없는 파일은 404
  - 파일 내용은 마스킹하지 않으며 화면에도 그렇게 안내합니다 — 로그에 비밀값이 찍힌다면 앱 쪽에서 막아야 합니다.
- 실시간 보기: 2초마다 파일에 추가된 내용을 읽습니다. `tail -F`를 장시간 실행하지 않습니다.
  - 컨테이너 런타임에서는 exec 클라이언트가 연결을 끊어도 시작한 프로세스가 계속 실행됩니다. 실제로 이 방식으로는 탭을 닫을 때마다 앱 컨테이너에 `tail` 프로세스가 하나씩 남았습니다.
  - 2초마다 `tail -c +<오프셋>`으로 마지막으로 읽은 바이트 다음부터 조회합니다. 시작 위치로 바로 이동하므로 파일 크기와 관계없습니다. 주기적으로 `ls -lindL`로 크기와 inode를 확인해 파일 잘림·교체(로그 회전)를 감지합니다. 각 명령은 실행 직후 종료합니다.
  - 20초마다 SSE 주석을 보내 프록시가 유휴 연결을 끊지 않게 합니다(nginx 60초).
  - 업그레이드로 서버가 재시작하거나 네트워크 연결이 끊기면 브라우저가 다시 연결하면서 마지막으로 받은 줄의 위치(`Last-Event-ID` = `<inode>:<오프셋>`)를 보냅니다. 스트림은 다음 줄부터 재개합니다. 연결이 끊긴 사이에 파일이 교체되거나 잘렸으면 알림을 표시하고 현재 파일의 마지막 줄들을 보여 줍니다.
  - 재연결마다 감사 기록을 하나씩 남깁니다. 읽기를 재개한 위치는 `after.resume_from`에서 확인할 수 있습니다.
  - 한 번에 읽는 줄은 `maxLines`(기본 2000)까지입니다.

```yaml
features:
  logFiles:
    enabled: true
    paths: [/var/log/app/*.log, /srv/app/log/production.log]
    namespaces: [apps]       # 비우면 모든 네임스페이스(그때는 RoleBinding을 만들지 않으므로 Read 그룹은 클러스터가 거부)
    maxLines: 2000
```

## 로그 검색 (Loki)

`pods/log`로는 실행 중인 파드의 현재 로그만 조회할 수 있습니다.
`features.logSearch.enabled`(기본 off)를 켜면 로그 저장소(Loki)에서 텍스트와 기간으로 검색할 수 있습니다. 검색 범위에는 재시작하거나 삭제한 파드의 로그도 포함됩니다.
Loki와 수집기는 따로 설치합니다([docs/ko/cluster-requirements.md §14](cluster-requirements.md#14-로그-저장소-로그-검색)).

- 화면:
  - Pod 드로어의 Logs 영역과 Cluster View의 Logs 탭에서 출처를 "검색(기록)"으로 바꾸면 선택한 파드·컨테이너의 기록을 조회할 수 있습니다.
  - Deployment·StatefulSet·DaemonSet·ReplicaSet·Job·CronJob 드로어에서는 "로그 검색"을 펼칠 때만 소속 파드의 로그를 검색합니다.
  - 텍스트·기간(15분~최대)·정규식(`.*`)·대소문자 구분(`Aa`)으로 찾고, 일치 부분을 강조하며, "더 이전"으로 이전 줄을 더 불러옵니다.
  - 검색은 열 때 한 번과 검색 버튼을 누를 때만 실행합니다(검색마다 감사).
  - 그 클러스터에 설정이 없거나 `resource.pod.read`가 없으면 보이지 않습니다.
- API: `GET /api/v1/namespaces/{ns}/logsearch`(한 Namespace) · `GET /api/v1/cluster/logsearch`(전체).
  - 조건:
    - `q`(256자까지) · `match=contains|regex` · `ignore_case`
    - `pod` 또는 `workload_kind`+`workload_name`(Deployment·StatefulSet·DaemonSet·ReplicaSet·Job·CronJob → 그 컨트롤러가 만드는 파드 이름)
    - `container`
    - `since` 또는 `start`·`end`(RFC 3339)
    - `limit` · `direction`
  - 응답은 최신 줄부터 돌려줍니다(`ts`·`namespace`·`pod`·`container`·`line`). `truncated`이면 `oldest`를 `end`로 넣어 다시 요청하세요.
- 쿼리 구성: 서버가 LogQL을 구성합니다. 사용자가 입력한 값은 모두 따옴표로 감싼 문자열로 처리합니다.
  - 클러스터 라벨 매처(`clusters`의 값)가 항상 붙으므로 여러 클러스터가 Loki 하나를 함께 써도 섞이지 않습니다.
- 권한: 대상 클러스터의 `resource.pod.read`가 필요합니다. 클러스터 RBAC에서 사용자 신원의 `get pods/log` 요청도 허용해야 검색할 수 있습니다.
  - 대상 클러스터에서 권한이 Namespace 범위로 제한된 사용자는 검색할 Namespace를 선택해야 합니다. 클러스터 전체를 검색하면 403을 반환합니다.
  - 여러 네임스페이스를 함께 조회하는 사용자가 대상 클러스터의 `resource.node.shell` 권한을 갖고 있지 않으면 노드 셸 네임스페이스(`nodeShell.namespace`)를 제외합니다. 노드 셸 파드의 로그에는 터미널 출력 전체가 들어가며 저장소에 이미 수집됐을 수 있습니다. 검색·LogQL·레이블·패턴 조회 모두 같은 제한을 받습니다. LogQL 응답의 질의에는 제외 조건을 적용한 매처가 표시됩니다. 검색에서는 응답의 `hiddenNamespace`와 감사 로그의 `hidden_namespace`에서 제외 여부를 확인할 수 있습니다. 수집기에서도 노드 셸 네임스페이스를 제외하는 편이 좋습니다.
- 한도:
  - 기간: 기본 1시간, 최대 `maxRange`(24h)
  - 줄: `maxLines`(1,000)
  - 질의: `timeout`(15s, 넘으면 504)
  - 사용자별 분당: `perUserPerMinute`(20, k8s-service 레플리카마다)
- 감사: 검색은 민감 조회입니다. 요청마다 `k8s.pod.logs.search`를 기록하며 기록할 수 없으면 503을 반환합니다.
  - `after`에는 조건·기간·줄 수·처리 바이트가 들어가고, 줄 본문은 남기지 않습니다.
  - 클러스터가 요청을 거부한 경우(403), 한도를 초과한 경우(429), 저장소 오류(502·504)도 실패로 기록합니다.
- 클러스터별 Loki: 클러스터마다 로그 저장소가 다르면 Admin → Clusters → 편집의 "로그 검색"에서 해당 저장소의 연결 정보를 지정하세요.
  - 주소
  - 인증(Bearer/Basic, 값은 `cluster-logsearch-<id>` Secret)
  - 테넌트(`X-Scope-OrgID`)
  - 저장소에서 클러스터를 식별하는 레이블 값. 비워 두면 "그 저장소엔 이 클러스터뿐"으로 취급합니다.
  - 클러스터별 저장소를 지정하면 `url` 대신 지정한 저장소에 질의합니다.
  - 모든 클러스터에 개별 저장소를 지정했다면 `url`·`clusters`를 모두 비워 두어도 됩니다.
  - 레이블 **이름**과 한도는 배포 전체 값을 그대로 씁니다. "연결 확인"(`GET /api/v1/cluster/logsearch/status`)은 어느 저장소를 쓰는지, 그 저장소가 인증·테넌트까지 맞춰 응답하는지 보여 줍니다.
  - `networkPolicy`가 켜져 있으면 그 저장소의 호스트·포트도 `egressCIDRs`에 추가하세요.
- LogQL 직접 입력: `features.logSearch.logql: true`(기본 off)를 지정하면 로그 검색 권한이 있는 모든 사용자에게 검색창 옆 "LogQL" 토글이 표시됩니다. 조회 범위가 구조화 검색과 같으므로 추가 권한은 필요하지 않습니다.
  - 서버는 질의를 파싱하지 않고 Loki 렉서와 같은 규칙으로 문자열·주석을 건너뛴 뒤 **모든 스트림 선택자에 그 클러스터(+Namespace) 매처를 더해** 보냅니다.
    - 사용자가 `k8s_cluster_name="다른값"`을 써도 AND로 묶이므로 그 클러스터 밖은 빈 결과가 됩니다.
    - 전체 Namespace를 읽을 때는 구조화 검색처럼 Namespace 매처가 `k8s_namespace_name=~".+"`이므로, Namespace 레이블이 없는 스트림(같은 Loki에 모은 노드 로그·제어부 로그 같은 것)은 읽지 않습니다.
    - 길이가 4 KB 이하인 로그 쿼리만 허용합니다. 메트릭 쿼리는 400을 반환합니다. 선택자가 없거나 리터럴·주석·선택자를 닫지 않은 경우에도 400을 반환합니다.
    - 응답의 `effectiveQuery`와 화면에는 실제 전송한 질의가 표시됩니다. 감사 로그 `k8s.pod.logs.logql`에는 입력한 질의·전송한 질의·줄 수를 기록합니다.
  - API `GET /api/v1/namespaces/{ns}/logsearch/query?q=…` · `GET /api/v1/cluster/logsearch/query?q=…`(전체 NS, 범위 부여가 없을 때만).
  - Pod 읽기 권한과 사용자 신원의 `get pods/log` 권한, 분당 한도, 감사 준비 상태는 구조화 검색과 같은 방식으로 확인합니다.
  - 예전 권한 `admin.logsearch.query`는 없어졌습니다(DB 마이그레이션 00019가 역할에서 지움).
- AI의 LogQL(`logs_query`·`logs_labels`·`logs_patterns`): 클러스터에서 로그 검색을 켰고 사용자가 구조화 검색을 실행할 수 있으면 AI도 이 도구를 사용할 수 있습니다. 화면의 `logql` 스위치는 이 권한에 영향을 주지 않습니다.
  - 모든 선택자에 동일한 주입기가 클러스터(+Namespace) 매처를 추가합니다. 읽을 수 있는 범위는 구조화 검색과 같고, 세기·묶기·`| json` 같은 연산을 질의에 쓸 수 있습니다.
  - 메트릭 쿼리(`count_over_time`·`rate`·`topk`)는 시리즈를 반환합니다. 응답 아래에는 같은 시리즈를 그래프로도 표시합니다(`chart=true`).
  - API `GET /api/v1/[cluster/namespaces/{ns}/]logsearch/logql?q=&step=` · `…/logsearch/labels[?label=]` · `…/logsearch/patterns?q=<선택자>` · `…/logsearch/estimate?q=` (로그 저장소 인덱스가 어림한 질의 크기: bytes, streams, chunks, entries. 줄은 읽지 않고 감사 행도 남기지 않는다)
    - Pod 읽기 권한과 `get pods/log` 권한, 분당 한도도 똑같이 확인합니다.
    - 감사 액션은 `k8s.pod.logs.logql`이며 `kind`를 기록합니다. 레이블 목록 조회는 기록하지 않습니다.
  - 조회량 한도(`features.logSearch.queryMaxBytes`, 기본 0 = 끔): 바이트 단위 한도를 지정하면 `logs_query`가 Loki의 `index/stats`에 먼저 질의합니다. 선택자별로 지정한 범위에서 읽을 스트림의 크기를 추정합니다(mcp-grafana lokiguard 방식).
    - 예상 크기가 한도를 넘으면 로그를 읽지 않고 400을 반환합니다. 응답에는 크기와 범위를 좁히는 방법(짧은 범위·라벨 매처 추가)을 담습니다. 감사 로그에는 `estimated_bytes`와 함께 failure를 기록합니다.
    - 예상 크기가 한도 이내이면 응답에 `estimatedBytes`를 포함합니다. 한도를 설정했지만 저장소가 `index/stats`를 제공하지 않으면 404를 반환합니다.
    - 한도를 끄면 색인을 조회하지 않습니다. 응답과 감사 기록은 기존 방식과 같습니다.
  - 패턴 조회를 사용하려면 Loki에서 `pattern_ingester.enabled: true`를 설정하세요. 설정이 없으면 AI는 "패턴 없음"을 받고 `logs_query`로 집계합니다. Loki는 조회 기간에 30줄 이상 나타난 패턴만 반환합니다. 이 기준은 3.7의 고정값입니다.

```yaml
features:
  logSearch:
    enabled: true
    url: https://loki.example.com
    auth:
      existingSecret: loki-auth        # 키 authorization = "Bearer …" 또는 "Basic …"
    tenant: ""                         # X-Scope-OrgID (멀티 테넌트 Loki)
    clusters:                          # Kubeast 클러스터 ID: k8s_cluster_name 값
      prod-1: prod-1
      alpha: eks-alpha
```

개발용(kind): `scripts/kind-logsearch.sh up` — 2번 클러스터에 Loki 하나, 두 클러스터에 OpenTelemetry Collector를 두고 Kubeast 값까지 설정합니다(`down`으로 되돌림).

### VictoriaLogs (alpha)

`features.logSearch.backend: victorialogs`(v1.55.0 이상, [cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha))일 때:

- 검색이 비어 나오고 상태에 `missing_fields`가 있음: 클러스터나 네임스페이스 칸이 VictoriaLogs에서 스트림 칸이 아니어서 범위 거름이 아무것도 맞추지 못합니다. 수집기가 그 칸을 스트림 칸으로 보내게 고친 뒤(OTLP 리소스 속성, `/insert/jsonline`이면 `_stream_fields`) 다시 검색합니다. 이미 들어간 줄은 쓰일 때의 스트림을 그대로 가집니다.
- `log_search_tenant: VictoriaLogs takes AccountID or AccountID:ProjectID`: 테넌트는 숫자(4294967295까지)만이고 `12`나 `12:34` 꼴입니다. 설치가 VictoriaLogs를 읽는 동안 Loki의 테넌트 이름은 거절됩니다. 비우면 `0:0`을 읽습니다.
- 검색이나 이상 신호 확인이 `timeout`으로 끝남: VictoriaLogs가 시간 상한에서 읽기를 멈춘 것입니다. 범위나 거름을 좁힙니다. 이상 신호 확인은 못 돌았다고 말하고 신호를 내지 않습니다.
- Service 저장소와 테넌트: Service로 적은 클러스터 로그 저장소는 그 클러스터 API 서버를 거쳐 읽습니다. 테넌트를 넣고 그 테넌트의 줄만 오는지 확인합니다. API 서버 프록시가 테넌트 머리글을 넘기지 않으면 주소(URL)로 적습니다.
- 클러스터 하나만 다른 종류: 클러스터의 주소나 Service는 설치가 어느 종류를 읽든 `victorialogs+` 또는 `loki+`로 시작할 수 있습니다([cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha)). 앞머리 없는 값은 설치의 종류입니다.
  - 종류를 바꾼 뒤 저장한 테넌트가 거절됨: 테넌트는 저장 뒤 그 클러스터 저장소의 종류로 검사합니다. `victorialogs+`면 `AccountID[:ProjectID]`, `loki+`면 테넌트 이름으로 하거나 비우되, 앞머리를 바꾸는 같은 저장에서 함께 바꿉니다.
  - 검색이 다른 저장소의 오류와 함께 400: 질의가 다른 종류의 언어입니다. 예를 들어 저장소가 VictoriaLogs인 클러스터에 LogQL을 썼습니다. 그 클러스터의 질의 칸이 말하는 언어로 쓰거나 클러스터의 종류를 바꿉니다. 바꾼 뒤 화면과 AI가 따라오기까지 1분 안팎은 저장소가 옛 언어를 거절합니다.
  - 한 종류에서만 줄이 비어 보임: 다른 종류 클러스터의 레이블 이름은 `features.logSearch.labels`가 아니라 VictoriaLogs면 점 든 OpenTelemetry 이름, Loki면 밑줄 이름입니다. 수집기가 다른 이름을 보내면 그 종류가 설치 종류일 때만 이름으로 읽힙니다.
  - 두 클러스터가 같은 주소에 앞머리를 다르게 적음: 저장소는 자기가 읽는 언어로 답하므로 둘 중 하나가 400을 받습니다. 둘에 같은 앞머리를 적습니다.

## 트레이스 링크

`features.tracing.enabled`를 켜면 Jaeger, Tempo, APM 같은 트레이스 저장소로 가는 링크를 만듭니다. 기본값은 off이며 Kubeast에 트레이스를 저장하지는 않습니다.
AI가 트레이스를 직접 읽는 기능은 `features.traceStore`입니다([트레이스 읽기](ai-alerts.md#트레이스-읽기-ai-tempo)).

- 로그 줄 → 트레이스: 로그 검색 결과에서 trace ID가 있는 줄 끝에 "트레이스" 링크가 붙습니다(`traceUrl`).
  - `traceIdLabels`에 지정된 줄 라벨에서 trace ID를 먼저 찾습니다(기본 `trace_id` 등). Loki는 OTLP 로그의 trace ID를 구조화 메타데이터 `trace_id`로 로그 줄과 함께 반환합니다.
  - 없으면 줄 텍스트에서 찾습니다(`traceIdPattern`, 기본 `trace_id=…`·`traceID=…`·`"traceId":"…"`).
  - 16진수 16자·32자인 ID만 씁니다.
- Pod → 그 서비스의 트레이스: Pod 드로어 머리글에 "트레이스" 링크가 붙습니다(`searchUrl`).
  - `{{service}}`는 OpenTelemetry 순서로 정합니다: 주석 `resource.opentelemetry.io/service.name` → `app.kubernetes.io/instance` → `app.kubernetes.io/name` → 소유 워크로드 → Pod 이름.
- 템플릿: `{{traceId}}` `{{cluster}}`(Kubeast 클러스터 ID) `{{namespace}}` `{{pod}}` `{{container}}` `{{service}}`
  - 템플릿에 넣는 값은 URL 인코딩합니다. 채울 수 없는 항목이 있으면 링크를 생성하지 않습니다.
  - 두 URL 모두 `http(s)://`로 시작해야 링크로 표시됩니다.
  - 브라우저가 새 탭(`noopener noreferrer`)에서 링크를 엽니다. 이 동작은 서버를 거치지 않아 감사 로그에 남지 않습니다. 로그 검색 요청 자체는 `k8s.pod.logs.search`로 기록합니다.

```yaml
features:
  tracing:
    enabled: true
    traceUrl: https://jaeger.example.com/trace/{{traceId}}
    searchUrl: https://jaeger.example.com/search?service={{service}}
```

개발용(kind): `scripts/kind-logsearch.sh up` 다음에 `scripts/kind-tracing.sh up`을 실행하면 2번 클러스터에 Jaeger 2.22가 뜹니다.
링크는 `kubectl port-forward -n tracing svc/jaeger 16686`(kubeast-b)을 실행한 뒤 `localhost:16686`에서 열립니다.

## 터미널과 실시간 로그를 따로 맡는 서버

`streams.enabled: true`이면 두 번째 Deployment `k8s-service-stream`이 k8s-service와 같은 이미지를 다른 역할(`SERVER_ROLE=stream`)로 돌립니다. Loki와 Mimir가 바이너리 하나를 `-target`으로 실행하는 것과 같은 방식입니다.
이 서버가 Pod exec, 노드 셸, 실시간 로그(컨테이너 출력, 로그 파일)를 맡고, k8s-service(`SERVER_ROLE=api`)가 실시간 목록을 포함한 나머지를 맡습니다.
게이트웨이는 `files/nginx.conf`의 스트림 location 넷을 새 Service로 보내므로, 한쪽을 배포해도 다른 쪽 연결이 끊기지 않고 터미널이 많이 열려도 목록이 느려지지 않습니다.
기본 설정에서는 k8s-service가 전부 맡습니다. 교체할 때는 `podShutdown.preStopSeconds`(5초)만큼 preStop 단계에서 기다린 뒤 아래와 같이 터미널을 차례로 닫습니다. `terminationGracePeriodSeconds`는 `podShutdown.preStopSeconds + drainSeconds + 35`(드레인 닫기 대기 5초, 노드 드레인 표시, 서버 종료와 녹화기 25초, 여유 5초 — 기본 100초)이고, 열린 터미널이 없으면 기다리지 않습니다.

```yaml
streams:
  enabled: true
  drainSeconds: 60     # 열린 터미널이 스스로 끝나기를 기다리는 시간
  preStopSeconds: 10   # 드레인 전에 Service 엔드포인트에서 빠지는 시간
resources:
  k8sServiceStream:
    requests: { cpu: 100m, memory: 128Mi }
    limits: { memory: 512Mi }
```

- k8s-service-stream 교체: 배포하거나 노드를 비울 때 새 파드가 먼저 준비됩니다(`maxSurge: 1`, `maxUnavailable: 0`). 기존 파드는 `preStopSeconds`만큼 기다린 뒤 SIGTERM을 받으면 다음 순서로 종료합니다.
  - `/readyz`에 503을 반환하고 실시간 로그 스트림을 즉시 종료합니다. 브라우저는 다시 연결해 마지막으로 받은 줄 다음부터 읽습니다.
  - 터미널마다 종료 예정 시간을 표시합니다. `drainSeconds`가 지나도 열려 있으면 이유를 알리고 닫은 뒤(close code 1001, `server_shutdown`) 다시 연결 버튼을 표시합니다.
  - `terminationGracePeriodSeconds`는 `preStopSeconds + drainSeconds + 35`(기본 105초)입니다. k8s-service(api)는 `podShutdown.preStopSeconds`만큼 대기하고 종료 유예는 이 값 + 30입니다.
- 실행 신원: 두 Deployment가 같은 `k8s-service` 서비스 계정으로 실행되므로 IRSA 역할과 녹화 저장소 자격 증명(`sessionRecording.secret`)도 공유합니다. stream 서버는 녹화를 쓰고 k8s-service는 녹화를 읽습니다. 스풀 볼륨은 stream 서버에만 마운트합니다.
- 파일 저장소 제한: `sessionRecording.storage: file`을 사용할 때는 `streams.replicas`를 1보다 크게 설정할 수 없습니다. 파드 둘이 볼륨 하나를 함께 마운트할 수 없기 때문입니다. streams 활성화 여부와 관계없이 k8s-service가 2대 이상이어도 `file`을 사용할 수 없습니다. `replicas.k8sService`가 1보다 크거나 `autoscaling.k8sService`의 `maxReplicas`가 1보다 큰 경우입니다.
- k8s-service 1대의 파일 저장소: 배포할 때 `sessionRecording.fileVolume`을 붙인 새 파드가 뜬 뒤에 옛 파드가 멈추므로(`maxSurge: 1`, `maxUnavailable: 0`), 그동안은 파드 둘이 같은 볼륨을 붙입니다. ReadWriteOnce 볼륨은 한 번에 한 노드에만 붙습니다. 노드가 여럿이면 ReadWriteMany 볼륨을 주거나 `s3`나 `database`를 쓰세요.
- NetworkPolicy: `k8s-service-stream`은 게이트웨이에서만 연결을 받고, 데이터베이스·Redis·auth-service·클러스터 API 서버·`sessionRecording.egress`로만 나갑니다.
- 게이트웨이 앞단: 파드 IP로 요청을 보내는 로드 밸런서가 종료 중인 파드에 새 요청을 보내지 않을 때까지 게이트웨이 파드는 preStop 단계에서 기다려야 합니다. 대기 시간은 `gateway.preStopSeconds`로 정하고, 값이 없으면 `podShutdown.preStopSeconds`를 씁니다. 파드 IP로 보내는 AWS ALB 뒤에서는 차트가 게이트웨이 대기 시간을 25초, 대상 그룹 등록 해제 지연을 20초로 설정합니다. 0.7.8의 5초와 로드 밸런서 기본 등록 해제 지연 300초를 썼을 때는 게이트웨이 파드를 바꾼 18번 중 3번에서 요청이 실패했습니다. 파드 준비 게이트를 켜고 12번 더 바꿨을 때는 실패가 없었습니다(docs/ko/high-availability.md 참고). 콘솔로 가는 Envoy Gateway 라우트에서는 요청 타임아웃(기본 15초)으로 스트림이 끊기지 않게 설정하세요.
- 지표: 스트림 서버마다(k8s-service-stream, `streams.enabled`가 꺼져 있으면 k8s-service) `kubeast_terminals_open`, `kubeast_followed_logs_open`.

## 공유 실시간 목록: 서버가 도는 중 끄기

클러스터의 Nodes 화면에서 사용자들이 노드 watch 하나를 공유하려면 `features.sharedWatch.enabled`와 `nodes`를 켜세요(alpha, 기본 꺼짐). 다른 실시간 목록의 공유 범위는 다음 설정으로 정합니다.

- `clusterScoped`를 함께 켜면 Namespace, PersistentVolume, StorageClass, ClusterRole 등 클러스터 범위 리소스는 종류별로 watch 하나를 공유합니다.
- `namespaced`까지 켜면 Deployment, Pod, ConfigMap 등은 같은 네임스페이스 안에서 종류별로 watch를 공유합니다. 모든 네임스페이스를 한 목록으로 볼 때는 클러스터 전체에서 종류별로 watch 하나를 공유합니다.

서버를 재시작하면 모든 소켓이 한꺼번에 다시 연결됩니다. 재시작 없이 공유를 끄려면 전역 관리자 신원으로 다음 요청을 보내세요.

```bash
curl -X PUT "https://<kubeast>/api/v1/sharedwatch/off" -H "Authorization: Bearer <전역 관리자의 토큰>" -H "Content-Type: application/json" \
  -d '{"off": {"all": true}, "reason": "무엇이 잘못됐고 어디서 다루는지"}'
```

- `off`는 차트에서 켠 공유 범위를 좁히는 설정입니다. `{"off": {}}`를 보내면 차트의 설정으로 복원합니다. 비활성화할 범위에 따라 다음 항목을 지정할 수 있습니다.
  - `all`: 모든 공유 목록
  - `groups`: `nodes`, `clusterScoped`, `namespaced` 그룹
  - `kinds`: `clusterScoped` · `namespaced` 그룹의 리소스 이름. `features.sharedWatch.excludeKinds`와 같은 이름을 사용합니다(예: `storageclasses`, `pods`). 종류를 끄면 모든 네임스페이스에 적용됩니다.
  - `clusters`: 등록한 클러스터의 ID
  - `listReads`: `true`면 목록 읽기 공유(`features.sharedWatch.listReads`)만 끕니다. 다음 조회부터 목록 화면은 사용자 신원으로 읽습니다. watch 공유는 그대로 유지합니다. 위 항목에서 공유를 끈 종류나 클러스터는 목록 조회도 공유하지 않습니다.
  - `firstRows`: `true`면 첫 행(`features.sharedWatch.firstRows`)만 끕니다. 다음 조회부터 목록의 다음 차례는 `ROWS_NONE`을 받고 화면이 목록을 직접 읽습니다. 목록 조회와 watch 공유는 그대로 유지합니다. 종류의 목록 조회를 끄는 항목은 그 종류의 첫 행도 함께 끕니다.
  - `checkFirstRows`: `true`면 `features.sharedWatch.firstRowsCheck`의 대조 모드를 켭니다. 첫 행을 덜 보내기만 합니다.
- `reason`은 필수입니다. 설정을 변경할 때마다 이전 비활성화 목록을 `k8s.livelist.share_switch`에 기록합니다. 개별 감시로 전환한 목록은 각각 `k8s.livelist.share_handover`에 기록합니다.
- API 역할의 k8s-service는 각각 약 6초 안에 비활성화 목록을 읽습니다. Redis 알림을 받으면 즉시 읽습니다. 공유를 끄면 공유 watch를 쓰던 목록은 사용자가 마지막으로 받은 이벤트부터 사용자 신원의 watch로 이어집니다. 화면은 그대로 유지되며 다시 읽을 시점이 된 목록만 갱신합니다. 공유를 다시 켜면 다음에 목록을 열 때 공유 watch에 연결합니다.
- 확인: 모든 파드의 `kubeast_ws_shared_switch_version` 값이 같고 `kubeast_ws_shared_subscribers`가 0인지 확인하세요.
- 차트에서 공유를 끄면 이 경로는 404입니다.

## 여러 클러스터가 읽는 지표·로그 저장소

같은 주소(와 테넌트)의 지표·로그 저장소를 클러스터 둘 이상이 읽으면, 그 저장소에서 자기 시리즈를 구분하는 값(클러스터 라벨 값)을 가진 클러스터만 읽습니다. 값은 Admin → Clusters → Edit이나 저장소의 `cluster_value`에 넣습니다. 값이 없는 클러스터는 읽을 때마다 409를 받고 Check의 Prometheus·로그 저장소 줄이 빨갛게 되며, 값을 넣으면 바로 다시 읽힙니다. 설치 전체 주소(`features.prometheus.url`, `features.logSearch.url`)도 읽는 쪽으로 셉니다. 지표 주소로 되돌아가 읽는 클러스터가 있고, 로그 저장소가 나열한 클러스터(`features.logSearch.clusters`)는 자기 로그 저장소가 따로 있어도 그 저장소를 읽기 때문입니다(그 저장소에 데이터가 있고 소스로 고를 수 있습니다). VictoriaLogs 테넌트는 `1`, `01`, `1:0`처럼 달리 적어도 같은 테넌트이고, 테넌트를 비워 둔 것도 `0`, `0:0`과 같습니다. 같은 주소의 로그 저장소를 서로 다른 종류로 적은 경우(`loki+` 열과 VictoriaLogs 설치)에는 어느 한쪽 종류가 두 테넌트를 같게 읽으면 같은 저장소로 세므로, 테넌트가 없는 것은 `0:0`과 같은 저장소입니다. 한 host로 Loki와 VictoriaLogs 읽기를 받아 경로로 나누는 게이트웨이도 테넌트가 어느 한쪽 종류의 규칙으로 같으면 한 저장소로 세므로, 그런 구성은 클러스터마다 값이 필요합니다. 주소는 scheme·host를 소문자로 맞추고 기본 포트·끝의 점·끝의 `/`를 없앤 뒤 비교하며, `localhost`·`127.0.0.1`·`::1`은 같은 호스트로 봅니다. Mimir 테넌트 연합(`a|b`)은 이름이 겹치는 테넌트의 저장소와 같은 저장소입니다. 쿠버네티스 Service 이름을 `svc`, `svc.ns`, `svc.ns.svc`, `svc.ns.svc.cluster.local`로 쓴 것은 같은 주소입니다(`svc`만 쓰면 Kubeast 자신의 네임스페이스로 봅니다). Kubeast는 이름을 해석하지 않으므로 같은 저장소를 가리키는 IP나 다른 DNS 이름은 문자열로 막을 수 없어 서로 다른 저장소로 세니, 거기서도 클러스터마다 값을 넣으세요. 클러스터가 값 없이 읽는 주소에 둘째 클러스터를 저장하면 400이고 그 클러스터 이름을 알려 줍니다. 그 클러스터에 값을 먼저 넣으세요. 설치에 클러스터 라벨 이름이 없는 종류의 로그 저장소는, 클러스터가 그 종류의 자기 클러스터 라벨 이름(`label_names.logs.cluster`)을 가질 때까지 값이 클러스터를 구분하지 못합니다. 설치의 namespace·pod·container 라벨과 같은 이름은 읽을 때 무시됩니다. 400은 값이 없는지 라벨 이름이 없는지를 구분해 알려 줍니다. 새 클러스터를 등록하거나 클러스터가 자기 주소를 비워 설치 주소로 되돌아가는 것은 등록에 저장소 칸이 없어 저장 때 막지 않습니다. 그때는 설치 주소를 혼자 읽던 클러스터가 다음 읽기부터 409를 받으니, 클러스터마다 값을 넣으세요.

업그레이드 때: 라벨이 아니라 자격 증명으로 클러스터가 갈리는 저장소(vmauth, Grafana Cloud처럼 주소는 하나이고 클러스터마다 토큰이 다른 경우)도 주소와 테넌트가 같으므로 값 없는 클러스터는 모두 거절됩니다. 그런 클러스터마다 클러스터 라벨 값을 넣으세요. 시리즈에 클러스터 라벨이 없는 저장소는 이렇게 나눠 쓸 수 없으니 클러스터마다 자기 주소를 쓰세요.

## 느린 요청이 기다린 곳 (게이트웨이 접근 로그)

`gateway.accessLog.upstreamTimes`(기본 꺼짐)를 켜면 게이트웨이에서 걸린 시간과 뒤쪽 서비스에서 걸린 시간을 구분할 수 있습니다. 각 접근 로그에 전체 요청 시간, 서비스 연결 시간, 헤더 수신 시간, 응답 시간, 서비스 주소, 클라이언트 포트를 기록합니다. 2026-11-17 노트북 kind 클러스터에서 100명으로 측정했을 때 이 여섯 필드를 추가한 로그는 한 줄당 평균 49바이트(최대 53) 늘었습니다. 평균 길이는 163바이트에서 212바이트로 약 30 % 증가했습니다.

## 신뢰할 CA 추가 (사설 CA·TLS 가로채는 프록시)

Kubeast 서비스가 Loki, 외부 Prometheus, OIDC 발급자, Google API, 감사 싱크, LLM 엔드포인트에 TLS로 연결할 때는 이미지에 들어 있는 공인 CA만 신뢰합니다.
AWS Private CA, 사내 루트, 자체 서명 등 사설 CA로 서명한 엔드포인트를 쓰거나 TLS를 가로채는 사내 프록시 뒤에 있다면 `customCAs`에 해당 CA를 적으세요. 기존 공인 CA에 이 CA를 추가합니다.

```yaml
customCAs:
  - secret: corp-root-ca      # 키마다 PEM 인증서(여러 장 가능), 키 이름은 항목끼리 겹치지 않게
  - configMap: proxy-ca
```

- 어디에: 밖으로 TLS를 여는 서비스 6개(auth·k8s·session·tool-server·model-config-controller·ai-service)에 `/etc/kubeast/ca`로 마운트합니다.
  - Go 서비스는 `SSL_CERT_DIR`을 씁니다(기본 번들 파일도 그대로 읽힘).
  - ai-service는 `CUSTOM_CA_DIR`을 읽습니다. httpx는 `SSL_CERT_*`를 지정하면 자체 번들을 교체하므로 ai-service가 certifi의 기존 번들에 CA를 추가합니다.
  - Admin → AI Models에서 지정한 CA는 해당 모델에만 추가로 적용합니다. 모델 연결을 시험하거나 모델 목록을 조회할 때도 같은 CA로 인증서를 검증합니다.
- 언제 읽나: 서비스가 시작할 때 읽습니다. CA를 바꿨다면 서비스를 재시작하세요.
  - 지정한 Secret이나 ConfigMap이 없으면 새 파드는 볼륨을 마운트할 때까지 시작하지 못합니다. 이때는 기존 파드가 계속 요청을 처리합니다.
- 인증서 조건: CA 인증서는 CA 속성(`basicConstraints CA:TRUE`, `keyUsage keyCertSign`)을, 서버 인증서는 키 식별자 확장을 갖춰야 합니다.
  - Python 3.13+는 엄격하게 검증하므로(`VERIFY_X509_STRICT`) 이 조건을 갖추지 않은 직접 만든 인증서는 ai-service에서만 거부됩니다.
- docker-compose: 이 설정은 차트에서만 적용합니다. compose 설치에서 사설 CA가 필요한 대상은 대부분 LLM 엔드포인트입니다. 모델별 AI 설정의 "CA 인증서 (PEM)" 항목에 인증서를 입력하세요.

개발용(kind): `scripts/kind-private-ca.sh up` — 일회용 CA로 서명한 HTTPS 앞단을 2번 클러스터에 두고(로그 검색 Loki 경로와 고정 모델 목록) Kubeast가 그 CA를 신뢰하게 합니다.
`scripts/kind-logsearch.sh up` 다음에 실행하고, `down`으로 되돌립니다.
