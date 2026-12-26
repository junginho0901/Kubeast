package alertengine

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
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
)

type heardAlerts struct {
	heard
	posts chan []postableAlert
	fail  error
}

func (h *heardAlerts) PostAlerts(_ context.Context, alerts []postableAlert) error {
	h.posts <- alerts
	return h.fail
}

func taken[T any](t *testing.T, ch chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatal("nothing was sent")
		panic("")
	}
}

// forwardingTo is a forwarder of a session without a database, over the alerts given.
func forwardingTo(now *time.Time, to *heardAlerts, alerts *[]alert) *forwarder {
	clock := func() time.Time { return *now }
	e := &Engine{wall: clock, now: clock, metrics: newEngineMetrics()}
	e.cfg.defaults()
	e.newSender = func(alertrules.ContactPoint) (sender, error) { return to, nil }
	e.heldAt.Store(now.UnixNano())
	s := &session{e: e}
	s.jobs, s.abandon = context.WithCancel(context.Background())
	f := newForwarder(s)
	f.rec = nil
	f.load = func(_ context.Context, _ time.Time, only []string) ([]alert, error) {
		var out []alert
		for _, a := range *alerts {
			if only == nil || slices.Contains(only, a.Fingerprint) {
				out = append(out, a)
			}
		}
		return out, nil
	}
	f.marks = func(context.Context, time.Time) ([]forwardMark, error) {
		var out []forwardMark
		for _, a := range *alerts {
			out = append(out, forwardMark{a.Fingerprint, a.Labels[alertrules.LabelAlertName], a.Firing, a.StartsAt})
		}
		return out, nil
	}
	f.notices = func(context.Context) ([]alert, error) { return nil, nil }
	return f
}

// Every firing alert goes again each minute with a later end although nothing was evaluated; neither the policy nor the
// engine's silences are asked, the contact point's clusters are.
func TestAlertmanagerIsToldAgainOnItsOwnTimer(t *testing.T) {
	now := planStart
	other := firingAlert("b", "elsewhere")
	ended := firingAlert("c", "c1")
	ended.Labels["instance"] = "other" // not the labels of a firing one
	ended.Firing, ended.EndsAt = false, now.Add(-time.Minute)
	alerts := []alert{firingAlert("a", "c1"), other, ended}
	to := &heardAlerts{posts: make(chan []postableAlert, 10)}
	f := forwardingTo(&now, to, &alerts)
	contacts := []alertrules.ContactPoint{{ID: "am", Kind: kindAlertmanager, Version: 1, Clusters: []string{"c1"}}}
	turn := func() {
		f.s.e.heldAt.Store(now.UnixNano())
		f.turn(context.Background(), now, contacts)
		f.wg.Wait()
	}

	turn()
	first := taken(t, to.posts)
	if len(first) != 2 || !first[0].EndsAt.Equal(now.Add(4*time.Minute)) || !first[1].EndsAt.Equal(ended.EndsAt) {
		t.Fatalf("the first send: %+v", first)
	}
	now = now.Add(30 * time.Second)
	turn()
	if len(to.posts) != 0 {
		t.Fatal("sent again within the minute")
	}
	now = now.Add(30 * time.Second)
	turn()
	again := taken(t, to.posts)
	if len(again) != 2 || !again[0].EndsAt.Equal(now.Add(4*time.Minute)) {
		t.Fatalf("the next send: %+v", again)
	}

}

// A firing alert ends four minutes after it was last sent: whatever the failures or the wait asked for, the next try
// comes within a minute, so an outage of three minutes resolves nothing.
func TestAlertmanagerWaitsNeverLongerThanItHoldsAnAlert(t *testing.T) {
	for name, failure := range map[string]error{
		"502":              errors.New("HTTP 502"),
		"Retry-After: 300": &notify.RetryAfterError{Err: errors.New("HTTP 429"), After: 5 * time.Minute},
		"a batch refused":  statusError{http.StatusBadRequest},
	} {
		now := planStart
		alerts := []alert{firingAlert("a", "c1")}
		to := &heardAlerts{posts: make(chan []postableAlert, 100)}
		f := forwardingTo(&now, to, &alerts)
		contacts := []alertrules.ContactPoint{{ID: "am", Kind: kindAlertmanager, Version: 1, AllClusters: true}}
		lastTry, held := now, now.Add(amEnds)
		for range 60 { // ten minutes of turns
			to.fail = nil
			if now.Sub(planStart) > 0 && now.Sub(planStart) < 3*time.Minute {
				to.fail = failure
			}
			f.s.e.heldAt.Store(now.UnixNano())
			f.turn(context.Background(), now, contacts)
			f.wg.Wait()
			for len(to.posts) > 0 {
				<-to.posts
				if now.Sub(lastTry) > amEvery {
					t.Errorf("%s: %v between two tries", name, now.Sub(lastTry))
				}
				lastTry = now
				if to.fail == nil {
					if now.After(held) {
						t.Errorf("%s: the alert had ended %v before it was sent again", name, now.Sub(held))
					}
					held = now.Add(amEnds)
				}
			}
			now = now.Add(10 * time.Second)
		}
	}
}

