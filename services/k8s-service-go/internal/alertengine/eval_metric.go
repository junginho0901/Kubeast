package alertengine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"log/slog"
	"maps"
	"runtime/debug"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

type txn = pgx.Tx

const (
	queryMost    = 15 * time.Second
	lateTurns    = 3
	lateSlack    = time.Minute
	valuesEvery  = 5 * time.Minute
	lateDelay    = 30 * time.Second
	checkQuery   = "vector(1)"
	defaultStore = "default"
	// retryAfter is how soon a failed rule whose turns are longer is evaluated again.
	retryAfter = time.Minute
)

func interval(r alertrules.Rule) time.Duration {
	return time.Duration(max(r.IntervalS, alertrules.MinInterval)) * time.Second
}

// offset spreads the rules of one interval over it.
func offset(r alertrules.Rule) time.Duration {
	h := fnv.New64a()
	key := r.ID
	if r.Kind == alertrules.KindEvent {
		// the event rules of a cluster turn together, so that one read serves them
		key = "events\x00" + r.ClusterID
	}
	h.Write([]byte(key))
	return time.Duration(h.Sum64() % uint64(interval(r)/time.Second) * uint64(time.Second))
}

// lastSlot is the latest turn of the rule that is not after now.
func lastSlot(r alertrules.Rule, now time.Time) time.Time {
	return now.Add(-offset(r)).Truncate(interval(r)).Add(offset(r))
}

func firstSlot(r alertrules.Rule, now time.Time) time.Time {
	if at := lastSlot(r, now); !at.Before(now) {
		return at
	}
	return lastSlot(r, now).Add(interval(r))
}

// storeName is what alerts and messages call a rule's store: its registered name, never an address.
func storeName(r alertrules.Rule) string {
	if r.StoreName == "" {
		return defaultStore
	}
	return r.StoreName
}

// labelOf is what a rule's alerts call where it reads.
func labelOf(r alertrules.Rule) string {
	if r.Kind == alertrules.KindEvent {
		return StoreLabelEvents
	}
	return storeName(r)
}

// tick starts the rules whose turn has come and marks those whose evaluation is too long in coming.
func (s *session) tick(now time.Time) {
	defer s.tickedAt.Store(now.UnixNano())
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.rules {
		if r.busy && !r.late && !r.written && now.Sub(r.due) > lateTurns*interval(r.rule)+lateSlack {
			r.late = true
			s.wg.Add(1)
			go s.markLate(r, r.rule, r.clusterName)
		}
		if now.Before(r.next) {
			continue
		}
		due := r.next
		r.next = lastSlot(r.rule, now).Add(interval(r.rule))
		if r.busy {
			s.miss(r.store)
			continue
		}
		r.busy, r.late, r.written, r.due = true, false, false, due
		s.wg.Add(1)
		go s.dispatch(r, r.rule, r.clusterName)
	}
}

// miss counts a turn that gave no evaluation; the caller holds mu.
func (s *session) miss(store string) {
	s.missed++
	s.e.metrics.missed.WithLabelValues(store).Inc()
}

// done frees the rule for its next turn.
func (s *session) done(r *ruleRun) {
	s.mu.Lock()
	r.busy = false
	s.mu.Unlock()
	s.wg.Done()
}

// dispatch queues one evaluation behind those of the same store; a rule with no store to read waits for no one.
func (s *session) dispatch(r *ruleRun, rule alertrules.Rule, clusterName string) {
	ctx := engineContext(s.jobs, rule.ClusterID)
	var store k8s.EngineStore
	var err error
	if rule.Kind == alertrules.KindEvent {
		store.Label = StoreLabelEvents
	} else {
		store, err = s.storeOf(ctx, rule)
	}
	job := func() {
		defer s.done(r)
		// one rule's panic must not stop the engine, which the next leader would then meet too
		defer func() {
			if p := recover(); p != nil {
				slog.Error("alert engine: an evaluation panicked", "rule", rule.ID, "panic", p, "stack", string(debug.Stack()))
			}
		}()
		s.evaluate(ctx, r, rule, clusterName, store, err)
	}
	if err != nil {
		job()
		return
	}
	s.mu.Lock()
	r.store = store.Label
	s.mu.Unlock()
	if rule.Kind == alertrules.KindEvent {
		// one at a time a cluster: its event rules share a read
		s.eventLimit.Submit(rule.ClusterID, rule.ClusterID, job)
		return
	}
	s.limit.Submit(store.LimitKey, rule.ClusterID, job)
}

