package k8s

import (
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unique"

	"github.com/google/uuid"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/eventtime"
)

// followedRowBytes is about what one row holds beside its text. The index the drawers ask is not counted: they ask
// only where it has room (eventsNow).
const followedRowBytes = 248

// eventMadeFor is how long an answer made of the table is given to everyone.
var eventMadeFor = time.Second

// followedRow is what of an event the Timeline and a drawer read, short: an event held whole is about five times as
// large.
type followedRow struct {
	version                  uint64
	first, last, created     int64 // seenAt; created only with no last
	count                    int32
	nameLen, objectLen       uint16
	uidLen                   uint16    // of the UID in text; 0: id holds it, or there is none
	id                       uuid.UUID // the involved object's UID where it is one as written
	text                     string    // the event's name, the object's name, the message and the object's UID
	typ, reason, source      unique.Handle[string]
	kind, apiVersion, object unique.Handle[string] // object: the involved object's namespace
	fieldPath                unique.Handle[string]
}

func (r *followedRow) bytes() int64 { return followedRowBytes + int64(len(r.text)) }

func (r *followedRow) name() string { return r.text[:r.nameLen] }

func (r *followedRow) objectName() string { return r.text[r.nameLen : int(r.nameLen)+int(r.objectLen)] }

func (r *followedRow) message() string {
	return r.text[int(r.nameLen)+int(r.objectLen) : len(r.text)-int(r.uidLen)]
}

// uid is the involved object's.
func (r *followedRow) uid() types.UID {
	if r.id != uuid.Nil {
		return types.UID(r.id.String())
	}
	return types.UID(r.text[len(r.text)-int(r.uidLen):])
}

// splitUID holds a UID written as a UUID prints in 16 bytes, and any other as text.
func splitUID(uid string) (uuid.UUID, string) {
	if id, err := uuid.Parse(uid); err == nil && id != uuid.Nil && id.String() == uid {
		return id, ""
	}
	return uuid.Nil, uid
}

// at is when the event was last seen (eventTimestamp).
func (r *followedRow) at() int64 {
	if r.last != noTime {
		return r.last
	}
	return r.created
}

// noTime stands for an unset time, which orders first.
var noTime = seenAt(time.Time{})

func timeOf(at int64) metav1.Time {
	if at == noTime {
		return metav1.Time{}
	}
	return metav1.NewTime(time.Unix(0, at))
}

// event is the event as far as the Timeline reads one (timelineEventRow, eventTimestamp).
func (r *followedRow) event() corev1.Event {
	e := corev1.Event{
		InvolvedObject: corev1.ObjectReference{Kind: r.kind.Value(), Namespace: r.object.Value(), APIVersion: r.apiVersion.Value(), Name: r.objectName()},
		Type:           r.typ.Value(),
		Reason:         r.reason.Value(),
		Message:        r.message(),
		Source:         corev1.EventSource{Component: r.source.Value()},
		FirstTimestamp: timeOf(r.first),
		LastTimestamp:  timeOf(r.last),
		Count:          r.count,
	}
	if r.count == 0 { // a series that counts none, not an event seen once
		e.Series = &corev1.EventSeries{}
	}
	if r.last == noTime {
		e.CreationTimestamp = timeOf(r.created)
	}
	return e
}

// eventTable is the events of a cluster by namespace (followTable).
type eventTable struct {
	mu         sync.Mutex
	namespaces map[string]*followedRows
	gone       map[types.UID]bool // removed during the first read, which may still list them; nil once it ended
	rows       int
	held       int64
	unfit      bool // a version that is no number: what is newer cannot be told
	all        madeWindow
}

type followedRows struct {
	rows map[types.UID]*followedRow
	made madeWindow
	// byObject is rows by what they are about, made at most once a second, when a drawer asks (about)
	byObject map[objectKey][]*followedRow
	byAt     time.Time
}

type objectKey struct {
	kind unique.Handle[string]
	name string
}

// dropStaleIndex lets go of an index that would be made again anyway, so it does not keep the rows replaced or removed.
func (n *followedRows) dropStaleIndex() {
	if n.byObject != nil && keptNow().Sub(n.byAt) >= eventMadeFor {
		n.byObject = nil
	}
}

type madeWindow struct {
	at time.Time
	w  *eventWindow
}

func newEventTable() followTable {
	return &eventTable{namespaces: map[string]*followedRows{}, gone: map[types.UID]bool{}}
}

func (t *eventTable) put(o runtime.Object) {
	e, ok := o.(*corev1.Event)
	if !ok {
		return
	}
	version, err := strconv.ParseUint(e.ResourceVersion, 10, 64)
	t.mu.Lock()
	defer t.mu.Unlock()
	if err != nil {
		t.unfit = true
		return
	}
	if t.gone[e.UID] {
		return
	}
	ns := t.namespaces[e.Namespace]
	if ns == nil {
		ns = &followedRows{rows: map[types.UID]*followedRow{}}
		t.namespaces[e.Namespace] = ns
	}
	old := ns.rows[e.UID]
	if old != nil && old.version >= version {
		return
	}
	first, last, count := eventtime.Seen(e)
	name, object := e.Name, e.InvolvedObject.Name
	id, uid := splitUID(string(e.InvolvedObject.UID))
	r := &followedRow{
		version: version, first: seenAt(first), last: seenAt(last), created: noTime, count: count,
		nameLen: uint16(len(name)), objectLen: uint16(len(object)), uidLen: uint16(len(uid)), id: id,
		text:       strings.Join([]string{name, object, e.Message, uid}, ""),
		typ:        unique.Make(e.Type),
		reason:     unique.Make(e.Reason),
		source:     unique.Make(e.Source.Component),
		kind:       unique.Make(e.InvolvedObject.Kind),
		apiVersion: unique.Make(e.InvolvedObject.APIVersion),
		object:     unique.Make(e.InvolvedObject.Namespace),
		fieldPath:  unique.Make(e.InvolvedObject.FieldPath),
	}
	if last.IsZero() {
		r.created = seenAt(e.CreationTimestamp.Time)
	}
	if old == nil {
		t.rows++
	} else {
		t.held -= old.bytes()
	}
	t.held += r.bytes()
	ns.rows[e.UID] = r
	ns.dropStaleIndex()
}

