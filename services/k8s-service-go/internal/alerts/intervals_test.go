package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

func at(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func setOf(t *testing.T, periods string) intervalSet {
	t.Helper()
	var n []yaml.Node
	if err := yaml.Unmarshal([]byte(periods), &n); err != nil {
		t.Fatal(err)
	}
	set := intervalSet{}
	set.add("x", n)
	return set
}

const allDay = `[{times: [{start_time: "00:00", end_time: "24:00"}]}]`

func intervalStateOf(set intervalSet, now time.Time) IntervalState {
	budget := maxSearchWork
	return set.state("x", now, &budget)
}

func TestIntervals_AsAlertmanagerReadsThem(t *testing.T) {
	cases := []struct {
		name, periods string
		at            map[string]string
	}{
		{"start in, end minute out", `[{times: [{start_time: "09:00", end_time: "17:00"}]}]`, map[string]string{
			"2026-12-23T08:59:59Z": "out", "2026-12-23T09:00:00Z": "in", "2026-12-23T16:59:59Z": "in", "2026-12-23T17:00:00Z": "out"}},
		{"24:00 is the end of the day", `[{times: [{start_time: "23:00", end_time: "24:00"}]}]`, map[string]string{
			"2026-12-23T23:59:59Z": "in", "2026-12-24T00:00:00Z": "out"}},
		{"weekdays, a range and UTC when no zone is named", `[{weekdays: ["monday:friday"]}]`, map[string]string{
			"2026-12-25T23:59:00Z": "in", "2026-12-26T00:00:00Z": "out", "2026-12-26T08:00:00+09:00": "in"}},
		{"the zone of the entry", `[{weekdays: [saturday], location: Asia/Seoul}]`, map[string]string{
			"2026-12-25T15:00:00Z": "in", "2026-12-25T14:59:00Z": "out"}},
		{"the last day of a month", `[{days_of_month: ["-1"]}]`, map[string]string{
			"2027-02-28T12:00:00Z": "in", "2028-02-28T12:00:00Z": "out", "2028-02-29T12:00:00Z": "in", "2026-12-31T00:00:00Z": "in"}},
		{"the last three days", `[{days_of_month: ["-3:-1"]}]`, map[string]string{
			"2027-04-27T00:00:00Z": "out", "2027-04-28T00:00:00Z": "in"}},
		{"a day the month does not have", `[{days_of_month: ["31"]}]`, map[string]string{
			"2027-04-30T12:00:00Z": "out", "2027-05-31T12:00:00Z": "in"}},
		{"months by name and number, and years", `[{months: ["january:march", "12"], years: ["2026:2027"]}]`, map[string]string{
			"2026-12-01T00:00:00Z": "in", "2027-03-31T23:00:00Z": "in", "2027-04-01T00:00:00Z": "out", "2028-01-01T00:00:00Z": "out"}},
		{"every field holds together", `[{weekdays: [wednesday], times: [{start_time: "01:00", end_time: "02:00"}]}]`, map[string]string{
			"2026-12-23T01:30:00Z": "in", "2026-12-24T01:30:00Z": "out"}},
		{"any one entry", `[{weekdays: [monday]}, {weekdays: [wednesday]}]`, map[string]string{
			"2026-12-23T00:00:00Z": "in", "2026-12-22T00:00:00Z": "out"}},
		// the store drops an empty list: `weekdays: []`, never, arrives as this
		{"an entry with no condition is not known", `[{}]`, map[string]string{"2026-12-23T00:00:00Z": "unknown"}},
		{"nor one that names a zone alone", `[{location: Asia/Seoul}]`, map[string]string{"2026-12-23T00:00:00Z": "unknown"}},
		{"a weekday range that wraps the week", `[{weekdays: ["friday:monday"]}]`, map[string]string{
			"2026-12-26T12:00:00Z": "in", "2026-12-28T12:00:00Z": "in", "2026-12-23T12:00:00Z": "out"}},
		{"the last day of a month in which the clocks changed", `[{days_of_month: ["-1"], location: America/New_York}]`, map[string]string{
			"2027-03-31T16:00:00Z": "in", "2027-03-30T16:00:00Z": "out"}},
		{"no entry is never", `[]`, map[string]string{"2026-12-23T00:00:00Z": "out"}},
		{"clocks jump forward over the range", `[{times: [{start_time: "02:00", end_time: "03:00"}], location: America/New_York}]`, map[string]string{
			"2027-03-14T06:59:00Z": "out", "2027-03-14T07:00:00Z": "out", "2027-03-15T06:30:00Z": "in"}},
		{"clocks fall back and the range comes twice", `[{times: [{start_time: "01:30", end_time: "02:00"}], location: America/New_York}]`, map[string]string{
			"2026-11-01T05:45:00Z": "in", "2026-11-01T06:10:00Z": "out", "2026-11-01T06:45:00Z": "in"}},
		{"a zone nobody knows", `[{location: Mars/Base}]`, map[string]string{"2026-12-23T00:00:00Z": "unknown"}},
		{"the reader's own zone", `[{location: Local}]`, map[string]string{"2026-12-23T00:00:00Z": "unknown"}},
		{"a key this does not know", `[{weekdays: [monday], holidays: true}]`, map[string]string{"2026-12-21T00:00:00Z": "unknown"}},
		{"a value Alertmanager refuses", `[{times: [{start_time: "17:00", end_time: "09:00"}]}]`, map[string]string{"2026-12-23T12:00:00Z": "unknown"}},
		{"one entry read and holding decides", `[{weekdays: [wednesday]}, {location: Mars/Base}]`, map[string]string{
			"2026-12-23T00:00:00Z": "in", "2026-12-22T00:00:00Z": "unknown"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			set := setOf(t, c.periods)
			for when, want := range c.at {
				if got := set.at("x", at(t, when)); got != want {
					t.Errorf("at %s: %s, want %s", when, got, want)
				}
			}
		})
	}
}

func TestIntervals_NextChange(t *testing.T) {
	cases := []struct {
		name, periods, now, next string
		never                    bool
	}{
		{"the range ends", `[{times: [{start_time: "09:00", end_time: "17:00"}]}]`, "2026-12-23T10:00:00Z", "2026-12-23T17:00:00Z", false},
		{"the range starts tomorrow", `[{times: [{start_time: "09:00", end_time: "17:00"}]}]`, "2026-12-23T18:00:00Z", "2026-12-24T09:00:00Z", false},
		{"over midnight in two entries", `[{times: [{start_time: "22:00", end_time: "24:00"}]}, {times: [{start_time: "00:00", end_time: "06:00"}]}]`, "2026-12-23T23:00:00Z", "2026-12-24T06:00:00Z", false},
		{"a midnight in the entry's zone", `[{weekdays: [wednesday], location: Asia/Seoul}]`, "2026-12-23T01:00:00Z", "2026-12-23T15:00:00Z", false},
		{"a month months away", `[{months: [june]}]`, "2026-12-23T00:00:00Z", "2027-06-01T00:00:00Z", false},
		{"the clocks jump out of the range", `[{times: [{start_time: "01:30", end_time: "02:30"}], location: America/New_York}]`, "2027-03-14T06:45:00Z", "2027-03-14T07:00:00Z", false},
		{"the clocks fall back out of the range", `[{times: [{start_time: "01:30", end_time: "02:00"}], location: America/New_York}]`, "2026-11-01T05:45:00Z", "2026-11-01T06:00:00Z", false},
		{"and into it again", `[{times: [{start_time: "01:30", end_time: "02:00"}], location: America/New_York}]`, "2026-11-01T06:10:00Z", "2026-11-01T06:30:00Z", false},
		{"past years only", `[{years: ["2020:2025"]}]`, "2026-12-23T00:00:00Z", "", true},
		{"no entry", `[]`, "2026-12-23T00:00:00Z", "", true},
		{"always", allDay, "2026-12-23T00:00:00Z", "", false},
		{"further than the search", `[{years: ["2030"]}]`, "2026-12-23T00:00:00Z", "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			st := intervalStateOf(setOf(t, c.periods), at(t, c.now))
			next := ""
			if st.NextChange != nil {
				next = st.NextChange.Format(time.RFC3339)
			}
			if next != c.next || st.NeverAgain != c.never {
				t.Fatalf("next %q never %v, want %q %v", next, st.NeverAgain, c.next, c.never)
			}
		})
	}
}

