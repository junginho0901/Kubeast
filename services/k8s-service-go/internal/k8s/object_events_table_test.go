package k8s

import (
	"context"
	"fmt"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// selectedLists is who sent a list of one object's events, since the last call.
func (l *followSetup) selectedLists() []string {
	l.api.mu.Lock()
	defer l.api.mu.Unlock()
	out := l.api.selected
	l.api.selected = nil
	return out
}

// followingTable is following with the events' table whole and watched.
func followingTable(t *testing.T) *followSetup {
	t.Helper()
	l := following(t, 900)
	l.read(t, l.s, wideCaller("first@example.com"), "", 24)
	l.hear(t)
	l.selectedLists()
	return l
}

// hear makes the watch give a change until eventsNow answers of the table: what it gives after a silence settles first.
func (l *followSetup) hear(t *testing.T) {
	t.Helper()
	f := followerOf(l.s)
	if !eventually(t, 10*time.Second, func() bool { _, table := kindNow(f); return table }) {
		t.Fatal("no table")
	}
	l.beat(t)
	l.clock.advance(followSettle)
	if !eventually(t, 10*time.Second, func() bool { return f.eventsNow() != nil }) {
		t.Fatal("the table is not now")
	}
}

// beat sends one event through the watch and waits for it.
func (l *followSetup) beat(t *testing.T) {
	t.Helper()
	w, _ := kindNow(followerOf(l.s))
	at := l.clock.read().UnixNano()
	l.api.set(corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: "beat", Namespace: "a", UID: "beat"}, InvolvedObject: corev1.ObjectReference{Kind: "Beat", Namespace: "a", Name: "beat"}})
	if !eventually(t, 10*time.Second, func() bool { return w.heard.Load() == at }) {
		t.Fatal("the watch did not give it")
	}
}

// drawerEvents is what a drawer says of the events about an object.
func drawerEvents(t *testing.T, s *Service, ctx context.Context, namespace, kind, name string, uids eventUIDs) string {
	t.Helper()
	got := map[string]interface{}{}
	s.setObjectEvents(ctx, got, namespace, kind, name, uids)
	return answerJSON(t, map[string]interface{}{"events": got["events"], "events_error": got["events_error"], "events_refused": got["events_refused"]})
}

// eventObjectUIDs are forms a writer may name an object by.
var eventObjectUIDs = []types.UID{"", "a0000000-0000-4000-8000-000000000001", "A0000000-0000-4000-8000-000000000001", "a00000000000400080000000000000ab",
	"{a0000000-0000-4000-8000-000000000001}", "00000000-0000-0000-0000-000000000000", "node-1"}

