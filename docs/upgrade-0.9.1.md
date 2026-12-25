**English** | [한국어](ko/upgrade-0.9.1.md)

# Upgrading from 0.9.0 to 0.9.1

## Service knowledge and SLO resources (alpha)

- `serviceKnowledge.enabled` is off by default. Turned on, `GET /api/v1/cluster/service-context` answers the owner, tier, lifecycle, runbook and SLO a workload declares in the annotations (else labels) `service.kubeast.io/owner`, `/tier`, `/lifecycle`, `/runbook` and `/slo`; `serviceKnowledge.keys` renames them. A workload's and a pod's window then show them under "Service context", and show no such section where nothing is declared.
- **Re-apply the target cluster RBAC.** `kubeast:cluster-reader` now gives `get`, `list` and `watch` on Sloth's `prometheusservicelevels` and Pyrra's `servicelevelobjectives`, with the switch off too. The chart applies it to the cluster it is installed in; for every other cluster follow [Cluster requirements §1](cluster-requirements.md#1-permissions-rbac--every-target-cluster).
- `ai.serviceKnowledge` is off by default and needs `serviceKnowledge.enabled` (the render stops without it). Turned on, the AI's describe of a workload or a pod starts with one marked line of those facts and the SLOs, read as the caller (MCP clients and the floating chat use the same tool), so text the authors of the object and of its SLO resources wrote reaches the model.
- A Sloth or Pyrra resource is joined to a workload only from the workload's own namespace ([§24](cluster-requirements.md#24-service-knowledge-slo-resources-alpha)).
- The annotations of a deploy module's Score file are not copied onto the objects it makes; set them with a patches entry (`metadata.annotations....`).
