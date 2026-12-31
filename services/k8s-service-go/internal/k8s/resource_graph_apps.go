// resource_graph_apps.go fills each box of a resource graph with what the grouping by application or by an
// app.kubernetes.io/ label puts it under.

package k8s

import (
	"slices"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// graphReadKinds are the kinds the graph lists, with their API group; true marks a kind without a namespace.
var graphReadKinds = map[string]struct {
	group   string
	cluster bool
}{
	"Pod": {}, "Service": {}, "ConfigMap": {}, "Secret": {}, "ServiceAccount": {}, "PersistentVolumeClaim": {},
	"PersistentVolume":        {cluster: true},
	"StorageClass":            {group: "storage.k8s.io", cluster: true},
	"ReplicaSet":              {group: "apps"},
	"Deployment":              {group: "apps"},
	"StatefulSet":             {group: "apps"},
	"DaemonSet":               {group: "apps"},
	"Job":                     {group: "batch"},
	"CronJob":                 {group: "batch"},
	"HorizontalPodAutoscaler": {group: "autoscaling"},
	"Ingress":                 {group: "networking.k8s.io"},
	"NetworkPolicy":           {group: "networking.k8s.io"},
	"EndpointSlice":           {group: "discovery.k8s.io"},
	"RoleBinding":             {group: "rbac.authorization.k8s.io"},
}

// groupsByMarks: the groupings read from what the objects carry.
func groupsByMarks(by string) bool {
	return by == "app" || by == "part-of" || by == "instance" || by == "name"
}

// graphAppObjects is every object of res the graph read in its namespaces.
func graphAppObjects(res *rgResources, inScope func(string) bool) []appObject {
	var out []appObject
	add := func(o appObject) {
		if o.Namespace == "" || inScope(o.Namespace) {
			out = append(out, o)
		}
	}
	for i := range res.pods {
		add(podAppObject(&res.pods[i], res.gitops.TrackingAnnotation))
	}
	for i := range res.services {
		add(appObjectOf("", "Service", &res.services[i].ObjectMeta))
	}
	for i := range res.configMaps {
		add(appObjectOf("", "ConfigMap", &res.configMaps[i].ObjectMeta))
	}
	for i := range res.secrets {
		add(appObjectOf("", "Secret", &res.secrets[i].ObjectMeta))
	}
	for i := range res.serviceAccounts {
		add(appObjectOf("", "ServiceAccount", &res.serviceAccounts[i].ObjectMeta))
	}
	for i := range res.pvcs {
		add(appObjectOf("", "PersistentVolumeClaim", &res.pvcs[i].ObjectMeta))
	}
	for i := range res.pvs {
		add(pvAppObject(&res.pvs[i]))
	}
	for i := range res.storageClasses {
		add(appObjectOf("storage.k8s.io", "StorageClass", &res.storageClasses[i].ObjectMeta))
	}
	for i := range res.replicaSets {
		add(appObjectOf("apps", "ReplicaSet", &res.replicaSets[i].ObjectMeta))
	}
	for i := range res.deployments {
		o := appObjectOf("apps", "Deployment", &res.deployments[i].ObjectMeta)
		o.template = res.deployments[i].Spec.Template.Labels
		add(o)
	}
	for i := range res.statefulSets {
		o := appObjectOf("apps", "StatefulSet", &res.statefulSets[i].ObjectMeta)
		o.template = res.statefulSets[i].Spec.Template.Labels
		for _, t := range res.statefulSets[i].Spec.VolumeClaimTemplates {
			o.claims = append(o.claims, t.Name)
		}
		add(o)
	}
	for i := range res.daemonSets {
		o := appObjectOf("apps", "DaemonSet", &res.daemonSets[i].ObjectMeta)
		o.template = res.daemonSets[i].Spec.Template.Labels
		add(o)
	}
	for i := range res.jobs {
		o := appObjectOf("batch", "Job", &res.jobs[i].ObjectMeta)
		o.template = res.jobs[i].Spec.Template.Labels
		add(o)
	}
	for i := range res.cronJobs {
		o := appObjectOf("batch", "CronJob", &res.cronJobs[i].ObjectMeta)
		o.template = cronJobTemplate(&res.cronJobs[i])
		add(o)
	}
	for i := range res.hpas {
		add(hpaAppObject(&res.hpas[i]))
	}
	for i := range res.ingresses {
		add(appObjectOf("networking.k8s.io", "Ingress", &res.ingresses[i].ObjectMeta))
	}
	for i := range res.networkPolicies {
		add(appObjectOf("networking.k8s.io", "NetworkPolicy", &res.networkPolicies[i].ObjectMeta))
	}
	for i := range res.endpointSlices {
		add(endpointSliceAppObject(&res.endpointSlices[i]))
	}
	for i := range res.roleBindings {
		add(appObjectOf("rbac.authorization.k8s.io", "RoleBinding", &res.roleBindings[i].ObjectMeta))
	}
	return out
}

func podAppObject(p *rgPod, trackingAnnotation string) appObject {
	return appObject{
		Object: gitops.Object{Kind: "Pod", Namespace: p.namespace, Name: p.name, Labels: p.labels, Annotations: p.marks.annotations(trackingAnnotation)},
		owners: appOwners(p.namespace, p.owners),
	}
}

// fillGroups sets GroupKey or GroupNotRead on each box of nodeMap. A box the graph knows only by name (a Role, a
// kind the identity may not list, a namespace not read) is not read; one the lists were read and do not have has no
// application.
func fillGroups(nodeMap map[string]rgNode, res *rgResources, namespaces []string, by string, inScope func(string) bool) {
	namespaceRead, refused := graphReads(res.forbidden, namespaces)
	read := func(group, kind, namespace string) bool {
		k, ok := graphReadKinds[kind]
		if !ok || k.group != group || refused(kind, namespace) {
			return false
		}
		return k.cluster || namespaceRead(namespace)
	}
	index := newAppIndex(res.gitops, read)
	for _, o := range graphAppObjects(res, inScope) {
		index.add(o)
	}
	ids := make([]string, 0, len(nodeMap))
	for id := range nodeMap {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		n := nodeMap[id]
		answer := appNone
		group := graphReadKinds[n.Kind].group
		if o, ok := index.object(gitops.Owner{Group: group, Kind: n.Kind, Namespace: n.Namespace, Name: n.Name}); !ok {
			if !read(group, n.Kind, n.Namespace) {
				answer = appNotRead
			}
		} else if by == "app" {
			var app gitops.App
			if app, answer = index.app(*o); answer == appFound {
				n.GroupKey, n.app = app.Key, &app
			}
		} else {
			n.GroupKey, answer = index.label(*o, "app.kubernetes.io/"+by)
		}
		n.GroupNotRead = answer == appNotRead
		nodeMap[id] = n
	}
}
