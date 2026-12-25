package alertengine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/notify"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

type heard struct {
	mu      sync.Mutex
	batches []notify.Batch
}

func (h *heard) Send(_ context.Context, b notify.Batch) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.batches = append(h.batches, b)
	return nil
}

func (h *heard) count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.batches)
}

// Without the proof of the lock nothing is sent: the engine here has no database, so a send that went on would also
// stop the test at its log.
func TestNothingIsSentOnAStaleProofOfTheLock(t *testing.T) {
	e := &Engine{wall: time.Now, now: time.Now}
	e.heldAt.Store(time.Now().Add(-lockProof - time.Second).UnixNano())
	s := &session{e: e}
	to := &heard{}
	newNotifier(s).deliver(context.Background(), alertrules.ContactPoint{ID: "cp", Kind: "slack"}, to, nil, time.Now(),
		[]groupSend{{Key: "k", Send: true, Active: []alert{firingAlert("a", "c")}, Firing: []string{"a"}}})
	if to.count() != 0 {
		t.Fatalf("sent %d messages", to.count())
	}
}

func keysOf(sends []groupSend) []string {
	var out []string
	for _, g := range sends {
		out = append(out, g.Key)
	}
	return out
}

// A group that failed waits by itself and goes behind the others; a 429 or a Retry-After rests the contact point.
func TestAFailedGroupWaitsWithoutHoldingTheOthers(t *testing.T) {
	now := planStart
	e := &Engine{wall: func() time.Time { return now }, now: func() time.Time { return now }}
	n := newNotifier(&session{e: e})
	c := alertrules.ContactPoint{ID: "cp", Version: 1}
	groups := []groupSend{{Contact: c, Key: "bad", Send: true}, {Contact: c, Key: "good", Send: true}}

	if n.failed(c, "bad", false, errors.New("webhook slack: HTTP 500")) {
		t.Fatal("one group's refusal rests the contact point")
	}
	if got := keysOf(n.owed(groups, now)["cp"]); !slices.Equal(got, []string{"good"}) {
		t.Fatalf("while the group waits: %v", got)
	}
	if got := keysOf(n.owed(groups, now.Add(backoffFirst))["cp"]); !slices.Equal(got, []string{"good", "bad"}) {
		t.Fatalf("after its wait: %v", got)
	}
	// the wait grows and ends at backoffMost
	for range 20 {
		n.failed(c, "bad", false, errors.New("webhook slack: HTTP 500"))
	}
	if got := n.backoffs["cp\x00bad"].until.Sub(now); got != backoffMost {
		t.Fatalf("the longest wait: %v", got)
	}
	changed := c
	changed.Version = 2
	if got := n.owed([]groupSend{{Contact: changed, Key: "bad", Send: true}}, now)["cp"]; len(got) != 1 {
		t.Fatal("a changed contact point still waits")
	}
	for _, err := range []error{&notify.RetryAfterError{Err: errors.New("webhook teams: HTTP 503"), After: time.Minute},
		errors.New("webhook slack: HTTP 429")} {
		if !n.failed(c, "bad", false, err) {
			t.Fatalf("%v does not rest the contact point", err)
		}
		if got := n.owed(groups, now)["cp"]; len(got) != 0 {
			t.Fatalf("sent while the contact point rests: %v", keysOf(got))
		}
		n.worked(c.ID, "bad")
	}
	many := make([]groupSend, sendsPerFlush+10)
	for i := range many {
		many[i] = groupSend{Contact: c, Key: strconv.Itoa(i), Send: true}
	}
	if got := n.owed(many, now)["cp"]; len(got) != sendsPerFlush {
		t.Fatalf("%d groups in one turn", len(got))
	}
}

