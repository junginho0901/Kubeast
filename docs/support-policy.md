**English** | [한국어](ko/support-policy.md)

# Support policy

This page says which Kubeast releases get fixes and until when, how to upgrade, how the components Kubeast is built from are kept current, and which Kubernetes and Helm versions Kubeast supports.
How to report a security problem, and how soon you get an answer, is in [SECURITY.md](../SECURITY.md).

Kubeast has one maintainer, so the policy is kept small enough to be kept.

## Which releases get fixes

- Only the latest release gets bug fixes and security fixes. A fix ships in the next release; older releases are not patched again.
- Fixes are made on `main` and released from there. No release branch is made in advance.
- One exception: when `main` cannot be released and a fix cannot wait, a branch is made from the last release tag and the fix is released from it. While that branch exists, the release it was made from gets security fixes rated high or critical only (the rating in [SECURITY.md](../SECURITY.md)). The branch is closed when the next release from `main` is out, and that release's notes say so.

| Release | Published | Gets fixes until |
| --- | --- | --- |
| 0.9.3 | 2027-01-01 | the next release is published |
| 0.9.2 | 2026-12-30 | 2027-01-01 |

The release pull request that updates `CHANGELOG.md` updates this table too. It keeps the latest two releases.

## When a release stops getting fixes

A release stops getting fixes on the day the next one is published.
Each release's notes say so near the top, in one line: "From today 0.y.z gets no more fixes. Upgrade to this release."
When the exception branch above is closed, the next release's notes say that too.

## Upgrading

- Upgrade one release at a time, for example 0.8.0 to 0.8.1 to 0.8.2.
- A release that removes something from the database is a stop on the way that you cannot skip, and its notes say so.
- From any earlier release there is a way up to the latest one.
- New chart values carry a stage, alpha, beta or stable, that says what may still change ([Configuration, "Stages of new values"](configuration.md#stages-of-new-values)).
- Modules are alpha. The modules (`dashboards`, `deploy`, `ci`) are off by default and stay alpha until their own release notes say otherwise: their values, screens and tables may change in a later release, with a line in that release's notes.

## Third-party components

Kubeast is built from other projects' code: Go modules, npm packages, Python packages, base images, and the images the chart runs as they are published (`images.postgres`, `images.redis`, `images.gateway` and `nodeShell.images` in `helm/kubeast/values.yaml`).
Dependabot proposes updates every week for the Go modules, the frontend and ai-service packages, the base images and the GitHub Actions.
Every pull request runs `govulncheck`, `npm audit` and `pip-audit`, every release image is scanned with trivy, and every week the same checks run on `main` while trivy scans the latest release's images and the images the chart runs as they are.

When an advisory names one of these components and a fixed version is out, the fixed version is in a Kubeast release within:

| Severity | Within |
| --- | --- |
| Critical | 7 days; when the next release is further away than that, in a release of its own |
| High | 30 days |
| Medium | 60 days |
| Low, or no advisory | the next release (the weekly Dependabot updates, merged when their tests pass) |

- The time counts from the later of two days: the day the fixed version is published, and the day one of the checks first reports it.
- The severity is the CVSS rating the advisory gives: the GitHub advisory (GHSA) for a module or package, whose rating a Go advisory takes from its GHSA alias, and the rating trivy reports for a package in an image. An advisory with no rating counts as High.
- Development tools no image holds (test and build dependencies) are updated by the weekly Dependabot pull requests, with no time frame.

The images the chart runs as they are published are pinned by tag, not by digest. Their new versions are watched like the others, a pull request that changes the chart's values scans them with trivy, and the weekly scan scans them; the release workflow scans the images it builds, not these. [SECURITY.md](../SECURITY.md) has the rest of this policy and how a late fix is said.

## Kubernetes and Helm

Kubeast supports the three minor versions of Kubernetes that Kubernetes itself maintains.
On 2026-11-20 these are 1.37 (maintained until 2027-10-28), 1.36 (until 2027-06-28) and 1.35 (until 2027-02-28), as [Kubernetes releases](https://kubernetes.io/releases/) lists them.

- "Supported" means tested and fixed. A problem seen only on a version Kubernetes no longer maintains is fixed if the fix is small.
- It is not a floor the chart enforces. The chart stops at the render only where the API server would refuse a pod's shutdown wait: below 1.30 with the default `podShutdown.preStopSeconds`, and with the other waits [Cluster requirements](cluster-requirements.md#15-the-cluster-kubeast-is-installed-on) §15 names. `podSecurity.hostUsers: false`, the default, needs 1.33 or later (or `true`). That page also lists what each feature needs.
- Helm: the docs and tests use Helm 4. Helm 3 gets security fixes until 2027-02-10 ([Helm 3 end of life](https://helm.sh/blog/helm-v3-end-of-life), 2026-06-02).

Each release lists the versions it was tested on, here and in its notes:

| Release | Kubernetes tested | Helm tested |
| --- | --- | --- |
| 0.9.3 | 1.37.0 | 4.2.4 |
| 0.9.2 | 1.37.0 | 4.2.4 |
| 0.9.1 | 1.37.0 | 4.2.4, 4.3.0 |
| 0.9.0 | 1.37.0 | 4.2.4, 4.3.0 |
| 0.8.5 | 1.37.0 | 4.2.4, 4.3.0 |
| 0.8.4 | 1.37.0 | 4.2.4, 4.3.0 |
| 0.8.3 | 1.37.0 | 4.2.4, 4.3.0 |
| 0.8.2 | 1.37.0 | 4.2.4, 4.3.0 |
| 0.8.1 | 1.37.0 | 4.2.4, 4.3.0 |
