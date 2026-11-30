[English](../cluster-requirements.md) | **한국어**

# 클러스터 준비물 — Kubeast가 만들지 않는 것

Kubeast는 등록한 클러스터에 아무것도 설치하지 않습니다. 예외는 노드 셸 파드 하나뿐입니다(§9).
기능마다 클러스터에 미리 갖춰 둬야 하는 것이 있고, 없으면 그 기능은 "없음"·"설치 안 됨"·"권한 없음"으로 표시되거나 영역 자체가 숨겨집니다.

이 문서는 기능마다 다음을 정리합니다.

- 무엇이 있어야 하는지
- Kubeast가 그것을 어떻게 찾는지
- 없으면 어떻게 보이는지
- 어떻게 확인하는지
- 예시

예시 파일은 [`deploy/examples/target-cluster/`](../../deploy/examples/target-cluster/)에 있습니다.

"대상 클러스터"는 Kubeast가 관리하는 클러스터를 말하며, Kubeast가 설치된 클러스터 자신도 포함합니다. Kubeast를 설치할 클러스터의 조건은 §15에 따로 정리했습니다.

## 한눈에

| 기능 | 대상 클러스터에 있어야 하는 것 | Kubeast 쪽 스위치(기본값) | 없으면 |
| --- | --- | --- | --- |
| 전체 | Kubeast 권한(RBAC) — §1 | `auth.impersonation.enabled`(켬) | 클러스터가 사용자 요청을 403으로 거부 |
| 알림 → AI 조사 | 조사 신원 RBAC — §1, Kubeast로 웹훅을 보내는 Alertmanager 또는 Grafana 알림 — §13 | `features.alertInvestigation.enabled`(끔) | 알림이 오지 않거나, 조사용 읽기 도구가 클러스터에서 403 |
| 노드·파드 사용량, Monitoring, 최적화(대체 수단) | metrics-server — §2 | — | 대시보드 상위 리소스, Monitoring, 노드 페이지 상단 카드가 모든 사용자에게 "이 클러스터에 메트릭 서버가 없습니다"를 표시(클러스터의 API discovery로 판정, §2), 노드 드로어의 사용량은 비고, 최적화는 "없음" |
| 드로어·대시보드 그래프, 최적화, 스토리지 분석 | Prometheus + 지표 수집기 — §3 | `features.prometheus.enabled`(**끔**) | 그래프 영역이 숨겨지고, 최적화는 metrics-server 순간값 사용 |
| 비용(Cost), 최적화 비용 열 | OpenCost — §4 | `features.cost.enabled`(켬) | "OpenCost 없음" 안내, 비용 열 없음 |
| 정책 보고서 | PolicyReport CRD와 보고서를 만드는 도구 — §5 | `features.policyReports.enabled`(켬) | "설치 안 됨" 안내 |
| GPU·DRA(화면, AI `gpu`) | NVIDIA·AMD·Intel device plugin과 노드 라벨·DCGM exporter, DRA API — §6 | — | GPU 수·사용률이 비거나 DRA 목록이 "설치되어 있지 않음" |
| VPA·Gateway API·Admission Policy·Ingress 지연 | 해당 CRD·컨트롤러 — §7 | — | 목록이 비고 "설치 안 됨" 표시 |
| 재시작 없이 적용(resize) | Kubernetes 1.35 이상 — §8 | `features.inPlaceResize.enabled`(켬) | 버튼이 숨겨지고 API는 409 |
| 노드 셸 | 특권 파드 허용과 이미지 — §9 | `nodeShell.enabled`(끔) | 파드 생성 실패 |
| 컨테이너 안 로그 파일 | 이미지 안의 `ls`·`tail`, exec 권한 — §10 | `features.logFiles.enabled`(끔) | 422 "볼 수 없음" |
| 로그 검색 | 로그를 Loki로 보내는 수집기, `pods/log` 읽기 권한. API 서버를 거쳐 읽는 Loki Service면 그 `services/proxy`의 `get`도 — §14 | `features.logSearch.enabled`(끔) | 검색이 보이지 않고 API는 404 |
| AI 알림 읽기 | 알림에 클러스터 레이블(기본 `cluster`)을 붙이는 Alertmanager 또는 Grafana 알림 — §14 끝 | `features.alertStore.enabled`(끔) | `alerts_list` 도구가 빠지고 API는 404 |
| AI 트레이스 읽기 | 스팬을 Tempo로 보내는 수집기(리소스 속성 `k8s.cluster.name`·`k8s.namespace.name`), `pods/log` 읽기 권한 — §14 끝 | `features.traceStore.enabled`(끔) | `traces_*` 도구가 빠지고 API는 404 |
| 위생·업그레이드 점검의 폐기 API 항목 | API 서버 `/metrics` 읽기 권한 — §11 | `features.hygiene.enabled`(켬) | 그 항목만 "수집 실패"로 표시 |
| Argo CD 가드 | Argo CD 추적 어노테이션 — §12 | `gitops.argocd.enabled`(끔) | 배지·경고 없음 |
| AI `timeline`의 `view: "changes"`(`ai.timelineChanges`) | 사용자의 ReplicaSet·ControllerRevision·ConfigMap·Secret(메타데이터만 요청, `as=PartialObjectMetadataList`)·HPA·파드·노드 `list`, Argo CD가 돌아가는 곳이면 `applications.argoproj.io` `list` — §1. `ai.timelineChangesMore`를 켜면 지정한 네임스페이스에서 Job·NetworkPolicy·Service·Deployment·StatefulSet `list`도 필요합니다(모두 메타데이터만 요청, `view`에 있음). `view`에는 Secret이 없어 Read는 Secret과 Helm 릴리스를 못 읽습니다. 네임스페이스 없이 부르면 전체 네임스페이스의 재시작에는 클러스터 전체 파드 `list`가 필요합니다(접근 검토로 확인) | — | 목록을 못 읽는 출처는 `summary.not_read`(전체 재시작은 `summary.skipped`)에 이름이 오르고 null로 셉니다. 한정된 권한에서 일부 네임스페이스만 거절하는 출처는 나머지를 세고 `summary.not_read_in`에 이름이 오릅니다. 나머지는 그대로 답합니다 |
| `ai.causeDiscovery`(AI `issues`, `anomaly_rank`, `logsearch`, `loki_query`, `k8s_check_service_connectivity`) | `issues`와 `anomaly_rank`: 사용자의 Service `list`(셀렉터·포트·kubectl의 last-applied 주석이 든 객체 전체). 네임스페이스를 준 `issues`: 그 네임스페이스의 NetworkPolicy `list`와, 두 스위치와 상관없이 `ai.timelineChangesMore`를 켠 위 changes 보기가 읽는 것. `logsearch`와 `loki_query`: 줄에 나온 파드의 `get`(네임스페이스마다 kubectl 읽기 한 번, 파드 많아야 3개). `k8s_check_service_connectivity`: Service 셀렉터로 파드 `list` | `ai.causeDiscovery`(꺼짐) | Service: 까닭이 든 `Collector` 행 `service_wiring`(`NotChecked`). NetworkPolicy나 changes 보기의 출처: 그 이름이 든 `Collector` 행 `changes_near`(`NotRead`). 파드: `after_start_seconds` 없는 `shapes_note`, 또는 `path.not_read`. 나머지는 그대로 답합니다 |
| `ai.quietChanges`(위 changes 보기와 AI `issues`) | changes 보기: 목록을 더 읽지 않습니다(쓰는 파드는 원래 읽는 파드에서). 지정한 네임스페이스에서는 클러스터 Prometheus의 §3 kube-state-metrics 레플리카 시리즈. `issues`: 사용자의 Service `list`(접근 검토로 확인) — 개요 인포머(`kubeast:cache`로 감시)가 답하고, 이 점검을 위해 목록을 따로 읽지 않음 | `ai.quietChanges`(꺼짐) | 레플리카 수: `summary.notes.replica_history`와 null. Service: 까닭(그 클러스터에 인포머가 안 돎, 또는 사용자가 Service를 list할 수 없음)이 든 `Collector` 행 `service_endpoints`(`NotChecked`), 점검의 나머지는 그대로 |
| NetworkPolicy 보기와 연결 확인 | NetworkPolicy를 강제하는 네트워크 플러그인, 관련 네임스페이스 읽기 권한 — §7 | — | 답은 정책이 말하는 것이지 클러스터가 하는 것이 아님. 규칙이 사용자가 읽지 못하는 네임스페이스 레이블을 쓰면 "알 수 없음" |
| 최근 흐름(드로어, AI `network_flows`) | TLS로 서비스하는 Cilium Hubble Relay, Relay Service의 `services/proxy` create 권한 — §16 | `features.networkFlows.enabled`(끔) | 칸과 도구가 빠지고 API는 404. 클러스터 권한이 없으면 403 |
| 네트워크 차단(드로어, AI `network_drops`) | 클러스터 Prometheus에 워크로드 레이블이 붙은 Hubble 차단 지표 — §17 | Prometheus(§3) | 칸이 나오지 않고, 도구는 지표가 없다고 알려 줌 |
| Resource Graph 통신 선 | 최근 흐름(§16), 또는 클러스터 Prometheus에 워크로드 레이블이 붙은 Hubble TCP·차단 지표 — §18 | `features.networkFlows` 또는 Prometheus | 전환이 나오지 않고, 없는 지표는 그래프에서 알려 줌 |
| 미리 좁히기(AI `anomaly_rank`) | 이슈 점검처럼 읽는 파드·워크로드·이벤트·노드, 지표 검사에는 클러스터 Prometheus의 kube-state-metrics·cAdvisor 시리즈 — §3, 로그 검사에는 index stats와 패턴을 주는 로그 저장소, 트레이스 검사에는 TraceQL 지표를 주는 트레이스 저장소 — §14 | `features.anomalyRank.enabled`(켬) | 도구가 빠지고 API는 404. Prometheus나 그 시리즈가 없으면 지표 검사는 못 함으로 적히고, 네임스페이스로 한정된 권한에도 못 함으로 적힘. 로그·트레이스 저장소가 없거나 `get pods/log`가 없으면 그 검사들은 못 함으로 적힘. `features.callGraph`가 켜져 있으면 호출 관계 자료(§20)로(`maxQueries` 12 이상이면 트레이스 몫 조회 셋을 잡아 두고, Hubble 지표는 한도가 남을 때) 발견 차례를 정함 |
| 노드 하나의 이웃(AI `get_node_metrics`의 `node`) | 사용자의 Node `get`과 그 노드 파드 `list` 권한 — §1, 클러스터 Prometheus의 cAdvisor와 node-exporter(또는 hostmetrics) 시리즈. `node`가 노드 이름이거나 `instance`가 노드 이름·주소여야 함 — §3. 없으면 metrics-server의 지금 값. 클러스터 안 Service로 읽는 Prometheus는 Write와 Admin에게 열려 있고, Read와 알림 조사관은 그 Service가 `viewerProxyServices`(§1)에 있어야 읽음. 클러스터가 거부하면 지금 값만 나옴 | `features.nodeNeighbors.enabled`(끔) | 도구가 노드를 받지 않고 API는 404. 없는 지표는 `not_run`에 적힘. Prometheus가 없으면 지금 값만 나오고 역할은 없음. 네임스페이스로 한정된 권한은 `node` 없이 부를 때처럼 도구가 거절되고 API에서는 지금 값만 받음. 파드를 목록으로 볼 수 없는 네임스페이스는 수만 세고 이름은 적지 않음 |
| 노드들의 가장 바쁜 CPU(AI `node` 없는 `get_node_metrics`) | 사용자의 Node `list`와 노드 하나의 파드 `list` 권한 — §1, 윗줄과 같은 클러스터 Prometheus 시리즈. 클러스터 안 Service로 읽는 규칙도 같음 | `features.nodeNeighbors.enabled`와 함께 켠 `features.nodeNeighbors.busiestCPU`(끔) | 도구는 노드 사용량만 답하고 API는 404. Prometheus나 노드들의 CPU별 시리즈가 없으면 그 줄이 그렇다고 적음. 네임스페이스로 한정된 권한은 도구와 API 모두 거절됨. 파드를 목록으로 볼 수 없는 네임스페이스는 수만 세고 이름은 적지 않음 |
| 상위 통신(드로어, AI `network_top_flows`) | EKS 클러스터의 Amazon CloudWatch Network Flow Monitor 모니터, 그 모니터를 조회할 수 있는 Kubeast의 AWS 신원, 사용자의 파드 `list` 권한 — §19 | `features.networkFlowMonitor.enabled`(끔) | 칸과 도구가 빠지고 API는 404. 파드 `list` 권한이 없으면 403. AWS가 Kubeast의 신원을 거부하면 502 |
| AI 호출 관계(`resource_graph`의 include calls) | 클러스터 Prometheus의 트레이스 서비스 그래프 지표(Tempo metrics-generator 또는 OpenTelemetry Collector의 servicegraph 커넥터)와 §18의 Hubble 지표 — §20 | `features.callGraph.enabled`(끔) | 도구가 include calls 없이 제공됨. 없는 지표·권한은 답에 자료별로 적힘 |

## 1. 권한(RBAC) — 모든 대상 클러스터

Kubeast는 **로그인한 사람의 신원으로**(impersonation) 클러스터에 요청을 보내며, 권한의 최종 상한은 클러스터 RBAC이 정합니다. 그래서 대상 클러스터마다 아래 항목이 있어야 합니다.

