[English](../supply-chain.md) | **한국어**

# 공급망: 스캔, SBOM, 출처 증명, 서명

릴리스 워크플로 `.github/workflows/release.yaml`은 `v*` 태그마다 ghcr.io에 이미지 7개를 게시합니다. Claude Code를 내장한 ai-service 이미지도 `kubeast-ai-service:vX.Y.Z-claude-code`라는 이름으로 함께 게시합니다.
`ai.providers.claudeCode.enabled`를 켜면 차트는 Claude Code를 내장한 이미지를 선택합니다. SBOM은 플랫폼별 아티팩트로 확인할 수 있습니다. amd64용은 `sbom-ai-service-claude-code.spdx.json`, arm64용은 `sbom-ai-service-claude-code-arm64.spdx.json`입니다.

- 이미지를 digest로 먼저 push합니다. 이후 검사는 모두 같은 digest를 대상으로 합니다.
- 버전 태그(`:vX.Y.Z`)는 마지막 단계까지 통과한 뒤에만 붙입니다. 검사에 실패한 릴리스는 버전 태그로 pull할 수 있는 이미지가 하나도 없습니다.
- 태그를 붙이기 전에 `install-docker.sh`로 push한 digest의 이미지를 사용해 Docker Compose를 실행합니다. `scripts/compose-smoke.sh`에서 관리자 로그인을 확인하고 모든 컨테이너가 재시작 없이 실행 중이어야 통과합니다.
- `latest` 태그는 없습니다.
- 워크플로가 쓰는 action은 커밋 SHA로 고정하고(`uses: owner/repo@<sha> # vX.Y.Z`), Dependabot이 갱신합니다.

`vX.Y.Z` 태그를 붙이기 전에 버전을 맞추고 빌드를 확인하세요.

- `deploy/dependencies.yaml`에서 `kubeast` 값을 `X.Y.Z`로 변경하세요. 파일에 나열된 `install.sh`, `docker-compose.yml`, README와 `docs/ko/getting-started.md`의 설치 명령에도 같은 버전을 반영하세요.
  - 이 값들이 서로 맞는지는 CI가 확인합니다.
  - 버전이 하나라도 일치하지 않으면 첫 단계에서 태그 릴리스를 중단합니다. 설치 문서와 `install.sh`는 항상 함께 배포하는 버전을 가리킵니다.
- 태그를 push하기 전에 워크플로를 수동으로(workflow_dispatch) 실행하세요.
  - 이 dry run에서는 이미지를 모두 빌드하되 push하지 않습니다. amd64 변형과 arm64 변형은 같은 trivy 게이트로 검사합니다.
  - 같은 커밋에서 빌드한 이미지로 Compose 설치도 확인합니다(`scripts/compose-smoke.sh --build`).
  - 모든 검사가 끝나고 통과한 것을 확인한 뒤 태그를 push하세요.

설치 문서와 `install.sh`가 사용하는 것은 배포된 OCI 차트입니다. 릴리스 워크플로가 패키징 시점에 이미지 태그를 지정합니다.
체크아웃한 소스 안의 차트는 자리표시 태그를 유지합니다.

각 이미지의 digest를 기준으로 다음 단계를 실행합니다.

| 단계 | 만드는 것 | 릴리스를 실패시키는 경우 |
|---|---|---|
| 아키텍처 확인 | 플랫폼별 이미지에서 주 바이너리에 `file`을 실행한 결과 한 줄 | 바이너리와 대상 플랫폼의 아키텍처가 일치하지 않을 때(v0.3.0/v0.4.0의 이미지 두 개처럼 arm64 변형에 x86-64 바이너리가 들어 있는 경우) |
| trivy (`aquasecurity/trivy-action`) | amd64와 arm64 이미지를 각각의 digest로 조회해 알려진 보안 결함을 검사하고 job 로그에 보고서를 남깁니다 | CRITICAL 또는 HIGH 결함에 수정 버전이 있을 때. upstream에서 아직 수정하지 않은 항목은 보고서에만 포함합니다(`ignore-unfixed`) |
| syft (`anchore/sbom-action`) | 변형마다 SPDX JSON 형식의 SBOM. 워크플로 아티팩트 `sbom-<service>.spdx.json`(amd64)과 `sbom-<service>-arm64.spdx.json`으로도 남깁니다 | SBOM 생성 오류 |
| `actions/attest-sbom` | 레지스트리의 이미지 옆에 push하는 SBOM attestation 두 개. 둘 다 이미지의 매니페스트 목록(manifest list) digest에 붙습니다(Sigstore, GitHub OIDC 신원) | attestation 오류 |
| `actions/attest-build-provenance` | 어느 워크플로·커밋·러너가 이미지를 빌드했는지 담아 레지스트리에 push하는 SLSA 빌드 출처(build provenance) attestation | attestation 오류 |
| cosign keyless (`cosign sign --yes IMAGE@DIGEST`) | 레지스트리에 올라가는 서명과 Rekor 투명성 로그 항목 | 서명 오류 |

