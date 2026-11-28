// Package wiring tells, from a Service's ports and the pods its selector matches, whether its traffic goes to the pods
// of more than one app and whether some of them do not expose the port it sends to: what the issue check (k8s-service)
// and k8s_check_service_connectivity (tool-server) say with ai.causeDiscovery. It reads plain values, no API object, so
// both can use it, and it reads nothing itself.
//
// Two pods are of one app when they are linked: made by the same workload, carrying the same app.kubernetes.io/instance
// or app.kubernetes.io/name, or running the same program (their first container's image without its tag or digest, with
// the same command and arguments). So the stable and canary Deployments of one app, or its blue and green ones, which run
// one image at two tags, are one app, as are two Helm releases of one chart that keep one name. app.kubernetes.io/part-of
// names a whole of several programs and the bare app label is often one too, so neither links two workloads.
package wiring

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// The labels that name an app, in the order an app is named by.
const (
	LabelInstance = "app.kubernetes.io/instance"
	LabelName     = "app.kubernetes.io/name"
)

// MaxNamed is how many pod names a gap lists.
const MaxNamed = 5

// ContainerPort is a port a container of the pod declares.
type ContainerPort struct {
	Name string
	Port int32
}

// ServicePort is a port of the Service and the pod port it sends to: TargetName for a named target port, else
// TargetNumber (the port itself when the Service gives none).
type ServicePort struct {
	Name         string
	Port         int32
	TargetName   string
	TargetNumber int32
}

// Target is the pod port as the Service names it.
func (p ServicePort) Target() string {
	if p.TargetName != "" {
		return p.TargetName
	}
	return strconv.Itoa(int(p.TargetNumber))
}

// Pod is what the checks read of a pod the selector matches.
type Pod struct {
	Name string
	// Instance and AppName are its app.kubernetes.io/instance and app.kubernetes.io/name labels ("" without).
	Instance, AppName string
	// Workload is "Kind/name" of what made it (a ReplicaSet's Deployment by the pod template hash), "" for none.
	Workload string
	Ready    bool
	Ports    []ContainerPort
	// Program is its first container's image without the tag or digest, then its command and arguments.
	Program string
}

// ProgramOf is a Pod's Program from its first container's image, command and arguments.
func ProgramOf(image string, command, args []string) string {
	if image == "" {
		return ""
	}
	if i := strings.Index(image, "@"); i >= 0 {
		image = image[:i]
	}
	if i := strings.LastIndex(image, ":"); i > strings.LastIndex(image, "/") {
		image = image[:i]
	}
	return image + "\x00" + strings.Join(command, "\x00") + "\x00\x00" + strings.Join(args, "\x00")
}

// App is the pods of one app among those a Service selects.
type App struct {
	// Name is how the app is called: its pods' app.kubernetes.io/name or instance, else its first workload, else a pod.
	Name      string   `json:"app"`
	Workloads []string `json:"workloads,omitempty"`
	Pods      int      `json:"pods"`
	Ready     int      `json:"ready"`
}

// PortGap is a Service port that some of the selected pods do not expose: Missing names up to MaxNamed of them.
type PortGap struct {
	Port         ServicePort
	MissingCount int
	Missing      []string
	// Named is a named target port, which a pod without it is left out of the endpoints for; a numbered one is sent to
	// whatever the pod listens on there.
	Named bool
}

// Result is what the checks found among the pods a Service selects.
type Result struct {
	Apps     []App
	PortGaps []PortGap
}

// Mixed: the Service selects the pods of two apps or more.
func (r Result) Mixed() bool { return len(r.Apps) > 1 }

// Selects: every key of selector is among labels with its value (an empty selector selects nothing here: such a
// Service's endpoints are someone else's).
func Selects(selector, labels map[string]string) bool {
	if len(selector) == 0 {
		return false
	}
	for k, v := range selector {
		if got, ok := labels[k]; !ok || got != v {
			return false
		}
	}
	return true
}

// SelectorText is a selector as k=v pairs in key order.
func SelectorText(selector map[string]string) string {
	keys := make([]string, 0, len(selector))
	for k := range selector {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = k + "=" + selector[k]
	}
	return strings.Join(parts, ",")
}

// Check groups the selected pods into apps and finds the ports some of them do not expose.
func Check(pods []Pod, ports []ServicePort) Result {
	return Result{Apps: Apps(pods), PortGaps: Gaps(pods, ports)}
}

