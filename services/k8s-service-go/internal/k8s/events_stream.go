package k8s

import (
	"context"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// eventPageSize: the events read per request. The API server has no order by time, so the newest events of a
// namespace or the cluster are found by reading all of them; 500 at a time holds one page, not the whole list (a
// cluster of 50 000 pods had 107 000 events, which took k8s-service past 512 Mi as one list).
const eventPageSize = 500

// wholeEventPageSize: the events read per request after the first of a read of every event of the cluster. Each page of
// the API server's counts what is left, so fewer pages take about half the time (138 000 events: 500 at a time 5 s,
// 2 000 at a time 2.8 s).
const wholeEventPageSize = 4 * eventPageSize

// eachEvent calls fn for every event of namespace ("" for all, each of a limited grant's namespaces in turn) that opts
// selects, a page at a time as the caller (eachEventPage).
func (s *Service) eachEvent(ctx context.Context, namespace string, opts metav1.ListOptions, fn func(*corev1.Event)) error {
	return eachCallerNamespace(ctx, namespace, func(ns string) error {
		return eachEventPage(ctx, s.clientsetCtx(ctx), ns, opts, fn)
	})
}

// eachEventPage calls fn for every event of namespace that opts selects, read as client eventPageSize at a time through
// eachPage: a read past its first page takes one of bigReadSlots and waits holding where to go on, not the page it read.
// A later page's expired continue token is an error, never one full list.
func eachEventPage(ctx context.Context, client kubernetes.Interface, namespace string, opts metav1.ListOptions, fn func(*corev1.Event)) error {
	opts.Limit = eventPageSize
	count, _ := ctx.Value(readProgressKey{}).(*readProgress)
	whole := namespace == "" && opts.FieldSelector == "" && opts.LabelSelector == ""
	if whole {
		ctx = context.WithValue(ctx, pageWeightKey{}, wholeEventPageSize/eventPageSize)
	}
	return eachPage(ctx, opts, func(o metav1.ListOptions) (*corev1.EventList, error) {
		if whole && o.Continue != "" {
			o.Limit = wholeEventPageSize
		}
		return client.CoreV1().Events(namespace).List(ctx, o)
	}, func(l *corev1.EventList) {
		if count != nil {
			count.page(len(l.Items), l.ListMeta)
		}
		for i := range l.Items {
			fn(&l.Items[i])
		}
	})
}

// newestEvents keeps the newest limit events it is given (all of them when limit is 0 or less), holding at most twice
// that between cuts.
type newestEvents struct {
	limit int
	items []corev1.Event
}

func (n *newestEvents) add(e *corev1.Event) {
	n.items = append(n.items, *e)
	if n.limit > 0 && len(n.items) >= 2*n.limit {
		n.cut()
	}
}

// cut sorts newest first and keeps limit.
func (n *newestEvents) cut() {
	sort.SliceStable(n.items, func(i, j int) bool { return eventTimestamp(n.items[i]).After(eventTimestamp(n.items[j])) })
	if n.limit > 0 && len(n.items) > n.limit {
		clear(n.items[n.limit:])
		n.items = n.items[:n.limit]
	}
}

// newest returns the kept events, newest first.
func (n *newestEvents) newest() []corev1.Event {
	n.cut()
	return n.items
}

// eventCounts are what a read saw in the window, beyond the events it kept.
type eventCounts struct {
	Total, Warning int
}

// CheckWarningEventsRead asks the cluster, as the caller of ctx, for one Warning event of every namespace: who saves a
// rule that reads them all must be able to.
func (s *Service) CheckWarningEventsRead(ctx context.Context) error {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return errNotLoaded
	}
	_, err := cs.CoreV1().Events("").List(ctx, metav1.ListOptions{FieldSelector: "type=" + corev1.EventTypeWarning, Limit: 1})
	return err
}

