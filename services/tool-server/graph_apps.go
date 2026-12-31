// Applications in resource_graph's answer (group_by app): one summary per application, and on each object the name of
// its application in place of k8s-service's keys.
package main

import (
	"cmp"
	"fmt"
	"slices"
)

// graphAppsCap is how many applications the summary holds.
const graphAppsCap = 50

type graphApp struct {
	Name       string         `json:"name"`
	Source     string         `json:"source"`
	Namespace  string         `json:"namespace,omitempty"`
	Counts     map[string]int `json:"counts_by_kind"`
	NotHealthy int            `json:"not_healthy"`

	key, installation string
	objects           int
}

// summarizeApps works from the objects left in the reply alone: it is called after what a grant may not see is taken
// out, and group_names, which was made before that, does not go on. So neither the summary nor a name's suffix tells of
// an application none of whose objects the caller gets.
func summarizeApps(reply map[string]interface{}) {
	names, _ := reply["group_names"].(map[string]interface{})
	delete(reply, "group_names")
	nodes, _ := reply["nodes"].([]interface{})
	apps := map[string]*graphApp{}
	none, notRead := 0, 0
	for _, n := range nodes {
		m, _ := n.(map[string]interface{})
		if m == nil {
			continue
		}
		objects := 1
		if c, ok := m["count"].(float64); ok && m["group"] == true {
			objects = int(c)
		}
		key, _ := m["groupKey"].(string)
		if key == "" {
			if m["groupNotRead"] == true {
				notRead += objects
			} else {
				none += objects
			}
			continue
		}
		a := apps[key]
		if a == nil {
			named, _ := names[key].(map[string]interface{})
			field := func(k string) string {
				s, _ := named[k].(string)
				return s
			}
			a = &graphApp{Name: field("name"), Source: field("source"), Namespace: field("namespace"), Counts: map[string]int{}, key: key, installation: field("installation")}
			apps[key] = a
		}
		a.objects += objects
		a.Counts[fmt.Sprint(m["kind"])] += objects
		if h := m["health"]; h == "warn" || h == "error" {
			a.NotHealthy += objects
		}
	}

	// the applications sharing a name say which they are, as the page's boxes do
	times := map[string]int{}
	for _, a := range apps {
		times[a.Name]++
	}
	for _, a := range apps {
		if times[a.Name] < 2 {
			continue
		}
		which := cmp.Or(a.Namespace, "cluster-scoped")
		if a.Source == "argocd" {
			which = cmp.Or(a.installation, "Argo CD")
		}
		a.Name = a.Name + " (" + which + ")"
	}

	for _, n := range nodes {
		m, _ := n.(map[string]interface{})
		if m == nil {
			continue
		}
		key, _ := m["groupKey"].(string)
		unread := m["groupNotRead"] == true
		delete(m, "groupKey")
		delete(m, "groupNotRead")
		if a := apps[key]; a != nil {
			m["application"] = a.Name
		} else if unread {
			m["application_unknown"] = true
		}
	}

	ordered := make([]*graphApp, 0, len(apps))
	for _, a := range apps {
		ordered = append(ordered, a)
	}
	slices.SortFunc(ordered, func(a, b *graphApp) int {
		return cmp.Or(cmp.Compare(b.NotHealthy, a.NotHealthy), cmp.Compare(b.objects, a.objects), cmp.Compare(a.Name, b.Name), cmp.Compare(a.key, b.key))
	})
	list := make([]interface{}, len(ordered))
	for i, a := range ordered {
		list[i] = a
	}
	// not capList: its "truncated" says that boxes were left out
	reply["applications_total"] = len(list)
	reply["applications"] = list[:min(len(list), graphAppsCap)]
	reply["no_application"] = none
	reply["application_not_read"] = notRead
}
