package handler

// The rules of Kubeast's own alert engine (alerting.mode c), under /api/v1/alertengine/. The routes are outside the
// cluster middleware: a list spans clusters and a save may name several, so each handler checks the caller's grant in
// every cluster it touches. A rule reads its whole cluster, so a grant limited to namespaces reads and writes none.
// Lists come from the database alone; only a save and a preview call a cluster. No answer and no audit row holds the
// address of a store or of anything a notification goes to.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"reflect"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertengine"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	permAlertEngineRead    = "resource.pod.read"
	permAlertRuleWrite     = "resource.alertrule.write"
	permAlertReceiverWrite = "resource.alertreceiver.write"

	alertRulesPerClusterDefault = 100
	alertSaveClusters           = 50
	alertPageDefault            = 100
	alertPageMax                = 200
	alertOffsetMax              = 100_000

	alertSaveParallel = 8
)

// A save checks alertSaveParallel clusters at once. Each check has alertCheckMost, less where the rounds of a save would
// take more than alertCheckBudget together: 50 clusters are 7 rounds of 7 s, which leaves the writes inside the
// gateway's 60 s. Variables for the tests.
var (
	alertCheckMost   = 20 * time.Second
	alertCheckBudget = 49 * time.Second
)

// alertCheckLimit is how long one cluster's check may take in a save of so many clusters.
func alertCheckLimit(clusters int) time.Duration {
	rounds := max(1, (clusters+alertSaveParallel-1)/alertSaveParallel)
	return min(alertCheckMost, alertCheckBudget/time.Duration(rounds))
}

// ruleStore is what the API reads and writes (alertrules.Store).
type ruleStore interface {
	Page(ctx context.Context, scope alertrules.Scope, limit, offset int) ([]alertrules.Listed, int, error)
	GetListed(ctx context.Context, id string) (alertrules.Listed, error)
	CreateCapped(ctx context.Context, r alertrules.Rule, max int) (alertrules.Rule, error)
	Update(ctx context.Context, r alertrules.Rule) (alertrules.Rule, error)
	Delete(ctx context.Context, id string, version int) error
	InboxSeen(ctx context.Context, clusterID, alertName string) (time.Time, bool, error)
	CountByStore(ctx context.Context, clusterID, store string, isDefault bool) (int, error)
	Instances(ctx context.Context, scope alertrules.Scope, ruleID, state string, limit, offset int) ([]alertrules.Instance, int, error)
	History(ctx context.Context, scope alertrules.Scope, ruleID, fingerprint string, before *alertrules.HistoryCursor, limit int) ([]alertrules.HistoryRow, error)
	Status(ctx context.Context) (alertrules.EngineStatus, error)
	SeriesCounts(ctx context.Context, ruleIDs []string) (map[string]alertrules.SeriesCount, error)
	Silences(ctx context.Context, scope alertrules.Scope, limit, offset int) ([]alertrules.Silence, int, error)
	GetSilence(ctx context.Context, id string) (alertrules.Silence, error)
	CreateSilence(ctx context.Context, sl alertrules.Silence, duration time.Duration) (alertrules.Silence, error)
	ExpireSilence(ctx context.Context, id string) error
}

// ruleClusters is what a save asks of a cluster, as the caller of ctx.
type ruleClusters interface {
	// Known is cluster.ErrNotFound for an id the registry does not hold.
	Known(ctx context.Context, id cluster.ID) error
	// Check runs the rule's query once and reports whether the store's own rules hold an alert of this name.
	Check(ctx context.Context, id cluster.ID, store, expr, name string) (k8s.RuleCheck, bool, error)
	// EventsReadable is nil when the caller may list the events of every namespace.
	EventsReadable(ctx context.Context, id cluster.ID) error
	// Events is the newest Warning events the caller reads, at most max, and how many there are.
	Events(ctx context.Context, id cluster.ID, max int) ([]corev1.Event, int, error)
}

var (
	errRuleClusterDown = errors.New("the cluster is currently unreachable")
	errRuleClusterBusy = errors.New("rate limit exceeded for the cluster")
)

type serviceRuleClusters struct{ h *Handler }

