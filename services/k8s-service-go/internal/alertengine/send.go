package alertengine

// The sender of the evaluating replica. Every few seconds it reads the alerts, the silences and the send log, plans
// what is owed (plan.go) and sends it, one send at a time per contact point. The log is written after a send, so a
// message may go twice after a crash and none is lost by one. A group whose send failed waits by itself; its contact
// point waits as a whole only where the destination asked for it (429, Retry-After) or no sender can be made.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/notify"
)

const (
	// lockProof is how old the last proof of the lock may be when a message goes out.
	lockProof = 15 * time.Second
	// sendsPerFlush is how many groups of one contact point are sent before the alerts are read again.
	sendsPerFlush = 50
	// failuresInARow ends a contact point's turn: a destination that is down gets no more requests and audit rows.
	failuresInARow = 3
	// failureRowEvery is how often a contact point that goes on failing is in the audit log.
	failureRowEvery = time.Hour
	// turnFor is how long after a plan was read its messages are still begun.
	turnFor        = 30 * time.Second
	sendTimeout    = time.Minute
	sendStopGrace  = 10 * time.Second
	slackGap       = time.Second
	backoffFirst   = 5 * time.Second
	backoffMost    = 5 * time.Minute
	notifyDBWindow = 10 * time.Second
)

// backoff is kept by a contact point's id, and by id+"\x00"+group key for one group of it.
type backoff struct {
	version int
	until   time.Time
	wait    time.Duration
}

// failRun is a contact point whose sends fail: when the audit log was last told, and how many failed since.
type failRun struct {
	version int
	row     time.Time
	unsaid  int
}

type madeSender struct {
	id      string
	version int
	s       sender
}

// notifier is one session's sending. mu guards busy, backoffs and runs; senders are touched by the flush loop alone.
type notifier struct {
	s       *session
	senders map[string]madeSender

	mu       sync.Mutex
	busy     map[string]bool
	backoffs map[string]backoff
	runs     map[string]failRun
	wg       sync.WaitGroup
}

func newNotifier(s *session) *notifier {
	return &notifier{s: s, senders: map[string]madeSender{}, busy: map[string]bool{}, backoffs: map[string]backoff{},
		runs: map[string]failRun{}}
}

// auditOf says whether a send gets an audit row and how many failures without one the row stands for. Sends that
// succeed and tests that fail always do; a contact point that goes on failing gets one at first and then one an hour.
func (n *notifier) auditOf(c alertrules.ContactPoint, test, failed bool) (bool, int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	run, down := n.runs[c.ID]
	down = down && run.version == c.Version
	switch now := n.s.now(); {
	case !failed:
		delete(n.runs, c.ID)
		if down {
			return true, run.unsaid
		}
	case test:
	case !down:
		n.runs[c.ID] = failRun{version: c.Version, row: now}
	case now.Sub(run.row) < failureRowEvery:
		run.unsaid++
		n.runs[c.ID] = run
		return false, 0
	default:
		n.runs[c.ID] = failRun{version: c.Version, row: now}
		return true, run.unsaid + 1
	}
	return true, 0
}

// run flushes until ctx ends and returns when the sends under way have ended.
func (n *notifier) run(ctx context.Context) {
	defer n.wg.Wait()
	tick := time.NewTicker(n.s.e.cfg.Flush)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			n.flushSafely(ctx)
		}
	}
}

func recovered(what string) {
	if v := recover(); v != nil {
		slog.Error("alert engine: "+what+" panicked", "panic", v, "stack", string(debug.Stack()))
	}
}

func (n *notifier) flushSafely(ctx context.Context) {
	defer recovered("a notification turn")
	switch err := n.flush(ctx); {
	case err == nil:
		n.s.flushedAt.Store(n.s.now().UnixNano())
	case ctx.Err() == nil:
		n.s.fenced(err)
		slog.Warn("alert engine: could not work out the notifications", "error", err)
	}
}

