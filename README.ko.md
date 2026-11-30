# <img src="frontend/public/icon.svg" alt="" width="40" height="40" align="top"> Kubeast

[English](README.md) | **한국어**

여러 Kubernetes 클러스터를 웹 콘솔 하나로 다루고, 궁금한 건 AI에게 물어보세요. Workloads, Network, Storage, RBAC, GPU, Helm까지 리소스를 살펴보고 고칠 수 있고, AI는 내 권한 그대로 클러스터를 읽고 원인을 찾아 답합니다.

<p align="center"><a href="https://junginho0901.github.io/Kubeast/"><img src="docs/images/floating-chat.gif" alt="화면에 띄운 파드가 왜 계속 죽는지 플로팅 AI에게 묻는 장면"></a></p>

소개 사이트(기능 영상): https://junginho0901.github.io/Kubeast/

주요 기능:

- 원하는 모델로 쓰는 AI 어시스턴트(OpenAI · Anthropic · Gemini · Azure OpenAI · Ollama) — 도구로 클러스터를 직접 읽고, 승인한 작업만 실행
- Alertmanager·Grafana 알림이 오면 AI가 읽기 전용으로 먼저 조사하고 보고서를 남김
- 여러 클러스터를 한 화면에서, 권한은 사람마다·클러스터마다 따로 — 필요할 때만 쓰는 임시 권한 요청·승인
- Helm 릴리스 관리(롤백·업그레이드·삭제·테스트, 실행 전 dry-run 미리보기)
- GPU·DRA 모니터링, Prometheus 메트릭, Loki 로그 검색, 리소스 연결 그래프, Node Shell
- 모든 변경과 민감한 조회를 감사 로그(해시 체인)로, 터미널 세션은 녹화로
- AI 도구가 읽은 내용 속 비밀번호·키·토큰은 모델에 닿기 전에 가림
- Claude Code·Cursor 같은 외부 AI 에이전트가 쓰는 MCP 서버
- 공개 이미지(ghcr.io)로 한 줄 설치 — Kubernetes·Docker 모두
- 한국어·영어 화면

## 빠른 시작

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  --namespace kubeast --create-namespace
```

설치 스크립트·Docker Compose·제거, 관리자 비밀번호 확인, 클러스터 연결, AI 켜기는 [설치와 첫 설정](docs/ko/getting-started.md)에 있습니다.

차트는 k8s-service에 512 Mi를 줍니다. 많은 사람이 큰 클러스터를 한꺼번에 쓴다면(계정 수백 개, 파드 수만 개) `resources.k8sService.limits.memory`를 `1Gi`로 올리세요. 어떻게 쟀고 무엇을 버텼는지는 [많은 사람이 큰 클러스터를 쓸 때](docs/ko/architecture.md#많은-사람이-큰-클러스터를-쓸-때)에 있습니다.

## 문서

| 문서 | 내용 |
| --- | --- |
| [설치와 첫 설정](docs/ko/getting-started.md) | 설치 방법 3가지 · 제거 · 첫 접속 · 클러스터 연결 · AI 켜기 |
| [0.8.0에서 0.8.1로 업그레이드](docs/ko/upgrade-0.8.1.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [0.7.9에서 0.8.0으로 업그레이드](docs/ko/upgrade-0.8.0.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [0.7.8에서 0.7.9로 업그레이드](docs/ko/upgrade-0.7.9.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [0.7.7에서 0.7.8로 업그레이드](docs/ko/upgrade-0.7.8.md) | 업그레이드 전에 확인할 것 · 바꿔야 하는 값 · 업그레이드가 한 번 하는 일 · 되돌리기 |
| [변경 기록](CHANGELOG.md) | 릴리스마다 바뀐 것(0.7.8부터, 영어) |
| [지원 정책](docs/ko/support-policy.md) | 어느 릴리스를 언제까지 고치나 · 한 릴리스씩 올리기 · 바깥 부품 갱신 · 지원하는 Kubernetes·Helm 버전 |
| [기능 한눈에](docs/ko/features.md) | AI 어시스턴트 · 멀티클러스터와 역할·권한 · 리소스 관리 · Helm · GPU · 관측성 · 인증·감사 |
| [AI·알림](docs/ko/ai-alerts.md) | MCP 서버 · 알림 → AI 조사 · Alerts 받은편지함 · 트레이스·알림 읽기 · AI 분석 평가 |
| [보안·감사](docs/ko/security-audit.md) | API 키 · 접근 권한 검토 · 휴면 계정 잠금 · 감사 싱크 · 감사 로그 무결성 · 세션 기록 |
| [입력 규칙](docs/ko/input-rules.md) | 서비스마다 요청에서 받는 입력과 입력별 검사 규칙 |
| [운영 기능](docs/ko/operations.md) | 정책 보고서 · 클러스터 위생 점검 · Argo CD 가드 · 대시보드 빠른 작업 · 로그 파일 · 로그 검색 · 트레이스 링크 · 신뢰할 CA |
| [클러스터 준비물](docs/ko/cluster-requirements.md) | 관리할 클러스터에 있어야 하는 것(RBAC·metrics-server·Prometheus·OpenCost 등)과 확인 방법 |
| [SSO(OIDC) 설정](docs/ko/oidc.md) | Keycloak · Google · Entra ID · Okta 연결 |
| [아키텍처](docs/ko/architecture.md) | 서비스 구성 · 컨테이너 이미지 · 자원 사용량 · 많은 사람이 쓸 때 메모리 |
| [코어와 모듈](docs/ko/core-and-modules.md) | 코어와 모듈 넷(console · dashboards · deploy · ci) · 부분 사이의 규칙 · 아직 없는 것 |
| [설정 (values.yaml)](docs/ko/configuration.md) | 차트 값 설명 |
| [데이터베이스: TLS·백업·복원](docs/ko/database-backup-restore.md) | DB 연결 TLS · 백업·복원 · 보존 기간 |
| [여러 대로 띄우기](docs/ko/high-availability.md) | 여러 대로 띄울 수 있는 서비스 · Redis와 데이터베이스 연결 · 대수와 autoscaling · 크기 표 |
| [콘솔 메트릭](docs/ko/metrics.md) | Kubeast 자신의 `/metrics` |
| [공급망 보안](docs/ko/supply-chain.md) | 이미지 스캔 · SBOM · 출처 증명 · 서명 |
| [감사 로그 계획](docs/ko/audit-log-plan.md) | 감사 액션 카탈로그와 권한 매핑 |
| [개발](docs/ko/development.md) | 디렉터리 구조 · kind 개발 루프 · E2E · 서비스별 개발 · 기술 스택 |

## 문의와 기여

- **질문 · 버그 신고 · 기능 제안**: [GitHub 이슈](https://github.com/junginho0901/Kubeast/issues)로 남기세요. 이 저장소는 GitHub Discussions를 쓰지 않아 질문도 이슈로 받습니다.
- **보안 문제**: 공개 이슈로 올리지 마세요. [SECURITY.md](SECURITY.md)에 적힌 대로 비공개로 알려 주세요.
- **변경 보내기**: `main`으로 pull request를 보내세요. 변경이 들어가는 과정과 지켜야 할 규칙은 [기여 안내](CONTRIBUTING.md)(영어)에 있습니다.

## 라이선스

MIT License
