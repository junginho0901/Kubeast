// Package alertengine evaluates the rules of package alertrules. This file is the state machine: no clock, store or network.
package alertengine

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

type Phase string

const (
	PhaseNormal  Phase = "normal"
	PhasePending Phase = "pending"
	PhaseFiring  Phase = "firing"
)

type Health string

const (
	HealthUnknown Health = "unknown"
	HealthOK      Health = "ok"
	HealthNoData  Health = "nodata"
	HealthError   Health = "error"
)

const (
	MaxSeriesPerRule = 1000
	// ResolvedRowsMax is how many resolved instances of a rule are kept; the history holds all of them.
	ResolvedRowsMax = 1000
	// ResolvedBytesMax is what the labels of those kept take at most: a thousand large ones are too many.
	ResolvedBytesMax = 2 << 20
	// FailuresToError is how many evaluations in a row fail before a failure that may pass is an error.
	FailuresToError = 3

	resolvedKeep    = 15 * time.Minute
	resolvedKeepMax = 24 * time.Hour
	shortGap        = 3 * time.Minute
	outageTolerance = time.Hour
	maxErrorChars   = 500
)

const (
	StoreLabelEvents = "kubernetes-events"
	StoreLabelOwner  = "owner-check"

	ReasonDisabled    = "disabled"
	ReasonDeleted     = "deleted"
	ReasonClusterGone = "cluster_gone"
	// SuspendedText is why the alerts of a suspended rule resolve.
	SuspendedText = "no longer evaluated, not recovered"
)

type FailureClass string

const (
	FailureQuery          FailureClass = "query"
	FailureTimeout        FailureClass = "timeout"
	FailurePartial        FailureClass = "partial"
	FailureBreaker        FailureClass = "breaker"
	FailureStoreGone      FailureClass = "store_gone" // no store, refused or feature off
	FailureLimit          FailureClass = "limit"
	FailureDuplicate      FailureClass = "duplicate_labels"
	FailureOtherCluster   FailureClass = "other_cluster"
	FailureProxyForbidden FailureClass = "proxy_forbidden"
	FailureOwnerCheck     FailureClass = "owner_check"
	FailureLate           FailureClass = "late"
)

func (c FailureClass) immediate() bool {
	switch c {
	case FailureLimit, FailureDuplicate, FailureOtherCluster, FailureProxyForbidden, FailureOwnerCheck, FailureLate:
		return true
	}
	return false
}

// Failure is an evaluation that gave no answer; Message is already masked.
type Failure struct {
	Class   FailureClass
	Message string
}

// Series is one result with its final labels (BuildLabels) and rendered annotations.
type Series struct {
	Labels      map[string]string
	Value       float64
	Annotations map[string]string
}

type EvalResult struct {
	Series []Series
	// Unknown is the label sets an event rule cannot yet count: their instances stay as they are.
	Unknown     []map[string]string
	Failure     *Failure
	StoreLabel  string
	ClusterName string
	// Note is what a successful evaluation left out, for the rule's health; Step does not read it.
	Note string
}

type Instance struct {
	Fingerprint string
	Labels      map[string]string
	Annotations map[string]string
	Phase       Phase
	ActiveAt    time.Time
	FiredAt     time.Time
	ResolvedAt  time.Time
	KeepSince   time.Time
	Value       float64
	// Sent is read from the notify log: a firing list names it.
	Sent bool
	// ResolvedNotified is a resolved instance no firing list names, so no resolved message is owed.
	ResolvedNotified bool
}

type RuleHealth struct {
	Health            Health
	ConsecutiveErrors int
	LastEvalAt        time.Time
	LastError         string
	// RuleVersion is the rule's version at the last evaluation.
	RuleVersion int
	// Duration is how long the last evaluation's query took; it is written and not read back.
	Duration time.Duration
}

type State struct {
	Instances []Instance
	Health    RuleHealth
}

type Notify string

const (
	NotifyNone     Notify = ""
	NotifyFiring   Notify = "firing"
	NotifyResolved Notify = "resolved"
)

