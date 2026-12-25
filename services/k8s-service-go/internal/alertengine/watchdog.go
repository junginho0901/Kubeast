package alertengine

// The Watchdog is an alert that always fires, sent every minute to the contact point marked for it while the engine
// goes on. Whoever receives it raises the alarm when it stops coming. It asks no store and passes by the policy, the
// grouping, the silences, the inbox and the audit log, and no resolution of it is ever sent.

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/notify"
)

const (
	watchdogEvery = time.Minute
	// watchdogStale is how long a part may be silent before the Watchdog is held back; the status line is written once a
	// minute, so the database has longer.
	watchdogStale   = 2 * time.Minute
	watchdogDBStale = 3 * time.Minute
	alertWatchdog   = "Watchdog"
)

// watchMarks is when each part of the session last did its work.
type watchMarks struct {
	ticked    time.Time // the scheduling loop ended a round
	evaluated time.Time // an evaluation ended, however it ended
	flushed   time.Time // the sender ended a round
	committed time.Time // the status line was written
	oldest    time.Time // the earliest turn that has not been evaluated; zero with no rules
	reloaded  time.Time // the rules and the clusters were both read
	unwritten time.Time // since when no result could be written; zero after one that was
}

// watchdogConditions is the four that must all hold for the Watchdog to be sent, by their metric names.
func watchdogConditions(m watchMarks, now time.Time) map[string]bool {
	within := func(at time.Time, d time.Duration) bool { return !at.IsZero() && now.Sub(at) <= d }
	return map[string]bool{
		"scheduler": within(m.ticked, watchdogStale) && within(m.reloaded, watchdogStale),
		// overdue turns with nothing written: every worker is stuck; or nothing has been written for too long
		"evaluations": (m.oldest.IsZero() || now.Sub(m.oldest) <= watchdogStale || within(m.evaluated, watchdogStale)) &&
			// with no rule there is nothing that could not be written
			(m.unwritten.IsZero() || m.oldest.IsZero() || now.Sub(m.unwritten) <= watchdogStale),
		"grouper":  within(m.flushed, watchdogStale),
		"database": within(m.committed, watchdogDBStale),
	}
}

func (s *session) watchMarks() watchMarks {
	at := func(v int64) time.Time {
		if v == 0 {
			return time.Time{}
		}
		return time.Unix(0, v)
	}
	m := watchMarks{ticked: at(s.tickedAt.Load()), evaluated: at(s.evaluatedAt.Load()), flushed: at(s.flushedAt.Load()), committed: at(s.committedAt.Load()),
		reloaded: at(s.reloadedAt.Load()), unwritten: at(s.unwrittenAt.Load())}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.rules {
		turn := r.next
		if r.busy {
			turn = r.due
		}
		if m.oldest.IsZero() || turn.Before(m.oldest) {
			m.oldest = turn
		}
	}
	return m
}

// watchdog is one session's Watchdog; its fields but sending belong to the loop that calls check.
type watchdog struct {
	s      *session
	sender madeSender
	// next is the earliest time of the next send.
	next    time.Time
	sending chan struct{} // holds one while a send is under way
	after   chan watchdogResult
}

type watchdogResult struct {
	at  time.Time
	err error
	// an Alertmanager holds the alert for amEnds only, so it is sent again each minute whatever wait it asks for
	everyMinute bool
}

func newWatchdog(s *session) *watchdog {
	return &watchdog{s: s, sending: make(chan struct{}, 1), after: make(chan watchdogResult, 1)}
}

func (w *watchdog) run(ctx context.Context) {
	tick := time.NewTicker(w.s.e.cfg.Tick)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			func() {
				defer recovered("the Watchdog")
				w.check(ctx, w.s.now())
			}()
		}
	}
}

