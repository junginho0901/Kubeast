package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/memlimit"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
)

type ToolHandler func(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error)

type ToolDefinition struct {
	Name        string
	Description string
	Handler     ToolHandler
}

var (
	kubeconfigPath = resolveKubeconfigPath()
	// Act as the JWT's user toward the cluster (--as/--as-group). The former
	// TOKEN_PASSTHROUGH (kubectl --token with the Kubeast JWT) is gone: clusters
	// never knew that token, so it either failed or was overridden.
	impersonationEnabled = !strings.EqualFold(os.Getenv("IMPERSONATION_ENABLED"), "false")
	// Write tools need the user's approval id (set by ai-service's approve path).
	writeApprovalRequired = !strings.EqualFold(os.Getenv("AI_WRITE_APPROVAL"), "false")
	defaultTimeout        = 50 * time.Second
	// callWriteLimit is the server's write limit (newHTTPServer): a big answer may wait for its place until shortly before it.
	callWriteLimit = 55 * time.Second

	// toolAuth validates the caller's JWT against auth-service's JWKS (same
	// issuer/audience settings every other service uses).
	toolAuth tokenValidator = auth.NewJWTValidator(auth.JWKSConfig{
		JWKSURL:         envOrDefault("AUTH_JWKS_URL", "http://auth-service:8004/api/v1/auth/jwks.json"),
		Issuer:          envOrDefault("JWT_ISSUER", "kubeast-auth"),
		Audience:        envOrDefault("JWT_AUDIENCE", "kubeast"),
		TokenVersionURL: envOrDefault("AUTH_TOKEN_VERSION_URL", "http://auth-service:8004/api/v1/auth/internal/token-version"),
	})
)

func main() {
	// A k8s_jq_query program's child process (jq_worker.go).
	if len(os.Args) > 1 && os.Args[1] == jqWorkerArg {
		os.Exit(runJQWorker(os.Stdin, os.Stdout))
	}
	if err := sharedSecretsError(approvalSecret, internalAPIToken); err != nil {
		log.Fatalf("invalid shared secret: %v", err)
	}
	removeLeftKubeconfigs()
	memlimit.Set(kubectlReservedBytes(kubectlSlots.Cap()))
	port := envOrDefault("PORT", "8086")

	toolRegistry := buildToolRegistry()

	// kubectl reaches clusters through a loopback proxy that lists each request
	// with its Audit-ID (kubeproxy.go); TOOL_SERVER_KUBECTL_PROXY=false keeps the
	// direct path, and a failed start refuses the kubectl tools.
	if !strings.EqualFold(os.Getenv("TOOL_SERVER_KUBECTL_PROXY"), "false") {
		if p, err := startKubeProxy(); err != nil {
			log.Printf("kubectl proxy not started, the kubectl tools are refused until tool-server restarts: %v", err)
			kubectlProxyRefusal = errKubectlProxyNotStarted
		} else {
			kubectlProxy = p
		}
	} else {
		kubectlProxyOff = true
	}

	// Console metrics (services/pkg/metrics): the four fixed paths by name.
	m := metrics.New("tool-server")
	// Readiness: not from SIGTERM on. tool-server keeps no database; a call reaches k8s-service when it runs.
	ready := probe.New()
	mux := http.NewServeMux()
	mux.HandleFunc("/health", handleHealth)
	mux.HandleFunc("/livez", ready.Live)
	mux.HandleFunc("/readyz", ready.Ready)
	mux.Handle("/metrics", m.Handler())
	mux.HandleFunc("/tools/list", func(w http.ResponseWriter, r *http.Request) {
		handleList(w, r, toolRegistry)
	})
	mux.HandleFunc("/tools/call", func(w http.ResponseWriter, r *http.Request) {
		handleCall(w, r, toolRegistry)
	})
	// Internal: drop a cluster's cached kubeconfig (called by auth-service after a
	// kubeconfig rotation or a cluster delete). Cluster-network only.
	mux.Handle("/internal/invalidate", invalidateHandler(os.Getenv(internalauth.Env)))

	srv := newHTTPServer(port, m.Middleware(mux))

	go func() {
		log.Printf("tool-server listening on :%s", port)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server error: %v", err)
		}
	}()

	// On SIGTERM a rollout lets the tool calls in flight finish (within the pod's grace period) instead of cutting them.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	// k8s-service's cluster change notices drop a cluster's kubeconfigs here too (cluster_notices.go).
	if rdb := clusterNoticeClient(); rdb != nil {
		defer rdb.Close()
		go listenClusterNotices(ctx, rdb, invalidateClusterKubeconfig)
	}
	<-ctx.Done()
	ready.Leave()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
	removeHeldKubeconfigs()
}