// Change is a history row (From set) and or a message to send.
type Change struct {
	Instance Instance
	From     Phase
	To       Phase
	Reason   string
	Notify   Notify
	At       time.Time
}

// Fingerprint names a series of a rule; the engine's cluster label is left out so a renamed cluster keeps its state.
func Fingerprint(ruleID string, lbls map[string]string) string {
	h := sha256.New()
	h.Write([]byte(ruleID))
	for _, k := range slices.Sorted(maps.Keys(lbls)) {
		if k == alertrules.LabelCluster {
			continue
		}
		fmt.Fprintf(h, "\xff%s\xff%s", k, lbls[k])
	}
	return hex.EncodeToString(h.Sum(nil)[:16])
}

// BuildLabels is the labels of one series: its own, then the rule's, then alertname, severity and cluster.
func BuildLabels(r alertrules.Rule, series, ruleLabels map[string]string, clusterValue, clusterName string) map[string]string {
	out := map[string]string{}
	for k, v := range series {
		if k != "__name__" && k != alertrules.LabelCluster && k != alertrules.LabelState {
			out[k] = v
		}
	}
	// The engine's names move aside as Prometheus does, never over a label the series already has.
	for _, k := range []string{alertrules.LabelCluster, alertrules.LabelState} {
		v, ok := series[k]
		if !ok || k == alertrules.LabelCluster && v == clusterValue {
			continue
		}
		name := "exported_" + k
		for _, taken := series[name]; taken; _, taken = series[name] {
			name = "exported_" + name
		}
		out[name] = v
	}
	maps.Copy(out, ruleLabels)
	out[alertrules.LabelAlertName] = r.Name
	if r.Severity != "" {
		out[alertrules.LabelSeverity] = r.Severity
	}
	out[alertrules.LabelCluster] = clusterName
	// As they are stored, so that a message before and after a reload carries the same text.
	return storableMap(out)
}

type origin int

const (
	originSeries origin = iota
	originNoData
	originError
)

// originOf reads which instances the engine made itself from their labels, which is what survives a restart.
func originOf(lbls map[string]string) origin {
	switch {
	case lbls[alertrules.LabelAlertName] == alertrules.AlertRuleError || lbls[alertrules.LabelState] == "error":
		return originError
	case lbls[alertrules.LabelAlertName] == alertrules.AlertRuleNoData || lbls[alertrules.LabelState] == "nodata":
		return originNoData
	}
	return originSeries
}

// plainLabels is the rule's labels that need no series to expand.
func plainLabels(r alertrules.Rule) map[string]string {
	out := map[string]string{}
	for k, v := range r.Labels {
		if !strings.Contains(v, "{{") {
			out[k] = v
		}
	}
	return out
}

func engineLabels(r alertrules.Rule, alert, clusterName string, extra map[string]string) map[string]string {
	out := plainLabels(r)
	if r.Severity != "" {
		out[alertrules.LabelSeverity] = r.Severity
	}
	maps.Copy(out, extra)
	out[alertrules.LabelAlertName] = alert
	out[alertrules.LabelCluster] = clusterName
	return out
}

type run struct {
	rule    alertrules.Rule
	now     time.Time
	byFP    map[string]Instance
	changes []Change
}