// newestEventsSince reads the events of namespace that opts selects and keeps the newest limit with a time at or after
// cutoff (no cutoff when zero), counting every one in the window. With eventType (Normal, Warning) only that type is
// kept, so a list of warnings is the newest warnings, not the warnings among the newest events. Each namespace's events
// are one read for everyone asking the same at that moment whose identity may list them all (eventWindowFor), else
// the caller's own.
func (s *Service) newestEventsSince(ctx context.Context, namespace string, opts metav1.ListOptions, cutoff time.Time, limit int, eventType string) ([]corev1.Event, eventCounts, error) {
	events, counts, _, err := s.newestEventsRead(ctx, namespace, opts, cutoff, limit, eventType)
	return events, counts, err
}

// newestEventsRead is newestEventsSince that also gives the read for everyone whose newest its events are, when they
// are (one namespace, or the cluster, read so): they are that read's own, for the caller to read, not to change, since
// a crowd woken by one read answers at once.
func (s *Service) newestEventsRead(ctx context.Context, namespace string, opts metav1.ListOptions, cutoff time.Time, limit int, eventType string) ([]corev1.Event, eventCounts, *eventWindow, error) {
	var merge *windowMerge
	scope := scopeFromCtx(ctx)
	one := namespace != "" || len(scope) == 0
	namespaces := []string{namespace}
	if !one {
		namespaces = scope
	}
	merge = newWindowMerge(limit, one)
	may := s.eventReviews(ctx, namespaces, limit)
	err := eachCallerNamespace(ctx, namespace, func(ns string) error {
		w, shared, err := s.eventWindowFor(ctx, ns, opts, limit, eventType, may[ns])
		if err != nil {
			return err
		}
		if shared {
			merge.add(w, cutoff)
			return nil
		}
		readAgeOf(ctx).readAnew()
		err = eachEventPage(ctx, s.clientsetCtx(ctx), ns, opts, func(e *corev1.Event) {
			if !cutoff.IsZero() && eventTimestamp(*e).Before(cutoff) {
				return
			}
			merge.counts.Total++
			if e.Type == corev1.EventTypeWarning {
				merge.counts.Warning++
			}
			if eventType == "" || e.Type == eventType {
				merge.keep.add(e)
			}
		})
		readAgeOf(ctx).answered(err)
		return err
	})
	if err != nil {
		return nil, eventCounts{}, nil, err
	}
	if merge.from != nil {
		return merge.fromEvents, merge.counts, merge.from, nil
	}
	return merge.keep.newest(), merge.counts, nil, nil
}

// windowMerge puts the reads of one or several namespaces together: the newest limit and the counts. With one read the
// events are that read's own (from), for its rows to be made once.
type windowMerge struct {
	one        bool
	keep       newestEvents
	counts     eventCounts
	from       *eventWindow
	fromEvents []corev1.Event
}

func newWindowMerge(limit int, one bool) *windowMerge {
	return &windowMerge{one: one, keep: newestEvents{limit: limit}}
}

func (m *windowMerge) add(w *eventWindow, cutoff time.Time) {
	newest, c := w.since(cutoff)
	// a kept read holds a page's worth for every limit under it
	if limit := m.keep.limit; limit > 0 && len(newest) > limit {
		newest = newest[:limit:limit]
	}
	m.counts.Total += c.Total
	m.counts.Warning += c.Warning
	if m.one {
		m.from, m.fromEvents = w, newest
		return
	}
	for i := range newest {
		m.keep.add(&newest[i])
	}
}

// rows is the events as the Timeline lists them.
func (m *windowMerge) rows() []map[string]interface{} {
	if m.from != nil {
		return windowRows(m.from, len(m.fromEvents))
	}
	return eventRows(m.keep.newest())
}

