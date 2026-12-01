package k8s

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"

	"github.com/junginho0901/kubeast/services/pkg/wiring"
)

// What the issue check adds for the AI's answer shape (IssuesOptions.Shape, which tool-server asks with ai.causeMode on
// a call that says how much of a result the model reads), out of the lists it reads anyway, nothing more read:
//
//   - each pod row names the workload that made its pod (Owner), so the rows of one workload can be told together;
//   - with the Services' wiring (ServiceWiring), each TargetPortNotExposed row says what else supports it (Support): the
//     Service has no ready endpoint there, a probe of a pod it selects fails on that port, or a Warning event is about the
//     Service or names it with a connection failure. A pod may listen on a port it does not declare, so a row nothing
//     supports is info, and its message says so;
//   - with the wiring too, a Service whose selector matches no ready pod is a NoReadyEndpoints row, as the endpoint check
//     (issues_endpoints.go) gives it, when that check did not;
//   - Shape.Created gives each namespace of the rows the oldest creation of its pods and its Deployments, StatefulSets
//     and DaemonSets read, so a namespace whose every one was made minutes ago can be told apart.

// shapeProbesKept is how many probe failures of a pod are kept; shapeFailuresKept how many Warning events naming a host
// with a connection failure.
const (
	shapeProbesKept   = 3
	shapeFailuresKept = 200
	shapeSupportMax   = 3
	shapeQuoteChars   = 160
)

// IssuesShape asks for those facts and holds what is not on a row.
type IssuesShape struct {
	// Created: namespace → the oldest creation (RFC3339) of its pods and workloads read, for the namespaces of the rows.
	Created map[string]string

	mu       sync.Mutex
	oldest   map[string]time.Time
	owners   map[string]string   // pod issue ID → the issue ID of the workload that made it, for the pods made by one
	probes   map[string][]string // pod issue ID → the messages of its probe failures
	failures []nsMessage         // Warning events whose message tells of a connection failure
}

type nsMessage struct{ namespace, text string }

// connectionFailure: the words of a failed connection in an event's message.
var connectionFailure = regexp.MustCompile(`(?i)connection refused|connection reset|i/o timeout|timed out|timeout|no route to host|host unreachable|network is unreachable|EOF|\b50[234]\b`)

func (sh *IssuesShape) pod(p *corev1.Pod) {
	if sh == nil {
		return
	}
	if owner := workloadIssueID(p); owner != "" {
		sh.mu.Lock()
		if sh.owners == nil {
			sh.owners = map[string]string{}
		}
		sh.owners[issueID("Pod", p.Namespace, p.Name)] = owner
		sh.mu.Unlock()
	}
	if !p.CreationTimestamp.IsZero() {
		sh.created(p.Namespace, p.CreationTimestamp.Time)
	}
}

func (sh *IssuesShape) created(namespace string, at time.Time) {
	sh.mu.Lock()
	defer sh.mu.Unlock()
	if sh.oldest == nil {
		sh.oldest = map[string]time.Time{}
	}
	if was, ok := sh.oldest[namespace]; !ok || at.Before(was) {
		sh.oldest[namespace] = at
	}
}

// workloads reads the creation of the workloads' rows.
func (sh *IssuesShape) workloads(lists ...[]map[string]interface{}) {
	if sh == nil {
		return
	}
	for _, rows := range lists {
		for _, w := range rows {
			if at, err := time.Parse(time.RFC3339, mapStr(w, "created_at")); err == nil {
				sh.created(mapStr(w, "namespace"), at)
			}
		}
	}
}

// event keeps what the port judgement reads of every Warning event of the window: a pod's probe failures, and the
// messages that tell of a connection failure.
func (sh *IssuesShape) event(e *corev1.Event) {
	if sh == nil {
		return
	}
	sh.mu.Lock()
	defer sh.mu.Unlock()
	if e.InvolvedObject.Kind == "Pod" && e.Reason == "Unhealthy" {
		if sh.probes == nil {
			sh.probes = map[string][]string{}
		}
		id := issueID("Pod", e.InvolvedObject.Namespace, e.InvolvedObject.Name)
		if kept := sh.probes[id]; len(kept) < shapeProbesKept && !containsString(kept, e.Message) {
			sh.probes[id] = append(kept, e.Message)
		}
	}
	if len(sh.failures) < shapeFailuresKept && connectionFailure.MatchString(e.Message) {
		sh.failures = append(sh.failures, nsMessage{namespace: e.Namespace, text: e.Message})
	}
}

// finish sets Owner on the pod rows and Created for the namespaces of the rows.
func (sh *IssuesShape) finish(issues []Issue) {
	if sh == nil {
		return
	}
	sh.mu.Lock()
	defer sh.mu.Unlock()
	sh.Created = map[string]string{}
	for i := range issues {
		is := &issues[i]
		if is.Kind == "Pod" {
			is.Owner = sh.owners[is.ID]
		}
		if at, ok := sh.oldest[is.Namespace]; ok && is.Namespace != "" {
			sh.Created[is.Namespace] = at.UTC().Format(time.RFC3339)
		}
	}
}