func buildToolRegistry() map[string]ToolDefinition {
	registry := map[string]ToolDefinition{}

	register := func(def ToolDefinition) {
		registry[def.Name] = def
	}

	register(ToolDefinition{
		Name:        "k8s_get_resources",
		Description: "Get Kubernetes resources using kubectl",
		Handler:     handleGetResources,
	})
	register(ToolDefinition{
		Name:        "k8s_get_resource_yaml",
		Description: "Get the YAML representation of a Kubernetes resource",
		Handler:     handleGetResourceYAML,
	})
	register(ToolDefinition{
		Name:        "k8s_describe_resource",
		Description: "Describe a Kubernetes resource in detail",
		Handler:     handleDescribeResource,
	})
	register(ToolDefinition{
		Name:        "k8s_get_pod_logs",
		Description: "Get logs from a Kubernetes pod",
		Handler:     handleGetPodLogs,
	})
	register(ToolDefinition{
		Name:        "k8s_get_events",
		Description: "Get events from a Kubernetes namespace",
		Handler:     handleGetEvents,
	})
	register(ToolDefinition{
		Name:        "k8s_get_available_api_resources",
		Description: "Get available Kubernetes API resources",
		Handler:     handleGetAvailableAPIResources,
	})
	register(ToolDefinition{
		Name:        "k8s_get_cluster_configuration",
		Description: "Get cluster configuration details",
		Handler:     handleGetClusterConfiguration,
	})
	register(ToolDefinition{
		Name:        "get_cluster_overview",
		Description: "The Dashboard's overview: counts of each kind the user may list, pod phases, node count and version",
		Handler:     handleGetClusterOverview,
	})
	register(ToolDefinition{
		Name:        "get_node_metrics",
		Description: "Get node CPU/Memory usage (kubectl top nodes), or with node what used that node's CPU and whom to suspect",
		Handler:     handleNodeMetricsOrNeighbors,
	})
	register(ToolDefinition{
		Name:        "get_pod_metrics",
		Description: "Get pod CPU/Memory usage (kubectl top pods)",
		Handler:     handleGetPodMetrics,
	})
	register(ToolDefinition{
		Name:        "k8s_check_service_connectivity",
		Description: "Check Service/Endpoint connectivity",
		Handler:     handleCheckServiceConnectivity,
	})
	register(ToolDefinition{
		Name:        "k8s_find_resource",
		Description: "Find resources by a name fragment or label across kinds and namespaces",
		Handler:     handleFindResource,
	})
	register(ToolDefinition{
		Name:        "k8s_explain",
		Description: "Explain a resource type or field (kubectl explain)",
		Handler:     handleExplain,
	})
	register(ToolDefinition{
		Name:        "metrics_query",
		Description: "Run PromQL against the cluster's Prometheus through Kubeast (instant or range)",
		Handler:     handlePrometheusQuery,
	})
	register(ToolDefinition{
		Name:        "metrics_names",
		Description: "Find metric names in the cluster's Prometheus, with type and help text",
		Handler:     handlePrometheusMetrics,
	})
	register(ToolDefinition{
		Name:        "metrics_labels",
		Description: "Label names on the series a selector matches, or the values of one label",
		Handler:     handlePrometheusLabels,
	})
	register(ToolDefinition{
		Name:        "metrics_rules",
		Description: "Alerting and recording rules of the cluster's Prometheus, with state and active alerts",
		Handler:     handlePrometheusRules,
	})
	register(ToolDefinition{
		Name:        "metrics_targets",
		Description: "Scrape targets of the cluster's Prometheus and their health",
		Handler:     handlePrometheusTargets,
	})
	register(ToolDefinition{
		Name:        "alerts_list",
		Description: "The cluster's alerts in its alert store (Alertmanager): firing, silenced or inhibited, with the silences on them, or the Silences tab",
		Handler:     handleAlertsList,
	})
	register(ToolDefinition{
		Name:        "clusters_list",
		Description: "The clusters the user can see in Kubeast and their last connection check, as the cluster picker lists them",
		Handler:     handleClustersList,
	})
	register(ToolDefinition{
		Name:        "alert_investigate",
		Description: "Start the formal investigation of an alert in the Alerts inbox, as its Investigate now button does, or read how it went",
		Handler:     handleAlertInvestigate,
	})
	register(ToolDefinition{
		Name:        "alerts_inbox",
		Description: "The Alerts inbox: what Alertmanager sent with its acknowledged, assignee and done marks, or one alert with its note",
		Handler:     handleAlertsInbox,
	})
	register(ToolDefinition{
		Name:        "pod_rbac",
		Description: "A pod's service account and the roles it is bound to",
		Handler:     handlePodRBAC,
	})
	register(ToolDefinition{
		Name:        "logfiles",
		Description: "The log files inside a container that the Log files tab covers, or the last lines of one (fixed tail through pods/exec)",
		Handler:     handleLogFiles,
	})
	register(ToolDefinition{
		Name:        "storage_summary",
		Description: "The Storage window: claims with their usage and volumes, counted by status, and the claim-to-volume topology",
		Handler:     handleStorageSummary,
	})
	register(ToolDefinition{
		Name:        "network_policy_effective",
		Description: "The NetworkPolicies that select a pod or a workload's pods, per direction, with what their rules allow",
		Handler:     handleNetworkPolicyEffective,
	})
	register(ToolDefinition{
		Name:        "limit_range_violations",
		Description: "The containers outside a LimitRange's bounds",
		Handler:     handleLimitRangeViolations,
	})
	register(ToolDefinition{
		Name:        "logsearch",
		Description: logWords("Search the cluster's log store (Loki) through Kubeast — also pods that no longer exist", victoriaLogsSearchDescription),
		Handler:     handleLogSearch,
	})
	register(ToolDefinition{
		Name:        "logs_query",
		Description: logWords("LogQL on the cluster's log store: newest lines, or series for a metric query (count_over_time, rate)", victoriaLogsQueryDescription),
		Handler:     handleLokiQuery,
	})
	register(ToolDefinition{
		Name:        "logs_labels",
		Description: logWords("Label names, or one label's values, on the cluster's log streams", victoriaLogsLabelsDescription),
		Handler:     handleLokiLabels,
	})
	register(ToolDefinition{
		Name:        "logs_patterns",
		Description: logWords("Log patterns of the selected streams (Loki's pattern ingester), most lines first", victoriaLogsPatternsDescription),
		Handler:     handleLokiPatterns,
	})
	register(ToolDefinition{
		Name:        "traces_search",
		Description: "TraceQL search on the cluster's trace store (Tempo): matching traces, up to the limit, and the spans that matched",
		Handler:     namingTraceStore(handleTracesSearch),
	})
	register(ToolDefinition{
		Name:        "traces_get",
		Description: "One trace by ID: its spans in your cluster and namespace, errors first",
		Handler:     namingTraceStore(handleTracesGet),
	})
	register(ToolDefinition{
		Name:        "traces_tags",
		Description: "Span attribute names by scope, or one attribute's values, on the cluster's traces",
		Handler:     namingTraceStore(handleTracesTags),
	})
	register(ToolDefinition{
		Name:        "traces_metrics",
		Description: "TraceQL metrics (rate, error rate, latency quantiles) over time, as series",
		Handler:     namingTraceStore(handleTracesMetrics),
	})
	register(ToolDefinition{
		Name:        "traces_compare",
		Description: "Fastest, typical and slowest matching traces with p50/p90",
		Handler:     namingTraceStore(handleTracesCompare),
	})
	register(ToolDefinition{
		Name:        "issues",
		Description: "Kubeast's issue check: failing pods, workloads, nodes, PVCs and Warning events in one pass",
		Handler:     handleIssues,
	})
	register(ToolDefinition{
		Name:        "anomaly_rank",
		Description: "What differs in one namespace between a window and the window before it, ranked: failing objects, terminations by reason, restarts, CPU throttling, memory near the limit, the nodes' conditions (not their CPU)",
		Handler:     handleAnomalyRank,
	})
	register(ToolDefinition{
		Name:        "hygiene",
		Description: "The cluster hygiene report (Pod Security, image tags, TLS expiry, upgrade readiness) — Admin",
		Handler:     handleHygiene,
	})
	register(ToolDefinition{
		Name:        "gitops_status",
		Description: "GitOps status in this cluster: Argo CD Applications (sync, health, last operation, error conditions, out-of-sync resources), Flux objects or Argo Rollouts (tool)",
		Handler:     handleGitopsStatus,
	})
	register(ToolDefinition{
		Name:        "audit_search",
		Description: "Kubeast audit log entries by action, actor, target, result and time — Admin",
		Handler:     handleAuditSearch,
	})
	register(ToolDefinition{
		Name:        "nodes_stats_summary",
		Description: "Kubelet stats summary of a node (cpu, memory, fs, network, PSI, top pods) — Admin",
		Handler:     handleNodesStatsSummary,
	})
	register(ToolDefinition{
		Name:        "nodes_log",
		Description: "Kubelet / system log lines of a node through the API server proxy — Admin",
		Handler:     handleNodesLog,
	})
	register(ToolDefinition{
		Name:        "access_review",
		Description: "Who has what in Kubeast: accounts, per-cluster grants, API key metadata, temporary grants, roles, past sign-offs — Admin",
		Handler:     handleAccessReview,
	})
	register(ToolDefinition{
		Name:        "ai_usage",
		Description: "AI use by user, model or cluster in a period: requests, tokens, tool calls — Admin",
		Handler:     handleAIUsage,
	})
	register(ToolDefinition{
		Name:        "access_requests",
		Description: "Access requests waiting for a decision, or decided ones (read only) — Admin",
		Handler:     handleAccessRequests,
	})
	register(ToolDefinition{
		Name:        "audit_integrity",
		Description: "How far the audit log's hash chain is sealed and its last anchor — Admin",
		Handler:     handleAuditIntegrity,
	})
	register(ToolDefinition{
		Name:        "hygiene_history",
		Description: "This cluster's hygiene sign-offs and how often one is due, or the report one stored — Admin",
		Handler:     handleHygieneHistory,
	})
	register(ToolDefinition{
		Name:        "investigations",
		Description: "Alert investigation reports: the list or one report — Admin",
		Handler:     handleInvestigations,
	})
	register(ToolDefinition{
		Name:        "ai_models",
		Description: "The AI models: name, provider, what each runs and its limits, never a key or address — Admin",
		Handler:     handleAIModels,
	})
	register(ToolDefinition{
		Name:        "session_recordings",
		Description: "Terminal session recordings: who, where, when and how much, never what the terminal showed — Admin",
		Handler:     handleSessionRecordings,
	})
	register(ToolDefinition{
		Name:        "policy_reports",
		Description: "PolicyReport / ClusterPolicyReport summary or result rows (Kyverno, Trivy Operator …)",
		Handler:     handlePolicyReports,
	})
	register(ToolDefinition{
		Name:        "helm_read",
		Description: "Helm releases read-only: list, detail, values, manifest, history, resources, images, revisions, diff",
		Handler:     handleHelmRead,
	})
	register(ToolDefinition{
		Name:        "cost",
		Description: "OpenCost allocation by namespace or controller for a window",
		Handler:     handleCost,
	})
	register(ToolDefinition{
		Name:        "optimization",
		Description: "Requests vs usage with a recommendation per container of one namespace",
		Handler:     handleOptimization,
	})
	register(ToolDefinition{
		Name:        "can_i",
		Description: "Whether the signed-in user may do a verb on a resource in this cluster (SelfSubjectAccessReview)",
		Handler:     handleCanI,
	})
	register(ToolDefinition{
		Name:        "network_policy_check",
		Description: "Whether Kubernetes NetworkPolicy allows a connection between pods, workloads, a Service or an address, and which policy and rule decide",
		Handler:     handleNetworkPolicyCheck,
	})
	register(ToolDefinition{
		Name:        "network_flows",
		Description: "Recent network flows of a namespace, pod or workload from the cluster's Hubble Relay or Calico's Whisker: who talked to whom, forwarded or dropped and why",
		Handler:     handleNetworkFlows,
	})
	register(ToolDefinition{
		Name:        "network_drops",
		Description: "Network drops of a namespace, pod or workload counted by the Hubble agents (Prometheus): how many, why, and from or to whom",
		Handler:     handleNetworkDrops,
	})
	register(ToolDefinition{
		Name:        "network_top_flows",
		Description: "Top contributors of a namespace, pod or workload from the cluster's Network Flow Monitor (AWS): who it exchanges the most data with, where retransmissions and timeouts happen",
		Handler:     handleNetworkTopFlows,
	})
	register(ToolDefinition{
		Name:        "resource_graph",
		Description: "The objects of one namespace and the edges between them, with counts by kind",
		Handler:     handleResourceGraph,
	})
	register(ToolDefinition{
		Name:        "applications",
		Description: "The Applications screen: each application with its status, or one application's objects",
		Handler:     handleApplications,
	})
	register(ToolDefinition{
		Name:        "timeline",
		Description: "The Timeline screen's change history: events and rollout revisions of a namespace, one object or every namespace in a time window; view changes lists what changed in it",
		Handler:     handleTimeline,
	})
	register(ToolDefinition{
		Name:        "gpu",
		Description: "The GPU screens' numbers: GPUs per node and company with what is in use and free, pods' requests, device plugins, DeviceClasses, ResourceClaimTemplates, DCGM utilization",
		Handler:     handleGPU,
	})
	register(ToolDefinition{
		Name:        "k8s_jq_query",
		Description: "kubectl get -o json filtered by a jq expression (capped results)",
		Handler:     handleJQQuery,
	})
	register(ToolDefinition{
		Name:        "k8s_tabular_query",
		Description: "kubectl get as a custom-columns table, optionally sorted, capped rows",
		Handler:     handleTabularQuery,
	})
	register(ToolDefinition{
		Name:        "k8s_count",
		Description: "How many objects match, optionally grouped by a field",
		Handler:     handleCount,
	})
	register(ToolDefinition{
		Name:        "k8s_diff",
		Description: "Preview what a manifest would change: server dry run against the live object, nothing applied",
		Handler:     handleDiff,
	})
	register(ToolDefinition{
		Name:        "k8s_apply_manifest",
		Description: "Apply a Kubernetes manifest (kubectl apply -f -)",
		Handler:     handleApplyManifest,
	})
	register(ToolDefinition{
		Name:        "k8s_create_resource",
		Description: "Create a Kubernetes resource from manifest (kubectl create -f -)",
		Handler:     handleCreateResource,
	})
	register(ToolDefinition{
		Name:        "k8s_delete_resource",
		Description: "Delete a Kubernetes resource (kubectl delete)",
		Handler:     handleDeleteResource,
	})
	register(ToolDefinition{
		Name:        "k8s_patch_resource",
		Description: "Patch a Kubernetes resource (kubectl patch)",
		Handler:     handlePatchResource,
	})
	register(ToolDefinition{
		Name:        "k8s_annotate_resource",
		Description: "Annotate a Kubernetes resource (kubectl annotate)",
		Handler:     handleAnnotateResource,
	})
	register(ToolDefinition{
		Name:        "k8s_remove_annotation",
		Description: "Remove annotations from a Kubernetes resource (kubectl annotate key-)",
		Handler:     handleRemoveAnnotation,
	})
	register(ToolDefinition{
		Name:        "k8s_label_resource",
		Description: "Label a Kubernetes resource (kubectl label)",
		Handler:     handleLabelResource,
	})
	register(ToolDefinition{
		Name:        "k8s_remove_label",
		Description: "Remove labels from a Kubernetes resource (kubectl label key-)",
		Handler:     handleRemoveLabel,
	})
	register(ToolDefinition{
		Name:        "k8s_scale",
		Description: "Scale a Kubernetes workload (kubectl scale)",
		Handler:     handleScaleResource,
	})
	register(ToolDefinition{
		Name:        "k8s_rollout",
		Description: "Rollout operations (restart/undo/pause/resume/status)",
		Handler:     handleRollout,
	})
	register(ToolDefinition{
		Name:        "k8s_execute_command",
		Description: "Execute a command inside a pod container (kubectl exec)",
		Handler:     handleExecuteCommand,
	})
	register(ToolDefinition{
		Name:        "k8s_cordon_node",
		Description: "Cordon or uncordon a node (the Cordon button's route)",
		Handler:     handleCordonNode,
	})
	register(ToolDefinition{
		Name:        "k8s_cronjob_suspend",
		Description: "Suspend a CronJob or let it run again (the Suspend button's route)",
		Handler:     handleCronJobSuspend,
	})
	register(ToolDefinition{
		Name:        "k8s_cronjob_trigger",
		Description: "Run a CronJob now (the Run now button's route)",
		Handler:     handleCronJobTrigger,
	})

	return registry
}

// The write limit outlasts a call's time (defaultTimeout) and ends before ai-service stops waiting (60 s).
func newHTTPServer(port string, h http.Handler) *http.Server {
	return &http.Server{
		Addr:         ":" + port,
		Handler:      h,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: callWriteLimit,
		IdleTimeout:  60 * time.Second,
	}
}

// invalidateHandler answers POST /internal/invalidate?cluster= from a service
// holding the internal token (X-Internal-Token, like k8s-service's /internal).
func invalidateHandler(token string) http.Handler {
	return internalauth.Middleware(token)(jsonbody.NoFields(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		invalidateClusterKubeconfig(r.URL.Query().Get("cluster"))
		w.WriteHeader(http.StatusNoContent)
	})))
}

// sharedSecretsError is tool-server's start-up check of the secrets it shares with ai-service (AI_APPROVAL_SECRET) and
// with k8s-service and auth-service (INTERNAL_API_TOKEN): one that is set and shorter than internalauth.MinSecretBytes
// stops the start.
func sharedSecretsError(approval, internal string) error {
	if err := internalauth.CheckSecretLength(approvalSecretEnv, approval); err != nil {
		return err
	}
	return internalauth.CheckSecretLength(internalauth.Env, internal)
}