// oddEvents are events about the ConfigMap "odd" of namespace a in every form a writer leaves one, for each of
// eventObjectUIDs, and about a Secret and another ConfigMap.
func oddEvents() []corev1.Event {
	at := func(s int) metav1.Time { return metav1.NewTime(time.Date(2026, 12, 1, 10, 0, s, 0, time.UTC)) }
	micro := func(s int) metav1.MicroTime {
		return metav1.NewMicroTime(time.Date(2026, 12, 1, 10, 0, s, 123456000, time.UTC))
	}
	forms := map[string]func(e *corev1.Event){
		"many": func(e *corev1.Event) {
			e.FirstTimestamp, e.LastTimestamp, e.Count, e.InvolvedObject.FieldPath = at(1), at(9), 7, "spec.containers{web}"
		},
		"series-no-count": func(e *corev1.Event) {
			e.EventTime, e.Series, e.ReportingController = micro(2), &corev1.EventSeries{LastObservedTime: micro(8)}, "sched"
		},
		"series": func(e *corev1.Event) {
			e.EventTime, e.Series = micro(2), &corev1.EventSeries{Count: 4, LastObservedTime: micro(7)}
		},
		"series-empty": func(e *corev1.Event) { e.EventTime, e.Series = micro(2), &corev1.EventSeries{} },
		"series-only":  func(e *corev1.Event) { e.Series = &corev1.EventSeries{Count: 3} },
		"once":         func(e *corev1.Event) { e.EventTime = micro(6) },
		"first-only":   func(e *corev1.Event) { e.FirstTimestamp = at(5) },
		"last-only":    func(e *corev1.Event) { e.LastTimestamp = at(5) },
		"no-time":      func(e *corev1.Event) { e.CreationTimestamp = at(4) },
		"nothing":      func(e *corev1.Event) {},
		"empty-words":  func(e *corev1.Event) { e.Message, e.Source.Component, e.Type = "", "", "" },
		"tie-b":        func(e *corev1.Event) { e.FirstTimestamp, e.LastTimestamp = at(3), at(3) },
		"tie-a":        func(e *corev1.Event) { e.FirstTimestamp, e.LastTimestamp = at(3), at(3) },
		"tie-c":        func(e *corev1.Event) { e.FirstTimestamp, e.LastTimestamp = at(3), at(3) },
	}
	var out []corev1.Event
	add := func(name, kind, object string, uid types.UID, form func(*corev1.Event)) {
		e := corev1.Event{
			ObjectMeta:     metav1.ObjectMeta{Name: name, Namespace: "a", UID: types.UID("ev-" + name)},
			InvolvedObject: corev1.ObjectReference{Kind: kind, Namespace: "a", Name: object, APIVersion: "v1", UID: uid},
			Type:           "Warning", Reason: "R", Message: "message of " + name + " \u00e9\"\n", Source: corev1.EventSource{Component: "kubelet", Host: "n1"},
		}
		form(&e)
		out = append(out, e)
	}
	for form, set := range forms {
		for i, uid := range eventObjectUIDs {
			add(fmt.Sprintf("odd.%s.%d", form, i), "ConfigMap", "odd", uid, set)
		}
	}
	add("odd.other-kind", "Secret", "odd", eventObjectUIDs[1], forms["many"])
	add("odd.other-name", "ConfigMap", "odd2", eventObjectUIDs[1], forms["many"])
	return out
}

func TestADrawersEventsOfTheTableReadAsTheList(t *testing.T) {
	l := followingTable(t)
	events := oddEvents()
	for _, e := range events {
		l.api.set(e)
	}
	ctx := wideCaller("f@example.com")
	// the watch has given every one of them
	if !eventually(t, 10*time.Second, func() bool {
		table := followerOf(l.s).eventsNow()
		return table != nil && len(table.about("a", "ConfigMap", "odd")) == len(events)-2
	}) {
		t.Fatal("the events did not reach the table")
	}
	type question struct {
		namespace, kind, name string
		uids                  eventUIDs
	}
	asked := []question{
		{"a", "ConfigMap", "odd", about()},
		{"a", "Secret", "odd", about(eventObjectUIDs[1])},
		{"a", "Pod", "p0", about()},
		{"a-b", "Pod", "p1", about()},
		{"c", "Pod", "p2", about()},
		{"c", "Pod", "nothing-is-said-of-it", about()},
		{"no-events-here", "Pod", "p2", about()},
	}
	for _, uid := range eventObjectUIDs[1:] {
		asked = append(asked, question{"a", "ConfigMap", "odd", about(uid)})
	}
	for _, q := range asked {
		what := fmt.Sprintf("%s %s/%s %v", q.kind, q.namespace, q.name, q.uids)
		recorder := &accesstrail.Recorder{}
		got := drawerEvents(t, l.s, accesstrail.NewContext(ctx, recorder), q.namespace, q.kind, q.name, q.uids)
		if lists := l.selectedLists(); len(lists) != 0 {
			t.Errorf("%s: listed by %v with the table there", what, lists)
		}
		want := drawerEvents(t, l.plain(), wideCaller("p@example.com"), q.namespace, q.kind, q.name, q.uids)
		if lists := l.selectedLists(); len(lists) != 1 {
			t.Fatalf("%s: the other way listed %v", what, lists)
		}
		if got != want {
			t.Errorf("%s:\ntable %s\nlist  %s", what, got, want)
		}
		noted := false
		for _, r := range recorder.Snapshot().Requests {
			noted = noted || r.Source == "cache" && r.Cache == "events of the object (read as "+overviewCacheUser+")"
		}
		if !noted {
			t.Errorf("%s: the access record says %v", what, recorder.Snapshot().Requests)
		}
	}
	if got := drawerEvents(t, l.s, ctx, "a", "ConfigMap", "odd", about(eventObjectUIDs[1])); !strings.Contains(got, "spec.containers{web}") {
		t.Errorf("no field path: %s", got)
	}
}

