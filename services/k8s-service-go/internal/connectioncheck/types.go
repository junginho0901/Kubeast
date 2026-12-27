// Package connectioncheck is the pure part of Admin → Clusters → Check: the rows, the questions asked of a cluster's
// authorizer, the label bundles the log and trace stores are compared with and the snippets that fix a row. It reaches
// no cluster, so its tests cover it without one; internal/handler/connection_check.go asks and fills it in.
package connectioncheck

import "encoding/json"

// State is how a row stands.
type State string

const (
	// Ok: the cluster answers as Kubeast needs.
	Ok State = "ok"
	// Warn: it works, but something Kubeast reads is not as it expects.
	Warn State = "warn"
	// Missing: what the row names is not there.
	Missing State = "missing"
	// Off: the feature is off in Kubeast, so nothing is asked, or an optional part of the cluster is not there.
	Off State = "off"
	// Unchecked: the question could not be asked; Verify says how to ask it by hand.
	Unchecked State = "unchecked"
	// Manual: the API cannot answer it; Verify says how to check it.
	Manual State = "manual"
)

// Docs anchors a Fix points at.
const (
	DocRBAC       = "cluster-requirements.md#1-permissions-rbac--every-target-cluster"
	DocMetrics    = "cluster-requirements.md#2-metrics-server"
	DocStack      = "target-stack.md"
	DocPrometheus = "target-stack.md#prometheus"
	DocLoki       = "target-stack.md#loki-and-collector"
	DocTempo      = "target-stack.md#tempo"
	DocSettings   = "target-stack.md#kubeast-settings"
	DocAWS        = "aws-metrics.md#check"
)

// Fix is what to change: YAML to apply, a values piece or a command, with the page that says why.
type Fix struct {
	Kind string `json:"kind"` // yaml, values or command
	Text string `json:"text"`
	// Doc is the page and anchor under docs/, DocKo the same under docs/ko/ (the RBAC section's anchor differs).
	Doc   string `json:"doc,omitempty"`
	DocKo string `json:"doc_ko,omitempty"`
}

// koAnchors are the anchors that differ in the Korean page.
var koAnchors = map[string]string{
	DocRBAC: "cluster-requirements.md#1-권한rbac--모든-대상-클러스터",
	DocAWS:  "aws-metrics.md#확인",
}

// Localize fills DocKo of every fix in the sections.
func Localize(sections []Section) {
	for i := range sections {
		for j := range sections[i].Rows {
			if f := sections[i].Rows[j].Fix; f != nil && f.Doc != "" {
				f.DocKo = f.Doc
				if ko, ok := koAnchors[f.Doc]; ok {
					f.DocKo = ko
				}
			}
		}
	}
}

// Row is one line of the check.
type Row struct {
	ID     string `json:"id"`
	State  State  `json:"state"`
	Detail string `json:"detail"`
	Fix    *Fix   `json:"fix,omitempty"`
	// Unanswered marks a missing row of a thing that is there and did not answer: the screen's word is not "Missing".
	Unanswered bool `json:"unanswered,omitempty"`
	// Suggest is the value of the label_names field of a PATCH of this cluster (admin.clusters.update) that makes the
	// row right for this cluster alone, as the body takes it: {"logs": {...}}, or {"logs": null} to give the install's
	// names back. Fix is the same change for every cluster.
	Suggest json.RawMessage `json:"suggest,omitempty"`
	// Verify is a line a person can type in a terminal to ask the same question.
	// Verify is always a command, never a sentence: what to read goes in Detail.
	Verify string `json:"verify,omitempty"`
	// Store names the store of a viewer_proxy row (prometheus, opencost, loki), so a screen need not read the id.
	Store string `json:"store,omitempty"`
}

// Section groups rows: connection, rbac, stores, switches.
type Section struct {
	ID   string `json:"id"`
	Rows []Row  `json:"rows"`
}

// Response is the answer of GET /api/v1/connection-check.
type Response struct {
	Cluster   string `json:"cluster"`
	CheckedAt string `json:"checked_at"`
	Cached    bool   `json:"cached"`
	// FreshUntil is when the answer stops standing (RFC3339 UTC): a new press asks the cluster again from then on.
	FreshUntil string    `json:"fresh_until"`
	Sections   []Section `json:"sections"`
}

// Section ids, in the order the answer lists them.
const (
	SectionConnection = "connection"
	SectionRBAC       = "rbac"
	SectionStores     = "stores"
	SectionSwitches   = "switches"
)