// judgePorts gives each TargetPortNotExposed row of the wiring what supports it, else makes it info and says so, and adds
// a NoReadyEndpoints row for each Service of the wiring with no ready pod that has none (the namespaces in unread were not
// judged). events are the newest Warning event of each object.
func (sh *IssuesShape) judgePorts(issues []Issue, w *wiringCheck, events []map[string]interface{}, unread []string) []Issue {
	if sh == nil || w == nil {
		return issues
	}
	onObject := map[string]string{}
	for _, e := range events {
		obj := mapMap(e, "involved_object")
		if mapStr(obj, "kind") == "Service" {
			onObject[issueID("Service", mapStr(obj, "namespace"), mapStr(obj, "name"))] = mapStr(e, "reason") + ": " + mapStr(e, "message")
		}
	}
	noEndpoint := map[string]bool{}
	for _, is := range issues {
		if is.Kind == "Service" && is.Reason == "NoReadyEndpoints" {
			noEndpoint[is.ID] = true
		}
	}
	services := map[string]*wiredService{}
	for ns, list := range w.byNamespace {
		if containsString(unread, ns) {
			continue
		}
		for _, svc := range list {
			id := issueID("Service", svc.namespace, svc.name)
			services[id] = svc
			if !noEndpoint[id] && readyPods(svc, nil) == 0 {
				noEndpoint[id] = true
				issues = append(issues, Issue{ID: id, Kind: "Service", Namespace: svc.namespace, Name: svc.name, Severity: severityWarning,
					Reason: "NoReadyEndpoints", Message: noEndpointMessage(len(svc.pods) + svc.more)})
			}
		}
	}
	sh.mu.Lock()
	defer sh.mu.Unlock()
	for i := range issues {
		is := &issues[i]
		if is.Kind != "Service" || is.Reason != ReasonTargetPortNotExposed {
			continue
		}
		id := issueID("Service", is.Namespace, is.Name)
		svc := services[id]
		if svc == nil {
			continue
		}
		var support []string
		add := func(s string) {
			if len(support) < shapeSupportMax && !containsString(support, s) {
				support = append(support, s)
			}
		}
		port := gapPort(svc, is.ID)
		if noEndpoint[id] {
			add(fmt.Sprintf("no ready endpoint: none of the %d pods its selector matches is ready", len(svc.pods)+svc.more))
		} else if port.TargetName != "" && readyPods(svc, &port) == 0 {
			add(fmt.Sprintf("no ready endpoint for port %d: none of its ready pods declares the port named %s", port.Port, port.TargetName))
		}
		if port.TargetNumber != 0 {
			for _, p := range svc.pods {
				for _, m := range sh.probes[issueID("Pod", svc.namespace, p.Name)] {
					if namesPort(m, port.TargetNumber) {
						add(fmt.Sprintf("a probe fails on port %d: pod %s: %s", port.TargetNumber, p.Name, quote(m)))
					}
				}
			}
		}
		if m, ok := onObject[id]; ok {
			add("a Warning event about the Service: " + quote(m))
		}
		for _, f := range sh.failures {
			if namesHost(f.text, svc.name, svc.namespace, f.namespace) {
				add("a Warning event names it with a connection failure: " + quote(f.text))
			}
		}
		if len(support) > 0 {
			is.Support = support
			continue
		}
		is.Severity = severityInfo
		is.Message += "; nothing else read supports it: its pods are ready endpoints, no probe failure names the port and no Warning event is about the Service or names it with a connection failure — a pod may listen on a port it does not declare"
	}
	return issues
}

func noEndpointMessage(pods int) string {
	if pods == 0 {
		return "its selector matches no pod, so requests to it find no endpoint"
	}
	return fmt.Sprintf("%d pods match its selector and none is ready, so requests to it find no ready endpoint", pods)
}

// readyPods counts the Service's ready endpoints among the pods read (every pod of one that publishes not-ready
// addresses), of those declaring port's name when it is named.
func readyPods(svc *wiredService, port *wiring.ServicePort) int {
	n := 0
	for _, p := range svc.pods {
		if !p.Ready && !svc.notReadyToo {
			continue
		}
		if port != nil && port.TargetName != "" && !declares(p, port.TargetName) {
			continue
		}
		n++
	}
	return n
}

func declares(p wiring.Pod, name string) bool {
	for _, cp := range p.Ports {
		if cp.Name == name {
			return true
		}
	}
	return false
}

// gapPort is the Service port of a TargetPortNotExposed row (its ID ends with the port).
func gapPort(svc *wiredService, id string) wiring.ServicePort {
	n, err := strconv.Atoi(id[strings.LastIndex(id, "/")+1:])
	if err != nil {
		return wiring.ServicePort{}
	}
	for _, p := range svc.ports {
		if int(p.Port) == n {
			return p
		}
	}
	return wiring.ServicePort{}
}

// namesPort: the message holds the port as ":<port>" or "port <port>", not as part of a longer number.
func namesPort(message string, port int32) bool {
	p := strconv.Itoa(int(port))
	for _, prefix := range []string{":", "port "} {
		for rest := message; ; {
			i := strings.Index(rest, prefix+p)
			if i < 0 {
				break
			}
			end := i + len(prefix) + len(p)
			if end == len(rest) || rest[end] < '0' || rest[end] > '9' {
				return true
			}
			rest = rest[end:]
		}
	}
	return false
}

// namesHost: the message names the Service as a host — "<name>.<namespace>" anywhere, or "<name>:" / "//<name>" from an
// event of its own namespace.
func namesHost(message, name, namespace, eventNamespace string) bool {
	if strings.Contains(message, name+"."+namespace) {
		return true
	}
	if eventNamespace != namespace {
		return false
	}
	for _, form := range []string{"//" + name + ":", "//" + name + "/", " " + name + ":", "\"" + name + ":"} {
		if strings.Contains(message, form) {
			return true
		}
	}
	return false
}

func quote(s string) string {
	if r := []rune(s); len(r) > shapeQuoteChars {
		return string(r[:shapeQuoteChars]) + "…"
	}
	return s
}
