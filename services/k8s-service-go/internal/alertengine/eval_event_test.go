package alertengine

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

var eventStart = time.Date(2027, 1, 4, 9, 0, 0, 0, time.UTC)

func warning(uid, namespace, reason string, first, last time.Time, count int32) corev1.Event {
	return corev1.Event{
		ObjectMeta:     metav1.ObjectMeta{Name: uid, Namespace: namespace, UID: types.UID(uid)},
		InvolvedObject: corev1.ObjectReference{Kind: "Pod", Namespace: namespace, Name: "web-" + uid},
		Type:           corev1.EventTypeWarning, Reason: reason, Message: "Back-off restarting failed container",
		FirstTimestamp: metav1.NewTime(first), LastTimestamp: metav1.NewTime(last), Count: count,
	}
}

func eventRule(t *testing.T, threshold, window int) alertrules.Rule {
	t.Helper()
	r := alertrules.Rule{ID: "r1", ClusterID: "c1", Kind: alertrules.KindEvent, Name: "Restarts", Severity: "warning",
		Threshold: threshold, WindowS: window, Enabled: true}
	r.ApplyDefaults()
	if err := alertrules.Validate(r, alertrules.ClusterScope{}); err != nil {
		t.Fatal(err)
	}
	return r
}

// eventCluster is a clusterEvents that reads whatever it is given at whatever time it is told.
type eventCluster struct {
	c        clusterEvents
	now      time.Time
	events   []corev1.Event
	complete bool
	lists    int
}

func newCluster() *eventCluster { return &eventCluster{complete: true} }

func (f *eventCluster) read(t *testing.T, at time.Time) eventSnapshot {
	t.Helper()
	f.now = at
	snap, err := f.c.snapshot(context.Background(), at, func() time.Time { return f.now },
		func(_ context.Context, _ int, keep func(*corev1.Event)) (bool, error) {
			f.lists++
			for i := range f.events {
				keep(&f.events[i])
			}
			return f.complete, nil
		})
	if err != nil {
		t.Fatal(err)
	}
	return snap
}

func judged(t *testing.T, rule alertrules.Rule, snap eventSnapshot) (values []float64, unknown int) {
	t.Helper()
	series, unsure, err := judgeEvents(rule, snap, "", "prod")
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range series {
		values = append(values, s.Value)
	}
	return values, len(unsure)
}