// Who the review does not pass gets what their own list gets, and the table is not looked at.
func TestTheTableAnswersOnlyBehindThePassedReview(t *testing.T) {
	l := followingTable(t)
	b := l.s.defaultBundle.Load()
	for _, c := range []struct {
		name, namespace string
		ctx             context.Context
		may             func(user, namespace string) bool
		noReview        bool
		cacheRefused    bool
		refused         bool
	}{
		{name: "refused", namespace: "a", ctx: wideCaller("no@example.com"), may: func(u, _ string) bool { return u != "no@example.com" }, refused: true},
		{name: "outside the granted namespaces", namespace: "c", ctx: grantCaller("g@example.com", "a"), may: func(_, ns string) bool { return ns == "a" }, refused: true},
		{name: "review not answered", namespace: "a", ctx: wideCaller("x@example.com"), noReview: true},
		{name: "kubeast:cache refused of late", namespace: "a", ctx: wideCaller("y@example.com"), cacheRefused: true},
	} {
		l.api.mu.Lock()
		l.api.may, l.api.noReview = c.may, c.noReview
		if c.may == nil {
			l.api.may = func(string, string) bool { return true }
		}
		l.api.mu.Unlock()
		b.eventsRefused.Delete("a")
		if c.cacheRefused {
			b.eventsRefused.Store("a", time.Now().Add(time.Minute))
		}
		l.selectedLists()
		got := drawerEvents(t, l.s, c.ctx, c.namespace, "Pod", "p0", about())
		if lists := l.selectedLists(); len(lists) != 1 || lists[0] == overviewCacheUser {
			t.Errorf("%s: listed by %v, want one list as the caller", c.name, lists)
		}
		if c.refused != strings.Contains(got, `"events_refused":true`) {
			t.Errorf("%s: %s", c.name, got)
		}
	}
}

// Without a whole and watched table the events are listed, and asking neither starts the follow nor keeps it.
func TestNoTableNowMeansAList(t *testing.T) {
	l := following(t, 900)
	f := followerOf(l.s)
	ctx := wideCaller("f@example.com")
	listed := func(what string, want int) {
		t.Helper()
		l.selectedLists()
		drawerEvents(t, l.s, ctx, "a", "Pod", "p0", about())
		if lists := l.selectedLists(); len(lists) != want {
			t.Errorf("%s: %d lists, want %d", what, len(lists), want)
		}
	}
	listed("nothing followed", 1)
	if w, _ := kindNow(f); w != nil {
		t.Fatal("a drawer started the follow")
	}
	release := l.holdFirstRead(t)
	listed("first read under way", 1)
	release()
	l.hear(t)
	w, _ := kindNow(f)
	f.mu.Lock()
	asked := w.asked
	f.mu.Unlock()
	l.clock.advance(time.Second)
	listed("table there", 0)
	f.mu.Lock()
	kept := w.asked.Equal(asked)
	w.lostLocked(keptNow())
	f.mu.Unlock()
	if !kept {
		t.Error("a drawer counts as asking for the table")
	}
	listed("watch off", 1)
	f.mu.Lock()
	w.healLocked()
	f.mu.Unlock()
	listed("on again just now", 1)
	l.clock.advance(followSettle)
	listed("on again for a while", 0)
	held := make(chan struct{})
	l.api.mu.Lock()
	l.api.holdSecond = held
	l.api.mu.Unlock()
	l.api.closeWatches("410")
	if !eventually(t, 10*time.Second, func() bool { return f.eventsNow() == nil }) {
		t.Fatal("the table is now while everything is read again")
	}
	listed("read again under way", 1)
	l.api.mu.Lock()
	l.api.holdSecond = nil
	l.api.mu.Unlock()
	close(held)
	f.end(followEventsKind, w, "idle", 0)
	listed("table gone", 1)
}

