package alertengine

// What is handed on as it is, apart from the policy: every alert to the Alertmanager contact points, on a timer of its
// own, and to Kubeast's alert inbox when it starts or ends and then once an hour. Both are worked out from the database,
// so a failed send is made again. The inbox keeps its own memory of what it told: an end it did not take is held until
// it does, and after a restart ai-service closes the old row when the same alert starts anew.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/notify"
)

const (
	inboxPath = "/internal/alerts/engine"
	// inboxAgain is how often a firing alert is told to the inbox again: it shows one not heard of as stale.
	inboxAgain = time.Hour
	// inboxPerRequest and inboxRequestBytes keep a request under ai-service's cap of 1 MiB.
	inboxPerRequest   = 100
	inboxRequestBytes = 512 << 10
	sinkInbox         = "inbox"
)

// forwardMark is what decides whether an alert is told to the inbox again.
type forwardMark struct {
	Fingerprint string
	Name        string
	Firing      bool
	StartsAt    time.Time
}

type inboxSent struct {
	firing   bool
	startsAt time.Time
	at       time.Time
	// last is the alert as it was told while firing, and ended as it was read once it had resolved.
	last, ended *alert
}

type amState struct {
	version int
	next    time.Time
	wait    time.Duration
	// told is the firing alerts of the last send that worked and failed whether the last did not.
	told   string
	failed bool
}

// forwarder is one session's handing on. mu guards busy, am, sent and the inbox's wait; senders belong to the loop.
type forwarder struct {
	s       *session
	rec     *notifier
	senders map[string]madeSender
	// marks are every alert firing or lately resolved; load gives those in full, of the fingerprints or all of them.
	marks   func(ctx context.Context, now time.Time) ([]forwardMark, error)
	load    func(ctx context.Context, now time.Time, only []string) ([]alert, error)
	notices func(ctx context.Context) ([]alert, error)
	post    func(ctx context.Context, clusterID string, body []byte) error

	mu   sync.Mutex
	busy map[string]bool
	am   map[string]amState
	sent map[string]inboxSent
	// held are ends the inbox was not told while the database still had them, at most heldMax.
	held      []alert
	heldMax   int
	inboxNext time.Time
	inboxWait time.Duration
	wg        sync.WaitGroup
}

func newForwarder(s *session) *forwarder {
	f := &forwarder{s: s, rec: newNotifier(s), senders: map[string]madeSender{}, busy: map[string]bool{}, am: map[string]amState{},
		sent: map[string]inboxSent{}, heldMax: s.e.cfg.MaxInstances}
	f.marks = func(ctx context.Context, now time.Time) ([]forwardMark, error) { return s.e.db.forwardMarks(ctx, now) }
	f.load = func(ctx context.Context, now time.Time, only []string) ([]alert, error) {
		return s.e.db.forwardAlerts(ctx, now, only)
	}
	f.notices = func(ctx context.Context) ([]alert, error) {
		rules, err := s.e.rules.ListAll(ctx)
		if err != nil {
			return nil, err
		}
		own, _ := s.ownAlerts(rules)
		return own, nil
	}
	if s.e.cfg.InboxURL != "" {
		// the installer wrote this address: no allow list of contact points stands in its way
		client := noRedirectClient(installerRule)
		f.post = func(ctx context.Context, clusterID string, body []byte) error {
			return postJSON(ctx, client, strings.TrimRight(s.e.cfg.InboxURL, "/")+inboxPath+"?cluster="+url.QueryEscape(clusterID), body,
				map[string]string{internalauth.Header: s.e.cfg.InternalToken}, s.e.now)
		}
	}
	return f
}