// Of the groups that failed the longest waiting goes first, and a failure is remembered however long ago while the
// group still has something to send.
func TestFailedGroupsTakeTurns(t *testing.T) {
	now := planStart
	e := &Engine{wall: func() time.Time { return now }, now: func() time.Time { return now }}
	n := newNotifier(&session{e: e})
	c := alertrules.ContactPoint{ID: "cp", Version: 1}
	groups := []groupSend{{Contact: c, Key: "a", Send: true}, {Contact: c, Key: "b", Send: true}, {Contact: c, Key: "good", Send: true}}
	n.failed(c, "b", false, errors.New("webhook slack: HTTP 500"))
	now = now.Add(time.Second)
	n.failed(c, "a", false, errors.New("webhook slack: HTTP 500"))
	if got := keysOf(n.owed(groups, now.Add(time.Hour))["cp"]); !slices.Equal(got, []string{"good", "b", "a"}) {
		t.Fatalf("an hour later: %v", got)
	}
	n.owed(groups[2:], now)
	if len(n.backoffs) != 0 {
		t.Fatalf("kept for groups with nothing to send: %v", n.backoffs)
	}
}

// A contact point that goes on failing is in the audit log at first and then once an hour, with the count.
func TestAFailingContactPointIsAuditedOnceAnHour(t *testing.T) {
	w := newWorld(t)
	n := newNotifier(&session{e: w.engine(nil)})
	failure := errors.New("webhook slack: HTTP 500")
	// last_error already says what each send got, so no database is written
	down := alertrules.ContactPoint{ID: "cp", Kind: "slack", Version: 1, LastError: sayFailure(failure)}
	up := down
	up.LastError = ""
	send := func(c alertrules.ContactPoint, err error) { n.record(context.Background(), c, "k", 1, false, err) }
	rows := func(want int, last string) {
		t.Helper()
		if len(w.records) != want || !strings.Contains(string(w.records[want-1].After), `"failures":`) != (last == "") ||
			!strings.Contains(string(w.records[want-1].After), last) {
			t.Fatalf("%d rows, want %d with %q: %s", len(w.records), want, last, w.records[len(w.records)-1].After)
		}
	}
	for range 5 {
		send(down, failure)
	}
	rows(1, "")
	w.advance(failureRowEvery)
	send(down, failure)
	rows(2, `"failures":5`)
	send(down, failure)
	send(up, nil)
	rows(3, `"failures":1`)
	send(up, nil)
	rows(4, "")
}

func TestAnEndedNoticeIsToldByName(t *testing.T) {
	e := &Engine{wall: time.Now, now: time.Now}
	s := &session{e: e}
	rules := []alertrules.Rule{{ID: "r", Name: "r", ClusterID: "c"}}
	fp := noticeOf(rules[0], nil, alertrules.AlertRuleSuspended, alertrules.DisabledOwnerGone).Fingerprint
	got := s.endedNotices(rules, map[string]bool{fp: true}, planStart)
	if len(got) != 1 || got[0].Firing || got[0].Fingerprint != fp || got[0].Labels["alertname"] != alertrules.AlertRuleSuspended ||
		got[0].Summary != "The notice about the rule r has ended" {
		t.Fatalf("%+v", got)
	}
}

// A stop lets the send under way go on and waits for it; a lost lock ends it at once.
func TestStoppingWaitsForTheSendUnderWay(t *testing.T) {
	jobs, lose := context.WithCancel(context.Background())
	defer lose()
	e := &Engine{cfg: Config{Flush: time.Hour}, newSender: func(alertrules.ContactPoint) (sender, error) { return &heard{}, nil }}
	n := newNotifier(&session{e: e, jobs: jobs})
	ctx, stop := context.WithCancel(context.Background())
	under, release, returned := make(chan context.Context), make(chan struct{}), make(chan struct{})
	n.start(ctx, alertrules.ContactPoint{ID: "cp"}, func(c context.Context, _ sender, _ error) {
		under <- c
		<-release
	})
	send := <-under
	stop()
	go func() {
		n.run(ctx)
		close(returned)
	}()
	select {
	case <-returned:
		t.Fatal("stopped before the send ended")
	case <-send.Done():
		t.Fatal("the send was cut at once")
	case <-time.After(100 * time.Millisecond):
	}
	lose()
	select {
	case <-send.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("the send goes on without the lock")
	}
	close(release)
	<-returned
}