// Known builds the cluster's clients when none are kept. That build is shared and does not end with the caller's time,
// so the wait for it does.
func (c serviceRuleClusters) Known(ctx context.Context, id cluster.ID) error {
	done := make(chan error, 1)
	go func() {
		defer func() {
			if v := recover(); v != nil {
				slog.Error("alert rule cluster lookup panicked", "cluster", id, "panic", v, "stack", string(debug.Stack()))
				done <- errors.New("the cluster could not be read")
			}
		}()
		_, err := c.h.svc.For(ctx, id)
		done <- err
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// turn takes the cluster's turn and books its outcome on the breaker, as the cluster middleware does for a request;
// done ends it.
func (c serviceRuleClusters) turn(ctx context.Context, id cluster.ID) (context.Context, func(), error) {
	admitted, trial := c.h.svc.AdmitToCluster(id)
	start := time.Now()
	if !admitted {
		return nil, nil, errRuleClusterDown
	}
	if !c.h.svc.AllowRequest(id) {
		c.h.svc.TrialAskedNothing(id, trial)
		logTrialEnd(string(id), trial, start, "gave_back")
		return nil, nil, errRuleClusterBusy
	}
	ctx, done := c.h.clusterCalls(cluster.WithID(ctx, id), id, trial, start)
	return ctx, done, nil
}

func (c serviceRuleClusters) EventsReadable(ctx context.Context, id cluster.ID) error {
	ctx, done, err := c.turn(ctx, id)
	if err != nil {
		return err
	}
	defer done()
	return c.h.svc.CheckWarningEventsRead(ctx)
}

func (c serviceRuleClusters) Events(ctx context.Context, id cluster.ID, max int) ([]corev1.Event, int, error) {
	ctx, done, err := c.turn(ctx, id)
	if err != nil {
		return nil, 0, err
	}
	defer done()
	return c.h.svc.PreviewWarningEvents(ctx, max)
}

func (c serviceRuleClusters) Check(ctx context.Context, id cluster.ID, store, expr, name string) (k8s.RuleCheck, bool, error) {
	ctx, done, err := c.turn(ctx, id)
	if err != nil {
		return k8s.RuleCheck{}, false, err
	}
	defer done()
	check, err := c.h.svc.CheckRule(ctx, store, expr)
	if err != nil {
		return check, false, err
	}
	// a store that does not list its rules says nothing about the name, and a save does not wait on that
	same, serr := c.h.svc.StoreHasAlertRule(ctx, check.StoreName, name)
	check.Warnings = sameNameWarnings(check.Warnings, serr)
	return check, same, nil
}

// ownerLocks is which of some users are dormant locked accounts (*alertengine.OwnerLocks).
type ownerLocks interface {
	Locked(ctx context.Context, userIDs []string) map[string]bool
}

// SetAlertOwnerLocks gives the rule list the owners' dormant locks.
func (h *Handler) SetAlertOwnerLocks(o ownerLocks) { h.ownerLocks = o }

// SetAlertEngine gives the handler the rules' database (alerting.mode c).
func (h *Handler) SetAlertEngine(store *alertrules.Store) {
	h.engineStore = store
	h.engineNotify = store
	h.engineClusters = serviceRuleClusters{h}
	h.alertSilenceMax = alerts.LoadConfig().SilenceMaxDuration
}

// alertRefusal is the status that keeps a caller from a cluster's rules, or 0: a cluster they cannot read is not there
// for them, and a grant limited to namespaces has no rules.
func alertRefusal(p auth.TokenPayload, clusterID, writePerm string) int {
	if !p.HasPermissionForCluster(permAlertEngineRead, clusterID) {
		return http.StatusNotFound
	}
	if len(p.Namespaces[clusterID]) > 0 || (writePerm != "" && !p.HasPermissionForCluster(writePerm, clusterID)) {
		return http.StatusForbidden
	}
	return 0
}

// alertScope is the clusters whose rules a caller may read.
func alertScope(p auth.TokenPayload) alertrules.Scope {
	scope := alertrules.Scope{All: p.HasPermission(permAlertEngineRead)}
	for id, ns := range p.Namespaces {
		if len(ns) > 0 {
			scope.Except = append(scope.Except, id)
		}
	}
	for id := range p.Perms {
		if id != "*" && alertRefusal(p, id, "") == 0 {
			scope.Only = append(scope.Only, id)
		}
	}
	slices.Sort(scope.Except)
	slices.Sort(scope.Only)
	return scope
}

func refuseAlert(w http.ResponseWriter, status int) {
	if status == http.StatusNotFound {
		response.Error(w, status, "not found")
		return
	}
	response.Error(w, status, "forbidden: the alert rules of a cluster need a grant of the whole cluster")
}

// alertCaller is the token of the request; false means it was answered.
func alertCaller(w http.ResponseWriter, r *http.Request) (auth.TokenPayload, bool) {
	p, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "unauthorized")
	}
	return p, ok
}

func (h *Handler) alertReady(w http.ResponseWriter) bool {
	if h.engineStore == nil {
		response.Error(w, http.StatusNotFound, "not found")
		return false
	}
	return true
}

// alertListScope is the clusters a list reads: those of the caller, or the one ?cluster= names.
func alertListScope(w http.ResponseWriter, r *http.Request) (alertrules.Scope, bool) {
	p, ok := alertCaller(w, r)
	if !ok {
		return alertrules.Scope{}, false
	}
	if id := r.URL.Query().Get("cluster"); id != "" {
		if !validAlertID(id) {
			refuseAlert(w, http.StatusNotFound)
			return alertrules.Scope{}, false
		}
		if status := alertRefusal(p, id, ""); status != 0 {
			refuseAlert(w, status)
			return alertrules.Scope{}, false
		}
		return alertrules.Scope{Only: []string{id}}, true
	}
	scope := alertScope(p)
	if scope.Empty() {
		refuseAlert(w, http.StatusForbidden)
		return scope, false
	}
	return scope, true
}

// validAlertID keeps what the database cannot hold out of a query.
func validAlertID(id string) bool {
	return id != "" && len(id) <= 200 && utf8.ValidString(id) && !strings.ContainsRune(id, 0)
}

// alertPage reads ?limit= and ?offset=; false means it was answered.
func alertPage(w http.ResponseWriter, r *http.Request) (limit, offset int, ok bool) {
	limit = alertPageDefault
	q := r.URL.Query()
	if s := q.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > alertPageMax {
			response.Error(w, http.StatusBadRequest, fmt.Sprintf("limit is 1 to %d", alertPageMax))
			return 0, 0, false
		}
		limit = n
	}
	if s := q.Get("offset"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 || n > alertOffsetMax {
			response.Error(w, http.StatusBadRequest, fmt.Sprintf("offset is 0 to %d", alertOffsetMax))
			return 0, 0, false
		}
		offset = n
	}
	return limit, offset, true
}

func orEmpty[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}