func (n *notifier) flush(ctx context.Context) error {
	// taken before anything is read: a contact point whose send ends meanwhile waits for the next turn, so the log
	// read below is never older than a send of it
	n.mu.Lock()
	busy := map[string]bool{}
	for id := range n.busy {
		busy[id] = true
	}
	n.mu.Unlock()

	list, err := n.s.e.rules.ContactPoints(ctx)
	if err != nil {
		return err
	}
	contacts, all := map[string]alertrules.ContactPoint{}, map[string]alertrules.ContactPoint{}
	var watching *alertrules.ContactPoint
	for _, c := range list {
		all[c.ID] = c
		switch {
		case c.Watchdog:
			watching = &c
		// handed every alert by the forwarder, whatever the policy says
		case c.Kind != kindAlertmanager:
			contacts[c.ID] = c
		}
	}
	n.s.watchContact.Store(watching)
	n.forget(all)
	now := n.s.now()
	for _, c := range list {
		if c.TestRequestedAt != nil && !busy[c.ID] && n.s.e.holds() {
			busy[c.ID] = true
			n.start(ctx, c, func(ctx context.Context, to sender, err error) { n.test(ctx, c, to, err) })
		}
	}
	if len(contacts) == 0 {
		return nil
	}
	policy, err := n.s.e.rules.Policy(ctx)
	if err != nil || policy.Tree == nil {
		return err
	}
	in, err := n.s.e.db.notifyState(ctx, now)
	if err != nil {
		return err
	}
	rules, err := n.s.e.rules.ListAll(ctx)
	if err != nil {
		return err
	}
	// read after the alerts: a suspension that ended some of them is then seen too
	own, ready := n.s.ownAlerts(rules)
	if !ready {
		return nil
	}
	in.Now, in.Tree, in.Contacts = now, policy.Tree.Prepared(), contacts
	in.Alerts = append(in.Alerts, own...)
	in.Alerts = append(in.Alerts, n.s.endedNotices(rules, unknownSent(in), now)...)

	for id, sends := range n.owed(plan(in), now) {
		if busy[id] {
			continue
		}
		n.start(ctx, contacts[id], func(ctx context.Context, to sender, err error) { n.deliver(ctx, contacts[id], to, err, now, sends) })
	}
	return nil
}

// owed is what each contact point sends this turn: nothing that still waits after a failure, the groups that have not
// failed before those that have, at most sendsPerFlush.
func (n *notifier) owed(planned []groupSend, now time.Time) map[string][]groupSend {
	n.mu.Lock()
	defer n.mu.Unlock()
	due := map[string]bool{}
	for _, g := range planned {
		due[g.Contact.ID+"\x00"+g.Key] = true
	}
	for key, b := range n.backoffs {
		// a group's failure is kept while the group still has something to send, however long ago it was: forgotten, it
		// would go ahead of those not tried yet
		if strings.Contains(key, "\x00") && !due[key] || !strings.Contains(key, "\x00") && now.Sub(b.until) > backoffMost {
			delete(n.backoffs, key)
		}
	}
	fresh, again := map[string][]groupSend{}, map[string][]groupSend{}
	for _, g := range planned {
		id := g.Contact.ID
		if b := n.backoffs[id]; b.version == g.Contact.Version && now.Before(b.until) {
			continue
		}
		b, failed := n.backoffs[id+"\x00"+g.Key]
		switch failed = failed && b.version == g.Contact.Version; {
		case g.Send && failed && now.Before(b.until):
		case failed:
			again[id] = append(again[id], g)
		default:
			fresh[id] = append(fresh[id], g)
		}
	}
	for id, list := range again {
		// the longest waiting first, so that none of them is always behind the ones that end the turn
		slices.SortStableFunc(list, func(a, b groupSend) int {
			return n.backoffs[id+"\x00"+a.Key].until.Compare(n.backoffs[id+"\x00"+b.Key].until)
		})
		fresh[id] = append(fresh[id], list...)
	}
	for id, list := range fresh {
		fresh[id] = list[:min(len(list), sendsPerFlush)]
	}
	return fresh
}