// Step is one evaluation of a rule at now: what its instances and health become, and what changed.
func Step(rule alertrules.Rule, prev State, res EvalResult, now time.Time) (State, []Change) {
	m := &run{rule: rule, now: now, byFP: map[string]Instance{}}
	for _, in := range prev.Instances {
		m.byFP[in.Fingerprint] = in
	}
	m.purge()
	// An edit made while nobody evaluated never reached Reconfigure.
	for _, fp := range m.fingerprints() {
		if unmade(rule, m.byFP[fp].Labels) {
			m.resolve(fp, "settings")
		}
	}
	if v := prev.Health.RuleVersion; v != 0 && v != rule.Version {
		m.outdated()
	}

	series := map[string]Series{}
	failure := res.Failure
	if failure == nil && len(res.Series) > MaxSeriesPerRule {
		failure = &Failure{Class: FailureLimit, Message: fmt.Sprintf("more than %d series", MaxSeriesPerRule)}
	}
	if failure == nil {
		for _, s := range res.Series {
			fp := Fingerprint(rule.ID, s.Labels)
			if _, dup := series[fp]; dup {
				failure = &Failure{Class: FailureDuplicate, Message: "two series have the same labels"}
				break
			}
			series[fp] = s
		}
	}

	health := prev.Health
	health.LastEvalAt, health.RuleVersion = now, rule.Version
	if health.Health == "" {
		health.Health = HealthUnknown
	}
	if failure != nil {
		m.failed(&health, *failure, res)
	} else {
		health.ConsecutiveErrors, health.LastError = 0, ""
		health.Health = m.succeeded(series, res)
	}
	return State{Instances: m.instances(), Health: health}, m.changes
}

// outdated is instances left by another version of the rule: pending counts again, and keep_firing_for holds no label set the rule no longer returns.
func (m *run) outdated() {
	for _, fp := range m.fingerprints() {
		in := m.byFP[fp]
		switch in.Phase {
		case PhasePending:
			in.ActiveAt = m.now
		case PhaseFiring:
			in.KeepSince = m.now.Add(-m.rule.KeepFiringFor())
		}
		m.byFP[fp] = in
	}
}

func (m *run) failed(health *RuleHealth, f Failure, res EvalResult) {
	// A late turn asked the store nothing, so it is no step toward FailuresToError.
	if f.Class != FailureLate {
		health.ConsecutiveErrors++
	}
	health.LastError = cut(f.Message, maxErrorChars)
	if !f.Class.immediate() && health.ConsecutiveErrors < FailuresToError {
		return
	}
	health.Health = HealthError

	// A gone store, a late turn or an owner that was not checked says nothing about the series, whatever error_state
	// says: the store was not asked. A limit is Kubeast's own and says nothing about them either.
	keep := f.Class == FailureStoreGone || f.Class == FailureLate || f.Class == FailureOwnerCheck || f.Class == FailureLimit
	var made Series
	switch m.rule.ErrorState {
	case alertrules.ErrorKeepLast:
		return
	case alertrules.ErrorOK:
		if !keep {
			for _, fp := range m.fingerprints() {
				m.resolve(fp, "error")
			}
		}
		return
	case alertrules.ErrorAlerting:
		made.Labels = engineLabels(m.rule, m.rule.Name, res.ClusterName, map[string]string{alertrules.LabelState: "error"})
	default:
		store := res.StoreLabel
		switch {
		case f.Class == FailureOwnerCheck:
			store = StoreLabelOwner
		case m.rule.Kind == alertrules.KindEvent:
			store = StoreLabelEvents
		}
		made.Labels = engineLabels(m.rule, alertrules.AlertRuleError, res.ClusterName, map[string]string{"rulename": m.rule.Name, "store": store})
	}
	fp := Fingerprint(m.rule.ID, made.Labels)
	m.resolveOthers(originError, fp, "error")
	m.present(fp, made, 0, "error")
}

