[English](../upgrade-0.9.2.md) | **한국어**

# 0.9.x에서 0.9.2로 업그레이드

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

여러 클러스터가 함께 쓰는 지표 저장소에서는 cluster 라벨이 없는 규칙의 식과 주석이 더 보이지 않습니다. Rules 탭, coverage, AI가 그 수를 알리고, 이 클러스터에서 울리는 것은 이름과 상태가 보입니다. 규칙에 cluster 라벨을 붙이면 다시 보입니다. `alerting.mode: b`에서 클러스터의 알림 규칙을 쓸 대상은 새 표에 저장하며 0.9.x는 이 표를 읽지 않습니다.

## Helm hook의 시간 제한

- **5분 넘게 돌던 hook은 이제 실패합니다.** Kubeast의 값 변경, 롤백, 삭제(uninstall), 시험은 `helm --timeout`처럼 hook 실행 한 번마다, 그리고 그 앞뒤의 hook 삭제마다 `features.helmReleases.hookTimeout`(기본 `5m`)까지 기다립니다. 전에는 제한이 없어 오래 걸리는 DB 마이그레이션 hook도 성공할 수 있었습니다. 그런 hook이 있으면 값을 늘리세요.
- 제한은 기다림 하나마다이고 작업 전체의 제한이 아닙니다. 화면은 55초 뒤에 기다리기를 멈추고 작업이 아직 진행 중일 수 있다고 알립니다. 서버는 계속합니다.
- 실패한 롤백의 리비전은 `pending-rollback`이 아니라 `failed`로 남습니다. 롤백 도중에 서버가 멈추면 `pending-rollback`으로 남으며, 롤백을 한 번 더 하면 풀립니다.
- 저장된 차트와 값으로는 만들어지지 않는 리소스가 삭제되는 저장은 이제 `PUT .../values`가 409 `removes_resources`를 답합니다. 삭제하려면 답에 담긴 리소스 목록(또는 미리 보기의 `removes`)을 `confirmRemoved`로 보내세요. 목록에 없는 것이 삭제되는 저장은 다시 거절합니다. 업그레이드 동안 열어 둔 화면은 새로 고치세요.

## 자기 밖을 가리키는 차트 스키마

- **이런 release는 콘솔에서 값을 더는 바꿀 수 없습니다.** 차트의 `values.schema.json`에 `http`, `https`, `file` 주소나 `defs.json` 같은 다른 파일을 가리키는 `$ref`가 있으면 미리보기와 저장이 400입니다. 글은 `values don't meet the specifications of the schema(s)`로 시작하고 `external schema $ref resolution is not supported`를 담습니다. 값이 틀린 것은 아닙니다. 같은 파일 안의 `$ref`(`#/...`)는 전처럼 읽습니다. 하위 차트가 있는 release는 전처럼 다른 글(`the values of a release with subcharts cannot be changed here`)로 거절합니다.
- 가리키는 내용을 파일 안에 담은 스키마(`#/$defs/...`)의 차트가 있으면 release를 그 차트로 올립니다. 하위 차트가 없는 release는 그 뒤 콘솔에서 다시 바꿀 수 있습니다.
- 그런 차트가 없는 동안에는 `helm get values <release> -n <namespace> -o yaml > values.yaml`로 지금 값을 모두 받아 고친 뒤 `helm upgrade <release> <chart> --version <설치된 버전> -n <namespace> -f values.yaml`을 실행합니다. Helm도 같은 글로 거절하고 차트를 믿을 때만 그 한 번에 `--skip-schema-validation`을 붙입니다. 밖을 가리키는 곳만이 아니라 차트와 하위 차트의 스키마 검사가 모두 꺼지므로, `--dry-run=server`로 먼저 보세요.

## ConfigMap 값의 일부를 가립니다

0.9.2부터 `resource.configmap.edit`와 `resource.secret.reveal`이 둘 다 없는 사용자는 ConfigMap 값의 일부가 가려진 채 읽습니다. Alertmanager 자격 증명, URL의 비밀번호와 웹 주소 사용자 이름 자리의 긴 토큰, Slack·Discord·Logic Apps 웹훅 주소, 값 안에 적힌 Secret의 값입니다([기능](features.md)). `DB_PASSWORD: …`처럼 ConfigMap에 적힌 다른 비밀은 계속 보입니다. 기본 역할에서는 Read입니다. 끄는 설정은 없습니다. 값 전체가 필요한 역할에는 `resource.secret.reveal`을 주세요.

## 저장소나 모델의 주소를 바꾸면 인증 정보를 다시 넣습니다

- **주소만 바꾸는 대본은 이제 400을 받을 수 있습니다.** `PATCH /api/v1/clusters/{id}`(`prometheus_url`, `log_search_url`, `trace_store_url`)와 `PATCH /api/v1/clusters/{id}/stores/{signal}/{name}`(`url`)은 인증 정보가 저장되어 있고 요청에 인증 칸이 없으면 scheme, host, port가 다른 주소를 거절합니다. 새 주소와 함께 인증 정보(`prometheus_auth`, `log_search_auth`, `trace_store_auth`, `auth`)를 보내거나, `{"type":"none"}`을 보내 지웁니다. URL이 비어 있었거나 Service로 지정한 저장소도 다른 주소로 봅니다. 경로만 바꾸면 인증 정보는 그대로입니다.
- **모델의 추가 헤더도 같습니다.** 추가 헤더가 저장된 모델에서 provider나 `base_url`의 scheme, host, port를 바꾸는 `PATCH /api/v1/ai/model-configs/{id}`는 400입니다. 헤더 값을 다시 보내거나(`***` 제외) `"extra_headers": {}`를 보내야 합니다.
- 모델 편집 창에서 **Base URL**을 비우면 이제 저장된 주소가 지워집니다.

