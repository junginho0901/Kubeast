// A Service's path to its pods in k8s_check_service_connectivity's answer, with AI_CAUSE_DISCOVERY (chart
// ai.causeDiscovery, on in the chart, off without the env): the pods its selector matches, read once with kubectl as the caller, grouped by app
// (services/pkg/wiring) with how many are ready, the ports some of them do not declare, and each hop from the Service to
// its endpoints with the first one that is broken (broken_at). Static only: nothing is sent to the pods. Off, nothing more
// is read and the answer is as it was.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/wiring"
)

// The hops of a Service's path, in order.
const (
	hopSelector   = "selector"
	hopOneApp     = "one_app"
	hopReadyPods  = "ready_pods"
	hopTargetPort = "target_port"
	hopEndpoints  = "endpoints"
)

// servicePathNote says what the path is.
const servicePathNote = "path: the Service's way to its pods as read from the Service, the pods its selector matches and its EndpointSlices; nothing was sent to the pods. " +
	"hops go in order (selector matches pods, they are one app, some are ready, they declare the target port, the EndpointSlices have ready endpoints) and broken_at is " +
	"the first that is not ok. Pods of several apps mean requests go to all of them: a canary or blue-green of one app runs the same image and is one app."

// pathPorts are the Service's ports as services/pkg/wiring reads them, only requested's where it names one.
func pathPorts(svcJSON string, requested string) (map[string]string, []wiring.ServicePort, bool) {
	var raw struct {
		Spec struct {
			Selector map[string]string `json:"selector"`
			Type     string            `json:"type"`
			Ports    []struct {
				Name       string          `json:"name"`
				Port       int32           `json:"port"`
				TargetPort json.RawMessage `json:"targetPort"`
			} `json:"ports"`
		} `json:"spec"`
	}
	if json.Unmarshal([]byte(svcJSON), &raw) != nil {
		return nil, nil, false
	}
	var ports []wiring.ServicePort
	for _, p := range raw.Spec.Ports {
		if requested != "" && requested != p.Name && requested != strconv.Itoa(int(p.Port)) {
			continue
		}
		sp := wiring.ServicePort{Name: p.Name, Port: p.Port, TargetNumber: p.Port}
		var name string
		var number int32
		switch {
		case json.Unmarshal(p.TargetPort, &name) == nil && name != "":
			sp.TargetName, sp.TargetNumber = name, 0
		case json.Unmarshal(p.TargetPort, &number) == nil && number != 0:
			sp.TargetNumber = number
		}
		ports = append(ports, sp)
	}
	return raw.Spec.Selector, ports, raw.Spec.Type != "ExternalName"
}

// pathPods reads kubectl's JSON of pods as services/pkg/wiring reads a pod, leaving out the pods that ended.
func pathPods(text string) ([]wiring.Pod, error) {
	var list struct {
		Items []struct {
			Metadata struct {
				Name              string            `json:"name"`
				Labels            map[string]string `json:"labels"`
				DeletionTimestamp *string           `json:"deletionTimestamp"`
				OwnerReferences   []struct {
					Kind       string `json:"kind"`
					Name       string `json:"name"`
					Controller *bool  `json:"controller"`
				} `json:"ownerReferences"`
			} `json:"metadata"`
			Spec struct {
				Containers     []pathContainer `json:"containers"`
				InitContainers []pathContainer `json:"initContainers"`
			} `json:"spec"`
			Status struct {
				Phase      string `json:"phase"`
				Conditions []struct {
					Type   string `json:"type"`
					Status string `json:"status"`
				} `json:"conditions"`
			} `json:"status"`
		} `json:"items"`
	}
	if strings.TrimSpace(text) == "" {
		return nil, nil
	}
	if err := json.Unmarshal([]byte(text), &list); err != nil {
		return nil, fmt.Errorf("the pods could not be read: %w", err)
	}
	var out []wiring.Pod
	for _, p := range list.Items {
		if p.Status.Phase == "Succeeded" || p.Status.Phase == "Failed" {
			continue
		}
		wp := wiring.Pod{Name: p.Metadata.Name, Instance: p.Metadata.Labels[wiring.LabelInstance], AppName: p.Metadata.Labels[wiring.LabelName]}
		for _, o := range p.Metadata.OwnerReferences {
			if o.Controller == nil || !*o.Controller {
				continue
			}
			name := o.Name
			if hash := p.Metadata.Labels["pod-template-hash"]; o.Kind == "ReplicaSet" && hash != "" && strings.HasSuffix(name, "-"+hash) {
				wp.Workload = "Deployment/" + strings.TrimSuffix(name, "-"+hash)
			} else {
				wp.Workload = o.Kind + "/" + name
			}
		}
		if p.Metadata.DeletionTimestamp == nil {
			for _, c := range p.Status.Conditions {
				if c.Type == "Ready" {
					wp.Ready = c.Status == "True"
				}
			}
		}
		for _, c := range p.Spec.Containers {
			wp.Ports = append(wp.Ports, c.ports()...)
		}
		for _, c := range p.Spec.InitContainers {
			if c.RestartPolicy == "Always" {
				wp.Ports = append(wp.Ports, c.ports()...)
			}
		}
		if len(p.Spec.Containers) > 0 {
			c := p.Spec.Containers[0]
			wp.Program = wiring.ProgramOf(c.Image, c.Command, c.Args)
		}
		out = append(out, wp)
	}
	return out, nil
}