func (m *run) succeeded(series map[string]Series, res EvalResult) Health {
	for _, fp := range m.fingerprints() {
		if originOf(m.byFP[fp].Labels) == originError {
			m.resolve(fp, "")
		}
	}
	health := HealthOK
	var made *Series
	forNoData := m.rule.For()
	if len(series) == 0 && len(res.Unknown) == 0 {
		switch m.rule.NoDataState {
		case alertrules.NoDataKeepLast:
			return HealthNoData
		case alertrules.NoDataNoData:
			made = &Series{Labels: engineLabels(m.rule, alertrules.AlertRuleNoData, res.ClusterName, map[string]string{"rulename": m.rule.Name, "store": res.StoreLabel})}
			health = HealthNoData
		case alertrules.NoDataAlerting:
			made = &Series{Labels: engineLabels(m.rule, m.rule.Name, res.ClusterName, map[string]string{alertrules.LabelState: "nodata"})}
			forNoData = 0
			health = HealthNoData
		default:
			// Nothing came back, and a metric name that does not exist reads the same: not said to be OK. An event rule
			// that counts no events has its answer.
			if m.rule.Kind == alertrules.KindMetric {
				health = HealthNoData
			}
		}
	}

	unknown := map[string]bool{}
	for _, l := range res.Unknown {
		unknown[Fingerprint(m.rule.ID, l)] = true
	}
	for _, fp := range m.fingerprints() {
		if _, ok := series[fp]; !ok && !unknown[fp] && originOf(m.byFP[fp].Labels) == originSeries {
			m.absent(fp)
		}
	}
	for _, fp := range slices.Sorted(maps.Keys(series)) {
		m.present(fp, series[fp], m.rule.For(), "")
	}

	switch {
	case made != nil:
		fp := Fingerprint(m.rule.ID, made.Labels)
		m.resolveOthers(originNoData, fp, "nodata")
		m.present(fp, *made, forNoData, "nodata")
	case len(series) > 0 || m.rule.NoDataState == alertrules.NoDataOK:
		m.resolveOthers(originNoData, "", "")
	}
	return health
}

// present is a series the evaluation returned.
func (m *run) present(fp string, s Series, forD time.Duration, reason string) {
	in, ok := m.byFP[fp]
	from := PhaseNormal
	if ok && in.Phase != PhaseNormal {
		from = in.Phase
	} else {
		// A resolved message not sent yet outlives a pending phase: resolve gives the row back.
		var fired, unsent time.Time
		if !in.ResolvedNotified {
			fired, unsent = in.FiredAt, in.ResolvedAt
		}
		in = Instance{Fingerprint: fp, Phase: PhasePending, ActiveAt: m.now, FiredAt: fired, ResolvedAt: unsent, Sent: in.Sent}
	}
	in.Labels, in.Annotations, in.Value, in.KeepSince = s.Labels, s.Annotations, s.Value, time.Time{}
	if from != PhaseFiring {
		in.Phase = PhasePending
		if m.now.Sub(in.ActiveAt) >= forD {
			in.Phase, in.FiredAt, in.ResolvedAt = PhaseFiring, m.now, time.Time{}
		}
	}
	m.byFP[fp] = in
	if in.Phase == from {
		return
	}
	notify := NotifyNone
	if in.Phase == PhaseFiring {
		notify = NotifyFiring
	}
	m.record(in, from, in.Phase, reason, notify)
}

// absent is a series the evaluation no longer returns.
func (m *run) absent(fp string) {
	in := m.byFP[fp]
	if in.Phase == PhaseFiring && m.rule.KeepFiringFor() > 0 {
		if in.KeepSince.IsZero() {
			in.KeepSince = m.now
		}
		if m.now.Sub(in.KeepSince) < m.rule.KeepFiringFor() {
			m.byFP[fp] = in
			return
		}
	}
	m.resolve(fp, "")
}

// resolve ends an instance: a firing one is kept as resolved until it was sent, a pending one is dropped unless it holds such a row.
func (m *run) resolve(fp, reason string) {
	in := m.byFP[fp]
	switch in.Phase {
	case PhasePending:
		in.Phase = PhaseNormal
		if in.ResolvedAt.IsZero() {
			delete(m.byFP, fp)
		} else {
			m.byFP[fp] = in
		}
		m.record(in, PhasePending, PhaseNormal, reason, NotifyNone)
	case PhaseFiring:
		in.Phase, in.ResolvedAt, in.KeepSince, in.ResolvedNotified = PhaseNormal, m.now, time.Time{}, false
		m.byFP[fp] = in
		m.record(in, PhaseFiring, PhaseNormal, reason, NotifyResolved)
	}
}

func (m *run) resolveOthers(o origin, keep, reason string) {
	for _, fp := range m.fingerprints() {
		if fp != keep && originOf(m.byFP[fp].Labels) == o {
			m.resolve(fp, reason)
		}
	}
}