// eventWindow is one read of the events of a namespace (or the cluster) that a selector picks: the newest limit of a
// type, newest first, and when each event was last seen, oldest first, so each caller cuts its own window (since). It
// is read only once made.
type eventWindow struct {
	newest   []corev1.Event
	seen     []int64 // every event's last seen (seenAt)
	warnings []int64 // the Warning events' last seen

	// ofType are the newest of one type from the same read, of the same seen and warnings (a kept read)
	ofType map[string]*eventWindow

	rowsMade sync.Once
	rows     []map[string]interface{}
}

// of is the window of eventType: the one this read made for it, else this one.
func (w *eventWindow) of(eventType string) *eventWindow {
	if typed := w.ofType[eventType]; typed != nil {
		return typed
	}
	return w
}

// timelineRows is newest as the Timeline lists it (timelineEventRow), made once for everyone the read answers: 500
// people woken by one read, each making its own copy and 500 rows, held 226 MiB at once, and 79 MiB with these.
func (w *eventWindow) timelineRows() []map[string]interface{} {
	w.rowsMade.Do(func() {
		w.rows = make([]map[string]interface{}, len(w.newest))
		for i := range w.newest {
			w.rows[i] = timelineEventRow(&w.newest[i])
		}
	})
	return w.rows
}

// since is what the caller's own read with cutoff (none when zero) keeps and counts: the newest at or after cutoff, and
// the events and the warnings at or after it. The events are the window's own, cut to their length so an append copies.
func (w *eventWindow) since(cutoff time.Time) ([]corev1.Event, eventCounts) {
	if cutoff.IsZero() {
		return w.newest[:len(w.newest):len(w.newest)], eventCounts{Total: len(w.seen), Warning: len(w.warnings)}
	}
	at := seenAt(cutoff)
	inside := sort.Search(len(w.newest), func(i int) bool { return seenAt(eventTimestamp(w.newest[i])) < at })
	return w.newest[:inside:inside], eventCounts{Total: countFrom(w.seen, at), Warning: countFrom(w.warnings, at)}
}

// countFrom is how many of sorted are at or after at.
func countFrom(sorted []int64, at int64) int {
	i, _ := slices.BinarySearch(sorted, at)
	return len(sorted) - i
}

var earliestSeen, latestSeen = time.Unix(0, math.MinInt64), time.Unix(0, math.MaxInt64)

// seenAt orders times as Before does, as nanoseconds; a time outside what they hold (an unset one) is the first or last.
func seenAt(t time.Time) int64 {
	switch {
	case t.Before(earliestSeen):
		return math.MinInt64
	case t.After(latestSeen):
		return math.MaxInt64
	}
	return t.UnixNano()
}

// readEventWindow reads every event of namespace that opts selects as client, keeping the newest limit of eventType,
// and of each of also for of.
func readEventWindow(ctx context.Context, client kubernetes.Interface, namespace string, opts metav1.ListOptions, limit int, eventType string, also ...string) (*eventWindow, error) {
	w := &eventWindow{}
	types := append([]string{eventType}, also...)
	keep := make([]newestEvents, len(types))
	for i := range keep {
		keep[i].limit = limit
	}
	err := eachEventPage(ctx, client, namespace, opts, func(e *corev1.Event) {
		at := seenAt(eventTimestamp(*e))
		w.seen = append(w.seen, at)
		if e.Type == corev1.EventTypeWarning {
			w.warnings = append(w.warnings, at)
		}
		for i, t := range types {
			if t == "" || e.Type == t {
				keep[i].add(e)
			}
		}
	})
	if err != nil {
		return nil, err
	}
	slices.Sort(w.seen)
	slices.Sort(w.warnings)
	w.newest = keep[0].newest()
	for i, t := range also {
		if w.ofType == nil {
			w.ofType = map[string]*eventWindow{}
		}
		w.ofType[t] = &eventWindow{newest: keep[i+1].newest(), seen: w.seen, warnings: w.warnings}
	}
	return w, nil
}