func TestEventWindow(t *testing.T) {
	min := func(n int) time.Time { return eventStart.Add(time.Duration(n) * time.Minute) }

	t.Run("an event seen one more time every half minute reaches the threshold", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 10, 600)
		var got []float64
		for i := range 5 {
			f.events = []corev1.Event{warning("a", "shop", "BackOff", min(0), min(i), int32(2*i+2))}
			got, _ = judged(t, rule, f.read(t, min(i)))
		}
		if len(got) != 1 || got[0] != 10 {
			t.Fatalf("values %v, want [10]", got)
		}
	})

	t.Run("an old event is counted from the window's start", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 3, 600)
		old := min(-60)
		for i := 0; i <= 10; i++ {
			f.events = []corev1.Event{warning("a", "shop", "BackOff", old, min(i), 100)}
			f.read(t, min(i))
		}
		f.events = []corev1.Event{warning("a", "shop", "BackOff", old, min(11), 104)}
		if got, unsure := judged(t, rule, f.read(t, min(11))); len(got) != 1 || got[0] != 4 || unsure != 0 {
			t.Fatalf("values %v, unknown %d: want [4] of 104, not the count since the event began", got, unsure)
		}
	})

	t.Run("an old event the reads do not reach back for is unknown below the threshold", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 3, 600)
		f.events = []corev1.Event{warning("a", "shop", "BackOff", min(-60), min(0), 100)}
		if got, unsure := judged(t, rule, f.read(t, min(0))); len(got) != 0 || unsure != 1 {
			t.Fatalf("values %v, unknown %d: want none and one unknown", got, unsure)
		}
		if got, unsure := judged(t, eventRule(t, 1, 600), f.read(t, min(0))); len(got) != 1 || got[0] != 1 || unsure != 0 {
			t.Fatalf("values %v, unknown %d: at least one reaches a threshold of 1", got, unsure)
		}
	})

	t.Run("an event last seen before the window is not there", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 1, 2100)
		f.events = []corev1.Event{warning("a", "shop", "BackOff", min(-50), min(-40), 9)}
		if got, unsure := judged(t, rule, f.read(t, min(0))); len(got) != 0 || unsure != 0 {
			t.Fatalf("values %v, unknown %d: want neither", got, unsure)
		}
	})

	t.Run("a series that is updated seldom is spread over the time it came in", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 1, 600)
		series := func(last time.Time, n int32) corev1.Event {
			e := warning("a", "shop", "FailedScheduling", min(-90), last, 0)
			e.LastTimestamp = metav1.Time{}
			e.Series = &corev1.EventSeries{Count: n, LastObservedTime: metav1.NewMicroTime(last)}
			return e
		}
		f.events = []corev1.Event{series(min(-30), 10)}
		for i := -12; i < 0; i++ {
			f.read(t, min(i))
		}
		f.events = []corev1.Event{series(min(0), 70)}
		// 60 more in 30 minutes are 20 in 10
		if got, _ := judged(t, rule, f.read(t, min(0))); len(got) != 1 || got[0] != 20 {
			t.Fatalf("values %v, want [20]", got)
		}
	})

	t.Run("a scheduler's event at its stalest is in the documented window", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 1, 2400)
		e := warning("a", "shop", "FailedScheduling", min(-90), min(0).Add(-35*time.Minute-30*time.Second), 0)
		e.Series = &corev1.EventSeries{Count: 40, LastObservedTime: metav1.NewMicroTime(e.LastTimestamp.Time)}
		f.events = []corev1.Event{e}
		if got, _ := judged(t, rule, f.read(t, min(0))); len(got) != 1 {
			t.Fatalf("values %v, want one", got)
		}
	})

	t.Run("the counts of a group's events are added", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 5, 600)
		f.events = []corev1.Event{warning("a", "shop", "BackOff", min(-1), min(0), 3), warning("b", "shop", "BackOff", min(-1), min(0), 2),
			warning("c", "pay", "BackOff", min(-1), min(0), 4)}
		got, unsure := judged(t, rule, f.read(t, min(0)))
		if len(got) != 1 || got[0] != 5 || unsure != 0 {
			t.Fatalf("values %v, unknown %d", got, unsure)
		}
	})
}

// A leader that takes over has read nothing: what fired stays until a window has been watched.
func TestEventRuleKeepsFiringAcrossAHandover(t *testing.T) {
	rule := eventRule(t, 5, 600)
	old := eventStart.Add(-time.Hour)
	labels := BuildLabels(rule, map[string]string{"namespace": "shop", "reason": "BackOff"}, nil, "", "prod")
	state := State{Instances: []Instance{{Fingerprint: Fingerprint(rule.ID, labels), Phase: PhaseFiring, Labels: labels, ActiveAt: old, FiredAt: old}},
		Health: RuleHealth{RuleVersion: rule.Version}}
	f := newCluster()
	resolved := 0
	for i := range 20 {
		at := eventStart.Add(time.Duration(i) * time.Minute)
		// one more a minute: ten in any window, which reads that began now can count only after ten minutes
		f.events = []corev1.Event{warning("a", "shop", "BackOff", old, at, int32(100+i))}
		series, unknown, err := judgeEvents(rule, f.read(t, at), "", "prod")
		if err != nil {
			t.Fatal(err)
		}
		next, changes := Step(rule, state, EvalResult{Series: series, Unknown: unknown, StoreLabel: StoreLabelEvents, ClusterName: "prod"}, at)
		for _, c := range changes {
			if c.From == PhaseFiring && c.To == PhaseNormal {
				resolved++
			}
		}
		state = next
	}
	if resolved != 0 {
		t.Fatalf("%d resolves across the handover", resolved)
	}
}

func TestEventRulesOfAClusterShareARead(t *testing.T) {
	f := newCluster()
	f.read(t, eventStart)
	f.read(t, eventStart)
	if f.lists != 1 {
		t.Fatalf("%d lists for one turn, want 1", f.lists)
	}
	f.read(t, eventStart.Add(time.Minute))
	if f.lists != 2 {
		t.Fatalf("%d lists for two turns, want 2", f.lists)
	}
	a, b := eventRule(t, 1, 600), eventRule(t, 1, 600)
	b.ID = "r2"
	if offset(a) != offset(b) {
		t.Fatal("the event rules of a cluster turn apart")
	}
}

