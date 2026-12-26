package alertengine

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/notify"
)

// picky refuses the groups whose alert is named bad and keeps the others.
type picky struct {
	heard
	refused int
}

func (p *picky) Send(ctx context.Context, b notify.Batch) error {
	if strings.Contains(b.Items[0].Line, "bad") {
		p.refused++
		return errors.New("webhook json: HTTP 500")
	}
	return p.heard.Send(ctx, b)
}

// Five groups that are always refused stand in front of five that are not: three failures end a turn, and the five
// behind are all sent within a few turns.
func TestPostgresRefusedGroupsDoNotStopTheOnesBehind(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	ctx := context.Background()
	e := w.engine(pool)
	s := started(t, e)
	c, err := alertrules.NewStore(pool).CreateContactPoint(ctx, alertrules.ContactPoint{ID: "cp", Name: "ops", Kind: "json", SecretName: "ops",
		AllClusters: true, CreatedBy: "u"})
	if err != nil {
		t.Fatal(err)
	}
	var groups []groupSend
	for _, name := range []string{"bad", "good"} {
		for i := range 5 {
			a := firingAlert(fmt.Sprint(name, i), "c")
			a.Labels = map[string]string{"alertname": a.Fingerprint}
			groups = append(groups, groupSend{Contact: c, Key: a.Fingerprint, Send: true, Active: []alert{a},
				Firing: []string{a.Fingerprint}, SentAt: planStart})
		}
	}
	rows := func() int {
		w.mu.Lock()
		defer w.mu.Unlock()
		count := 0
		for _, r := range w.records {
			if r.Action == "alert.notify" && r.Result == audit.ResultFailure {
				count++
			}
		}
		return count
	}
	to, n := &picky{}, newNotifier(s)
	for turn := 1; turn <= 3 && to.count() < 5; turn++ {
		w.advance(10 * time.Second)
		e.heldAt.Store(time.Now().UnixNano())
		n.deliver(ctx, c, to, nil, s.now(), n.owed(groups, s.now())["cp"])
		if turn == 1 && (to.refused != failuresInARow || rows() != 1 || to.count() != 0) {
			t.Fatalf("the first turn: %d refused, %d rows, %d sent", to.refused, rows(), to.count())
		}
	}
	if to.count() < 5 {
		t.Fatalf("%d of the groups behind were sent", to.count())
	}
}

// A group that goes on failing is what its contact point says, however many others are sent.
func TestPostgresAnotherGroupsSuccessKeepsTheFailure(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	ctx := context.Background()
	e := w.engine(pool)
	s := started(t, e)
	rules := alertrules.NewStore(pool)
	if _, err := rules.CreateContactPoint(ctx, alertrules.ContactPoint{ID: "cp", Name: "ops", Kind: "json", SecretName: "ops",
		AllClusters: true, CreatedBy: "u"}); err != nil {
		t.Fatal(err)
	}
	read := func() alertrules.ContactPoint {
		c, err := rules.ContactPoint(ctx, "cp")
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	group := func(name string) groupSend {
		a := firingAlert(name, "c")
		a.Labels = map[string]string{"alertname": name}
		return groupSend{Contact: read(), Key: name, Send: true, Active: []alert{a}, Firing: []string{name}, SentAt: planStart}
	}
	to, n := &picky{}, newNotifier(s)
	turn := func(n *notifier, names ...string) {
		w.advance(time.Second)
		e.heldAt.Store(time.Now().UnixNano())
		var due []groupSend
		for _, name := range names {
			due = append(due, group(name))
		}
		n.deliver(ctx, read(), to, nil, s.now(), n.owed(due, s.now())["cp"])
	}

	turn(n, "bad", "good")
	turn(n, "bad", "good") // bad waits, good is sent again
	if got := read().LastError; got == "" {
		t.Fatal("a success of another group cleared the failure")
	}
	// another evaluator knows of no failure until it meets it: what it meets stays
	turn(newNotifier(s), "good", "bad")
	if got := read().LastError; got == "" {
		t.Fatal("the failure that came after a success is not said")
	}
	// the failing group has nothing left to send
	turn(n, "good")
	if got := read().LastError; got != "" {
		t.Fatalf("still said with nothing failing: %q", got)
	}
}

func TestPostgresAResolutionIsToldOnce(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	ctx := context.Background()
	addRule(t, pool, "r")
	e := w.engine(pool)
	to := &heard{}
	e.newSender = func(alertrules.ContactPoint) (sender, error) { return to, nil }
	s := started(t, e)
	w.round(s)

	rules := alertrules.NewStore(pool)
	if _, err := rules.CreateContactPoint(ctx, alertrules.ContactPoint{ID: "cp", Name: "ops", Kind: "json", SecretName: "ops", AllClusters: true, CreatedBy: "u"}); err != nil {
		t.Fatal(err)
	}
	if _, err := rules.PutPolicy(ctx, alertrules.Route{ContactPoint: "cp"}, 0, "u"); err != nil {
		t.Fatal(err)
	}
	n := newNotifier(s)
	turn := func() {
		t.Helper()
		w.advance(6 * time.Minute)
		e.heldAt.Store(time.Now().UnixNano())
		if err := n.flush(ctx); err != nil {
			t.Fatal(err)
		}
		n.wg.Wait()
	}
	turn()
	if _, err := pool.Exec(ctx, `UPDATE alert_instances SET state = 'normal', resolved_at = $1`, w.clock()); err != nil {
		t.Fatal(err)
	}
	turn()
	turn()
	if to.count() != 2 {
		t.Fatalf("%d messages: one firing and one resolved are expected", to.count())
	}
	if last := to.batches[1].Items; len(last) != 1 || !strings.HasPrefix(last[0].Line, "[RESOLVED] r ") {
		t.Fatalf("the resolution: %+v", last)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT coalesce(sum(jsonb_array_length(firing)), 0) FROM alert_notify_log`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d still firing in the send log: %v", left, err)
	}
}
