**English** | [한국어](ko/supply-chain.md)

# Supply chain: scan, SBOM, provenance, signature

A `v*` tag starts the release workflow in `.github/workflows/release.yaml`. It publishes the seven images to ghcr.io and a second ai-service image with Claude Code, `kubeast-ai-service:vX.Y.Z-claude-code`. The chart selects that image when `ai.providers.claudeCode.enabled` is on. Its SBOM files are `sbom-ai-service-claude-code.spdx.json` for amd64 and `sbom-ai-service-claude-code-arm64.spdx.json` for arm64.

- The release workflow pushes each image by digest first and uses that digest for every step below.
- The workflow applies the version tag (`:vX.Y.Z`) only after every check passes.
  If a check fails, the image cannot be pulled by that tag.
- Before tagging any image, the workflow runs a Docker Compose install (`install-docker.sh`) using the pushed digests. `scripts/compose-smoke.sh` checks that the admin can sign in and every container stays up without restarting.
- There is no `latest` tag.
- The workflow's own actions are pinned to commit SHAs
  (`uses: owner/repo@<sha> # vX.Y.Z`) and refreshed by Dependabot.

Before tagging `vX.Y.Z`:

- Set `kubeast` in `deploy/dependencies.yaml` to `X.Y.Z`. Update the corresponding version in `install.sh`, `docker-compose.yml` and the install commands in the README and `docs/getting-started.md`. CI checks that the versions match. The workflow rejects a mismatched tag in its first step, so `install.sh` and the install docs name the release they ship with.
- Start with a manual workflow_dispatch run. It builds each image without pushing it, applies the same trivy checks to amd64 and arm64, and starts Compose using images built from the commit (`scripts/compose-smoke.sh --build`). Push the tag after the checks pass.

Both the install guide and the install script use the released OCI chart. The workflow
sets its image tags during packaging. The chart in a checkout keeps a
placeholder tag.

Per image, by digest:

| Step | What it produces | Fails the release when |
|---|---|---|
| architecture check | one line per platform variant with the `file` description of the image's main binary | a variant's binary is not built for its platform (the arm64 variant carrying an x86-64 binary, as v0.3.0/v0.4.0 did for two images) |
| trivy (`aquasecurity/trivy-action`) | vulnerability report of the amd64 and the arm64 variant, each read by its own digest, in the job log | a **fixed** CRITICAL or HIGH vulnerability is found (`ignore-unfixed`: findings without an upstream fix are reported but do not block) |
| syft (`anchore/sbom-action`) | an SBOM in SPDX JSON of each variant, also workflow artifacts `sbom-<service>.spdx.json` (amd64) and `sbom-<service>-arm64.spdx.json` | SBOM generation error |
| `actions/attest-sbom` | the two SBOM attestations, both on the image's manifest list digest, pushed to the registry next to the image (Sigstore, GitHub OIDC identity) | attestation error |
| `actions/attest-build-provenance` | SLSA build-provenance attestation (which workflow, commit and runner built the image) pushed to the registry | attestation error |
| cosign keyless (`cosign sign --yes IMAGE@DIGEST`) | signature in the registry, entry in the Rekor transparency log | signing error |

After `helm push`, the release signs the OCI digest of `oci://ghcr.io/<owner>/charts/kubeast` and attaches the same build-provenance attestation. For packaging and publishing, it uses the Helm version CI used for lint and tests. `ci.yaml` and `release.yaml` set the same `version:` for `azure/setup-helm`, regardless of the Helm version preinstalled on the runner.

The repository is public, so GitHub's attestations and the Sigstore public
instance cost nothing. There is no key to keep: the signing identity is the
release workflow itself (`https://github.com/junginho0901/Kubeast/.github/workflows/release.yaml@refs/tags/vX.Y.Z`).

## Weekly scan and the time to ship a fix