// A cluster that does not answer is asked once a turn, not once for each of its rules.
func TestAReadThatRanOutOfTimeAnswersTheRound(t *testing.T) {
	var c clusterEvents
	lists := 0
	list := func(ctx context.Context, _ int, _ func(*corev1.Event)) (bool, error) {
		lists++
		return false, ctx.Err()
	}
	over, cancel := context.WithDeadline(context.Background(), time.Unix(0, 0))
	defer cancel()
	for range 3 {
		if _, err := c.snapshot(over, eventStart, func() time.Time { return eventStart }, list); err == nil {
			t.Fatal("no error")
		}
	}
	if lists != 1 {
		t.Fatalf("%d lists", lists)
	}
}

func TestEventRulePastTheCapNamesTheLoudestNamespace(t *testing.T) {
	var held []heldEvent
	for i := range 30 {
		ns := "quiet"
		if i%3 != 0 {
			ns = "loud"
		}
		e := warning(fmt.Sprint(i), ns, "Spam", eventStart, eventStart, 1)
		held = append(held, hold(&e))
	}
	msg := overCap(held)
	if !strings.Contains(msg, fmt.Sprint(maxWarningEvents)) || !strings.Contains(msg, "namespace loud (20)") {
		t.Fatal(msg)
	}
}

func TestEventMessageIsMaskedCutAndOnTheNewestEvent(t *testing.T) {
	rule := eventRule(t, 1, 600)
	rule.Annotations = map[string]string{"summary": "{{ $value }} in {{ $labels.namespace }}"}
	f := newCluster()
	older := warning("a", "shop", "BackOff", eventStart.Add(-time.Minute), eventStart.Add(-time.Minute), 1)
	older.Message = "older"
	newer := warning("b", "shop", "BackOff", eventStart, eventStart, 1)
	newer.Message = "login failed password=hunter2secret " + strings.Repeat("a", 2000)
	f.events = []corev1.Event{newer, older}
	series, _, err := judgeEvents(rule, f.read(t, eventStart), "", "prod")
	if err != nil || len(series) != 1 {
		t.Fatalf("%v %v", series, err)
	}
	s := series[0]
	msg := s.Annotations[alertrules.AnnotationEventMessage]
	if strings.Contains(msg, "hunter2secret") || !strings.HasPrefix(msg, "login failed") || len([]rune(msg)) != alertMessageRunes {
		t.Fatalf("message %q (%d runes)", msg, len([]rune(msg)))
	}
	if s.Annotations["summary"] != "2 in shop" || s.Labels["namespace"] != "shop" || s.Labels["reason"] != "BackOff" ||
		s.Labels[alertrules.LabelCluster] != "prod" || s.Labels[alertrules.LabelAlertName] != "Restarts" {
		t.Fatalf("%v %v", s.Labels, s.Annotations)
	}
}