// Apps groups pods into apps, the app with the most pods first, then by name.
func Apps(pods []Pod) []App {
	if len(pods) == 0 {
		return nil
	}
	parent := make([]int, len(pods))
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	first := map[string]int{}
	link := func(i int, key string) {
		if j, ok := first[key]; ok {
			parent[find(i)] = find(j)
		} else {
			first[key] = i
		}
	}
	for i, p := range pods {
		if p.Workload != "" {
			link(i, "w\x00"+p.Workload)
		}
		if p.Instance != "" {
			link(i, "i\x00"+p.Instance)
		}
		if p.AppName != "" {
			link(i, "n\x00"+p.AppName)
		}
		if p.Program != "" {
			link(i, "p\x00"+p.Program)
		}
	}
	groups := map[int]*App{}
	names := map[int]map[string]int{}
	var order []int
	for i, p := range pods {
		root := find(i)
		a, ok := groups[root]
		if !ok {
			a = &App{}
			groups[root], names[root] = a, map[string]int{}
			order = append(order, root)
		}
		a.Pods++
		if p.Ready {
			a.Ready++
		}
		if p.Workload != "" && !contains(a.Workloads, p.Workload) {
			a.Workloads = append(a.Workloads, p.Workload)
		}
		switch {
		case p.AppName != "":
			names[root][p.AppName]++
		case p.Instance != "":
			names[root][p.Instance]++
		}
		if a.Name == "" {
			a.Name = "pod " + p.Name
		}
	}
	out := make([]App, 0, len(order))
	for _, root := range order {
		a := groups[root]
		sort.Strings(a.Workloads)
		switch {
		case len(names[root]) > 0:
			a.Name = mostUsed(names[root])
		case len(a.Workloads) > 0:
			a.Name = a.Workloads[0]
		}
		out = append(out, *a)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Pods != out[j].Pods {
			return out[i].Pods > out[j].Pods
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func mostUsed(counts map[string]int) string {
	best, n := "", -1
	for name, c := range counts {
		if c > n || (c == n && name < best) {
			best, n = name, c
		}
	}
	return best
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// Gaps are the ports some selected pods do not expose: a named target port no container of the pod names, or a numbered
// one none of its declared ports is, for a pod that declares any (one that declares none may listen there all the same).
func Gaps(pods []Pod, ports []ServicePort) []PortGap {
	var out []PortGap
	for _, sp := range ports {
		gap := PortGap{Port: sp, Named: sp.TargetName != ""}
		for _, p := range pods {
			if exposes(p, sp) {
				continue
			}
			gap.MissingCount++
			if len(gap.Missing) < MaxNamed {
				gap.Missing = append(gap.Missing, p.Name)
			}
		}
		if gap.MissingCount > 0 {
			out = append(out, gap)
		}
	}
	return out
}

func exposes(p Pod, sp ServicePort) bool {
	if sp.TargetName != "" {
		for _, cp := range p.Ports {
			if cp.Name == sp.TargetName {
				return true
			}
		}
		return false
	}
	if len(p.Ports) == 0 {
		return true
	}
	for _, cp := range p.Ports {
		if cp.Port == sp.TargetNumber {
			return true
		}
	}
	return false
}

// AppsText is the apps as one line: "frontend (Deployment/frontend: 2 pods, 2 ready), search (...)".
func AppsText(apps []App) string {
	parts := make([]string, len(apps))
	for i, a := range apps {
		who := ""
		if len(a.Workloads) > 0 && !(len(a.Workloads) == 1 && a.Workloads[0] == a.Name) {
			who = strings.Join(a.Workloads, ", ") + ": "
		}
		parts[i] = fmt.Sprintf("%s (%s%d pods, %d ready)", a.Name, who, a.Pods, a.Ready)
	}
	return strings.Join(parts, ", ")
}

// MixedMessage is what the issue check says of a Service that selects the pods of several apps.
func MixedMessage(selector map[string]string, apps []App) string {
	return fmt.Sprintf("its selector %s matches the pods of %d apps: %s. Requests to it go to all of them; "+
		"a canary or blue-green of one app runs the same image and is not counted apart", SelectorText(selector), len(apps), AppsText(apps))
}

// GapMessage is what the issue check says of a port some selected pods do not expose, of total selected pods.
func GapMessage(g PortGap, total int) string {
	port := fmt.Sprintf("port %d", g.Port.Port)
	if g.Port.Name != "" {
		port += " (" + g.Port.Name + ")"
	}
	names := strings.Join(g.Missing, ", ")
	if g.MissingCount > len(g.Missing) {
		names += fmt.Sprintf(" and %d more", g.MissingCount-len(g.Missing))
	}
	if g.Named {
		return fmt.Sprintf("%s sends to the container port named %s, which %d of the %d pods its selector matches do not declare (%s): "+
			"they are left out of its endpoints for that port", port, g.Port.TargetName, g.MissingCount, total, names)
	}
	return fmt.Sprintf("%s sends to port %d, which %d of the %d pods its selector matches do not declare among the ports they do declare (%s): "+
		"connections to them there may be refused", port, g.Port.TargetNumber, g.MissingCount, total, names)
}

// ChangedMessage is what the issue check says of a Service whose selector differs from the one last applied, with the
// apps each matches.
func ChangedMessage(now, applied map[string]string, appsNow, appsApplied []App) string {
	count := func(apps []App) int {
		n := 0
		for _, a := range apps {
			n += a.Pods
		}
		return n
	}
	was := "no pod"
	if len(appsApplied) > 0 {
		was = fmt.Sprintf("%d pods of %s", count(appsApplied), appNames(appsApplied))
	}
	is := "no pod"
	if len(appsNow) > 0 {
		is = fmt.Sprintf("%d pods of %s", count(appsNow), appNames(appsNow))
	}
	return fmt.Sprintf("its selector %s differs from the one last applied with kubectl (%s): it matches %s now, the applied one %s",
		SelectorText(now), SelectorText(applied), is, was)
}

func appNames(apps []App) string {
	names := make([]string, len(apps))
	for i, a := range apps {
		names[i] = a.Name
	}
	return strings.Join(names, ", ")
}