// A watch open but silent leaves the table followQuiet after its last change, and for the Timeline nothing changes.
func TestASilentWatchLeavesTheTableToTheTimeline(t *testing.T) {
	l := following(t, 900)
	l.api.bigApps = true
	l.read(t, l.s, wideCaller("first@example.com"), "", 24)
	f := followerOf(l.s)
	l.hear(t)
	ctx := wideCaller("f@example.com")
	ask := func() (string, []string) {
		t.Helper()
		l.selectedLists()
		got := drawerEvents(t, l.s, ctx, "a", "Pod", "p0", about())
		return got, l.selectedLists()
	}
	l.api.mu.Lock()
	l.api.mute = true
	l.api.mu.Unlock()
	l.api.set(corev1.Event{ObjectMeta: metav1.ObjectMeta{Name: "p0.missed", Namespace: "a", UID: "missed"}, Message: "missed by the watch",
		InvolvedObject: corev1.ObjectReference{Kind: "Pod", Namespace: "a", Name: "p0"}})
	l.clock.advance(followQuiet - followSettle - time.Second)
	if got, lists := ask(); len(lists) != 0 || strings.Contains(got, "missed by the watch") {
		t.Errorf("a second before: listed %v, %s", lists, got)
	}
	l.clock.advance(time.Second)
	if got, lists := ask(); len(lists) != 1 || !strings.Contains(got, "missed by the watch") {
		t.Errorf("silent for long enough: listed %v, %s", lists, got)
	}

	// another list's news is not the events'
	f.mu.Lock()
	other := f.kinds["deployments"]
	f.mu.Unlock()
	if other == nil {
		t.Fatal("deployments are not followed")
	}
	other.heard.Store(l.clock.read().UnixNano())
	f.confirm(l.clock.read())
	if _, lists := ask(); len(lists) != 1 {
		t.Errorf("with news of the deployments: listed %v", lists)
	}

	// the Timeline answers of its table as before, reading no events again
	l.api.mu.Lock()
	first := l.api.firstPages[overviewCacheUser]
	l.api.mu.Unlock()
	res := l.read(t, l.s, ctx, "a", 24)
	l.api.mu.Lock()
	again := l.api.firstPages[overviewCacheUser] - first
	l.api.mu.Unlock()
	if !res.Live || again != 0 || strings.Contains(shown(t, res), "missed by the watch") {
		t.Errorf("the Timeline: live %v, %d reads of the events", res.Live, again)
	}

	// asked at once, the list is shared as ever: the one under way, and one for those who came during it
	b := l.s.defaultBundle.Load()
	held := make(chan struct{})
	l.api.mu.Lock()
	l.api.onList = func(_, _ string) { <-held }
	l.api.mu.Unlock()
	l.selectedLists()
	var wg sync.WaitGroup
	for i := range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = l.s.objectEvents(wideCaller(fmt.Sprintf("u%d@example.com", i)), "a", "Pod", "p0")
		}()
	}
	if !eventually(t, 10*time.Second, func() bool {
		return b.events.Waiting("a\x00involvedObject.name=p0,involvedObject.kind=Pod") == 4
	}) {
		t.Error("they do not wait for one another")
	}
	close(held)
	wg.Wait()
	l.api.mu.Lock()
	l.api.onList = nil
	l.api.mu.Unlock()
	if lists := l.selectedLists(); len(lists) != 2 || lists[0] != overviewCacheUser || lists[1] != overviewCacheUser {
		t.Errorf("five at once: listed %v", lists)
	}

	// it speaks again: what it missed settles first
	l.api.mu.Lock()
	l.api.mute = false
	l.api.mu.Unlock()
	l.beat(t)
	if _, lists := ask(); len(lists) != 1 {
		t.Errorf("speaking again just now: listed %v", lists)
	}
	l.clock.advance(followSettle - time.Millisecond)
	if _, lists := ask(); len(lists) != 1 {
		t.Errorf("speaking again, not yet a second: listed %v", lists)
	}
	l.clock.advance(time.Millisecond)
	if got, lists := ask(); len(lists) != 0 || !strings.Contains(got, "missed by the watch") {
		t.Errorf("a second on: listed %v, %s", lists, got)
	}

	// a clock set back behind the last change, long after the watch spoke up again
	l.clock.advance(10 * time.Second)
	l.beat(t)
	l.clock.advance(-5 * time.Second)
	if _, lists := ask(); len(lists) != 1 {
		t.Errorf("the last change ahead of the clock: listed %v", lists)
	}
}