// storeOf is the store the rule asks. It runs before the job and its recover, so a panic here becomes a store that could
// not be read: nothing was asked.
func (s *session) storeOf(ctx context.Context, rule alertrules.Rule) (store k8s.EngineStore, err error) {
	defer func() {
		if p := recover(); p != nil {
			slog.Error("alert engine: reading which store a rule asks panicked", "rule", rule.ID, "panic", p, "stack", string(debug.Stack()))
			err = fmt.Errorf("%w: reading which store the rule asks panicked", k8s.ErrStoresUnreadable)
		}
	}()
	return s.e.reader.EngineStore(ctx, rule.StoreName)
}

// markLate records that a rule has not been evaluated for too long; it asks no store.
func (s *session) markLate(r *ruleRun, rule alertrules.Rule, clusterName string) {
	defer s.wg.Done()
	now := s.now()
	s.commit(s.jobs, r, rule, now, EvalResult{StoreLabel: labelOf(rule), ClusterName: clusterName,
		Failure: &Failure{Class: FailureLate, Message: "the rule was not evaluated in time: the metrics store is slow or too many rules wait for it"}}, 0)
}

// evaluate checks the rule's owner, asks the store and writes what came of it.
func (s *session) evaluate(ctx context.Context, r *ruleRun, rule alertrules.Rule, clusterName string, store k8s.EngineStore, storeErr error) {
	if ctx.Err() != nil {
		return
	}
	// The turn it runs for is the latest one, however long it waited; one between turns, a passed one made up or a
	// failed one tried again, asks about now.
	at := lastSlot(rule, s.now())
	s.mu.Lock()
	between := r.due.After(at)
	s.mu.Unlock()
	if between {
		at = s.now().Truncate(time.Second)
	}
	res := EvalResult{StoreLabel: labelOf(rule), ClusterName: clusterName}

	// Without the owner's answer the store is not asked.
	owner, err := s.e.owners.Owner(ctx, rule.OwnerUserID)
	if err != nil {
		res.Failure = &Failure{Class: FailureOwnerCheck, Message: err.Error()}
		s.commit(ctx, r, rule, at, res, 0)
		return
	}
	if reason := judgeOwner(rule, owner); reason != "" {
		s.suspend(ctx, r, rule, clusterName, reason)
		return
	}
	if rule.Kind == alertrules.KindEvent {
		read := s.eventResult(ctx, rule, clusterName, at, between)
		if ctx.Err() == nil {
			s.commit(ctx, r, rule, at, read, 0)
		}
		return
	}
	if storeErr != nil {
		res.Failure = failureOf(storeErr)
		s.commit(ctx, r, rule, at, res, 0)
		return
	}

	granted := k8s.EngineOwner{ClusterID: rule.ClusterID, Granted: true}
	series, took, err := s.query(ctx, granted, rule, store, at)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		res.Failure = failureOf(err)
	} else {
		room := annotationRoom(len(series))
		out, shortened := results(rule, series, store.ClusterValue, clusterName, room)
		// the labels of the store's series are never cut; past this the rule fails
		switch {
		case labelBytes(out) > k8s.EngineAnswerMaxBytes:
			res.Failure = &Failure{Class: FailureLimit, Message: fmt.Sprintf("the labels of the series, with the rule's, come to more than %d MiB: keep fewer labels in the result, with sum by (…) for one", k8s.EngineAnswerMaxBytes>>20)}
		default:
			res.Series = out
			if shortened {
				res.Note = fmt.Sprintf("annotations were cut to %d bytes an alert: the rule returns %d series", room, len(series))
			}
		}
	}
	s.commit(ctx, r, rule, at, res, took)
}

var errBreakerOpen = errors.New("the metrics store is not answering: queries to it are held back")