// ruleView is a rule as the API answers it.
type ruleView struct {
	ID        string          `json:"id"`
	ClusterID string          `json:"cluster_id"`
	Kind      alertrules.Kind `json:"kind"`
	Name      string          `json:"name"`
	StoreName string          `json:"store_name"`
	Expr      string          `json:"expr"`
	// of an event rule
	EventMatch     *alertrules.EventMatch `json:"event_match,omitempty"`
	WindowS        int                    `json:"window_s,omitempty"`
	Threshold      int                    `json:"threshold,omitempty"`
	GroupBy        []string               `json:"group_by,omitempty"`
	ForS           int                    `json:"for_s"`
	KeepFiringForS int                    `json:"keep_firing_for_s"`
	IntervalS      int                    `json:"interval_s"`
	Labels         map[string]string      `json:"labels"`
	Annotations    map[string]string      `json:"annotations"`
	Severity       string                 `json:"severity"`
	NoDataState    string                 `json:"no_data_state"`
	ErrorState     string                 `json:"error_state"`
	Enabled        bool                   `json:"enabled"`
	DisabledReason string                 `json:"disabled_reason,omitempty"`
	OwnerUserID    string                 `json:"owner_user_id"`
	Version        int                    `json:"version"`
	CreatedAt      time.Time              `json:"created_at"`
	UpdatedAt      time.Time              `json:"updated_at"`
	Health         string                 `json:"health,omitempty"`
	LastEvalAt     *time.Time             `json:"last_eval_at,omitempty"`
	LastError      string                 `json:"last_error,omitempty"`
	LastDurationMs int                    `json:"last_duration_ms,omitempty"`
	// of a row of the list
	Firing  *int `json:"firing,omitempty"`
	Pending *int `json:"pending,omitempty"`
	// the owner is a dormant locked account; told to those who may write the cluster's rules only
	OwnerLocked bool `json:"owner_locked,omitempty"`
	// of a row of the list: the policy's contact points do not take this cluster, so its alerts go nowhere
	NoReceiver bool `json:"no_receiver,omitempty"`
}

func viewOfRule(r alertrules.Rule) ruleView {
	v := ruleView{ID: r.ID, ClusterID: r.ClusterID, Kind: r.Kind, Name: r.Name, StoreName: r.StoreName, Expr: r.Expr, ForS: r.ForS,
		KeepFiringForS: r.KeepFiringForS, IntervalS: r.IntervalS, Labels: r.Labels, Annotations: r.Annotations, Severity: r.Severity,
		NoDataState: string(r.NoDataState), ErrorState: string(r.ErrorState), Enabled: r.Enabled, DisabledReason: r.DisabledReason,
		OwnerUserID: r.OwnerUserID, Version: r.Version, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}
	if r.Kind == alertrules.KindEvent {
		v.EventMatch, v.WindowS, v.Threshold, v.GroupBy = &r.EventMatch, r.WindowS, r.Threshold, r.GroupBy
	}
	if v.Labels == nil {
		v.Labels = map[string]string{}
	}
	if v.Annotations == nil {
		v.Annotations = map[string]string{}
	}
	return v
}

func viewOfListed(l alertrules.Listed) ruleView {
	v := viewOfRule(l.Rule)
	v.Health, v.LastEvalAt, v.LastDurationMs = l.Health, l.LastEvalAt, l.LastDurationMs
	// the words may be a store's or a client's, which can name an address
	v.LastError = response.Hidden(l.LastError)
	return v
}

// ruleFields is what a person sets of a rule.
type ruleFields struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	StoreName string `json:"store_name"`
	Expr      string `json:"expr"`
	// what an event rule counts, over how long, from how many, and by what
	EventMatch     *alertrules.EventMatch `json:"event_match"`
	WindowS        int                    `json:"window_s"`
	Threshold      int                    `json:"threshold"`
	GroupBy        []string               `json:"group_by"`
	ForS           int                    `json:"for_s"`
	KeepFiringForS int                    `json:"keep_firing_for_s"`
	IntervalS      int                    `json:"interval_s"`
	Labels         map[string]string      `json:"labels"`
	Annotations    map[string]string      `json:"annotations"`
	Severity       string                 `json:"severity"`
	NoDataState    string                 `json:"no_data_state"`
	ErrorState     string                 `json:"error_state"`
	Enabled        *bool                  `json:"enabled"`
}

// apply writes the fields over r and checks the whole; the cluster's checks come after.
func (f ruleFields) apply(r alertrules.Rule) (alertrules.Rule, error) {
	r.Kind, r.Name, r.StoreName, r.Expr = alertrules.Kind(f.Kind), f.Name, f.StoreName, f.Expr
	r.ForS, r.KeepFiringForS, r.IntervalS = f.ForS, f.KeepFiringForS, f.IntervalS
	r.Labels, r.Annotations, r.Severity = f.Labels, f.Annotations, f.Severity
	r.EventMatch, r.WindowS, r.Threshold, r.GroupBy = alertrules.EventMatch{}, f.WindowS, f.Threshold, f.GroupBy
	if f.EventMatch != nil {
		r.EventMatch = *f.EventMatch
	}
	r.NoDataState, r.ErrorState = alertrules.NoDataState(f.NoDataState), alertrules.ErrorState(f.ErrorState)
	if f.Enabled != nil {
		r.Enabled = *f.Enabled
	}
	r.ApplyDefaults()
	return r, checkRuleToSave(r)
}

