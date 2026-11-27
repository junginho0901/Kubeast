package ws

// watchKindGroup says what a watch of a kind of watchKinds carries: the nodes, another kind of the cluster, a namespaced
// kind whose row is the same for everyone who may list it, or values one person may read and another may not. The shared
// live lists read groups 1, 2 and 3 (sharesNodes, sharesClusterKind, sharesNamespacedKind; sharedwatch.Kinds is groups 2
// and 3), a kind with a condition only while it holds (kindConditionHolds); every other watch is one tab's own. The tests in watch_kind_groups_test.go hold the groups to watchKinds and clusterWideWatch, so a kind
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

// watchKindGroupConditions names what a kind's place in its group rests on, and watchKindGroupChecks checks it on the
// code as it is: a kind whose condition does not hold, or has no check, is shared by no hub.
var watchKindGroupConditions = map[string]string{
	"configmaps": "a decoder that skips the values of data and binaryData in the bytes, as the row reads key names only",
}

var watchKindGroupChecks = map[string]func() bool{
	"configmaps": func() bool { return configMapValuesSkipped(rowShapes) },
}

// kindConditionHolds says whether the kind a watch reaches by name may share a watch for its condition: one with none
// may, one with a condition only while its check passes.
func kindConditionHolds(name string) bool {
	if _, conditioned := watchKindGroupConditions[name]; !conditioned {
		return true
	}
	check, ok := watchKindGroupChecks[name]
	return ok && check()
}

// configMapValuesSkipped says whether shapeOf, the shapes of the watch client, reads of a ConfigMap the keys of data and
// binaryData alone (keysOnly), leaving every value in the bytes.
func configMapValuesSkipped(shapeOf watchShapeOf) bool {
	sh := shapeOf("v1", "ConfigMap")
	return sh != nil && sh.fields["data"] == keysOnly && sh.fields["binaryData"] == keysOnly
}