// query asks the store the rule's expression, unless the store's breaker holds it back.
func (s *session) query(ctx context.Context, owner k8s.EngineOwner, rule alertrules.Rule, store k8s.EngineStore, at time.Time) ([]k8s.PrometheusInstantSeries, time.Duration, error) {
	key := store.BreakerKey
	// took is the store's time alone, without the wait for the query rate
	ask := func(expr string, ts time.Time, most int) (series []k8s.PrometheusInstantSeries, took time.Duration, err error) {
		if err := s.rate.Wait(ctx); err != nil {
			return nil, 0, err
		}
		limited, cancel := context.WithTimeout(ctx, min(interval(rule)/2, queryMost))
		defer cancel()
		start := time.Now()
		series, err = s.e.reader.EngineQuery(limited, owner, rule.StoreName, expr, ts, most)
		took = time.Since(start)
		if err != nil && errors.Is(limited.Err(), context.DeadlineExceeded) {
			err = fmt.Errorf("%w: %w", context.DeadlineExceeded, err)
		}
		return series, took, err
	}
	// a query no rule wrote says whether the store answers at all
	check := func() bool {
		_, _, err := ask(checkQuery, at, 0)
		s.breakers.Probed(key, err == nil, s.now())
		open := 0.0
		if err != nil {
			open = 1
		}
		s.e.metrics.breakerOpen.WithLabelValues(store.Label).Set(open)
		return err == nil
	}
	switch s.breakers.Before(key, s.now()) {
	case gateOpen:
		return nil, 0, errBreakerOpen
	case gateProbe:
		if !check() {
			return nil, 0, errBreakerOpen
		}
	}

	ts := at.Add(-s.delay(ctx, rule, store))
	series, took, err := ask(rule.Expr, ts, 0)
	s.e.metrics.query.Observe(took.Seconds())
	// a query cut with the session says nothing of the store
	if ctx.Err() == nil {
		s.limit.Slow(store.LimitKey, slowAnswer(took, err))
	}
	switch {
	case err == nil:
		s.breakers.Succeeded(key)
	case errors.Is(err, k8s.ErrPrometheusUpstream) || errors.Is(err, context.DeadlineExceeded):
		if s.breakers.Failed(key) {
			check()
		}
	}
	return series, took, err
}

// delay is how far back the rule's query looks, so that samples still on their way are not read as missing.
func (s *session) delay(ctx context.Context, rule alertrules.Rule, store k8s.EngineStore) time.Duration {
	if s.e.cfg.EvalDelay != nil {
		return *s.e.cfg.EvalDelay
	}
	if store.External {
		return lateDelay
	}
	s.delayedMu.Lock()
	d, asked := s.delayed[store.BreakerKey]
	s.delayedMu.Unlock()
	if !asked || !d.known && s.e.now().Sub(d.at) >= delayAskAgain {
		limited, cancel := context.WithTimeout(ctx, min(interval(rule)/2, queryMost))
		defer cancel()
		d.late, d.known = s.e.reader.EngineStoreDelayed(limited, rule.StoreName)
		d.at = s.e.now()
		s.delayedMu.Lock()
		s.delayed[store.BreakerKey] = d
		s.delayedMu.Unlock()
	}
	// a store that did not say is read as a late one, so that samples on their way are not read as gone
	if d.late || !d.known {
		return lateDelay
	}
	return 0
}

// delayedStore is what a store said of taking samples in late.
type delayedStore struct {
	late, known bool
	at          time.Time
}

// delayAskAgain is how long after a store did not say it is asked again.
const delayAskAgain = time.Minute