// forget drops what is kept for contact points that are gone.
func (n *notifier) forget(contacts map[string]alertrules.ContactPoint) {
	for id := range n.senders {
		if _, ok := contacts[id]; !ok {
			delete(n.senders, id)
		}
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	for key := range n.backoffs {
		id, _, _ := strings.Cut(key, "\x00")
		if _, ok := contacts[id]; !ok {
			delete(n.backoffs, key)
		}
	}
	for id := range n.runs {
		if _, ok := contacts[id]; !ok {
			delete(n.runs, id)
		}
	}
}

// failed books the wait after a failure and says whether it is the whole contact point's.
func (n *notifier) failed(c alertrules.ContactPoint, group string, unmade bool, err error) bool {
	var told *notify.RetryAfterError
	asked := errors.As(err, &told)
	// notify's error of a refused request holds the status and no other words of the destination
	whole := unmade || asked || strings.Contains(err.Error(), "HTTP 429")
	key := c.ID
	if !whole {
		key += "\x00" + group
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	before := n.backoffs[key]
	if before.version != c.Version {
		before = backoff{}
	}
	wait := min(max(2*before.wait, backoffFirst), backoffMost)
	pause := wait
	if asked {
		pause = told.After
	}
	n.backoffs[key] = backoff{version: c.Version, until: n.s.now().Add(pause), wait: wait}
	return whole
}

// failing says whether a group of the contact point, as it is set now, still waits after a failure.
func (n *notifier) failing(c alertrules.ContactPoint) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	for key, b := range n.backoffs {
		if id, _, group := strings.Cut(key, "\x00"); group && id == c.ID && b.version == c.Version {
			return true
		}
	}
	return false
}

func (n *notifier) worked(id, group string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	delete(n.backoffs, id)
	delete(n.backoffs, id+"\x00"+group)
}

// start runs one contact point's sends apart from the loop. The context they get ends sendStopGrace after the session
// stops, and at once when the lock is lost.
func (n *notifier) start(ctx context.Context, c alertrules.ContactPoint, work func(context.Context, sender, error)) {
	made, ok := n.senders[c.ID]
	var err error
	if !ok || made.version != c.Version {
		var s sender
		if s, err = n.s.e.newSender(c); err == nil {
			made = madeSender{id: c.ID, version: c.Version, s: s}
			n.senders[c.ID] = made
		} else {
			// tried again next time: the Secret may be on its way
			delete(n.senders, c.ID)
			made = madeSender{}
		}
	}
	n.mu.Lock()
	n.busy[c.ID] = true
	n.mu.Unlock()
	n.wg.Add(1)
	go func() {
		defer n.wg.Done()
		defer func() {
			n.mu.Lock()
			delete(n.busy, c.ID)
			n.mu.Unlock()
		}()
		defer recovered("a notification")
		sends, cancel := n.s.sendContext(ctx)
		defer cancel()
		work(sends, made.s, err)
	}()
}

// sendContext is the context of a send begun while ctx holds: it ends sendStopGrace after ctx does, and at once when the
// lock is lost.
func (s *session) sendContext(ctx context.Context) (context.Context, context.CancelFunc) {
	sends, cancel := context.WithCancel(s.jobs)
	stop := context.AfterFunc(ctx, func() {
		select {
		case <-sends.Done():
		case <-time.After(sendStopGrace):
			cancel()
		}
	})
	return sends, func() { stop(); cancel() }
}

// keepLastError writes what a contact point's last send gave, when it differs from what the row said as it was read.
func (s *session) keepLastError(ctx context.Context, c alertrules.ContactPoint, said string) {
	if said == c.LastError {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), notifyDBWindow)
	defer cancel()
	if _, err := s.e.db.pool.Exec(ctx, `UPDATE alert_contact_points SET last_error = $3 WHERE id = $1 AND version = $2`,
		c.ID, c.Version, said); err != nil {
		slog.Warn("alert engine: could not write a contact point's last error", "contact_point", c.ID, "error", err)
	}
}

