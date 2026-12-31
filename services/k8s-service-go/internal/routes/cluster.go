package routes

import (
	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// RegisterCluster — cluster-scoped overview, namespaces, nodes, events,
// resource graph / dependency graph, timeline, topology.
func RegisterCluster(r chi.Router, h *handler.Handler) {
	// Overview & cluster
	r.Get("/api/v1/overview", h.GetOverview)
	r.Get("/api/v1/cluster-counts", h.GetClusterCounts)
	r.Get("/api/v1/api-resources", h.GetAPIResources)
	r.Get("/api/v1/cluster-config", h.GetClusterConfig)
	r.Get("/api/v1/current", h.GetCurrentCluster)
	r.Get("/api/v1/can-i", h.CanI)
	// Admin → Clusters → Check: what the cluster's authorizer and stores say, for whoever registers clusters
	r.Get("/api/v1/connection-check", h.ConnectionCheck)
	r.Get("/api/v1/componentstatuses", h.GetComponentStatuses)

	// Cluster feature flags (used by frontend to opt out of e.g. Prometheus).
	r.Get("/api/v1/features", h.GetClusterFeatures)

	// What a workload's author declared about its service (serviceKnowledge.enabled)
	r.Get("/api/v1/service-context", h.GetServiceContext)

	// Dashboard quick actions
	r.Get("/api/v1/issues", h.GetClusterIssues)
	// What differs from the window before, ranked (features.anomalyRank; the AI tool anomaly_rank)
	r.Get("/api/v1/namespaces/{namespace}/anomalies", h.GetNamespaceAnomalies)
	r.Get("/api/v1/optimization", h.GetClusterOptimization)
	r.Post("/api/v1/namespaces/{namespace}/optimization/resize", h.ResizeOptimization)

	// Cost (OpenCost allocation through the API server proxy, features.cost)
	r.Get("/api/v1/cost", h.GetCost)
	r.Get("/api/v1/cost/status", h.GetCostStatus)

	// Policy reports (wgpolicyk8s.io PolicyReport/ClusterPolicyReport, features.policyReports)
	r.Get("/api/v1/policyreports/status", h.GetPolicyReportStatus)
	r.With(h.ListIfServed("wgpolicyk8s.io", "policyreports")).Get("/api/v1/policyreports/summary", h.Shared(h.GetPolicyReportSummary))
	r.With(h.ListIfServed("wgpolicyk8s.io", "policyreports")).Get("/api/v1/policyreports/results", h.Shared(h.GetPolicyReportResults))
	r.With(h.ListIfServed("wgpolicyk8s.io", "policyreports")).Get("/api/v1/namespaces/{namespace}/policyreports/resource", h.Shared(h.GetResourcePolicyReports))
	r.With(h.ListIfServed("wgpolicyk8s.io", "clusterpolicyreports")).Get("/api/v1/policyreports/resource", h.Shared(h.GetClusterResourcePolicyReports))

	// Cluster hygiene report (Cluster → Cluster Hygiene)
	r.Get("/api/v1/hygiene/config", h.HygieneConfig)
	r.Get("/api/v1/hygiene", h.GetHygiene)
	r.Post("/api/v1/hygiene/signoff", h.SignoffHygiene)
	r.Put("/api/v1/sharedwatch/off", h.PutSharedWatchOff)
	r.Get("/api/v1/hygiene/history", h.HygieneHistory)
	r.Get("/api/v1/hygiene/snapshot/{id}", h.HygieneSnapshot)

	// Namespaces
	r.Get("/api/v1/namespaces", h.GetNamespaces)
	r.Post("/api/v1/namespaces", h.CreateNamespace)
	r.Get("/api/v1/namespaces/{namespace}/describe", h.DescribeNamespace)
	r.Get("/api/v1/namespaces/{namespace}/yaml", h.GetNamespaceYAML)
	r.Post("/api/v1/namespaces/{namespace}/yaml/apply", h.ApplyNamespaceYAML)
	r.Delete("/api/v1/namespaces/{namespace}", h.DeleteNamespace)
	r.Get("/api/v1/namespaces/{namespace}/resource-quotas", h.GetNamespaceResourceQuotas)
	r.Get("/api/v1/namespaces/{namespace}/limit-ranges", h.GetNamespaceLimitRanges)
	r.Get("/api/v1/namespaces/{namespace}/owned-pods", h.GetNamespaceOwnedPods)

	// Nodes
	r.Get("/api/v1/nodes", h.GetNodes)
	r.Get("/api/v1/nodes/{name}/describe", h.DescribeNode)
	r.Get("/api/v1/nodes/{name}/yaml", h.GetNodeYAML)
	r.Get("/api/v1/nodes/{name}/pods", h.GetNodePods)
	r.Get("/api/v1/nodes/{name}/events", h.GetNodeEvents)
	r.Get("/api/v1/nodes/{name}/neighbors", h.NodeNeighbors().Get)
	r.Delete("/api/v1/nodes/{name}", h.DeleteNode)
	r.Post("/api/v1/nodes/{name}/yaml/apply", h.ApplyNodeYAML)
	r.Post("/api/v1/nodes/{name}/cordon", h.CordonNode)
	r.Post("/api/v1/nodes/{name}/uncordon", h.UncordonNode)
	r.Post("/api/v1/nodes/{name}/drain", h.DrainNode)
	r.Get("/api/v1/nodes/{name}/drain/status", h.DrainNodeStatus)

	// Events
	r.Get("/api/v1/events", h.GetEvents)
	r.Get("/api/v1/namespaces/{namespace}/events", h.GetNamespaceEvents)

	// Resource Graph (upgraded)
	r.Get("/api/v1/resource-graph", h.GetResourceGraph)
	r.Get("/api/v1/namespaces/{namespace}/resource-graph", h.GetNamespaceResourceGraph)
	// One row for each application (the Applications screen)
	r.Get("/api/v1/applications", h.GetApplications)
	// which application each object of a list is in (the application filter)
	r.Get("/api/v1/applications/members", h.GetAppMembers)
	r.Get("/api/v1/applications/objects", h.GetApplicationObjects)
	// its traffic lines (Hubble Relay or the Hubble metrics)
	r.Get("/api/v1/networktraffic", h.NetworkTraffic)

	// Timeline (nginx rewrites /api/v1/cluster/namespaces/* → /api/v1/namespaces/*)
	r.Get("/api/v1/timeline", h.GetClusterTimeline)
	r.Get("/api/v1/namespaces/{namespace}/timeline", h.GetNamespaceTimeline)
	r.Get("/api/v1/namespaces/{namespace}/timeline/{kind}/{name}", h.GetResourceTimeline)
	// what changed in a window: rollouts, writes, scales, nodes, syncs, restarts
	r.Get("/api/v1/timeline/changes", h.GetClusterTimelineChanges)
	r.Get("/api/v1/namespaces/{namespace}/timeline/changes", h.GetNamespaceTimelineChanges)

	// Topology
	r.Get("/api/v1/topology/namespace/{namespace}", h.GetNamespaceTopology)
	r.Get("/api/v1/topology/service/{namespace}/{service_name}", h.GetServiceTopology)
	r.Get("/api/v1/topology/deployment/{namespace}/{deployment_name}", h.GetDeploymentTopology)
	r.Get("/api/v1/topology/storage", h.GetStorageTopology)
}
