// resource_graph_response.go — resource-graph 의 최종 응답 (dedupe + map 변환) 빌더.
//
// resource_graph.go 의 GetResourceGraph 내부에서 분리. (1) edge 중복 제거,
// (2) nodeMap / uniqueEdges 를 map[string]interface{} 로 JSON-friendly 변환.

package k8s

import "github.com/junginho0901/kubeast/services/pkg/gitops"

// buildResourceGraphResponse converts the accumulated nodeMap + edges into the
// final response payload. Edges are deduplicated by (source, target, type)
// triple; node fields are emitted only when non-empty to keep the JSON compact.
func buildResourceGraphResponse(nodeMap map[string]rgNode, edges []rgEdge) map[string]interface{} {
	uniqueEdges := dedupeEdges(edges)

	// ========== BUILD RESPONSE ==========
	nodeList := make([]map[string]interface{}, 0, len(nodeMap))
	for _, key := range sortedKeys(nodeMap) {
		n := nodeMap[key]
		node := map[string]interface{}{
			"id":        n.ID,
			"kind":      n.Kind,
			"name":      n.Name,
			"namespace": n.Namespace,
			"status":    n.Status,
		}
		if n.Health != "" {
			node["health"] = n.Health
		}
		if n.Ready != "" {
			node["ready"] = n.Ready
		}
		if len(n.Labels) > 0 {
			node["labels"] = n.Labels
		}
		if n.NodeName != "" {
			node["nodeName"] = n.NodeName
		}
		if n.OwnerKind != "" {
			node["ownerKind"] = n.OwnerKind
		}
		if n.InstanceLabel != "" {
			node["instanceLabel"] = n.InstanceLabel
		}
		if n.HostNetwork {
			node["hostNetwork"] = true
		}
		if n.GroupKey != "" {
			node["groupKey"] = n.GroupKey
		}
		if n.GroupNotRead {
			node["groupNotRead"] = true
		}
		if n.Group {
			node["group"] = true
			node["count"] = n.Count
			node["members"] = n.Members
			node["restarted"] = n.Restarted
			if n.OwnerName != "" {
				node["ownerName"] = n.OwnerName
			}
		}
		nodeList = append(nodeList, node)
	}

	edgeList := make([]map[string]interface{}, 0, len(uniqueEdges))
	for _, e := range uniqueEdges {
		edge := map[string]interface{}{
			"source": e.Source,
			"target": e.Target,
			"type":   e.Type,
		}
		if e.Count > 0 {
			edge["count"] = e.Count
		}
		edgeList = append(edgeList, edge)
	}

	return map[string]interface{}{
		"nodes": nodeList,
		"edges": edgeList,
	}
}

// dedupeEdges keeps the first edge of each source, target and type.
func dedupeEdges(edges []rgEdge) []rgEdge {
	edgeSet := make(map[string]bool)
	uniqueEdges := make([]rgEdge, 0, len(edges))
	for _, e := range edges {
		key := e.Source + "|" + e.Target + "|" + e.Type
		if !edgeSet[key] {
			edgeSet[key] = true
			uniqueEdges = append(uniqueEdges, e)
		}
	}
	return uniqueEdges
}

// graphGroupNames says once what each application's key stands for, from the boxes of the answer only. Where the
// boxes of a key were named by different marks, the earliest one is told.
func graphGroupNames(nodeMap map[string]rgNode) map[string]interface{} {
	apps := map[string]*gitops.App{}
	for _, id := range sortedKeys(nodeMap) {
		if a := nodeMap[id].app; a != nil {
			apps[a.Key] = earlierApp(apps[a.Key], a)
		}
	}
	out := map[string]interface{}{}
	for key, a := range apps {
		name := map[string]interface{}{"name": a.Name, "source": a.Source}
		if a.Namespace != "" {
			name["namespace"] = a.Namespace
		}
		if a.Installation != "" {
			name["installation"] = a.Installation
		}
		out[key] = name
	}
	return out
}