func TestIntervals_TheDefinitionInTheConfigurationsWords(t *testing.T) {
	st := intervalStateOf(setOf(t, `[{times: [{start_time: "09:00", end_time: "17:00"}], weekdays: ["monday:friday"], days_of_month: ["1:-1"], months: ["january:march"], years: ["2026"], location: Asia/Seoul}]`), at(t, "2026-12-23T00:00:00Z"))
	got, _ := json.Marshal(st.Definition)
	want := `[{"times":[{"start_time":"09:00","end_time":"17:00"}],"weekdays":["monday:friday"],"days_of_month":["1:-1"],"months":["january:march"],"years":["2026"],"location":"Asia/Seoul","local_time":"Wed 2026-12-23 09:00 KST"}]`
	if string(got) != want {
		t.Fatalf("%s", got)
	}
	if st := intervalStateOf(setOf(t, `[{weekdays: [wednesday]}]`), at(t, "2026-12-23T00:00:00Z")); st.Definition[0].Location != "UTC" || st.Definition[0].LocalTime != "Wed 2026-12-23 00:00 UTC" {
		t.Fatalf("%+v", st.Definition)
	}
}

func TestIntervals_TheSearchForTheNextChangeIsBoundedAndKept(t *testing.T) {
	// 40 entries of a year past the search, 100 times over: each search looks at every one on each of 400 days
	entry := `{years: ["2030"]}`
	periods := "[" + strings.TrimSuffix(strings.Repeat(entry+",", 40), ",") + "]"
	set := intervalSet{}
	var names []string
	for i := 0; i < maxIntervalNames; i++ {
		name := fmt.Sprintf("n%03d", i)
		set[name] = setOf(t, periods)["x"]
		names = append(names, name)
	}
	now := at(t, "2026-12-23T00:00:00Z")
	started := time.Now()
	states := set.states(names, now)
	took := time.Since(started)
	cut := 0
	for _, s := range states {
		if s.NoteCode == "not_searched" {
			cut++
		}
		if s.Now != "out" {
			t.Fatalf("the state is worked out whatever the limit: %+v", s)
		}
	}
	if len(states) != maxIntervalNames || cut < maxIntervalNames/2 {
		t.Fatalf("%d states, %d without a search (%s)", len(states), cut, took)
	}
	// what one answer found the next takes as it is
	none := 0
	if st := set.state("n000", now.Add(time.Second), &none); st.NoteCode == "not_searched" {
		t.Fatalf("searched again: %+v", st)
	}
	none = 0
	if st := set.state("n099", now, &none); st.NoteCode != "not_searched" {
		t.Fatalf("%+v", st)
	}
}

