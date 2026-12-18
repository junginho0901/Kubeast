// What the AI tools answer with AI_CAUSE_DISCOVERY (chart ai.causeDiscovery, off by default), so a cause that is not the
// first or loudest failure is in what the model reads: issues and anomaly_rank ask k8s-service for the Services' wiring
// (with_discovery: a Service sending to the pods of several apps, to pods that do not declare its target port, or by a
// selector not as last applied) and say what those rows mean. Off, nothing more is asked and the answers are as they
// were.

package main

import (
	"net/url"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// causeDiscovery is AI_CAUSE_DISCOVERY by the one switch rule (config.SwitchOn), read at each call.
func causeDiscovery() bool { return config.EnvSwitch("AI_CAUSE_DISCOVERY") }

// askDiscovery asks k8s-service for what the switch adds when it is on.
func askDiscovery(q url.Values) {
	if causeDiscovery() {
		q.Set("with_discovery", "true")
	}
}

// issuesEndedByObject is AI_ISSUES_ENDED_BY_OBJECT by the one switch rule (chart ai.issuesEndedByObject), read at each call.
func issuesEndedByObject() bool { return config.EnvSwitch("AI_ISSUES_ENDED_BY_OBJECT") }

// askEnded asks the issue check to end a row only an event made when its object is gone or replaced (with_ended), where
// it also asks for each row's timing (ai.causeDiscovery): the row then says ended_because and is not failing now.
func askEnded(q url.Values) {
	if causeDiscovery() && issuesEndedByObject() {
		q.Set("with_ended", "true")
	}
}

// endedAcrossTools is AI_ENDED_ACROSS_TOOLS by the one switch rule (chart ai.endedAcrossTools), read at each call.
func endedAcrossTools() bool { return config.EnvSwitch("AI_ENDED_ACROSS_TOOLS") }

// askEndedAcross asks anomaly_rank's and timeline's reads for what askEnded asks of issues (with_ended), under the same
// two switches and ai.endedAcrossTools: their findings and event rows then say ended_because for an object that is gone.
func askEndedAcross(q url.Values) {
	if causeDiscovery() && issuesEndedByObject() && endedAcrossTools() {
		q.Set("with_ended", "true")
	}
}

// anomalyWorkloadPeaks is AI_ANOMALY_WORKLOAD_PEAKS by the one switch rule (chart ai.anomalyWorkloadPeaks), read at each call.
func anomalyWorkloadPeaks() bool { return config.EnvSwitch("AI_ANOMALY_WORKLOAD_PEAKS") }

// askPeaks asks anomaly_rank's metric checks to compare by workload, read the throttled share over five-minute stretches
// and show the highest values and the limits that changed (with_peaks).
func askPeaks(q url.Values) {
	if anomalyWorkloadPeaks() {
		q.Set("with_peaks", "true")
	}
}

// askNamespace names the namespace asked about to k8s-service when the switch is on: the issue check then reads that
// namespace only and says what changed there near each row (changed_near), which it reads in a named namespace only.
func askNamespace(q url.Values, namespace string) {
	if causeDiscovery() && namespace != "" {
		q.Set("namespace", namespace)
	}
}

// issuesChangesNote says in the issues' answer what changed_near is, when a row has it.
const issuesChangesNote = "changed_near on a row: spec changes, around when it began, of its object, of the workload that made its pods, of the ConfigMaps and " +
	"Secrets those pods use and of the Services and NetworkPolicies that select them (relation), at most 3, newest before its start first, from_start saying how " +
	"far. A change's time is the last write of its manager: an earlier write by the same manager is not kept, so when an object first changed may not be known. " +
	"A change is a candidate to check, not a cause by itself; a row without changed_near had none of those changes in the last 24 hours unless changes_near is in not_read."

// noteChanges adds the note to the issues' answer when a row it lists has changed_near.
func noteChanges(result map[string]interface{}, kept []map[string]interface{}) {
	if !causeDiscovery() {
		return
	}
	for _, row := range kept {
		if near, _ := row["changed_near"].([]interface{}); len(near) > 0 {
			result["changes_note"] = issuesChangesNote
			return
		}
	}
}

// The reasons of the issue check's wiring rows (k8s-service internal/k8s/issues_wiring.go).
var wiringReasons = map[string]bool{"MixedBackends": true, "TargetPortNotExposed": true, "SelectorNotAsApplied": true}

// issuesWiringNote says in the issues' answer what a wiring row means, when one is listed.
const issuesWiringNote = "Service rows MixedBackends, TargetPortNotExposed and SelectorNotAsApplied are about where its traffic goes, not about a pod that fails: " +
	"its selector matches the pods of several apps (two pods are one app when one workload made them, they share app.kubernetes.io/name or instance, or they run one image " +
	"with one command), some pods it selects do not declare the port it sends to, or its selector is not the one last applied and matches other pods. Such a Service " +
	"sends requests to the wrong pods or to none while those pods look healthy; its callers' errors and the failures of the pods it reaches can come from it. " +
	"Read the Service and its selected pods with k8s_check_service_connectivity before naming a pod as the cause."

// noteWiring adds the note to the issues' answer when a row it lists is a wiring row.
func noteWiring(result map[string]interface{}, kept []map[string]interface{}) {
	if !causeDiscovery() {
		return
	}
	for _, row := range kept {
		if reason, _ := row["reason"].(string); wiringReasons[reason] && row["kind"] == "Service" {
			result["wiring_note"] = issuesWiringNote
			return
		}
	}
}

// noteWiringFindings adds the note to anomaly_rank's answer when a finding of the failing objects is a wiring row (its
// summary starts with the state and the reason: "warning now: MixedBackends …").
func noteWiringFindings(reply map[string]interface{}) {
	if !causeDiscovery() {
		return
	}
	findings, _ := reply["findings"].([]interface{})
	for _, f := range findings {
		row, _ := f.(map[string]interface{})
		target, _ := row["target"].(string)
		summary, _ := row["summary"].(string)
		if !strings.HasPrefix(target, "Service/") {
			continue
		}
		for reason := range wiringReasons {
			if strings.Contains(summary, ": "+reason+" ") {
				reply["wiring_note"] = issuesWiringNote
				return
			}
		}
	}
}
