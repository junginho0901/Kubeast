[English](../upgrade-0.9.1.md) | **한국어**

# 0.9.0에서 0.9.1로 업그레이드

0.9.1은 0.9.0의 결함을 고칩니다. 차트 값과 데이터베이스 테이블은 바뀌지 않습니다. 고친 내용은 [변경 기록](../../CHANGELOG.md)(영어)에 있습니다.

## 1. 업그레이드

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.1 \
  -n kubeast --reset-then-reuse-values
```

Docker Compose는 `v0.9.1`을 받은 곳에서 `./install-docker.sh --port <쓰는 포트>`로 올립니다. `docker compose up -d`를 직접 실행한다면 뒤에 `docker compose restart gateway`를 실행하세요.

0.8.5 이하라면 먼저 0.9.0으로 올리세요([0.8.5에서 0.9.0으로 업그레이드](upgrade-0.9.0.md)).

## 2. 달라지는 동작

- AI가 네임스페이스에 속한 오브젝트를 바꾸려면 네임스페이스를 지정해야 합니다. 지정하기 전에는 실행하지 않습니다. AI Chat과 MCP 모두 그렇습니다.
- 앞으로 기본 템플릿에서 만드는 대시보드와, 올리자마자 Drilldown은 rate 창이 1분에서 4분으로 넓어집니다(15초 수집 기준). 짧은 급증이 더 낮고 넓게 그려집니다. 이미 있는 대시보드는 바뀌지 않습니다.
- Helm release의 `PUT .../values`는 `fromRevision`을 받고, 더 새 revision이 생겼으면 409 `release_moved`로 답합니다. 보내지 않는 요청은 전처럼 저장합니다.
- 하위 차트가 있는 Helm release의 값은 Kubeast에서 바꿀 수 없습니다. 미리보기와 저장을 거절합니다. release는 하위 차트를 저장하지 않아, 새 값을 저장하면 하위 차트 없이 렌더링되어 그 리소스가 지워질 수 있었습니다. 원래 차트로 `helm upgrade`를 실행하세요. 0.9.0 이하에도 이 결함이 있으므로, 올리기 전에는 그런 release의 값을 Kubeast에서 바꾸지 마세요.

## 3. 올린 뒤 할 것

업그레이드는 이미 저장해 둔 것을 바꾸지 않습니다.

1. **이미 만든 대시보드의 "Nodes not ready".** "Cluster overview" 템플릿으로 만든 대시보드는 옛 질의를 그대로 씁니다. 옛 질의는 kubelet이 멈춘 노드를 0으로 보여 줍니다. `status="false"`를 `status=~"false|unknown"`으로 바꾸세요.
2. **이미 만든 대시보드의 최소 간격.** 지표 저장소가 1분마다 수집하고 CPU·네트워크·재시작·요청 패널이 비어 있다면 그 패널의 최소 step을 `1m`으로 지정하세요.
3. **0.9.0 이하에서 알림으로 만든 Silence.** 조건에 kube-state-metrics나 node-exporter의 파드(`pod=...`)만 있는 Silence를 찾으세요. 그런 Silence는 다른 오브젝트의 같은 알림도 끕니다. 노드나 워크로드 이름을 조건으로 한 것으로 바꾸세요.
4. **로그 라벨 이름.** 로그 저장소의 네임스페이스 라벨만 바꾸고(`features.logSearch.labels.namespace` 또는 클러스터의 Label names) 파드와 컨테이너 이름은 기본값으로 두었다면, 셋 모두를 저장소가 쓰는 이름으로 지정하세요. 그러지 않으면 0.9.0에서 되던 로그 링크와 `container` 필터가 빈 결과를 낼 수 있습니다.

## 4. 0.9.0으로 되돌리기

`helm rollback`만 하면 됩니다. 0.9.0으로 돌아가면 결함도 다시 생깁니다.
