# <img src="frontend/public/icon.svg" alt="" width="40" height="40" align="top"> Kubeast

[English](README.md) | **한국어**

Kubeast에서는 여러 Kubernetes 클러스터를 웹 콘솔 하나로 관리합니다. Workloads, Network, Storage, RBAC, GPU, Helm 리소스를 조회하고 수정할 수 있습니다. 클러스터 상태가 궁금할 때는 AI에게 물어보세요. AI가 내 권한으로 클러스터를 조회해 원인을 찾아 줍니다.

<p align="center"><a href="https://junginho0901.github.io/Kubeast/"><img src="docs/images/floating-chat.gif" alt="화면에 띄운 파드가 왜 계속 죽는지 플로팅 AI에게 묻는 장면"></a></p>

소개 사이트에서 기능을 영상으로 볼 수 있습니다. https://junginho0901.github.io/Kubeast/

주요 기능:

- AI 어시스턴트에 쓸 모델은 OpenAI, Anthropic, Gemini, Azure OpenAI, Ollama와 그 밖의 OpenAI 호환 모델 중에서 고릅니다. 어시스턴트는 도구로 클러스터를 직접 조회하며, 작업을 실행하려면 사용자의 승인이 필요합니다.
- Alertmanager나 Grafana에서 알림을 보내면 AI가 먼저 읽기 전용으로 조사하고 결과를 보고서에 남깁니다.
- 한 화면에서 여러 클러스터를 관리하되, 각 사용자의 권한은 클러스터별로 정합니다. 잠시 필요한 권한은 요청과 승인을 거쳐 부여할 수 있습니다.
- Helm 릴리스의 롤백, 업그레이드, 삭제는 dry-run으로 결과를 미리 확인할 수 있고, 테스트도 실행할 수 있습니다.
- GPU와 DRA를 모니터링하고 Prometheus 메트릭이나 리소스 연결 그래프를 확인하세요. Loki에서 로그를 검색하거나 Node Shell을 열 수도 있습니다.
- 클러스터의 지표, 로그, 트레이스로 [대시보드](docs/ko/dashboards.md)를 만들고 AI에게 초안 작성과 패널 설명을 맡깁니다(선택 모듈, 기본 꺼짐, alpha).
- 모든 변경과 민감한 조회는 해시 체인으로 연결한 감사 로그에 남기고 터미널 세션은 녹화합니다.
- AI 도구가 조회한 데이터에서 비밀번호와 키, 토큰을 가린 뒤 모델에 보냅니다.
- Claude Code나 Cursor 같은 외부 AI 에이전트에서는 MCP 서버로 연결할 수 있습니다.
- ghcr.io의 공개 이미지를 사용하면 Kubernetes와 Docker 모두 명령 한 줄로 설치할 수 있습니다.
- 화면 언어는 한국어와 영어 중에서 고를 수 있습니다.

## 빠른 시작

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
  --namespace kubeast --create-namespace