// failureOf sorts a failed read; the message carries no address.
func failureOf(err error) *Failure {
	class := FailureQuery
	switch {
	case errors.Is(err, errBreakerOpen):
		class = FailureBreaker
	case errors.Is(err, k8s.ErrEngineNoStore), errors.Is(err, k8s.ErrStoresUnreadable):
		class = FailureStoreGone
	case errors.Is(err, k8s.ErrEngineOtherCluster):
		class = FailureOtherCluster
	case errors.Is(err, k8s.ErrEnginePartial):
		class = FailurePartial
	case errors.Is(err, k8s.ErrEngineTooLarge), errors.Is(err, k8s.ErrTooManySamples):
		class = FailureLimit
	case errors.Is(err, context.DeadlineExceeded):
		class = FailureTimeout
	case apierrors.IsForbidden(err) && strings.Contains(err.Error(), "cannot impersonate"):
		return &Failure{Class: FailureProxyForbidden, Message: "the cluster refused Kubeast's impersonation of the alert engine: apply the RBAC of scripts/render-target-rbac.sh: " + response.Public(err)}
	case apierrors.IsForbidden(err):
		return &Failure{Class: FailureProxyForbidden, Message: "the cluster refused the read of the metrics Service: list it under viewerProxyServices with alertEngine: true and apply scripts/render-target-rbac.sh: " + response.Public(err)}
	}
	return &Failure{Class: class, Message: response.Public(err)}
}

// results makes the series of a rule out of the store's answer, the annotations of each together no longer than room
// bytes; shortened says one was cut for that.
func results(rule alertrules.Rule, series []k8s.PrometheusInstantSeries, clusterValue, clusterName string, room int) (out []Series, shortened bool) {
	out = make([]Series, 0, len(series))
	for _, in := range series {
		labels := map[string]string{}
		for k, v := range in.Metric {
			if text, ok := v.(string); ok {
				labels[k] = text
			}
		}
		data := alertrules.ExpandData{Labels: labels, ExternalLabels: map[string]string{alertrules.LabelCluster: clusterName}, Value: in.Value}
		own := expandAll(rule.Labels, data, alertrules.MaxLabelBytes)
		annotations, one := expandAnnotations(rule.Annotations, data, room)
		shortened = shortened || one
		out = append(out, Series{
			Labels:      BuildLabels(rule, labels, own, clusterValue, clusterName),
			Value:       in.Value,
			Annotations: annotations,
		})
	}
	return out, shortened
}

// annotationRoom is the bytes the annotations of one alert may take in an evaluation of so many series: their values
// together at most 1 MiB. In steps, so that a series more or less does not change every text.
func annotationRoom(series int) int {
	switch {
	case series <= 128:
		return alertrules.MaxAnnotationBytes
	case series <= 256:
		return 4 << 10
	case series <= 512:
		return 2 << 10
	}
	return 1 << 10
}

const ellipsis = "…"

// expandAnnotations expands the templates and shares room bytes between them: a text shorter than its share stays
// whole and leaves the rest to the longer ones; a cut one ends with an ellipsis, and none is left empty.
func expandAnnotations(templates map[string]string, data alertrules.ExpandData, room int) (out map[string]string, shortened bool) {
	out = make(map[string]string, len(templates))
	for name, text := range templates {
		out[name] = alertrules.Expand(text, data)
	}
	return out, shareRoom(out, room)
}

// shareRoom cuts the texts of m so that together they take at most room bytes: the shorter ones stay whole and leave
// the rest to the longer ones.
func shareRoom(m map[string]string, room int) (shortened bool) {
	names := slices.SortedFunc(maps.Keys(m), func(a, b string) int {
		return cmp.Or(cmp.Compare(len(m[a]), len(m[b])), cmp.Compare(a, b))
	})
	for i, name := range names {
		if share := room / (len(names) - i); len(m[name]) > share {
			m[name], shortened = ellipsize(m[name], share), true
		}
		room -= len(m[name])
	}
	return shortened
}

// ellipsize is s cut, between characters, to end with an ellipsis within n bytes.
func ellipsize(s string, n int) string {
	n = max(0, n-len(ellipsis))
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n] + ellipsis
}

// labelBytes is what the labels of the series take together.
func labelBytes(series []Series) (n int) {
	for _, one := range series {
		n += textBytes(one.Labels)
	}
	return n
}

// expandAll expands the templates in the order of their names, the values together no longer than room bytes.
func expandAll(templates map[string]string, data alertrules.ExpandData, room int) map[string]string {
	out := make(map[string]string, len(templates))
	for _, name := range slices.Sorted(maps.Keys(templates)) {
		v := alertrules.Expand(templates[name], data)
		if len(v) > room {
			v = cut(v, room/4)
		}
		room -= min(room, len(v))
		out[name] = v
	}
	return out
}

