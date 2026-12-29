// Log lines of one shape, with AI_CAUSE_DISCOVERY (chart ai.causeDiscovery, off by default): the log answers of logsearch
// and logs_query say ahead of their lines which lines have the same shape (numbers, IDs and addresses masked), how many,
// the first and last time, the pods, how many seconds after its container started the first came and whether it still
// comes. One that came within a minute of its container's start and not after its first two minutes, and not near the
// window's end, is marked at_start_only: a container's start-up. The container starts come from one kubectl read per
// namespace of at most logShapePods pods. Off, nothing is read and the answers are as they were.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	// logShapesMax is how many shapes an answer lists, the most lines first.
	logShapesMax = 8
	// logShapePods is how many pods' container starts are read.
	logShapePods = 3
	// logShapeChars is how long a shape is kept.
	logShapeChars = 200
	// logShapeStill: a shape with a line in this last part of the window still comes.
	logShapeStill = 5 * time.Minute
	// logAtStartWithin and logAtStartEnded: a shape that began within the first of its container's start and ended within
	// the second is its start-up.
	logAtStartWithin = time.Minute
	logAtStartEnded  = 2 * time.Minute
)

// shapeMasks are what a line's shape leaves out, in order: UUIDs, IP addresses (with a port), hex runs of 8 or more and
// numbers.
var shapeMasks = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`),
	regexp.MustCompile(`\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b`),
	regexp.MustCompile(`(?i)\b(?:0x)?[0-9a-f]*\d[0-9a-f]*[a-f][0-9a-f]*\b|\b(?:0x)?[0-9a-f]*[a-f][0-9a-f]*\d[0-9a-f]*\b`),
	regexp.MustCompile(`\d+`),
}

var spaces = regexp.MustCompile(`\s+`)

// lineShape is a line with what varies between lines of one kind as <_>.
func lineShape(line string) string {
	out := shapeWhole(line)
	if len([]rune(out)) > logShapeChars {
		out = shapeWhole(maskedHead(line, maskedHeadBytes, nil))
	}
	if r := []rune(out); len(r) > logShapeChars {
		out = string(r[:logShapeChars]) + "…"
	}
	return out
}

func shapeWhole(line string) string {
	out := line
	for i, re := range shapeMasks {
		if i == 2 {
			out = re.ReplaceAllStringFunc(out, func(s string) string {
				if len(strings.TrimPrefix(strings.ToLower(s), "0x")) < 8 {
					return s
				}
				return "<_>"
			})
			continue
		}
		out = re.ReplaceAllString(out, "<_>")
	}
	return strings.TrimSpace(spaces.ReplaceAllString(out, " "))
}

// logShape is the lines of one shape.
type logShape struct {
	Shape             string   `json:"shape"`
	Count             int      `json:"count"`
	First             string   `json:"first"`
	Last              string   `json:"last"`
	Pods              []string `json:"pods,omitempty"`
	AfterStartSeconds *int64   `json:"after_start_seconds,omitempty"`
	Still             string   `json:"still"`
	AtStartOnly       bool     `json:"at_start_only,omitempty"`

	first, last               time.Time
	namespace, pod, container string // of the first line
}

// shapesOf groups lines (logsearch's and logs_query's: ts, namespace, pod, container, line) by shape, the most lines
// first, then the earliest; the number of shapes in all comes beside the first logShapesMax.
func shapesOf(lines []interface{}, end time.Time) ([]*logShape, int) {
	byShape := map[string]*logShape{}
	var order []*logShape
	for _, l := range lines {
		row, _ := l.(map[string]interface{})
		text, _ := row["line"].(string)
		ts, _ := row["ts"].(string)
		at, err := time.Parse(time.RFC3339Nano, ts)
		if text == "" || err != nil {
			continue
		}
		shape := lineShape(text)
		s, ok := byShape[shape]
		if !ok {
			s = &logShape{Shape: shape}
			byShape[shape] = s
			order = append(order, s)
		}
		s.Count++
		pod, _ := row["pod"].(string)
		if s.first.IsZero() || at.Before(s.first) {
			s.first = at
			s.namespace, _ = row["namespace"].(string)
			s.pod = pod
			s.container, _ = row["container"].(string)
		}
		if at.After(s.last) {
			s.last = at
		}
		if pod != "" && len(s.Pods) < 3 && !containsString(s.Pods, pod) {
			s.Pods = append(s.Pods, pod)
		}
	}
	sort.SliceStable(order, func(i, j int) bool {
		if order[i].Count != order[j].Count {
			return order[i].Count > order[j].Count
		}
		return order[i].first.Before(order[j].first)
	})
	total := len(order)
	if len(order) > logShapesMax {
		order = order[:logShapesMax]
	}
	for _, s := range order {
		s.First, s.Last = s.first.UTC().Format(time.RFC3339), s.last.UTC().Format(time.RFC3339)
		s.Still = "no"
		if !s.last.Before(end.Add(-logShapeStill)) {
			s.Still = "yes"
		}
	}
	return order, total
}

func containsString(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// containerRun is one run of a container: when it started and, for the run before the one now, when it ended, and for a
// run that ended the kubelet's reason, exit code and message (the whole-log read says them, pod_log_exit.go).
type containerRun struct {
	started, finished time.Time
	ended             *runEnd
}

// podContainerStatus is what containerRuns reads of one container's status.
type podContainerStatus struct {
	Name  string `json:"name"`
	State struct {
		Running *struct {
			StartedAt time.Time `json:"startedAt"`
		} `json:"running"`
		Terminated *terminatedState `json:"terminated"`
	} `json:"state"`
	LastState struct {
		Terminated *terminatedState `json:"terminated"`
	} `json:"lastState"`
}

// containerRuns reads the runs of the containers of pods (namespace → names) with one kubectl get per namespace, as the
// caller: pod/container → the run now and the one before. A read that fails says why.
// defaults, when given, gets pod (namespace/name) → the container its default-container annotation names.
func containerRuns(ctx context.Context, headers http.Header, pods map[string][]string, defaults map[string]string) (map[string][]containerRun, string) {
	out := map[string][]containerRun{}
	var failed []string
	namespaces := make([]string, 0, len(pods))
	for ns := range pods {
		namespaces = append(namespaces, ns)
	}
	sort.Strings(namespaces)
	for _, ns := range namespaces {
		args := append([]string{"get", "pods", "-n", ns}, pods[ns]...)
		text, err := runKubectl(ctx, headers, append(args, "--ignore-not-found", "-o", "json")...)
		if err != nil {
			failed = append(failed, strings.TrimPrefix(err.Error(), "kubectl failed: "))
			continue
		}
		var list struct {
			Items []struct {
				Metadata struct {
					Name        string            `json:"name"`
					Annotations map[string]string `json:"annotations"`
				} `json:"metadata"`
				Status struct {
					ContainerStatuses     []podContainerStatus `json:"containerStatuses"`
					InitContainerStatuses []podContainerStatus `json:"initContainerStatuses"`
				} `json:"status"`
			} `json:"items"`
		}
		if strings.TrimSpace(text) == "" {
			continue // none of them is there now
		}
		if err := json.Unmarshal([]byte(text), &list); err != nil {
			failed = append(failed, "the pods could not be read")
			continue
		}
		for _, p := range list.Items {
			if name := p.Metadata.Annotations["kubectl.kubernetes.io/default-container"]; name != "" && defaults != nil {
				defaults[ns+"/"+p.Metadata.Name] = name
			}
			// init containers and sidecars have runs too
			for _, c := range append(p.Status.ContainerStatuses, p.Status.InitContainerStatuses...) {
				var runs []containerRun
				switch {
				case c.State.Running != nil:
					runs = append(runs, containerRun{started: c.State.Running.StartedAt})
				case c.State.Terminated != nil:
					runs = append(runs, c.State.Terminated.run())
				}
				if t := c.LastState.Terminated; t != nil {
					runs = append(runs, t.run())
				}
				out[ns+"/"+p.Metadata.Name+"/"+c.Name] = runs
			}
		}
	}
	return out, strings.Join(failed, "; ")
}

// startOf is the start of the run of a container that a line at at came from, zero when no run read holds it.
func startOf(runs []containerRun, at time.Time) time.Time {
	for _, r := range runs {
		if r.started.IsZero() || at.Before(r.started.Add(-time.Second)) {
			continue
		}
		if r.finished.IsZero() || !at.After(r.finished.Add(time.Second)) {
			return r.started
		}
	}
	return time.Time{}
}

// logShapesNote says what the shapes are, over how many lines.
func logShapesNote(lines, total int) string {
	note := fmt.Sprintf("shapes: the %d lines returned grouped by shape (numbers, IDs and addresses as <_>), the most first (%d of %d shapes): count, "+
		"first and last time, pods, after_start_seconds (seconds from its container's start to the first line), still (a line within the last %s of the window). "+
		"at_start_only marks one that came within a minute of its container's start and not after its first two minutes: start-up, not a failure now, unless the "+
		"question asks about that time. Counted over the lines returned, not the whole window when they are cut.", lines, min(total, logShapesMax), total, logShapeStill)
	return note
}

// addLogShapes puts the shapes of lines (the window ending at end) ahead of a log answer, with the container starts read.
func addLogShapes(ctx context.Context, headers http.Header, reply map[string]interface{}, lines []interface{}, end time.Time) {
	shapes, total := shapesOf(lines, end)
	if len(shapes) == 0 {
		return
	}
	pods := map[string][]string{}
	n := 0
	for _, s := range shapes {
		if s.namespace == "" || s.pod == "" || containsString(pods[s.namespace], s.pod) || n >= logShapePods {
			continue
		}
		pods[s.namespace] = append(pods[s.namespace], s.pod)
		n++
	}
	runs, failed := containerRuns(ctx, headers, pods, nil)
	for _, s := range shapes {
		start := startOf(runs[s.namespace+"/"+s.pod+"/"+s.container], s.first)
		if start.IsZero() {
			continue
		}
		secs := int64(s.first.Sub(start) / time.Second)
		s.AfterStartSeconds = &secs
		s.AtStartOnly = s.first.Sub(start) <= logAtStartWithin && s.last.Sub(start) <= logAtStartEnded && s.Still == "no"
	}
	note := logShapesNote(len(lines), total)
	if failed != "" {
		note += " The containers' starts could not be read, so after_start_seconds is left out where it is missing: " + failed
	}
	reply["shapes"] = shapes
	reply["shapes_note"] = note
}

// logAnswer is a log answer as written: with shapes, those first.
func logAnswer(reply map[string]interface{}) (string, error) {
	_, shapes := reply["shapes"]
	if _, renamed := reply["namespace_label_note"]; shapes || renamed {
		return marshalOrdered(reply, []string{"namespace_label_note", "shapes_note", "shapes"}, nil)
	}
	return marshalJSON(reply)
}