func (n *notifier) deliver(ctx context.Context, c alertrules.ContactPoint, to sender, made error, planned time.Time, sends []groupSend) {
	logged := func(err error) bool {
		if err != nil {
			n.s.fenced(err)
			slog.Warn("alert engine: a notification is not in the send log and may go again", "contact_point", c.ID, "error", err)
		}
		return err == nil
	}
	asked, failures := false, 0
	for _, g := range sends {
		if ctx.Err() != nil {
			return
		}
		b := batchOf(g, n.s.now())
		// an incident is neither opened nor closed by a group that only lost some of its alerts
		if !g.Send || c.Kind == kindPagerDuty && len(b.Pages) == 0 {
			if !logged(n.writeLog(ctx, c.ID, g)) {
				return
			}
			continue
		}
		// the plan is from before: what has not begun by turnFor is left to a turn that reads again
		if !n.s.e.holds() || n.s.now().Sub(planned) >= turnFor {
			return
		}
		err := made
		if err == nil {
			if asked && c.Kind == "slack" {
				select {
				case <-ctx.Done():
					return
				case <-time.After(slackGap):
				}
			}
			if c.Kind == kindPagerDuty && !logged(n.writeAhead(ctx, c.ID, g)) {
				return
			}
			err, asked = sendOne(ctx, to, b), true
		}
		if err != nil {
			// cut by this server stopping, not refused by the destination
			if ctx.Err() != nil {
				return
			}
			whole := n.failed(c, g.Key, made != nil, err)
			c.LastError = n.record(ctx, c, g.Key, len(g.Active)+len(g.Resolved), false, err)
			// the groups not tried are first next turn: those that failed wait, and go behind the others after
			if failures++; whole || failures == failuresInARow {
				return
			}
			continue
		}
		failures = 0
		n.worked(c.ID, g.Key)
		// the log first: a slow audit store must not leave a sent message unlogged
		kept := logged(n.writeLog(ctx, c.ID, g))
		c.LastError = n.record(ctx, c, g.Key, len(g.Active)+len(g.Resolved), false, nil)
		if !kept {
			return
		}
	}
}

// writeAhead keeps, before a page opens an incident, what it opens it for: were the request taken and its answer
// lost, a later turn still knows of an incident to close. The time is the oldest one, so the group stays owed.
func (n *notifier) writeAhead(ctx context.Context, contactID string, g groupSend) error {
	unsent := func(fp string) bool { return !slices.Contains(g.Before, fp) }
	if !slices.ContainsFunc(g.Firing, unsent) {
		return nil
	}
	ahead := groupSend{Key: g.Key, SentAt: time.Unix(0, 0).UTC(), Firing: slices.Clone(g.Before)}
	for _, fp := range g.Firing {
		if unsent(fp) {
			ahead.Firing = append(ahead.Firing, fp)
		}
	}
	return n.writeLog(ctx, contactID, ahead)
}

func sendOne(ctx context.Context, to sender, b notify.Batch) error {
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	return to.Send(ctx, b)
}

