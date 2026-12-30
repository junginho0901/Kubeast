[English](../upgrade-0.9.2.md) | **한국어**

# 0.9.x에서 0.9.2로 업그레이드

## 요약

**모든 설치**

1. 데이터베이스를 백업하고 업그레이드합니다([업그레이드](#업그레이드)). 데이터베이스 마이그레이션 00062~00068은 저절로 돕니다(스키마 61에서 68).
2. Kubeast를 설치한 클러스터 말고 등록한 클러스터가 있으면 대상 클러스터 RBAC를 각각 다시 적용합니다([이유](#서비스-지식과-slo-리소스-alpha)). 하지 않으면 그 클러스터의 SLO 리소스만 읽지 못하고 다른 것은 그대로입니다.
3. 업그레이드 동안 열어 둔 화면은 새로고침합니다.

**해당할 때만**

| 이런 경우 | 할 일 |
|---|---|
| 0.9.0에서 올립니다 | [0.9.1에서 달라진 동작](upgrade-0.9.1.md#2-달라지는-동작)을 읽고 [확인할 네 가지](upgrade-0.9.1.md#3-올린-뒤-할-것)를 합니다 |
| 5분 넘게 도는 Helm hook이 있습니다 | `features.helmReleases.hookTimeout`을 늘립니다([Helm hook](#helm-hook의-시간-제한)) |
| Write를 복사한 사용자 정의 역할이 있습니다 | `resource.alertrule.write`를 넣습니다([역할](#write를-복사한-역할)) |
| 저장소·모델 주소 변경, kubeconfig 교체, Helm 값 저장, 공유 대시보드 저장, 상태 코드 판독을 하는 스크립트가 있습니다 | [주소](#저장소나-모델의-주소를-바꾸면-인증-정보를-다시-넣습니다), [kubeconfig](#kubeconfig-교체가-먼저-물을-수-있습니다), [Helm 값](#helm-값-저장이-먼저-물을-수-있습니다), [502](#클러스터의-자격-증명-거절은-502입니다), [공유 대시보드와 그 밖의 응답](#그-밖에-달라지는-응답과-동작) |
| MCP 클라이언트를 씁니다 | [AI와 MCP](#ai와-mcp) |
| AI 도구 권한이 있는 사용자 정의 역할, 도구 이름을 적는 MCP 클라이언트, 직접 만든 rule card가 있습니다 | [AI 도구 이름](#ai-도구-이름) |
| 네임스페이스로 제한한 권한을 줍니다 | [AI와 MCP](#ai와-mcp) |
| 수집기에서 감사 행 수를 셉니다 | Helm 쓰기 하나가 두 행입니다([감사 행](#helm-쓰기는-감사-행-둘을-남깁니다)) |
| 감사 행을 webhook이나 email로 링크로컬이나 클라우드 메타데이터 주소로, 또는 그런 주소의 프록시를 거쳐 내보냅니다 | 다른 주소로 바꿉니다([그 밖의 동작](#그-밖에-달라지는-응답과-동작)) |
| `resource.configmap.edit`(`resource.*.edit`에 들어 있습니다)도 `resource.secret.reveal`도 없이 ConfigMap을 읽는 사람이 있습니다 | [ConfigMap 값](#configmap-값의-일부를-가립니다) |
| `resource.objects.read`만 있고 `resource.*.read`가 없는 사용자 정의 역할이 있습니다 | [커스텀 리소스 API](#커스텀-리소스-api) |
| 차트 스키마가 주소나 다른 파일을 가리키는 릴리스가 있습니다 | [차트 스키마](#자기-밖을-가리키는-차트-스키마) |
| 인증이나 테넌트가 있는 저장소가 리다이렉트 뒤에 있습니다 | [저장소 리다이렉트](#인증이나-테넌트가-있는-저장소의-리다이렉트) |
| 여러 클러스터가 함께 쓰는 지표 저장소가 있습니다 | 클러스터 라벨이 없는 규칙에 라벨을 답니다([공유 지표 저장소의 규칙](#공유-지표-저장소의-규칙)) |
| 15초보다 드물게 수집하는 지표 저장소가 있습니다 | **수집 간격**을 정합니다(Admin → Clusters, 또는 `features.prometheus.scrapeInterval`) |

**할 일 없음**

- 없어지거나 이름이 바뀐 차트 값은 없습니다.
- 스위치가 있는 새 기능은 켜기 전까지 꺼져 있습니다. `serviceKnowledge.enabled`, `ai.serviceKnowledge`, `modules.dashboards.provisioning`은 꺼짐이고 `alerting.mode`는 `a` 그대로입니다. 스위치가 없는 새 화면은 업그레이드하면 보입니다. Infra Map(beta), Dock, 그리고 클러스터가 둘 이상일 때의 Fleet입니다.

## 업그레이드

먼저 데이터베이스를 백업하세요([데이터베이스 백업과 복원](database-backup-restore.md)). 스키마가 61에서 68로 올라갑니다.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.2 \
  -n kubeast --reset-then-reuse-values
```

Docker Compose는 `v0.9.2`를 받은 곳에서 `./install-docker.sh --port <쓰는 포트>`로 올립니다. `docker compose up -d`를 직접 실행한다면 뒤에 `docker compose restart gateway`를 실행하세요.

0.8.5 이하라면 먼저 0.9.0으로 올리세요([0.8.5에서 0.9.0으로 업그레이드](upgrade-0.9.0.md)).

## 서비스 지식과 SLO 리소스 (alpha)

- `serviceKnowledge.enabled`는 기본 꺼짐입니다. 켜면 `GET /api/v1/cluster/service-context`가 워크로드의 주석(없으면 라벨) `service.kubeast.io/owner` · `/tier` · `/lifecycle` · `/runbook` · `/slo`에 적힌 소유자, 등급, 수명 단계, 런북, SLO를 답합니다. 이름은 `serviceKnowledge.keys`로 바꿉니다. 워크로드와 파드의 창에 "Service context"로 보이고, 적은 것이 없으면 이 절은 보이지 않습니다. 다만 SLO 리소스를 못 읽었으면 적은 것이 없어도 그 말은 보입니다.
- **대상 클러스터 RBAC를 다시 적용하세요.** `kubeast:cluster-reader`가 Sloth의 `prometheusservicelevels`와 Pyrra의 `servicelevelobjectives`에 `get` · `list` · `watch`를 줍니다. 스위치를 꺼 둬도 같습니다. 차트를 설치한 클러스터에는 차트가 적용하고, 다른 클러스터는 [클러스터 준비물 §1](cluster-requirements.md#1-권한rbac--모든-대상-클러스터)을 따르세요.
- `ai.serviceKnowledge`는 기본 꺼짐이고 `serviceKnowledge.enabled`가 있어야 합니다(없으면 렌더가 멈춥니다). 켜면 AI가 워크로드나 파드를 describe할 때 답 맨 앞에 그 정보와 SLO를 표시한 한 줄이 붙습니다. 부른 사람 신원으로 읽으며(MCP 클라이언트와 floating chat도 같은 도구를 씁니다), 객체와 SLO 리소스를 쓴 사람의 글이 모델에 갑니다.
- Sloth · Pyrra 리소스는 워크로드와 같은 네임스페이스에 있을 때만 이어집니다([§24](cluster-requirements.md#24-서비스-지식-slo-리소스-alpha)).
- 배포 모듈은 Score 파일의 주석을 만든 객체에 옮기지 않습니다. patches에 `metadata.annotations...` 경로를 써서 다세요.

## 조사 보고서에 서비스 정보를 남깁니다 (alpha)

- `serviceKnowledge.enabled`와 `features.alertInvestigation`을 켜면 알림 조사가 시작될 때 알림이 가리키는 객체의 소유자 · 등급 · 수명 단계 · 런북을 읽어 보고서 창에 보이려고 남깁니다([AI 알림](ai-alerts.md)). 객체를 쓴 사람의 글이며, 어노테이션을 지우거나 스위치를 꺼도 `retention.investigationDays`가 그 행을 지울 때까지 조사에 남습니다. 보고서를 열 수 있는 사람이 봅니다.
- 읽기는 `kubeast:investigator`가 이미 가진 권한으로 합니다. RBAC 변경은 없습니다.
- **데이터베이스:** 마이그레이션 00065가 null을 허용하는 칸 `alert_investigations.service_context`를 더합니다. 이전 조사와 스위치를 끈 설치에서는 비어 있습니다. 0.9.x로 되돌리면(`helm rollback`) Down 마이그레이션은 돌지 않아 칸이 남고, 0.9.x는 스키마 61 이상을 기다리며 이 칸을 읽지 않습니다.

## 파일로 만드는 대시보드

`modules.dashboards.provisioning`([대시보드](dashboards.md#파일로-만드는-대시보드))은 업그레이드 뒤에도 꺼져 있고, 켜기 전에는 아무것도 달라지지 않습니다. 새 권한 `admin.dashboards.provisioning`은 어느 역할에도 따로 주지 않지만, 이미 `admin.*`(또는 `*`)을 가진 역할은 업그레이드하는 순간부터 갖습니다. 0.9.x로 되돌리면 파일로 만든 대시보드는 고치고 지울 수 있는 보통 대시보드로 남습니다. 다시 올리면 훑기가 그 변경을 파일 내용으로 덮고, 지운 것은 되살립니다.

## 공유 지표 저장소의 규칙

여러 클러스터가 함께 쓰는 지표 저장소에서는 cluster 라벨이 없는 규칙의 식과 주석이 더 보이지 않습니다. Rules 탭, coverage, AI가 그 수를 알리고, 이 클러스터에서 울리는 것은 이름과 상태가 보입니다. 규칙에 cluster 라벨을 붙이면 다시 보입니다. `alerting.mode: b`에서 클러스터의 알림 규칙을 쓸 대상은 새 표에 저장하며 0.9.x는 이 표를 읽지 않습니다.

## Helm hook의 시간 제한

- **5분 넘게 돌던 hook은 이제 실패합니다.** Kubeast의 값 변경, 롤백, 삭제(uninstall), 시험은 `helm --timeout`처럼 hook 실행 한 번마다, 그리고 그 앞뒤의 hook 삭제마다 `features.helmReleases.hookTimeout`(기본 `5m`)까지 기다립니다. 전에는 제한이 없어 오래 걸리는 DB 마이그레이션 hook도 성공할 수 있었습니다. 그런 hook이 있으면 값을 늘리세요.
- 제한은 기다림 하나마다이고 작업 전체의 제한이 아닙니다. 화면은 55초 뒤에 기다리기를 멈추고 작업이 아직 진행 중일 수 있다고 알립니다. 서버는 계속합니다.
- 실패한 롤백의 리비전은 `pending-rollback`이 아니라 `failed`로 남습니다. 롤백 도중에 서버가 멈추면 `pending-rollback`으로 남으며, 롤백을 한 번 더 하면 풀립니다.

## Helm 값 저장이 먼저 물을 수 있습니다

- 저장된 차트와 값으로는 만들어지지 않는 리소스가 삭제되는 저장은 이제 `PUT .../values`가 409 `removes_resources`를 답합니다. 삭제하려면 답에 담긴 리소스 목록(또는 미리 보기의 `removes`)을 `confirmRemoved`로 보내세요. 목록에 없는 것이 삭제되는 저장은 다시 거절합니다. 업그레이드 동안 열어 둔 화면은 새로 고치세요.

## 자기 밖을 가리키는 차트 스키마

- **이런 release는 콘솔에서 값을 더는 바꿀 수 없습니다.** 차트의 `values.schema.json`에 `http`, `https`, `file` 주소나 `defs.json` 같은 다른 파일을 가리키는 `$ref`가 있으면 미리보기와 저장이 400입니다. 글은 `values don't meet the specifications of the schema(s)`로 시작하고 `external schema $ref resolution is not supported`를 담습니다. 값이 틀린 것은 아닙니다. 같은 파일 안의 `$ref`(`#/...`)는 전처럼 읽습니다. 하위 차트가 있는 release는 전처럼 다른 글(`the values of a release with subcharts cannot be changed here`)로 거절합니다.
- 가리키는 내용을 파일 안에 담은 스키마(`#/$defs/...`)의 차트가 있으면 release를 그 차트로 올립니다. 하위 차트가 없는 release는 그 뒤 콘솔에서 다시 바꿀 수 있습니다.
- 그런 차트가 없는 동안에는 `helm get values <release> -n <namespace> -o yaml > values.yaml`로 지금 값을 모두 받아 고친 뒤 `helm upgrade <release> <chart> --version <설치된 버전> -n <namespace> -f values.yaml`을 실행합니다. Helm도 같은 글로 거절하고 차트를 믿을 때만 그 한 번에 `--skip-schema-validation`을 붙입니다. 밖을 가리키는 곳만이 아니라 차트와 하위 차트의 스키마 검사가 모두 꺼지므로, `--dry-run=server`로 먼저 보세요.

## ConfigMap 값의 일부를 가립니다

0.9.2부터 `resource.configmap.edit`(`resource.*.edit`에 들어 있습니다)와 `resource.secret.reveal`이 둘 다 없는 사용자는 ConfigMap 값의 일부가 가려진 채 읽습니다. Alertmanager 자격 증명, URL의 비밀번호와 웹 주소 사용자 이름 자리의 긴 토큰, Slack·Discord·Logic Apps 웹훅 주소, 값 안에 적힌 Secret의 값입니다([기능](features.md)). `DB_PASSWORD: …`처럼 ConfigMap에 적힌 다른 비밀은 계속 보입니다. 기본 역할에서는 Read입니다. 끄는 설정은 없습니다. 값 전체가 필요한 역할에는 `resource.secret.reveal`을 주세요.

## 저장소나 모델의 주소를 바꾸면 인증 정보를 다시 넣습니다

- **주소만 바꾸는 스크립트는 이제 400을 받을 수 있습니다.** `PATCH /api/v1/clusters/{id}`(`prometheus_url`, `log_search_url`, `trace_store_url`)와 `PATCH /api/v1/clusters/{id}/stores/{signal}/{name}`(`url`)은 인증 정보가 저장되어 있고 요청에 인증 칸이 없으면 scheme, host, port가 다른 주소를 거절합니다. 새 주소와 함께 인증 정보(`prometheus_auth`, `log_search_auth`, `trace_store_auth`, `auth`)를 보내거나, `{"type":"none"}`을 보내 지웁니다. URL이 비어 있었거나 Service로 지정한 저장소도 다른 주소로 봅니다. 경로만 바꾸면 인증 정보는 그대로입니다.
- **모델의 추가 헤더도 같습니다.** 추가 헤더가 저장된 모델에서 provider나 `base_url`의 scheme, host, port를 바꾸는 `PATCH /api/v1/ai/model-configs/{id}`는 400입니다. 헤더 값을 다시 보내거나(`***` 제외) `"extra_headers": {}`를 보내야 합니다.
- 모델 편집 창에서 **Base URL**을 비우면 이제 저장된 주소가 지워집니다.

## 인증이나 테넌트가 있는 저장소의 리다이렉트

인증이나 테넌트를 설정한 지표, 로그, 트레이스, 프로파일, 알림 저장소가 다른 곳으로 리다이렉트하면 이제 답을 읽지 않습니다. 화면에는 저장소의 리다이렉트를 따라가지 않았다고 나옵니다(`the store's redirect was not followed`). 다른 port로 넘기는 경우(http에서 https, 80에서 443은 허용)와 https에서 http로 넘기는 경우가 해당하고, chart 값으로 정한 저장소는 다른 host나 하위 도메인으로 넘기는 경우도 해당합니다. 저장소 URL을 실제로 답하는 주소로 바꾸세요. 등록한 저장소는 Admin → Clusters에서, chart 값 저장소는 값(`features.*.url`)에서 바꿉니다. 인증과 테넌트가 둘 다 없으면 전처럼 따라갑니다. [클러스터 요구 사항](cluster-requirements.md)을 보세요.

## kubeconfig 교체가 먼저 물을 수 있습니다

- **kubeconfig를 바꾸는 스크립트는 이제 409를 받을 수 있습니다.** Kubeast가 새 클러스터를 등록된 클러스터와 비교할 수 없으면 `PATCH /api/v1/clusters/{id}`는 `code: cluster_not_compared`인 409로 답합니다. 같은 클러스터인지 확인한 뒤 `accept_uncompared_kubeconfig: true`를 넣어 다시 보냅니다. 새 자격 증명이 `kube-system` Namespace를 읽을(get) 수 있고(ClusterRole `kubeast-impersonator`가 줍니다) 등록된 클러스터의 UID를 알면 정기 교체는 묻지 않습니다. 그런 자격 증명으로 한 번 받아들여 바꾸면 UID가 기록됩니다. 이 필드를 늘 보내지 말고 그 권한을 주세요.

## 커스텀 리소스 API

`/api/v1/custom-resources/{group}/{version}/{plural}`(목록, 상세, 지우기)은 클러스터의 discovery에 나오는, Kubernetes 자체의 그룹이 아닌 그룹의 리소스를 다룹니다. 그 밖의 종류는 여기서 404이고 자기 경로를 씁니다.

- **`resource.objects.read`만 있고 `resource.*.read`가 없는 사용자 정의 역할은 여기서도 PolicyReport와 ClusterPolicyReport를 읽지 못합니다.** Policy Reports 화면과 같습니다. 읽게 하려면 `resource.*.read`를 줍니다.

## Write를 복사한 역할

내장 Write 역할에는 새 권한 `resource.alertrule.write`가 있습니다. Write를 복사한 사용자 정의 역할에는 들어가지 않습니다. 넣기 전까지 그 역할을 가진 사람은 Write를 줄 수 없습니다. 요청은 `cannot grant permissions you do not hold`로 거절됩니다.

## AI와 MCP

- **쓰기 도구의 정의에 없는 인자는 이제 거절합니다**(`takes no argument …`). AI Chat에서는 승인 카드 전에, MCP 클라이언트에는 tool-server에서 거절하며 아무것도 실행하지 않습니다. 인자를 더 보내는 클라이언트는 보내지 않도록 고쳐야 합니다. 적힌 그대로 쓸 수 없는 값, 같은 뜻의 인자 둘, 클러스터 범위 종류에 준 namespace도 같은 방식으로 거절합니다.
- 업그레이드 전에 만든 rollout 되돌리기 승인 카드는 리비전이 없어 실행되지 않습니다. 되돌리기를 다시 요청하세요.
- **권한이 네임스페이스로 제한돼 있으면 AI와 MCP 도구는 그 네임스페이스와 그 Namespace 객체만 답합니다.** 네임스페이스가 없는 다른 객체는 `cannot be seen in this scope`로 답합니다.
- tool-server의 `TOOL_SERVER_KUBECTL_PROXY=false`이면 kubectl 도구는 네임스페이스로 제한된 사용자를 거절합니다.
- API 키로 쓰는 MCP: auth-service가 키를 확인할 수 없으면 `401`이 아니라 `Retry-After`가 붙은 `503`을 답합니다.
- `since`만 준 `metrics_query`는 이제 그 구간의 점들을 돌려줍니다. 식이 이미 그만큼 뒤를 보면 값 하나입니다. 값 하나가 필요하면 식에 기간을 쓰세요.

## AI 도구 이름

지표와 로그를 읽는 도구의 이름이 저장소 이름에서 읽는 대상의 이름으로 바뀌었습니다. 권한은 `ai.tool.<이름>`입니다.

| 이전 이름 | 새 이름 |
|---|---|
| `prometheus_query` | `metrics_query` |
| `prometheus_metrics` | `metrics_names` |
| `prometheus_labels` | `metrics_labels` |
| `prometheus_rules` | `metrics_rules` |
| `prometheus_targets` | `metrics_targets` |
| `loki_query` | `logs_query` |
| `loki_labels` | `logs_labels` |
| `loki_patterns` | `logs_patterns` |

- 기본 역할은 서버가 켜질 때 새 권한을 받습니다. 이전 권한은 서버가 켜질 때 모든 사용자 정의 역할에서 지워지므로 Admin → Roles에서 새 권한을 고르십시오. 이전 권한만 있던 역할은 권한이 없는 역할이 되며, 권한을 고를 때까지 그 역할을 받은 것만으로는 어떤 클러스터에도 들어갈 수 없습니다. auth-service는 역할 이름과 지운 권한 이름을 로그에 남깁니다.
- 사용자 정의 역할을 저장할 때 이전 이름이 적힌 `Unknown permissions`로 거절되면 화면을 새로 고치십시오. 그래도 거절되면 업그레이드하는 동안 이전 버전의 Pod가 그 이름을 다시 쓴 것입니다. auth-service를 다시 시작하십시오(`kubectl -n kubeast rollout restart deploy/auth-service`).
- MCP 클라이언트와 직접 만든 rule card(`ai.ruleCards.cards`)는 새 이름을 씁니다. 이전 이름의 도구는 없습니다.
- 지표 `kubeast_ai_tool_calls_total`의 `tool`과 감사 행 `ai.tool.call`, `ai.mcp.call`의 도구 이름은 업그레이드한 뒤부터 새 이름입니다. 전에 쓰인 행은 이전 이름을 그대로 가지므로, 도구 이름을 적은 질의나 알림이 있으면 고치십시오.
- 저장된 대화는 전처럼 읽힙니다.

## Helm 쓰기는 감사 행 둘을 남깁니다

롤백, 값 변경, 삭제, 시험은 실행 전에 한 행(`after.phase: started`, 결과 `unknown`)을 쓰고 끝난 뒤 결과 행을 씁니다. 쓰기 하나를 한 행으로 세는 수집기나 보고서는 둘로 셉니다.

## 그 밖에 달라지는 응답과 동작

- 클러스터에 없는 로그·트레이스 저장소 이름으로 읽으면 `404`입니다. 클러스터의 저장소 목록을 못 읽는 동안에는 `503`입니다. 설치 전체의 저장소가 대신 답하지 않습니다.
- 로그·트레이스·프로파일·지표 저장소의 큰 답은, k8s-service가 10초 안에 담을 메모리를 못 구하면 읽기를 좁히라는 `503`이 됩니다(`kubeast_store_read_refusals_total`이 셉니다).
- 이벤트가 아주 많은 클러스터에서 객체의 이벤트를 8초 안에 읽지 못하면 상세 조회는 `events` 없이 `events_error`에 까닭을 담아 답하고, 노드 이벤트(`GET /api/v1/nodes/{name}/events`)는 `503`입니다. 들고 있던 큰 목록으로 만든 타임라인 답은 `summary.read_at`에 읽은 때를 적습니다. 새로 생긴 `late_ok=true`를 붙인 요청만 그 앞의 목록을 받을 수 있고, 그때는 `summary.newer_not_ready`가 있습니다.
- 조회와 커스텀 리소스 경로는 Kubernetes가 받을 수 없는 이름에 `400`을 답합니다.
- 공유·팀 대시보드나 공유 라이브러리 패널을 저장할 때, 저장하는 사람이 읽을 수 없는 클러스터나 저장소, 또는 그 클러스터에 없는 저장소를 새로 적으면 필드를 말하는 `400`입니다. 더 많은 사람에게 공유할 때는 이미 적혀 있던 이름도 모두 봅니다.
- Cluster Hygiene: 못 읽은 목록에서 센 수는 0 대신 `N+`나 "읽지 못함"으로 보입니다. 0.9.2 전에 저장한 서명 기록에는 그 표시가 없어 0 그대로입니다.
- 클러스터의 Prometheus URL 없이 지표 테넌트만 저장하면 `400`입니다(그 테넌트는 보내진 적이 없습니다). 전에 저장한 것은 다른 칸을 바꾸는 것을 막지 않습니다.
- Namespace 설명의 `resource_counts`는 나열하지 못한 종류에 0이 아니라 `null`을 줍니다(Read 역할의 Secret).
- 클러스터 창에서 Prometheus 주소를 바꾸면(`PATCH /api/v1/clusters/{id}`의 `prometheus_url`) 그 지표 저장소의 수집 간격이 지워집니다. 다시 정하세요.
- `webhook`과 `email` 감사 내보내기(audit sink)는 링크로컬 주소와 클라우드 메타데이터 주소, `metadata`라는 짧은 이름으로 부르는 Service, 링크로컬 주소의 프록시를 거절합니다. 허용하는 설정은 없으므로 주소를 바꾸세요. auth-service 로그에는 `cloud metadata and link-local addresses are not allowed`가 남고, 행은 기다렸다가 주소를 바꾸면 나갑니다([주소 목록](audit-log-plan.md)).
- 클러스터 변수에 `multi: true`가 이미 있던 모든 클러스터(`*`) 대시보드는 이제 클러스터를 여럿 고를 수 있고, 저장된 값에 적힌 클러스터들로 열립니다.
- 템플릿으로 이미 만든 대시보드는 옛 질의를 그대로 씁니다. 바뀐 질의를 쓰려면 Templates 탭에서 다시 만드세요.
- 클러스터 상태 확인을 끄면(`multicluster.healthcheckIntervalSec: 0`) 마지막으로 저장된 상태 대신 "Unknown"으로 보입니다.
- 클러스터 안 Prometheus의 규칙 · TSDB 답이 32 MiB를 넘거나 exemplar 답이 16 MiB를 넘으면 이제 오류입니다.
- 그 사이 주소가 바뀌었으면 저장소 자격 증명 저장은 409 `store_address_changed`로 답합니다. 클러스터를 다시 읽고 저장하세요.
- 대시보드 모듈을 켜면 알림 저장소와 AI 알림 조사가 없어도 메뉴에 **Alerts**가 보입니다. 접근이 네임스페이스로 제한되지 않은 사람에게 보입니다(`alerting.mode: b`에서는 `resource.pod.read`도 필요합니다).

## 클러스터의 자격 증명 거절은 502입니다

- **상태 코드를 읽는 스크립트는 다른 값을 받습니다.** 등록한 클러스터의 API 서버가 Kubeast의 자격 증명을 거절하면, 전에는 `401`이던 답이 이제 `502`와 `code: cluster_credentials_refused`, 클러스터 id로 옵니다. `401`은 콘솔 자신의 로그인에만 씁니다. `GET /api/v1/cluster/cost/status`도 `200`과 `check_failed` 대신 같은 `502`로 답합니다. Cluster Hygiene 보고(`GET /api/v1/cluster/hygiene`, CSV·JSON 내려받기 포함)도 모든 목록을 읽지 못한 `200` 대신 같은 `502`로 답하고, 그런 클러스터의 서명은 같은 답으로 거절되어 저장되지 않습니다. `GET /api/v1/cluster/cost`는 전에도 `502`였고 이제 `code`가 붙습니다.

## 0.9.x로 되돌리기

```bash
helm history kubeast -n kubeast                        # 업그레이드 전 리비전
helm rollback kubeast <revision> -n kubeast
```

`alerting.mode: c`를 켰으면 되돌리기 전에 [엔진 켜기 · 끄기](configuration.md#알림-모드-alertingmode)의 순서로 먼저 끕니다. 규칙을 끄고 해소 알림이 나갈 때까지 기다립니다. 엔진을 켠 채 되돌리면 울리던 알림이 알림함에 `firing`으로 남고 해소를 보낼 것이 없습니다.

0.9.2에서 만든 답은 저장한 대화에 남습니다. 0.9.x에서는 `metrics_query`나 `logs_query`로 읽은 답의 그래프 아래에 **패널로 저장**이 없고, 그래프가 아닌 읽기에는 표나 로그 카드가 없습니다. [새 도구 이름](#ai-도구-이름)으로 바꾼 MCP 클라이언트는 옛 이름으로 되돌리세요. 0.9.x는 새 이름에 `unknown tool`로 답합니다.

Docker Compose는 되돌아갈 태그(`v0.9.1`이나 `v0.9.0`)를 받고 `./install-docker.sh --port <쓰는 포트>`를 실행합니다. `docker compose up -d`를 직접 실행한다면 그 뒤에 `docker compose restart gateway`를 실행하세요.

0.9.x는 이 릴리스가 더한 권한을 모릅니다. `admin.dashboards.provisioning`과 알림 엔진의 `resource.alertrule.write`, `resource.alertreceiver.write`, `admin.alerting.manage`, 그리고 [AI 도구 이름](#ai-도구-이름)의 새 `ai.tool.` 이름 여덟 개입니다. 이 가운데 하나가 든 사용자 정의 역할을 저장하면 400 `Unknown permissions`입니다(역할 화면은 그 역할이 가진 키를 모두 다시 보냅니다). 되돌리기 전에 이 키들을 직접 적은 사용자 정의 역할에서 빼십시오(`admin.*`, `ai.tool.*`, `*` 같은 와일드카드는 그대로 둡니다). 업그레이드가 지운 이전 도구 권한은 되살아나지 않으므로, 되돌린 뒤 그 도구가 필요한 사용자 정의 역할에서 다시 고르십시오. 업그레이드가 끝나기 전에 되돌렸으면 auth-service를 한 번 다시 시작하십시오(`kubectl -n kubeast rollout restart deploy/auth-service`). 기본 역할은 auth-service가 켜질 때 권한을 받습니다.

업그레이드는 데이터베이스를 스키마 61에서 68로 올립니다. 마이그레이션 00062~00066과 00068은 더하기만 하고(00068은 지표 저장소의 수집 간격이며 0.9.x는 건드리지도 쓰지도 않습니다. 15초보다 뜸하게 수집하는 저장소는 업그레이드 뒤 Admin → Clusters의 **수집 간격** 칸이나 `features.prometheus.scrapeInterval`에 적으세요), 00067은 프로파일 저장소 종류로 `parca`를 허용합니다. 0.9.x는 Parca 저장소를 읽지 않습니다. Parca 저장소가 클러스터의 기본 프로파일 저장소이면, 0.9.x에서 다른 저장소를 지정하지 않은 읽기는 프로파일이 설정되지 않았다고 답합니다.

0.9.x는 0.9.2의 데이터베이스에서 돌고, `helm rollback`은 스키마를 그대로 둡니다. [라이브러리 변수](dashboards.md#library-variables)를 연결한 대시보드는 연결만 저장하는데 0.9.x는 그것을 모릅니다. 변수를 정의 없이 읽어 그 패널이 비고, query · custom 변수가 연결된 대시보드의 저장은 거절되며, 다른 종류의 연결이 있는 대시보드를 저장하면 연결과 정의가 사라집니다. 그래서 되돌린 직후, 누가 저장하기 전에 데이터베이스에서 연결을 풉니다.

1. 되돌리고 0.9.2 파드가 하나도 남지 않았는지 봅니다.
2. Kubeast의 데이터베이스에서 아래를 실행합니다. 연결된 변수마다 대시보드를 채울 수 있었던 경우에 라이브러리의 지금 정의가 그 변수의 이름 · 값 · 숨김 아래에 들어갑니다.

```sql
BEGIN;
UPDATE dash_dashboards d SET provision_hash = NULL, spec = jsonb_set(d.spec, '{variables}', (
  SELECT jsonb_agg(CASE WHEN v.id IS NULL THEN e.x ELSE v.model || (e.x - 'libraryVariable' - 'kind') END ORDER BY e.n)
  FROM jsonb_array_elements(d.spec->'variables') WITH ORDINALITY AS e(x, n)
  LEFT JOIN dash_library_variables v ON v.id = (e.x #>> '{libraryVariable,id}')::uuid
    AND v.scope_cluster IN ('*', d.scope_cluster)
    AND (v.visibility = 'shared' OR (d.visibility = 'private' AND v.owner_user_id = d.owner_user_id))))
WHERE jsonb_path_exists(d.spec, '$.variables[*].libraryVariable');
UPDATE dash_versions w SET document = jsonb_set(w.document, '{spec,variables}', (
  SELECT jsonb_agg(CASE WHEN v.id IS NULL THEN e.x ELSE v.model || (e.x - 'libraryVariable' - 'kind') END ORDER BY e.n)
  FROM jsonb_array_elements(w.document->'spec'->'variables') WITH ORDINALITY AS e(x, n)
  LEFT JOIN dash_library_variables v ON v.id = (e.x #>> '{libraryVariable,id}')::uuid
    AND (v.scope_cluster = w.scope_cluster OR (v.scope_cluster = '*' AND EXISTS (
      SELECT 1 FROM dash_library_variable_uses u WHERE u.dashboard_id = d.id AND u.library_variable_id = v.id)))
    AND (v.visibility = 'shared' OR (d.visibility = 'private' AND v.owner_user_id = d.owner_user_id))))
FROM dash_dashboards d
WHERE d.id = w.dashboard_id AND jsonb_path_exists(w.document, '$.spec.variables[*].libraryVariable');
DELETE FROM dash_library_variable_uses;
COMMIT;
```

3. 아래의 답이 0인지 확인합니다.

```sql
SELECT count(*) FROM dash_dashboards WHERE deleted_at IS NULL AND jsonb_path_exists(spec, '$.variables[*].libraryVariable');
```

대시보드를 채울 수 없었던 변수(남의 private, 다른 클러스터의 것)는 휴지통과 옛 버전에서도 연결 꼴로 남고, 0.9.x는 정의 없는 변수로 읽습니다. 대시보드는 받은 정의만큼(하나에 16 KiB까지) 커지므로, 저장 크기 상한에 가까운 것은 다음 저장이 거절될 수 있습니다.

다시 올려도 변수는 다시 연결되지 않습니다. SQL이 만든 복사본으로 남으므로, 라이브러리의 정의를 쓸 대시보드에서 다시 연결합니다.
