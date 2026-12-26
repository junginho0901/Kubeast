// Package alertrules is the model of a rule Kubeast's own engine evaluates, and the checks a rule passes before it is saved.
package alertrules

import "time"

type Kind string

const (
	KindMetric Kind = "metric"
	KindEvent  Kind = "event"
)

// NoDataState is what a rule does with an evaluation that returns nothing.
type NoDataState string

const (
	NoDataOK       NoDataState = "ok"
	NoDataNoData   NoDataState = "nodata"
	NoDataAlerting NoDataState = "alerting"
	NoDataKeepLast NoDataState = "keep_last"
)

// ErrorState is what a rule does when its evaluation keeps failing.
type ErrorState string

const (
	ErrorOK       ErrorState = "ok"
	ErrorError    ErrorState = "error"
	ErrorAlerting ErrorState = "alerting"
	ErrorKeepLast ErrorState = "keep_last"
)

const (
	DisabledByUser       = "user"
	DisabledOwnerGone    = "owner_gone"
	DisabledOwnerGrant   = "owner_grant"
	DisabledClusterGone  = "cluster_gone"
	DefaultInterval      = 60
	MinInterval          = 60
	MaxInterval          = 3600
	MinWindow            = 120
	MaxWindow            = 3600
	DefaultWindow        = 600
	MaxGroupBy           = 4
	MaxMessageRegexChars = 200
	MaxNameChars         = 200
	MaxExprBytes         = 4000
	MaxTemplateChars     = 2000
	MaxPairs             = 32
	MaxLabelBytes        = 2 << 10
	MaxAnnotationBytes   = 8 << 10
	MaxSeverityChars     = 64
	MaxForSeconds        = 24 * 3600
	MaxThreshold         = 1_000_000
	MaxRegexInstructions = 256
)

// Names the engine writes itself.
const (
	LabelAlertName   = "alertname"
	LabelCluster     = "cluster"
	LabelSeverity    = "severity"
	LabelState       = "kubeast_state"
	LabelReason      = "reason"
	AnnotationReason = "kubeast_reason"
	// AnnotationEventMessage is the message of an event rule's newest event: text the cluster wrote.
	AnnotationEventMessage = "kubeast_event_message"
	ReservedNames          = "KubeastRule"
	AlertRuleError         = ReservedNames + "Error"
	AlertRuleNoData        = ReservedNames + "NoData"
	AlertRuleSuspended     = ReservedNames + "Suspended"
)

type Namespaces struct {
	Include []string `json:"include,omitempty"`
	Exclude []string `json:"exclude,omitempty"`
}

// EventMatch is which Warning events an event rule counts.
type EventMatch struct {
	Reasons       []string   `json:"reasons,omitempty"`
	Types         []string   `json:"types,omitempty"`
	Kinds         []string   `json:"kinds,omitempty"`
	Namespaces    Namespaces `json:"namespaces"`
	MessageRegex  string     `json:"message_regex,omitempty"`
	InvolvedNames []string   `json:"involved_names,omitempty"`
}

type Rule struct {
	ID             string
	ClusterID      string
	Kind           Kind
	Name           string
	StoreName      string
	Expr           string
	EventMatch     EventMatch
	WindowS        int
	Threshold      int
	GroupBy        []string
	ForS           int
	KeepFiringForS int
	IntervalS      int
	Labels         map[string]string
	Annotations    map[string]string
	Severity       string
	NoDataState    NoDataState
	ErrorState     ErrorState
	Enabled        bool
	DisabledReason string
	OwnerUserID    string
	NSScope        []string
	Version        int
	CreatedBy      string
	CreatedAt      time.Time
	UpdatedAt      time.Time
	DeletedAt      *time.Time
}

func (r Rule) For() time.Duration           { return time.Duration(r.ForS) * time.Second }
func (r Rule) KeepFiringFor() time.Duration { return time.Duration(r.KeepFiringForS) * time.Second }

// ApplyDefaults fills what a new rule left empty.
func (r *Rule) ApplyDefaults() {
	if r.Kind == "" {
		r.Kind = KindMetric
	}
	if r.IntervalS == 0 {
		r.IntervalS = DefaultInterval
	}
	if r.Threshold == 0 {
		r.Threshold = 1
	}
	if r.NoDataState == "" {
		r.NoDataState = NoDataOK
	}
	if r.ErrorState == "" {
		r.ErrorState = ErrorError
	}
	if r.Kind == KindEvent {
		if r.WindowS == 0 {
			r.WindowS = max(DefaultWindow, 2*r.IntervalS)
		}
		if len(r.GroupBy) == 0 {
			r.GroupBy = []string{"namespace", "reason"}
		}
	}
}