// eventReviews says, for each of namespaces, whether the caller's identity may list every event there
// (SelfSubjectAccessReview through mayList, 60 s), the reviews asked side by side, listFanOutWorkers at a time, so a
// grant of 30 namespaces waits for about four round trips, not 30 in a row. None is asked without a cache identity, for a
// limit of all, or of a namespace kubeast:cache was refused within the last minute: eventWindowFor would not share them.
// A review the cluster did not answer says nothing of the caller's rights: that namespace reads as the caller, as before
// the review, and the others still read once for everyone.
func (s *Service) eventReviews(ctx context.Context, namespaces []string, limit int) map[string]bool {
	may := make(map[string]bool, len(namespaces))
	b := s.bundleForCtx(ctx)
	if b == nil || b.cacheClient == nil || limit < 1 {
		return may
	}
	allowed := make([]bool, len(namespaces))
	sideBySide(len(namespaces), func(i int) {
		if eventsRefusedTo(b, namespaces[i]) {
			return
		}
		ok, err := s.mayListAsked(ctx, b, "", "events", namespaces[i])
		allowed[i] = err == nil && ok
	})
	for i, ns := range namespaces {
		may[ns] = allowed[i]
	}
	return may
}

// eventWindowFor is namespace's events read once as kubeast:cache for everyone asking the same at that moment, for a
// caller whose identity may list every event there (may, from eventReviews): what that identity's own list gives,
// whatever the selector. shared false says to read them as the caller: no cache identity, a limit of all, a review that
// refuses or fails, or kubeast:cache refused them within the last minute.
func (s *Service) eventWindowFor(ctx context.Context, namespace string, opts metav1.ListOptions, limit int, eventType string, may bool) (*eventWindow, bool, error) {
	b := s.bundleForCtx(ctx)
	if !may || b == nil || b.cacheClient == nil || limit < 1 || eventsRefusedTo(b, namespace) {
		return nil, false, nil
	}
	if readAgeOf(ctx).spent() {
		return nil, false, &StillReading{}
	}
	// an allow asked before the reads is asked again, so its kept answer still ends within the minute (accessCheckTTL)
	if ok, err := s.mayList(atHead(ctx), b, "events", namespace); err != nil || !ok {
		return nil, false, nil
	}
	// the Timeline's list with no selector is made of the followed events where they are (follow.go)
	if age := readAgeOf(ctx); age != nil && limit <= eventPageSize && opts.FieldSelector == "" && opts.LabelSelector == "" {
		w, followed, err := s.followedEventWindow(ctx, b, age, namespace, eventType)
		if err != nil {
			return nil, false, err
		}
		if followed {
			return w, true, nil
		}
	}
	var w *eventWindow
	var err error
	// a longer list than a page is not kept: three of them would fill the room kept reads share
	if readAgeOf(ctx) != nil && limit <= eventPageSize {
		w, err = s.keptEventWindow(ctx, b, namespace, opts, eventPageSize, eventType)
	} else {
		readAgeOf(ctx).readAnew()
		w, err = s.sharedEventWindow(ctx, b, namespace, opts, limit, eventType)
		readAgeOf(ctx).answered(err)
	}
	if apierrors.IsForbidden(err) {
		b.eventsRefused.Store(namespace, time.Now().Add(accessCheckTTL()))
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if namespace == "" && len(w.seen) > eventPageSize {
		b.follows.grown(followEventsKind)
	}
	return w, true, nil
}

// followedEventWindow is namespace's events ("" for all) from the followed table, for a caller whose review passed.
// followed false says to read them as without it: nothing is followed here. A read of the whole cluster starts one.
func (s *Service) followedEventWindow(ctx context.Context, b *clientBundle, age *readAge, namespace, eventType string) (w *eventWindow, followed bool, err error) {
	if b.cacheClient == nil {
		return nil, false, nil
	}
	t, readAt, off, err := b.follows.ask(ctx, age, b.eventSource(), namespace == "")
	if err != nil || off {
		return nil, false, err
	}
	w = t.(*eventTable).window(namespace)
	age.followed(readAt)
	w, err = eventWindowRead(ctx, namespace, w, nil)
	return w.of(eventType), true, err
}

// eventSource is the events of the cluster as follow.go reads them, as kubeast:cache.
func (b *clientBundle) eventSource() followSource {
	client := b.cacheClient
	return followSource{
		kind: followEventsKind,
		page: func(ctx context.Context, o metav1.ListOptions) ([]runtime.Object, metav1.ListMeta, error) {
			l, err := client.CoreV1().Events("").List(ctx, o)
			if err != nil {
				return nil, metav1.ListMeta{}, err
			}
			items := make([]runtime.Object, len(l.Items))
			for i := range l.Items {
				items[i] = &l.Items[i]
			}
			return items, l.ListMeta, nil
		},
		watch: func(ctx context.Context, o metav1.ListOptions) (watch.Interface, error) {
			return client.CoreV1().Events("").Watch(ctx, o)
		},
		table: newEventTable,
	}
}

// sharedEventWindow is readEventWindow as kubeast:cache, one at a time per namespace, selector, type and limit for
// everyone waiting (b.eventWindows): the run that answers a caller started after it asked.
func (s *Service) sharedEventWindow(ctx context.Context, b *clientBundle, namespace string, opts metav1.ListOptions, limit int, eventType string) (*eventWindow, error) {
	w, _, err := b.eventWindows.Do(ctx, eventWindowKey(namespace, opts, limit, eventType), func(ctx context.Context) (*eventWindow, error) {
		// none of the caller's values but the record of its calls: kubeast:cache's own identity
		plain, cancel := context.WithCancel(carryClusterCalls(context.Background(), ctx))
		defer context.AfterFunc(ctx, cancel)()
		defer cancel()
		return readEventWindow(plain, b.cacheClient, namespace, opts, limit, eventType)
	})
	return eventWindowRead(ctx, namespace, w, err)
}

// keptEventWindow is sharedEventWindow for the Timeline, which a read of the last while may answer (keptWindows). One
// read holds the newest of all, of Normal and of Warning, so a change of the type listed reads nothing again.
func (s *Service) keptEventWindow(ctx context.Context, b *clientBundle, namespace string, opts metav1.ListOptions, limit int, eventType string) (*eventWindow, error) {
	w, err := b.keptEvents.do(ctx, eventWindowKey(namespace, opts, limit, ""), eventWindowBytes, func(ctx context.Context) (*eventWindow, error) {
		return readEventWindow(ctx, b.cacheClient, namespace, opts, limit, "", corev1.EventTypeNormal, corev1.EventTypeWarning)
	})
	w, err = eventWindowRead(ctx, namespace, w, err)
	if err != nil {
		return nil, err
	}
	return w.of(eventType), nil
}

// eventWindowRead is what a caller of a read for everyone gets of it, noting that kubeast:cache answered.
func eventWindowRead(ctx context.Context, namespace string, w *eventWindow, err error) (*eventWindow, error) {
	if err != nil {
		// a caller that left while waiting gets its context's error, which says nothing of the events
		if ctxErr := ctx.Err(); ctxErr != nil && err == ctxErr {
			return nil, fmt.Errorf("events not listed: %w", err)
		}
		return nil, err
	}
	where := "the cluster"
	if namespace != "" {
		where = "namespace " + namespace
	}
	accesstrail.Cached(ctx, "events of "+where+" (read as "+overviewCacheUser+")")
	return w, nil
}

// eventWindowKey is the read of b.eventWindows that answers namespace, opts' selectors, eventType and limit.
func eventWindowKey(namespace string, opts metav1.ListOptions, limit int, eventType string) string {
	return strings.Join([]string{namespace, opts.FieldSelector, opts.LabelSelector, eventType, strconv.Itoa(limit)}, "\x00")
}