// An object with no namespace, and a node's list of events, are listed with a table there.
func TestWhatTheTableDoesNotAnswer(t *testing.T) {
	l := followingTable(t)
	ctx := wideCaller("f@example.com")
	drawerEvents(t, l.s, ctx, "", "Node", "n1", about())
	if lists := l.selectedLists(); len(lists) != 1 {
		t.Errorf("a cluster-scoped object: %v", lists)
	}
	if _, err := l.s.GetNodeEvents(ctx, "n1"); err != nil {
		t.Fatal(err)
	}
	if lists := l.selectedLists(); len(lists) != 1 {
		t.Errorf("a node's events: %v", lists)
	}
	for _, name := range []string{"a,b", "a=b", `a\b`} {
		if tableAnswers("a", "Role", name) {
			t.Errorf("%q is not taken as it is by a field selector", name)
		}
	}
	if !tableAnswers("a", "Role", "system:reader") {
		t.Error("a plain name")
	}
}

// The claim drawers read their events right after the object: the pods may take long, and the cluster fall silent.
func TestTheClaimDrawersReadEventsBeforeThePods(t *testing.T) {
	for kind, describe := range map[string]func(s *Service) (map[string]interface{}, error){
		"ResourceClaim": func(s *Service) (map[string]interface{}, error) {
			return s.DescribeResourceClaim(context.Background(), "ml", "p-gpu-x7k2q")
		},
		"ResourceClaimTemplate": func(s *Service) (map[string]interface{}, error) {
			return s.DescribeResourceClaimTemplate(context.Background(), "ml", "one-gpu")
		},
	} {
		var pods *[]string
		before := -1
		s, limits := newDRAServiceWithEvents(t, func(w http.ResponseWriter, _ *http.Request) {
			before = len(*pods)
			_, _ = w.Write([]byte(oneEvent))
		})
		pods = limits
		if _, err := describe(s); err != nil {
			t.Fatal(err)
		}
		if before != 0 || len(*pods) == 0 {
			t.Errorf("%s: %d pod lists before the events, %d in all", kind, before, len(*pods))
		}
	}
}

func tableEvent(i int, version, message string) *corev1.Event {
	return &corev1.Event{
		ObjectMeta:     metav1.ObjectMeta{Name: fmt.Sprintf("web-%06d.17a2b3c4d5e6f708", i), Namespace: "a", UID: types.UID(fmt.Sprintf("%08d-1111-2222-3333-444444444444", i)), ResourceVersion: version},
		InvolvedObject: corev1.ObjectReference{Kind: "Pod", Namespace: "a", Name: fmt.Sprintf("web-%06d", i), APIVersion: "v1", UID: types.UID(fmt.Sprintf("%08d-aaaa-bbbb-cccc-dddddddddddd", i)), FieldPath: "spec.containers{web}"},
		Type:           "Warning", Reason: "BackOff", Message: message, Count: 1,
	}
}

// The index is made at most once a second, and a stale one is not left holding rows that are gone.
func TestTheIndexIsMadeAtMostOnceASecond(t *testing.T) {
	keptSettings(t, 32, 1<<30, 30*time.Second)
	clock := newKeptClock()
	table := newEventTable().(*eventTable)
	table.put(tableEvent(1, "1", "first"))
	said := func() string {
		var out []string
		for _, e := range table.about("a", "Pod", "web-000001") {
			out = append(out, e.Message)
		}
		return strings.Join(out, ",")
	}
	if got := said(); got != "first" {
		t.Fatal(got)
	}
	table.put(tableEvent(1, "2", "second"))
	clock.advance(eventMadeFor - time.Millisecond)
	if got := said(); got != "first" {
		t.Errorf("made again within the second: %s", got)
	}
	clock.advance(time.Millisecond)
	if got := said(); got != "second" {
		t.Errorf("a second later: %s", got)
	}
	table.put(tableEvent(2, "3", "other"))
	for _, c := range []struct {
		what   string
		change func()
	}{
		{"put", func() { table.put(tableEvent(3, "4", "more")) }},
		{"drop", func() { table.drop(tableEvent(2, "5", "other")) }},
	} {
		said()
		clock.advance(eventMadeFor)
		c.change()
		if table.namespaces["a"].byObject != nil {
			t.Errorf("%s: a stale index is still held", c.what)
		}
	}
	table.drop(tableEvent(1, "6", "second"))
	clock.advance(eventMadeFor)
	if got := said(); got != "" {
		t.Errorf("a removed event: %s", got)
	}
}

