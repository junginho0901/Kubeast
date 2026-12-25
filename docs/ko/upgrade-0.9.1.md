[English](../upgrade-0.9.1.md) | **한국어**

# 0.9.0에서 0.9.1로 업그레이드

## 서비스 지식과 SLO 리소스 (alpha)

- `serviceKnowledge.enabled`는 기본 꺼짐입니다. 켜면 `GET /api/v1/cluster/service-context`가 워크로드의 주석(없으면 라벨) `service.kubeast.io/owner` · `/tier` · `/lifecycle` · `/runbook` · `/slo`에 적힌 소유자, 등급, 수명 단계, 런북, SLO를 답합니다. 이름은 `serviceKnowledge.keys`로 바꿉니다. 워크로드와 파드의 창에 "Service context"로 보이고, 적은 것이 없으면 이 절은 보이지 않습니다.
- **대상 클러스터 RBAC를 다시 적용하세요.** `kubeast:cluster-reader`가 Sloth의 `prometheusservicelevels`와 Pyrra의 `servicelevelobjectives`에 `get` · `list` · `watch`를 줍니다. 스위치를 꺼 둬도 같습니다. 차트를 설치한 클러스터에는 차트가 적용하고, 다른 클러스터는 [클러스터 준비물 §1](cluster-requirements.md#1-권한rbac--모든-대상-클러스터)을 따르세요.
- `ai.serviceKnowledge`는 기본 꺼짐이고 `serviceKnowledge.enabled`가 있어야 합니다(없으면 렌더가 멈춥니다). 켜면 AI가 워크로드나 파드를 describe할 때 답 맨 앞에 그 정보와 SLO를 표시한 한 줄이 붙습니다. 부른 사람 신원으로 읽으며(MCP 클라이언트와 floating chat도 같은 도구를 씁니다), 객체와 SLO 리소스를 쓴 사람의 글이 모델에 갑니다.
- Sloth · Pyrra 리소스는 워크로드와 같은 네임스페이스에 있을 때만 이어집니다([§24](cluster-requirements.md#24-서비스-지식-slo-리소스-alpha)).
- 배포 모듈은 Score 파일의 주석을 만든 객체에 옮기지 않습니다. patches에 `metadata.annotations...` 경로를 써서 다세요.