func TestIntervals_Hold(t *testing.T) {
	set := intervalSet{}
	for name, periods := range map[string]string{"on": allDay, "off": `[]`, "off2": `[]`, "bad": `[{location: Mars/Base}]`} {
		set[name] = setOf(t, periods)["x"]
	}
	cases := []struct {
		name         string
		mute, active []string
		state, by    string
	}{
		{"none", nil, nil, "", ""},
		{"mute, inside", []string{"on"}, nil, "held", "on"},
		{"mute, outside", []string{"off"}, nil, "not_held", ""},
		{"mute, one of several inside", []string{"off", "on"}, nil, "held", "on"},
		{"active, inside", nil, []string{"on"}, "not_held", ""},
		{"active, outside", nil, []string{"off"}, "held", "off"},
		{"active, one of several inside", nil, []string{"off", "on"}, "not_held", ""},
		{"active, all outside", nil, []string{"off", "off2"}, "held", "off,off2"},
		{"both, muted inside the active time", []string{"on"}, []string{"on"}, "held", "on"},
		{"both, outside the active time", []string{"off"}, []string{"off2"}, "held", "off2"},
		{"both, sends", []string{"off"}, []string{"on"}, "not_held", ""},
		{"a name not defined", []string{"gone"}, nil, "unknown", "gone"},
		{"a name not defined beside one inside", []string{"on", "gone"}, nil, "unknown", "gone"},
		{"mute that cannot be read", []string{"bad"}, nil, "unknown", "bad"},
		{"active that cannot be read", nil, []string{"off", "bad"}, "unknown", "bad"},
		{"active that cannot be read beside one inside", nil, []string{"bad", "on"}, "not_held", ""},
		{"held whatever the unread one says", []string{"bad", "on"}, nil, "held", "on"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h := set.hold(c.mute, c.active, at(t, "2026-12-23T00:00:00Z"))
			state, by := "", ""
			if h != nil {
				state, by = h.State, strings.Join(h.By, ",")
			}
			if state != c.state || by != c.by {
				t.Fatalf("%q by %q, want %q by %q", state, by, c.state, c.by)
			}
		})
	}
}