// The rows take what is counted of them, and the index at most the two fifths eventsNow leaves room for.
func TestTheRowsAndTheirIndexFitWhatIsCounted(t *testing.T) {
	const n = 136_000
	heap := func() int64 {
		runtime.GC()
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return int64(m.HeapAlloc)
	}
	for _, c := range []struct {
		name    string
		objects int
	}{{"50000 objects", 50_000}, {"an object each", n}} {
		before := heap()
		table := newEventTable().(*eventTable)
		message := strings.Repeat("m", 60)
		for i := range n {
			e := tableEvent(i, "1", message)
			e.InvolvedObject.Name = fmt.Sprintf("web-%06d", i%c.objects)
			e.InvolvedObject.UID = types.UID(fmt.Sprintf("%08d-aaaa-bbbb-cccc-dddddddddddd", i%c.objects))
			table.put(e)
		}
		table.whole()
		rows := heap() - before
		table.about("a", "Pod", "web-000001")
		both := heap() - before
		_, counted := table.size()
		t.Logf("%s: %d rows take %.1f MiB, with the index %.1f, %.1f counted", c.name, n, float64(rows)/(1<<20), float64(both)/(1<<20), float64(counted)/(1<<20))
		if float64(rows) > 1.05*float64(counted) || float64(rows) < 0.95*float64(counted) {
			t.Errorf("%s: the rows take %d B, %d counted", c.name, rows, counted)
		}
		if both > counted*7/5 {
			t.Errorf("%s: %d B with the index, %d counted", c.name, both, counted)
		}
		runtime.KeepAlive(table)
	}
}

// With no room for the index the events are listed, no index is made, and the Timeline's table stays.
func TestNoRoomForTheIndexMeansAList(t *testing.T) {
	l := followingTable(t)
	f := followerOf(l.s)
	ctx := wideCaller("f@example.com")
	w, _ := kindNow(f)
	f.mu.Lock()
	held, table := w.held, w.table.(*eventTable)
	f.mu.Unlock()
	made := func() bool {
		table.mu.Lock()
		defer table.mu.Unlock()
		return table.namespaces["a"].byObject != nil
	}
	for name, limit := range map[string]*int64{"one table's limit": &followMost, "every table's limit": &followMostAll} {
		was := *limit
		table.mu.Lock()
		table.namespaces["a"].byObject = nil
		table.mu.Unlock()
		setLimit(l.s, limit, held*7/5-1)
		l.selectedLists()
		drawerEvents(t, l.s, ctx, "a", "Pod", "p0", about())
		if lists := l.selectedLists(); len(lists) != 1 || made() {
			t.Errorf("%s short: listed %v, an index made %v", name, lists, made())
		}
		if now, there := kindNow(f); now != w || !there {
			t.Errorf("%s short: the Timeline's table went", name)
		}
		setLimit(l.s, limit, was)
		drawerEvents(t, l.s, ctx, "a", "Pod", "p0", about())
		if lists := l.selectedLists(); len(lists) != 0 || !made() {
			t.Errorf("%s again: listed %v", name, lists)
		}
	}
}

func TestTheIndexWhileTheTableChanges(t *testing.T) {
	was := eventMadeFor
	eventMadeFor = 0
	t.Cleanup(func() { eventMadeFor = was })
	table := newEventTable().(*eventTable)
	var wg sync.WaitGroup
	wg.Add(5)
	go func() {
		defer wg.Done()
		for i := range 3000 {
			table.put(tableEvent(i%50, fmt.Sprint(i+1), "m"))
			if i%7 == 0 {
				table.drop(tableEvent(i%50, "0", "m"))
			}
		}
	}()
	for range 4 {
		go func() {
			defer wg.Done()
			for i := range 2000 {
				for _, e := range table.about("a", "Pod", fmt.Sprintf("web-%06d", i%50)) {
					if e.InvolvedObject.Name != fmt.Sprintf("web-%06d", i%50) {
						t.Error(e.InvolvedObject.Name)
					}
				}
			}
		}()
	}
	wg.Wait()
}