func checkRuleToSave(r alertrules.Rule) error {
	if err := alertrules.Validate(r, alertrules.ClusterScope{}); err != nil {
		return err
	}
	for field, pairs := range map[string]map[string]string{"labels": r.Labels, "annotations": r.Annotations} {
		for k, v := range pairs {
			if err := alertrules.CheckExpand(v); err != nil {
				return &alertrules.ValidationError{Field: field + "." + k, Message: err.Error()}
			}
		}
	}
	return nil
}

// ruleFailure is why a line of a save failed: a status, a code for the page and words that name no address.
type ruleFailure struct {
	status int
	code   string
	detail string
}

func refusedLine(status int) *ruleFailure {
	if status == http.StatusNotFound {
		return &ruleFailure{status, "not_found", "not found"}
	}
	return &ruleFailure{status, "forbidden", "forbidden: the caller may not write this cluster's alert rules"}
}

func checkFailure(err error) *ruleFailure {
	status, code := statusForError(err), "check_failed"
	switch {
	case errors.Is(err, cluster.ErrNotFound):
		status, code = http.StatusNotFound, "not_found"
	case errors.Is(err, errRuleClusterDown):
		status, code = http.StatusServiceUnavailable, "unreachable"
	case errors.Is(err, errRuleClusterBusy):
		status, code = http.StatusTooManyRequests, "rate_limit"
	case errors.Is(err, k8s.ErrStoresUnreadable):
		status, code = http.StatusServiceUnavailable, "store"
	case errors.Is(err, k8s.ErrEngineNoStore):
		status, code = http.StatusBadRequest, "store"
	case errors.Is(err, k8s.ErrEngineOtherCluster):
		status, code = http.StatusBadRequest, "other_cluster"
	case errors.Is(err, k8s.ErrRuleEngineAccess):
		status, code = http.StatusBadRequest, "engine_access"
	case errors.Is(err, k8s.ErrEngineTooLarge), errors.Is(err, k8s.ErrTooManySamples):
		status, code = http.StatusBadRequest, "too_large"
	case errors.Is(err, k8s.ErrBadQuery):
		status, code = http.StatusBadRequest, "query"
	case errors.Is(err, k8s.ErrEnginePartial), errors.Is(err, k8s.ErrEngineAnswer):
		status, code = http.StatusBadGateway, "store"
	}
	detail := response.Public(err)
	return &ruleFailure{status, code, detail}
}

func writeFailure(clusterID string, err error) *ruleFailure {
	switch {
	case errors.Is(err, alertrules.ErrExists):
		return &ruleFailure{http.StatusConflict, "name", alertrules.ErrExists.Error()}
	case errors.Is(err, alertrules.ErrLimit):
		return &ruleFailure{http.StatusConflict, "limit", "the cluster holds as many alert rules as it may"}
	case errors.Is(err, alertrules.ErrConflict):
		return &ruleFailure{http.StatusConflict, "version", alertrules.ErrConflict.Error()}
	case errors.Is(err, alertrules.ErrNotFound):
		return &ruleFailure{http.StatusNotFound, "not_found", "not found"}
	}
	slog.Error("alert rule write failed", "cluster", clusterID, "err", err)
	return &ruleFailure{http.StatusInternalServerError, "database", "the rule could not be stored"}
}

// auditRule writes the row of one rule's write: names only, under the rule's cluster.
func (h *Handler) auditRule(r *http.Request, action string, rule alertrules.Rule, failed *ruleFailure) {
	var err error
	if failed != nil {
		// the code alone: the words of a failed check may repeat the expression or name a store
		err = errors.New(failed.code)
	}
	at := r.WithContext(cluster.WithID(r.Context(), cluster.ID(rule.ClusterID)))
	after := map[string]any{"name": shortName(rule.Name), "kind": shortName(string(rule.Kind)), "enabled": rule.Enabled}
	if rule.Kind == alertrules.KindEvent {
		after["event_match"] = matchSummary(rule)
	}
	_ = h.recordAuditWithPayload(at, action, "alert_rule", rule.ID, "", err, nil, audit.MustJSON(after))
}

// matchSummary is what an event rule counts, for its audit row; a refused save's is not checked, so each list and text
// is cut.
func matchSummary(r alertrules.Rule) map[string]any {
	m := r.EventMatch
	short := func(list []string) []string {
		out := make([]string, 0, min(len(list), 10))
		for _, s := range list[:min(len(list), 10)] {
			out = append(out, shortName(s))
		}
		return out
	}
	return map[string]any{"reasons": short(m.Reasons), "types": short(m.Types), "kinds": short(m.Kinds),
		"namespaces": short(m.Namespaces.Include), "exclude_namespaces": short(m.Namespaces.Exclude),
		"involved_names": short(m.InvolvedNames), "message_regex": shortName(m.MessageRegex),
		"window_s": r.WindowS, "threshold": r.Threshold, "group_by": short(r.GroupBy)}
}

// shortName keeps a row's name at a rule's length: a refused save's is not checked.
func shortName(s string) string {
	if utf8.RuneCountInString(s) <= alertrules.MaxNameChars {
		return strings.ToValidUTF8(strings.ReplaceAll(s, "\x00", ""), "")
	}
	return strings.ReplaceAll(string([]rune(s)[:alertrules.MaxNameChars]), "\x00", "")
}

type ruleLine struct {
	ClusterID string   `json:"cluster_id"`
	Status    string   `json:"status"`
	RuleID    string   `json:"rule_id,omitempty"`
	Code      string   `json:"code,omitempty"`
	Detail    string   `json:"detail,omitempty"`
	Warnings  []string `json:"warnings"`
}

