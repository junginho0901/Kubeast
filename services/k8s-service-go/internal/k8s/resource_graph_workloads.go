// resource_graph_workloads.go — resource-graph 의 workload 노드/엣지 빌더.
//
// resource_graph.go 의 GetResourceGraph 내부에서 분리. Deployments / StatefulSets /
// DaemonSets / ReplicaSets / Jobs / CronJobs / Pods (volume·env mounts 포함) 7개 도메인.
// closure (`inScope`, `addNode`) 는 호출자에서 그대로 전달 받음 — 본문 byte-equal 유지.

package k8s

import (
	"fmt"
)

// buildWorkloadGraph populates the resource graph with workload-related nodes
// and edges (Deployments / StatefulSets / DaemonSets / ReplicaSets / Jobs /
// CronJobs / Pods plus Pod's volume/env references to ConfigMap, Secret, PVC).
//
// nodeMap is mutated in-place. The updated edges slice is returned (append
// may reallocate, so the caller must reassign).
func buildWorkloadGraph(
	res *rgResources,
	nodeMap map[string]rgNode,
	addNode func(rgNode),
	edges []rgEdge,
	inScope func(string) bool,
) []rgEdge {
	// --- Deployments ---
	for i := range res.deployments {
		d := &res.deployments[i]
		if !inScope(d.Namespace) {
			continue
		}
		replicas := int32(1)
		if d.Spec.Replicas != nil {
			replicas = *d.Spec.Replicas
		}
		ready := fmt.Sprintf("%d/%d", d.Status.ReadyReplicas, replicas)
		// the boxes say what the lists say (workload_status.go)
		status, _ := deploymentStatus(d)
		addNode(rgNode{
			ID: rgNodeID("Deployment", d.Namespace, d.Name), Kind: "Deployment",
			Name: d.Name, Namespace: d.Namespace, Status: status, Health: workloadHealth(status), Ready: ready,
			Labels: d.Labels, InstanceLabel: d.Labels["app.kubernetes.io/instance"],
		})
	}

	// --- StatefulSets ---
	for i := range res.statefulSets {
		ss := &res.statefulSets[i]
		if !inScope(ss.Namespace) {
			continue
		}
		replicas := int32(1)
		if ss.Spec.Replicas != nil {
			replicas = *ss.Spec.Replicas
		}
		ready := fmt.Sprintf("%d/%d", ss.Status.ReadyReplicas, replicas)
		status := replicaStatus(replicas, ss.Status.AvailableReplicas, ss.Status.ReadyReplicas)
		addNode(rgNode{
			ID: rgNodeID("StatefulSet", ss.Namespace, ss.Name), Kind: "StatefulSet",
			Name: ss.Name, Namespace: ss.Namespace, Status: status, Health: workloadHealth(status), Ready: ready,
			Labels: ss.Labels, InstanceLabel: ss.Labels["app.kubernetes.io/instance"],
		})
	}

	// --- DaemonSets ---
	for i := range res.daemonSets {
		ds := &res.daemonSets[i]
		if !inScope(ds.Namespace) {
			continue
		}
		ready := fmt.Sprintf("%d/%d", ds.Status.NumberReady, ds.Status.DesiredNumberScheduled)
		status := replicaStatus(ds.Status.DesiredNumberScheduled, ds.Status.NumberAvailable, ds.Status.NumberReady)
		addNode(rgNode{
			ID: rgNodeID("DaemonSet", ds.Namespace, ds.Name), Kind: "DaemonSet",
			Name: ds.Name, Namespace: ds.Namespace, Status: status, Health: workloadHealth(status), Ready: ready,
			Labels: ds.Labels, InstanceLabel: ds.Labels["app.kubernetes.io/instance"],
		})
	}

	// --- ReplicaSets ---
	for i := range res.replicaSets {
		rs := &res.replicaSets[i]
		if !inScope(rs.Namespace) {
			continue
		}
		replicas := int32(1)
		if rs.Spec.Replicas != nil {
			replicas = *rs.Spec.Replicas
		}
		// Skip RS with 0 replicas (old revisions)
		if replicas == 0 && rs.Status.Replicas == 0 {
			continue
		}
		ready := fmt.Sprintf("%d/%d", rs.Status.ReadyReplicas, replicas)
		rsID := rgNodeID("ReplicaSet", rs.Namespace, rs.Name)
		ownerKind := ""
		status := replicaStatus(replicas, rs.Status.AvailableReplicas, rs.Status.ReadyReplicas)
		addNode(rgNode{
			ID: rsID, Kind: "ReplicaSet",
			Name: rs.Name, Namespace: rs.Namespace, Status: status, Health: workloadHealth(status), Ready: ready,
			Labels: rs.Labels,
		})
		for _, ref := range rs.OwnerReferences {
			ownerKind = ref.Kind
			ownerID := rgNodeID(ref.Kind, rs.Namespace, ref.Name)
			edges = append(edges, rgEdge{Source: ownerID, Target: rsID, Type: RGEdgeOwns})
		}
		if n, ok := nodeMap[rsID]; ok && ownerKind != "" {
			n.OwnerKind = ownerKind
			nodeMap[rsID] = n
		}
	}

	// --- Jobs ---
	for i := range res.jobs {
		job := &res.jobs[i]
		if !inScope(job.Namespace) {
			continue
		}
		status := jobStatus(job)
		jobID := rgNodeID("Job", job.Namespace, job.Name)
		addNode(rgNode{
			ID: jobID, Kind: "Job",
			Name: job.Name, Namespace: job.Namespace, Status: status, Health: workloadHealth(status),
			Labels: job.Labels,
		})
		for _, ref := range job.OwnerReferences {
			if ref.Kind == "CronJob" {
				ownerID := rgNodeID("CronJob", job.Namespace, ref.Name)
				edges = append(edges, rgEdge{Source: ownerID, Target: jobID, Type: RGEdgeOwns})
			}
		}
	}

	// --- CronJobs ---
	for i := range res.cronJobs {
		cj := &res.cronJobs[i]
		if !inScope(cj.Namespace) {
			continue
		}
		status := "Active"
		if cj.Spec.Suspend != nil && *cj.Spec.Suspend {
			status = "Suspended"
		}
		addNode(rgNode{
			ID: rgNodeID("CronJob", cj.Namespace, cj.Name), Kind: "CronJob",
			Name: cj.Name, Namespace: cj.Namespace, Status: status, Health: workloadHealth(status),
			Labels: cj.Labels,
		})
	}

	// --- Pods ---
	for i := range res.pods {
		pod := &res.pods[i]
		if !inScope(pod.namespace) {
			continue
		}
		podID := rgNodeID("Pod", pod.namespace, pod.name)

		ownerKind := ""
		if len(pod.owners) > 0 {
			ownerKind = pod.owners[0].Kind
		}

		addNode(rgNode{
			ID: podID, Kind: "Pod",
			Name: pod.name, Namespace: pod.namespace,
			Status: pod.status, Health: podHealthName(pod.health), Ready: pod.ready, Labels: pod.labels,
			NodeName: pod.node, OwnerKind: ownerKind, HostNetwork: pod.hostNetwork,
			InstanceLabel: pod.labels["app.kubernetes.io/instance"],
		})

		// ownerReferences → owns edges
		for _, ref := range pod.owners {
			ownerID := rgNodeID(ref.Kind, pod.namespace, ref.Name)
			edges = append(edges, rgEdge{Source: ownerID, Target: podID, Type: RGEdgeOwns})
		}

		// volumes and env references → ConfigMap, Secret, PVC (a PVC is a node only when listed). A ConfigMap or
		// Secret is Missing until the namespace's list has it (buildNetworkConfigGraph marks it Active, and
		// markUnlistedRefs Unknown where it could not be listed); one a pod needs to start is a warning.
		for _, ref := range pod.refs {
			id := rgNodeID(ref.kind, pod.namespace, ref.name)
			if ref.kind != "PersistentVolumeClaim" {
				health := ""
				if !ref.optional {
					health = "warn"
				}
				if n, ok := nodeMap[id]; ok {
					if n.Status == "Missing" && health != "" {
						n.Health = health
						nodeMap[id] = n
					}
				} else {
					addNode(rgNode{ID: id, Kind: ref.kind, Name: ref.name, Namespace: pod.namespace, Status: "Missing", Health: health})
				}
			}
			edges = append(edges, rgEdge{Source: podID, Target: id, Type: RGEdgeMounts})
		}
	}

	return edges
}
