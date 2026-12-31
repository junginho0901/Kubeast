# Threat model

Each release writes one page covering only what that release changes. The pages follow the four questions of the [OWASP Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html): what are we working on, what can go wrong, what are we going to do about it, did we do a good enough job. No page joins them yet into one model of the whole system with its module boundaries.

| Release | What it changes | Page |
| --- | --- | --- |
| v0.9.3 (draft) | Temporary passwords, asking again who you are, the built-in admin's switch, the session cookie's name, dashboard permissions, the Dashboard write addon, namespace limits in the Cluster access screens, pods of several clusters, the Applications screen with its AI tool, and the log level numbers the AI is told | [v0.9.3](v0.9.3.md) |
| v0.9.2 (draft) | Kubeast's own alert engine (its identity, the owners of its rules, what it sends out), alert rules and receivers written as cluster objects, several clusters on one screen, dashboards made from files in ConfigMaps, dashboards and queries the AI writes, service knowledge, the Dock, the Infra Map and Parca as a profile store | [v0.9.2](v0.9.2.md) |
| v0.7.8 | A stream server for terminals and followed logs, state moving from a server's memory to PostgreSQL and Redis, several k8s-service and tool-server replicas and HPA, role names and the cluster groups they give | [v0.7.8](v0.7.8.md) |
| v0.7.9 | What the AI reads from the cluster, new AI tools, password sign-in of SSO accounts | [v0.7.9](v0.7.9.md) |
| v0.8.0 | The screens (the restyle and the keyboard), log search across Namespaces and places shared between clusters, answers built once for many and approved AI writes at shutdown, what the AI reads and says, which model answers, an alert's earlier investigations, sign-in groups, model providers and audit sinks, FlowSchemas | [v0.8.0](v0.8.0.md) |
| v0.8.1 | Section 4 only: the ASVS statuses this release changed; sections 1 to 3 are those of v0.8.0 | [v0.8.1](v0.8.1.md) |
| v0.8.2 | Shared live lists and their off list, what the AI reads for a cause question (the whole pod log, the incident brief, the changes routes), which model writes a cause answer, Helm revisions and list reads, the images the chart runs | [v0.8.2](v0.8.2.md) |
| v0.8.3 | Shared list reads, files in a chat question (on an API key and on a Claude subscription, whose run writes a transcript), the workload buttons, a cluster's Mimir tenant, the Helm places and the shutdown answer | [v0.8.3](v0.8.3.md) |
| v0.8.4 (draft) | The first rows of the shared live lists, the live list's ALIVE beat, the Restart key, the Claude subscription's runs (no session file, the egress allow list, the cause conclusion) | [v0.8.4](v0.8.4.md) |
| v0.9.0 | The dashboards module: its query pool (its credentials, the namespace scope of its reads, its audit rows and log minute, the signal links), dashboards-service with its import of Grafana JSON from outside and its size caps, text panels, and its AI tools (the paths the model writes, approvals, instructions in a dashboard's text); outside the module, the pod debug container, the command-line cluster registration with one-time codes and the alert Routing read | [v0.9.0](v0.9.0.md) |
| v0.8.5 | What an audit row keeps of a model setting, and the OpenAI models called in the Responses API | [v0.8.5](v0.8.5.md) |
| v0.9.1 | The log label names the features answer carries, the label and attribute names sent to the model for a log or trace query, which Pod a silence names, which store a trace is read from, AI writes with no namespace, unlinking a library panel, links to a cluster the person cannot view and Helm values saves | [v0.9.1](v0.9.1.md) |

Beside the release pages, the [ASVS 5.0 self-check](asvs-5.0.md) checks the whole of Kubeast against the OWASP ASVS 5.0.0: every level 1 requirement and the level 2 areas it names. It is read again against each release's tree.

How a page is written:

- A data-flow sketch with its trust boundaries, then one table per change: the threat and its STRIDE letter, where it is (a file or route), what stops it (a pointer to code or to a decided plan line), what is left before the release and which step owns it, and how it is checked (a test, a guard spec, a fault test).
- Every "what stops it" cell says whether the control is in `main`, in an unmerged draft, or only in the plan. What has not been checked is written as unconfirmed, with what to check.
- A gap in released code is described by what is missing and how it is fixed, not by how to use it. Security problems are reported privately, as [SECURITY.md](../../SECURITY.md) says.
- The page is read again against the merged code before the release, and its statuses are updated.