const heldConfig = `
route:
  receiver: default
  routes:
    - matchers: ['team="db"']
      receiver: dba
      mute_time_intervals: [night]
      continue: true
      routes:
        - matchers: ['tier="one"']
          receiver: child
    - matchers: ['team="db"']
      receiver: pager
      active_time_intervals: [office]
receivers:
  - name: default
  - name: dba
  - name: child
  - name: pager
mute_time_intervals:
  - name: night
    time_intervals:
      - times: [{start_time: "00:00", end_time: "06:00"}]
time_intervals:
  - name: office
    time_intervals:
      - times: [{start_time: "09:00", end_time: "18:00"}]
        location: Asia/Seoul
`

type holdStore struct {
	*Store
	mu     sync.Mutex
	paths  []string
	groups string
	alerts string
}

func newHoldStore(t *testing.T, config, now string) *holdStore {
	t.Helper()
	h := &holdStore{groups: "[]", alerts: "[]"}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.paths = append(h.paths, r.URL.Path)
		switch r.URL.Path {
		case "/api/v2/status":
			b, _ := json.Marshal(map[string]interface{}{"config": map[string]string{"original": config}})
			_, _ = w.Write(b)
		case "/api/v2/alerts":
			if h.alerts == "" {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			_, _ = w.Write([]byte(h.alerts))
		case "/api/v2/silences":
			_, _ = w.Write([]byte("[]"))
		case "/api/v2/alerts/groups":
			if h.groups == "" {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			_, _ = w.Write([]byte(h.groups))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	s, err := New(Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"alpha": "eks-alpha"},
		MaxAlerts: 100, Timeout: 5 * time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	clock := at(t, now)
	s.now = func() time.Time { return clock }
	h.Store = s
	return h
}

func (h *holdStore) explain(t *testing.T, labels map[string]string) RoutingResult {
	t.Helper()
	res, err := h.Routing(context.Background(), "alpha", Query{AlertName: "A", Labels: labels})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func holdText(h *TimeHold) string {
	if h == nil {
		return "-"
	}
	return h.State + " " + strings.Join(h.By, ",") + " " + h.Source
}

func TestRouting_TimeHoldOfTheTreeAndOfTheRoutesTaken(t *testing.T) {
	// 01:00 UTC is 10:00 in Seoul: night mutes, office is open
	h := newHoldStore(t, heldConfig, "2026-12-23T01:00:00Z")
	res := h.explain(t, map[string]string{"team": "db"})
	tree := res.Route
	if got := []string{holdText(tree.TimeHold), holdText(tree.Routes[0].TimeHold), holdText(tree.Routes[0].Routes[0].TimeHold), holdText(tree.Routes[1].TimeHold)}; strings.Join(got, "|") != "-|held night |-|not_held  " {
		t.Fatalf("tree %q", got)
	}
	m := res.Explain.Matches
	if len(m) != 2 || holdText(m[0].TimeHold) != "held night configuration" || holdText(m[1].TimeHold) != "not_held  configuration" {
		t.Fatalf("matches %+v %s", m, holdText(m[0].TimeHold))
	}
	iv := res.Explain.Intervals
	if len(iv) != 2 || iv[0].Name != "night" || iv[0].Now != "in" || iv[1].Name != "office" || iv[1].Now != "in" ||
		iv[0].NextChange.Format(time.RFC3339) != "2026-12-23T06:00:00Z" || iv[1].Definition[0].Location != "Asia/Seoul" {
		t.Fatalf("intervals %+v", iv)
	}
	if res.Explain.EvaluatedAt.Format(time.RFC3339) != "2026-12-23T01:00:00Z" || len(res.Intervals) != 2 || res.EvaluatedAt == nil {
		t.Fatalf("clock %v %v", res.Explain.EvaluatedAt, res.Intervals)
	}
	raw, _ := json.Marshal(res)
	for _, want := range []string{`"time_hold":{"state":"held","by":["night"],"source":"configuration"}`, `"now":"in"`, `"next_change":"2026-12-23T06:00:00Z"`} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("no %s in %s", want, raw)
		}
	}
	// a child takes no interval of its parent
	child := h.explain(t, map[string]string{"team": "db", "tier": "one"}).Explain.Matches
	if holdText(child[0].TimeHold) != "-" {
		t.Fatalf("child %+v", child[0])
	}
}

func TestRouting_TheTreeKeptIsNotWrittenToAndTheClockIsReadEachTime(t *testing.T) {
	h := newHoldStore(t, heldConfig, "2026-12-23T01:00:00Z")
	first, err := h.Routing(context.Background(), "alpha", Query{})
	if err != nil {
		t.Fatal(err)
	}
	later := at(t, "2026-12-23T07:00:00Z")
	h.now = func() time.Time { return later }
	h.parsed.at = later // the same read of the configuration
	second, err := h.Routing(context.Background(), "alpha", Query{})
	if err != nil {
		t.Fatal(err)
	}
	if first.Route.Routes[0].TimeHold.State != "held" || second.Route.Routes[0].TimeHold.State != "not_held" || h.parsed.res.Route.Routes[0].TimeHold != nil {
		t.Fatalf("%+v %+v", first.Route.Routes[0].TimeHold, second.Route.Routes[0].TimeHold)
	}
}

func groupsMuting(receiver string, names ...string) string {
	return groupsOf(receiver, "eks-alpha", names...)
}

func groupsOf(receiver, cluster string, names ...string) string {
	b, _ := json.Marshal([]map[string]interface{}{{"receiver": map[string]string{"name": receiver}, "alerts": []map[string]interface{}{{
		"fingerprint": "f", "labels": map[string]string{"alertname": "A", "team": "db", "cluster": cluster},
		"status": map[string]interface{}{"state": "suppressed", "mutedBy": names}}}}})
	return string(b)
}

func TestRouting_TheConfigurationIsTheAnswerAndTheStoresMarkANote(t *testing.T) {
	// 07:00 UTC: by the configuration night is over; the store still shows the mark of the group's last flush, as it
	// does for good on a group whose alerts are all inhibited, and does until the next flush after a silence
	h := newHoldStore(t, heldConfig, "2026-12-23T07:00:00Z")
	h.groups = groupsMuting("dba", "night")
	m := h.explain(t, map[string]string{"team": "db"}).Explain.Matches
	note := m[0].TimeHold.StoreNote
	if holdText(m[0].TimeHold) != "not_held  configuration" || m[0].TimeHold.StoreNoteCode != "store_differs" || strings.Join(m[0].TimeHold.MarkedBy, ",") != "night" ||
		!strings.Contains(note, "may not be sent until the next flush") || !strings.Contains(note, "may not have been read") || strings.Contains(note, "sends") || holdText(m[1].TimeHold) != "not_held  configuration" || m[1].TimeHold.StoreNote != "" {
		t.Fatalf("%s %+v %+v", holdText(m[0].TimeHold), m[0].TimeHold, m[1].TimeHold)
	}
	// a group of another receiver, or of another cluster's alerts, says nothing of this route
	for _, groups := range []string{groupsMuting("other", "night"), groupsOf("dba", "eks-beta", "night")} {
		h.groups = groups
		if m := h.explain(t, map[string]string{"team": "db"}).Explain.Matches; holdText(m[0].TimeHold) != "not_held  configuration" || m[0].TimeHold.StoreNote != "" {
			t.Fatalf("%s %q for %s", holdText(m[0].TimeHold), m[0].TimeHold.StoreNote, groups)
		}
	}
}

func TestRouting_TheStoresMarkAnswersWhatTheConfigurationLeavesUnknown(t *testing.T) {
	// what `mute` of an interval with `weekdays: []` looks like once the store has rewritten it
	config := strings.Replace(heldConfig, `      - times: [{start_time: "00:00", end_time: "06:00"}]`, `      - {}`, 1)
	h := newHoldStore(t, config, "2026-12-23T07:00:00Z")
	m := h.explain(t, map[string]string{"team": "db"}).Explain
	if holdText(m.Matches[0].TimeHold) != "unknown night configuration" || m.Intervals[0].NoteCode != "no_condition" {
		t.Fatalf("%s %+v", holdText(m.Matches[0].TimeHold), m.Intervals[0])
	}
	h.groups = groupsMuting("dba", "night")
	if m := h.explain(t, map[string]string{"team": "db"}).Explain.Matches; holdText(m[0].TimeHold) != "held night store" || m[0].TimeHold.StoreNoteCode != "store_mark" {
		t.Fatalf("%s %+v", holdText(m[0].TimeHold), m[0].TimeHold)
	}
}

func TestRouting_TheStoresMarkOfANameIsGivenWhereOneRouteOfTheReceiverUsesIt(t *testing.T) {
	// one receiver, two routes, one of which names night: a mark of night can only be of that one's group
	config := strings.Replace(heldConfig, "      receiver: pager\n", "      receiver: dba\n", 1)
	h := newHoldStore(t, config, "2026-12-23T07:00:00Z")
	h.groups = groupsMuting("dba", "night")
	m := h.explain(t, map[string]string{"team": "db"}).Explain.Matches
	if len(m) != 2 || m[0].TimeHold.StoreNoteCode != "store_differs" || m[1].TimeHold.StoreNote != "" {
		t.Fatalf("%+v %+v", m[0].TimeHold, m[1].TimeHold)
	}
	// both name it: a group does not say which of them it is of
	both := strings.Replace(config, "active_time_intervals: [office]", "mute_time_intervals: [night]", 1)
	h = newHoldStore(t, both, "2026-12-23T07:00:00Z")
	h.groups = groupsMuting("dba", "night")
	m = h.explain(t, map[string]string{"team": "db"}).Explain.Matches
	if len(m) != 2 || m[0].TimeHold.StoreNote != "" || m[1].TimeHold.StoreNote != "" {
		t.Fatalf("%+v %+v", m[0].TimeHold, m[1].TimeHold)
	}
}

func TestRouting_TheRoutesUsingANameAreCountedWhenTheConfigurationIsRead(t *testing.T) {
	config := strings.Replace(heldConfig, "      receiver: pager\n", "      receiver: dba\n", 1)
	config = strings.Replace(config, "active_time_intervals: [office]", "mute_time_intervals: [night]\n      active_time_intervals: [office, night]", 1)
	h := newHoldStore(t, config, "2026-12-23T07:00:00Z")
	h.groups = groupsMuting("dba", "office")
	h.explain(t, map[string]string{"team": "db"})
	// a route that names one interval twice is one route
	want := map[intervalUse]int{{"dba", "night"}: 2, {"dba", "office"}: 1}
	if !reflect.DeepEqual(h.parsed.uses, want) {
		t.Fatalf("%v", h.parsed.uses)
	}
	// the tree kept is not walked again for a test of labels: without its routes the answer is the same
	h.parsed.res.Route.Routes = nil
	m := h.explain(t, map[string]string{"team": "db"}).Explain.Matches
	if len(m) != 2 || strings.Join(m[1].TimeHold.MarkedBy, ",") != "office" || m[0].TimeHold.StoreNote != "" {
		t.Fatalf("%+v %+v", m[0].TimeHold, m[1].TimeHold)
	}
}

func TestRouting_TheStoresMarkIsNotGivenWhereTheTreeIsCut(t *testing.T) {
	// a route past the ones read could send to the same receiver with the same name
	more := strings.Repeat("    - matchers: ['team=\"web\"']\n      receiver: default\n", 600)
	config := strings.Replace(heldConfig, "receivers:\n", more+"receivers:\n", 1)
	h := newHoldStore(t, config, "2026-12-23T07:00:00Z")
	h.groups = groupsMuting("dba", "night")
	res := h.explain(t, map[string]string{"team": "db"})
	if !res.Truncated || res.Explain.Matches[0].TimeHold.StoreNote != "" {
		t.Fatalf("truncated %v %+v", res.Truncated, res.Explain.Matches[0].TimeHold)
	}
}

func TestRouting_WhyTheConfigurationGaveNoAnswerStaysBesideTheStoresNote(t *testing.T) {
	config := strings.Replace(heldConfig, "mute_time_intervals: [night]", "mute_time_intervals: [night, gone]", 1)
	h := newHoldStore(t, config, "2026-12-23T07:00:00Z")
	h.groups = groupsMuting("dba", "night")
	hold := h.explain(t, map[string]string{"team": "db"}).Explain.Matches[0].TimeHold
	if holdText(hold) != "held night store" || hold.NoteCode != "undefined" || hold.StoreNoteCode != "store_mark" {
		t.Fatalf("%+v", hold)
	}
	h.groups = ""
	hold = h.explain(t, map[string]string{"team": "db"}).Explain.Matches[0].TimeHold
	if hold.NoteCode != "undefined" || hold.StoreNoteCode != "groups_unread" {
		t.Fatalf("%+v", hold)
	}
}

func TestIntervals_AFoundChangeThatHasPassedIsSearchedAgain(t *testing.T) {
	set := setOf(t, `[{times: [{start_time: "09:00", end_time: "17:00"}]}]`)
	before := intervalStateOf(set, at(t, "2026-12-23T16:59:50Z"))
	after := intervalStateOf(set, at(t, "2026-12-23T17:00:05Z"))
	if before.NextChange.Format(time.RFC3339) != "2026-12-23T17:00:00Z" || after.NextChange == nil || after.NextChange.Format(time.RFC3339) != "2026-12-24T09:00:00Z" {
		t.Fatalf("%v %v", before.NextChange, after.NextChange)
	}
}

func TestRouting_TheNamesRoutesUseAreListedPastTheMostAListHolds(t *testing.T) {
	config := heldConfig
	for i := 0; i < maxIntervalNames+5; i++ {
		config += fmt.Sprintf("  - name: aaa%03d\n    time_intervals: []\n", i)
	}
	h := newHoldStore(t, config, "2026-12-23T01:00:00Z")
	res, err := h.Routing(context.Background(), "alpha", Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Intervals) != maxIntervalNames || res.Intervals[0].Name != "night" || res.Intervals[1].Name != "office" {
		t.Fatalf("%d intervals, first %+v", len(res.Intervals), res.Intervals[:2])
	}
}

func TestRouting_TheStoreIsAskedForItsVerdictOnlyWhenARouteTakenHasIntervals(t *testing.T) {
	h := newHoldStore(t, heldConfig, "2026-12-23T01:00:00Z")
	asked := func() int {
		h.mu.Lock()
		defer h.mu.Unlock()
		n := 0
		for _, p := range h.paths {
			if p == "/api/v2/alerts/groups" {
				n++
			}
		}
		return n
	}
	if _, err := h.Routing(context.Background(), "alpha", Query{}); err != nil || asked() != 0 {
		t.Fatalf("the tree alone asked %d, %v", asked(), err)
	}
	h.explain(t, map[string]string{"team": "web"})
	h.explain(t, map[string]string{"team": "db", "tier": "one"})
	// two routes taken: team db with tier one takes child and, by continue, pager
	if asked() != 1 {
		t.Fatalf("asked %d", asked())
	}
	h.explain(t, map[string]string{"team": "db"})
	if asked() != 2 {
		t.Fatalf("one read for the two routes taken: %d", asked())
	}
	// every route taken is held by the configuration: the mark could change nothing
	held := func() time.Time { return at(t, "2026-12-23T01:00:00Z") }
	h.now = held
	h.explain(t, map[string]string{"team": "db", "tier": "two"})
	n := asked()
	h.now = func() time.Time { return at(t, "2026-12-23T00:00:00Z").Add(-3 * time.Hour) } // 21:00 UTC, 06:00 in Seoul
	only := h.explain(t, map[string]string{"team": "db", "tier": "one"}).Explain.Matches
	if holdText(only[len(only)-1].TimeHold) != "held office configuration" || asked() != n {
		t.Fatalf("asked %d after %d with %+v", asked(), n, only)
	}
	h.now = held
	// the alerts could not be read: the groups are not asked either
	h.alerts = ""
	h.explain(t, map[string]string{"team": "db"})
	if asked() != n {
		t.Fatalf("asked %d after a failed read, %d before", asked(), n)
	}
	h.alerts = "[]"
	h.groups = ""
	ex := h.explain(t, map[string]string{"team": "db"}).Explain
	if holdText(ex.Matches[1].TimeHold) != "not_held  configuration" || ex.Matches[1].TimeHold.StoreNoteCode != "groups_unread" {
		t.Fatalf("%+v", ex.Matches[1].TimeHold)
	}
}