// run hands on at once, then every Flush, until ctx ends, and returns when the sends under way have ended.
func (f *forwarder) run(ctx context.Context) {
	defer f.wg.Wait()
	tick := time.NewTicker(f.s.e.cfg.Flush)
	defer tick.Stop()
	for {
		func() {
			defer recovered("a handing on of alerts")
			contacts, err := f.s.e.rules.ContactPoints(ctx)
			if err != nil {
				if ctx.Err() == nil {
					slog.Warn("alert engine: could not read the contact points", "error", err)
				}
				return
			}
			f.turn(ctx, f.s.now(), contacts)
		}()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// turn starts what is due.
func (f *forwarder) turn(ctx context.Context, now time.Time, contacts []alertrules.ContactPoint) {
	f.alertmanagers(ctx, now, contacts)
	f.inbox(ctx, now)
}

func (f *forwarder) alertmanagers(ctx context.Context, now time.Time, contacts []alertrules.ContactPoint) {
	var due []alertrules.ContactPoint
	live := map[string]bool{}
	f.mu.Lock()
	for _, c := range contacts {
		if c.Kind != kindAlertmanager || c.Watchdog {
			continue
		}
		live[c.ID] = true
		if state := f.am[c.ID]; !f.busy[c.ID] && (state.version != c.Version || !now.Before(state.next)) {
			due = append(due, c)
		}
	}
	for id := range f.am {
		if !live[id] {
			delete(f.am, id)
			delete(f.senders, id)
		}
	}
	f.mu.Unlock()
	if len(due) == 0 || !f.s.e.holds() {
		return
	}
	alerts, err := f.load(ctx, now, nil)
	if err != nil {
		slog.Warn("alert engine: could not read the alerts for Alertmanager", "error", err)
		return
	}
	own, err := f.notices(ctx)
	if err != nil {
		slog.Warn("alert engine: could not read the rules' own notices", "error", err)
	}
	for _, a := range own {
		if a.Firing && !a.Held {
			alerts = append(alerts, a)
		}
	}
	// built once and shared: every contact point's send reads the same maps
	made := make([]postableAlert, len(alerts))
	for i, a := range alerts {
		made[i] = postable(a, now)
	}
	// Alertmanager tells alerts apart by their labels alone, so an end with the labels of a firing alert (a rule made
	// again under its name) would end that one: it is left out
	ends := make([]string, len(alerts))
	for i, a := range alerts {
		made[i].Annotations[annotationFingerprint] = a.ClusterID + "/" + a.Fingerprint
		ends[i] = labelsKey(made[i].Labels)
	}
	for _, c := range due {
		var out []postableAlert
		var firing []string
		fires := map[string]bool{}
		for i, a := range alerts {
			if a.Firing && c.Takes(a.ClusterID) {
				fires[ends[i]] = true
			}
		}
		for i, a := range alerts {
			if !c.Takes(a.ClusterID) || !a.Firing && fires[ends[i]] {
				continue
			}
			out = append(out, made[i])
			if a.Firing {
				firing = append(firing, a.Fingerprint)
			}
		}
		slices.Sort(firing)
		f.sendAM(ctx, now, c, out, hashOf(strings.Join(firing, ",")))
	}
}

func (f *forwarder) sendAM(ctx context.Context, now time.Time, c alertrules.ContactPoint, alerts []postableAlert, digest string) {
	f.mu.Lock()
	state := f.am[c.ID]
	if state.version != c.Version {
		state = amState{version: c.Version}
	}
	// a turn comes every Flush: half of one early keeps the period at amEvery
	state.next = now.Add(amEvery - f.s.e.cfg.Flush/2)
	f.am[c.ID] = state
	if len(alerts) == 0 {
		f.mu.Unlock()
		return
	}
	f.busy[c.ID] = true
	f.mu.Unlock()

	made, ok := f.senders[c.ID]
	var err error
	if !ok || made.version != c.Version {
		var s sender
		if s, err = f.s.e.newSender(c); err == nil {
			made = madeSender{id: c.ID, version: c.Version, s: s}
			f.senders[c.ID] = made
		} else {
			delete(f.senders, c.ID)
			made = madeSender{}
		}
	}
	f.wg.Add(1)
	go func() {
		defer f.wg.Done()
		defer func() {
			f.mu.Lock()
			delete(f.busy, c.ID)
			f.mu.Unlock()
		}()
		defer recovered("a send to Alertmanager")
		sends, cancel := f.s.sendContext(ctx)
		defer cancel()
		if err == nil {
			poster, ok := made.s.(alertPoster)
			if !ok {
				err = errors.New("no sender of alerts")
			} else {
				timed, done := context.WithTimeout(sends, sendTimeout)
				defer done()
				err = poster.PostAlerts(timed, alerts)
			}
		}
		if err != nil && sends.Err() != nil {
			return
		}
		f.mu.Lock()
		state := f.am[c.ID]
		// an audit row is for a change: the same alerts are sent again every minute
		news := err != nil || state.failed || state.told != digest
		state.failed = err != nil
		if err != nil {
			state.wait = min(max(2*state.wait, backoffFirst), backoffMost)
			pause := state.wait
			if told, ok := askedWait(err); ok {
				pause = told
			}
			// a firing alert ends amEnds after it was last sent: a longer pause would resolve all of them
			state.next = now.Add(min(pause, amEvery-f.s.e.cfg.Flush/2))
		} else {
			state.wait, state.told = 0, digest
		}
		f.am[c.ID] = state
		f.mu.Unlock()
		switch {
		case f.rec == nil:
		case news:
			f.rec.record(sends, c, "", len(alerts), false, err)
		default:
			f.s.e.metrics.notifications.WithLabelValues(c.Kind).Inc()
			// what a test or an earlier failure left on the contact point goes
			f.s.keepLastError(sends, c, "")
		}
	}()
}

// annotationFingerprint names the engine's alert on what Alertmanager is handed, as "<cluster id>/<fingerprint>", so
// that ai-service knows one that comes back through its webhook, under whatever cluster that names.
const annotationFingerprint = "kubeast_fingerprint"

func labelsKey(labels map[string]string) string {
	raw, _ := json.Marshal(labels) // a map's keys are written in order
	return string(raw)
}

func askedWait(err error) (time.Duration, bool) {
	var told *notify.RetryAfterError
	if errors.As(err, &told) {
		return min(told.After, notify.MaxRetryAfter), true
	}
	return 0, false
}

// The alerts about the rules' own evaluation stay out of the inbox: they are not for the AI to look into in a cluster.
func forInbox(name string) bool {
	return name != alertrules.AlertRuleError && name != alertrules.AlertRuleNoData
}

// inbox tells ai-service of the alerts that started or ended since they were last told, and of the firing ones hourly.
func (f *forwarder) inbox(ctx context.Context, now time.Time) {
	if f.post == nil {
		return
	}
	f.mu.Lock()
	wait := f.busy[sinkInbox] || now.Before(f.inboxNext)
	f.mu.Unlock()
	if wait || !f.s.e.holds() {
		return
	}
	marks, err := f.marks(ctx, now)
	if err != nil {
		slog.Warn("alert engine: could not read the alerts for the inbox", "error", err)
		return
	}
	var due []string
	kept := map[string]bool{}
	f.mu.Lock()
	for _, m := range marks {
		if !forInbox(m.Name) {
			continue
		}
		kept[m.Fingerprint] = true
		was, ok := f.sent[m.Fingerprint]
		if ok && was.firing && !was.startsAt.Equal(m.StartsAt) {
			f.hold(was, now)
			delete(f.sent, m.Fingerprint)
			ok = false
		}
		if m.Firing {
			// it did not end after all
			f.held = slices.DeleteFunc(f.held, func(a alert) bool { return a.Fingerprint == m.Fingerprint && a.StartsAt.Equal(m.StartsAt) })
		}
		if !ok || was.firing != m.Firing || !was.startsAt.Equal(m.StartsAt) || m.Firing && now.Sub(was.at) >= inboxAgain {
			due = append(due, m.Fingerprint)
		}
	}
	for fp, was := range f.sent {
		if !kept[fp] {
			if was.firing {
				f.hold(was, now)
			}
			delete(f.sent, fp)
		}
	}
	held := slices.Clone(f.held)
	f.mu.Unlock()
	if len(due) == 0 && len(held) == 0 {
		return
	}
	var alerts []alert
	if len(due) > 0 { // load reads every alert when it is given no fingerprint
		if alerts, err = f.load(ctx, now, due); err != nil {
			slog.Warn("alert engine: could not read the alerts for the inbox", "error", err)
			return
		}
	}
	f.mu.Lock()
	for _, a := range alerts {
		if was, ok := f.sent[a.Fingerprint]; ok && !a.Firing && was.startsAt.Equal(a.StartsAt) {
			was.ended = &a
			f.sent[a.Fingerprint] = was
		}
	}
	alerts = append(held, alerts...)
	f.busy[sinkInbox] = true
	f.mu.Unlock()
	f.wg.Add(1)
	go func() {
		defer f.wg.Done()
		defer func() {
			f.mu.Lock()
			delete(f.busy, sinkInbox)
			f.mu.Unlock()
		}()
		defer recovered("a send to the inbox")
		sends, cancel := f.s.sendContext(ctx)
		defer cancel()
		f.tellInbox(sends, now, alerts)
	}()
}

// hold keeps the end of an occurrence the inbox was told as firing and can no longer read; the caller holds mu.
func (f *forwarder) hold(was inboxSent, now time.Time) {
	var end alert
	switch {
	case was.ended != nil:
		end = *was.ended
	case was.last != nil:
		end = *was.last
		end.Firing, end.EndsAt = false, now
	default:
		return
	}
	if len(f.held) >= f.heldMax {
		slog.Warn("alert engine: too many ends wait for the inbox, the oldest is dropped", "kept", f.heldMax)
		f.held = f.held[1:]
	}
	f.held = append(f.held, end)
}

// told notes that the inbox answered for the alerts; the caller holds mu.
func (f *forwarder) told(alerts []alert, now time.Time) {
	for _, a := range alerts {
		before := len(f.held)
		if !a.Firing {
			f.held = slices.DeleteFunc(f.held, func(h alert) bool { return h.Fingerprint == a.Fingerprint && h.StartsAt.Equal(a.StartsAt) })
		}
		if len(f.held) < before {
			continue // what is noted under the fingerprint is a later occurrence's
		}
		sent := inboxSent{firing: a.Firing, startsAt: a.StartsAt, at: now}
		if a.Firing {
			sent.last = &a
		}
		f.sent[a.Fingerprint] = sent
	}
}

type inboxAlert struct {
	Status      string            `json:"status"`
	Labels      map[string]string `json:"labels"`
	Annotations map[string]string `json:"annotations"`
	StartsAt    string            `json:"startsAt"`
	EndsAt      string            `json:"endsAt,omitempty"`
	Fingerprint string            `json:"fingerprint"`
}

type inboxRequest struct {
	cluster string
	body    []byte
	alerts  []alert
}

// inboxRequests are Alertmanager webhook messages (version 4), the alerts of one cluster each.
func inboxRequests(alerts []alert, now time.Time) []inboxRequest {
	alerts = slices.Clone(alerts)
	slices.SortStableFunc(alerts, func(a, b alert) int { return strings.Compare(a.ClusterID, b.ClusterID) })
	var out []inboxRequest
	var raws []json.RawMessage
	var of []alert
	size := 0
	flush := func() {
		if len(of) == 0 {
			return
		}
		body, err := json.Marshal(map[string]any{"version": "4", "groupKey": "kubeast-engine", "receiver": "kubeast-engine", "alerts": raws})
		if err == nil {
			out = append(out, inboxRequest{of[0].ClusterID, body, of})
		}
		raws, of, size = nil, nil, 0
	}
	for _, a := range alerts {
		p := postable(a, now)
		one := inboxAlert{Status: statusFiring, Labels: p.Labels, Annotations: p.Annotations, StartsAt: a.StartsAt.UTC().Format(time.RFC3339Nano), Fingerprint: a.Fingerprint}
		if !a.Firing {
			one.Status, one.EndsAt = statusResolved, a.EndsAt.UTC().Format(time.RFC3339Nano)
		}
		raw, err := json.Marshal(one)
		if err != nil {
			continue
		}
		if len(of) > 0 && (of[0].ClusterID != a.ClusterID || len(of) == inboxPerRequest || size+len(raw) > inboxRequestBytes) {
			flush()
		}
		raws, of, size = append(raws, raw), append(of, a), size+len(raw)
	}
	flush()
	return out
}

func (f *forwarder) tellInbox(ctx context.Context, now time.Time, alerts []alert) {
	failures := 0
	var last error
	for _, r := range inboxRequests(alerts, now) {
		if ctx.Err() != nil || !f.s.e.holds() || failures == failuresInARow {
			break
		}
		timed, done := context.WithTimeout(ctx, sendTimeout)
		err := f.post(timed, r.cluster, r.body)
		done()
		code := answeredStatus(err)
		// an answer that would be the same again (an unknown cluster, a body it cannot take) is no reason to wait; what
		// still fires is told again in an hour
		refused := code == http.StatusBadRequest || code == http.StatusNotFound || code == http.StatusRequestEntityTooLarge
		if err != nil {
			f.s.e.metrics.notificationsFailed.WithLabelValues(sinkInbox).Inc()
			if !refused {
				failures++
				last = err
				continue
			}
			slog.Warn("alert engine: the inbox refused alerts", "cluster", r.cluster, "reason", sayFailure(err))
		} else {
			f.s.e.metrics.notifications.WithLabelValues(sinkInbox).Inc()
		}
		failures = 0
		f.mu.Lock()
		f.told(r.alerts, now)
		f.mu.Unlock()
	}
	if ctx.Err() != nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if last == nil {
		f.inboxWait = 0
		return
	}
	f.inboxWait = min(max(2*f.inboxWait, backoffFirst), backoffMost)
	pause := f.inboxWait
	if told, ok := askedWait(last); ok {
		pause = told
	}
	f.inboxNext = now.Add(pause)
	slog.Warn("alert engine: alerts were not handed to the inbox", "reason", sayFailure(last))
}

// forwarded is the alerts that fire or were resolved in the last resolvedKeep.
const forwarded = `FROM alert_instances i JOIN alert_rules r ON r.id = i.rule_id
	WHERE (i.state = 'firing' OR i.resolved_at > $1 AND i.fired_at IS NOT NULL)`

func (d db) forwardMarks(ctx context.Context, now time.Time) ([]forwardMark, error) {
	rows, err := d.pool.Query(ctx, `SELECT i.fingerprint, COALESCE(i.labels->>'alertname', ''), i.state = 'firing', COALESCE(i.fired_at, i.active_at) `+
		forwarded, now.Add(-resolvedKeep))
	if err != nil {
		return nil, fmt.Errorf("read what is to be handed on: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (forwardMark, error) {
		var m forwardMark
		err := row.Scan(&m.Fingerprint, &m.Name, &m.Firing, &m.StartsAt)
		return m, err
	})
}

// forwardAlerts is those alerts in full, all of them when only is nil; their annotations are cut as a message's are.
func (d db) forwardAlerts(ctx context.Context, now time.Time, only []string) ([]alert, error) {
	rows, err := d.pool.Query(ctx, `SELECT i.fingerprint, r.cluster_id, r.kind, i.labels, i.state = 'firing', COALESCE(i.fired_at, i.active_at), i.resolved_at,
		COALESCE(left(i.annotations->>'summary', 500), ''), COALESCE(left(i.annotations->>'description', 500), ''),
		COALESCE(left(i.annotations->>$2, 200), ''), COALESCE(left(i.annotations->>$4, 500), '') `+forwarded+` AND ($3::text[] IS NULL OR i.fingerprint = ANY($3))`,
		now.Add(-resolvedKeep), alertrules.AnnotationReason, only, alertrules.AnnotationEventMessage)
	if err != nil {
		return nil, fmt.Errorf("read what is to be handed on: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (alert, error) {
		var a alert
		var ended *time.Time
		err := row.Scan(&a.Fingerprint, &a.ClusterID, &a.Kind, &a.Labels, &a.Firing, &a.StartsAt, &ended, &a.Summary, &a.Description, &a.Reason, &a.EventMessage)
		a.EndsAt = timeOf(ended)
		return a, err
	})
}