When an advisory names a component Kubeast ships and a fixed version is out,
the fixed version is in a Kubeast release within the time
[SECURITY.md](../SECURITY.md#third-party-components) gives for its severity,
counted from the later of the day the fixed version is published and the day
a check first reports it:

| Severity | Within |
| --- | --- |
| Critical | 7 days; when the next release is further away than that, in a release of its own |
| High | 30 days |
| Medium | 60 days |
| Low, or no advisory | the next release (the weekly Dependabot updates, merged when their tests pass) |

`.github/workflows/dependency-scan.yaml` runs every Monday at 02:29 UTC on
`main`, and by hand (workflow_dispatch):

| Job | What it reads | Fails when |
| --- | --- | --- |
| govulncheck (every module) | each Go module under `services/` with code that is not a test, with the images' Go | an advisory is on a reachable call path |
| npm audit (frontend, every severity) | the frontend's runtime packages (`--omit=dev`) | an advisory rated low or above (`--audit-level=low`) |
| pip-audit (ai-service) | `services/ai-service/requirements.txt`, then with `requirements-claude-code.txt` added | an advisory |
| trivy (`<image>`) | the latest release's images, listed from that release's chart (`helm show values`), and the images the chart runs as they are published, from that chart and from `main`; the amd64 and the arm64 variant | a finding of any rating that has a fixed version (`ignore-unfixed`) |

- The first three checks use `scripts/dependency-audit.sh`, as CI does on every pull request. For pull requests, `npm audit` fails on high or higher findings.
- `scripts/chart-images.sh` reads image references from a values file. Under an `images` key, a string with its own tag or digest identifies an image the chart runs as published (`images.postgres`, `images.redis`, `images.gateway`, `nodeShell.images`). A string with neither refers to a Kubeast image using the file's `global.imageTag`.
- The job that lists the images (`images to scan`) first runs `scripts/test-chart-images.sh`, which also fails when Docker Compose's `postgres` or `redis` service (`docker-compose.yml`) runs another image than the chart's `images.postgres` or `images.redis`, naming both. A pull request that changes `docker-compose.yml` runs it too.
- After a failed run, one issue stays open under the title "Weekly dependency scan found components to update". It names the failed jobs and links to the run. The job logs list the components and their fixed versions. A later run closes the issue when every job passes. Only the issue-management job has `permissions: issues: write`. The other jobs have read access.
- A pull request that changes `helm/kubeast/values.yaml` runs the trivy job on
  the images the chart runs as they are, failing on a fixed CRITICAL or HIGH
  finding as the release gate does.

## Verifying an image

```bash
IMG=ghcr.io/junginho0901/kubeast-auth-service:v0.8.3

# provenance and SBOM attestations (GitHub CLI 2.49+)
gh attestation verify oci://$IMG -R junginho0901/Kubeast
gh attestation verify oci://$IMG -R junginho0901/Kubeast --predicate-type https://spdx.dev/Document/v2.3

# cosign signature (keyless: the certificate names the workflow that signed)
cosign verify \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/junginho0901/Kubeast/\.github/workflows/release\.yaml@refs/tags/v' \
  $IMG

# the SBOM itself, one per platform variant, which its image package names (arch=amd64, arch=arm64);
# releases before 0.7.9 attest the amd64 one only
ARCH=amd64
gh attestation verify oci://$IMG -R junginho0901/Kubeast --predicate-type https://spdx.dev/Document/v2.3 --format json \
  | jq --arg a "arch=$ARCH" '[.[].verificationResult.statement.predicate
      | select(any(.packages[].externalRefs[]?.referenceLocator; startswith("pkg:oci/") and contains($a)))][0]' > sbom-$ARCH.spdx.json
```

## Verifying the chart

```bash
CHART=ghcr.io/junginho0901/charts/kubeast:0.8.3

gh attestation verify oci://$CHART -R junginho0901/Kubeast
cosign verify \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/junginho0901/Kubeast/\.github/workflows/release\.yaml@refs/tags/v' \
  $CHART
```

`gh attestation verify` also accepts `--format json` for the full statement,
and both commands work offline against a digest pinned in your values
(`global.imageTag` may be a digest-pinned tag once the chart supports it).

`scripts/verify-release.sh vX.Y.Z` runs these commands over every image and the
chart of one release. It also runs each check narrowed to that release's tag,
commit and workflow and against the attestations' copy in the registry, opens
the SBOMs, and checks that a wrong ref, repository, identity or issuer is
refused. It only reads (`gh`, `cosign`, `crane`, `helm`, `jq`).

## Enforcing it in a cluster

The workflow only produces the evidence. To refuse unsigned images at admission,
use an image-verification policy in the target cluster, for example Kyverno
`verifyImages` with the keyless issuer/subject above, or Sigstore's
policy-controller. That is a cluster-side setting and is not part of the chart.

## Not covered yet

- The weekly scan reads the latest release only; earlier releases, which get
  no more fixes, are not scanned again.
- The Claude Code binary in `kubeast-ai-service:vX.Y.Z-claude-code` is one
  executable inside the `claude-agent-sdk` wheel. trivy, syft and pip-audit see
  the wheel and its version, not what the binary was built from, so the gate
  does not check the libraries inside it.