func TestEventMatch(t *testing.T) {
	e := warning("a", "shop", "BackOff", eventStart, eventStart, 1)
	for name, c := range map[string]struct {
		m    alertrules.EventMatch
		want bool
	}{
		"nothing named":      {alertrules.EventMatch{}, true},
		"its reason":         {alertrules.EventMatch{Reasons: []string{"Failed", "BackOff"}}, true},
		"another reason":     {alertrules.EventMatch{Reasons: []string{"Failed"}}, false},
		"another type":       {alertrules.EventMatch{Types: []string{"Normal"}}, false},
		"another kind":       {alertrules.EventMatch{Kinds: []string{"Node"}}, false},
		"another name":       {alertrules.EventMatch{InvolvedNames: []string{"web"}}, false},
		"its namespace":      {alertrules.EventMatch{Namespaces: alertrules.Namespaces{Include: []string{"shop"}}}, true},
		"other namespaces":   {alertrules.EventMatch{Namespaces: alertrules.Namespaces{Include: []string{"pay"}}}, false},
		"left out":           {alertrules.EventMatch{Namespaces: alertrules.Namespaces{Exclude: []string{"shop"}}}, false},
		"its message":        {alertrules.EventMatch{MessageRegex: "restarting (failed|dead)"}, true},
		"another message":    {alertrules.EventMatch{MessageRegex: "^Pulling"}, false},
		"every list at once": {alertrules.EventMatch{Reasons: []string{"BackOff"}, Kinds: []string{"Pod"}, InvolvedNames: []string{"web-a"}}, true},
	} {
		f, err := newEventFilter(c.m)
		if err != nil {
			t.Fatal(err)
		}
		if got := f.match(hold(&e)); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestEventPreviewCountsEventsAndGroups(t *testing.T) {
	rule := eventRule(t, 100, 600)
	series := warning("b", "shop", "BackOff", eventStart, eventStart, 1)
	series.Series = &corev1.EventSeries{Count: 3, LastObservedTime: metav1.NewMicroTime(eventStart)}
	normal := warning("c", "shop", "Pulled", eventStart, eventStart, 1)
	normal.Type = corev1.EventTypeNormal
	matched, groups, has, err := EventPreview(rule, []corev1.Event{warning("a", "shop", "BackOff", eventStart, eventStart, 1), series, normal})
	if err != nil || matched != 2 || groups != 1 || !has {
		t.Fatalf("%d %d %v %v", matched, groups, has, err)
	}
}

// What the counts did while nothing was read is not what happened in the window.
func TestEventWindowAfterReadsWereMissed(t *testing.T) {
	min := func(n int) time.Time { return eventStart.Add(time.Duration(n) * time.Minute) }
	first := min(-120)

	t.Run("an hour without a read makes no number up", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 5, 600)
		f.events = []corev1.Event{warning("a", "shop", "BackOff", first, min(0), 10)}
		f.read(t, min(0))
		f.events = []corev1.Event{warning("a", "shop", "BackOff", first, min(60), 22)}
		if got, unsure := judged(t, rule, f.read(t, min(60))); len(got) != 0 || unsure != 1 {
			t.Fatalf("values %v, unknown %d: want none and one unknown", got, unsure)
		}
		// what is seen to be added after it is at least what happened
		for i := 1; i <= 5; i++ {
			f.events = []corev1.Event{warning("a", "shop", "BackOff", first, min(60+i), int32(22+i))}
			got, _ := judged(t, rule, f.read(t, min(60+i)))
			if i < 5 && len(got) != 0 || i == 5 && (len(got) != 1 || got[0] != 5) {
				t.Fatalf("minute %d: %v", i, got)
			}
		}
	})

	t.Run("a read that failed once is within the tolerance", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 5, 600)
		for i := 0; i <= 10; i++ {
			if i == 2 {
				continue
			}
			f.events = []corev1.Event{warning("a", "shop", "BackOff", first, min(i), 10)}
			f.read(t, min(i))
		}
		f.events = []corev1.Event{warning("a", "shop", "BackOff", first, min(12), 16)}
		if got, unsure := judged(t, rule, f.read(t, min(12))); len(got) != 1 || got[0] != 6 || unsure != 0 {
			t.Fatalf("values %v, unknown %d: want [6]", got, unsure)
		}
	})

	t.Run("a new evaluator fires on what it has seen added", func(t *testing.T) {
		f, rule := newCluster(), eventRule(t, 5, 3600)
		for i := 0; i <= 25; i++ {
			count := int32(100)
			if i == 25 {
				count = 105
			}
			f.events = []corev1.Event{warning("a", "shop", "BackOff", first, min(i), count)}
			got, _ := judged(t, rule, f.read(t, min(i)))
			if i < 25 && len(got) != 0 || i == 25 && (len(got) != 1 || got[0] != 5) {
				t.Fatalf("minute %d: %v", i, got)
			}
		}
	})
}

// A key block is masked before the message is cut, or the cut would leave its start unmasked.
func TestAKeyBlockDoesNotOutliveTheCut(t *testing.T) {
	for name, lines := range map[string]int{"a block longer than what is held": 26, "a block with no end in what is masked": 90} {
		e := warning("a", "shop", "BackOff", eventStart, eventStart, 1)
		e.Message = "-----BEGIN RSA PRIVATE KEY-----\n" + strings.Repeat("MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7MhgHcTz6sE2I2yPB\n", lines) + "-----END RSA PRIVATE KEY-----\nafter"
		if held := hold(&e); strings.Contains(eventMessage(held.message), "MIIE") || len(held.message) > heldMessageBytes {
			t.Errorf("%s: %d bytes held, %q", name, len(held.message), eventMessage(held.message))
		}
	}
}