Helm 차트(`oci://ghcr.io/<owner>/charts/kubeast`)도 `helm push`한 뒤 그 OCI digest에 같은 빌드 출처 attestation과 keyless 서명을 붙입니다.
차트를 패키징하고 push할 때는 러너에 미리 설치된 Helm 대신 CI에서 차트를 lint하고 테스트할 때 쓰는 버전을 사용합니다. `ci.yaml`과 `release.yaml`에서 `azure/setup-helm`의 `version:` 값이 같습니다.

공개 저장소에서는 GitHub attestation과 Sigstore 공개 인스턴스를 무료로 사용할 수 있습니다. 따로 보관할 키는 없고 릴리스 워크플로가 서명 주체입니다(`https://github.com/junginho0901/Kubeast/.github/workflows/release.yaml@refs/tags/vX.Y.Z`).

## 주간 검사와 수정판을 내는 기한 (Weekly scan and the time to ship a fix)

Kubeast에 포함된 구성 요소에 공지(advisory)와 수정 버전이 모두 있으면 [SECURITY.md](../../SECURITY.md#third-party-components)의 심각도별 기한 안에 수정 버전을 포함한 Kubeast 릴리스를 냅니다.
기산일은 수정 버전의 게시일과 검사에서 해당 버전을 처음 보고한 날짜 중 늦은 쪽입니다.

| 심각도 | 기간 |
| --- | --- |
| Critical | 7일. 다음 릴리스가 그보다 멀면 따로 릴리스를 냅니다 |
| High | 30일 |
| Medium | 60일 |
| Low, 또는 공지 없음 | 다음 릴리스(매주 오는 Dependabot 갱신을 테스트가 통과하면 머지) |

주간 검사 워크플로 `.github/workflows/dependency-scan.yaml`은 매주 월요일 02:29 UTC에 `main`에서 실행합니다. 수동 실행(workflow_dispatch)도 가능합니다.

| job | 읽는 것 | 실패하는 경우 |
| --- | --- | --- |
| govulncheck (every module) | `services/` 아래에서 테스트가 아닌 코드가 있는 Go 모듈 전부, 이미지의 Go로 | 공지가 호출 경로에서 닿을 때 |
| npm audit (frontend, every severity) | 프런트엔드의 런타임 패키지(`--omit=dev`) | low 이상으로 매겨진 공지가 있을 때(`--audit-level=low`) |
| pip-audit (ai-service) | `services/ai-service/requirements.txt`, 그다음 `requirements-claude-code.txt`를 더해서 | 공지가 있을 때 |
| trivy (`<image>`) | 최신 릴리스의 이미지(그 릴리스의 차트에서 목록을 읽음, `helm show values`)와 차트가 게시된 그대로 쓰는 이미지(그 차트와 `main`에서 읽음). amd64 변형과 arm64 변형 | 등급과 상관없이 수정판이 있는 항목이 있을 때(`ignore-unfixed`) |

- 표의 처음 세 job은 `scripts/dependency-audit.sh`를 실행합니다. 모든 pull request에서 CI가 실행하는 명령과 같지만 pull request의 `npm audit`은 high 이상일 때만 실패합니다.
- `scripts/chart-images.sh`는 values 파일의 `images` 키 아래에서 이미지 목록을 가져옵니다. 문자열에 태그나 digest가 있으면 게시된 이미지를 그대로 사용합니다(`images.postgres`, `images.redis`, `images.gateway`, `nodeShell.images`). 둘 다 없으면 Kubeast 자체 이미지로 보고 같은 파일의 `global.imageTag`를 붙입니다.
- 이미지 목록을 만드는 job(`images to scan`)은 먼저 `scripts/test-chart-images.sh`를 실행합니다. 이 스크립트는 Docker Compose의 `postgres`나 `redis` 서비스(`docker-compose.yml`)가 차트의 `images.postgres`나 `images.redis`와 다른 이미지를 쓰면 두 값을 적고 실패합니다. `docker-compose.yml`을 수정하는 pull request에서도 실행됩니다.
- 검사가 실패하면 "Weekly dependency scan found components to update" 이슈 하나를 열어 둡니다. 이슈에서 실패한 job과 실행 링크를 확인할 수 있고, 실행 로그에는 해당 부품과 수정판이 나옵니다. 이후 모든 job이 통과하면 그 실행에서 이슈를 닫습니다. 이슈에 쓸 수 있는 권한(`permissions: issues: write`)은 해당 job에만 있고 나머지는 읽기만 합니다.
- `helm/kubeast/values.yaml`을 수정하는 pull request에서는 trivy job이 차트가 그대로 사용하는 이미지를 검사합니다. 릴리스 검사와 마찬가지로 수정 버전이 있는 CRITICAL 또는 HIGH 항목을 찾으면 실패합니다.

## 이미지 검증 (Verifying an image)

```bash
IMG=ghcr.io/junginho0901/kubeast-auth-service:v0.8.3

# 출처 증명과 SBOM attestation (GitHub CLI 2.49+)
gh attestation verify oci://$IMG -R junginho0901/Kubeast
gh attestation verify oci://$IMG -R junginho0901/Kubeast --predicate-type https://spdx.dev/Document/v2.3

# cosign 서명 (keyless: 인증서에 서명한 워크플로가 적혀 있음)
cosign verify \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/junginho0901/Kubeast/\.github/workflows/release\.yaml@refs/tags/v' \
  $IMG

# SBOM 자체. 플랫폼 변형마다 하나이고, 이미지 패키지 줄에 변형이 적혀 있음(arch=amd64, arch=arm64).
# 0.7.9보다 앞선 릴리스에는 amd64 것만 있음
ARCH=amd64
gh attestation verify oci://$IMG -R junginho0901/Kubeast --predicate-type https://spdx.dev/Document/v2.3 --format json \
  | jq --arg a "arch=$ARCH" '[.[].verificationResult.statement.predicate
      | select(any(.packages[].externalRefs[]?.referenceLocator; startswith("pkg:oci/") and contains($a)))][0]' > sbom-$ARCH.spdx.json
```

## 차트 검증 (Verifying the chart)

```bash
CHART=ghcr.io/junginho0901/charts/kubeast:0.8.3

gh attestation verify oci://$CHART -R junginho0901/Kubeast
cosign verify \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/junginho0901/Kubeast/\.github/workflows/release\.yaml@refs/tags/v' \
  $CHART
```

두 명령은 모두 values에 고정한 digest로 오프라인 검증을 수행합니다. 전체 statement는 `gh attestation verify`에 `--format json`을 붙여 확인하세요. 차트에서 지원하게 되면 `global.imageTag`에도 digest로 고정한 태그를 지정할 수 있습니다.

`scripts/verify-release.sh vX.Y.Z`는 한 릴리스의 모든 이미지와 차트에 이 명령들을 돌립니다.
각 검증은 해당 릴리스의 태그, 커밋, 워크플로로 범위를 좁혀서도 실행하고 레지스트리에 있는 attestation 사본과도 대조합니다. SBOM을 열어 보고 ref, 저장소, 신원, 발급자가 틀리면 거부하는지도 확인합니다.
확인에는 `gh`, `cosign`, `crane`, `helm`, `jq`를 쓰며 읽기 작업만 합니다.

## 클러스터에서 강제하기 (Enforcing it in a cluster)

릴리스 워크플로는 검증에 필요한 증거를 생성합니다. admission 단계에서 서명 없는 이미지를 차단하려면 대상 클러스터에 별도로 이미지 검증 정책을 설정하세요. 위의 keyless issuer/subject를 지정한 Kyverno `verifyImages` 또는 Sigstore의 policy-controller를 사용할 수 있습니다. 차트에는 이 정책이 포함되지 않습니다.

## 아직 다루지 않는 것 (Not covered yet)

- 주간 검사는 최신 릴리스만 읽습니다. 더는 수정을 받지 않는 이전 릴리스는 다시 스캔하지 않습니다.
- `kubeast-ai-service:vX.Y.Z-claude-code`는 `claude-agent-sdk` 휠에 포함된 단일 실행 파일로 Claude Code를 제공합니다. trivy·syft·pip-audit가 확인할 수 있는 범위는 휠과 버전까지입니다. 바이너리를 구성하는 라이브러리는 확인할 수 없어 릴리스 검사에서도 제외됩니다.