## 인증이나 테넌트가 있는 저장소의 리다이렉트

인증이나 테넌트를 설정한 지표, 로그, 트레이스, 프로파일, 알림 저장소가 다른 곳으로 리다이렉트하면 이제 답을 읽지 않습니다. 화면에는 저장소의 리다이렉트를 따라가지 않았다고 나옵니다(`the store's redirect was not followed`). 다른 port로 넘기는 경우(http에서 https, 80에서 443은 허용)와 https에서 http로 넘기는 경우가 해당하고, chart 값으로 정한 저장소는 다른 host나 하위 도메인으로 넘기는 경우도 해당합니다. 저장소 URL을 실제로 답하는 주소로 바꾸세요. 등록한 저장소는 관리자 → 클러스터에서, chart 값 저장소는 값(`features.*.url`)에서 바꿉니다. 인증과 테넌트가 둘 다 없으면 전처럼 따라갑니다. [클러스터 요구 사항](cluster-requirements.md)을 보세요.

## kubeconfig 교체가 먼저 물을 수 있습니다

- **kubeconfig를 바꾸는 대본은 이제 409를 받을 수 있습니다.** Kubeast가 새 클러스터를 등록된 클러스터와 비교할 수 없으면 `PATCH /api/v1/clusters/{id}`는 `code: cluster_not_compared`인 409로 답합니다. 같은 클러스터인지 확인한 뒤 `accept_uncompared_kubeconfig: true`를 넣어 다시 보냅니다. 새 자격 증명이 `kube-system` Namespace를 읽을(get) 수 있고(ClusterRole `kubeast-impersonator`가 줍니다) 등록된 클러스터의 UID를 알면 정기 교체는 묻지 않습니다. 그런 자격 증명으로 한 번 받아들여 바꾸면 UID가 기록됩니다. 이 필드를 늘 보내지 말고 그 권한을 주세요.

## 커스텀 리소스 API

`/api/v1/custom-resources/{group}/{version}/{plural}`(목록, 상세, 지우기)은 클러스터의 discovery에 나오는, Kubernetes 자체의 그룹이 아닌 그룹의 리소스를 다룹니다. 그 밖의 종류는 여기서 404이고 자기 경로를 씁니다.

- **`resource.objects.read`만 있고 `resource.*.read`가 없는 사용자 정의 역할은 여기서도 PolicyReport와 ClusterPolicyReport를 읽지 못합니다.** Policy Reports 화면과 같습니다. 읽게 하려면 `resource.*.read`를 줍니다.

## 0.9.x로 되돌리기

0.9.x는 이 릴리스가 더한 권한을 모릅니다. `admin.dashboards.provisioning`과 알림 엔진의 `resource.alertrule.write`, `resource.alertreceiver.write`, `admin.alerting.manage`입니다. 이 가운데 하나가 든 사용자 정의 역할을 저장하면 400 `Unknown permissions`입니다(역할 화면은 그 역할이 가진 키를 모두 다시 보냅니다). 되돌리기 전에 이 키들을 직접 적은 사용자 정의 역할에서 빼십시오(`admin.*`이나 `*`을 가진 역할은 할 일이 없습니다).

`alerting.mode: c`를 켰으면 되돌리기 전에 [엔진 켜기 · 끄기](configuration.md#알림-모드-alertingmode)의 순서로 먼저 끕니다. 규칙을 끄고 해소 알림이 나갈 때까지 기다립니다. 엔진을 켠 채 되돌리면 울리던 알림이 알림함에 `firing`으로 남고 해소를 보낼 것이 없습니다.

업그레이드는 데이터베이스를 스키마 61에서 68로 올립니다. 이주 00062~00066과 00068은 더하기만 하고(00068은 지표 저장소의 수집 간격이며 0.9.x는 건드리지도 쓰지도 않습니다. 15초보다 뜸하게 수집하는 저장소는 업그레이드 뒤 Admin → Clusters의 **수집 간격** 칸이나 `features.prometheus.scrapeInterval`에 적으세요), 00067은 프로파일 저장소 종류로 `parca`를 허용합니다. 0.9.x는 Parca 저장소를 읽지 않습니다. Parca 저장소가 클러스터의 기본 프로파일 저장소이면, 0.9.x에서 다른 저장소를 지정하지 않은 읽기는 프로파일이 설정되지 않았다고 답합니다.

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

## 클러스터의 자격 증명 거절은 502입니다

- **상태 코드를 읽는 대본은 다른 값을 받습니다.** 등록한 클러스터의 API 서버가 Kubeast의 자격 증명을 거절하면, 전에는 `401`이던 답이 이제 `502`와 `code: cluster_credentials_refused`, 클러스터 id로 옵니다. `401`은 콘솔 자신의 로그인에만 씁니다. `GET /api/v1/cluster/cost/status`도 `200`과 `check_failed` 대신 같은 `502`로 답하고, `GET /api/v1/cluster/cost`도 같습니다.