func (n *notifier) writeLog(ctx context.Context, contactID string, g groupSend) error {
	// the message has left: stopping must not lose the row that says so
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), notifyDBWindow)
	defer cancel()
	resolved := make([]string, len(g.Resolved))
	for i, a := range g.Resolved {
		resolved[i] = a.Fingerprint
	}
	firing := g.Firing
	if firing == nil {
		firing = []string{}
	}
	return n.s.e.db.fenced(ctx, n.s.epoch, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO alert_notify_log (contact_point_id, group_key, firing, resolved, sent_at)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT (contact_point_id, group_key)
			DO UPDATE SET firing = excluded.firing, resolved = excluded.resolved, sent_at = excluded.sent_at`,
			contactID, g.Key, firing, resolved, g.SentAt); err != nil {
			return fmt.Errorf("write the send log: %w", err)
		}
		return nil
	})
}

// record keeps what a send gave: the contact point's last error, the audit row and the counters. It returns what the
// contact point then says: a group that goes on failing is not written over by another one's success.
func (n *notifier) record(ctx context.Context, c alertrules.ContactPoint, group string, alerts int, test bool, failed error) string {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), notifyDBWindow)
	defer cancel()
	said := ""
	if failed != nil {
		said = sayFailure(failed)
		n.s.e.metrics.notificationsFailed.WithLabelValues(c.Kind).Inc()
		slog.Warn("alert engine: a notification was not sent", "contact_point", c.ID, "kind", c.Kind, "reason", said)
	} else {
		n.s.e.metrics.notifications.WithLabelValues(c.Kind).Inc()
		if !test && n.failing(c) {
			said = c.LastError
		}
	}
	if said != c.LastError || test {
		if _, err := n.s.e.db.pool.Exec(ctx, `UPDATE alert_contact_points SET last_error = $3 WHERE id = $1 AND version = $2`,
			c.ID, c.Version, said); err != nil {
			slog.Warn("alert engine: could not write a contact point's last error", "contact_point", c.ID, "error", err)
		}
	}
	row, unsaid := n.auditOf(c, test, failed != nil)
	if !row {
		return said
	}
	after := map[string]any{"name": c.Name, "kind": c.Kind, "alerts": alerts}
	if unsaid > 0 {
		after["failures"] = unsaid
	}
	if test {
		after["test"] = true
	} else {
		after["group_key"] = group
	}
	rec := audit.Record{Service: audit.ServiceK8s, Action: "alert.notify", ActorUserID: auth.UserAlertEngine,
		TargetType: "alert_contact_point", TargetID: c.ID, After: audit.MustJSON(after)}
	if failed != nil {
		rec.Result, rec.Error = audit.ResultFailure, said
	}
	// an alert goes out whether or not the row can be written
	if _, err := n.s.e.audit.Write(ctx, rec); err != nil {
		slog.Error("alert engine: a notification is not in the audit log", "contact_point", c.ID, "error", err)
	}
	return said
}

// test sends what the Test button asked for, whatever the backoff.
func (n *notifier) test(ctx context.Context, c alertrules.ContactPoint, to sender, made error) {
	err := made
	if err == nil {
		err = sendOne(ctx, to, testBatch(c.ID, n.s.now()))
	}
	if err != nil && ctx.Err() != nil {
		return
	}
	n.record(ctx, c, "", 0, true, err)
	if err == nil {
		n.worked(c.ID, "")
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), notifyDBWindow)
	defer cancel()
	// a request made while this one was sent stays
	if _, err := n.s.e.db.pool.Exec(ctx, `UPDATE alert_contact_points SET test_requested_at = NULL WHERE id = $1 AND test_requested_at = $2`,
		c.ID, c.TestRequestedAt); err != nil {
		slog.Warn("alert engine: could not clear a test request", "contact_point", c.ID, "error", err)
	}
}

const reasonOwnerLocked = "owner_locked"

// noticeOf is the notice of one kind about one rule, firing.
func noticeOf(rule alertrules.Rule, names map[string]string, name, reason string) alert {
	cluster, ok := names[rule.ClusterID]
	if !ok {
		cluster = rule.ClusterID
	}
	labels := engineLabels(rule, name, cluster, map[string]string{"rulename": rule.Name, alertrules.LabelReason: reason})
	summary := "The rule " + rule.Name + " is " + SuspendedText
	if name == AlertRuleOwnerLocked {
		labels[alertrules.LabelSeverity] = "info"
		summary = "The owner of the rule " + rule.Name + " cannot sign in; the rule goes on"
	}
	return alert{Fingerprint: Fingerprint(rule.ID, labels), ClusterID: rule.ClusterID, Kind: rule.Kind, Labels: labels,
		Summary: summary, StartsAt: rule.UpdatedAt, Firing: true}
}

// unknownSent is the fingerprints the send log calls firing for which there is no alert: a notice that has ended is
// one, since it is stored nowhere.
func unknownSent(in planInput) map[string]bool {
	out := map[string]bool{}
	for _, g := range in.Log {
		for _, fp := range g.Firing {
			out[fp] = true
		}
	}
	for _, a := range in.Alerts {
		delete(out, a.Fingerprint)
	}
	return out
}

// endedNotices gives a resolution of a notice its labels again, so that it is told by name.
func (s *session) endedNotices(rules []alertrules.Rule, unknown map[string]bool, now time.Time) []alert {
	if len(unknown) == 0 {
		return nil
	}
	s.mu.Lock()
	names := s.names
	s.mu.Unlock()
	var out []alert
	for _, rule := range rules {
		for _, kind := range []struct{ name, reason string }{
			{alertrules.AlertRuleSuspended, alertrules.DisabledOwnerGone},
			{alertrules.AlertRuleSuspended, alertrules.DisabledOwnerGrant},
			{AlertRuleOwnerLocked, reasonOwnerLocked},
		} {
			if a := noticeOf(rule, names, kind.name, kind.reason); unknown[a.Fingerprint] {
				a.Firing, a.EndsAt = false, now
				// the rule may be judged again by now: nothing is said of its state
				a.Summary = "The notice about the rule " + rule.Name + " has ended"
				out = append(out, a)
			}
		}
	}
	return out
}

// ownAlerts is the notices about the rules themselves, which are stored as no instance: rules stopped because their
// owner lost the right to them, and rules that go on for an owner who is locked out. false means the clusters' names
// are not read yet, and a notice would go out with another name than the next.
func (s *session) ownAlerts(rules []alertrules.Rule) ([]alert, bool) {
	s.mu.Lock()
	names := s.names
	running := map[string]alertrules.Rule{}
	for id, r := range s.rules {
		running[id] = r.rule
	}
	s.mu.Unlock()
	if names == nil {
		return nil, false
	}
	var out []alert
	for _, rule := range rules {
		switch rule.DisabledReason {
		case alertrules.DisabledOwnerGone, alertrules.DisabledOwnerGrant:
			if !rule.Enabled {
				out = append(out, noticeOf(rule, names, alertrules.AlertRuleSuspended, rule.DisabledReason))
				continue
			}
		}
		if _, ok := running[rule.ID]; !ok || !rule.Enabled {
			continue
		}
		owner, known := s.e.owners.peek(rule.OwnerUserID)
		if known && !owner.DormantLocked {
			continue
		}
		a := noticeOf(rule, names, AlertRuleOwnerLocked, reasonOwnerLocked)
		// no answer yet: neither told of nor taken back
		a.Held = !known
		out = append(out, a)
	}
	slices.SortFunc(out, func(a, b alert) int { return a.StartsAt.Compare(b.StartsAt) })
	return out, true
}

// notifyState reads in one view of the database what a turn plans from: the running silences, the alerts that fire or
// are still in the send log, and the log.
func (d db) notifyState(ctx context.Context, now time.Time) (planInput, error) {
	var in planInput
	err := pgx.BeginTxFunc(ctx, d.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id, cluster_id, matchers, starts_at, ends_at FROM alert_engine_silences
			WHERE starts_at <= $1 AND ends_at > $1`, now)
		if err != nil {
			return err
		}
		if in.Silences, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (alertrules.Silence, error) {
			var s alertrules.Silence
			err := row.Scan(&s.ID, &s.ClusterID, &s.Matchers, &s.StartsAt, &s.EndsAt)
			return s, err
		}); err != nil {
			return err
		}
		rows, err = tx.Query(ctx, `WITH sent AS (SELECT DISTINCT jsonb_array_elements_text(firing) AS fp FROM alert_notify_log)
			SELECT i.fingerprint, r.cluster_id, r.kind, i.labels, i.state = 'firing', COALESCE(i.fired_at, i.active_at), i.resolved_at,
				COALESCE(left(i.annotations->>'summary', 500), ''), COALESCE(left(i.annotations->>'description', 500), ''),
				COALESCE(left(i.annotations->>$1, 200), ''), COALESCE(left(i.annotations->>$2, 500), '')
			FROM alert_instances i JOIN alert_rules r ON r.id = i.rule_id LEFT JOIN sent ON sent.fp = i.fingerprint
			WHERE i.state = 'firing' OR sent.fp IS NOT NULL`, alertrules.AnnotationReason, alertrules.AnnotationEventMessage)
		if err != nil {
			return err
		}
		if in.Alerts, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (alert, error) {
			var a alert
			var ended *time.Time
			err := row.Scan(&a.Fingerprint, &a.ClusterID, &a.Kind, &a.Labels, &a.Firing, &a.StartsAt, &ended, &a.Summary, &a.Description, &a.Reason, &a.EventMessage)
			a.EndsAt = timeOf(ended)
			return a, err
		}); err != nil {
			return err
		}
		rows, err = tx.Query(ctx, `SELECT contact_point_id, group_key, firing, sent_at FROM alert_notify_log`)
		if err != nil {
			return err
		}
		in.Log, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (sentGroup, error) {
			var g sentGroup
			err := row.Scan(&g.Contact, &g.Key, &g.Firing, &g.SentAt)
			return g, err
		})
		return err
	})
	if err != nil {
		return planInput{}, fmt.Errorf("read what is to be notified: %w", err)
	}
	return in, nil
}