// Alertmanager knows alerts by their labels: an end with the labels of a firing alert is not sent beside it.
func TestAlertmanagerIsNotToldAnEndUnderAFiringAlertsLabels(t *testing.T) {
	firing := firingAlert("new", "c1")
	ended := firingAlert("old", "c1")
	ended.Labels = maps.Clone(firing.Labels)
	ended.Firing, ended.EndsAt = false, planStart
	for _, alerts := range [][]alert{{firing, ended}, {ended, firing}} {
		now := planStart
		to := &heardAlerts{posts: make(chan []postableAlert, 1)}
		f := forwardingTo(&now, to, &alerts)
		f.turn(context.Background(), now, []alertrules.ContactPoint{{ID: "am", Kind: kindAlertmanager, Version: 1, AllClusters: true}})
		f.wg.Wait()
		got := taken(t, to.posts)
		if len(got) != 1 || !got[0].EndsAt.After(now) || got[0].Annotations[annotationFingerprint] != "c1/new" {
			t.Fatalf("what was posted: %+v", got)
		}
	}
}

// A cluster the inbox does not know keeps no other cluster waiting.
func TestARefusedClusterHoldsBackNoOtherInTheInbox(t *testing.T) {
	now := planStart
	var alerts []alert
	for i := range 3 * inboxPerRequest {
		alerts = append(alerts, firingAlert("a"+strconv.Itoa(i), "gone"))
	}
	alerts = append(alerts, firingAlert("b", "kept"))
	f := forwardingTo(&now, &heardAlerts{posts: make(chan []postableAlert, 1)}, &alerts)
	got := map[string]int{}
	f.post = func(_ context.Context, clusterID string, _ []byte) error {
		got[clusterID]++
		if clusterID == "gone" {
			return statusError{http.StatusNotFound}
		}
		return nil
	}
	f.turn(context.Background(), now, nil)
	f.wg.Wait()
	if got["gone"] != 3 || got["kept"] != 1 || !f.inboxNext.IsZero() {
		t.Fatalf("requests %v, the inbox waits until %v", got, f.inboxNext)
	}
	now = now.Add(10 * time.Second)
	f.s.e.heldAt.Store(now.UnixNano())
	f.turn(context.Background(), now, nil)
	f.wg.Wait()
	if got["gone"] != 3 {
		t.Fatalf("asked again at once: %v", got)
	}
}

// The end of an alert the inbox heard of is held until it takes it, also once the database has let the row go.
func TestTheInboxGetsAnEndTheDatabaseNoLongerHas(t *testing.T) {
	now := planStart
	alerts := []alert{firingAlert("a", "c1")}
	f := forwardingTo(&now, &heardAlerts{posts: make(chan []postableAlert, 1)}, &alerts)
	got := inboxOf(f)
	took := f.post
	turn := func() {
		f.s.e.heldAt.Store(now.UnixNano())
		f.turn(context.Background(), now, nil)
		f.wg.Wait()
	}
	turn()
	taken(t, got)

	f.post = func(context.Context, string, []byte) error { return errors.New("HTTP 503") }
	now = now.Add(time.Minute)
	alerts[0].Firing, alerts[0].EndsAt = false, now
	ended := now
	turn()
	now = now.Add(20 * time.Minute)
	alerts = nil // past resolvedKeep
	turn()
	if len(f.held) != 1 || len(f.sent) != 0 {
		t.Fatalf("held %d, noted %d", len(f.held), len(f.sent))
	}
	f.post = took
	now = now.Add(backoffMost)
	turn()
	one := taken(t, got)["alerts"].([]any)[0].(map[string]any)
	if one["status"] != statusResolved || one["endsAt"] != ended.Format(time.RFC3339Nano) || len(f.held) != 0 {
		t.Fatalf("the end: %v, held %d", one, len(f.held))
	}

	// an alert that ended and started anew while nobody was told: the old occurrence's end goes too
	alerts = []alert{firingAlert("a", "c1")}
	turn()
	taken(t, got)
	old := alerts[0].StartsAt
	alerts[0].StartsAt = now
	now = now.Add(10 * time.Second)
	turn()
	two := taken(t, got)["alerts"].([]any)
	if len(two) != 2 || two[0].(map[string]any)["status"] != statusResolved || two[0].(map[string]any)["startsAt"] != old.Format(time.RFC3339Nano) ||
		two[1].(map[string]any)["status"] != statusFiring || len(f.held) != 0 || !f.sent["a"].firing {
		t.Fatalf("both occurrences: %v", two)
	}
}