// unreached is alertrules.Unreached of the policy and contact points as they are now.
func (h *Handler) unreached(ctx context.Context) (func(string) bool, error) {
	if h.engineNotify == nil {
		return func(string) bool { return false }, nil
	}
	contacts, err := h.engineNotify.ContactPoints(ctx)
	if err != nil {
		return nil, err
	}
	policy, err := h.engineNotify.Policy(ctx)
	if err != nil {
		return nil, err
	}
	return alertrules.Unreached(policy.Tree, contacts), nil
}

// noReceiverWarning is the code of a rule whose cluster no contact point of the policy takes.
const noReceiverWarning = "no_receiver"

// ruleWarnings are what a save says beside its success.
func (h *Handler) ruleWarnings(ctx context.Context, clusterID, name string, check k8s.RuleCheck, sameInCluster bool) []string {
	out := append([]string{}, check.Warnings...)
	switch at, seen, err := h.engineStore.InboxSeen(ctx, clusterID, name); {
	case err != nil:
		slog.WarnContext(ctx, "alert rule save: the alert inbox could not be read for the same name", "cluster", clusterID, "err", err)
		if !slices.Contains(out, sameNameUnchecked) {
			out = append(out, sameNameUnchecked)
		}
	case seen:
		out = append(out, "same_name_inbox:"+at.UTC().Format(time.RFC3339))
	}
	if sameInCluster {
		out = append(out, "same_name_cluster_rule")
	}
	// beside a success: a read that fails says nothing here, and the list reads it again
	if unreached, err := h.unreached(ctx); err == nil && unreached(clusterID) {
		out = append(out, noReceiverWarning)
	}
	return out
}

// ListAlertRules is GET /api/v1/alertengine/rules.
func (h *Handler) ListAlertRules(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	scope, ok := alertListScope(w, r)
	if !ok {
		return
	}
	limit, offset, ok := alertPage(w, r)
	if !ok {
		return
	}
	rules, total, err := h.engineStore.Page(r.Context(), scope, limit, offset)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	ids := make([]string, 0, len(rules))
	for _, l := range rules {
		ids = append(ids, l.ID)
	}
	counts, err := h.engineStore.SeriesCounts(r.Context(), ids)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	locked := h.lockedOwners(r, rules)
	unreached, err := h.unreached(r.Context())
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	items := make([]ruleView, 0, len(rules))
	for _, l := range rules {
		v := viewOfListed(l)
		n := counts[l.ID]
		v.Firing, v.Pending, v.OwnerLocked = &n.Firing, &n.Pending, locked[l.ID]
		v.NoReceiver = unreached(l.ClusterID)
		items = append(items, v)
	}
	response.JSON(w, http.StatusOK, map[string]any{"items": items, "total": total, "limit": limit, "offset": offset})
}

// lockedOwners is the listed rules, by id, whose owner is locked out, of the clusters the caller may write the rules of.
func (h *Handler) lockedOwners(r *http.Request, rules []alertrules.Listed) map[string]bool {
	out := map[string]bool{}
	p, ok := auth.FromContext(r.Context())
	if !ok || h.ownerLocks == nil {
		return out
	}
	var seen []alertrules.Listed
	var owners []string
	for _, l := range rules {
		if l.Enabled && alertRefusal(p, l.ClusterID, permAlertRuleWrite) == 0 {
			seen, owners = append(seen, l), append(owners, l.OwnerUserID)
		}
	}
	locked := h.ownerLocks.Locked(r.Context(), owners)
	for _, l := range seen {
		out[l.ID] = locked[l.OwnerUserID]
	}
	return out
}

// ruleOf is the live rule of the path the caller may read (and write, when writePerm is set); false means it was answered.
func (h *Handler) ruleOf(w http.ResponseWriter, r *http.Request, writePerm string) (alertrules.Listed, auth.TokenPayload, bool) {
	var none alertrules.Listed
	p, ok := alertCaller(w, r)
	if !ok {
		return none, p, false
	}
	id := chi.URLParam(r, "id")
	if !validAlertID(id) {
		refuseAlert(w, http.StatusNotFound)
		return none, p, false
	}
	rule, err := h.engineStore.GetListed(r.Context(), id)
	if errors.Is(err, alertrules.ErrNotFound) {
		refuseAlert(w, http.StatusNotFound)
		return none, p, false
	}
	if err != nil {
		response.InternalError(w, r, err)
		return none, p, false
	}
	// a cluster the caller cannot read is 404 and writes no row; a write refused, a grant limited to namespaces too, does
	if status := alertRefusal(p, rule.ClusterID, writePerm); status != 0 {
		if writePerm != "" && status == http.StatusForbidden {
			h.auditRule(r, "alert.rule.update", rule.Rule, refusedLine(status))
		}
		refuseAlert(w, status)
		return none, p, false
	}
	return rule, p, true
}

// GetAlertRule is GET /api/v1/alertengine/rules/{id}.
func (h *Handler) GetAlertRule(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	rule, _, ok := h.ruleOf(w, r, "")
	if !ok {
		return
	}
	response.JSON(w, http.StatusOK, viewOfListed(rule))
}