| 항목 | 필요한 이유 | 위치 |
| --- | --- | --- |
| ClusterRole `kubeast-impersonator` + 바인딩(그룹 `kubeast:impersonator`) | Kubeast 자격 증명이 사용자와 정해진 그룹으로만 가장하도록 제한. `kube-system` Namespace `get`도 줍니다(그 하나만). 그 UID로 한 클러스터의 두 번째 등록과, 등록된 클러스터의 kubeconfig를 다른 클러스터 것으로 바꾸는 것을 거절합니다([설치와 첫 설정 — 클러스터 연결](getting-started.md#3-로그인-후-클러스터-연결-connect-your-cluster)). 이 권한이 없으면 kubeconfig가 UID 없이 등록되고 두 검사를 건너뜁니다(2026-11-19부터 — 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요) | [`helm/kubeast/files/impersonation-rbac.yaml`](../../helm/kubeast/files/impersonation-rbac.yaml) |
| 그룹 바인딩 `kubeast:viewer`(view + `kubeast:cluster-reader`) · `kubeast:operator`(edit) · `kubeast:admin`(cluster-admin) | Read·Write·Admin 역할이 클러스터에서 할 수 있는 범위. `kubeast:cluster-reader`는 `view`에 없는 클러스터 범위 객체와 Role·RoleBinding을 더합니다(Role·RoleBinding은 2026-10-27부터 — 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요). 설치하는 쪽이 `view`에 넣지 않는 Lease·IngressClass·DeviceClass·ResourceSlice와 Gateway API·VPA·정책 보고서 종류도 더합니다(2026-11-01부터 — 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요). Secret은 넣지 않습니다 | 같은 파일 |
| 커스텀 역할 그룹 `kubeast:role:<이름>`, Namespace 범위 부여 | 커스텀 역할이나 Namespace 한정 부여를 쓸 때. 목록 화면은 그 종류의 `watch`로 객체를 따라갑니다. list만 되고 watch가 안 되는 역할은 화면을 연 때 읽은 값을 보여 주고, 화면 위 안내가 그렇다고 말합니다. 열린 창도 보여 주는 것을 같이 따라갑니다: 워크로드·HPA의 이벤트, Node의 파드, Namespace 서랍의 그 Namespace(Namespace 한정 부여는 Namespace watch가 거절되므로 빼고), 파드 RBAC 탭의 바인딩과 역할, CRD나 고른 Kind의 커스텀 리소스(이쪽은 항목 하나짜리 `list` 뒤 `watch`, 브라우저에 객체를 보내지 않음) | `auth.impersonation.customRoles` → `templates/impersonation-custom-roles.yaml` |
| Read의 Prometheus·OpenCost·Loki 프록시 GET | Read 역할이 비용과 그래프를 볼 때, Loki Service에서 로그를 검색할 때(§14) | `auth.impersonation.viewerProxyServices` → `templates/impersonation-viewer-proxy.yaml` |
| Admin의 `nodes/proxy` get — AI 도구 `nodes_stats_summary`·`nodes_log` | API 서버 프록시를 거쳐 노드의 kubelet stats summary를 읽고 로그를 질의할 때 필요합니다. `kubeast:admin`(cluster-admin)에는 이미 들어 있고, 커스텀 역할로 Admin 도구를 쓰려면 역할에 `admin.nodes.read`를, 그 그룹에 `nodes` get + `nodes/proxy` get을 넣어야 합니다. `nodes_log`에는 kubelet 설정 `enableSystemLogHandler: true` + `enableSystemLogQuery: true`(NodeLogQuery, 1.36 GA)도 필요하며, 꺼져 있으면 도구가 unavailable로 답합니다. kind는 기본값에서 query가 꺼져 있습니다 | 차트 `impersonation-rbac`(cluster-admin) · kubelet 설정 |
| 로그 파일 Namespace의 `pods/exec` | 로그 파일 보기를 켤 때(§10) | `features.logFiles` → `templates/logfiles-rbac.yaml` |
| 알림 조사 신원 `kubeast:investigator` — impersonate 허용 + 읽기 전용 ClusterRole(get·list·watch, Secret·exec·프록시·쓰기 없음) | 알림 → AI 조사를 켤 때 필요합니다. Kubeast는 사람 대신 이 신원으로 읽기 도구를 실행합니다. 조사에서 CRD(Kyverno PolicyReport·Argo Rollout 등)도 읽어야 하면 `features.alertInvestigation.extraRules`에 읽기 규칙을 추가합니다. get·list·watch 외의 동사, `apiGroups "*"`, Secret·exec·프록시·토큰은 렌더 단계에서 거부합니다 | `features.alertInvestigation` → `templates/impersonation-investigator.yaml`(impersonation이 꺼져 있으면 렌더 실패) |
| FlowSchema `kubeast-cache`와 `kubeast`(API Priority and Fairness, Kubernetes 1.29 이상) | 클러스터 API 서버가 Kubeast의 요청을 다른 사용자의 요청 사이 어디에 두는지. 없으면 클러스터 자체 FlowSchema가 사람의 요청과 `kubeast:cache`의 요청을 `global-default` 수준에 둡니다. API 서버 기본 한도에서 자리는 약 49개이고, 목록 하나는 그 네임스페이스에 객체가 몇 개 없어도 자리 8개까지로 세며, 거기서 15초 기다린 요청은 429를 받습니다(client-go는 `Retry-After` 뒤에 읽기를 다시 보냄). 있으면 모두를 위해 한 번 읽는 `kubeast:cache`는 기본으로 파드 서비스 계정의 수준인 `workload-low`(자리 약 245개)로 가고 네임스페이스마다 흐름 하나입니다. 사람은 `priorityLevel`이 다른 수준을 적지 않으면 `global-default`에 남고 `flow_schema="kubeast"`로 따로 셉니다. 클러스터에 있는 수준을 적으세요. API 서버는 없는 수준을 가리키는 FlowSchema를 무시합니다. 만들려면 `flowschemas.flowcontrol.apiserver.k8s.io`의 `create`가 필요합니다. 확인: `kubectl get flowschema kubeast-cache kubeast -o jsonpath='{range .items[*]}{.metadata.name} {.status.conditions[?(@.type=="Dangling")].status}{"\n"}{end}'`(`False`면 수준이 있음), 그다음 `kubectl get --raw /metrics \| grep 'flow_schema="kubeast'`. 값을 끄거나 앞 버전으로 되돌린 뒤 클러스터에서 떼어 내려면 `kubectl delete flowschema kubeast-cache kubeast`입니다. 설치 클러스터의 것은 `helm upgrade`나 `helm rollback`이 지웁니다 | `multicluster.flowSchemas`(끔) → `templates/flowschemas.yaml`(`auth.impersonation.enabled`가 꺼져 있으면 렌더가 멈춤) |

**사용자 이름은 계정의 이메일입니다.** 그 `User`에 묶은 바인딩은 그 계정을 가진 사람에게 적용됩니다.
새 계정의 이름에는 콜론·공백·제어 문자를 쓸 수 없습니다. 그래서 `system:`, `eks:`, `kubeast:` 사용자나 앞뒤에 공백을 붙인 다른 주소가 될 수 없습니다.
Kubeast는 주소가 그 사람의 것인지 알 수 없습니다. `admin.users.create`를 가진 사람이나 자기 가입을 승인하는 관리자는 아직 계정이 없는 주소를 쓸 수 있습니다.
그룹 바인딩을 권합니다. `User`를 묶는다면 그 사람의 계정이 이미 있는지, 계정이 ID 공급자에서 오는지 확인하세요.
`auth.impersonation.userPrefix`(기본 비어 있음, 예: `kubeast:user:`)를 정하면 주소 앞에 Kubeast만의 이름이 붙습니다. 그러면 클러스터가 자기 로그인(OIDC, IAM)을 위해 주소로 묶은 바인딩이 같은 주소의 Kubeast 계정에 열리지 않습니다. 그룹 바인딩은 그대로 동작합니다. 정하면 클러스터가 보고 감사 로그에 적는 이름이 바뀌고, 주소로 묶은 `User` 바인딩은 Kubeast 요청에 더 이상 적용되지 않습니다. 등록한 모든 클러스터에서 그 바인딩을 먼저 그룹으로 옮기세요.

**사람이 없는 요청.** 몇몇 읽기는 Kubeast 자체 읽기이고, 클러스터 감사 로그에는 Kubeast가 남습니다.

- `Impersonate-User` 헤더 없이: 서버 버전, 클러스터마다 한 번 읽어 모두에게 쓰는 API 디스커버리, 상태 확인. `/version`, `/api`, `/apis`, `/api/v1`, `/apis/<group>/<version>`(클러스터 서버 URL에 경로가 있으면 그 뒤)의 `GET`만 이렇게 나갑니다. 그 밖에는 연결 확인(클러스터 등록, 새 kubeconfig, 연결 테스트)이 UID를 얻으려고 `kube-system` Namespace를 자격 증명 자신의 권한으로 이렇게 읽습니다(§1).
- 고정 신원 `kubeast:cache`(§1의 `view` 권한)로: 개요 informer, 목록을 볼 수 있는 모두에게 한 번 읽어 쓰는 객체 이벤트 · 타임라인과 이벤트 API의 네임스페이스나 클러스터 전체 이벤트 · 타임라인 롤아웃의 Deployment · ReplicaSet · ControllerRevision · 노드의 파드, Kubeast가 도는 클러스터를 가리는 `kube-system` UID, `metrics.k8s.io` 그룹 확인, Prometheus·OpenCost Service 찾기. 여러 사람이 한꺼번에 여는 타임라인은 `kubeast:cache`가 이벤트를 볼 수 있다고 여깁니다. 볼 수 없는 클러스터에서는 사람마다 자기로 읽고 첫 쪽 뒤로는 `multicluster.bigReadConcurrency` 자리를 차례로 거치므로, 많은 사람이 한꺼번에 열면 마지막 사람은 몇 분을 기다릴 수 있고, 기다리는 동안 continue 토큰이 만료된 읽기는 410으로 끝납니다.

그 밖의 요청은 로그인한 사람을 알 수 없으면 보내지 않고, kubectl 도구도 실행하지 않습니다.

**Write = Kubernetes 기본 `edit`**: kubectl로 `edit`을 받은 사람과 범위가 같으며, 다음 권한까지 포함합니다.

- Secret 읽기·쓰기
- `pods/exec`·`pods/portforward`
- 모든 Service 프록시(`services/proxy`)

Kubeast 화면에서 셸은 Admin만 열 수 있지만, 클러스터 권한으로는 가능합니다.
권한을 더 좁혀야 하는 사람에게는 Write 대신 커스텀 역할(`auth.impersonation.customRoles`, Namespace 범위 가능)을 부여하세요.

**`auth.impersonation.customRoles` 목록은 그 이름을 역할에 붙일 수 있는 사람도 정합니다.**
목록에 있는 그룹은 그 이름의 역할이 있든 없든 ClusterRole을 갖고 있고, 그 이름의 역할은 그 그룹으로 동작합니다.
Kubeast는 그 ClusterRole과 사람이 가진 권한을 비교할 수 없으므로, 목록의 그룹이 되는 새 이름과 이름 바꾸기에는 모든 권한(`*`, 전역 Admin)이 필요합니다. `admin.roles.create`나 `admin.roles.update`를 가진 다른 사람은 403을 받고 감사 행이 남습니다.
그러니 이름을 목록에 적고 전역 Admin이 역할을 만들거나, 역할을 먼저 만들고 나서 목록에 적으세요. 그 뒤로는 다른 역할과 같습니다. `admin.roles.update`로 고칠 수 있고, 목록의 이름으로 이미 저장된 역할은 그대로 동작합니다.
그 역할의 부여(직접 부여나 접근 요청 승인)는 전역 관리자나 그 클러스터의 Admin(Namespace 한정 없음)만 할 수 있습니다. 이들은 그 클러스터에서 `kubeast:admin`, 곧 `cluster-admin`으로 동작하므로 바인딩이 주는 것을 이미 가졌습니다. `admin.users.update`를 가진 다른 사람은 403을 받고 감사 행이 남으며, 클러스터 접근 선택지와 승인 버튼도 그렇게 보입니다. Namespace 한정 부여를 위해 목록에 적은 Read·Write·Admin은 이렇게 막지 않습니다.
차트는 이 이름들을 `IMPERSONATION_CUSTOM_ROLES`로 auth-service에 넘깁니다. 이름 안의 쉼표는 `-`로 넘깁니다(같은 그룹). Docker Compose에는 차트가 없으므로, 클러스터에 이런 바인딩을 적용했다면 `.env`의 이 변수에 이름을 적으세요.
역할의 그룹은 `kubeast:role:`에 이름의 slug를 붙인 것이고, 역할 창에 나옵니다. ASCII가 아닌 글자는 `~`와 코드 포인트로 적습니다(`운영팀` → `kubeast:role:~c6b4~c601~d300`, [기능](features.md) "역할 이름"). 그 그룹을 적힌 그대로 바인딩하세요.

**역할을 지워도 바인딩은 지워지지 않습니다.** 적용된 모든 클러스터에 남고, 다음에 그 이름으로 만든 역할이 그 바인딩으로 동작합니다.
이름이 목록에 있는 동안은 위 규칙이 그대로 걸립니다.
목록에 없는 바인딩은 Kubeast가 보지 못합니다. 손으로 쓴 것, 값에서 항목을 뺐는데 등록한 클러스터에 렌더 결과가 남은 것이 그렇습니다(`helm upgrade`는 Kubeast가 설치된 클러스터에서만 지웁니다). `admin.roles.create`를 가진 사람이 그 이름으로 역할을 만들면 그 바인딩을 가져갑니다. 역할을 없앨 때 클러스터마다 바인딩을 지우세요.

**Kubeast가 설치된 클러스터**에는 차트가 이 항목을 모두 만듭니다. 값을 바꾼 뒤 `helm upgrade`를 실행하면 됩니다.
차트가 소유한 객체에 kubectl 어노테이션이 붙으므로, 이 클러스터에는 아래 스크립트를 쓰지 마세요.

**등록한 다른 클러스터**에는 Kubeast가 RBAC을 만들지 않으므로, 같은 렌더 결과를 직접 적용하세요.

- 설치 값 위에 그 클러스터 고유의 값(Prometheus·OpenCost Service 이름 등, [`cluster-values.yaml`](../../deploy/examples/target-cluster/cluster-values.yaml))을 겹쳐 한 번에 렌더합니다.
- 쓰지 않는 기능의 템플릿은 비어 있으므로 건너뜁니다.
- helm은 빈 `--show-only`에서 멈추기 때문에 스크립트가 템플릿마다 따로 렌더합니다.

```bash
scripts/render-target-rbac.sh -f values.yaml -f cluster-b-values.yaml | kubectl --context cluster-b apply -f -
# OCI 차트로 설치했다면: KUBEAST_CHART=oci://<레지스트리>/kubeast scripts/render-target-rbac.sh --version <버전> -f ...
```

**EKS**: 다음 두 가지가 필요합니다.

- Kubeast 파드의 IRSA 롤이 대상 롤을 AssumeRole합니다([설치와 첫 설정 — 클러스터 연결](getting-started.md#3-로그인-후-클러스터-연결-connect-your-cluster)).
- 대상 클러스터의 **access entry가 그 롤을 Kubernetes 그룹 `kubeast:impersonator`에 매핑**해야 합니다(`kubernetesGroups`).

**확인**

```bash
kubectl --context <cluster> get clusterrole kubeast-impersonator kubeast:cluster-reader
kubectl --context <cluster> auth can-i list pods -A --as=check --as-group=kubeast:viewer --as-group=system:authenticated   # yes
kubectl --context <cluster> auth can-i get secrets -A --as=check --as-group=kubeast:viewer --as-group=system:authenticated # no
# 알림 조사를 켰다면
kubectl --context <cluster> auth can-i get pods --subresource=log -A --as=kubeast:investigator --as-group=kubeast:investigator # yes
kubectl --context <cluster> auth can-i get secrets -A --as=kubeast:investigator --as-group=kubeast:investigator                  # no
```

**그룹끼리 나눠 쓰는 읽기 확인** (`auth.impersonation.sharedReadChecks.enabled`, 기본 꺼짐. compose는 `SHARED_READ_CHECKS`).
Kubeast가 `kubeast:cache`로 지켜보는 것에서 보여 주는 화면 — 대시보드의 개수, 네임스페이스·노드 목록, 부여의 네임스페이스, Pods 페이지, Cluster View의 노드 — 은 그 사람이 보여 줄 것을 list·get할 수 있는지 클러스터에 먼저 묻습니다(SelfSubjectAccessReview, 최대 1분 기억).
켜면 그 질문을 같은 그룹을 가진 모든 사람을 위해 한 번, 사용자 `kubeast:group-check:<16진수 여덟 자리>`와 그 그룹으로 보내고, 허용 답은 그 1분이 끝날 때까지 그 그룹의 사람마다 씁니다. 사람 자신의 답과 같습니다.
접두어 뒤의 꼬리는 k8s-service가 시작할 때마다 만들고 로그에 남기지 않습니다. 시작 로그에는 접두어만 적습니다(`allowed read checks of screens are shared by group`). 클러스터 감사 로그를 읽을 수 있는 사람에게는 이름 전체가 보입니다.
거절은 나눠 쓰지 않습니다. 지금처럼 그 사람으로 다시 물으므로 `User` 바인딩은 그 사람에게 그대로 적용됩니다.
can-i, 쓰기, 로그, Secret, 하위 리소스, AI 도구 호출의 확인, 사람이 아닌 토큰, `system:` 사용자 이름은 늘 그 사람으로 묻습니다.

기대는 조건은 클러스터의 모든 인가기에 대해 하나입니다. `kubeast:group-check:…`와 그 사람의 그룹에 허용한 것은, 같은 그룹을 가진 그 사람에게도 허용해야 합니다.
RBAC는 더하기만 하므로 인가기가 `Node`와 `RBAC`뿐인 클러스터는 조건을 지킵니다. Amazon EKS가 더하는 액세스 정책은 허용하거나 넘기기만 하며, Kubeast가 대신하는 신원에는 쓰이지 않습니다.
다음 중 하나라도 맞는 클러스터는 등록 ID를 `auth.impersonation.sharedReadChecks.excludeClusters`에 넣으세요.

- RBAC 앞이든 뒤든, 사용자 이름에 따라 답하는 인가기가 있습니다. 사람을 이름으로 거절하거나, 그룹은 허용하면서 이름이 정해진 사람에게는 넘겨서("의견 없음") 그 사람이 결국 거절되는 경우입니다. Kubeast는 그 사람에게, 클러스터가 그 사람 자신의 요청으로는 거절하는 것을 보여 주게 됩니다.
- 클러스터가 Kubeast가 대신할 수 있는 사용자 이름을 제한해서, 공유 이름은 허용되고 어떤 사람은 허용되지 않습니다. 그 사람 자신의 요청은 거절되지만 공유 허용은 거절되지 않습니다. 클러스터가 거절하는 쪽이 공유 이름이면 확인마다 그 사람으로 묻고 화면은 바뀌지 않습니다.
- `kubeast:group-check:*` 이름의 `User`가 바인딩되어 있습니다. 그런 바인딩은 그 그룹의 모든 사람에게 적용됩니다. 이름은 시작마다 바뀌므로 한 번 시작 때 만든 바인딩은 다음 시작으로 이어지지 않습니다. 다만 Kubeast가 도는 동안에는 감사 로그에서 이름을 읽을 수 있으므로, 이 조건을 지키는 것은 아래의 바인딩 확인입니다.

```bash
# 인가기: Node와 RBAC뿐(kubeadm 등 직접 운영하는 API 서버. --authorization-config면 그 파일이 차례대로 적음)
kubectl --context <cluster> -n kube-system get pod -l component=kube-apiserver -o yaml | grep -E 'authorization-(mode|config)'
# Kubeast가 어떤 사용자 이름이든 대신할 수 있음: kubeast-impersonator의 users 규칙에 resourceNames 없음
kubectl --context <cluster> get clusterrole kubeast-impersonator -o jsonpath='{.rules[?(@.resources[0]=="users")]}'
# 공유 사용자를 가리키는 바인딩이 없음 — 등록 클러스터마다 RBAC 점검 때 돌리세요
kubectl --context <cluster> get clusterrolebindings,rolebindings -A -o json | jq -r '.items[] | select(any(.subjects[]?; .kind == "User" and (.name | startswith("kubeast:group-check:")))) | .metadata.name'   # 없음
# 공유 이름으로 물은 그룹 집합의 허용: 그 그룹의 사람과 같은 답
kubectl --context <cluster> auth can-i list pods -A --as=kubeast:group-check:check --as-group=kubeast:authenticated --as-group=kubeast:viewer --as-group=system:authenticated   # yes
```

- 클러스터 감사 로그에는 그 허용된 확인이 사람이 아니라 `kubeast:group-check:…`와 그 그룹으로 남습니다. 거절, can-i, 그 사람으로 하는 읽기는 지금처럼 사람 이름으로 남습니다.
- 한 사람의 화면이 그 사람으로 묻는 것은 여덟 개쯤에서 can-i 하나로 줄고, 네임스페이스 N개로 묶인 부여는 그 그룹의 질문을 같은 그룹 모두를 위해 한 번 묻습니다. 레플리카마다 따로 물으므로 R대면 나눠 쓰는 질문도 최대 R배입니다. 사람의 확인과 같은 클라이언트 속도(`multicluster.clientQPS`, 정했다면 `reviewQPS`)에서 차례를 기다리며, 속도를 더하지 않습니다.
- `excludeClusters`에 등록 클러스터 ID가 아닌 항목이 있으면 k8s-service가 시작할 때와 클러스터가 바뀐 뒤 경고합니다. 그런 항목은 아무 클러스터도 빼지 않습니다. 시작할 때 레지스트리를 읽지 못했다면 다음 클러스터 변경 때 경고합니다.
- `auth.impersonation.enabled`가 꺼져 있으면 이 스위치는 아무것도 하지 않습니다.

## 2. metrics-server

노드 목록, Monitoring 화면, 노드 드로어의 사용량과, Prometheus가 없을 때 최적화 표에 나오는 사용량(순간값)은 `metrics.k8s.io`에서 읽습니다.
Kubeast는 metrics 목록을 먼저 묻습니다. 그래서 목록이 답하는 클러스터에는 더 묻는 것이 없습니다. 목록이 404나 403을 답할 때만 클러스터의 API discovery에서 `metrics.k8s.io`를 찾습니다. 1분 안에 읽은 discovery가 있으면 그것을 쓰고, 없으면 `kubeast:cache`로 `GET /apis/metrics.k8s.io`를 한 번 읽습니다. 기본 `system:discovery` ClusterRole이 이 읽기를 허용합니다. 그 답과 읽기 실패는 클러스터마다 1분 동안 씁니다.
discovery에 `metrics.k8s.io`가 없으면 모든 사용자에게 metrics-server를 사용할 수 없다고 알리고, 그 1분 동안 metrics 목록은 묻지 않습니다. discovery를 읽지 못하는 동안에는 사용자마다 클러스터가 준 답을 그대로 받습니다. 나중에 설치한 metrics-server는 2분 안에 보입니다. 확인: metrics-server가 없는 클러스터에서는 `kubectl get --raw /apis/metrics.k8s.io`가 404를 답합니다.

- 설치: [metrics-server 차트](https://artifacthub.io/packages/helm/metrics-server/metrics-server) `3.14.0`(앱 0.9.0)
  - `helm install metrics-server metrics-server/metrics-server --version 3.14.0 -n kube-system`
  - EKS에서는 metrics-server 애드온으로 설치해도 됩니다.
  - kind처럼 kubelet 인증서가 자체 서명이면 `--kubelet-insecure-tls`가 필요합니다(로컬 전용).
- 확인: `kubectl --context <cluster> top nodes`

## 3. Prometheus

다음 항목은 Prometheus에서 읽습니다.

- 드로어(Pod·워크로드·Service·Namespace·노드·HPA·Ingress)의 그래프
- 대시보드 지표
- 최적화 표의 CPU p95와 메모리 최댓값
- 스토리지 분석

**Kubeast 쪽에서 `features.prometheus.enabled: true`를 켜야** 합니다(차트 기본값은 끔).

### Kubeast가 찾는 방법

- **순서**: 클러스터 설정에 적은 주소 → 클러스터 설정에 적은 Service → 차트 `features.prometheus.url` → 차트 `features.prometheus.service` → 자동 발견.
- **Service 지정**: Admin → Clusters → 편집의 "클러스터 안 Service" 또는 차트 `features.prometheus.service`에 적습니다.
  - Lens·Headlamp와 같은 `namespace/service:port` 형식으로 적습니다.
  - API가 하위 경로에 있으면 `namespace/service:port/경로`처럼 경로까지 적습니다(예: VictoriaMetrics 클러스터 `monitoring/vmselect-main:8481/select/0/prometheus`).
  - Kubeast는 API 서버 프록시로 읽고, 상태 API로 `/-/healthy` 연결 여부와 저장소 종류(`flavor`: prometheus·victoriametrics)를 알려 줍니다.
  - Service가 리다이렉트로 답하면 같은 API 서버의 그 Service 프록시 경로 안에서만 따라갑니다. 프록시로 가는 요청마다 Kubeast의 클러스터 자격 증명과 사용자 신원이 실리므로 그 밖의 리다이렉트는 따라가지 않고, 읽기는 까닭과 함께 502로 답합니다.
  - 저장소가 직접 쓴 401·403(앞에 둔 kube-rbac-proxy 같은 인증 프록시)은 로그아웃이나 거절이 아니라 저장소의 문구를 담은 502입니다. API 서버가 프록시를 거절한 것은 그대로 403입니다. 인증 프록시 뒤의 저장소는 주소와 인증으로 등록합니다.
  - 저장소 종류는 `/-/healthy` 응답 문구로 판단합니다.
- **클러스터 안 자동 발견**: 아래 순서로 찾습니다. `/-/healthy`가 응답하면 그 Service를 쓰고, 결과는 클러스터마다 기억합니다. 찾았으면 10분, 못 찾았거나 찾다가 오류 · 시간 초과가 나면 1분입니다.
  - ① 모든 Namespace에서 레이블로 찾고, Service의 포트를 모두 시도합니다. 레이블 순서는 다음과 같습니다.
    - `kubeast.io/prometheus=true`
    - prometheus 차트 서버(`app.kubernetes.io/name=prometheus,app.kubernetes.io/component=server`, 포트 80)
    - Prometheus Operator의 `prometheus-operated`(`operated-prometheus=true`)
  - ② 없으면 이름에 `prometheus`가 들어간 Service 중 **포트 9090**을 다음 Namespace 순서로 찾습니다: `monitoring` → `prometheus` → `jupyterhub` → `kube-system` → `gpu-operator` → `observability` → `default`.
  - 자동 발견은 개요 캐시 신원(`kubeast:cache`, `view`)으로 실행하므로, 이 신원이 모든 Namespace의 Service 목록을 읽을 수 있어야 합니다(§1 설정 그대로면 됩니다).
- **중앙 저장소**(Thanos·Mimir·VictoriaMetrics 등 Prometheus 호환 API): Admin → Clusters → 편집에 주소·인증·클러스터 레이블 값을 적습니다.
  - **쓸 수 있는 주소**(이 주소와 §14 로그 저장소 주소): 사설 주소와 클러스터 DNS 이름은 그대로 됩니다. 클라우드 메타데이터(`169.254.169.254`, AWS의 `fd00:ec2::254`, Alibaba Cloud의 `100.100.100.200`, Azure 플랫폼 주소 `168.63.129.16`)와 링크 로컬 주소는 어떤 경우에도 안 되고, IPv6 꼴로 적어도 안 됩니다. IPv6 꼴은 그 안에 든 IPv4 주소 각각으로 판단합니다. k8s-service 자기 머신(`localhost`, `127.0.0.1`)과 아무것도 답하지 않는 주소(멀티캐스트, `255.255.255.255`, `100::/64`)는 그 호스트를 `features.clusterStoreAllowedHosts`에 넣어야 합니다. 이 목록을 채우면 목록의 호스트만 됩니다(정확한 이름, 또는 호스트와 하위 도메인을 뜻하는 `.example.com`). 주소를 저장할 때와 k8s-service가 연결할 때 검사하고, 연결 때 거부되면 저장소 상태에 그 이유가 보입니다. k8s-service 환경에 프록시(`HTTP_PROXY`, `HTTPS_PROXY` — `kubeast-secrets` 또는 `secrets.existingSecret`의 Secret에서 읽음, [설정](configuration.md))가 있으면 저장소 이름은 프록시가 풀기 때문에 적힌 호스트만 검사하고, 그 이름이 어디로 닿는지는 프록시가 정합니다. 같은 Secret에서 읽는 `NO_PROXY`에 든 호스트는 직접 연결하므로 연결할 때 검사합니다. 모델 주소도 같습니다.
  - 저장소의 리다이렉트는 같은 호스트 안에서만 따라갑니다(http에서 https로, 프록시 뒤의 경로). 다른 호스트로 가는 리다이렉트는 거부하므로 저장소가 실제로 답하는 주소를 적으세요. 저장소에 인증을 설정했다면 https에서 http로 가는 리다이렉트도 거부합니다. 인증 값이 암호화 없이 가기 때문입니다. 인증이 없으면 따라갑니다.
  - `features.prometheus.url`과 `features.logSearch.url`은 설치자가 정하는 값이라 이 제한을 받지 않습니다.
  - 데이터 일부만으로 답하는 저장소는 빠진 것을 `warnings`에 적습니다. Thanos Query는 뒤의 저장소 하나가 답하지 않으면 기본값(`partial_response`)으로 그렇게 답합니다. 화면과 AI 도구는 온 시리즈를 그대로 쓰고, k8s-service는 클러스터마다 1분에 한 줄씩 API 경로·경고 수·첫 경고를 로그에 남깁니다.
  - 참고: [운영 기능 — 대시보드 빠른 작업의 "Prometheus 소스"](operations.md#대시보드-빠른-작업-이슈--최적화--스토리지)
  - 이때 아래 지표에는 그 클러스터 레이블이 붙어 있어야 합니다.
  - **Grafana Mimir**: 주소는 Mimir 주소에 Prometheus 접두사(기본 `/prometheus`)를 붙인 것입니다(`http://<mimir>/prometheus`). 멀티테넌시를 켠 Mimir(기본값)는 테넌트 헤더(`X-Scope-OrgID`)가 없는 요청에 401로 답하므로, 저장소 상태가 unhealthy로 나오고 그래프는 비어 보입니다. 설치 전체 저장소(`features.prometheus.url`)라면 `features.prometheus.tenant`에 테넌트를 적으세요. 여기서 등록하는 저장소는 테넌트 헤더를 보내지 않으므로, 이런 Mimir는 테넌트를 붙여 보내는 Grafana 데이터소스를 거쳐(아래) 읽거나, 앞에 그 헤더를 붙이는 프록시를 두거나, Mimir를 `-auth.multitenancy-enabled=false`로 띄우세요.
- **Grafana를 거쳐**: 저장소 조회 API를 외부에 열지 않고 Grafana 데이터소스로만 쓰는 환경이면 다음과 같이 적습니다.
  - 주소: Grafana 데이터소스 프록시 `https://<Grafana>/api/datasources/proxy/uid/<데이터소스 UID>`
  - 인증: Grafana 서비스 계정 토큰(Viewer, bearer)
  - Kubeast 질의는 모두 GET이므로 Grafana Prometheus 프록시의 제한(POST는 일부만 허용)에 걸리지 않습니다.
  - 질의 시간은 Grafana `dataproxy.timeout`(기본 30초)의 제한도 받습니다.
  - Grafana OSS에는 데이터소스별 권한이 없어 그 토큰으로 모든 데이터소스를 읽을 수 있으므로, 토큰을 시크릿으로 관리하세요.
  - 로그 저장소(§14)도 같은 방식으로 연결합니다.
- 이름이나 레이블이 달라 자동 발견으로 찾지 못하는 설치라면, Service에 `kubeast.io/prometheus=true`를 붙이거나 Service를 직접 지정하세요.

### VictoriaMetrics

VictoriaMetrics는 Prometheus 질의 API를 그대로 제공하므로 화면과 AI 도구 모두 같은 질의로 읽습니다(검증: v1.157.0 단일판·클러스터판, 2번 클러스터 Prometheus와 같은 값). 아래는 Prometheus와 다른 점입니다.

- **찾기**: Prometheus가 없으면 단일판을 자동으로 찾습니다. Prometheus가 있으면 Prometheus를 먼저 씁니다.
  - 먼저 VM operator의 `app.kubernetes.io/name=vmsingle` 레이블과 Helm 차트의 `app.kubernetes.io/name=victoria-metrics-single` 레이블을 봅니다.
  - 그다음 이름에 `vmsingle`·`victoria-metrics`가 들어간 8428 포트 Service를 봅니다.
  - 클러스터판은 테넌트 경로가 필요해 자동으로 찾지 않습니다. 다음 중 하나로 지정하세요.
    - Service를 경로까지 적기: `monitoring/vmselect-<이름>:8481/select/<테넌트>/prometheus`
    - 중앙 저장소 주소로 적기: `http://vmselect-<이름>.<ns>.svc:8481/select/0/prometheus`, 클러스터 레이블 값과 함께
- **알림 규칙**(AI `prometheus_rules`): 규칙은 vmalert에 있습니다.
  - 단일판이나 vmselect에 `-vmalert.proxyURL=<vmalert 주소>`가 설정되어 있어야 `/api/v1/rules`가 그 규칙을 돌려줍니다.
  - 설정이 없으면 VM은 빈 목록을 돌려주므로, Kubeast는 저장소 종류를 보고 "이 저장소는 규칙을 주지 않는다"고 바꿔 답합니다. "규칙 없음"이라고 잘못 답하지 않기 위해서입니다.
- **수집 대상**(AI `prometheus_targets`): 저장소 구성에 따라 결과가 다릅니다.
  - 단일판이 직접 수집하면(`-promscrape.config`) 그 목록을 돌려줍니다.
  - vmagent나 원격 쓰기로 받으면 빈 목록이 옵니다.
  - vmselect는 그 API가 없어 400 `unsupported path requested`를 돌려줍니다.
  - 빈 목록과 400인 경우 모두 `up` 지표로 대신합니다.
- **메타데이터**(AI `prometheus_metrics`의 타입·설명): v1.137부터 기본으로 저장합니다(`-enableMetadata`). 메모리에만 저장하므로 재시작하면 다시 쌓일 때까지 이름만 보입니다.
- **클러스터 레이블 주입**: 여러 클러스터가 함께 쓰는 저장소라면 Kubeast가 Prometheus 파서로 `cluster="<값>"`을 넣습니다.
  - 그래서 MetricsQL 전용 문법(`WITH`, `[d]` 없는 `rate(x)` 등)은 400으로 거부됩니다.
  - 클러스터 하나만 담은 저장소(레이블 값 없음)에는 질의를 그대로 보내므로 MetricsQL도 쓸 수 있습니다.
- **OTLP로 받을 때**: VM은 점으로 구분된 이름을 그대로 저장하므로, hostmetrics를 OTLP로 보내려면 `-opentelemetry.usePrometheusNaming`이 필요합니다. 원격 쓰기로 보내면 수집기가 이미 이름을 바꿔 보냅니다.
- **Read 사용자**: 클러스터 안 Service로 읽는다면 Prometheus와 마찬가지로 `auth.impersonation.viewerProxyServices`에 `<ns>/<service>:<port>`를 경로 없이 적습니다.

### 있어야 하는 지표

| 지표 | 내는 곳 | 쓰는 화면 |
| --- | --- | --- |
| `container_cpu_usage_seconds_total`, `container_memory_working_set_bytes`(라벨 `namespace`·`pod`·`container`) | kubelet의 cAdvisor(`/metrics/cadvisor`) | 최적화 표, Pod·워크로드·Service·Namespace 드로어 |
| `node_cpu_seconds_total`, `node_memory_MemAvailable_bytes`·`MemTotal_bytes`, `node_filesystem_avail_bytes`·`size_bytes`(`mountpoint="/"`), `node_load1`, `node_network_*_bytes_total`, `node_disk_*_bytes_total` — 또는 아래 hostmetrics 이름 | node-exporter 또는 OpenTelemetry Collector `hostmetrics` | 대시보드, 노드 드로어 |
| `kube_pod_info`, `kube_pod_container_status_restarts_total`, `kube_horizontalpodautoscaler_status_current_replicas` | kube-state-metrics | 대시보드, Namespace·워크로드·HPA 드로어 |
| `kube_deployment_spec_replicas`, `kube_statefulset_replicas`(라벨 `namespace`와 `deployment` 또는 `statefulset`) | kube-state-metrics | `ai.quietChanges`를 켠 AI 도구 `timeline`의 changes 보기: 지정한 네임스페이스에서 워크로드마다 기간 동안의 레플리카 수. 없으면 `summary.notes.replica_history`가 그렇게 말하고 보기의 나머지는 그대로입니다. 확인: Prometheus 화면에서 `kube_deployment_spec_replicas{namespace="<ns>"}` |
| kube-state-metrics의 `kube_pod_container_status_restarts_total`, `kube_pod_container_resource_limits`(`resource="memory"`), cAdvisor의 `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, `container_memory_working_set_bytes`(라벨 `namespace`·`pod`·`container`) | kube-state-metrics, kubelet의 cAdvisor | AI의 미리 좁히기(`anomaly_rank`): 재시작, CPU 걸림, limit 대비 메모리 |
| `container_cpu_usage_seconds_total`, `container_cpu_cfs_periods_total`, `container_cpu_cfs_throttled_periods_total`, kubelet이 내면 `container_pressure_cpu_waiting_seconds_total`(라벨 `namespace`·`pod`·`container`와, 노드를 담은 `node` 또는 `instance`), `node_cpu_seconds_total` 또는 `system_cpu_time_seconds_total{cpu,state}`, `node_pressure_cpu_waiting_seconds_total` | kubelet의 cAdvisor, node-exporter 또는 hostmetrics | AI의 노드 이웃(`get_node_metrics`의 `node`): 코어, CPU 걸림, CPU를 기다린 시간, CPU별 사용 비율 |
| `kubelet_volume_stats_used_bytes`·`capacity_bytes`·`available_bytes` | kubelet `/metrics` — CSI 드라이버가 볼륨 통계를 내야 합니다(hostPath·local-path는 내지 않아 N/A) | 스토리지 분석 |
| `DCGM_FI_DEV_GPU_UTIL`, `DCGM_FI_DEV_FB_USED`·`FB_FREE`, `DCGM_FI_DEV_MEMORY_TEMP`, 또는 dcgm-exporter 4.9.0의 이름 `DCGM_FI_DEV_GPU_UTIL_RATIO`(0~1 비율, 퍼센트로 표시)·`DCGM_FI_DEV_FB_USED_BYTES`·`FB_FREE_BYTES`(바이트, MiB로 표시)·`DCGM_FI_DEV_MEMORY_TEMP_CELSIUS` | NVIDIA DCGM exporter | GPU 화면 |
| `nginx_ingress_controller_request_duration_seconds_bucket` | ingress-nginx 컨트롤러 | Ingress 드로어 지연(P50/P95/P99) |
| OpenCost가 내는 지표 | OpenCost(§4) | 비용 |

**노드 드로어의 노드별 값**: node-exporter 시리즈의 `instance`가 **노드 이름이나 노드 주소(InternalIP·ExternalIP)**일 때만 그 노드의 값을 고릅니다. 포트는 붙어 있어도 되고 없어도 됩니다.

- 아래 두 차트의 기본값 `instance=<노드 IP>:9100`은 그대로 조건에 맞습니다.
- 그 밖의 형식(예: node-exporter 파드 IP)이면 노드 드로어의 카드와 24시간 추세가 비어 보이며, 다른 노드의 값으로 대신 채우지 않습니다. 이때는 scrape 설정의 `relabelings`로 `instance`를 노드 이름(`__meta_kubernetes_pod_node_name`)으로 바꾸세요.
- 디스크·네트워크 I/O는 그 노드의 장치를 합친 값입니다(`device!="lo"`, node-exporter node-mixin과 같은 방식).
- 대시보드처럼 클러스터 전체를 합산하는 값에는 영향이 없습니다.

**node-exporter 대신 OpenTelemetry `hostmetrics`**: 노드 질의는 모두 "node-exporter 식 `or` hostmetrics 식" 형태라서 저장소에 있는 쪽의 값이 나옵니다(둘 다 있으면 node-exporter).
어느 쪽을 쓸지 고르는 설정은 없습니다. hostmetrics를 쓸 때는 다음을 맞추세요.

- **이름**: Prometheus식 이름 변환 결과를 그대로 씁니다.
  - `system_cpu_time_seconds_total{state}`와 `system_cpu_logical_count` — CPU 사용률 = 1 − 유휴 초 ÷ 논리 CPU 수(node-exporter와 같은 계산)
  - `system_memory_usage_bytes{state="used"}`와 `system_memory_limit_bytes`
  - `system_filesystem_usage_bytes{mountpoint="/",state}`
  - `system_cpu_load_average_1m`
  - `system_network_io_bytes_total{direction,device}`
  - `system_disk_io_bytes_total{direction,device}`
  - OTel `prometheus_remote_write` exporter(0.162 이전 이름은 `prometheusremotewrite`)와 Prometheus의 OTLP 수신은 기본으로 이 이름을 씁니다.
  - VictoriaMetrics에 OTLP로 보낼 때는 `-opentelemetry.usePrometheusNaming`을 지정해야 합니다(기본값은 점으로 구분된 이름 그대로).
- **`system.memory.limit` 켜기**(기본 꺼짐): 메모리 사용률은 `used ÷ limit`입니다.
  - 수신기의 MemAvailable 게이트(0.137부터 기본 켬) 덕분에 `used` = 전체 − MemAvailable이 되므로, node-exporter의 `1 − MemAvailable/MemTotal`과 같은 값입니다.
  - state 값을 모두 더해도 전체가 되지 않으므로 합계로 나누지 않습니다.
- **노드 레이블 `k8s_node_name`** = 노드 이름: 리소스 속성 `k8s.node.name`(downward API `spec.nodeName`)을 레이블로 바꿉니다.
  - `prometheus_remote_write`: `resource_constant_labels.included: [k8s.node.name]`
  - Prometheus OTLP: `promote_resource_attributes`
- **수집기 버전을 올린 직후**: 버전을 올린 뒤 몇 분(조회 창, 기본 5분) 동안 같은 시리즈가 두 벌 존재합니다.
  - 수집기 버전이 레이블 `otel_scope_version`에 들어가고, 멈춘 수집기는 종료 표시를 보내지 않기 때문입니다.
  - Kubeast의 노드 질의는 `max without (otel_scope_name, otel_scope_version)`로 한 벌만 셉니다.
  - `sum`을 직접 쓰는 대시보드와 알림 규칙도 같은 방식으로 바꾸세요. dev에서 0.162.0 → 0.163.1로 올릴 때 7분 동안 합계가 2배로 나왔습니다.
- **호스트 읽기**: 호스트 `/`를 `root_path: /hostfs`에 읽기 전용으로 마운트합니다(opentelemetry-collector 차트의 hostMetrics 프리셋과 같음).
  - 네트워크 값은 `hostNetwork: true`일 때만 노드 인터페이스의 값입니다. 그렇지 않으면 수집기 파드 자신의 트래픽이 되므로 `network` 스크레이퍼를 끄세요. Kubeast는 그 칸을 숨깁니다.
  - 디스크는 node-exporter의 기본 제외 대상(파티션·loop·ram)과 같은 장치를 뺍니다.
- **예시**: [`deploy/kind/hostmetrics-collector.yaml`](../../deploy/kind/hostmetrics-collector.yaml)(contrib 0.166.0, `scripts/kind-hostmetrics.sh`).

**AI 도구가 추가로 읽는 경로**: Prometheus 찾기 도구는 질의와 같은 저장소, 같은 클러스터 범위에서 다음 경로를 읽습니다. 모두 GET이므로 Grafana 데이터소스 프록시로도 읽을 수 있습니다.

- `/api/v1/label/__name__/values`·`/api/v1/labels`·`/api/v1/label/<이름>/values` — `start`·`end`는 늘 최근 1시간처럼 지정하고, 여러 클러스터가 쓰는 저장소면 `match[]`에 클러스터 레이블을 넣습니다.
- `/api/v1/metadata` — 없으면 이름만 씁니다.
- `/api/v1/rules` — VictoriaMetrics는 조회 쪽에 `-vmalert.proxyURL`이 있을 때만 읽습니다. 없으면 "이 저장소는 규칙을 주지 않는다"고 답합니다(위 VictoriaMetrics 절 참고).
- `/api/v1/targets` — 클러스터 전용 저장소일 때만 읽습니다. 여러 클러스터가 쓰는 저장소, 목록이 빈 저장소, 그 API가 없는 저장소는 `up` 지표로 대신합니다.

### 예시

- **prometheus-community/prometheus 차트** — [`prometheus-values.yaml`](../../deploy/examples/target-cluster/prometheus-values.yaml).
  - 서버 Service는 레이블로 찾으므로 Namespace나 포트(기본 80)와 관계없이 찾습니다.
  - 예시는 Read 프록시 값(`cluster-values.yaml`의 `viewerProxyServices`)과 맞추려고 포트를 9090으로 둡니다.
  - 기본 수집 작업(cAdvisor·kubelet·kube-state-metrics·node-exporter)에 OpenCost를 추가합니다.

  ```bash
  helm install prometheus prometheus-community/prometheus --version 29.49.0 \
    -n monitoring --create-namespace -f deploy/examples/target-cluster/prometheus-values.yaml
  ```

- **kube-prometheus-stack** `92.3.0`: operator가 만드는 `prometheus-operated`(레이블 `operated-prometheus=true`, 포트 9090)를 레이블로 찾으므로, 어느 Namespace에 설치해도 찾을 수 있습니다.
  - 레이블과 포트는 Prometheus Operator v0.94.1 소스에서 확인했습니다.
  - 지표도 기본 ServiceMonitor로 모두 수집됩니다(렌더로만 확인).
  - 한 Namespace에 Prometheus 리소스가 여럿이면 `prometheus-operated`가 그 파드를 모두 고르므로 질의가 이쪽저쪽으로 갑니다. 읽을 쪽의 Service를 직접 지정하거나(예: `monitoring/<릴리스>-kube-prometheus-prometheus:9090`) 그 Service에 `kubeast.io/prometheus=true`를 붙이세요.

### 확인

```bash
kubectl --context <cluster> get svc -A | grep -i prometheus      # 이름에 prometheus, 9090
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/-/healthy"
kubectl --context <cluster> get --raw "/api/v1/namespaces/monitoring/services/prometheus-server:9090/proxy/api/v1/query?query=count(container_cpu_usage_seconds_total)"
```

Kubeast에서 Admin → Clusters → 편집 → Prometheus의 "연결 확인"을 누르면 `클러스터 안에서 찾음: <ns>/<service>:<port>`가 표시됩니다.
Read 사용자에게도 열어 주려면 이 주소를 §1의 `viewerProxyServices`에 적으세요.

## 4. OpenCost (비용)

- **Kubeast가 찾는 방법**: 이름에 `opencost`가 들어간 Service 중 **포트 9003**인 것을 `opencost`·`kubecost`·`monitoring`·`cost` Namespace에서 찾고, `/healthz`로 확인합니다.
  - 찾은 결과는 10분, 찾지 못한 결과는 5분 동안 기억합니다.
  - Prometheus Service(§3)와 같은 규칙으로 API 서버 프록시를 거쳐 읽습니다. 리다이렉트는 자기 프록시 경로 안에서만 따라가고, OpenCost가 직접 쓴 401·403은 502입니다.
- **조건**: OpenCost는 Prometheus를 읽고, Prometheus는 OpenCost의 `/metrics`를 다시 수집해야 합니다. OpenCost가 내보내는 가격·클러스터 지표를 할당 계산에 쓰기 때문입니다.
- **예시**: [`opencost-values.yaml`](../../deploy/examples/target-cluster/opencost-values.yaml) — §3 예시의 Prometheus를 읽도록 맞춘 값입니다.

  ```bash
  helm install opencost opencost/opencost --version 2.5.35 \
    -n opencost --create-namespace -f deploy/examples/target-cluster/opencost-values.yaml
  ```

- **확인**: Prometheus에서 `up{job="opencost"}`가 1이고, Kubeast 비용 페이지 상단에 `OpenCost <ns>/<service>:<port>`가 보이면 됩니다.
  - 단가는 OpenCost가 정하며, 클라우드에서는 가격 API를, 그 밖의 환경에서는 기본 단가를 씁니다.

## 5. 정책 보고서 (PolicyReport)

`wgpolicyk8s.io/v1alpha2`의 PolicyReport·ClusterPolicyReport CRD와 그 보고서를 만드는 도구가 있어야 합니다. Kubeast는 보고서를 읽기만 합니다.

- **Kyverno**: [Kyverno 차트](https://kyverno.io/docs/installation/methods/) `3.10.0`(Kyverno 1.20.0)가 CRD와 보고서를 만듭니다.
  - 보고서 읽기 권한을 기본 `view` 롤에 집계하므로 Read 역할도 보고서를 읽을 수 있습니다.
  - 보고서는 정책이 있어야 생기므로 Audit 정책 몇 개로 시작하세요.
  - 개발용 값과 정책 예시는 [`deploy/kind/kyverno-values.yaml`](../../deploy/kind/kyverno-values.yaml)·[`kyverno-policies.yaml`](../../deploy/kind/kyverno-policies.yaml)에 있습니다.
- 같은 CRD를 쓰는 다른 도구의 보고서도 읽을 수 있지만, 검증은 Kyverno로만 했습니다.
- **Trivy Operator**는 PolicyReport가 아니라 자기 CRD(`aquasecurity.github.io`의 이미지 스캔 보고서·ConfigAuditReport 등)에 씁니다. Trivy 문서는 이를 PolicyReport로 바꿔 주는 `trivy-operator-polr-adapter`를 안내합니다(`wgpolicyk8s.io/v1alpha2`가 기본이며, 대신 OpenReports 출력을 켜면 Kubeast는 아무것도 읽지 못합니다). 그 보고서는 Trivy 보고서의 소유자에 대한 것이므로, Deployment 상세 창은 자기 행·Pod 행과 함께 실행 중인 Pod가 속한 ReplicaSet의 행을, CronJob 상세 창은 실행 중인 Pod가 속한 Job의 행을 보여 줍니다. Trivy Operator 0.36.1과 어댑터 0.11.5를 읽어 쓴 것이며 클러스터에서는 검증하지 않았습니다.
- 레이블로 리소스를 고르는 결과(`resourceSelector`, 또는 보고서의 `scopeSelector`)는 레이블이 맞는 개체마다 그 상세 창에 붙습니다. 이를 위해 상세 창이 개체의 레이블을 사용자 권한으로 읽으며, 읽을 수 없으면 그 결과를 맞춰 보지 못했다고 알려 줍니다.
- 네임스페이스 개체의 상세 창과, 그 네임스페이스로 좁힌 Policy Reports 화면·AI의 `policy_reports`는 ClusterPolicyReport가 그 개체에 대해 담은 결과도 보여 줍니다. 사용자 권한으로 분당 한 번까지 읽습니다. 사용자가 읽을 수 없거나 네임스페이스 한정 권한이면 그 결과가 나열되지 않았다고 알려 줍니다.
- **확인**: `kubectl --context <cluster> get policyreports -A`

## 6. GPU·DRA

| 구성 요소 | Kubeast가 보는 것 | 쓰는 화면 |
| --- | --- | --- |
| NVIDIA device plugin | 노드의 `nvidia.com/gpu`·`nvidia.com/mig-*` 자원(공유 설정이 `renameByDefault`면 `nvidia.com/gpu.shared`·`nvidia.com/mig-*.shared`)을 더한 값(어느 장치든 GPU 하나로 셉니다). 사용 중은 `kubectl describe node`가 Allocated resources에 더하는 값(그 노드의 Succeeded·Failed 아닌 Pod의 요청)이고, 노드가 정해지지 않은 Pod의 요청은 따로 보여 줍니다. DaemonSet `nvidia-device-plugin-daemonset`(`kube-system`·`gpu-operator`·`nvidia-gpu-operator`) 또는 `kube-system/nvidia-device-plugin`, 또는 helm 차트의 `nvdp-nvidia-device-plugin`(릴리스 `nvdp`)이 `nvidia-device-plugin`(README) 또는 `nvidia`(Amazon EKS 안내) 네임스페이스에 — 어느 것도 없으면 "찾지 못함"이고 비정상이 아닙니다 | GPU 수·할당, 플러그인 상태 |
| GPU Feature Discovery | 노드 라벨 `nvidia.com/gpu.product`·`gpu.memory`(MiB 단위 숫자, 화면에는 단위를 붙여 보임)·`mig.strategy`(`single`·`mixed`면 MIG 사용, `none`이거나 라벨이 없으면 미사용)·`cuda.driver-version.*` 또는 예전 `cuda.driver.*`(드라이버 버전)·`cuda.runtime-version.*` 또는 `cuda.runtime.*`(CUDA 버전)·`gpu.family`·`gpu.compute.*` | GPU 모델·메모리, Node 상세 창 |
| AMD device plugin(ROCm `k8s-device-plugin`, AMD GPU Operator) | 노드의 `amd.com/gpu` 자원과, `mixed` 이름 전략이면 파티션 방식 이름 `amd.com/<compute>_<memory>`(`amd.com/cpx_nps4`·`amd.com/spx_nps1` 등) — 장치 하나가 GPU 하나이고 NVIDIA와 같은 규칙으로 셉니다. DaemonSet `kube-system/amdgpu-device-plugin-daemonset`(매니페스트)·`kube-system/amd-gpu-device-plugin-daemonset`(차트 `amd-gpu`), 또는 플러그인 이름을 DeviceConfig 이름으로 짓는 GPU Operator는 `kube-amd-gpu`의 DaemonSet 목록 한 번에서 `default-device-plugin`(Helm 차트가 만드는 DeviceConfig `default`), 없으면 `gpu-operator-device-plugin`(예시의 DeviceConfig), 없으면 `-device-plugin`으로 끝나는 나머지 중 이름순 첫째 | GPU 수·할당, 플러그인 상태 |
| AMD node labeller | 노드 라벨 `amd.com/gpu.product-name`·`gpu.vram`·`gpu.driver-version`·`gpu.family` — 또는 `beta.amd.com/gpu.*` 사본, 노드의 GPU가 서로 다르면 `amd.com/gpu.<이름>.<값>` | GPU 모델·메모리·드라이버, Node 상세 창 |
| Intel GPU plugin | 노드의 `gpu.intel.com/i915`·`gpu.intel.com/xe` 자원을 NVIDIA와 같은 규칙으로 셉니다. `gpu.intel.com/monitoring`(`i915_monitoring`·`xe_monitoring`)과 v0.32까지 플러그인의 `millicores`·`memory.max`·`tiles`는 장치가 아니라 세지 않습니다. DaemonSet `default` 또는 `kube-system`의 `intel-gpu-plugin`(kustomize 기본)·`inteldeviceplugins-system/intel-gpu-plugin-gpudeviceplugin-sample`(예제·차트 이름의 GpuDevicePlugin인 오퍼레이터) | GPU 수·할당, 플러그인 상태 |
| Intel NFD 규칙 | 노드 라벨 `gpu.intel.com/product`·`gpu.intel.com/family`(메모리·드라이버 라벨 없음) | GPU 모델, Node 상세 창 |
| time-slicing 설정 | `gpu-operator`·`nvidia-gpu-operator`·`kube-system`의 ConfigMap `time-slicing-config`·`nvidia-plugin-configs`·`time-slicing`. 거기 없으면 NVIDIA device plugin을 찾은 Namespace에서 NVIDIA 문서가 쓰는 이름 — `gpu-operator`·`nvidia-gpu-operator`면 `time-slicing-config-all`·`time-slicing-config-fine`(GPU Operator 예시), `nvidia-device-plugin`·`nvidia`면 `nvidia-plugin-configs`(device plugin 차트 README) — 을 묻습니다. 이것은 GPU Feature Discovery 라벨이 GPU를 나눠 쓴다고 하거나 그 라벨이 붙은 NVIDIA GPU 노드가 없을 때만 묻습니다. ConfigMap이 없어도 NVIDIA GPU 노드의 `nvidia.com/gpu.replicas`가 1보다 크면 사용으로 봅니다(그 노드의 `nvidia.com/gpu.sharing-strategy`가 다른 방식(`mps`)이면 아님) | 시분할 사용 여부, ConfigMap과 replicas |
| DCGM exporter | §3 표의 `DCGM_FI_DEV_*` 지표와 라벨 `UUID`(또는 `uuid`)·`hostname`(dcgm-exporter 4.6.0 전에는 `Hostname`)·`gpu`·`modelName`, GPU를 쓰는 Pod는 스크레이프가 이름을 바꿨으면(`honor_labels: false`이고 대상에 자기 `pod` 라벨이 있을 때) `exported_pod`·`exported_namespace`, 아니면 `pod`·`namespace`. GPU Dashboard는 GPU를 요청한 Pod이거나 할당된 ResourceClaim이 예약된 Pod(DRA)일 때만 GPU의 Pod 이름을 보여 주므로, 쉬는 GPU에 붙은 exporter 자기 Pod 이름은 나오지 않습니다. 지표는 dcgm-exporter 4.9.0 전 이름과 4.9.0 이름(DCGM 4.7의 이름, 바이트와 0~1 비율)을 둘 다 읽어 옛 단위(퍼센트·MiB·°C)로 바꾸고, 두 이름의 라벨이 같으면 옛 이름 시리즈를 읽으므로 어느 판의 exporter든, 두 판의 GPU가 섞여 있든 숫자가 같습니다 | 사용률·메모리·온도, GPU Pod별 사용률 |
| DRA | `resource.k8s.io`(1.34+ v1, 1.32–1.33 v1beta2/v1beta1, 1.31 v1alpha3) — API 탐색으로 버전 선택. 네 종류의 목록과 실시간 갱신(watch), 상세 창용으로 ResourceClaim(Used By·Device Allocations)과 그 Namespace의 Pod(Using Pods·Related ResourceClaims)를, GPU Dashboard용으로 ResourceClaim의 `status.reservedFor` Pod을 사용자로 읽습니다 — `view`와 `kubeast:cluster-reader`가 덮습니다 | DeviceClass·ResourceClaim·ResourceClaimTemplate·ResourceSlice |

NVIDIA GPU Operator를 쓰면 위 구성 요소가 한 번에 설치됩니다. 회사는 Kubernetes "Schedule GPUs"가 드는 셋이며, 다른 가속기(`habana.ai/gaudi`·`aws.amazon.com/neuron` 등)는 GPU로 세지 않고, 사용률·메모리·온도는 NVIDIA DCGM exporter에서만 읽습니다. 이 절은 코드를 기준으로 썼으며, 실제 GPU 클러스터에서는 검증하지 않았습니다. 위의 수·라벨·지표 라벨은 `nvidia.com/gpu`·`nvidia.com/mig-1g.5gb`를 확장 자원으로 받은 kind 노드와 대역 exporter로(e2e `number-check-gpu.spec.ts`), AMD·Intel은 그 자원과 라벨을 받은 kubelet 없는 Node 객체 2개로 확인합니다(e2e `number-check-gpu-vendors.spec.ts`).

- **확인**: `kubectl describe node <node>`(Allocated resources), `kubectl get node <node> --show-labels`, Prometheus에서 `DCGM_FI_DEV_GPU_UTIL`(dcgm-exporter 4.9.0부터는 `DCGM_FI_DEV_GPU_UTIL_RATIO`)과 그 라벨.

## 7. 있으면 보여 주는 API

CRD가 없으면 Kubeast는 빈 목록과 "설치 안 됨"(`X-Kubeast-Not-Installed`)으로 답합니다.

| 화면 | 있어야 하는 것 |
| --- | --- |
| VerticalPodAutoscalers | `autoscaling.k8s.io/v1` CRD. 추천값은 VPA recommender가 채웁니다. MinReplicas·OOMSeconds 열과 startup boost·OOM·메모리 집계 필드는 vertical-pod-autoscaler 1.7.0 이상의 CRD(`vpa-v1-crd-gen.yaml`)가 있어야 하고, 그보다 옛 CRD면 "-"로 보입니다 |
| Gateway API | `gateway.networking.k8s.io/v1` CRD(GatewayClass·Gateway·HTTPRoute 등)와 구현체 |
| Gateway 정책 | 라벨 `gateway.networking.k8s.io/policy`가 붙은 CRD(GEP-713), 또는 기본 목록 — BackendTLSPolicy, Envoy Gateway(`gateway.envoyproxy.io`의 BackendTraffic·ClientTraffic·Security·EnvoyPatch·EnvoyExtension Policy), Istio(AuthorizationPolicy·RequestAuthentication·PeerAuthentication·Telemetry·WasmPlugin·EnvoyFilter·DestinationRule). 읽기 그룹은 Gateway API 자체 정책 종류를 `kubeast:cluster-reader`로 읽습니다. 다른 구현체의 종류는 그 설치본의 `aggregate-to-view` ClusterRole이나 커스텀 역할이 있어야 하며, 없으면 화면에 거절로 표시됩니다. 기본 목록은 Envoy Gateway 1.5와 Istio 1.28의 CRD에서 읽었고, Envoy Gateway 1.10.0도 같은 다섯 종류입니다. Istio 1.32에 새로 생긴 TrafficExtension(`extensions.istio.io`)은 목록에 없으므로 `gatewayApi.policyKinds`에 `extensions.istio.io/trafficextensions`를 더하세요. kgateway의 TrafficPolicy·ListenerPolicy·BackendConfigPolicy(`gateway.kgateway.dev`)는 GEP-713 라벨이 붙어 있어(kgateway 2.5.2) 값 없이 찾습니다. 대상 열은 `targetRefs`(또는 `targetRef`)와 `targetSelectors`를 읽습니다. `targetSelectors`는 Envoy Gateway·kgateway가 종류 하나의 객체를 라벨로 고르는 칸이며, 그 대상은 종류와 kubectl이 쓰는 꼴의 라벨 셀렉터로 보이고, 모든 Namespace에 닿으면 앞에 `*/`, Namespace 셀렉터로 고른 Namespace에 닿으면 그 셀렉터와 `/`가 붙습니다 |
| Admission Policies | ValidatingAdmissionPolicy(`admissionregistration.k8s.io/v1`), MutatingAdmissionPolicy(`admissionregistration.k8s.io/v1`) — 이 API를 제공하지 않는 클러스터는 "설치 안 됨". Read 그룹은 `kubeast:cluster-reader`로 정책과 바인딩을 읽습니다. 이 권한은 2026-10-22에 추가되었고 `view`에는 없으므로, 그 전에 RBAC를 적용한 클러스터는 다시 적용하세요 |
| Ingress 드로어 지연 | 지표를 켠 ingress-nginx 컨트롤러(차트 값 `controller.metrics.enabled`·`controller.metrics.serviceMonitor.enabled`, `controller.metrics.serviceMonitor.additionalLabels`에 kube-prometheus-stack이 고르는 라벨)와 §3의 `nginx_ingress_controller_*` 지표 수집. Ingress의 Namespace는 ingress-nginx 자체 대시보드처럼 `exported_namespace`에서 읽으므로, `honorLabels: true`로 수집하면 지연이 비어 보입니다. ingress-nginx는 2026년 3월에 은퇴했습니다. 저장소가 보관되어 새 릴리스와 보안 수정이 더 없으므로, 이미 쓰는 클러스터를 위한 것입니다 |
| NetworkPolicy 보기와 연결 확인(Pod·워크로드 드로어, AI 도구 `network_policy_check`) | 설치할 것은 없습니다. 로그인한 사람의 권한으로 NetworkPolicy·파드·Service·워크로드·Namespace를 읽습니다. 정책이 실제로 강제되는지는 네트워크 플러그인에 달려 있습니다(kind의 kindnet·Calico·Cilium은 강제합니다. 쓰는 플러그인을 확인하세요). 네임스페이스를 레이블로 고르는 규칙은 그 Namespace의 `get` 권한이 필요하며, 없으면 답이 알 수 없음입니다. Cilium(`cilium.io`)·Calico(`projectcalico.org`, API 서버가 없으면 `crd.projectcalico.org`)·network-policy-api(`policy.networking.k8s.io`) 정책은 디스커버리로 찾아 `list`로 개수를 셉니다(권한이 없으면 개수 모름). 평가하지는 않습니다 |
| Cluster View 파드 창의 RBAC 탭, AI 도구 `pod_rbac` | 설치할 것은 없습니다. 로그인한 사람의 권한으로 ServiceAccount, 파드 네임스페이스의 RoleBinding, ClusterRoleBinding과 거기 적힌 역할을 읽습니다(그 종류의 `get`·`list`, Read 그룹은 `kubeast:cluster-reader`가 줍니다). 클러스터가 거절한 것은 탭에 이름이 나오고 나머지는 그대로 보입니다. **확인**: `kubectl auth can-i --list --as system:serviceaccount:<네임스페이스>:<계정> -n <네임스페이스>`가 "광범위 포함"을 켠 탭의 합과 같습니다 |
| AI 도구 `gitops_status` | `applications.argoproj.io` CRD(Argo CD). 이 CRD는 Argo CD가 설치된 클러스터에만 있으므로, 중앙 Argo CD를 쓴다면 관리 클러스터에서 호출하세요. 없으면 도구가 unavailable로 답합니다. 권한 상한은 읽는 사람의 RBAC(`applications.argoproj.io` get/list)입니다 |

## 8. Kubernetes 버전 조건

이 절과 §15는 기능마다 클러스터 버전에 필요한 것을 적습니다. Kubeast가 시험하고 고치는 Kubernetes 버전은 [지원 정책](support-policy.md#kubernetes와-helm)에 있습니다.

| 기능 | 조건 |
| --- | --- |
| 재시작 없이 적용(Pod `resize` 하위 리소스) | API 서버 1.35 이상 |
| DRA 화면 | 1.31 이상(§6) |
| 업그레이드 준비 점검 | 대상 = 서버 마이너 + 1 (조건 없음) |
| 실시간 목록을 watch list로 열기(`sendInitialEvents`, API 서버의 `WatchList` 기능, 1.32와 1.34부터 기본 켜짐) | 없음: 이를 거절하는 API 서버(기본값으로 1.27~1.31과 1.33)는 422로 답하고, 받아들이고도 북마크를 보내지 않는 서버는 watch list 셋을 연달아, 2초가 됐을 때 마지막 1초 동안 이벤트가 없는 채로 남깁니다. 어느 쪽이든 k8s-service는 그 클러스터의 실시간 목록을 10분 동안 보통 watch로 연 뒤 다시 묻습니다. 확인: `kubectl get --raw '/api/v1/namespaces/default/configmaps?watch=1&sendInitialEvents=true&resourceVersionMatch=NotOlderThan&resourceVersion=0&allowWatchBookmarks=true&timeoutSeconds=1'`의 끝에 annotations에 `k8s.io/initial-events-end`가 있는 `BOOKMARK`가 옵니다 |

## 9. 노드 셸

노드 셸을 켜면(`nodeShell.enabled`, Admin 전용) Kubeast가 대상 클러스터에 Namespace `kubeast-node-shell`(Pod Security `privileged` 라벨)을 만들고, 선택한 노드에 특권 파드(hostPID·hostIPC·hostNetwork, 호스트 `/` 마운트)를 띄웁니다.

- 그 Namespace에서 특권 파드를 막는 정책(Kyverno·Gatekeeper 등)이 있다면 그 정책에 예외를 두어야 합니다.
- 노드가 이미지(`nodeShell.images`, 기본 `docker.io/library/busybox:1.38.0`)를 내려받을 수 있어야 합니다. 폐쇄망이라면 사내 미러 주소를 적으세요.
- 사용자는 그 클러스터의 Admin(cluster-admin)이어야 합니다.

셸 파드는 셸이 끝나면 지웁니다. 그 파드에는 라벨 `kubeast.io/node-shell-id`와, 연 k8s-service 파드를 적은 애너테이션 `kubeast.io/node-shell-owner`가 붙습니다. 그 k8s-service 파드가 셸 파드를 지우기 전에 죽으면(메모리 부족, 노드 잃음) 1~2분 뒤에 다른 k8s-service 파드가 셸을 연 사람으로, 셸이 쓴 것과 같은 이 Namespace 파드의 `get`·`delete`로 지웁니다. 45초 동안 데이터베이스에 노드 셸을 적지 못한 k8s-service 파드는 자기 노드 셸을 먼저 스스로 닫으므로, 쓰고 있는 셸을 다른 파드가 지우지 않습니다. 클러스터에 닿지 못하거나 그 삭제를 거절하면(그 사람의 바인딩이 지워짐) k8s-service는 로그 한 줄을 남기고 나중에 다시 해 보며, 파드는 늦어도 `nodeShell.timeoutSeconds`(3600초)에 끝나고 행은 그 150초 뒤에 더 해 보지 않고 지웁니다. Kubeast에서 지운 클러스터의 행은 바로 지우고, 그 클러스터의 노드 셸 파드는 deadline에 끝납니다. 노드 셸이 켜져 있을 때 데이터베이스가 행을 받지 못한 셸은 파드를 만들기 전에 거절합니다("node shell row not saved").

이 Namespace는 첫 셸 뒤에도 `privileged`인 채로 남습니다.

- Kubeast는 어느 클러스터에서든 `resource.node.shell`이 없는 사람이 그 안의 무엇이든 바꾸거나(파드, 워크로드, Namespace 객체) 그 안의 파드에 exec·attach하거나 로그 파일을 읽으면 화면, API, AI 도구, MCP에서 403으로 거절합니다. 읽기는 그대로입니다.
- 이 제한은 Kubeast의 것입니다. Kubeast는 이를 위해 대상 클러스터에 아무것도 설치하지 않고, Write 그룹의 `edit`은 클러스터 전체에 바인딩되어 있으므로, 쿠버네티스 자체는 그 그룹이나 클러스터를 직접 쓰는 사람이 그곳에 파드를 만드는 것을 계속 허용합니다. 다른 Namespace를 제한해 둔 클러스터에는 다음을 권합니다.
  - 노드 셸을 주는 그룹(`kubeast:admin`, 그 권한을 가진 커스텀 역할의 `kubeast:role:<이름>`)만 이 Namespace에 파드를 만들게 하는 어드미션 정책(ValidatingAdmissionPolicy, Kyverno, Gatekeeper).
  - 노드 셸을 쓰지 않으면 끄고(`nodeShell.enabled`) 이 Namespace를 지웁니다.

## 10. 컨테이너 안 로그 파일

Kubeast는 사용자 신원으로 `pods/exec`를 호출해 `ls`·`tail`만 실행합니다.

- 컨테이너 이미지에 `ls`·`tail`이 있어야 합니다(distroless 이미지는 422).
- Read 그룹이 이 기능을 쓰려면 `features.logFiles.namespaces`의 Namespace마다 `pods/exec` 바인딩이 있어야 합니다. 이 바인딩은 §1의 렌더(`templates/logfiles-rbac.yaml`)에 포함되어 있습니다.

## 11. 위생·업그레이드 점검의 폐기 API 항목

"폐기 예정 API를 아직 부른다" 항목은 API 서버의 `/metrics`(`apiserver_requested_deprecated_apis`)를 읽습니다.
여기에는 비리소스 URL 권한(`nonResourceURLs: ["/metrics"]`, `get`)이 필요하므로 cluster-admin(Kubeast Admin)으로 점검할 때만 값이 채워집니다. 권한이 없으면 그 항목만 수집 실패로 표시됩니다.

kube-proxy 설정 점검은 `kube-system`의 ConfigMap `kube-proxy`·`kube-proxy-config`를 읽습니다.

## 12. Argo CD 가드

Argo CD가 배포한 객체에 추적 어노테이션(`argocd.argoproj.io/tracking-id`, Argo CD 3.x 기본 추적 방식)이 있어야 배지와 경고가 붙습니다.
라벨 방식(`app.kubernetes.io/instance` 등)으로 추적하는 설치라면 `gitops.argocd.instanceLabel`에 그 키를 적으세요. Argo CD 자체는 대상 클러스터에 없어도 됩니다.
`mode: block`에서 가드는 쓰기 전에 대상을 그 사용자로 읽습니다(`get`, AI 도구로 한 종류를 모두 삭제할 때는 `list`). 객체를 바꿀 수는 있어도 읽을 수 없는 사람의 쓰기는 거부됩니다.

- **검증**: Argo CD 3.6.3 core 설치가 실제로 동기화한 Deployment(`scripts/kind-argocd.sh`, podinfo 차트 6.17.0)로 다음을 확인했습니다(e2e `argocd-real.spec.ts`).
  - 이 Deployment에 `<앱>:apps/Deployment:<NS>/<이름>` 어노테이션이 붙습니다.
  - Kubeast는 그 객체의 삭제·롤백을 409로 막고 `k8s.gitops.refuse` 행을 남깁니다.
  - 드로어에 배지가 뜹니다.
  - `gitops_status`는 그 Application을 kubectl과 같은 내용으로 읽습니다.

## 13. Alertmanager 또는 Grafana 알림 (Alerts 받은편지함 · 알림 → AI 조사)

받은편지함과 조사는 Alertmanager나 Grafana 알림이 보내는 웹훅으로 시작합니다. Kubeast는 알림 엔진을 설치하지 않고, 알림 규칙도 만들지 않습니다.

- **보내는 곳**: `POST <Kubeast 주소>/api/v1/alerts/webhook?cluster=<Kubeast 클러스터 ID>`
  - 클러스터 ID는 Admin → Clusters에 표시되는 ID입니다.
  - 클러스터마다 수신자(또는 `cluster` 값)를 따로 두세요.
- **인증**: `Authorization: Bearer <kubeast-secrets의 ALERT_WEBHOOK_TOKEN>`. 토큰은 차트가 만들고 업그레이드할 때도 유지합니다.
  - `secrets.existingSecret`을 쓴다면 그 Secret에 직접 넣어야 합니다.
  - 이 토큰은 어느 클러스터로도 보낼 수 있습니다. 한 클러스터의 Alertmanager 설정을 읽을 수 있는 사람은 다른 클러스터의 알림도 보낼 수 있습니다.
  - 클러스터마다 자기 토큰도 있습니다. 그 클러스터로만 보낼 수 있고, 공유 토큰을 알아낼 수 없습니다. `printf %s '<클러스터 ID>' | openssl dgst -sha256 -hmac '<ALERT_WEBHOOK_TOKEN>' -r | cut -d' ' -f1`
  - 기본값에서는 둘 다 받으므로 이미 설정한 수신자는 그대로 동작합니다. 수신자를 하나씩 클러스터 토큰으로 옮긴 뒤 `features.alertInvestigation.webhookClusterTokensOnly: true`를 켜면 공유 토큰을 거부합니다(401, 감사 `alert.webhook.refuse`, `after.reason: shared token refused`).
- **받은편지함**: 받은 알림은 심각도나 상태(울리는 중·해결됨)와 관계없이 Alerts 메뉴에 1건당 1행으로 남습니다. 클러스터·fingerprint·`startsAt`이 같으면 같은 알림으로 봅니다.
  - 해결 소식도 받아야 하므로 `send_resolved: true`(웹훅 기본값)로 두세요.
  - Alertmanager는 울리는 알림의 `endsAt`을 웹훅으로 보내지 않습니다. 그래서 마지막으로 받은 뒤 `features.alertInvestigation.inbox.staleAfterHours`(기본 8 — `repeat_interval`의 2배) 동안 새 소식이 없으면 "상태 확인 안 됨"으로 표시합니다.
  - 그 클러스터에 §14의 알림 저장소(`features.alertStore`)가 설정되어 있으면, 화면에 Alertmanager의 현재 상태(울리는 중·무음·억제·없음)도 함께 표시합니다.
- **조사 대상 알림**: `status=firing`이고 `severity` 라벨이 `features.alertInvestigation.severities`(기본 critical·warning)에 있는 알림입니다.
  - Alertmanager는 `repeat_interval`(기본 4h)마다 알림을 다시 보내지만, 클러스터·fingerprint가 같은 알림은 `dedupeHours`(기본 24) 안에 다시 조사하지 않습니다.
  - resolved 알림은 조사하지 않고 받은편지함의 해결 표시에만 씁니다.
- **`namespace` 라벨**: 있으면 조사가 그 Namespace로 한정됩니다(토큰의 `ns`). 없으면 클러스터 전체를 읽습니다.
- **Kubeast 쪽**: 다음이 필요합니다.
  - `features.alertInvestigation.enabled: true`. `auth.impersonation.enabled`·`ai.enabled`도 켜져 있어야 하며, 꺼져 있으면 차트 렌더가 실패합니다.
  - 모델 하나(기본 모델 또는 `model`)
  - 대상 클러스터의 §1 조사 신원 RBAC

```yaml
# Alertmanager v0.35.1 — 수신자 예시 (토큰은 파일로)
receivers:
  - name: kubeast
    webhook_configs:
      - url: https://kubeast.example.com/api/v1/alerts/webhook?cluster=prod-1
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/kubeast/token
```

- **Grafana 알림**: 웹훅 연락처(Contact point → Webhook)를 씁니다.
  - URL은 위와 같이 적습니다.
  - Authorization 헤더의 scheme은 `Bearer`, credentials에는 토큰을 넣습니다.
  - 알림 정책으로 클러스터마다 해당 연락처로 보내고, 규칙 레이블에 `severity`(필요하면 `namespace`도)를 넣으세요.
  - Grafana 13의 웹훅 본문(`version` "1")에도 Kubeast가 읽는 필드가 같은 이름으로 있어 그대로 받을 수 있습니다: `alerts[]`의 `status`·`labels`·`annotations`·`startsAt`·`fingerprint`, `externalURL`.
- **확인**: Kubeast Alerts 메뉴에 그 알림이 생기는지, Admin → Investigations에 조사 행이 생기는지 봅니다.
  - 심각도 필터에서 걸러진 알림은 조사 행이 생기지 않습니다.
  - 웹훅 응답 `{accepted, duplicate, filtered, skipped, capped, resolved, automatic_off, stored}`는 Alertmanager 로그에 남습니다.
  - 알림의 `generatorURL`과 메시지의 `externalURL`은 호스트가 있는 http·https 주소일 때만 저장합니다. 다른 값은 빈 값으로 저장하고, ai-service가 필드 이름과 scheme을 경고 로그에 남깁니다.
  - `max_alerts`는 두지 마세요(0 = 전부). Kubeast가 한 통의 알림을 전부 저장하고 새 조사는 한 통에 100개까지만 시작합니다. Alertmanager가 `max_alerts`로 자른 알림은 알림함에 오지 않습니다.
  - 개발용 전체 예시: [`deploy/kind/alertmanager.yaml`](../../deploy/kind/alertmanager.yaml)
  - Grafana 예시: `scripts/kind-grafana.sh`와 e2e `grafana.spec.ts`(연락처 시험으로 보낸 알림의 조사 확인)

## 14. 로그 저장소 (로그 검색)

Kubeast는 Loki의 `query_range`(AI의 `loki_query`는 메트릭 쿼리도 사용)·`labels`·`label/<이름>/values`·`patterns`·`index/stats`(AI의 미리 좁히기 `anomaly_rank`가 로그 검사 전에, `features.logSearch.queryMaxBytes`를 정하면 `loki_query`도)를 읽기만 합니다.
모두 GET이므로 Grafana 데이터소스 프록시로도 읽을 수 있습니다. Loki와 수집기는 설치하지 않습니다.

패턴(`loki_patterns`)을 쓰려면 Loki에 `pattern_ingester: enabled: true`가 있어야 하며, 없으면 그 도구만 "없음"으로 답합니다.
Loki는 최근 3시간치 중 창 안에서 30줄 이상 나온 패턴만 돌려줍니다.

미리 좁히기의 로그 검사(`anomaly_rank`):

- 먼저 `index/stats`로 기간과 그 앞 구간의 그 네임스페이스 스트림 양을 묻습니다. `features.anomalyRank.logMaxBytes`(10 GiB)를 넘거나 Loki가 그 API를 주지 않으면 두 검사 모두 못 함으로 적힙니다.
- `index/stats`가 줄을 하나도 세지 않으면 같은 두 구간을 `query_range`로 한 줄만 읽어 줄이 있는지 보고, 거기에도 줄이 없으면 두 검사 모두 못 함으로 적힙니다. 색인은 Loki의 ingester가 들고 있고 아직 flush하지 않은 줄을 빼고 세며, 한 프로세스로 도는 Loki(`-target=all`)는 ingester에 묻지 않으므로 최근 구간은 0으로 나올 수 있습니다(Loki `pkg/loki/modules.go`의 `setupAsyncStore`). 이 읽기는 그때만, 답 하나에 한 번, `maxQueries`가 남을 때 저장소 질의 하나로 합니다. 남은 것이 없으면 모양과 줄 수를 그대로 읽고, 거기에 줄이 안 보이면 오류 줄 수 검사는 못 함으로 적힙니다.
- 오류 모양 검사는 같은 스트림의 `patterns`를 두 구간에 걸쳐 읽습니다. Loki의 `level`이 error·fatal·critical이거나, level이 없고 모양에 `error`·`exception`·`fatal`·`panic`이 있으면 오류 모양으로 칩니다. 앞 구간의 패턴이 Loki에 없으면(위의 최근 3시간) 못 함으로 적힙니다.
- 오류 줄 수 검사는 `sum by (<컨테이너 라벨>) (count_over_time({…} |~ "(?i)(error|exception|fatal|panic)" [<기간>]))`를 기간 길이를 step으로 한 번 돌립니다. Loki가 구간 질의의 점을 step의 배수에 두므로 물을 구간도 그 배수로 하고, `offset`으로 세는 자리를 기간의 경계로 되돌립니다. 스트림에 `features.logSearch.labels`의 컨테이너 라벨이 있어야 합니다.
- 앞 구간에 오류 줄이 없는 컨테이너는 Loki에 그 구간의 줄이 있을 때만 새것입니다. 다른 컨테이너의 오류 줄, 어떤 level이든 패턴, 아니면 그 구간을 한 줄 읽는 `query_range` 한 번으로 보며, 마지막 것은 `maxQueries`가 남을 때만 합니다(`features.callGraph`를 켜고 세 저장소가 다 답하면 13부터, 색인이 줄을 세지 않으면 14부터). 못 보면 확인하지 않았다고 적습니다.
- 워크로드를 주면 두 검사 모두 파드 라벨로, 그 컨트롤러가 붙이는 이름의 파드만 봅니다: Deployment는 `<이름>-<pod-template-hash>-<5글자>`, ReplicaSet·DaemonSet은 `<이름>-<5글자>`, Job은 그것 또는 `<이름>-<인덱스>-<5글자>`, CronJob은 그 Job 이름 `<이름>-<예약 시각(분)>`(Kubeast의 실행 버튼이면 `<이름>-manual-<유닉스 초>`) 뒤에 같은 꼴, StatefulSet은 `<이름>-<순번>`이고, 긴 이름은 API 서버가 자르는 대로 자릅니다. 이름 앞부분이 같은 다른 워크로드(`cart`와 `cart-api`)는 빠지고, 지표 검사도 `pod` 라벨을 같은 규칙으로 맞춥니다.
- 로그 도구와 같은 문을 지납니다: `resource.pod.read`, 그 네임스페이스의 `get pods/log`, 노드 셸 네임스페이스는 `resource.node.shell`이 있는 사람만, 두 구간 합이 `features.logSearch.maxRange` 안. 답 하나가 사용자별 횟수 제한의 검색 한 번이고 `k8s.pod.logs.logql` 감사 행 하나입니다.

- **수집기**: 대상 클러스터의 컨테이너 로그를 Loki로 보내는 수집기가 있어야 합니다.
  - 라벨 이름이 `features.logSearch.labels`와 맞아야 합니다. 기본값은 Loki가 OTLP로 받은 로그에 붙이는 `k8s_cluster_name`·`k8s_namespace_name`·`k8s_pod_name`·`k8s_container_name`입니다.
    - 수집기 구성: OpenTelemetry Collector `file_log` + `container` 파서 또는 `k8sattributes`, `otlp_http` → Loki `/otlp`
    - 0.162 이전 이름인 `filelog`·`otlphttp`도 경고와 함께 아직 동작합니다.
  - Promtail이나 Alloy의 Kubernetes 탐색 방식을 쓴다면 `namespace`·`pod`·`container`로 바꾸세요.
  - Promtail은 2026-03-02에 지원이 끝났고(EOL), Grafana는 대신 Alloy를 권합니다. Promtail 차트는 스트림에 클러스터 라벨을 붙이지 않습니다(아래 **클러스터 라벨** 참고).
  - Grafana `k8s-monitoring` 차트(4.6)는 기본값으로 `namespace`·`container`는 스트림 라벨로 두고 `pod`는 structured metadata로 씁니다. 스트림 셀렉터는 structured metadata를 읽지 못합니다. `features.logSearch.labels.podInMetadata: true`(기본 꺼짐)로 두면 Pod·워크로드 검색이 셀렉터 뒤에서 Pod를 맞춥니다 — `{…} | pod="…"`. 워크로드를 준 좁히기(`anomaly_rank`)의 로그 점검은 여전히 셀렉터 안에서 맞춥니다.
- **클러스터 라벨**: Loki 하나에 여러 클러스터의 로그를 넣는다면 클러스터마다 다른 `k8s.cluster.name`(수집기의 resource 프로세서)을 붙이고, 그 값을 `features.logSearch.clusters`에 Kubeast 클러스터 ID와 짝지어 적으세요.
  - 여기에 적지 않은 클러스터에서는 검색을 쓸 수 없습니다.
- **클러스터별 저장소**: 로그가 다른 Loki에 있는 클러스터는 Admin → Clusters → 편집에서 그 저장소의 주소·인증·테넌트·레이블 값을 적습니다(쓸 수 있는 주소: §3). 이 값은 `features.logSearch.url`보다 우선합니다.
  - 라벨 이름은 배포 전체 설정과 같아야 하므로, 그 저장소의 수집기도 같은 라벨 이름으로 보내야 합니다.
  - 그 저장소의 호스트와 포트도 아래 네트워크 정책에 추가하세요.
- **클러스터 안 Loki를 API 서버를 거쳐**: 주소 대신 그 클러스터의 Loki Service를 `namespace/service:port[/path]`로 적습니다(API 서버가 TLS로 닿으면 이름 앞에 `https:` — `loki/https:loki-gateway:443`). Admin → Clusters → 편집의 **또는 클러스터 안 Service**(`PATCH`의 `log_search_service`)에 적거나, 저장소를 적지 않은 모든 클러스터에 쓰도록 `features.logSearch.service`에 적습니다. 순서는 클러스터의 주소, 클러스터의 Service, `features.logSearch.url`(적힌 클러스터), `features.logSearch.service`입니다.
  - Kubeast는 그 클러스터 API 서버의 `/api/v1/namespaces/<namespace>/services/<[https:]service:port>/proxy<path>/loki/api/v1/…`를 검색하는 사람으로, 테넌트(`X-Scope-OrgID`)를 붙여 읽습니다. API 서버는 `Authorization` 헤더를 넘기지 않으므로, 인증이 필요한 Loki는 주소로 읽고 Service와 인증을 같이 적으면 거절합니다.
  - 그 저장소에는 이 클러스터의 로그만 있다고 봅니다. 클러스터 레이블 값을 적었을 때만 클러스터 매처를 더합니다.
  - **권한**: `get pods/log`에 더해 Loki Namespace에서 이름이 `<service>:<port>`(`https:<service>:<port>`)인 `services/proxy`의 `get`. `edit`·`cluster-admin`에는 있습니다. Read 그룹에는 `viewerProxyServices`에 그 Service를 적고(`{namespace: loki, service: loki, port: 3100}`, TLS면 `https: true`) 그 클러스터에 그 템플릿을 렌더해 적용합니다(§1). Namespace 범위 부여는 묶지 않으므로 그 검색은 거절됩니다. Kubeast는 읽기 전에 이 답을 클러스터에 묻고 k8s-service 파드마다 최대 1분 기억합니다. 확인: `kubectl auth can-i get services/loki:3100 --subresource=proxy -n loki --as=<user> --as-group=kubeast:viewer`.
  - **네트워크**: API 서버가 Loki 파드의 포트에 닿아야 합니다. kind와 EKS VPC CNI는 닿습니다(EKS는 제어부 보안 그룹 → 파드 포트). 오버레이 CNI는 안 닿을 수 있고, Loki Namespace의 NetworkPolicy가 API 서버를 막으면 읽기마다 시간이 다 됩니다. k8s-service는 API 서버에만 닿으므로 `features.logSearch.egressCIDRs`는 필요 없습니다. `features.clusterStoreAllowedHosts`(§3)는 걸리지 않습니다. API 서버는 그 Service의 파드로만 보냅니다.
  - **차례**: 이 읽기는 API 서버에서 긴 요청이라 API 서버 자기 요청 한도와 60초 한도 밖이므로 Kubeast가 묶습니다. k8s-service 파드 하나가 한 클러스터 저장소에 한꺼번에 보내는 읽기는 `features.logSearch.proxy.concurrency`(8)까지이고, 한 클러스터에는 그 수 × k8s-service 파드 수까지 걸립니다. 차례를 `features.logSearch.proxy.queueSeconds`(10초)까지 기다린 뒤에는 `Retry-After`가 붙은 503("this cluster's log store is busy: …")으로 답하고, AI 로그 도구는 이를 `busy`로 읽습니다. `features.logSearch.timeout`은 차례를 잡은 때부터 셉니다. 편집 창의 연결 확인은 차례를 기다리지 않습니다. 차례가 모두 차 있으면 `available: false`와 `busy: true`로 답하고 저장소를 부르지 않습니다.
  - Loki의 `limits_config.query_timeout`은 `features.logSearch.timeout`보다 조금 길게 둡니다(기본 15초면 30초). 그 넘어는 아무도 기다리지 않습니다.
  - 클러스터 자신의 감사 로그에 읽기마다 사람 이름과 요청 경로가 남고, 그 경로에 질의와 검색 글이 들어 있습니다.
  - 확인: `kubectl get --raw "/api/v1/namespaces/loki/services/loki:3100/proxy/loki/api/v1/labels"`.
- **권한**: 사용자 신원으로 `get pods/log` 권한을 확인합니다. 범위는 그 Namespace이고, 전체 검색이면 클러스터 전체입니다.
  - 이 권한은 `view`·`edit`에 들어 있으므로 §1의 Read·Write 그룹이면 충분합니다.
  - Namespace 범위로 부여했다면 그 Namespace에 바인딩이 있어야 합니다.
  - k8s-service 파드마다 그 사람의 답을 최대 1분 기억하므로(위 화면과 같은 SelfSubjectAccessReview), 지운 바인딩은 그 1분 안에 로그 읽기를 막습니다.
- **네트워크**: k8s-service에서 Loki로 연결할 수 있어야 합니다. `networkPolicy`가 켜져 있고 포트가 443이 아니면 `features.logSearch.egressCIDRs`에 추가하세요.
- **Grafana를 거쳐**: §3과 같은 방식입니다.
  - 주소: `https://<Grafana>/api/datasources/proxy/uid/<Loki 데이터소스 UID>`
  - 인증: 서비스 계정 토큰
  - **테넌트는 비워 둡니다**. 데이터소스에 설정한 `X-Scope-OrgID`를 Grafana가 붙이고, Kubeast는 테넌트 칸이 비어 있으면 그 헤더를 보내지 않습니다.
- **AI 트레이스 읽기**(`features.traceStore`를 쓸 때): Kubeast는 Tempo의 다음 경로를 읽기만 합니다. 모두 GET이므로 Grafana 데이터소스 프록시로도 읽을 수 있습니다.
  - `/api/search`·`/api/v2/traces/<id>`·`/api/v2/search/tags`·`/api/v2/search/tag/<t>/values`·`/api/metrics/query_range`
  - 스팬의 **리소스 속성**에 클러스터 값(`k8s.cluster.name` — 수집기의 resource 프로세서)과 네임스페이스(`k8s.namespace.name` — `k8sattributes`)가 있어야 클러스터와 Namespace별로 거를 수 있습니다(값 = `features.traceStore.clusters`).
  - TraceQL 지표(`traces_metrics`)는 Tempo 3.x에서 기본으로 제공됩니다. 2.x에서는 metrics-generator `local-blocks`가 필요합니다.
  - 지표에서는 Tempo `query_frontend.query_end_cutoff`(기본 30초)와 step만큼 최근 구간이 빠집니다. 이 값은 `/status/config`에서 확인할 수 있습니다.
  - 읽기 권한은 로그 검색과 같이 사용자 신원의 `get pods/log`입니다.
  - 미리 좁히기의 트레이스 검사(`anomaly_rank`)는 기간과 그 앞 구간에 TraceQL 지표 질의 셋을 돌립니다: `{ kind = server } | count_over_time()`, 같은 질의에 `status = error`, `quantile_over_time(duration, .9)` — 모두 `by (resource.service.name)`.
    스팬에 span kind와 `service.name`이, 워크로드를 주면 리소스에 `k8s.pod.name`(위 로그 검사와 같은 파드 이름)이 있어야 합니다.
    step은 각 구간을 정분 경계에서 4~120칸으로 나누고, 구간 경계에 걸친 칸은 읽지 않습니다.
    TraceQL 지표가 없거나 두 구간 합이 `features.traceStore.maxRange`를 넘으면 못 함으로 적힙니다. 답 하나가 `k8s.traces.query` 감사 행 하나입니다.
- **AI 알림 읽기**(`features.alertStore`를 쓸 때): Kubeast는 알림 저장소의 `/api/v2/alerts`(매처 `filter`)와 `/api/v2/silences`를 GET으로 읽습니다.
  - 무음 쓰기를 켜면 아래 항목의 요청이 더해집니다.
  - 읽을 수 있는 저장소는 다음과 같습니다.
    - Alertmanager API v2
    - Grafana 데이터소스 프록시를 거치는 Alertmanager
    - Grafana 알림의 Alertmanager 호환 API(`/api/alertmanager/grafana/api/v2/…`). Grafana 13.2.4와 13.3.0에서 Viewer로 200 응답을 확인했고, `…/status`는 Viewer에게 403이라 쓰지 않습니다.
  - 여러 클러스터가 함께 쓰는 저장소라면, 알림마다 **클러스터 레이블**(기본 `cluster` — Prometheus `external_labels` 또는 Grafana 알림 규칙 레이블)이 있어야 그 클러스터의 알림만 골라낼 수 있습니다(값 = `features.alertStore.clusters`).
  - 확인: `curl -G <url>/api/v2/alerts --data-urlencode 'filter=cluster="<값>"'`.
- **트레이스 저장소·알림 저장소는 설치에 하나씩**: `features.traceStore.url`과 `features.alertStore.url`은 등록한 모든 클러스터가 함께 쓰는 주소 하나입니다. 로그 저장소와 달리 Admin → Clusters → 편집에서 클러스터마다 다른 저장소를 지정할 수 없습니다. 스팬이나 알림이 다른 저장소로 가는 클러스터는, 그 클러스터의 값을 붙여 이 저장소로 보내고 `clusters`에 그 클러스터를 적기 전까지 AI 트레이스·알림 읽기를 하지 않습니다.
- **무음 쓰기**(`features.alertStore.silences: true`를 쓸 때): `resource.alert.silence` 권한이 있는 사람이 Alerts 화면에서 무음을 만들거나 끝내면 Kubeast가 다음 요청을 보냅니다.
  - 만들 때: `POST /api/v2/silences`
  - 끝낼 때: `DELETE /api/v2/silence/<id>`
  - 대상: Alertmanager API v2 · Grafana 데이터소스 프록시 · Grafana 알림의 호환 API
  - 따라서 저장소 인증 정보에 무음 쓰기 권한이 있어야 합니다. Grafana라면 Editor 이상의 서비스 계정이 필요하며, Viewer로는 403을 받고 화면에 "저장소가 쓰기를 거부"가 표시됩니다.
  - 모든 무음에 `<clusterLabel>="<값>"` 조건이 붙으므로 그 클러스터의 알림만 멈추며, 기간은 최대 `silenceMaxHours`(168)입니다.
- **트레이스 링크**(`features.tracing`을 쓸 때): 로그 줄의 trace ID는 Loki 라벨에서 먼저 찾습니다.
  - 앱이 OTLP로 로그를 보내면 Loki가 trace ID를 구조화 메타데이터 `trace_id`로 줄과 함께 돌려주므로(Loki 3.x, 10-14 kind 실측) 따로 할 일이 없습니다.
  - 위 예시처럼 컨테이너 로그를 파일에서 읽는 수집기는 trace ID를 알 수 없으므로, 줄 내용(`trace_id=…` 등)에서 찾습니다.
    - 앱이 로그 문장에 trace ID를 쓰거나, 수집기에서 JSON 줄을 파싱해 값을 trace 필드로 옮기면 됩니다.
  - 트레이스 저장소(Jaeger·Tempo)는 브라우저가 링크로 여는 곳이므로 Kubeast와 직접 통신하지 않습니다.

```yaml
# OpenTelemetry Collector contrib 0.166.0 — 노드의 컨테이너 로그를 Loki로 (DaemonSet, /var/log/pods 읽기 전용 마운트)
receivers:
  file_log:
    include: [/var/log/pods/*/*/*.log]
    include_file_path: true
    operators:
      - type: container          # 경로에서 k8s.namespace.name·k8s.pod.name·k8s.container.name
processors:
  resource:
    attributes:
      - {key: k8s.cluster.name, value: prod-1, action: upsert}
exporters:
  otlp_http:
    endpoint: https://loki.example.com/otlp
service:
  pipelines:
    logs: {receivers: [file_log], processors: [resource], exporters: [otlp_http]}
```

- **확인**: Loki의 `/loki/api/v1/label/k8s_cluster_name/values`에 그 값이 보이는지, Kubeast에서 그 클러스터의 Pod 로그를 검색했을 때 줄이 나오는지 봅니다.
  - 개발용 전체 예시: `scripts/kind-logsearch.sh`(`deploy/kind/logsearch-*.yaml`)

## 15. Kubeast가 설치되는 클러스터

| 항목 | 조건 |
| --- | --- |
| Kubernetes 버전 | API 서버가 파드의 `preStop` `sleep`을 거절할 자리에서는 Helm이 아무것도 바꾸기 전에 차트가 렌더에서 멈춥니다(아래 파드 종료): 1.30 아래에서는 `podShutdown.preStopSeconds`가 0보다 크거나, 게이트웨이의 기다림(`gateway.preStopSeconds`, 또는 파드 IP로 보내는 AWS Application Load Balancer 뒤에서 25로 올린 `podShutdown.preStopSeconds`)이 0보다 크거나, `streams.enabled`가 켜져 있을 때, 1.33 아래에서는 `streams.enabled`와 `streams.preStopSeconds: 0`을 같이 둘 때입니다. `helm install`과 `helm upgrade`는 클러스터의 버전을 봅니다. `helm template`은 `--show-only`를 써도(`scripts/render-target-rbac.sh`) `--kube-version`을, 없으면 Helm 자체 기본값을 봅니다. Helm 4.0.0의 기본값은 v1.20.0, Helm 3.14 이하는 1.29 이하이므로 거기서는 클러스터의 버전을 넘깁니다 |
| 사용자 네임스페이스 | `podSecurity.hostUsers: false`(기본)를 쓰려면 Kubernetes 1.33 이상과 이를 지원하는 노드 커널(6.3 이상)이 필요합니다. 조건이 맞지 않으면 `true`. EC2 인스턴스처럼 DMI 표가 있는 호스트의 kind에서는 kind 노드 진입점이 `/kind/product_name`과 `/kind/product_uuid`를 `/sys/devices/virtual/dmi/id/product_name`·`product_uuid` 위에 묶고, 그 sysfs 위에 파일이 덮여 있는 동안 커널은 사용자 네임스페이스 안의 파드에 자기 sysfs를 주지 않습니다. 그래서 1.33과 6.3을 채워도 그 값으로 도는 차트의 파드가 `error mounting "sysfs" to rootfs at "/sys": … operation not permitted`로 ContainerCreating에 머뭅니다. 노드가 뜬 뒤, 그리고 노드가 다시 뜰 때마다 노드마다 두 파일을 umount하거나(`docker exec <노드> umount /sys/devices/virtual/dmi/id/product_name /sys/devices/virtual/dmi/id/product_uuid`, 그러면 노드는 호스트의 값을 읽습니다) `true`로 둡니다 |
| 파드 종료 | Kubernetes 1.30 이상: 차트의 Service 뒤 파드는(번들 PostgreSQL과 Redis는 빼고) 기본 `preStop` `sleep` 동작(1.30 베타·기본 켜짐, 1.34 GA)으로 SIGTERM 전에 `podShutdown.preStopSeconds`(5초) 기다리므로, 롤링 업데이트 중 Service를 거쳐 떠나는 파드로 새 연결이 가지 않습니다. 파드 IP로 보내는 로드 밸런서는 그 기다림이 끝난 뒤에도 몇 초 더 떠나는 파드로 새 요청을 보낼 수 있으므로, 그런 로드 밸런서 뒤에서는 게이트웨이의 기다림(`gateway.preStopSeconds`, 없으면 `podShutdown.preStopSeconds`)을 로드 밸런서가 그 파드에 새 요청을 그만 보낼 때까지보다 길게 둡니다(파드 IP로 보내는 AWS Application Load Balancer 뒤에서는 차트가 게이트웨이에 25초, 대상 그룹 등록 해제 지연 20초를 스스로 줍니다. 0.7.8에서 손으로 넣던 `podShutdown.preStopSeconds: 25`와 지연은 그대로 두어도 됩니다: [여러 대로 띄우기](high-availability.md#시작하기-전에), [0.7.7에서 0.7.8로 업그레이드](upgrade-0.7.8.md#3-바꿔야-하는-값)). `0`이면 기다리지 않습니다. `gateway.preStopSeconds`를 0보다 크게 두면 `podShutdown.preStopSeconds`와 상관없이 게이트웨이에 같은 `sleep`이 들어가므로 이것도 Kubernetes 1.30 이상이 필요합니다. `streams.enabled`를 켜면 `k8s-service-stream`은 `podShutdown.preStopSeconds`와 상관없이 같은 방식으로 `streams.preStopSeconds`(10초)를 기다리므로 Kubernetes 1.30 이상이 필요하고, 1.33 아래에서는 `streams.preStopSeconds`를 1 이상으로 둡니다(Kubernetes는 1.33부터 `sleep` 0을 받습니다) |
| 저장소 | 내장 PostgreSQL을 쓰면 PVC — 기본 StorageClass 또는 `postgresql.storageClassName` |
| 노출 | NodePort(기본)·LoadBalancer, 또는 Ingress 컨트롤러(`ingress.enabled`) |
| 앞단 프록시·로드 밸런서 | 유휴 시간 제한 30초 초과(AWS ALB 기본값은 60초). 조용한 동안 실시간 목록·터미널·노드 셸·로그 실시간 보기·AI 답은 25초마다, Helm 릴리스 스트림은 30초마다 무언가를 보내므로(WebSocket 핑, SSE 주석 줄) 열린 채 유지됩니다. 게이트웨이 자체는 이들에 600~3 600초를 줍니다 |
| NetworkPolicy | `networkPolicy.enabled`(기본 켬)는 NetworkPolicy를 지원하는 CNI(Calico·Cilium·EKS VPC CNI 네트워크 정책)에서만 효과가 있습니다 |
| 클러스터 안 Service로 나가는 연결 | 규칙의 주소를 Service의 ClusterIP와 맞춰 볼지 그 뒤의 파드와 맞춰 볼지는 Kubernetes가 CNI에 맡깁니다. EKS VPC CNI 네트워크 정책은 ClusterIP로(kube-proxy가 주소를 바꾸기 전에) 판단하므로, 파드 주소 범위를 열면 파드 IP로는 닿지만 Service 주소나 그 DNS 이름으로는 닿지 않습니다. 클러스터 안의 모델·LLM 게이트웨이(`networkPolicy.allowExternalEgressCIDRs`), 로그·트레이스·메트릭·알림 저장소(`features.*.egressCIDRs`), 녹화 저장소(`sessionRecording.egress`), OIDC 발급자(`auth.oidc.egress`), 감사 싱크(`audit.sinkEgress`)에 Service로 닿는다면 그 Service의 ClusterIP(`kubectl get svc <이름> -n <네임스페이스> -o jsonpath='{.spec.clusterIP}'`)나 클러스터의 서비스 주소 범위를 Service 포트와 함께 적으세요. 규칙을 그대로 적는 항목에서는 Service 자신의 `spec.selector`와 같은 라벨의 `podSelector`도 됩니다 |
| 콘솔 메트릭 수집 | `metrics.serviceMonitor`·`metrics.prometheusRule`을 켜려면 prometheus-operator CRD가 필요합니다([metrics.md](metrics.md)) |
| EKS 외부 클러스터·S3 | IRSA 롤(`aws.irsaRoleArn` 등) |
| 사설 CA·TLS를 가로채는 프록시 | `customCAs`에 적은 Secret·ConfigMap이 릴리스 네임스페이스에 먼저 있어야 합니다. 없으면 새 파드가 볼륨을 기다리느라 뜨지 않으며, 이전 파드는 계속 응답합니다 |

### AI 서비스가 밖으로 여는 연결

기본으로 ai-service는 공인 주소 어디로든 443(모델 공급자), tool-server는 어느 주소로든 443·6443(등록한 클러스터의 API 서버)으로 연결할 수 있습니다. `networkPolicy.aiEgress.allowListOnly: true`(기본 꺼짐)를 켜면 둘 다 적은 주소로만 나갑니다. 모델이 클러스터에서 읽은 글이 둘을 다른 곳으로 연결하게 할 수 없습니다.

- ai-service: `networkPolicy.allowExternalEgressCIDRs`에 부르는 모델 공급자·게이트웨이를 적습니다. Anthropic은 Claude API의 고정 주소를 공개합니다(`160.79.104.0/23`, `153.61.224.0/22`, IPv6 `2607:6bc0::/48` — platform.claude.com "IP addresses"). Claude Code(공급자 `claude-code`)도 같은 API로 가고 다른 연결은 보내지 않습니다(`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`). 고정 주소를 공개하지 않는 공급자는 직접 둔 프록시·게이트웨이를 거치게 하고 그 주소를 적습니다. NetworkPolicy는 이름이 아니라 주소로 맞춥니다.
- tool-server: `networkPolicy.aiEgress.clusterAPIs`(CIDR은 443·6443, `{cidr, port}`는 그 포트)와 `networkPolicy.apiserverCIDR`에 Kubeast에 등록한 모든 클러스터의 API 서버를 적습니다. AI의 kubectl이 tool-server에서 돌므로 이 클러스터의 것도 적습니다(`kubectl get endpoints kubernetes -n default`).
- EKS: API 서버 주소는 바뀝니다(공개 엔드포인트 IP가 옮겨 가고, 비공개 엔드포인트의 네트워크 인터페이스는 업그레이드 때 바뀜). 그래서 비공개 엔드포인트가 있는 VPC·서브넷 CIDR을 적고, /32로 적지 않습니다. 공개 엔드포인트만 있는 클러스터는 적을 고정 대역이 없습니다. 비공개 엔드포인트를 켜서 VPC로 닿게 하거나, 스위치를 끈 채 둡니다.
- IRSA를 쓰는 EKS(`aws.irsaRoleArn`, 또는 tool-server ServiceAccount의 `eks.amazonaws.com/role-arn` 주석): tool-server의 `aws-iam-authenticator`가 자격과 대상 롤을 받으려고 STS를 부릅니다. STS VPC 인터페이스 엔드포인트(`com.amazonaws.<region>.sts`, 비공개 DNS 켬, 리전 STS)를 만들고 그 서브넷을 `networkPolicy.aiEgress.stsEndpoints`에 적습니다(`{cidr, port: 443}`, CIDR만 적으면 443). 롤을 S3(세션 기록, 감사 싱크)에만 쓰고 EKS 클러스터를 등록하지 않는 설치는 `aws.irsaRoleArn`(tool-server에도 붙음) 대신 `serviceAccounts.k8sService.annotations`·`serviceAccounts.authService.annotations`로 그 서비스에만 롤을 줍니다. 그러면 STS 항목을 묻지 않습니다. 차트는 어떤 클러스터가 등록될지 모르므로, tool-server에 롤이 있으면 늘 이 항목을 묻습니다.
- 스위치를 켰는데 `networkPolicy.enabled`가 꺼져 있거나, 두 목록 중 하나가 비어 있거나, tool-server에 IRSA 롤이 있는데(`aws.irsaRoleArn`, 또는 `serviceAccounts.toolServer.annotations`의 role-arn 주석) `stsEndpoints`가 비어 있으면 차트가 이유를 말하고 멈춥니다.
- 목록이 바꾸지 않는 것: DNS·데이터베이스·콘솔 자체 서비스는 전처럼 열려 있습니다. 외부 데이터베이스(`postgresql.enabled: false`)면 ai-service를 포함한 모든 데이터베이스 클라이언트가 데이터베이스 포트로는 어느 주소로든 나갑니다.

목록이 모자라면 멈추는 것: 적지 않은 모델의 AI 답은 두 채팅 모두 공급자 오류("응답하지 않음")로 끝나고, Admin → AI Models의 Test와 알림 조사도 같은 이유로 실패합니다. API 서버를 적지 않은 클러스터의 AI 도구는 kubectl 시간 초과로 실패하고, 그 클러스터의 화면은 그대로 돕니다(k8s-service는 막지 않음). STS 엔드포인트가 없으면 tool-server가 AWS 자격을 못 받아 모든 EKS 클러스터의 AI 도구가 실패합니다. 어느 쪽이든 화면은 답 안의 그림을 불러오지 않습니다. AI가 쓴 글의 그림은 읽는 사람이 여는 링크입니다.

### Kubeast 자체 Namespace에 누가 닿는가

릴리스 네임스페이스에는 로그인을 서명하는 키(`kubeast-auth-keys`), 등록한 클러스터의 자격 증명(`cluster-kubeconfig-<id>`), 차트의 Secret이 있습니다. 이것을 읽은 사람은 등록된 모든 클러스터에서 전역 관리자로 행동할 수 있습니다.

- **이 클러스터의 역할은 이 클러스터 전체에 대한 쿠버네티스 권한입니다.** Write는 `kubeast:operator`로 동작하고, 차트가 이 그룹을 클러스터 전체에 `edit` ClusterRole로 바인딩합니다. `edit`은 모든 Namespace에서 Secret을 읽고 파드를 만듭니다. Admin은 `kubeast:admin`, 곧 `cluster-admin`입니다.
- **Kubeast 앱은 자기 Namespace를 전역 관리자(모든 클러스터의 `*` 권한)로 제한합니다.** 이 클러스터의 Write나 Admin 부여를 포함해 그 밖의 사람은 화면, API, AI 도구, MCP에서 다음을 하면 까닭과 함께 403을 받습니다.
  - 그 안의 Secret과 Helm release 읽기(여러 Namespace에 걸친 목록에서는 빠집니다. 전역 관리자가 sign-off한 Cluster Hygiene 보고서에서도 그 안의 TLS 인증서·Helm release 발견과 그 건수가 빠집니다)
  - 그 안의 변경 전부: 파드·워크로드 만들기, YAML 적용, 삭제, ServiceAccount 토큰, Namespace 객체 자체
  - 그 안의 파드에 exec·attach·port-forward, 로그 파일 읽기, API 서버를 거쳐 그 안의 파드·Service로 프록시하기. Kubeast가 읽는 Prometheus나 OpenCost는 다른 Namespace에 두세요. Kubeast는 그 프록시로 읽습니다.
  - 로그 저장소로 적은 Loki Service(§14)가 이 Namespace에 있어도 같게 거절됩니다. 전역 관리자가 아닌 사람의 검색은 403 "forbidden: the cluster does not let you read the log store's Service (get on services/proxy loki:3100 in <release namespace>): forbidden: namespace <release namespace> holds Kubeast's own credentials on this cluster: …"를 받습니다. 그 Loki도 다른 Namespace에 두세요.
- 파드, 로그, 이벤트, ConfigMap은 계속 읽을 수 있고, drain은 그 안의 파드도 옮길 수 있습니다.
- **쿠버네티스는 이 제한을 모릅니다.** 자기 kubeconfig로, 또는 다른 Namespace에 띄운 파드에서 클러스터를 직접 쓰는 사람은 클러스터의 RBAC과 Pod Security로만 막힙니다. Kubeast는 이것을 막을 수 없습니다.
  - 이 클러스터의 역할은 클러스터를 맡겨도 되는 사람에게만 주세요.
  - 사람의 쿠버네티스 신원은 RBAC으로 이 Namespace의 Secret을 못 읽게 묶으세요. `kubectl auth can-i get secrets -n <릴리스 네임스페이스> --as <사용자>`로 확인합니다.
  - 다른 Namespace에도 Pod Security를 적용하세요. 호스트 `/`를 마운트한 파드는 그 노드의 Secret에 모두 닿습니다.
  - 노드 셸(`resource.node.shell`)은 이 클러스터 노드의 root이므로 같은 Secret에 닿습니다. 이 클러스터에서는 전역 관리자로 삼아도 되는 사람에게만 주세요.
- **In-cluster**로 연결한 클러스터는 이 클러스터입니다. kubeconfig로 연결한 클러스터는 `kube-system` 네임스페이스 UID를 viewer 신원(`kubeast:viewer`)으로 읽어 비교하고, 같으면 위 내용을 똑같이 적용합니다. 그 UID를 읽지 못하면 로그를 남기고, 나중 요청이 읽을 때까지(10초에 한 번까지) 그 클러스터의 릴리스 네임스페이스와 같은 이름 Namespace에 위 제한을 적용합니다. 다른 UID로 답하면 그때부터 다른 클러스터입니다. 이 클러스터는 In-cluster로 연결하세요.
- 등록한 다른 클러스터에 있는 같은 이름의 Namespace는 평범한 Namespace입니다.

## 16. Hubble Relay (네트워크 흐름)

드로어의 "최근 흐름"과 AI 도구 `network_flows`(`features.networkFlows`, 기본 꺼짐)를 쓰려면 `features.networkFlows.clusters`에 적은 클러스터마다 다음이 있어야 합니다.

- **Hubble Relay**: Hubble과 Hubble Relay를 켠 Cilium(`hubble.relay.enabled=true`)
  - Kubeast는 Relay의 `observer.Observer/GetFlows`만 부릅니다.
  - 흐름은 노드마다 Hubble이 메모리에 들고 있는 것입니다. 바쁜 노드일수록 짧은 과거만 남고, Hubble이 잃은 이벤트를 알리면 답에 그렇게 나옵니다.
- **Microsoft Retina의 Hubble 컨트롤 플레인**(1.3.0, 차트 `oci://ghcr.io/microsoft/retina/charts/retina-hubble`)도 같은 Relay API를 제공합니다.
  - 이 차트의 Relay는 기본값이 클라이언트 인증서를 요구합니다. `proxy` 모드로 쓰려면 `hubble.relay.tls.server.enabled=true`·`hubble.relay.tls.server.mtls=false`, 인증서는 `hubble.tls.auto.method=cronJob`으로 둡니다(1.3.0에서 `helm`은 렌더되지 않음).
  - Retina의 흐름은 파드 이름만 있고 워크로드가 없습니다. Kubeast가 로그인한 사람의 신원으로 파드 목록을 읽어(`pods` `list`, `view`에 있음) Cilium과 같은 규칙으로 워크로드를 붙입니다(ReplicaSet 파드는 Deployment, Job 파드는 CronJob). 워크로드의 흐름을 읽을 때는 그 워크로드의 지금 파드도 이름으로 Relay에 함께 요청합니다.
  - Retina는 파드가 Service로 보내는 패킷을 kube-proxy가 넘기기 전에 보므로, 도착지가 Service의 cluster IP입니다. Kubeast가 로그인한 사람의 신원으로 Service 목록을 읽어 그 끝에 표시합니다(`service_address`).
  - NetworkPolicy 차단은 Retina가 그 차단을 보는 곳에서만 DROPPED입니다. kind의 kindnet은 정책을 사용자 공간에서 판정하므로, 거부된 연결이 클라이언트에서 나갈 때 FORWARDED이고 응답이 없을 뿐입니다.
- **Calico**(3.33.0, Tigera 운영자 1.44.0, 운영자의 `Goldmane`·`Whisker` 리소스를 켠 경우): `calico`(또는 `calico:<namespace>/<service>:<port>`) 항목은 Whisker의 흐름 목록 `GET /api/v1/namespaces/calico-system/services/https:whisker:8443/proxy/whisker-backend/flows`를 로그인한 사람의 신원으로 읽습니다. Goldmane 자체는 클라이언트 인증서를 요구하므로 Kubeast는 부르지 않습니다.
  - **API 서버가 Whisker에 닿게 합니다.** 운영자의 정책 `calico-system.whisker`는 아무것도 받지 않고, Whisker에는 자체 인증이 없으므로 API 서버보다 넓게 열지 않습니다. `calico-system` 계층에 `default/kubernetes`의 엔드포인트만 받는 Calico 정책 하나를 둡니다(`deploy/kind/calico-whisker-apiserver.yaml`):

    ```yaml
    apiVersion: projectcalico.org/v3
    kind: NetworkPolicy
    metadata:
      name: calico-system.kubeast-whisker-apiserver
      namespace: calico-system
    spec:
      tier: calico-system
      order: 0
      selector: k8s-app == 'whisker'
      types: [Ingress]
      ingress:
        - action: Allow
          protocol: TCP
          source:
            services: {name: kubernetes, namespace: default}
          destination:
            ports: [8443]
    ```

    이 정책이 없으면 API 서버의 시간 초과와 함께 502가 됩니다. 노드가 하나인 클러스터에서는 없어도 될 수 있는데, Calico는 노드가 자기 파드에 닿는 것을 항상 허용하기 때문입니다.
  - **권한**: `calico-system`에서 이름이 `https:whisker:8443`인 `services/proxy`의 `get`. 그런 클러스터마다 `features.networkFlows.whisker=calico-system/whisker:8443`로 `templates/impersonation-viewer-whisker.yaml`을 렌더합니다. 이 값이 비어 있으면 템플릿은 아무것도 만들지 않습니다.
  - Calico는 창 안의 흐름을 파드 묶음(`client-7bc956576c-*`: GenerateName이 같은 파드들) 쌍·포트·판정·보고한 쪽마다 합쳐서 줍니다. Kubeast는 패킷을 세고, 로그인한 사람의 신원으로 파드 목록을 읽어 묶음의 워크로드를 붙이며, Pod 드로어에는 그 묶음의 흐름을 보여 줍니다.
  - 거부된 연결은 Calico가 보고한 곳에서 DROPPED(`POLICY_DENIED`)입니다. 허용·거부한 정책은 이름이 있을 때 나오고, 계층 끝의 거부에는 이름이 없습니다.
- **`proxy` 모드(기본값)**: Kubeast가 그 클러스터의 API 서버에 로그인한 사람의 신원으로 `POST /api/v1/namespaces/<ns>/services/https:<service>:<port>/proxy/observer.Observer/GetFlows`를 보냅니다. 네트워크에서 새로 여는 것은 없습니다.
  - Relay Service는 `features.networkFlows.relay`(기본 `kube-system/hubble-relay:443`)이거나, 항목에 적은 것(`proxy:<namespace>/<service>:<port>`)입니다.
  - **Relay가 TLS로 서비스해야 합니다**(`hubble.relay.tls.server.enabled=true`). API 서버는 백엔드와 TLS일 때만 HTTP/2로 말하고, gRPC에는 HTTP/2가 필요합니다. 평문 Relay면 502나 503이 오고, 메시지에 이 설정 이름이 나옵니다.
  - API 서버는 Relay 인증서를 검사하지 않고(IP로 중계) 클라이언트 인증서도 보내지 않습니다. 그래서 클라이언트 인증서를 요구하는 Relay(`hubble.relay.tls.server.mtls=true`)는 주소 모드를 써야 합니다.
  - Relay나 Whisker의 리다이렉트는 같은 API 서버의 그 Service 프록시 경로 안에서만 따라가고, 그 밖이면 502입니다.
  - Relay나 Whisker가 직접 쓴 401·403(앞에 둔 인증 프록시)과 Relay가 보낸 gRPC PermissionDenied·Unauthenticated는 거절이 아니라 그 문구를 담은 502입니다. API 서버가 프록시를 거절한 것은 그대로 403입니다.
- **주소 모드**(`https://<host>:<port>`): Kubeast가 Relay에 직접 TLS로 연결합니다.
  - 리다이렉트는 따라가지 않습니다. 리다이렉트로 답하는 Relay는 502입니다. Relay가 답하는 주소를 등록하세요.
  - 주소에서 온 401·403과 gRPC PermissionDenied·Unauthenticated는 Relay 자신의 답이고, 그 문구를 담은 502입니다. 사이에서 거절할 API 서버가 없기 때문입니다.
  - `tls.existingSecret`에 `ca.crt`를 넣고, `tls.clientCertificate: true`면 mTLS용 `tls.crt`·`tls.key`도 넣습니다. 인증서에서 확인할 이름은 `tls.serverName`으로 바꿀 수 있습니다.
  - k8s-service에서 Relay로 연결할 수 있어야 합니다. `networkPolicy`가 켜져 있으면 그 주소를 `features.networkFlows.egressCIDRs`에 추가하세요.
  - 읽기 전마다 아래와 같은 권한을 클러스터에 물어(SelfSubjectAccessReview) 두 모드에서 같은 사람만 읽게 합니다.
- **권한**: Kubeast의 `resource.networkflow.read`(Read 역할에 포함)와, 클러스터에서 Relay Service에 대한 `services/proxy` create 권한이 있어야 합니다. 이름은 정확히 `https:<service>:<port>`입니다.
  - `view`·`edit`에는 `services/proxy`가 없으므로 클러스터마다 Role을 렌더해 적용합니다.
    `helm template kubeast helm/kubeast -s templates/impersonation-viewer-hubble.yaml -f <values> | kubectl --context <cluster> apply -f -`
  - 이 Role은 Relay 네임스페이스에서 그 이름 하나에 대한 `get`·`create`를 `kubeast:viewer`에 바인딩합니다(`features.alertInvestigation`을 켜면 `kubeast:investigator`에도).
  - 네임스페이스 범위 부여(`kubeast:role:*`)는 바인딩하지 않으므로, 그 사용자는 권한 이름이 적힌 403을 받습니다. 바인딩된 사용자라도 네임스페이스가 정해져 있으면 자기 네임스페이스 밖의 상대가 네임스페이스와 주소로만 보입니다.
- **확인**: Read 사용자로 Pod 드로어 → 최근 흐름 → 흐름 보기를 엽니다.
  또는 사용자 신원으로 `kubectl auth can-i create services/https:hubble-relay:443 --subresource=proxy -n kube-system --as=<user> --as-group=kubeast:viewer`를 실행합니다.
  전체 개발 예시는 `scripts/kind-cilium.sh`(`deploy/kind/cilium-*.yaml`, `deploy/kind/networkflows-values.yaml`)입니다.

## 17. Hubble 지표 (네트워크 차단)

드로어의 "네트워크 차단"과 AI 도구 `network_drops`를 쓰려면 클러스터 Prometheus(§3)에 Hubble 차단 지표 `hubble_drop_total`이 있어야 합니다. Kubeast 쪽 스위치는 없고, Prometheus가 설정된 곳이면 칸과 도구가 이 지표를 읽습니다.

- **지표**: Hubble의 `drop` 지표(Cilium 기본 꺼짐)에 양 끝을 가리키는 레이블이 있어야 합니다. Kubeast는 두 모양 중 하나를 읽습니다.
  - **레이블을 따로(권장)**: `labelsContext`에 최소 `source_namespace`·`source_workload`·`destination_namespace`·`destination_workload`
    - `source_workload_kind`·`destination_workload_kind`가 있으면 종류까지 맞춥니다.
    - `source_pod`·`destination_pod`가 있으면 파드의 차단은 그 파드 것이고, 없으면 파드는 워크로드의 차단 수를 보여 줍니다. 파드 레이블은 시리즈를 많이 늘립니다.
  - **끝마다 레이블 하나**: `sourceContext=pod`·`destinationContext=pod`이면 `source`/`destination` = `<namespace>/<pod>`입니다. Retina 차트 기본값은 이 모양을 파드 자기 쪽 끝만 씁니다(`sourceEgressContext=pod;destinationIngressContext=pod`).
  - kind의 kindnet에서 Retina의 차단 지표에는 파드가 전혀 없으므로(`DROP_REASON_UNKNOWN`), 드로어는 레이블이 없다고 알립니다.
  - 둘 다 아니면 파드·워크로드 레이블이 없다고 알려 줍니다.
- **Cilium Helm 값**(1.20.5):

  ```yaml
  hubble:
    metrics:
      enabled:
        - drop:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
  ```

- **나중에 레이블을 바꿀 때**: 에이전트는 시작할 때 지표 설정을 읽습니다. Helm으로 바꾼 뒤에는 에이전트를 다시 시작하거나(`kubectl -n kube-system rollout restart ds/cilium`) `rollOutCiliumPods: true`를 설정하세요.
- **수집**: Prometheus가 에이전트마다 지표 포트(Service `kube-system/hubble-metrics`, 포트 `hubble-metrics`, 9965)를 긁습니다. 공유 저장소면 다른 지표와 같이 클러스터 레이블이 붙어야 합니다(§3).
- **보존**: 드로어는 최대 1일을 보여 줍니다. 보존이 더 짧으면 남은 만큼만 보입니다.
- **권한**: 다른 Prometheus 읽기와 같습니다(§3). 사용자 신원의 API 서버 프록시 GET이거나 저장소 자체 인증입니다. Kubeast는 `resource.networkflow.read`도 확인합니다.
- **수의 뜻**: 하나는 막힌 패킷 하나(Hubble 이벤트 하나)입니다. 거부된 연결이 다시 시도하면 여러 번 셉니다. `reason`은 `POLICY_DENIED` 같은 차단 사유 이름입니다.
- **확인**: Prometheus에서 `count by (source_workload, destination_workload, reason) (hubble_drop_total)`, 또는 Pod 드로어 → 네트워크 차단.

## 18. Resource Graph 통신 선

Resource Graph의 통신·둘 다 보기는 두 출처 중 하나로 선을 그립니다. 클러스터에 하나라도 있고 사용자에게 `resource.networkflow.read`가 있으면 전환이 보입니다.

- **최근 흐름**: §16의 Hubble Relay이고 권한도 같습니다. 고른 네임스페이스 전체를 한 번에 읽습니다(Hubble 파드 필터에 `<네임스페이스>/` 접두어를 여러 개 넣음). Calico에서는 Whisker(§16)이고, 출발·도착 쪽으로 목록을 두 번 읽으며 수는 패킷입니다.
  - 연결은 도착한 곳에서 허용으로 셉니다: 도착 쪽 ingress에서 보였거나, 응답이 왔거나, 파드 밖으로 가는 경우. 파드로 나가는 것만 보인 연결은 허용으로 그리지 않고, NetworkPolicy가 도착 쪽에서 막았다면 그 차단이 선을 그립니다.
  - 최근 `defaultRange`(15분) 동안의 흐름을 최대 `features.networkFlows.graphMaxFlows`개(2,000, 상한 10,000) 읽습니다. Relay는 노드마다 흐름을 고리 모양으로 보관하므로(Cilium `hubble.eventBufferCapacity`, 기본 4,095) 바쁜 클러스터는 더 짧은 과거만 보입니다. 읽기가 상한에 닿으면 그래프가 알려 줍니다.
  - 개발 클러스터에서 잰 값: 흐름 200개 읽기에 약 12 ms·100 KB, Relay 31 MiB.
- **지표**: 클러스터 Prometheus(§3)에 다음 Hubble 지표가 §17의 두 레이블 모양 중 하나로 있어야 합니다.
  - `hubble_tcp_flags_total`(Hubble `tcp` 지표): Kubeast는 클라이언트가 연결을 열 때 보내는 `flag="SYN"`을 세므로 선이 클라이언트에서 서버로 갑니다. `traffic_direction`이 있으면 연결을 도착한 곳에서 한 번만 셉니다: 도착 파드의 ingress, 또는 파드 밖 주소로 나가는 쪽. Hubble의 판정은 관찰 지점마다 따로라서, NetworkPolicy가 도착 쪽에서 막은 SYN도 클라이언트를 나갈 때는 FORWARDED입니다. 도착한 곳에서 세므로 이런 SYN은 연 연결로 세지 않습니다. `traffic_direction`이 없으면 두 쪽을 더하고 그래프가 그렇다고 알려 줍니다.
  - `hubble_drop_total`(§17): 차단된 패킷과 사유.
  - DNS 같은 UDP 통신은 SYN이 없어 지표로는 그리지 않습니다. 최근 흐름에는 나옵니다.
  - **`hubble_flows_processed_total`을 안 쓰는 이유**: Hubble `flow` 지표는 응답까지 모든 흐름을 세고 응답을 가리는 레이블이 없어, 연결마다 반대 방향 선이 하나 더 생깁니다. 응답을 빼려면 `excludeFilters`가 필요한데 동적 지표 내보내기에만 있고, Cilium은 정적·동적 지표를 함께 쓰지 못하게 합니다("cannot configure both static and dynamic Hubble metrics", 1.20.4).
- **Cilium Helm 값**(1.20.5), §17의 `drop` 지표 옆에:

  ```yaml
  hubble:
    metrics:
      enabled:
        - drop:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
        - tcp:labelsContext=source_namespace,source_workload,source_workload_kind,destination_namespace,destination_workload,destination_workload_kind,traffic_direction
  ```

  바꾼 뒤에는 §17처럼 에이전트를 다시 시작합니다.
- **Retina**:
  - 최근 흐름: Service로 가는 연결은 클라이언트에서 나갈 때 Service의 cluster IP로 보입니다(§16). 파드 바깥 주소로 가는 선이 아니라, 도착한 파드의 ingress에서 셉니다.
  - 지표: Retina는 워크로드 레이블을 비워 두므로 `labelsContext`에 `source_pod`·`destination_pod`를 더합니다(`deploy/kind/retina-values.yaml`). 그러면 Kubeast가 §16처럼 파드의 워크로드를 붙입니다.
  - 클라이언트에서 Service로 나가는 SYN은 지표에 도착지가 없어, 파드 바깥으로 나가는 것과 구별되지 않습니다. 파드 레이블만 있는 지표에서는 이름 없는 주소로 나가는 연결을 그리지 않고, 그래프가 그렇다고 알립니다. 최근 흐름에는 나옵니다.
- **확인**: Prometheus에서 `sum by (source_workload, destination_workload) (increase(hubble_tcp_flags_total{flag="SYN"}[1h]))`, 또는 Resource Graph → 통신.

## 19. Network Flow Monitor (상위 통신, EKS)

드로어의 "상위 통신"과 AI 도구 `network_top_flows`(`features.networkFlowMonitor`, 기본 꺼짐)는 Amazon CloudWatch Network Flow Monitor(NFM) 모니터의 상위 기여자(top contributors)를 읽습니다. EKS Container Network Observability가 콘솔의 흐름 표에 보여 주는 것과 같습니다. 클러스터를 거쳐 읽는 것은 없습니다. Kubeast가 자기 AWS 신원으로 AWS에 묻고, 클러스터는 누가 그 줄을 볼 수 있는지만 정합니다.

- **AWS 쪽**: EKS 콘솔에서 클러스터의 Container Network Observability를 켜거나, NFM 범위(scope)와 로컬 리소스가 그 클러스터인 모니터, 애드온 `aws-network-flow-monitoring-agent` 1.1.0 이상을 만듭니다(Terraform AWS provider 6.21.0 이상). 콘솔은 모니터 이름을 `<클러스터>-monitor`로 짓습니다.
  - 에이전트는 자기 네트워크 네임스페이스가 있는 파드만 이름을 붙입니다. 호스트 네트워크 파드는 노드 주소로 보입니다.
  - 애드온 권한은 EKS Pod Identity나 IRSA로 줍니다(애드온의 `service_account_role_arn`, 정책 `CloudWatchNetworkFlowMonitorAgentPublishPolicy`, 서비스 어카운트 `amazon-network-flow-monitor/aws-network-flow-monitor-agent-service-account`). IRSA는 EKS 1.35에서 확인했습니다.
  - 에이전트가 뜬 뒤 15~20분쯤 지나야 첫 줄을 조회할 수 있습니다.
  - NFM은 맺어진 연결을 잽니다. NetworkPolicy가 막은 연결은 어떤 지표에도 나오지 않습니다(막힘은 Hubble·Calico가 보여 줍니다, §17·§18).
- **설정**: `features.networkFlowMonitor.region`(모니터의 리전), `clusters`(`<Kubeast 클러스터 ID>: <모니터 이름>`). 새로 설치하고 첫 설정 마법사로 등록한 자기 클러스터의 ID는 `default`입니다.
- **Kubeast가 읽는 것**: 고른 보기의 구분마다 상위 기여자 쿼리 하나를 시작하고, 성공할 때까지 상태를 묻고, 줄을 읽습니다. `timeout`(15초) 안에 끝나지 않은 쿼리는 멈춥니다.
  - 보기는 콘솔과 같습니다. 클러스터 안(`INTRA_AZ`, `INTER_AZ`), AWS 서비스(`AMAZON_S3`, `AMAZON_DYNAMODB`), AWS 밖(`UNCLASSIFIED`, 인터넷 또는 온프레미스).
  - 지표는 `DATA_TRANSFERRED`(바이트), `RETRANSMISSIONS`(재전송), `TIMEOUTS`(재전송 시간 초과)입니다. EKS 에이전트의 흐름에 이 세 가지가 있습니다. NFM 응답은 단위를 비워 두고 줄에 구분(category)도 없습니다. Kubeast는 단위를 지표로(CloudWatch NFM 지표처럼 바이트·횟수), 구분은 쿼리로 정합니다.
  - NFM 쿼리에는 네임스페이스·파드 조건이 없어서, 쿼리마다 모니터 전체에서 `limit`(500, NFM 최대)줄까지 돌려받습니다. Kubeast는 그중 네임스페이스·파드·워크로드가 어느 한쪽 끝에 있는 줄만 남기고, 사용자가 볼 수 있는 파드 목록으로 워크로드 이름을 붙입니다. 같은 분에 같은 질문은 기억해 둔 답을 씁니다.
  - 기간은 `defaultRange`(1시간), 최대 `maxRange`(2시간)입니다. 콘솔도 1시간·2시간을 읽습니다.
  - NFM은 두 파드 사이의 연결을 노드마다 에이전트가 잰 대로 두 번 줍니다. 연결을 연 쪽은 부른 포트와 함께, 받은 쪽은 포트 0에 양 끝을 바꿔서 줍니다. Kubeast는 연 쪽에서 잰 한 줄로 보여 줍니다. 포트가 없는 줄은 연 쪽 줄이 응답에 없는 연결의 받은 쪽입니다.
  - 같은 노드에서 Service를 거쳐 받은 파드는 받은 쪽 줄의 로컬 주소가 Service의 cluster IP로 옵니다. Kubeast는 사용자가 볼 수 있는 그 네임스페이스의 Service 목록으로 Service 이름을 붙입니다.
- **Kubeast의 AWS 신원**(k8s-service): `aws.irsaRoleArn` 롤, `serviceAccounts.k8sService.annotations`의 롤(IRSA), 또는 `accessKeyId`·`secretAccessKey`가 든 `existingSecret`. 모니터에 대해 다음 네 동작이 필요합니다(IAM은 시작·중지를 Write로 분류합니다. 쿼리를 시작하고 멈출 뿐 모니터는 바꾸지 않습니다).

  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Allow",
        "Action": [
          "networkflowmonitor:StartQueryMonitorTopContributors",
          "networkflowmonitor:GetQueryStatusMonitorTopContributors",
          "networkflowmonitor:GetQueryResultsMonitorTopContributors",
          "networkflowmonitor:StopQueryMonitorTopContributors"
        ],
        "Resource": "arn:aws:networkflowmonitor:<region>:<account>:monitor/<monitor name>"
      }
    ]
  }
  ```

  Kubeast의 NetworkPolicy는 443 포트로 AWS에 나가는 것을 이미 엽니다. AWS가 거부하면 설치 설정 문제이므로 API는 AWS 오류 코드와 함께 502를 돌려줍니다.
- **누가 읽나**: `resource.networkflow.read`가 있고, 클러스터가 그 네임스페이스의 파드 `list`를 허용하는 사용자(Kubeast가 사용자로서 SelfSubjectAccessReview로 묻습니다). 사용자가 파드를 볼 수 없는 네임스페이스나 네임스페이스 한정 권한 밖의 상대는 네임스페이스와 주소만 보입니다. 읽을 때마다 `k8s.networkflows.query`(`provider: nfm`)로 감사 로그에 남습니다.
- **확인**: `aws networkflowmonitor list-monitors --region <region>`에 모니터가 나오고, Pod 드로어 → 상위 통신 → 상위 통신 보기에 줄이 나오면 됩니다.
- **검증**: 2026-10-29 EKS 1.35에서 Kubeast 0.7.5로 실제 모니터를 읽었습니다. 에이전트와 Kubeast의 IRSA 롤, 2초 안의 질의 응답, 연결 하나가 양 끝에서 한 번씩 나오는 것, 비어 있는 단위와 갈래, NetworkPolicy가 막은 연결이 나오지 않는 것을 확인했습니다. 그 뒤에 바꾼 것(갈래는 질의에서, 단위는 지표에서 정함, 받는 끝의 행을 여는 끝의 행에 합침, Service cluster IP에 이름 붙임)은 개발 클러스터의 API 대역(`deploy/kind/devtools.yaml`, e2e `network-top-flows.spec.ts`)에 AWS SDK for Go v2 클라이언트로 확인했습니다.

## 20. 호출 관계 (AI `resource_graph`의 include calls)

`features.callGraph.enabled`(기본 꺼짐)를 켜면 AI 도구 `resource_graph`가 `include: ["calls"]`와 `since`(1m–24h, 기본 1h) 또는 고정 구간 `since_time`–`until_time`(1m–24h. 이때 질의는 모두 구간 끝 시각으로, 레이블 이름은 그 구간으로 읽음)을 받아, 네임스페이스 워크로드 사이의 호출 관계와 — 자기가 부르는 쪽은 멀쩡한데 고장 난 워크로드를 맨 앞에 둔 — 고장 목록, 그 워크로드에서 그것을 부르는 고장 워크로드까지의 경로(원인 → … → 증상)를 더합니다. 알림 조사는 여러 워크로드가 같이 고장 나면 이것을 읽으라는 규칙을 받습니다. 자료는 둘이고 모두 클러스터 Prometheus(§3)에서 사용자로 읽습니다. 없는 자료는 답에 그 이유가 적히고 나머지 자료는 그대로 읽습니다.

- **트레이스**: 서비스 그래프 지표 `traces_service_graph_request_total` · `traces_service_graph_request_failed_total` · `traces_service_graph_request_server_seconds_bucket`(레이블 `client` · `server`). Tempo metrics-generator(`service-graphs` 프로세서, 그 Prometheus로 remote write)나 OpenTelemetry Collector · Grafana Alloy의 `servicegraph` 커넥터가 씁니다. 지표 양쪽에 네임스페이스가 있으면(`client_k8s_namespace_name` · `server_k8s_namespace_name`) 질의가 그 네임스페이스로 좁혀집니다. Tempo는 `metrics_generator.processor.service_graphs.dimensions: [k8s.namespace.name]`과 `enable_client_server_prefix: true`로 씁니다(둘 다 기본값은 꺼짐이고, 접두어가 없으면 `k8s_namespace_name` 레이블 하나만 생겨 어느 쪽 값인지 알 수 없음). OpenTelemetry Collector의 `servicegraph` 커넥터와 Alloy의 `otelcol.connector.servicegraph`는 `dimensions: [k8s.namespace.name]`만 주면 됩니다(접두어는 늘 양쪽에 붙음). 스팬에 리소스 속성 `k8s.namespace.name`이 있어야 합니다(Collector의 `k8sattributes` 프로세서가 붙임). 없으면 요청 많은 간선 500개를 읽어 그 네임스페이스에 닿는 것만 남기고, 이름으로 맞춘 끝은 `matched_by`가 `_unscoped`로 끝납니다 — 다른 네임스페이스의 같은 이름 서비스도 거기에 함께 세어지기 때문이며, 트레이스 자료의 `detail`에도 적힙니다. 이때 실패 수도 실패가 많은 간선 500개만 읽으므로, 거기서 빠진 간선은 `errors` · `error_ratio`가 null(모름 — 0이 아님)입니다. 질의 하나가 시리즈 500개를 꽉 채워 돌려주면 트레이스 자료에 `truncated`가 붙고, 그 질의가 요청 수 질의면 요청 많은 500개 아래의 이 네임스페이스 간선이 빠진 것이므로 답의 `truncated`도 켜집니다. 서비스 이름은 `k8s.deployment.name` · `k8s.statefulset.name` · `k8s.daemonset.name` 차원이 있으면 그것으로, 없으면 같은 이름의 워크로드, 그다음 같은 이름의 Service와 그 셀렉터가 고르는 워크로드에 맞춥니다. 어디에도 안 맞으면 서비스 이름 그대로 둡니다. 네임스페이스로 제한된 권한은 Prometheus를 읽지 못하므로(§3) 이 자료를 받지 않습니다 — 네임스페이스 차원이 없으면 지표가 모든 네임스페이스의 서비스를 담기 때문입니다.
- **네트워크**: 통신 선이 읽는 Hubble TCP · 차단 지표(§18). `resource.networkflow.read`가 있는 사람만. Relay의 최근 흐름은 여기서 읽지 않습니다(AI는 `network_flows`로 읽음).
- **지연**: `p90_ms`(`traces_service_graph_request_server_seconds_bucket`에서 계산)는 보여 주기만 하고 고장 판정에는 쓰지 않습니다. 그래서 호출이 느려지기만 하는 고장은 고장 목록이 빌 수 있습니다. Tempo 기본 칸(`histogram_buckets`: 0.1 · 0.2 · 0.4 · 0.8 · 1.6 · 3.2 · 6.4 · 12.8초)은 100ms 아래가 거칩니다 — 그 아래 p90은 첫 칸 안에서 보간한 값입니다. 네임스페이스 차원이 없으면 가장 느린 간선 500개만 읽습니다.
- **호출의 양쪽**: `features.callGraph.clientLatency`(기본 꺼짐)를 켜면 간선에 `client_p90_ms`도 붙습니다. 같은 호출을 부른 쪽이 잰 p90이며 `traces_service_graph_request_client_seconds_bucket`에서 계산합니다(Tempo와 `servicegraph` 커넥터가 서버 쪽과 함께 씀). `p90_ms`와 비슷하면 시간은 받은 쪽이나 그것이 부르는 쪽에서 쓰인 것이고, 훨씬 크면 받은 쪽 처리 밖 — 둘 사이(네트워크 · 프록시 · 연결 대기)나 바쁜 부른 쪽 — 에서 쓰인 것입니다. 훨씬 작으면 부른 쪽이 먼저 그만 기다렸거나(시간 초과) 받은 쪽이 답한 뒤에도 일한 것입니다. 둘 다 구간 전체의 값이라 호출의 10분의 1이 안 되는 느림은 안 보이므로, 느렸던 시간만 물어야 합니다. `time_outside_callee`는 부른 쪽 p90이 받은 쪽의 세 배 이상이고 50 ms 이상 큰 간선을 차이가 큰 것부터 최대 5개, 간선 목록 앞에 적습니다. 둘 다 히스토그램 칸 안에서 보간한 값이고, 칸 경계 양쪽에서 조금 다를 뿐인 두 값도 두 배로 읽히므로, 그보다 작은 차이는 적지 않습니다(두 값은 간선에 그대로 있음). `connection_type`이 붙은 간선은 두 값이 한 호출의 양 끝이 아니므로 비교하지 않습니다 — `database`는 지표가 부른 쪽 스팬을 그대로 옮겨 적고, `virtual_node`는 트레이스가 없는 쪽을 0으로 세고, `messaging_system`은 보낸 것과 받은 것을 짝지은 것입니다. 읽었는지는 트레이스 자료의 `client_p90`에 적힙니다: `no_metrics`(없음 — 이 호출들의 그 시리즈가 없음), `failed`와 까닭, `no_calls`(트레이스가 센 호출이 없어 묻지 않음), 네임스페이스 차원이 없을 때 가장 느린 500개가 꽉 차면 `truncated`. 어느 것도 트레이스 자료나 답을 실패시키지 않습니다. 보여 주기만 합니다 — 고장 판정 · 차례 · 경로에 쓰지 않고, 미리 좁히기(`anomaly_rank`)는 읽지 않습니다. 트레이스를 읽을 수 있는 사람만 읽고, 네임스페이스로 제한된 권한은 받지 않습니다.
- **답**: `errors`는 어느 쪽 스팬이든 오류로 표시한 호출을 세므로 부르는 쪽이 본 4xx도 들어갑니다. 모델은 원인으로 꼽기 전에 5xx인지 확인하라는 안내를 받습니다. 고장 워크로드는 최대 10개(`suspects`, 자르기 전 수는 `suspects_total`). 각각 그래프 밖에서 호출이 실패하는 상대(`failing_outside`: DB · 다른 네임스페이스)를 적습니다 — Kubeast는 그 상대의 상태를 읽지 않습니다. 고장 워크로드가 모두 다른 고장 워크로드를 부르면 `no_start: cycle`이 경로가 없는 까닭을 알려 줍니다. 차단이 있는 간선에는 Hubble의 차단 사유(`drop_reasons`, NetworkPolicy면 `POLICY_DENIED`)가 붙습니다. 미리 좁히기의 호출 차례(`anomaly_rank`의 `call_order`)도 이 답으로 만들므로, 답이나 읽은 자료에 `truncated`가 붙으면 `call_order`에도 `truncated`가 붙습니다.
- **호출의 시간이 어디에 쓰였나**: `ai.edgeGap`(기본 꺼짐)을 켜면 답에 `edge_gaps`도 붙습니다. 같은 두 히스토그램의 합과 개수(`traces_service_graph_request_client_seconds_sum`/`_count`, `traces_service_graph_request_server_seconds_sum`/`_count`)로 구간과 바로 앞 같은 길이 구간(`offset`)에서 양쪽이 쓴 평균 시간을 읽으므로, 부른 쪽 평균에서 받은 쪽 평균을 뺀 값이 호출마다 받은 쪽 밖에서 쓴 평균 시간입니다. 한쪽이 앞보다 50 ms 이상, 그리고 두 배 이상 늘었으면(앞 구간에 호출이 없으면 `time_outside_callee`의 규칙으로) 늘어난 것이 큰 것부터 최대 5개 적고, `where`는 차이가 늘었는지(`between`), 받은 쪽 시간이 늘었는지(`callee`), 둘 다인지를, 차이가 늘었으면 `scope`는 두 구간에서 다 읽힌 두 끝의 다른 호출 가운데 차이가 같이 늘어난 수를 셉니다. 받은 쪽 시간이 늘었으면 `callee_calls_grew`가 늘어난 것으로 적힌 그 받은 쪽의 호출을 적습니다. 한 호출의 두 끝(`connection_type` 없음)만 견줍니다. 읽었는지는 `client_p90`처럼 트레이스 자료의 `edge_gap`에 적힙니다. 미리 좁히기는 읽지 않습니다.
- 한 번에 읽는 양: 트레이스는 레이블 읽기 1번 + 질의 3번(`features.callGraph.clientLatency`를 켜면 4번, `ai.edgeGap`을 켜면 4번 더), 네트워크는 §18의 통신 선 읽기와 같음 — 모두 켜면 최대 14번. 스위치가 꺼져 있으면 아무것도 읽지 않습니다.
- **확인**: Prometheus에서 `topk(10, sum by (client, server) (increase(traces_service_graph_request_total[1h])))`, 부른 쪽은 `count(traces_service_graph_request_client_seconds_bucket)`, 구간 차이는 `count(traces_service_graph_request_client_seconds_sum)`과 `count(traces_service_graph_request_server_seconds_sum)`.

## 검증한 버전 (2026-10-13)

| 구성 | 버전 | 검증 방법 |
| --- | --- | --- |
| prometheus-community/prometheus | 차트 29.49.0(Prometheus v3.16.0) | 예시 값 그대로 kind에 설치(29.36.1) → Kubeast가 `monitoring/prometheus-server:9090` 발견, cAdvisor·node-exporter·kube-state-metrics 지표 조회, 최적화 source `prometheus`. 29.39.0은 예시 값 렌더 결과에서 차트 레이블만 달랐고, 29.49.0은 이미지와 함께 든 node-exporter의 보안 컨텍스트(capability 모두 뺌, seccomp `RuntimeDefault`)·프로브 제한 시간(5초)·Linux 노드 선택도 다릅니다 |
| opencost/opencost | 차트 2.5.35(OpenCost 1.121.5) | 예시 값 그대로 설치(2.5.32) → `opencost/opencost:9003` 발견, 비용 Namespace별 행. 2.5.35는 예시 값 렌더 결과에서 차트 레이블과 OpenCost 이미지만 다릅니다 |
| `scripts/render-target-rbac.sh` + `cluster-values.yaml` | — | 적용 전 Read 비용·Prometheus 조회 403 → 적용 뒤 200 |
| kube-prometheus-stack | 92.3.0 | 렌더로 Service 이름·포트만 확인 |
| metrics-server | v0.9.1 | 개발용 2번 클러스터(`deploy/kind/second-cluster.yaml`) |
| Kyverno | 1.20.0(차트 3.10.0) | 개발용 2번 클러스터 |
| Alertmanager | v0.35.1 | 개발용 2번 클러스터 — `amtool alert add`로 넣은 알림이 웹훅으로 들어와 조사됩니다(e2e `alert-investigation.spec.ts`) |
| Loki · OpenTelemetry Collector contrib | 3.7.9 · 0.166.0 | 10-14에 3.7.8 · 0.162.0으로 검증하고 10-21에 올렸습니다. 개발용 2번 클러스터의 Loki 하나에 두 클러스터의 수집기가 로그를 보냅니다 — Job 로그를 텍스트와 워크로드로 찾을 수 있고, 다른 클러스터에서는 0줄이며, Job을 삭제한 뒤에도 찾습니다(e2e `log-search.spec.ts`) |
| OpenTelemetry Collector contrib `host_metrics` | 0.166.0 | 10-17에 0.162.0으로 검증하고 10-21에 올렸습니다. 개발용 1번 클러스터(node-exporter 없음, `scripts/kind-hostmetrics.sh`)에서 2번 클러스터 Prometheus로 remote write합니다 — 같은 커널을 보는 2번 클러스터 node-exporter와 비교해 메모리 70.6% / 70.7%, 전체 메모리는 같은 바이트, Load 6.72 / 6.66, CPU 13.3% / 13.5%였고, 노드 드로어와 대시보드가 채워졌습니다(e2e `node-hostmetrics.spec.ts`). 0.162에서는 `hostmetrics`·`prometheusremotewrite`가 폐기 예정 별칭이라 `host_metrics`·`prometheus_remote_write` 이름을 씁니다 |
| VictoriaMetrics | v1.157.0(단일판·클러스터판, vmagent) | 10-20에 v1.154.0으로 검증하고 10-21에 올렸습니다. 개발용 2번 클러스터(`scripts/kind-victoriametrics.sh` — 2번 클러스터 Prometheus와 같은 수집 설정)에서 노드 메모리 합계가 Prometheus·단일판·클러스터판 모두 같은 바이트였습니다. 단일판과 경로를 붙인 vmselect의 `/-/healthy`는 200, 규칙·알림은 빈 자리표시, vmselect 대상 API는 400이라 `up`으로 대신하고, 메타데이터 타입·설명도 읽힙니다(e2e `victoriametrics.spec.ts`) |
| Grafana | 13.3.2 | 10-17, 개발용 2번 클러스터(`scripts/kind-grafana.sh`). 데이터소스 프록시로 읽은 지표·로그가 직접 읽은 값과 같고 대시보드·노드 드로어가 채워집니다. 틀린 토큰은 상태에 401로 나오고, 웹훅 연락처 시험으로 보낸 알림이 조사됩니다(e2e `grafana.spec.ts`) |
| Argo CD | 3.6.3(core 설치) | 10-21, 개발용 2번 클러스터(`scripts/kind-argocd.sh`). Application이 podinfo 차트를 동기화하고, 추적 어노테이션·409·감사 행·드로어 배지·`gitops_status`를 확인했습니다(e2e `argocd-real.spec.ts`) |
| Cilium(Hubble Relay) | 1.20.5 | 10-24, 기본 CNI 없이 만든 별도 kind 클러스터(`scripts/kind-cilium.sh`, Relay TLS 켬). Read 사용자로 `proxy` 모드에서 읽었습니다 — client → web 80 포트는 FORWARDED이고 `ingress_allowed_by`에 NetworkPolicy `web-only-client`가 있으며 응답이 합쳐졌고, stranger → web은 정책대로 ingress에서 `POLICY_DENIED`로 DROPPED였습니다. 네임스페이스가 정해진 사용자는 클러스터에서 403을 받고, 드로어의 "왜?"가 규칙을 알려 주며, MCP도 같은 묶음을 줍니다(e2e `network-flows.spec.ts`). 10-25: 같은 클러스터에서 §17 레이블로 켠 `drop` 지표를 Prometheus v3.15.0(`deploy/kind/cilium-prometheus.yaml`)이 수집합니다 — 드로어와 `network_drops`가 직접 질의와 같은 상대·사유·수를 주고, 네임스페이스가 정해진 사용자는 클러스터에서 403을 받습니다(e2e `network-drops.spec.ts`) |
| Microsoft Retina(Hubble 컨트롤 플레인) | 1.3.3 | 10-25에 1.3.0으로 검증하고 11-28에 올려 11-29에 1.3.3으로 다시 돌렸습니다. kindnet kind 클러스터(`scripts/kind-retina.sh`, `deploy/kind/retina-values.yaml`). `proxy` 모드로 읽음: Deployment의 최근 흐름이 파드 이름으로 찾아지고 워크로드는 파드에서 붙음 · client → web은 Service cluster IP가 아니라 web의 ingress에서 센 선 하나 · 파드 레이블을 더한 지표 선이 web ingress의 SYN 직접 질의와 같음(e2e `network-retina.spec.ts`). 그곳(kindnet)에서는 정책 차단이 차단으로 오지 않음 |
| Calico(Goldmane·Whisker) | 3.33.0(Tigera 운영자 1.44.0) | 10-25, control plane + worker kind 클러스터(`scripts/kind-calico.sh`), Whisker는 워커. 위 정책이 없으면 API 서버 프록시가 시간 초과, 있으면 `proxy` 모드로 읽음: client → web은 NetworkPolicy `web-only-client`가 허용 · stranger → web은 web에서 거부 · Pod 드로어는 그 묶음 · Resource Graph 선에 stranger → web 차단 · 다른 네임스페이스 파드는 여전히 Whisker에 못 닿음(e2e `network-calico.spec.ts`) |
| GPU·DRA·VPA·Gateway API·ingress-nginx | — | 코드 기준이며 실제 클러스터에서는 검증하지 않았습니다 |

kind 노드에서는 루트 파일시스템이 `mountpoint="/"`로 잡히지 않아 디스크 사용률이 비어 있고, local-path 볼륨에는 볼륨 통계가 없습니다. 실제 노드와 CSI 드라이버에서는 이 값이 나옵니다.
