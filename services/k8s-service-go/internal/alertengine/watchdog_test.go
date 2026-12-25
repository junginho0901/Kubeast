package alertengine

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

func TestWatchdogConditions(t *testing.T) {
	now := planStart
	fine := watchMarks{ticked: now, evaluated: now, flushed: now, committed: now, reloaded: now, oldest: now.Add(time.Minute)}
	old := now.Add(-watchdogStale - time.Second)
	for name, c := range map[string]struct {
		change func(*watchMarks)
		fails  string
	}{
		"all at work":                        {func(*watchMarks) {}, ""},
		"no rules":                           {func(m *watchMarks) { m.oldest, m.evaluated = time.Time{}, time.Time{} }, ""},
		"an hourly rule alone":               {func(m *watchMarks) { m.oldest, m.evaluated = now.Add(50*time.Minute), old }, ""},
		"turns overdue while others end":     {func(m *watchMarks) { m.oldest = old }, ""},
		"every worker stuck":                 {func(m *watchMarks) { m.oldest, m.evaluated = old, old }, "evaluations"},
		"the scheduler stopped":              {func(m *watchMarks) { m.ticked = old }, "scheduler"},
		"the sender stopped":                 {func(m *watchMarks) { m.flushed = old }, "grouper"},
		"the sender never ran":               {func(m *watchMarks) { m.flushed = time.Time{} }, "grouper"},
		"two minutes without a status write": {func(m *watchMarks) { m.committed = old }, ""},
		"the rules could not be read":        {func(m *watchMarks) { m.reloaded = old }, "scheduler"},
		"a result was not written just now":  {func(m *watchMarks) { m.unwritten = now }, ""},
		"no result could be written":         {func(m *watchMarks) { m.unwritten = old }, "evaluations"},
		"the rule not written is gone":       {func(m *watchMarks) { m.unwritten, m.oldest = old, time.Time{} }, ""},
		"the database writes fail":           {func(m *watchMarks) { m.committed = now.Add(-watchdogDBStale - time.Second) }, "database"},
	} {
		m := fine
		c.change(&m)
		got := watchdogConditions(m, now)
		failed := ""
		for condition, ok := range maps.All(got) {
			if !ok {
				failed += condition
			}
		}
		if len(got) != 4 || failed != c.fails {
			t.Errorf("%s: %v", name, got)
		}
	}
}

// The Watchdog goes once a minute while all hold, holds nothing of a metric or a label, and stops with any one of them.
func TestTheWatchdogGoesWhileEveryPartWorks(t *testing.T) {
	now := planStart
	clock := func() time.Time { return now }
	e := &Engine{wall: clock, now: clock, metrics: newEngineMetrics()}
	to := &heardAlerts{}
	e.newSender = func(alertrules.ContactPoint) (sender, error) { return to, nil }
	s := &session{e: e, rules: map[string]*ruleRun{}}
	s.jobs, s.abandon = context.WithCancel(context.Background())
	s.watchContact.Store(&alertrules.ContactPoint{ID: "dead-man", Kind: "json", Version: 1, Watchdog: true})
	w := newWatchdog(s)
	check := func(flushed bool) {
		e.heldAt.Store(now.UnixNano())
		s.tickedAt.Store(now.UnixNano())
		s.committedAt.Store(now.UnixNano())
		s.reloadedAt.Store(now.UnixNano())
		if flushed {
			s.flushedAt.Store(now.UnixNano())
		}
		w.check(context.Background(), now)
		s.wg.Wait()
	}
	check(true)
	check(true)
	if to.count() != 1 {
		t.Fatalf("sent %d times at one moment", to.count())
	}
	now = now.Add(watchdogEvery)
	check(true)
	if to.count() != 2 {
		t.Fatalf("sent %d times after a minute", to.count())
	}
	body, err := to.batches[0].JSONBody()
	var said map[string]any
	if err != nil || json.Unmarshal(body, &said) != nil || !strings.Contains(string(body), `"labels":{"alertname":"Watchdog"}`) ||
		len(to.batches[0].Pages) != 1 || to.batches[0].Pages[0].Resolve {
		t.Fatalf("the message: %s %v", body, err)
	}
	// the sender has not ended a round for too long
	now = now.Add(watchdogStale + time.Second)
	check(false)
	if to.count() != 2 {
		t.Fatalf("sent with the sender stopped")
	}
}

// A late mark and a result dropped as stale say nothing that the Watchdog takes for more than they are.
func TestOnlyWhatFinishedCountsAsEvaluatedAndOnlyAWriteAsWritten(t *testing.T) {
	now := planStart
	clock := func() time.Time { return now }
	for _, c := range []struct {
		name               string
		err                error
		late               bool
		evaluated, written bool
	}{
		{"written", nil, false, true, true},
		{"a late mark written", nil, true, false, true},
		{"stale", errStale, false, true, false},
		{"a stale late mark", errStale, true, false, false},
		{"not written", errors.New("refused"), false, false, false},
	} {
		s := &session{e: &Engine{wall: clock, now: clock}}
		s.written(false)
		s.noteWrite(c.err, c.late)
		m := s.watchMarks()
		if !m.evaluated.IsZero() != c.evaluated || m.unwritten.IsZero() != c.written {
			t.Errorf("%s: %+v", c.name, m)
		}
	}
}

// Since when nothing could be written is the first failure after the last write that did not fail.
func TestWhatWasNotWrittenIsKeptFromTheFirstFailure(t *testing.T) {
	now := planStart
	clock := func() time.Time { return now }
	s := &session{e: &Engine{wall: clock, now: clock}}
	s.written(false)
	now = now.Add(time.Minute)
	s.written(false)
	if m := s.watchMarks(); !m.unwritten.Equal(planStart) || !m.evaluated.IsZero() {
		t.Fatalf("after two failures: %+v", m)
	}
	s.written(true)
	if m := s.watchMarks(); !m.unwritten.IsZero() || !m.evaluated.Equal(now) {
		t.Fatalf("after a write: %+v", m)
	}
}