// countedEvents answers every read of the events with err and counts them.
type countedEvents struct {
	Reader
	lists int
	err   error
}

func (r *countedEvents) EngineWarningEvents(context.Context, int, func(*corev1.Event)) (bool, error) {
	r.lists++
	return false, r.err
}

// Failed rules of a long interval are tried again a minute later, each at its own time: they share a read just made,
// one that failed included.
func TestRetriesOfEventRulesShareARead(t *testing.T) {
	for name, err := range map[string]error{"past the cap": nil, "no answer": context.DeadlineExceeded} {
		now := eventStart
		reader := &countedEvents{err: err}
		s := &session{e: &Engine{reader: reader, wall: func() time.Time { return now }, now: func() time.Time { return now }}}
		rule := alertrules.Rule{ID: "r", ClusterID: "c", Kind: alertrules.KindEvent, IntervalS: 300, WindowS: 600, Threshold: 1}
		for range 3 {
			if res := s.eventResult(context.Background(), rule, "c", now, true); res.Failure == nil {
				t.Fatalf("%s: %+v", name, res)
			}
			now = now.Add(3 * time.Second)
		}
		if reader.lists != 1 {
			t.Errorf("%s: %d lists for three retries", name, reader.lists)
		}
		s.eventResult(context.Background(), rule, "c", now, false) // a turn reads for itself
		now = now.Add(retryShare + time.Second)
		s.eventResult(context.Background(), rule, "c", now, true)
		if reader.lists != 3 {
			t.Errorf("%s: %d lists after a turn and a late retry", name, reader.lists)
		}
	}
}

// A URL's password is known by the @ after it, which the cut at what is held takes away.
func TestASecretTheCutWouldOpenIsMaskedBeforeIt(t *testing.T) {
	e := warning("a", "shop", "BackOff", eventStart, eventStart, 1)
	e.Message = strings.Repeat("가", 330) + " https://admin:hunter2secretvalue1234567890abcdef@db.example/x"
	if got := eventMessage(hold(&e).message); strings.Contains(got, "hunter2") {
		t.Errorf("%q", got)
	}
}

// 5000 events of 100 KiB are 500 MiB as they came; what is kept of them is bounded by the message's bytes.
func TestWhatIsKeptOfLargeEventsIsSmall(t *testing.T) {
	heap := func() uint64 {
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return m.HeapAlloc
	}
	before := heap()
	var c clusterEvents
	snap, err := c.snapshot(context.Background(), eventStart, func() time.Time { return eventStart },
		func(_ context.Context, max int, keep func(*corev1.Event)) (bool, error) {
			for i := range max {
				e := warning(fmt.Sprint(i), "shop", "BackOff", eventStart, eventStart, 1)
				e.Message = strings.Repeat("x y ", 25<<10)
				keep(&e)
			}
			return true, nil
		})
	if err != nil || len(snap.events) != maxWarningEvents {
		t.Fatal(len(snap.events), err)
	}
	kept := int64(heap()) - int64(before)
	t.Logf("%d events keep %d KiB", len(snap.events), kept>>10)
	if kept > 16<<20 {
		t.Fatalf("%d MiB kept", kept>>20)
	}
	runtime.KeepAlive(&c)
}

// An event rule's owner holds the permission the events are read with.
func TestOwnerOfAnEventRuleReadsEvents(t *testing.T) {
	rule := eventRule(t, 1, 600)
	without := *owner(rule.ClusterID, "resource.alertrule.write", "resource.pod.read")
	if got := judgeOwner(rule, without); got != alertrules.DisabledOwnerGrant {
		t.Errorf("without the read: %q", got)
	}
	if got := judgeOwner(rule, *owner(rule.ClusterID, "resource.alertrule.write", "resource.pod.read", "resource.objects.read")); got != "" {
		t.Errorf("with it: %q", got)
	}
	rule.Kind = alertrules.KindMetric
	if got := judgeOwner(rule, without); got != "" {
		t.Errorf("a metric rule: %q", got)
	}
}