func (m *run) purge() {
	for fp, in := range m.byFP {
		if in.Phase != PhaseNormal {
			continue
		}
		age := m.now.Sub(in.ResolvedAt)
		if age >= resolvedKeepMax || (age >= resolvedKeep && in.ResolvedNotified) {
			delete(m.byFP, fp)
		}
	}
}

func (m *run) record(in Instance, from, to Phase, reason string, notify Notify) {
	m.changes = append(m.changes, Change{Instance: in, From: from, To: to, Reason: reason, Notify: notify, At: m.now})
}

func (m *run) fingerprints() []string { return slices.Sorted(maps.Keys(m.byFP)) }

// textBytes is what the names and values of m take together.
func textBytes(m map[string]string) (n int) {
	for name, value := range m {
		n += len(name) + len(value)
	}
	return n
}

// trim drops the resolved instances past ResolvedRowsMax or ResolvedBytesMax: those no message named go first, the
// oldest first.
func (m *run) trim() {
	var ended []Instance
	size := 0
	for _, in := range m.byFP {
		if in.Phase == PhaseNormal {
			ended = append(ended, in)
			size += textBytes(in.Labels)
		}
	}
	if len(ended) <= ResolvedRowsMax && size <= ResolvedBytesMax {
		return
	}
	slices.SortFunc(ended, func(a, b Instance) int {
		if a.Sent != b.Sent {
			if a.Sent {
				return 1
			}
			return -1
		}
		if c := a.ResolvedAt.Compare(b.ResolvedAt); c != 0 {
			return c
		}
		return strings.Compare(a.Fingerprint, b.Fingerprint)
	})
	// from the end, which is what is kept longest
	kept, size := 0, 0
	for i := len(ended) - 1; i >= 0; i-- {
		size += textBytes(ended[i].Labels)
		if kept == ResolvedRowsMax || size > ResolvedBytesMax {
			for _, in := range ended[:i+1] {
				delete(m.byFP, in.Fingerprint)
			}
			return
		}
		kept++
	}
}

// instances is what is kept: every way of changing a rule's state ends here.
func (m *run) instances() []Instance {
	m.trim()
	out := make([]Instance, 0, len(m.byFP))
	for _, fp := range m.fingerprints() {
		out = append(out, m.byFP[fp])
	}
	return out
}

// Resume is the instances a new evaluator starts from: the time nobody evaluated does not count towards for.
func Resume(instances []Instance, lockedAt, lastPassAt time.Time) ([]Instance, []Change) {
	m := &run{now: lockedAt, byFP: map[string]Instance{}}
	for _, in := range instances {
		m.byFP[in.Fingerprint] = in
	}
	var gap time.Duration
	if !lastPassAt.IsZero() {
		gap = lockedAt.Sub(lastPassAt)
	}
	for _, fp := range m.fingerprints() {
		in := m.byFP[fp]
		if in.Phase != PhasePending || gap <= shortGap {
			continue
		}
		if gap > outageTolerance {
			m.resolve(fp, "outage")
			continue
		}
		in.ActiveAt = in.ActiveAt.Add(gap)
		m.byFP[fp] = in
	}
	return m.instances(), m.changes
}

