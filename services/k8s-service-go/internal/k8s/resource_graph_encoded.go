package k8s

// The answer of buildResourceGraphResponse as structs, for the path that only encodes it: a map per box and per line
// was the largest thing held while a large graph was encoded. The fields stand in the order of their JSON names, which
// is the order encoding a map writes its keys, so the bytes are the same.
type rgAnswer struct {
	Edges          []rgAnswerEdge `json:"edges"`
	ForbiddenKinds []string       `json:"forbidden_kinds,omitempty"`
	GroupNames     any            `json:"group_names,omitempty"`
	Nodes          []rgAnswerNode `json:"nodes"`
}

type rgAnswerEdge struct {
	Count  int    `json:"count,omitempty"`
	Source string `json:"source"`
	Target string `json:"target"`
	Type   string `json:"type"`
}

// Count, Members and Restarted are pointers: a group says them also when they are zero or empty.
type rgAnswerNode struct {
	Count         *int              `json:"count,omitempty"`
	Group         bool              `json:"group,omitempty"`
	GroupKey      string            `json:"groupKey,omitempty"`
	GroupNotRead  bool              `json:"groupNotRead,omitempty"`
	Health        string            `json:"health,omitempty"`
	HostNetwork   bool              `json:"hostNetwork,omitempty"`
	ID            string            `json:"id"`
	InstanceLabel string            `json:"instanceLabel,omitempty"`
	Kind          string            `json:"kind"`
	Labels        map[string]string `json:"labels,omitempty"`
	Members       *[]string         `json:"members,omitempty"`
	Name          string            `json:"name"`
	Namespace     string            `json:"namespace"`
	NodeName      string            `json:"nodeName,omitempty"`
	OwnerKind     string            `json:"ownerKind,omitempty"`
	OwnerName     string            `json:"ownerName,omitempty"`
	Ready         string            `json:"ready,omitempty"`
	Restarted     *int              `json:"restarted,omitempty"`
	Status        string            `json:"status"`
}

func buildResourceGraphAnswer(nodeMap map[string]rgNode, edges []rgEdge) *rgAnswer {
	uniqueEdges := dedupeEdges(edges)
	nodeList := make([]rgAnswerNode, 0, len(nodeMap))
	for _, key := range sortedKeys(nodeMap) {
		n := nodeMap[key]
		node := rgAnswerNode{ID: n.ID, Kind: n.Kind, Name: n.Name, Namespace: n.Namespace, Status: n.Status,
			Health: n.Health, Ready: n.Ready, Labels: n.Labels, NodeName: n.NodeName, OwnerKind: n.OwnerKind,
			InstanceLabel: n.InstanceLabel, HostNetwork: n.HostNetwork, GroupKey: n.GroupKey, GroupNotRead: n.GroupNotRead}
		if n.Group {
			g := n // only a group's box is copied to the heap for the pointers
			node.Group, node.Count, node.Members, node.Restarted, node.OwnerName = true, &g.Count, &g.Members, &g.Restarted, g.OwnerName
		}
		nodeList = append(nodeList, node)
	}
	edgeList := make([]rgAnswerEdge, 0, len(uniqueEdges))
	for _, e := range uniqueEdges {
		edgeList = append(edgeList, rgAnswerEdge{Source: e.Source, Target: e.Target, Type: e.Type, Count: max(e.Count, 0)})
	}
	return &rgAnswer{Nodes: nodeList, Edges: edgeList}
}