```

설치 스크립트나 Docker Compose를 쓰려면 [설치와 첫 설정](docs/ko/getting-started.md)을 보세요. 관리자 비밀번호 확인부터 클러스터 연결, AI 활성화까지 순서대로 따라 할 수 있습니다. 제거 절차도 같은 페이지에 있습니다.

차트는 k8s-service의 메모리 한도를 768 Mi로 설정합니다. 파드가 수만 개 있는 클러스터에 계정 수백 개가 동시에 접속한다면 `resources.k8sService.limits.memory`를 `1Gi`로 올리세요. [많은 사람이 큰 클러스터를 쓸 때](docs/ko/architecture.md#많은-사람이-큰-클러스터를-쓸-때)에서 부하 측정 방법과 결과를 확인할 수 있습니다.

## 문서

| 문서 | 내용 |
| --- | --- |
| [설치와 첫 설정](docs/ko/getting-started.md) | 설치 방법 3가지 · 제거 · 첫 접속 · 클러스터 연결 · AI 켜기 |
| [0.9.x에서 0.9.3으로 업그레이드](docs/ko/upgrade-0.9.3.md) | 미리 확인할 것 · 데이터베이스 스키마 68에서 79 · 달라지는 것 · 되돌리기 |
| [0.9.x에서 0.9.2로 업그레이드](docs/ko/upgrade-0.9.2.md) | 해야 할 일 · 다시 적용할 대상 클러스터 RBAC · 스크립트와 MCP 클라이언트에 달라지는 응답 · 가려지는 ConfigMap 값 · Helm hook 시간 제한 · 데이터베이스 스키마 61에서 68 · 되돌리기 |
| [0.9.0에서 0.9.1로 업그레이드](docs/ko/upgrade-0.9.1.md) | 값·데이터베이스 변경 없음 · 저장해 둔 대시보드, Silence, 로그 라벨 이름에서 확인할 것 · 되돌리기 |
| [0.8.5에서 0.9.0으로 업그레이드](docs/ko/upgrade-0.9.0.md) | 대시보드 모듈(기본 꺼짐) · 켜는 법 · 데이터베이스 스키마 43에서 61 · 역할 · 되돌리기 |
| [0.8.4에서 0.8.5로 업그레이드](docs/ko/upgrade-0.8.5.md) | 바꿀 값과 데이터베이스 변경 없음, AI Models 목록의 모델 이름, 롤백 방법 |
| [0.8.3에서 0.8.4로 업그레이드](docs/ko/upgrade-0.8.4.md) | 저절로 바뀌는 것(Restart 키, Claude 구독 실행, 실시간 목록 소켓), 새 값, 공유 실시간 목록의 첫 행 켜기, 롤백 방법 |
| [0.8.2에서 0.8.3으로 업그레이드](docs/ko/upgrade-0.8.3.md) | 업그레이드 전 확인 사항, 변경할 설정, 업그레이드 때 한 번만 실행하는 작업, 롤백 방법 |
| [0.8.1에서 0.8.2로 업그레이드](docs/ko/upgrade-0.8.2.md) | 업그레이드 전 확인 사항 · 바꿔야 할 설정값 · 업그레이드 때 한 번만 실행되는 작업 · 이전 버전으로 되돌리기 |
| [0.8.0에서 0.8.1로 업그레이드](docs/ko/upgrade-0.8.1.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [0.7.9에서 0.8.0으로 업그레이드](docs/ko/upgrade-0.8.0.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [0.7.8에서 0.7.9로 업그레이드](docs/ko/upgrade-0.7.9.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [0.7.7에서 0.7.8로 업그레이드](docs/ko/upgrade-0.7.8.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [변경 기록](CHANGELOG.md) | 릴리스마다 바뀐 것(0.7.8부터, 영어) |
| [지원 정책](docs/ko/support-policy.md) | 어느 릴리스를 언제까지 고치나 · 한 릴리스씩 올리기 · 바깥 부품 갱신 · 지원하는 Kubernetes·Helm 버전 |
| [기능 한눈에](docs/ko/features.md) | AI 어시스턴트 · 멀티클러스터와 역할·권한 · 리소스 관리 · Helm · GPU · 관측성 · 인증·감사 |
| [AI·알림](docs/ko/ai-alerts.md) | MCP 서버 · 알림 → AI 조사 · Alerts 받은편지함 · 트레이스·알림 읽기 · AI 분석 평가 |
| [보안·감사](docs/ko/security-audit.md) | API 키 · 접근 권한 검토 · 휴면 계정 잠금 · 감사 싱크 · 감사 로그 무결성 · 세션 기록 |
| [입력 규칙](docs/ko/input-rules.md) | 각 서비스가 받는 입력과 검증 규칙 |
| [대시보드](docs/ko/dashboards.md) | 대시보드 모듈 · Grafana 가져오기와 내보내기 · 패널 · Explore · AI 도구 · 질의 풀 · 신호 링크 · 한도 |
| [운영 기능](docs/ko/operations.md) | 정책 보고서 · 클러스터 위생 점검 · Argo CD 가드 · 대시보드 빠른 작업 · 로그 파일 · 로그 검색 · 트레이스 링크 · 신뢰할 CA |
| [클러스터 준비물](docs/ko/cluster-requirements.md) | 대상 클러스터에 필요한 RBAC·metrics-server·Prometheus·OpenCost 등과 확인 방법 |
| [Target stack](docs/ko/target-stack.md) | 클러스터 연결을 쉽게: 명령줄 등록이나 창이 주는 RBAC로 등록하고, 연결을 점검하고, Kubeast가 가장 잘 읽는 도구를 준비하기 |
| [SSO(OIDC) 설정](docs/ko/oidc.md) | Keycloak · Google · Entra ID · Okta 연결 |
| [아키텍처](docs/ko/architecture.md) | 서비스 구성 · 컨테이너 이미지 · 자원 사용량 · 동시 사용자가 많을 때의 메모리 사용량 |
| [코어와 모듈](docs/ko/core-and-modules.md) | 코어와 네 모듈(console · dashboards · deploy · ci)의 구성 · 구성 요소 간 규칙 · 아직 구현하지 않은 기능 |
| [설정 (values.yaml)](docs/ko/configuration.md) | 차트 값 설명 |
| [데이터베이스: TLS·백업·복원](docs/ko/database-backup-restore.md) | DB 연결 TLS · 백업·복원 · 보존 기간 |
| [여러 대로 띄우기](docs/ko/high-availability.md) | 여러 대로 실행할 수 있는 서비스 · Redis와 데이터베이스 연결 · 서비스별 대수와 autoscaling · 크기 표 |
| [콘솔 메트릭](docs/ko/metrics.md) | Kubeast가 `/metrics`에서 제공하는 메트릭 |
| [공급망 보안](docs/ko/supply-chain.md) | 이미지 스캔 · SBOM · 출처 증명 · 서명 |
| [감사 로그 계획](docs/ko/audit-log-plan.md) | 감사 액션 카탈로그와 권한 매핑 |
| [개발](docs/ko/development.md) | 디렉터리 구조 · kind 개발 루프 · E2E · 서비스별 개발 · 기술 스택 |

## 문의와 기여

- 궁금한 점이나 버그, 제안하고 싶은 기능은 [GitHub 이슈](https://github.com/junginho0901/Kubeast/issues)에 남겨 주세요. 질문도 여기서 받습니다. 이 저장소는 GitHub Discussions를 쓰지 않습니다.
- **보안 문제**: 공개 이슈로 올리지 마세요. [SECURITY.md](SECURITY.md)에 적힌 대로 비공개로 알려 주세요.
- 변경 사항은 `main`으로 pull request를 보내세요. 반영 절차와 기여 규칙은 영어로 작성한 [기여 안내](CONTRIBUTING.md)에서 확인할 수 있습니다.

## 라이선스

MIT License