var errCapped = errors.New("too many alerts")

// maxActiveBytes is what the labels and annotations of a rule's active instances may grow to: they are all read for
// every evaluation.
const maxActiveBytes = 8 << 20

// activeBytes is what the labels and annotations of the active instances take together.
func activeBytes(instances []Instance) (n int) {
	for _, in := range instances {
		if in.Phase != PhaseNormal {
			n += textBytes(in.Labels) + textBytes(in.Annotations)
		}
	}
	return n
}

// commit runs the state machine on what is stored and writes it, unless the rule changed or another evaluator took over.
func (s *session) commit(ctx context.Context, r *ruleRun, rule alertrules.Rule, now time.Time, res EvalResult, took time.Duration) {
	r.write.Lock()
	defer r.write.Unlock()
	lateMark := res.Failure != nil && res.Failure.Class == FailureLate
	if lateMark {
		// the evaluation may have been written while the mark waited for its turn
		s.mu.Lock()
		still := r.busy && r.late && !r.written
		s.mu.Unlock()
		if !still {
			return
		}
	}
	var next State
	var held, before int
	var changes []Change
	reserved := false
	err := s.e.db.forRule(ctx, s.epoch, rule, func(tx txn) error {
		prev, err := LoadState(ctx, tx, rule.ID)
		if err != nil {
			return err
		}
		next, changes = Step(rule, prev, res, now)
		before, held = active(prev.Instances), active(next.Instances)
		var refused error
		if res.Failure == nil && next.Health.ConsecutiveErrors == 0 {
			since := now.Add(-newAlertsWindow)
			if rule.UpdatedAt.After(since) {
				since = rule.UpdatedAt // an edited rule is counted from its edit
			}
			started, err := newAlerts(ctx, tx, rule.ID, changes, since)
			if err != nil {
				return err
			}
			if started > maxNewAlerts {
				refused = fmt.Errorf("%w: more than %d new alerts within %d minutes: keep labels that change every time out of the result, with sum by (…) for one", errCapped, maxNewAlerts, int(newAlertsWindow.Minutes()))
			}
		}
		// keep_firing_for holds label sets over many turns; one that does not grow is let be
		if refused == nil && res.Failure == nil {
			if n := activeBytes(next.Instances); n > maxActiveBytes && n > activeBytes(prev.Instances) {
				refused = fmt.Errorf("%w: the alerts this rule holds come to more than %d MiB: shorten keep_firing_for or keep fewer labels, with sum by (…) for one", errCapped, maxActiveBytes>>20)
			}
		}
		if refused == nil {
			refused = s.reserve(rule, before, held)
		}
		if refused != nil {
			capped := res
			capped.Series, capped.Unknown, capped.Failure = nil, nil, &Failure{Class: FailureLimit, Message: refused.Error()}
			next, changes = Step(rule, prev, capped, now)
			held = active(next.Instances)
			s.count(rule, held)
		}
		reserved = true
		next.Health.Duration = took
		// what failed the evaluation, a cap among them, is not written over by what it only left out
		if next.Health.LastError == "" {
			note := templateFailure(res.Series)
			if note == "" {
				note = res.Note
			}
			next.Health.LastError = cut(note, maxErrorChars)
		}
		if err := SaveState(ctx, tx, rule.ID, next); err != nil {
			return err
		}
		if now.Sub(r.valuesAt) >= valuesEvery {
			if err := writeValues(ctx, tx, rule.ID, next.Instances); err != nil {
				return err
			}
		}
		return writeHistory(ctx, tx, rule, changes)
	})
	if err != nil {
		if reserved {
			s.count(rule, before)
		}
		s.fenced(err)
		if errors.Is(err, errStale) {
			s.noteWrite(err, lateMark)
		}
		if !errors.Is(err, errStale) && !errors.Is(err, ErrFenced) && ctx.Err() == nil {
			slog.Warn("alert engine: an evaluation was not written", "rule", rule.ID, "error", err)
			s.noteWrite(err, lateMark)
			s.mu.Lock()
			s.miss(r.store)
			// a rule with long turns is tried again soon
			if again := s.now().Add(retryAfter); interval(rule) > retryAfter && again.Before(r.next) {
				r.next = again
			}
			s.mu.Unlock()
		}
		return
	}
	s.noteWrite(nil, lateMark)
	s.e.emit(changes)
	if !lateMark {
		s.mu.Lock()
		r.written = true
		// a rule with long turns is not left unseen for one of them by a failure
		if again := s.now().Add(retryAfter); next.Health.ConsecutiveErrors > 0 && interval(rule) > retryAfter && again.Before(r.next) {
			r.next = again
		}
		s.mu.Unlock()
	}
	if now.Sub(r.valuesAt) >= valuesEvery {
		r.valuesAt = now
	}
	result := string(next.Health.Health)
	if res.Failure != nil {
		result = string(HealthError)
	}
	s.e.metrics.evaluations.WithLabelValues(result).Inc()
}

