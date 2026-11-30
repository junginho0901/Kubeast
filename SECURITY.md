# Security policy

## Reporting a vulnerability

Please report security issues privately — do not open a public issue.

- Preferred: GitHub private vulnerability reporting on this repository
  (**Security → Report a vulnerability**).
- The report should say which component is affected (gateway, auth-service,
  k8s-service, session-service, ai-service, tool-server, controller, frontend,
  Helm chart), the version or commit, and steps to reproduce.

You will get an acknowledgement within 7 days and a fix or a mitigation plan
within 30 days for confirmed issues. Fixed versions are published as GitHub
releases; the release notes name the issue once a fix is available.

## Supported versions

Only the latest minor release line receives security fixes.

## Third-party components

Kubeast ships other projects' code: Go modules and the Go standard library,
the frontend's runtime npm packages, ai-service's Python packages, the base
images of the release images, and the images the chart runs as they are
published (`images.postgres`, `images.redis`, `images.gateway` and
`nodeShell.images` in `helm/kubeast/values.yaml`). When an advisory names one
of them and a fixed version is out, the fixed version is in a Kubeast release
within:

| Severity | Within |
| --- | --- |
| Critical | 7 days; when the next release is further away than that, in a release of its own |
| High | 30 days |
| Medium | 60 days |
| Low, or no advisory | the next release (the weekly Dependabot updates, merged when their tests pass) |

- The severity is the CVSS rating the advisory gives: the GitHub advisory
  (GHSA) for a module or package, whose rating a Go advisory (`GO-…`) takes
  from its GHSA alias, and the rating trivy reports for a package in an image.
  An advisory with no rating counts as High.
- The time counts from the later of two days: the day the fixed version is
  published, and the day one of the checks below first reports it.
- Development tools no image holds (test and build dependencies) are updated
  by the weekly Dependabot pull requests, with no time frame.
- An advisory that cannot reach Kubeast (govulncheck finds no call path to
  it, or the affected file is not in the image) may wait for the next release
  whatever its severity; that release's notes say which and why.
- When a fix cannot ship in time (no fixed version works with Kubeast yet, or
  it needs a larger change), a comment on the weekly scan's open issue says
  why and by when, and the next release's notes name the component, the
  advisory and the date.

The checks:

- Every pull request runs govulncheck, `npm audit` (high and above) and
  `pip-audit` (`.github/workflows/ci.yaml`).
- Every release scans each image with trivy and fails on a fixed critical or
  high finding (`.github/workflows/release.yaml`).
- Every week, on `main`, the same three checks run at every severity, and
  trivy scans the latest release's images and the images the chart runs as
  they are. A run fails on any finding that has a fixed version and keeps one
  open issue naming the checks that failed, until a run where all pass
  (`.github/workflows/dependency-scan.yaml`). A pull request that changes the
  chart's values scans those images too.
- Dependabot proposes updates every week for the Go modules, the frontend and
  ai-service packages, the base images and the workflow actions.

[docs/supply-chain.md](docs/supply-chain.md#weekly-scan-and-the-time-to-ship-a-fix)
has how each check runs.

## What ships with a release

Every release image is scanned (fixed CRITICAL/HIGH vulnerabilities fail the
release), carries an SPDX SBOM and a build-provenance attestation, and is
signed with cosign (keyless, GitHub OIDC). The Helm chart is attested and
signed the same way. See [docs/supply-chain.md](docs/supply-chain.md) for how
to verify them.