func TestAHostOffTheAllowedListIsRefused(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "ops"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ops", "url"), []byte("https://other.example.test/T0/secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	f := secretFiles{dir: dir, names: []string{"ops"}}
	to, err := f.newSender(alertrules.ContactPoint{ID: "cp", Kind: "slack", SecretName: "ops"}, []string{"allowed.example.test"})
	if err == nil {
		err = to.Send(context.Background(), testBatch("cp", planStart))
	}
	var refused storeurl.Refusal
	if !errors.As(err, &refused) {
		t.Fatalf("not refused by the address rule: %v", err)
	}
	if said := sayFailure(err); strings.Contains(said, "secret") || strings.Contains(said, "other.example") {
		t.Fatalf("said as %q", said)
	}
}

// A plan older than turnFor begins no more messages.
func TestAnOldPlanSendsNothing(t *testing.T) {
	e := &Engine{wall: time.Now, now: time.Now}
	e.heldAt.Store(time.Now().UnixNano())
	to := &heard{}
	newNotifier(&session{e: e}).deliver(context.Background(), alertrules.ContactPoint{ID: "cp", Kind: "slack"}, to, nil,
		time.Now().Add(-turnFor), []groupSend{{Key: "k", Send: true, Active: []alert{firingAlert("a", "c")}, Firing: []string{"a"}}})
	if to.count() != 0 {
		t.Fatalf("sent %d messages", to.count())
	}
}

func TestPostgresTheSendLogOutlivesAFailedPage(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	ctx := context.Background()
	addRule(t, pool, "r")
	addRule(t, pool, "s")
	e := w.engine(pool)
	to := &failing{}
	e.newSender = func(alertrules.ContactPoint) (sender, error) { return to, nil }
	s := started(t, e)
	w.round(s)

	rules := alertrules.NewStore(pool)
	if _, err := rules.CreateContactPoint(ctx, alertrules.ContactPoint{ID: "cp", Name: "ops", Kind: "pagerduty", SecretName: "ops", AllClusters: true, CreatedBy: "u"}); err != nil {
		t.Fatal(err)
	}
	if _, err := rules.PutPolicy(ctx, alertrules.Route{ContactPoint: "cp"}, 0, "u"); err != nil {
		t.Fatal(err)
	}
	w.advance(time.Minute)
	e.heldAt.Store(time.Now().UnixNano())
	n := newNotifier(s)
	if err := n.flush(ctx); err != nil {
		t.Fatal(err)
	}
	n.wg.Wait()
	// both groups were tried, and both incidents are known although neither page was answered
	if to.count() != 2 {
		t.Fatalf("%d pages tried", to.count())
	}
	var kept int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM alert_notify_log WHERE jsonb_array_length(firing) = 1
		AND sent_at = to_timestamp(0)`).Scan(&kept); err != nil || kept != 2 {
		t.Fatalf("%d groups written ahead: %v", kept, err)
	}

	// the engine sends a requested test, keeps what it got and clears the request
	said := func() (lastError string, requested bool) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT last_error, test_requested_at IS NOT NULL FROM alert_contact_points WHERE id = 'cp'`).
			Scan(&lastError, &requested); err != nil {
			t.Fatal(err)
		}
		return lastError, requested
	}
	if got, _ := said(); got != "the destination answered HTTP 500" {
		t.Fatalf("last_error after a failed send: %q", got)
	}
	if err := rules.RequestContactTest(ctx, "cp"); err != nil {
		t.Fatal(err)
	}
	if err := n.flush(ctx); err != nil {
		t.Fatal(err)
	}
	n.wg.Wait()
	if got, requested := said(); got != "the destination answered HTTP 500" || requested || to.count() != 3 {
		t.Fatalf("after the test: %q, still requested %v, %d pages", got, requested, to.count())
	}
}

// failing takes every batch and refuses it.
type failing struct{ heard }

func (f *failing) Send(ctx context.Context, b notify.Batch) error {
	_ = f.heard.Send(ctx, b)
	return errors.New("webhook pagerduty: HTTP 500")
}