// check writes the conditions to the metrics and sends the Watchdog when all of them hold and its time has come.
func (w *watchdog) check(ctx context.Context, now time.Time) {
	select {
	case r := <-w.after:
		if told, ok := askedWait(r.err); ok && !r.everyMinute && r.at.Add(told).After(w.next) {
			w.next = r.at.Add(told)
		}
	default:
	}
	all := true
	for name, ok := range watchdogConditions(w.s.watchMarks(), now) {
		v := 0.0
		if ok {
			v = 1
		}
		all = all && ok
		w.s.e.metrics.condition.WithLabelValues(name).Set(v)
	}
	if !all {
		return
	}
	// Kubeast's own measure of being alive is the same four, with or without a contact point
	w.s.e.metrics.lastEval.Set(float64(now.Unix()))
	c := w.s.watchContact.Load()
	if c == nil || now.Before(w.next) || !w.s.e.holds() {
		return
	}
	select {
	case w.sending <- struct{}{}:
	default:
		return
	}
	if w.sender.s == nil || w.sender.version != c.Version || w.sender.id != c.ID {
		made, err := w.s.e.newSender(*c)
		if err != nil {
			<-w.sending
			w.next = now.Add(watchdogEvery)
			w.said(ctx, *c, err)
			return
		}
		w.sender = madeSender{id: c.ID, version: c.Version, s: made}
	}
	w.next = now.Add(watchdogEvery)
	to := w.sender.s
	w.s.wg.Add(1)
	go func() {
		defer w.s.wg.Done()
		defer func() { <-w.sending }()
		defer recovered("the Watchdog")
		sends, cancel := w.s.sendContext(ctx)
		defer cancel()
		err := sendWatchdog(sends, to, *c, now)
		if err != nil && sends.Err() != nil {
			return
		}
		if err == nil {
			w.s.e.metrics.watchdogSent.Set(float64(now.Unix()))
		}
		select {
		case w.after <- watchdogResult{now, err, c.Kind == kindAlertmanager}:
		default:
		}
		w.said(sends, *c, err)
	}()
}

// said keeps what the last send gave on the contact point, where the screen shows it.
func (w *watchdog) said(ctx context.Context, c alertrules.ContactPoint, failed error) {
	said := ""
	if failed != nil {
		said = sayFailure(failed)
		w.s.e.metrics.notificationsFailed.WithLabelValues(c.Kind).Inc()
		slog.Warn("alert engine: the Watchdog was not sent", "contact_point", c.ID, "reason", said)
	}
	w.s.keepLastError(ctx, c, said)
}

func sendWatchdog(ctx context.Context, to sender, c alertrules.ContactPoint, now time.Time) error {
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	if poster, ok := to.(alertPoster); ok && c.Kind == kindAlertmanager {
		return poster.PostAlerts(ctx, []postableAlert{{Labels: map[string]string{alertrules.LabelAlertName: alertWatchdog, alertrules.LabelSeverity: "none"},
			StartsAt: now.UTC(), EndsAt: now.Add(amEnds).UTC()}})
	}
	return to.Send(ctx, watchdogBatch(c.ID, now))
}

// watchdogBatch holds no value of a metric or a label.
func watchdogBatch(contactID string, now time.Time) notify.Batch {
	const title, line = alertWatchdog, "[FIRING] Watchdog: the Kubeast alert engine is running. Raise an alarm when this stops coming."
	dedup := hashOf("watchdog\xff" + contactID)
	return notify.Batch{
		Items:     []notify.Item{{Line: line}},
		Title:     func(int, int) string { return title },
		MessageID: fmt.Sprintf("<%s.%d@kubeast>", dedup, now.UnixNano()),
		JSONBody: func() ([]byte, error) {
			return json.Marshal(map[string]any{"version": "1", "source": "kubeast", "status": statusFiring,
				"alerts": []told{{Status: statusFiring, Labels: map[string]string{alertrules.LabelAlertName: alertWatchdog}}}})
		},
		Pages: []notify.Page{{DedupKey: dedup, Summary: title, Severity: "info", Class: "kubeast-watchdog", At: now}},
	}
}
