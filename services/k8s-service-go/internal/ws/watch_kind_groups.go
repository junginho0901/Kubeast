package ws

// watchKindGroup says what a watch of a kind of watchKinds carries: the nodes, another kind of the cluster, a namespaced
// kind whose row is the same for everyone who may list it, or values one person may read and another may not. The shared
// live lists read groups 1 and 2 (sharesNodes, sharesClusterKind; sharedwatch.Kinds is group 2); every other watch is
// one tab's own. The tests in watch_kind_groups_test.go hold the groups to watchKinds and clusterWideWatch, so a kind
// added to watchKinds is placed here in the same change.
type watchKindGroup int

const (
	// watchGroupUndecided is a kind no one has placed.
	watchGroupUndecided watchKindGroup = iota
	watchGroupNodes
	watchGroupClusterScoped
	watchGroupNamespaced
	// watchGroupNeverShared is a kind whose watch carries values one person may read and another may not.
	watchGroupNeverShared
)

// watchKindGroups names the kinds of each group by the path's last part, as watchKinds does, an alias beside the kind it
// names. Groups 1 and 2 together are clusterWideWatch.
var watchKindGroups = map[watchKindGroup][]string{
	watchGroupNodes: {"nodes"},
	watchGroupClusterScoped: {
		"namespaces", "persistentvolumes", "pvs", "storageclasses", "volumeattachments", "ingressclasses", "priorityclasses",
		"runtimeclasses", "customresourcedefinitions", "validatingwebhookconfigurations", "mutatingwebhookconfigurations",
		"clusterroles", "clusterrolebindings", "gatewayclasses", "deviceclasses", "resourceslices",
	},
	watchGroupNamespaced: {
		"pods", "services", "events", "persistentvolumeclaims", "pvcs", "configmaps", "endpoints", "serviceaccounts",
		"limitranges", "resourcequotas", "deployments", "statefulsets", "daemonsets", "replicasets", "jobs", "cronjobs",
		"ingresses", "networkpolicies", "endpointslices", "gateways", "httproutes", "grpcroutes", "referencegrants",
		"backendtlspolicies", "roles", "rolebindings", "horizontalpodautoscalers", "verticalpodautoscalers",
		"resourceclaims", "resourceclaimtemplates", "leases", "poddisruptionbudgets",
	},
	// A Secret's watch decodes its values, and the chart's cluster RBAC (view and kubeast:cluster-reader) gives
	// kubeast:cache, the identity of the reads made once for everyone, no Secret.
	watchGroupNeverShared: {"secrets"},
	watchGroupUndecided:   {},
}

// watchKindGroupConditions names what a kind's place in its group rests on.
var watchKindGroupConditions = map[string]string{
	"configmaps": "a decoder that skips the values of data and binaryData in the bytes, as the row reads key names only",
}