// What waits for the inbox is bounded.
func TestTheHeldEndsAreBounded(t *testing.T) {
	now := planStart
	alerts := []alert{firingAlert("a", "c1"), firingAlert("b", "c1"), firingAlert("c", "c1")}
	f := forwardingTo(&now, &heardAlerts{posts: make(chan []postableAlert, 1)}, &alerts)
	f.heldMax = 2
	got := inboxOf(f)
	f.turn(context.Background(), now, nil)
	f.wg.Wait()
	taken(t, got)
	f.post = func(context.Context, string, []byte) error { return errors.New("HTTP 503") }
	alerts = nil
	now = now.Add(time.Minute)
	f.s.e.heldAt.Store(now.UnixNano())
	f.turn(context.Background(), now, nil)
	f.wg.Wait()
	if len(f.held) != 2 {
		t.Fatalf("held %d", len(f.held))
	}
}

// A request that did not get an answer says why, and no word of it names the address.
func TestAFailedSendSaysWhyWithoutTheAddress(t *testing.T) {
	secure := httptest.NewTLSServer(http.NotFoundHandler())
	defer secure.Close()
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	for address, want := range map[string]string{closed.URL: "the connection was refused", secure.URL: "the certificate was refused"} {
		err := postJSON(context.Background(), noRedirectClient(installerRule), address+"/secret-path", nil, nil, time.Now)
		said := sayFailure(err)
		host := strings.TrimPrefix(strings.TrimPrefix(address, "https://"), "http://")
		if said != want || strings.Contains(said, host) || strings.Contains(said, "secret-path") {
			t.Errorf("%q for %s, want %q", said, address, want)
		}
	}
}

func writeSecret(t *testing.T, dir, name, key, value string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, name), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name, key), []byte(value), 0o600); err != nil {
		t.Fatal(err)
	}
}

func inboxOf(f *forwarder) chan map[string]any {
	got := make(chan map[string]any, 20)
	f.post = func(_ context.Context, clusterID string, body []byte) error {
		var m map[string]any
		if err := json.Unmarshal(body, &m); err != nil {
			return err
		}
		m["cluster"] = clusterID
		got <- m
		return nil
	}
	return got
}

// The inbox hears of an alert when it starts, when it ends and each hour it goes on; the engine's alerts about its own
// rules stay out, and what leaves is redacted.
func TestTheInboxHearsOfChangesAndEveryHour(t *testing.T) {
	now := planStart
	failing := firingAlert("e", "c1")
	failing.Labels = map[string]string{alertrules.LabelAlertName: alertrules.AlertRuleError}
	first := firingAlert("a", "c1")
	first.Labels["password"] = "hunter2"
	alerts := []alert{first, firingAlert("b", "c2"), failing}
	f := forwardingTo(&now, &heardAlerts{posts: make(chan []postableAlert, 1)}, &alerts)
	got := inboxOf(f)
	turn := func() {
		f.s.e.heldAt.Store(now.UnixNano())
		f.turn(context.Background(), now, nil)
		f.wg.Wait()
	}

	turn()
	if len(got) != 2 {
		t.Fatalf("one message for each cluster, got %d", len(got))
	}
	m := <-got
	<-got
	raw, _ := json.Marshal(m)
	if m["cluster"] != "c1" || m["version"] != "4" || strings.Contains(string(raw), "hunter2") || strings.Contains(string(raw), alertrules.AlertRuleError) {
		t.Fatalf("the message: %s", raw)
	}
	now = now.Add(10 * time.Second)
	turn()
	if len(got) != 0 {
		t.Fatal("told again with nothing changed")
	}
	alerts[0].Firing, alerts[0].EndsAt = false, now
	turn()
	m = taken(t, got)
	if one := m["alerts"].([]any)[0].(map[string]any); one["status"] != statusResolved || one["endsAt"] == nil || len(got) != 0 {
		t.Fatalf("the end: %v", m)
	}
	now = now.Add(inboxAgain)
	turn()
	if m = taken(t, got); m["cluster"] != "c2" || len(got) != 0 {
		t.Fatalf("an hour on, the firing one alone: %v", m)
	}
}

func TestInboxRequestsStayUnderTheCap(t *testing.T) {
	var alerts []alert
	for i := range 250 {
		a := firingAlert(strings.Repeat("f", i%7)+string(rune('a'+i%26)), "c1")
		a.Description = strings.Repeat("x", 500)
		alerts = append(alerts, a)
	}
	n := 0
	for _, r := range inboxRequests(alerts, planStart) {
		if len(r.alerts) > inboxPerRequest || len(r.body) > inboxRequestBytes+1024 {
			t.Fatalf("a request of %d alerts and %d bytes", len(r.alerts), len(r.body))
		}
		n += len(r.alerts)
	}
	if n != len(alerts) {
		t.Fatalf("%d of %d alerts are in a request", n, len(alerts))
	}
}

