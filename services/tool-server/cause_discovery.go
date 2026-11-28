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