func (t *eventTable) drop(o runtime.Object) {
	e, ok := o.(*corev1.Event)
	if !ok {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.gone != nil {
		t.gone[e.UID] = true
	}
	ns := t.namespaces[e.Namespace]
	if ns == nil {
		return
	}
	if old := ns.rows[e.UID]; old != nil {
		delete(ns.rows, e.UID)
		t.rows--
		t.held -= old.bytes()
		ns.dropStaleIndex()
		if len(ns.rows) == 0 {
			delete(t.namespaces, e.Namespace)
		}
	}
}

func (t *eventTable) whole() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.gone = nil
}

// unusable says a version could not be told: the table may miss what changed, so the list is not followed.
func (t *eventTable) unusable() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.unfit
}

func (t *eventTable) size() (int, int64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.rows, t.held
}

// window is the events of namespace ("" for all) as readEventWindow gives them, made at most once a second.
func (t *eventTable) window(namespace string) *eventWindow {
	t.mu.Lock()
	defer t.mu.Unlock()
	made := &t.all
	var of []*followedRows
	var names []string
	if namespace == "" {
		for name := range t.namespaces {
			names = append(names, name)
		}
	} else if ns := t.namespaces[namespace]; ns != nil {
		made, names = &ns.made, []string{namespace}
	} else {
		made = &madeWindow{}
	}
	if made.w != nil && keptNow().Sub(made.at) < eventMadeFor {
		return made.w
	}
	for _, name := range names {
		of = append(of, t.namespaces[name])
	}
	made.w, made.at = windowOfRows(names, of), keptNow()
	return made.w
}

// listedRow is a row and where the cluster's list has it, for events last seen at the same moment.
type listedRow struct {
	namespace string
	r         *followedRow
}

// newerFirst orders as a read of the list does: the latest seen first, then as listed (by namespace/name).
func newerFirst(a, b listedRow) int {
	switch x, y := a.r.at(), b.r.at(); {
	case x > y:
		return -1
	case x < y:
		return 1
	case a.namespace == b.namespace:
		return strings.Compare(a.r.name(), b.r.name())
	}
	return strings.Compare(a.namespace+"/", b.namespace+"/")
}

// newestRows keeps the newest eventPageSize it is given.
type newestRows []listedRow

func (n *newestRows) add(row listedRow) {
	*n = append(*n, row)
	if len(*n) >= 2*eventPageSize {
		n.cut()
	}
}

func (n *newestRows) cut() {
	slices.SortFunc(*n, newerFirst)
	if len(*n) > eventPageSize {
		*n = (*n)[:eventPageSize]
	}
}

func (n *newestRows) events() []corev1.Event {
	n.cut()
	var out []corev1.Event
	for _, row := range *n {
		e := row.r.event()
		e.Namespace = row.namespace
		out = append(out, e)
	}
	return out
}

func windowOfRows(names []string, namespaces []*followedRows) *eventWindow {
	w := &eventWindow{}
	var all, normal, warning newestRows
	for i, ns := range namespaces {
		for _, r := range ns.rows {
			row, at := listedRow{names[i], r}, r.at()
			w.seen = append(w.seen, at)
			all.add(row)
			switch r.typ.Value() {
			case corev1.EventTypeNormal:
				normal.add(row)
			case corev1.EventTypeWarning:
				w.warnings = append(w.warnings, at)
				warning.add(row)
			}
		}
	}
	slices.Sort(w.seen)
	slices.Sort(w.warnings)
	w.newest = all.events()
	w.ofType = map[string]*eventWindow{
		corev1.EventTypeNormal:  {newest: normal.events(), seen: w.seen, warnings: w.warnings},
		corev1.EventTypeWarning: {newest: warning.events(), seen: w.seen, warnings: w.warnings},
	}
	return w
}

// about is the events of namespace about the object of kind and name, in the order a list of them has (by name), with
// what a drawer reads of them.
func (t *eventTable) about(namespace, kind, name string) []corev1.Event {
	key := objectKey{unique.Make(kind), name}
	t.mu.Lock()
	var rows []*followedRow
	if ns := t.namespaces[namespace]; ns != nil {
		ns.dropStaleIndex()
		if ns.byObject == nil {
			ns.byObject, ns.byAt = map[objectKey][]*followedRow{}, keptNow()
			for _, r := range ns.rows {
				of := objectKey{r.kind, r.objectName()}
				ns.byObject[of] = append(ns.byObject[of], r)
			}
		}
		rows = ns.byObject[key]
	}
	t.mu.Unlock()
	// a row is never changed once in the table, only replaced
	rows = slices.Clone(rows)
	slices.SortFunc(rows, func(a, b *followedRow) int { return strings.Compare(a.name(), b.name()) })
	out := make([]corev1.Event, 0, len(rows))
	for _, r := range rows {
		e := r.event()
		e.InvolvedObject.UID, e.InvolvedObject.FieldPath = r.uid(), r.fieldPath.Value()
		out = append(out, e)
	}
	return out
}
