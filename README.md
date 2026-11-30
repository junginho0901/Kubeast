# <img src="frontend/public/icon.svg" alt="" width="40" height="40" align="top"> Kubeast

**English** | [한국어](README.ko.md)

A multi-cluster Kubernetes operations platform with a built-in AI assistant. In the web UI you can view and manage resources across multiple clusters (Workloads, Network, Storage, RBAC, GPU, Helm, etc.), and use LLM-based chat to view, diagnose and change resources.

<p align="center"><a href="https://junginho0901.github.io/Kubeast/"><img src="docs/images/floating-chat.gif" alt="Asking the floating AI assistant why the pod on screen keeps crashing"></a></p>

Project site (feature clips): https://junginho0901.github.io/Kubeast/

Key features:

- AI assistant with multiple LLMs (OpenAI, Anthropic, Gemini, Azure OpenAI, Ollama) that operates clusters through tool calling
- When an alert from Alertmanager or Grafana arrives, the AI investigates it with read tools and leaves a report
- Multi-cluster management, RBAC per user and per cluster, and temporary access requests with approval
- Helm release management (rollback, upgrade, uninstall, test)
- GPU and DRA monitoring, Prometheus metrics, log search (Loki), topology visualization, Node Shell
- Audit log (hash chain) for every write and sensitive operation, and terminal session recording
- Passwords, keys and tokens in what the AI's tools read are masked before they reach the model
- MCP server for external AI agents
- One-line install from public container images on ghcr.io, for Kubernetes or Docker
- Korean and English support

## Quick start

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  --namespace kubeast --create-namespace
```

The install script, Docker Compose, uninstalling, finding the admin password, connecting a cluster and turning on AI are covered in [Installation and first setup](docs/getting-started.md).

The chart gives k8s-service 512 Mi. If many people will use a large cluster at once (hundreds of accounts, tens of thousands of pods), set `resources.k8sService.limits.memory` to `1Gi`: how it was measured and what it held are in [Many different people on a large cluster](docs/architecture.md#many-different-people-on-a-large-cluster).

## Documentation

| Document | Contents |
| --- | --- |
| [Installation and first setup](docs/getting-started.md) | 3 install methods, uninstall, first access, connecting a cluster, turning on AI |
| [Upgrading from 0.8.0 to 0.8.1](docs/upgrade-0.8.1.md) | What to check before, the values to change, what the upgrade does once, rolling back |
| [Upgrading from 0.7.9 to 0.8.0](docs/upgrade-0.8.0.md) | What to check before, the values to change, what the upgrade does once, rolling back |
| [Upgrading from 0.7.8 to 0.7.9](docs/upgrade-0.7.9.md) | What to check before, the values to change, what the upgrade does once, rolling back |
| [Upgrading from 0.7.7 to 0.7.8](docs/upgrade-0.7.8.md) | What to check before, the values to change, what the upgrade does once, rolling back |
| [Changelog](CHANGELOG.md) | What changed in each release, from 0.7.8 on |
| [Support policy](docs/support-policy.md) | Which releases get fixes and until when, upgrading one release at a time, third-party component updates, supported Kubernetes and Helm versions |
| [Features at a glance](docs/features.md) | AI assistant, multi-cluster with roles and permissions, resource management, Helm, GPU, observability, authentication and audit |
| [AI and alerts](docs/ai-alerts.md) | MCP server, alert → AI investigation, Alerts inbox, reading traces and alerts, AI analysis evaluation |
| [Security and audit](docs/security-audit.md) | API keys, access review, dormant account lockout, audit sinks, audit log integrity, session recording |
| [Input rules](docs/input-rules.md) | What each service accepts from a request and the rule each input is checked against |
| [Operations features](docs/operations.md) | Policy reports, cluster hygiene check, Argo CD guard, dashboard quick actions, log files, log search, trace links, trusted CAs |
| [Cluster requirements](docs/cluster-requirements.md) | What the clusters you manage must have (RBAC, metrics-server, Prometheus, OpenCost, etc.) and how to check |
| [SSO (OIDC) setup](docs/oidc.md) | Connecting Keycloak, Google, Entra ID or Okta |
| [Architecture](docs/architecture.md) | Services, container images, resource usage, sizing for many users |
| [Core and modules](docs/core-and-modules.md) | The core and the four modules (console, dashboards, deploy, ci), the rules between them, what is not there yet |
| [Configuration (values.yaml)](docs/configuration.md) | Chart values explained |
| [Database: TLS, backup and restore](docs/database-backup-restore.md) | DB connection TLS, backup and restore, retention |
| [Running more than one replica](docs/high-availability.md) | Which services run more than one pod, Redis and database connections, replicas and autoscaling, sizing |
| [Console metrics](docs/metrics.md) | Kubeast's own `/metrics` |
| [Supply chain](docs/supply-chain.md) | Image scanning, SBOM, provenance attestation, signing |
| [Audit log plan](docs/audit-log-plan.md) | Audit action catalog and permission mapping |
| [Development](docs/development.md) | Directory layout, kind dev loop, E2E, per-service development, tech stack |

## Feedback and contributing

- **Questions, bug reports and feature requests**: open a [GitHub issue](https://github.com/junginho0901/Kubeast/issues). The repository has no GitHub Discussions, so questions go in issues too.
- **Security issues**: do not open a public issue. Report them privately, as [SECURITY.md](SECURITY.md) says.
- **Changes**: send a pull request to `main`. [Contributing](CONTRIBUTING.md) says how a change gets in and what it must meet.

## License

MIT License