// templateFailure is what a label or annotation template that could not be expanded says, "" when all could.
func templateFailure(series []Series) string {
	for _, one := range series {
		for _, m := range []map[string]string{one.Labels, one.Annotations} {
			for _, name := range slices.Sorted(maps.Keys(m)) {
				if strings.HasPrefix(m[name], "<error expanding template: ") {
					return "the template of " + name + " was not expanded: " + m[name]
				}
			}
		}
	}
	return ""
}

// reserve takes the room a rule's new alerts need, under the caps of its cluster and of the install.
func (s *session) reserve(rule alertrules.Rule, before, held int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if held > before {
		all, mine := held, held
		for id, n := range s.counts {
			if id == rule.ID {
				continue
			}
			all += n
			if s.of[id] == rule.ClusterID {
				mine += n
			}
		}
		switch {
		case all > s.e.cfg.MaxInstances:
			return fmt.Errorf("%w: the install holds at most %d", errCapped, s.e.cfg.MaxInstances)
		case mine > s.e.cfg.MaxPerCluster:
			return fmt.Errorf("%w: one cluster holds at most %d", errCapped, s.e.cfg.MaxPerCluster)
		}
	}
	s.counts[rule.ID], s.of[rule.ID] = held, rule.ClusterID
	return nil
}

// suspend disables a rule its owner can no longer hold and ends its alerts, in one transaction.
func (s *session) suspend(ctx context.Context, r *ruleRun, rule alertrules.Rule, clusterName, reason string) {
	r.write.Lock()
	defer r.write.Unlock()
	var held int
	stopped := false
	err := s.e.db.fenced(ctx, s.epoch, func(tx txn) error {
		ok, err := disable(ctx, tx, rule, reason)
		if err != nil || !ok {
			return err
		}
		state, err := LoadState(ctx, tx, rule.ID)
		if err != nil {
			return err
		}
		var changes []Change
		state.Instances, changes = Suspend(rule, clusterName, reason, state.Instances, s.now())
		held, stopped = active(state.Instances), true
		if err := SaveState(ctx, tx, rule.ID, state); err != nil {
			return err
		}
		return writeHistory(ctx, tx, rule, changes)
	})
	if err != nil {
		s.fenced(err)
		slog.Warn("alert engine: could not suspend a rule", "rule", rule.ID, "error", err)
		return
	}
	if !stopped {
		return
	}
	s.count(rule, held)
	s.mu.Lock()
	delete(s.rules, rule.ID)
	s.mu.Unlock()

	after, _ := json.Marshal(map[string]string{"name": rule.Name, "reason": reason, "owner_user_id": rule.OwnerUserID})
	rec := audit.Record{Service: audit.ServiceK8s, Action: "alert.rule.suspend", ActorUserID: auth.UserAlertEngine,
		TargetType: "alert_rule", TargetID: rule.ID, Cluster: rule.ClusterID, After: after}
	if _, err := s.e.audit.Write(context.WithoutCancel(ctx), rec); err != nil {
		slog.Error("alert engine: a suspended rule is not in the audit log", "rule", rule.ID, "error", err)
	}
}