// CreateAlertRule is POST /api/v1/alertengine/rules: one rule into each of cluster_ids, each line on its own checks,
// so a failed line leaves the others saved.
func (h *Handler) CreateAlertRule(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClusterIDs []string `json:"cluster_ids"`
		ruleFields
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if !h.alertReady(w) {
		return
	}
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	var ids []string
	for _, id := range req.ClusterIDs {
		if !validAlertID(id) {
			response.Error(w, http.StatusBadRequest, "cluster_ids holds a value that is no cluster id")
			return
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 || len(ids) > alertSaveClusters {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("cluster_ids names 1 to %d clusters", alertSaveClusters))
		return
	}
	rule, invalid := req.apply(alertrules.Rule{Enabled: true})
	if invalid != nil {
		// a caller who may write none of the clusters is told that, not what is wrong with the rule
		if !slices.ContainsFunc(ids, func(id string) bool { return alertRefusal(p, id, permAlertRuleWrite) == 0 }) {
			h.answerSave(w, r, p, ids, rule)
			return
		}
		response.Error(w, http.StatusBadRequest, invalid.Error())
		return
	}
	h.answerSave(w, r, p, ids, rule)
}

// answerSave saves rule into each cluster and answers every line. A rule that did not validate reaches it only for a
// caller refused in every cluster, so no line of it is saved.
func (h *Handler) answerSave(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, ids []string, rule alertrules.Rule) {
	if !rule.Enabled {
		rule.DisabledReason = alertrules.DisabledByUser
	}
	rule.OwnerUserID, rule.CreatedBy = p.UserID, p.UserID
	checked := h.checkEach(r.Context(), p, ids, rule)
	// a caller refused in every cluster writes one row, not one for each id they sent
	refusedAll := !slices.ContainsFunc(ids, func(id string) bool { return alertRefusal(p, id, permAlertRuleWrite) == 0 })
	lines := make([]ruleLine, 0, len(ids))
	var first *ruleFailure
	saved := 0
	for i, id := range ids {
		one := rule
		one.ID, one.ClusterID = uuid.NewString(), id
		stored, warnings, failed := h.createOne(r.Context(), one, checked[i])
		if failed != nil {
			if !refusedAll || i == 0 {
				h.auditRule(r, "alert.rule.create", one, failed)
			}
			lines = append(lines, ruleLine{ClusterID: id, Status: "failed", Code: failed.code, Detail: failed.detail, Warnings: []string{}})
			if first == nil {
				first = failed
			}
			continue
		}
		h.auditRule(r, "alert.rule.create", stored, nil)
		lines = append(lines, ruleLine{ClusterID: id, Status: "created", RuleID: stored.ID, Warnings: warnings})
		saved++
	}
	switch {
	case first == nil:
		response.JSON(w, http.StatusOK, map[string]any{"results": lines})
	case saved > 0:
		response.JSON(w, http.StatusMultiStatus, map[string]any{"results": lines})
	default:
		response.JSON(w, first.status, map[string]any{"results": lines, "code": first.code, "detail": first.detail})
	}
}

// ruleCheck is what one cluster's part of a save was found to be before anything is written.
type ruleCheck struct {
	check  k8s.RuleCheck
	same   bool
	failed *ruleFailure
}

// checkEach refuses or checks each of ids, alertSaveParallel clusters at a time, and answers in the order of ids.
func (h *Handler) checkEach(ctx context.Context, p auth.TokenPayload, ids []string, rule alertrules.Rule) []ruleCheck {
	out := make([]ruleCheck, len(ids))
	slots := make(chan struct{}, alertSaveParallel)
	limit := alertCheckLimit(len(ids))
	var wg sync.WaitGroup
	for i, id := range ids {
		if status := alertRefusal(p, id, permAlertRuleWrite); status != 0 {
			out[i].failed = refusedLine(status)
			continue
		}
		one := rule
		one.ClusterID = id
		slots <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			// no middleware recovers a panic of this goroutine, which would end the server
			defer func() {
				if v := recover(); v != nil {
					slog.Error("alert rule check panicked", "cluster", one.ClusterID, "panic", v)
					out[i].failed = &ruleFailure{http.StatusInternalServerError, "check_failed", "the cluster could not be checked"}
				}
			}()
			out[i].check, out[i].same, out[i].failed = h.checkIn(ctx, one, limit)
		}()
	}
	wg.Wait()
	return out
}

// createOne writes one cluster's rule after its check.
func (h *Handler) createOne(ctx context.Context, rule alertrules.Rule, c ruleCheck) (alertrules.Rule, []string, *ruleFailure) {
	none := alertrules.Rule{}
	if c.failed != nil {
		return none, nil, c.failed
	}
	rule.StoreName = c.check.StoreName
	max := h.cfg.AlertEngineMaxRulesPerCluster
	if max <= 0 {
		max = alertRulesPerClusterDefault
	}
	stored, err := h.engineStore.CreateCapped(ctx, rule, max)
	if err != nil {
		return none, nil, writeFailure(rule.ClusterID, err)
	}
	return stored, h.ruleWarnings(ctx, stored.ClusterID, stored.Name, c.check, c.same), nil
}