func TestAFailureIsSaidWithoutTheAddress(t *testing.T) {
	for _, err := range []error{
		errors.New("webhook slack: dial tcp 10.1.2.3:443: connect: connection refused"),
		errors.New("webhook json: lookup hooks.internal.example on 10.0.0.2:53: no such host"),
		errors.New("smtp dial mail.internal.example:587: dial tcp 10.1.2.3:587: i/o timeout"),
		errors.New("something else about hooks.internal.example"),
	} {
		if said := sayFailure(err); strings.Contains(said, "internal") || strings.Contains(said, "10.") {
			t.Errorf("%v is said as %q", err, said)
		}
	}
	if said := sayFailure(errors.New("webhook slack: HTTP 500")); said != "the destination answered HTTP 500" {
		t.Errorf("a status: %q", said)
	}
}

func TestSecretFilesAreReadByNameAndNeverRepeated(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "ops"), 0o700); err != nil {
		t.Fatal(err)
	}
	for key, value := range map[string]string{"url": "https://hooks.example.test/T0/secret\n", "botToken": "123:abc", "port": "not-a-port"} {
		if err := os.WriteFile(filepath.Join(dir, "ops", key), []byte(value), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f := secretFiles{dir: dir, names: []string{"ops"}, baseURLs: map[string]string{"ops": "https://bot.example.test"}}
	if v, err := f.webhook("ops", "slack"); err != nil || v.URL != "https://hooks.example.test/T0/secret" {
		t.Fatalf("slack: %v", err)
	}
	// a telegram address comes from the chart, never from the Secret
	if v, err := f.webhook("ops", "telegram"); err != nil || v.URL != "https://bot.example.test" || v.BotToken != "123:abc" {
		t.Fatalf("telegram: %v", err)
	}
	if _, err := f.webhook("other", "slack"); err == nil {
		t.Fatal("a Secret the chart does not name was read")
	}
	if _, err := f.email("ops"); err == nil || strings.Contains(err.Error(), "not-a-port") {
		t.Fatalf("a bad port: %v", err)
	}
}

func TestPostgresAFiringAlertIsSentLoggedAndRepeated(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	ctx := context.Background()
	rule := addRule(t, pool, "r")
	e := w.engine(pool)
	to := &heard{}
	e.newSender = func(alertrules.ContactPoint) (sender, error) { return to, nil }
	s := started(t, e)
	w.round(s)

	rules := alertrules.NewStore(pool)
	if _, err := rules.CreateContactPoint(ctx, alertrules.ContactPoint{ID: "cp", Name: "ops", Kind: "slack", SecretName: "ops", AllClusters: true, CreatedBy: "u"}); err != nil {
		t.Fatal(err)
	}
	if _, err := rules.PutPolicy(ctx, alertrules.Route{ContactPoint: "cp"}, 0, "u"); err != nil {
		t.Fatal(err)
	}
	silence := func(id, clusterID string) {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_engine_silences (id, cluster_id, matchers, starts_at, ends_at, comment, created_by)
			VALUES ($1, $2, '[{"name":"alertname","value":"r","isRegex":false,"isEqual":true}]', $3, $4, 'deploy', 'u')`,
			id, clusterID, w.clock().Add(-time.Hour), w.clock().Add(100*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	silence("other", "not-c")
	n := newNotifier(s)
	turn := func(later time.Duration) {
		t.Helper()
		w.advance(later)
		e.heldAt.Store(time.Now().UnixNano())
		if err := n.flush(ctx); err != nil {
			t.Fatal(err)
		}
		n.wg.Wait()
	}
	turn(time.Minute)
	turn(time.Minute)
	if to.count() != 1 {
		t.Fatalf("%d messages after two turns", to.count())
	}
	if got := load(t, pool, rule.ID); len(got.Instances) != 1 || !got.Instances[0].Sent {
		t.Fatalf("the instance is not marked as sent: %+v", got.Instances)
	}
	turn(5 * time.Hour)
	if to.count() != 2 {
		t.Fatalf("%d messages after the repeat time", to.count())
	}
	silence("own", "c")
	turn(5 * time.Hour)
	if to.count() != 2 {
		t.Fatalf("%d messages: a silenced alert was repeated", to.count())
	}
	// the statements that read the send log run
	s.pass(ctx)
	if err := s.e.db.trimHistory(ctx, s.epoch, w.clock(), historyRows, historyChunk); err != nil {
		t.Fatal(err)
	}
}
