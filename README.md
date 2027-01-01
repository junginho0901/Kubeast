# <img src="frontend/public/icon.svg" alt="" width="40" height="40" align="top"> Kubeast

**English** | [한국어](README.ko.md)

Kubeast gives you one web UI for managing Kubernetes resources across clusters. You can work with Workloads, Network, Storage, RBAC, GPU and Helm there, or use the built-in LLM chat assistant to inspect, diagnose and change resources.

<p align="center"><a href="https://junginho0901.github.io/Kubeast/"><img src="docs/images/floating-chat.gif" alt="Asking the floating AI assistant why the pod on screen keeps crashing"></a></p>

Watch clips of the features on the project site at https://junginho0901.github.io/Kubeast/

With Kubeast you can:

- Operate clusters through the AI assistant's tool calls with OpenAI, Anthropic, Gemini, Azure OpenAI, Ollama and other LLMs
- Read the investigation report the AI saves after it checks an Alertmanager or Grafana alert with read tools
- Manage multiple clusters, set RBAC per user and cluster, and approve temporary access requests
- Roll back, upgrade, uninstall and test Helm releases
- Monitor GPU and DRA, read Prometheus metrics, search logs in Loki, view topology and open a Node Shell
- Build [dashboards](docs/dashboards.md) from each cluster's metrics, logs and traces, with AI help for drafts and panel explanations (optional module, off by default, alpha)
- Record terminal sessions and track every write and sensitive operation in a hash-chained audit log
- Use model tools with passwords, keys and tokens masked from the results before they reach the model
- Connect external AI agents through the MCP server
- Install on Kubernetes or Docker in one line using the public images on ghcr.io
- Use the console in Korean or English

## Quick start

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
  --namespace kubeast --create-namespace
```

[Installation and first setup](docs/getting-started.md) covers the install script, Docker Compose and uninstall. It also shows how to find the admin password, connect a cluster and enable AI.

The default k8s-service memory limit is 768 Mi. If hundreds of accounts will use a cluster with tens of thousands of pods at once, set `resources.k8sService.limits.memory` to `1Gi`. For the load test results, see [Many different people on a large cluster](docs/architecture.md#many-different-people-on-a-large-cluster).

## Documentation

| Document | Contents |
| --- | --- |
| [Installation and first setup](docs/getting-started.md) | 3 install methods, uninstall, first access, connecting a cluster, turning on AI |
| [Upgrading from 0.9.x to 0.9.3](docs/upgrade-0.9.3.md) | What to check beforehand, the database from schema 68 to 79, what changes and rolling back |
| [Upgrading from 0.9.x to 0.9.2](docs/upgrade-0.9.2.md) | What to do, the target cluster RBAC to re-apply, changed answers for scripts and MCP clients, hidden ConfigMap values, the Helm hook time limit, the database from schema 61 to 68, rolling back |
| [Upgrading from 0.9.0 to 0.9.1](docs/upgrade-0.9.1.md) | No value and no database change; what to check in saved dashboards, silences and log label names, and rollback |
| [Upgrading from 0.8.5 to 0.9.0](docs/upgrade-0.9.0.md) | The dashboards module (off by default), turning it on, the database from schema 43 to 61, the roles, rolling back |
| [Upgrading from 0.8.4 to 0.8.5](docs/upgrade-0.8.5.md) | No value and no database change; model names in the AI Models lists, and rollback |
| [Upgrading from 0.8.3 to 0.8.4](docs/upgrade-0.8.4.md) | What changes by itself (the Restart key, Claude subscription runs, live list sockets), new values, turning on the first rows of the shared live lists, and rollback |
| [Upgrading from 0.8.2 to 0.8.3](docs/upgrade-0.8.3.md) | Pre-upgrade checks, chart values, one-time changes and rollback |
| [Upgrading from 0.8.1 to 0.8.2](docs/upgrade-0.8.2.md) | Pre-upgrade checks, chart values, one-time changes and rollback |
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
| [Dashboards](docs/dashboards.md) | The dashboards module: Grafana import and export, panels, Explore, AI tools, the query pool, signal links, limits |
| [Operations features](docs/operations.md) | Policy reports, cluster hygiene check, Argo CD guard, dashboard quick actions, log files, log search, trace links, trusted CAs |
| [Cluster requirements](docs/cluster-requirements.md) | What the clusters you manage must have (RBAC, metrics-server, Prometheus, OpenCost, etc.) and how to check |
| [Target stack](docs/target-stack.md) | Connect your cluster the easy way: register from the command line or with the RBAC the window gives you, check the connection, and set up the tools Kubeast reads best |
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

- Open a [GitHub issue](https://github.com/junginho0901/Kubeast/issues) for questions, bug reports and feature requests. The repository has no GitHub Discussions.
- Report security issues privately using the instructions in [SECURITY.md](SECURITY.md). Do not open a public issue.
- Submit changes in a pull request to `main`. See [Contributing](CONTRIBUTING.md) for the requirements and merge process.

## License

MIT License