// checkIn is the whole check of rule against its cluster, within limit.
func (h *Handler) checkIn(ctx context.Context, rule alertrules.Rule, limit time.Duration) (k8s.RuleCheck, bool, *ruleFailure) {
	checkCtx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	id := cluster.ID(rule.ClusterID)
	var check k8s.RuleCheck
	var same bool
	err := h.engineClusters.Known(checkCtx, id)
	switch {
	case err != nil:
	case rule.Kind == alertrules.KindEvent:
		// the permission GET /events asks, then the cluster's own answer
		if who, ok := auth.FromContext(ctx); !ok || !who.HasPermissionForCluster(auth.PermObjectsRead, rule.ClusterID) {
			return k8s.RuleCheck{}, false, &ruleFailure{http.StatusForbidden, "events_forbidden", "forbidden: an event rule needs permission to read the events of the cluster"}
		}
		if err = h.engineClusters.EventsReadable(checkCtx, id); apierrors.IsForbidden(err) {
			return k8s.RuleCheck{}, false, &ruleFailure{http.StatusForbidden, "events_forbidden", "forbidden: an event rule needs permission to list the events of every namespace of the cluster"}
		}
	default:
		check, same, err = h.engineClusters.Check(checkCtx, id, rule.StoreName, rule.Expr, rule.Name)
	}
	switch {
	case err == nil:
		return check, same, nil
	// the store's errors do not all keep the deadline's, so the context says it
	case ctx.Err() == nil && errors.Is(checkCtx.Err(), context.DeadlineExceeded):
		return k8s.RuleCheck{}, false, &ruleFailure{http.StatusGatewayTimeout, "timeout", "the cluster did not answer the check in time"}
	}
	return k8s.RuleCheck{}, false, checkFailure(err)
}

// saveRule writes a changed rule over old and answers it. Turning a rule on, or changing what it reads or labels,
// makes the caller its owner; a rule that is on is checked against its cluster again first.
func (h *Handler) saveRule(w http.ResponseWriter, r *http.Request, p auth.TokenPayload, old, rule alertrules.Rule, check bool) {
	fail := func(f *ruleFailure) {
		h.auditRule(r, "alert.rule.update", rule, f)
		response.JSON(w, f.status, map[string]any{"code": f.code, "detail": f.detail})
	}
	turnedOn := rule.Enabled && !old.Enabled
	switch {
	case rule.Enabled:
		rule.DisabledReason = ""
	case old.Enabled:
		rule.DisabledReason = alertrules.DisabledByUser
	}
	if turnedOn || rule.Expr != old.Expr || rule.StoreName != old.StoreName || !mapsEqual(rule.Labels, old.Labels) || eventReadChanged(old, rule) {
		rule.OwnerUserID = p.UserID
	}
	var warnings []string
	if check {
		found, same, failed := h.checkIn(r.Context(), rule, alertCheckLimit(1))
		if failed != nil {
			fail(failed)
			return
		}
		rule.StoreName = found.StoreName
		if rule.Name != old.Name {
			warnings = h.ruleWarnings(r.Context(), rule.ClusterID, rule.Name, found, same)
		} else {
			// the name is the rule's own, so nothing about the same name is said
			warnings = slices.DeleteFunc(found.Warnings, func(w string) bool { return w == sameNameUnchecked })
			if unreached, err := h.unreached(r.Context()); err == nil && unreached(rule.ClusterID) {
				warnings = append(warnings, noReceiverWarning)
			}
		}
	}
	stored, err := h.engineStore.Update(r.Context(), rule)
	if err != nil {
		fail(writeFailure(rule.ClusterID, err))
		return
	}
	h.auditRule(r, "alert.rule.update", stored, nil)
	response.JSON(w, http.StatusOK, map[string]any{"rule": viewOfRule(stored), "warnings": orEmpty(warnings)})
}

// eventReadChanged says whether an event rule now counts something else.
func eventReadChanged(old, rule alertrules.Rule) bool {
	return rule.Kind != old.Kind || rule.WindowS != old.WindowS || rule.Threshold != old.Threshold ||
		!slices.Equal(rule.GroupBy, old.GroupBy) || !reflect.DeepEqual(normalMatch(rule.EventMatch), normalMatch(old.EventMatch))
}

// normalMatch reads an empty list as none, as the database gives it back.
func normalMatch(m alertrules.EventMatch) alertrules.EventMatch {
	for _, list := range []*[]string{&m.Reasons, &m.Types, &m.Kinds, &m.Namespaces.Include, &m.Namespaces.Exclude, &m.InvolvedNames} {
		if len(*list) == 0 {
			*list = nil
		}
	}
	return m
}

func mapsEqual(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || w != v {
			return false
		}
	}
	return true
}

// UpdateAlertRule is PUT /api/v1/alertengine/rules/{id}.
func (h *Handler) UpdateAlertRule(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClusterID string `json:"cluster_id"`
		Version   int    `json:"version"`
		ruleFields
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if !h.alertReady(w) {
		return
	}
	old, p, ok := h.ruleOf(w, r, permAlertRuleWrite)
	if !ok {
		return
	}
	if req.ClusterID != "" && req.ClusterID != old.ClusterID {
		response.Error(w, http.StatusBadRequest, "a rule does not move to another cluster")
		return
	}
	rule, err := req.apply(old.Rule)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	rule.Version = req.Version
	h.saveRule(w, r, p, old.Rule, rule, rule.Enabled)
}