// Reconfigure applies an edit of a rule to its state, before the next evaluation, which then has nothing left to guess.
func Reconfigure(before, after alertrules.Rule, s State, now time.Time) (State, []Change) {
	m := &run{rule: after, now: now, byFP: map[string]Instance{}}
	for _, in := range s.Instances {
		m.byFP[in.Fingerprint] = in
	}
	labelsChanged := !maps.Equal(before.Labels, after.Labels)
	renamed := labelsChanged || !slices.Equal(before.GroupBy, after.GroupBy) || before.Name != after.Name || before.Severity != after.Severity
	recount := labelsChanged || before.Expr != after.Expr || before.StoreName != after.StoreName || before.ForS != after.ForS || before.Threshold != after.Threshold ||
		before.WindowS != after.WindowS || !slices.Equal(before.GroupBy, after.GroupBy) || !sameMatch(before.EventMatch, after.EventMatch)

	for _, fp := range m.fingerprints() {
		in := m.byFP[fp]
		if unmade(after, in.Labels) {
			m.resolve(fp, "settings")
			continue
		}
		switch {
		case in.Phase == PhasePending && recount:
			in.ActiveAt = now
		case in.Phase == PhaseFiring && renamed:
			// The old labels are not returned again, so keep_firing_for must not hold them.
			in.KeepSince = now.Add(-after.KeepFiringFor())
		}
		m.byFP[fp] = in
	}
	s.Instances = m.instances()
	// An older edit no evaluation has seen stays for Step to find.
	if v := s.Health.RuleVersion; v == 0 || v == before.Version {
		s.Health.RuleVersion = after.Version
	}
	return s, m.changes
}

// unmade is an instance the engine made for a setting the rule does not have.
func unmade(r alertrules.Rule, lbls map[string]string) bool {
	alerting := lbls[alertrules.LabelState] != ""
	switch originOf(lbls) {
	case originNoData:
		if alerting {
			return r.NoDataState != alertrules.NoDataAlerting
		}
		return r.NoDataState != alertrules.NoDataNoData
	case originError:
		if alerting {
			return r.ErrorState != alertrules.ErrorAlerting
		}
		return r.ErrorState != alertrules.ErrorError
	}
	return false
}

func sameMatch(a, b alertrules.EventMatch) bool {
	return slices.Equal(a.Reasons, b.Reasons) && slices.Equal(a.Types, b.Types) && slices.Equal(a.Kinds, b.Kinds) &&
		slices.Equal(a.Namespaces.Include, b.Namespaces.Include) && slices.Equal(a.Namespaces.Exclude, b.Namespaces.Exclude) &&
		a.MessageRegex == b.MessageRegex && slices.Equal(a.InvolvedNames, b.InvolvedNames)
}

// Stop ends every alert of a rule that was disabled or deleted, or whose cluster is gone.
func Stop(instances []Instance, reason string, now time.Time) ([]Instance, []Change) {
	return stop(instances, reason, reason, now)
}

// stop records reason in the history and puts text on the resolved messages.
func stop(instances []Instance, reason, text string, now time.Time) ([]Instance, []Change) {
	m := &run{now: now, byFP: map[string]Instance{}}
	for _, in := range instances {
		if in.Phase == PhaseFiring {
			in.Annotations = maps.Clone(in.Annotations)
			if in.Annotations == nil {
				in.Annotations = map[string]string{}
			}
			in.Annotations[alertrules.AnnotationReason] = text
		}
		m.byFP[in.Fingerprint] = in
	}
	for _, fp := range m.fingerprints() {
		m.resolve(fp, reason)
	}
	return m.instances(), m.changes
}

// Suspend is Stop for a rule whose owner can no longer hold it: KubeastRuleSuspended goes first, since a resolved message closes an incident. The notice is not stored.
func Suspend(rule alertrules.Rule, clusterName, disabledReason string, instances []Instance, now time.Time) ([]Instance, []Change) {
	lbls := engineLabels(rule, alertrules.AlertRuleSuspended, clusterName, map[string]string{"rulename": rule.Name, alertrules.LabelReason: disabledReason})
	notice := Change{
		Instance: Instance{Fingerprint: Fingerprint(rule.ID, lbls), Labels: lbls, Phase: PhaseFiring, ActiveAt: now, FiredAt: now},
		Notify:   NotifyFiring,
		At:       now,
	}
	next, changes := stop(instances, disabledReason, SuspendedText, now)
	return next, append([]Change{notice}, changes...)
}

// Discard reports that the rule changed while it was being evaluated, so the result is thrown away.
func Discard(evaluated, current alertrules.Rule) bool {
	return current.Version != evaluated.Version || !current.Enabled || current.DeletedAt != nil
}

func cut(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}