func TestAlertmanagerRequests(t *testing.T) {
	var mu sync.Mutex
	var paths []string
	var bodies [][]postableAlert
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		paths = append(paths, r.URL.Path)
		var got []postableAlert
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &got)
		bodies = append(bodies, got)
		if status == http.StatusTooManyRequests {
			w.Header().Set("Retry-After", "7")
		}
		if status == http.StatusTemporaryRedirect {
			w.Header().Set("Location", "/elsewhere")
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte("the words of the destination"))
	}))
	defer srv.Close()
	address := srv.URL + "/am"
	// the test server is on loopback, which the rule refuses: its client is used in the rule's place
	client := noRedirectClient(installerRule)
	client.Transport = noLocation{http.DefaultTransport}
	a := &amSender{read: func() (string, error) { return address, nil }, client: client, now: time.Now}

	if err := a.PostAlerts(context.Background(), make([]postableAlert, amPerRequest+1)); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(paths, []string{"/am/api/v2/alerts", "/am/api/v2/alerts"}) || len(bodies[0]) != amPerRequest || len(bodies[1]) != 1 {
		t.Fatalf("requests: %v, %d bodies", paths, len(bodies))
	}
	// an alert the destination refuses keeps the later requests from none of the others; a destination that fails does
	for code, requests := range map[int]int{http.StatusBadRequest: 2, http.StatusServiceUnavailable: 1} {
		status, paths = code, nil
		err := a.PostAlerts(context.Background(), make([]postableAlert, amPerRequest+1))
		if err == nil || len(paths) != requests || sayFailure(err) != "the destination answered HTTP "+strconv.Itoa(code) {
			t.Fatalf("a %d: %v after %d requests", code, err, len(paths))
		}
	}
	// and a request stays under the cap of a proxy in front
	status, paths, bodies = http.StatusOK, nil, nil
	large := make([]postableAlert, 3)
	for i := range large {
		large[i].Annotations = map[string]string{"description": strings.Repeat("x", amRequestBytes/2)}
	}
	if err := a.PostAlerts(context.Background(), large); err != nil || len(paths) != 3 {
		t.Fatalf("large alerts: %v in %d requests", err, len(paths))
	}
	status, paths = http.StatusTooManyRequests, []string{"", ""}
	address = srv.URL + "/api/v2/alerts"
	err := a.PostAlerts(context.Background(), make([]postableAlert, 1))
	if wait, ok := askedWait(err); !ok || wait != 7*time.Second || strings.Contains(err.Error(), "words") || paths[2] != "/api/v2/alerts" {
		t.Fatalf("a 429: %v %v", err, paths)
	}
	status = http.StatusTemporaryRedirect
	before := len(paths)
	if err := a.PostAlerts(context.Background(), make([]postableAlert, 1)); err == nil || len(paths) != before+1 {
		t.Fatalf("a redirect is not followed: %v %v", err, paths)
	}

	// the Secret's address goes through the rule of a contact point
	files := secretFiles{dir: t.TempDir(), names: []string{"am"}}
	writeSecret(t, files.dir, "am", "url", srv.URL)
	made, err := files.newSender(alertrules.ContactPoint{Kind: kindAlertmanager, SecretName: "am"}, []string{"alerts.example"})
	if err != nil {
		t.Fatal(err)
	}
	if err := made.(alertPoster).PostAlerts(context.Background(), make([]postableAlert, 1)); err == nil || len(paths) != before+1 ||
		!strings.Contains(sayFailure(err), allowedSetting) {
		t.Fatalf("a host off the list: %v", err)
	}
}

// Two alerts that differ only in a value that is redacted stay two in an Alertmanager, which tells alerts apart by their
// labels alone.
func TestRedactedAlertsStayApartInAlertmanager(t *testing.T) {
	a, b := firingAlert("fa", "c1"), firingAlert("fb", "c1")
	a.Labels["password"], b.Labels["password"] = "hunter2", "swordfish"
	first, second := postable(a, planStart), postable(b, planStart)
	raw, _ := json.Marshal([]postableAlert{first, second})
	if strings.Contains(string(raw), "hunter2") || strings.Contains(string(raw), "swordfish") {
		t.Fatalf("not redacted: %s", raw)
	}
	if maps.Equal(first.Labels, second.Labels) {
		t.Fatalf("one alert to an Alertmanager: %s", raw)
	}
	// an alert with nothing redacted keeps the labels it had
	if plain := firingAlert("fc", "c1"); !maps.Equal(postable(plain, planStart).Labels, plain.Labels) {
		t.Fatalf("%v", postable(plain, planStart).Labels)
	}
}