// EnableAlertRule is PUT /api/v1/alertengine/rules/{id}/enabled.
func (h *Handler) EnableAlertRule(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Enabled *bool `json:"enabled"`
		Version int   `json:"version"`
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if req.Enabled == nil {
		response.Error(w, http.StatusBadRequest, "enabled is required")
		return
	}
	if !h.alertReady(w) {
		return
	}
	old, p, ok := h.ruleOf(w, r, permAlertRuleWrite)
	if !ok {
		return
	}
	rule := old.Rule
	rule.Enabled, rule.Version = *req.Enabled, req.Version
	if rule.Enabled {
		if err := checkRuleToSave(rule); err != nil {
			response.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		// whoever turns it on is whom the engine checks from here on
		rule.OwnerUserID = p.UserID
	}
	// turning a rule off asks the cluster nothing, so a rule of a cluster that does not answer can still be stopped
	h.saveRule(w, r, p, old.Rule, rule, rule.Enabled)
}

// DeleteAlertRule is DELETE /api/v1/alertengine/rules/{id}?version=N.
func (h *Handler) DeleteAlertRule(w http.ResponseWriter, r *http.Request) {
	if !h.alertReady(w) {
		return
	}
	version, err := strconv.Atoi(r.URL.Query().Get("version"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, "version is required")
		return
	}
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	if !validAlertID(id) {
		refuseAlert(w, http.StatusNotFound)
		return
	}
	rule, err := h.engineStore.GetListed(r.Context(), id)
	if errors.Is(err, alertrules.ErrNotFound) {
		refuseAlert(w, http.StatusNotFound)
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if status := alertRefusal(p, rule.ClusterID, permAlertRuleWrite); status != 0 {
		if status == http.StatusForbidden {
			h.auditRule(r, "alert.rule.delete", rule.Rule, refusedLine(status))
		}
		refuseAlert(w, status)
		return
	}
	if err := h.engineStore.Delete(r.Context(), id, version); err != nil {
		f := writeFailure(rule.ClusterID, err)
		h.auditRule(r, "alert.rule.delete", rule.Rule, f)
		response.JSON(w, f.status, map[string]any{"code": f.code, "detail": f.detail})
		return
	}
	h.auditRule(r, "alert.rule.delete", rule.Rule, nil)
	w.WriteHeader(http.StatusNoContent)
}

// PreviewAlertRule is POST /api/v1/alertengine/rules/preview: the checks of a save against one cluster, and how many
// series the expression gives now. It stores nothing.
func (h *Handler) PreviewAlertRule(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClusterID string `json:"cluster_id"`
		ruleFields
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if !h.alertReady(w) {
		return
	}
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	if !validAlertID(req.ClusterID) {
		response.Error(w, http.StatusBadRequest, "cluster_id is required")
		return
	}
	if status := alertRefusal(p, req.ClusterID, permAlertRuleWrite); status != 0 {
		refuseAlert(w, status)
		return
	}
	rule, err := req.apply(alertrules.Rule{ClusterID: req.ClusterID, Enabled: true})
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	check, same, failed := h.checkIn(r.Context(), rule, alertCheckLimit(1))
	if failed != nil {
		response.JSON(w, failed.status, map[string]any{"code": failed.code, "detail": failed.detail})
		return
	}
	if rule.Kind == alertrules.KindEvent {
		h.previewEventRule(w, r, rule)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"series": check.Series, "store_name": check.StoreName,
		"warnings": h.ruleWarnings(r.Context(), rule.ClusterID, rule.Name, check, same)})
}

// An event of a series writer is updated every half hour or so, so a rule that counts them needs a window this long and
// a threshold this low, or its Preview warns.
const (
	seriesWindowSeconds = 2400
	seriesThreshold     = 2
)

// previewEventRule answers what rule finds among the Warning events the caller can read now: series is the groups it
// makes, events the events it matches.
func (h *Handler) previewEventRule(w http.ResponseWriter, r *http.Request, rule alertrules.Rule) {
	ctx, cancel := context.WithTimeout(r.Context(), alertCheckLimit(1))
	defer cancel()
	events, total, err := h.engineClusters.Events(ctx, cluster.ID(rule.ClusterID), eventsLimitMax)
	if err != nil {
		f := checkFailure(err)
		response.JSON(w, f.status, map[string]any{"code": f.code, "detail": f.detail})
		return
	}
	matched, groups, series, err := alertengine.EventPreview(rule, events)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	warnings := h.ruleWarnings(r.Context(), rule.ClusterID, rule.Name, k8s.RuleCheck{}, false)
	if series && (rule.WindowS < seriesWindowSeconds || rule.Threshold > seriesThreshold) {
		warnings = append(warnings, "series_events")
	}
	if total > len(events) {
		warnings = append(warnings, "events_incomplete")
	}
	response.JSON(w, http.StatusOK, map[string]any{"series": groups, "events": matched, "store_name": "", "warnings": warnings})
}

// AlertRuleCount is GET /internal/clusters/{id}/alert-rule-count?store=&default=true, for auth-service's audit row of a
// change to a cluster's store.
func (h *Handler) AlertRuleCount(w http.ResponseWriter, r *http.Request) {
	p, ok := alertCaller(w, r)
	if !ok {
		return
	}
	if !p.HasPermission(auth.PermClustersUpdate) {
		response.Error(w, http.StatusForbidden, "forbidden: requires "+auth.PermClustersUpdate+" permission")
		return
	}
	if !h.alertReady(w) {
		return
	}
	id, store := chi.URLParam(r, "id"), r.URL.Query().Get("store")
	if !validAlertID(id) || !validAlertID(store) {
		response.Error(w, http.StatusBadRequest, "a cluster and a store are required")
		return
	}
	n, err := h.engineStore.CountByStore(r.Context(), id, store, r.URL.Query().Get("default") == "true")
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]int{"alert_rules": n})
}

// sameNameUnchecked: a rule or an alert of the same name could not be looked for.
const sameNameUnchecked = "same_name_unchecked"

// sameNameWarnings is what a save says when it could not look for a rule of the same name. A store that serves no rules
// list says nothing about names, and saves there do not warn.
func sameNameWarnings(warnings []string, err error) []string {
	if err != nil && !errors.Is(err, k8s.ErrPrometheusNotServed) {
		warnings = append(warnings, sameNameUnchecked)
	}
	return warnings
}