type pathContainer struct {
	Image         string   `json:"image"`
	Command       []string `json:"command"`
	Args          []string `json:"args"`
	RestartPolicy string   `json:"restartPolicy"`
	Ports         []struct {
		Name          string `json:"name"`
		ContainerPort int32  `json:"containerPort"`
	} `json:"ports"`
}

func (c pathContainer) ports() []wiring.ContainerPort {
	out := make([]wiring.ContainerPort, 0, len(c.Ports))
	for _, p := range c.Ports {
		out = append(out, wiring.ContainerPort{Name: p.Name, Port: p.ContainerPort})
	}
	return out
}

// pathHop is one hop of the path: whether it holds, and what was read.
type pathHop struct {
	Hop    string `json:"hop"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail"`
}

// pathPort is a port some selected pods do not declare.
type pathPort struct {
	Port        int32    `json:"port"`
	Target      string   `json:"target"`
	PodsWithout int      `json:"pods_without"`
	Without     []string `json:"without,omitempty"`
}

// servicePath reads the selected pods and writes the path; ready is the EndpointSlices' ready count, endpointsRead
// whether they could be read.
func servicePath(ctx context.Context, headers http.Header, namespace, svcJSON, requestedPort string, ready int, endpointsRead bool) map[string]interface{} {
	selector, ports, selects := pathPorts(svcJSON, requestedPort)
	path := map[string]interface{}{"note": servicePathNote}
	if !selects || len(selector) == 0 {
		path["selector"] = ""
		path["hops"] = []pathHop{{Hop: hopSelector, OK: true, Detail: "the Service has no selector (or is an ExternalName): its endpoints are set by hand or elsewhere, so no pod is read"}}
		path["broken_at"] = ""
		return path
	}
	path["selector"] = wiring.SelectorText(selector)
	text, err := runKubectl(ctx, headers, "get", "pods", "-n", namespace, "-l", wiring.SelectorText(selector), "-o", "json")
	var pods []wiring.Pod
	if err == nil {
		pods, err = pathPods(text)
	}
	if err != nil {
		path["not_read"] = "the pods its selector matches could not be read: " + strings.TrimPrefix(err.Error(), "kubectl failed: ")
		return path
	}
	res := wiring.Check(pods, ports)
	readyPods := 0
	for _, a := range res.Apps {
		readyPods += a.Ready
	}
	path["selected"] = map[string]int{"pods": len(pods), "ready": readyPods}
	path["apps"] = res.Apps
	var gaps []pathPort
	blocked := false
	for _, g := range res.PortGaps {
		gaps = append(gaps, pathPort{Port: g.Port.Port, Target: g.Port.Target(), PodsWithout: g.MissingCount, Without: g.Missing})
		if g.MissingCount == len(pods) {
			blocked = true
		}
	}
	if gaps != nil {
		path["ports_not_declared"] = gaps
	}
	hops := []pathHop{
		{Hop: hopSelector, OK: len(pods) > 0, Detail: fmt.Sprintf("%s matches %d pods", wiring.SelectorText(selector), len(pods))},
		{Hop: hopOneApp, OK: len(res.Apps) <= 1, Detail: fmt.Sprintf("%d apps: %s", len(res.Apps), wiring.AppsText(res.Apps))},
		{Hop: hopReadyPods, OK: readyPods > 0, Detail: fmt.Sprintf("%d of %d pods ready", readyPods, len(pods))},
		{Hop: hopTargetPort, OK: !blocked, Detail: targetPortDetail(gaps, len(pods))},
	}
	switch {
	case endpointsRead:
		hops = append(hops, pathHop{Hop: hopEndpoints, OK: ready > 0, Detail: fmt.Sprintf("%d ready endpoints in its EndpointSlices", ready)})
	default:
		hops = append(hops, pathHop{Hop: hopEndpoints, OK: true, Detail: "its EndpointSlices could not be read: not judged"})
	}
	path["hops"] = hops
	path["broken_at"] = ""
	for _, h := range hops {
		if !h.OK {
			path["broken_at"] = h.Hop
			break
		}
	}
	return path
}

func targetPortDetail(gaps []pathPort, pods int) string {
	if len(gaps) == 0 {
		return "every selected pod declares the ports it sends to, or declares none"
	}
	parts := make([]string, len(gaps))
	for i, g := range gaps {
		parts[i] = fmt.Sprintf("port %d → %s: %d of %d pods do not declare it", g.Port, g.Target, g.PodsWithout, pods)
	}
	return strings.Join(parts, "; ")
}
