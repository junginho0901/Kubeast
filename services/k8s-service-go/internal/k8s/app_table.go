// app_table.go holds what the application filter remembers of a cluster: the application of each workload, for each
// person, cluster and namespace. A table is never changed once built; an owner looked up later makes a new table.

package k8s

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

const (
	// past appTableFresh a table still answers while it is read again; past appTableMax it does not answer
	appTableFresh = 10 * time.Minute
	appTableMax   = 20 * time.Minute
	// appTableRetry: a table is read at most once in it, a failed read counted
	appTableRetry = time.Minute
	// appTableUsed: a table used within it is not dropped to make room
	appTableUsed = time.Minute
	appTableWait = 8 * time.Second
	// appTableEntries is the most entries all tables hold together
	appTableEntries = 200_000
	// appOwnersByName is the most owners read by name at once
	appOwnersByName = 50
	// appClockSkew is how many seconds the cluster's clock and this one may differ
	appClockSkew = 5
)

// appTableReadLimit is how long a table read as one person may take; a variable for the tests
var appTableReadLimit = time.Minute

// madeSince reports whether an object made at made (in seconds) may have been made after seen. Where either is not
// known it may.
func madeSince(made int64, seen time.Time) bool {
	return made <= 0 || made+appClockSkew >= seen.Unix()
}

var (
	// ErrAppsReading: the table is still being read; ask again shortly.
	ErrAppsReading = errors.New("the application filter is still being read")
	// ErrAppsBusy: every table held was used just now, so no more are made.
	ErrAppsBusy = errors.New("The application filter is busy. Try again in a minute.")
)

// appTableSeq numbers the tables of this process: no two, whoever they are for, have one number.
var appTableSeq atomic.Uint64

// appTableNone and appTableNotRead stand in appTable.answers where no application is.
const (
	appTableNone    int32 = -1
	appTableNotRead int32 = -2
)

type appTable struct {
	id      uint64
	started time.Time // when its read began
	built   time.Time
	gen     uint64 // GrantsGeneration before its read
	apps    []gitops.App
	answers map[gitops.Owner]int32     // an index into apps, appTableNone or appTableNotRead
	gone    map[gitops.Owner]time.Time // looked up by name and not there, and when
	place   map[gitops.App]int32       // where each of apps is
	claims  map[string]string          // as appIndex.claims
	left    map[string]map[string]bool
	// by holds the reviews and kubeast:cache reads this table was made by; nil where the person's own reads made it
	by *appView
}

func newEmptyAppTable() *appTable {
	return &appTable{id: appTableSeq.Add(1), answers: map[gitops.Owner]int32{}, gone: map[gitops.Owner]time.Time{},
		place: map[gitops.App]int32{}, claims: map[string]string{}, left: map[string]map[string]bool{}}
}

// tableKind reports whether a table holds objects of a kind.
func tableKind(group, kind string) bool { return statusKind(group, kind) && kind != "Pod" }

func (t *appTable) read(kind, namespace string) bool {
	return !t.left[kind][""] && !t.left[kind][namespace]
}

func (t *appTable) size() int { return len(t.answers) + len(t.gone) + len(t.claims) }

// set is called only while t is being built.
func (t *appTable) set(owner gitops.Owner, app gitops.App, answer appAnswer) {
	switch answer {
	case appNone:
		t.answers[owner] = appTableNone
	case appNotRead:
		t.answers[owner] = appTableNotRead
	default:
		i, ok := t.place[app]
		if !ok {
			i = int32(len(t.apps))
			t.apps, t.place[app] = append(t.apps, app), i
		}
		t.answers[owner] = i
	}
}

func (t *appTable) lookup(owner gitops.Owner) (gitops.App, appAnswer, bool) {
	i, ok := t.answers[owner]
	switch {
	case !ok:
		return gitops.App{}, appNone, false
	case i == appTableNone:
		return gitops.App{}, appNone, true
	case i == appTableNotRead:
		return gitops.App{}, appNotRead, true
	}
	return t.apps[i], appFound, true
}

// clone is a table of t's entries with a number of its own, to be added to before it is shared.
func (t *appTable) clone() *appTable {
	return &appTable{id: appTableSeq.Add(1), started: t.started, built: t.built, gen: t.gen, apps: slices.Clone(t.apps),
		place: maps.Clone(t.place), answers: maps.Clone(t.answers), gone: maps.Clone(t.gone), claims: maps.Clone(t.claims), left: t.left, by: t.by}
}

// goneFor reports whether owner was not there when looked up, and that still answers for an object made at made: one
// made since may have an owner of that name made since.
func (t *appTable) goneFor(owner gitops.Owner, made int64) bool {
	checked, ok := t.gone[owner]
	return ok && !madeSince(made, checked)
}

// feed tells x what t holds of owner, which an object made at made points to. An owner of a kind that was read and is
// not held is not read yet: it says so to what points to it, and feed reports it as missing.
func (t *appTable) feed(x *appIndex, owner gitops.Owner, made int64) (missing bool) {
	if !tableKind(owner.Group, owner.Kind) {
		return false
	}
	if _, held := x.object(owner); held {
		return false
	}
	if app, answer, ok := t.lookup(owner); ok {
		x.put(owner, app, answer)
		return false
	}
	if t.goneFor(owner, made) || !t.read(owner.Kind, owner.Namespace) {
		return false
	}
	x.put(owner, gitops.App{}, appNotRead)
	return true
}

// newAppTable is the table of what r read; x holds r's objects and what is known of the owners that are not there.
func newAppTable(r *appRead, x *appIndex) *appTable {
	t := newEmptyAppTable()
	t.started = r.started
	deployments := map[gitops.Owner]bool{}
	for _, o := range r.objects {
		if o.Group == "apps" && o.Kind == "Deployment" {
			deployments[appObjectKey(*o)] = true
		}
	}
	for _, o := range slices.Concat(r.objects, r.replicaSets) {
		if !tableKind(o.Group, o.Kind) {
			continue
		}
		// a Deployment's ReplicaSet is found by its pods' template hash
		if o.Kind == "ReplicaSet" && len(o.owners) > 0 && deployments[o.owners[0]] {
			continue
		}
		app, answer := x.app(*o)
		t.set(appObjectKey(*o), app, answer)
	}
	maps.Copy(t.claims, x.claims)
	r.mu.Lock()
	defer r.mu.Unlock()
	for kind, in := range r.left {
		t.left[kind] = maps.Clone(in)
	}
	return t
}

// appTables is the tables held: one for each set of answers to the reviews, cluster and namespace, or, without a
// kubeast:cache client, for each person, cluster and namespace.
type appTables struct {
	mu    sync.Mutex
	slots map[string]*appTableSlot
	max   int           // 0: appTableEntries
	wait  time.Duration // 0: appTableWait
	clock func() time.Time
}

type appTableSlot struct {
	table   *appTable
	bundle  *clientBundle
	reading chan struct{} // closed when the read under way ends
	tried   time.Time     // when the last read began, or ended where it failed
	err     error         // of the last read
	// who pressed refresh for the read under way: the table held does not answer them meanwhile
	forced map[string]bool
	// of the last read a refresh asked for: it answers those who asked for appTableRetry, not the table held
	refused    error
	refusedFor map[string]bool
	need       int // the size of the last table that found no room
	used       time.Time
	sets       *setClaimsRead        // the claims of the StatefulSets, last read for a claim of no application
	pending    map[gitops.Owner]bool // owners pod pages met and the table does not hold
	fetching   bool
}

func (a *appTables) now() time.Time {
	if a.clock != nil {
		return a.clock()
	}
	return time.Now()
}

func (a *appTables) limit() int {
	if a.max > 0 {
		return a.max
	}
	return appTableEntries
}

func (a *appTables) held(but *appTableSlot) (n int) {
	for _, slot := range a.slots {
		if slot != but && slot.table != nil {
			n += slot.table.size()
		}
	}
	return n
}

// drop removes the least recently used table that was not used just now.
func (a *appTables) drop(now time.Time, but *appTableSlot) bool {
	var key string
	var oldest *appTableSlot
	for k, slot := range a.slots {
		if slot != but && slot.table != nil && now.Sub(slot.used) >= appTableUsed && (oldest == nil || slot.used.Before(oldest.used)) {
			key, oldest = k, slot
		}
	}
	if oldest == nil {
		return false
	}
	if oldest.reading == nil && !oldest.fetching {
		delete(a.slots, key)
	} else {
		oldest.table = nil
	}
	return true
}

// fit makes room for t in slot's place.
func (a *appTables) fit(now time.Time, slot *appTableSlot, t *appTable) bool {
	for a.held(slot)+t.size() > a.limit() {
		if !a.drop(now, slot) {
			slot.need = t.size()
			return false
		}
	}
	slot.need = 0
	return true
}

// room says a table may be read for slot: the tables that may not be dropped leave space for one, and for one of the
// size that found none before.
func (a *appTables) room(now time.Time, slot *appTableSlot) bool {
	free := a.limit() - a.held(slot)
	for _, other := range a.slots {
		if other != slot && other.table != nil && now.Sub(other.used) >= appTableUsed {
			free += other.table.size()
		}
	}
	return free >= max(slot.need, 1)
}

func (a *appTables) sweep(now time.Time) {
	for k, slot := range a.slots {
		if slot.table != nil && now.Sub(slot.table.built) >= appTableMax {
			slot.table = nil
		}
		if slot.table == nil && slot.reading == nil && !slot.fetching && now.Sub(slot.tried) >= appTableMax {
			delete(a.slots, k)
		}
	}
}

func (a *appTables) slot(key string) *appTableSlot {
	if a.slots == nil {
		a.slots = map[string]*appTableSlot{}
	}
	slot := a.slots[key]
	if slot == nil {
		slot = &appTableSlot{}
		a.slots[key] = slot
	}
	return slot
}

func (s *Service) appTableKey(ctx context.Context, namespace string) string {
	return s.clusterCacheKey(ctx, "apptable|"+namespace)
}

// currentAppTable drops slot's table when its cluster was set up again or the RBAC watch took something of the caller.
// unsettled: a change of roles is heard and not yet acted on. Whom it takes from is not known yet, so the table is kept
// and does not answer.
func (s *Service) currentAppTable(ctx context.Context, b *clientBundle, slot *appTableSlot) (unsettled bool) {
	if slot.table == nil {
		return false
	}
	// asked first: a change acted on between the two is then seen by the second
	unsettled = s.rolesUnapplied(b)
	if slot.bundle != b || s.grantTakenSince(ctx, b, slot.table.gen) {
		slot.table, slot.tried, slot.err, slot.refused, slot.pending, slot.sets = nil, time.Time{}, nil, nil, nil, nil
		return false
	}
	return unsettled
}

// startAppTableRead reads slot's table again, apart from the request that asked, so that it ends and is kept though
// the request does not. v is the request's view, nil without a kubeast:cache client; after has it use bundles begun
// from now on. a.mu is held.
func (s *Service) startAppTableRead(ctx context.Context, b *clientBundle, slot *appTableSlot, namespace string, v *appView, after bool) {
	a := &s.appTables
	done := make(chan struct{})
	slot.reading, slot.tried, slot.err, slot.refused = done, a.now(), nil, nil
	gen, started := s.GrantsGeneration(ctx), slot.tried
	limit := appTableReadLimit
	if v != nil {
		// a table made of bundles outlasts the read of them and then of their ReplicaSets; the screen waits a little longer
		// (READING_LIMIT_MS in frontend/src/services/appReading.ts)
		limit = 2 * (appReadLimit + appWaitLimit)
	}
	run, cancel := context.WithTimeout(context.WithoutCancel(ctx), limit)
	appApart.Go(func() {
		defer cancel()
		for {
			var t *appTable
			var err error
			if v == nil {
				t, err = s.readAppTable(run, namespace)
			} else {
				t, err = s.readSharedAppTable(run, v, after)
			}
			a.mu.Lock()
			// a refresh pressed during a read that may use an older bundle reads once more
			if err == nil && v != nil && !after && len(slot.forced) > 0 {
				// who did not press has this table; who did waits for the next read
				t.gen, t.built = gen, a.now()
				if a.fit(t.built, slot, t) {
					slot.table, slot.bundle, slot.pending = t, b, nil
				}
				after, gen, slot.tried = true, s.GrantsGeneration(run), a.now()
				close(done)
				done = make(chan struct{})
				slot.reading = done
				a.mu.Unlock()
				continue
			}
			if err == nil {
				t.gen, t.built = gen, a.now()
				if v == nil {
					t.started = started
				}
				if a.fit(t.built, slot, t) {
					slot.table, slot.bundle, slot.pending = t, b, nil
				} else {
					err = ErrAppsBusy
				}
			}
			if err != nil {
				slot.tried = a.now() // the pause after a failure is counted from its end
				if slot.forced != nil {
					slot.refused, slot.refusedFor = err, slot.forced
				}
			}
			slot.err, slot.reading, slot.forced = err, nil, nil
			close(done)
			a.mu.Unlock()
			return
		}
	})
}

// appTableAccess is the caller's reviews of what a table of namespace is read of, and the table's key: the cluster, the
// namespaces, whether the grant is limited and every review with its answer. Without a kubeast:cache client the view is
// nil and the key the person's.
func (s *Service) appTableAccess(ctx context.Context, b *clientBundle, namespace string) (*appView, string, error) {
	if b.cacheClient == nil {
		return nil, s.appTableKey(ctx, namespace), nil
	}
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, "", errNotLoaded
	}
	r := s.newTableRead()
	kinds, err := s.tableKinds(ctx, cs, r)
	if err != nil {
		return nil, "", err
	}
	targets := appTargets(ctx, namespace)
	v := s.newAppView(ctx, b, r, targets, kinds, false)
	v.table = true
	if err := v.ask(ctx, v.names()); err != nil {
		return nil, "", err
	}
	var key strings.Builder
	fmt.Fprintf(&key, "%s|apptable|shared|%q|%t|%q", ctxClusterID(ctx), namespace, len(scopeFromCtx(ctx)) > 0, targets)
	for i, q := range v.asked {
		fmt.Fprintf(&key, "|%q %t", fmt.Sprint(q), v.answers[i])
	}
	return v, key.String(), nil
}

func (s *Service) newTableRead() *appRead {
	return &appRead{started: s.appTables.now(), labels: appPodLabelKeys(s.gitops), track: s.gitops.TrackingAnnotation,
		left: map[string]map[string]bool{}}
}

// tableKinds is the served kinds a table holds, but for ReplicaSets.
func (s *Service) tableKinds(ctx context.Context, cs kubernetes.Interface, r *appRead) ([]appKind, error) {
	kinds, err := s.appKinds(ctx, cs, r)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(kinds, func(k appKind) bool { return !tableKind(k.group, k.name) }), nil
}

// indexAppTable is the table of what r holds.
func (s *Service) indexAppTable(r *appRead) *appTable {
	x := newAppIndex(s.gitops, func(_, kind, ns string) bool { return r.isRead(kind, ns) })
	all := slices.Concat(r.objects, r.replicaSets)
	x.reserve(len(all))
	for _, o := range all {
		x.addAt(o)
	}
	markMissingOwners(x, all)
	return newAppTable(r, x)
}

// appWho tells apart the people who pressed refresh.
func appWho(ctx context.Context) string {
	if p, ok := auth.FromContext(ctx); ok {
		return p.CacheIdentity(string(ctxClusterID(ctx)))
	}
	return ""
}

// appTableFor is the caller's table of namespace ("" for every one) and its key.
func (s *Service) appTableFor(ctx context.Context, namespace string, refresh bool) (*appTable, string, error) {
	t, key, _, err := s.appTableOf(ctx, namespace, refresh, s.appTableDeadline())
	return t, key, err
}

// appTableDeadline is until when a request waits for a table, counted from before its reviews.
func (s *Service) appTableDeadline() time.Time {
	wait := s.appTables.wait
	if wait == 0 {
		wait = appTableWait
	}
	return time.Now().Add(wait)
}

// appTableOf is appTableFor with the view its reviews made, to be asked again before the answer goes out. It waits
// until deadline for a read, then answers ErrAppsReading. refresh reads now, whatever was read before.
func (s *Service) appTableOf(ctx context.Context, namespace string, refresh bool, deadline time.Time) (*appTable, string, *appView, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, "", nil, errNotLoaded
	}
	v, key, err := s.appTableAccess(ctx, b, namespace)
	if err != nil {
		return nil, "", nil, err
	}
	a, who := &s.appTables, appWho(ctx)
	a.mu.Lock()
	now := a.now()
	a.sweep(now)
	slot := a.slot(key)
	slot.used = now
	unsettled := s.currentAppTable(ctx, b, slot)
	if t := slot.table; t != nil && !refresh && !slot.forced[who] {
		if err := slot.refused; err != nil && slot.refusedFor[who] && now.Sub(slot.tried) < appTableRetry {
			a.mu.Unlock()
			return nil, key, v, err
		}
		if unsettled {
			a.mu.Unlock()
			return nil, key, v, ErrAppsReading
		}
		if now.Sub(t.built) >= appTableFresh && slot.reading == nil && now.Sub(slot.tried) >= appTableRetry && a.room(now, slot) {
			s.startAppTableRead(ctx, b, slot, namespace, v, false)
		}
		a.mu.Unlock()
		return t, key, v, nil
	}
	if slot.reading == nil {
		if !refresh && slot.err != nil && now.Sub(slot.tried) < appTableRetry {
			err := slot.err
			a.mu.Unlock()
			return nil, key, v, err
		}
		if !a.room(now, slot) {
			a.mu.Unlock()
			return nil, key, v, ErrAppsBusy
		}
		s.startAppTableRead(ctx, b, slot, namespace, v, refresh)
		if refresh {
			slot.forced = map[string]bool{who: true}
		}
	} else if refresh {
		forced := maps.Clone(slot.forced)
		if forced == nil {
			forced = map[string]bool{}
		}
		forced[who] = true
		slot.forced = forced
	}
	done := slot.reading
	a.mu.Unlock()
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	for {
		select {
		case <-done:
		case <-timer.C:
			return nil, key, v, ErrAppsReading
		case <-ctx.Done():
			return nil, key, v, ctx.Err()
		}
		a.mu.Lock()
		if !slot.forced[who] || slot.reading == nil {
			break
		}
		done = slot.reading
		a.mu.Unlock()
	}
	defer a.mu.Unlock()
	// a later read's failure is not told to one who has its table already
	if slot.err != nil && (slot.table == nil || refresh) {
		return nil, key, v, slot.err
	}
	if s.currentAppTable(ctx, b, slot) || slot.table == nil {
		return nil, key, v, ErrAppsReading
	}
	return slot.table, key, v, nil
}

// unchangedSince asks the reviews of v again, after the last read an answer was made of. No view, nothing to ask.
func unchangedSince(ctx context.Context, v *appView) error {
	if v == nil {
		return nil
	}
	return v.unchanged(ctx)
}

// againIfChanged runs f once more where the caller's reviews changed under it; a second change says to ask later.
func againIfChanged[T any](f func() (T, error)) (T, error) {
	out, err := f()
	if errors.Is(err, errAppAccessChanged) {
		out, err = f()
		if errors.Is(err, errAppAccessChanged) {
			err = ErrAppsReading
		}
	}
	return out, err
}

// peekAppTable is the table held, nil when there is none that answers now; it reads nothing.
func (s *Service) peekAppTable(ctx context.Context, namespace string) (*appTable, string) {
	t, key, _, _ := s.peekAppTableOf(ctx, namespace)
	return t, key
}

func (s *Service) peekAppTableOf(ctx context.Context, namespace string) (*appTable, string, *appView, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, "", nil, nil
	}
	v, key, err := s.appTableAccess(ctx, b, namespace)
	if err != nil {
		return nil, "", nil, err
	}
	a := &s.appTables
	a.mu.Lock()
	defer a.mu.Unlock()
	a.sweep(a.now())
	slot := a.slots[key]
	if slot == nil || s.currentAppTable(ctx, b, slot) {
		return nil, key, v, nil
	}
	if slot.table != nil {
		slot.used = a.now()
	}
	return slot.table, key, v, nil
}

// rereadAppTable has the table of key read again, at most once in appTableRetry.
func (s *Service) rereadAppTable(ctx context.Context, key, namespace string) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return
	}
	// a caller whose answers are another table's by now reads nothing into this one
	v, own, err := s.appTableAccess(ctx, b, namespace)
	if err != nil || own != key {
		return
	}
	a := &s.appTables
	a.mu.Lock()
	defer a.mu.Unlock()
	slot := a.slots[key]
	if slot != nil && slot.reading == nil && a.now().Sub(slot.tried) >= appTableRetry {
		s.startAppTableRead(ctx, b, slot, namespace, v, true)
	}
}

// replace puts next where old is still held.
func (a *appTables) replace(key string, old, next *appTable) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if slot := a.slots[key]; slot != nil && slot.table == old {
		slot.table = next
		// what next has just learnt is not read again
		for owner := range slot.pending {
			if _, held := next.answers[owner]; held || !next.gone[owner].Equal(old.gone[owner]) {
				delete(slot.pending, owner)
			}
		}
	}
}

// want notes an owner to read by name once the request holds no place for pod rows.
func (a *appTables) want(key string, t *appTable, owner gitops.Owner) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if slot := a.slots[key]; slot != nil && slot.table == t {
		if slot.pending == nil {
			slot.pending = map[gitops.Owner]bool{}
		}
		slot.pending[owner] = true
	}
}

// fetchPending reads the owners noted, apart from the request. More than appOwnersByName have the table read again.
func (s *Service) fetchPending(ctx context.Context, key, namespace string) {
	a := &s.appTables
	a.mu.Lock()
	slot := a.slots[key]
	if slot == nil || slot.fetching || len(slot.pending) == 0 || slot.table == nil {
		a.mu.Unlock()
		return
	}
	t := slot.table
	want := slices.SortedFunc(maps.Keys(slot.pending), compareOwners)
	slot.pending, slot.fetching = nil, true
	a.mu.Unlock()
	more := len(want) > appOwnersByName
	if more {
		want = want[:appOwnersByName]
	}
	run, cancel := context.WithTimeout(context.WithoutCancel(ctx), appTableReadLimit)
	appApart.Go(func() {
		defer cancel()
		next := s.fetchAppOwners(run, t, want)
		a.replace(key, t, next)
		a.mu.Lock()
		slot.fetching = false
		a.mu.Unlock()
		if more {
			s.rereadAppTable(run, key, namespace)
		}
	})
}

// markMissingOwners says of each owner of a kind that was read and is not there that what it points to cannot be told.
func markMissingOwners(x *appIndex, objects []*appObject) {
	for _, o := range objects {
		for _, p := range o.owners {
			if tableKind(p.Group, p.Kind) && !x.wasRead(p) && x.read(p.Group, p.Kind, p.Namespace) {
				x.put(p, gitops.App{}, appNotRead)
			}
		}
	}
}

// appTargets is what the table of namespace ("" for every one the caller may see) is read in.
func appTargets(ctx context.Context, namespace string) []string {
	if namespace != "" {
		return []string{namespace}
	}
	if scope := scopeFromCtx(ctx); len(scope) > 0 {
		return scope
	}
	return []string{""}
}

// setClaimsRead is one read of the claims the StatefulSets make.
type setClaimsRead struct {
	at     time.Time
	done   chan struct{}   // closed when claims and err are set
	claims map[string]bool // namespace/template-statefulset
	err    error
}

// readSetClaims reads the StatefulSets where the table of key was read, at most once in appTableRetry for a table:
// within it the last read answers. A namespace that refuses gives no claims. by is the table's: with it they are read
// as kubeast:cache, only where the reviews allow them.
func (s *Service) readSetClaims(ctx context.Context, cs kubernetes.Interface, by *appView, key, namespace string) (*setClaimsRead, error) {
	a := &s.appTables
	a.mu.Lock()
	slot := a.slot(key)
	read, now := slot.sets, a.now()
	mine := read == nil || now.Sub(read.at) >= appTableRetry
	if mine {
		read = &setClaimsRead{at: now, done: make(chan struct{}), claims: map[string]bool{}}
		slot.sets = read
	}
	a.mu.Unlock()
	if !mine {
		select {
		case <-read.done:
			return read, read.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	defer close(read.done)
	// others wait for it: it does not end with this request
	run, cancel := context.WithTimeout(context.WithoutCancel(ctx), appTableWait)
	defer cancel()
	place := memberPlace{appMemberKinds["statefulsets"], "statefulsets"}
	targets := appTargets(ctx, namespace)
	var sets []appMemberObject
	var err error
	own := true
	if by != nil {
		targets = slices.DeleteFunc(slices.Clone(targets), func(ns string) bool { return !by.allowed("StatefulSet", ns) })
		if !by.own["StatefulSet"] && len(targets) > 0 {
			var refused map[string]bool
			sets, refused, err = s.listMembers(run, by.cb.cacheClient, place, targets)
			own = err == nil && len(refused) > 0
		}
		own = own && len(targets) > 0
	}
	if own {
		sets, _, err = s.listMembers(run, cs, place, targets)
	}
	read.err = err
	for _, o := range sets {
		for _, template := range o.claims {
			read.claims[o.Namespace+"/"+template+"-"+o.Name] = true
		}
	}
	return read, err
}

// readAppTable reads, as the caller, the workloads of namespace ("" for every one the caller may see) and their
// ReplicaSets. A kind it may not list, or one with more objects than appObjectCap, is left out.
func (s *Service) readAppTable(ctx context.Context, namespace string) (*appTable, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	r := s.newTableRead()
	targets := appTargets(ctx, namespace)
	kinds, err := s.tableKinds(ctx, cs, r)
	if err != nil {
		return nil, err
	}
	kinds = append(kinds, appMetadata(cs, []string{"apis", "apps", "v1"}, "apps", "ReplicaSet", "replicasets", func(m *metav1.ObjectMeta) {
		o := r.object("apps", "ReplicaSet", m)
		r.mu.Lock()
		defer r.mu.Unlock()
		r.replicaSets = append(r.replicaSets, &o)
	}))
	if err := readAppKinds(ctx, r, kinds, targets, func(kind string) error {
		for _, ns := range targets {
			r.notRead(kind, ns)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return s.indexAppTable(r), nil
}

// readSharedAppTable is the table of the bundles, cut by the reviews of v and no other; after has them begun from now.
func (s *Service) readSharedAppTable(ctx context.Context, asked *appView, after bool) (*appTable, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	r := s.newTableRead()
	kinds, err := s.tableKinds(ctx, cs, r)
	if err != nil {
		return nil, err
	}
	v := &appView{s: s, cb: asked.cb, r: r, targets: asked.targets, kinds: kinds, spec: asked.spec, refresh: after, table: true,
		whole: asked.whole, may: asked.may, asked: asked.asked, answers: asked.answers, own: map[string]bool{},
		waited: map[*appBundle]bool{}, dropped: map[string]bool{}}
	if err := v.load(ctx); err != nil {
		return nil, err
	}
	for _, t := range v.targets {
		if !v.may["ReplicaSet"][t] {
			r.notRead("ReplicaSet", t)
		}
	}
	// the cut and the deciding of applications are in one place of the views; it is let go while ReplicaSets are read
	var give func()
	for {
		if give, err = v.takeView(ctx); err != nil {
			return nil, err
		}
		v.cut()
		in := v.tableSetNamespaces()
		if len(in) == 0 || v.setsRead {
			break
		}
		v.uncut()
		v.done()
		give()
		if err := v.gatherSets(ctx, cs, in, func(ns string) bool { return v.allowed("ReplicaSet", ns) }, v.targets); err != nil {
			return nil, err
		}
	}
	defer func() {
		v.done()
		give()
	}()
	v.putSets(nil)
	t := s.indexAppTable(r)
	// only what reading by name and claims asks: the view itself holds the bundles and the cut
	t.by = &appView{s: v.s, cb: v.cb, targets: v.targets, may: v.may, own: v.own}
	return t, nil
}

// tableSetNamespaces is where ReplicaSets are read, as for the list: where a pod's ReplicaSet has no Deployment held.
// Without the informers' rows it is everywhere the table is.
func (v *appView) tableSetNamespaces() []string {
	if !v.watched() {
		return slices.DeleteFunc(slices.Clone(v.targets), func(t string) bool { return !v.may["ReplicaSet"][t] })
	}
	held := map[gitops.Owner]bool{}
	for _, o := range v.r.objects {
		held[appObjectKey(*o)] = true
	}
	in := map[string]bool{}
	for _, b := range v.bundles {
		for _, p := range b.pods {
			if !v.allowed("Pod", p.namespace) || !v.allowed("ReplicaSet", p.namespace) {
				continue
			}
			k := appPodKeyOf(p, v.r.labels)
			if k.group == "apps" && k.kind == "ReplicaSet" &&
				!(k.deployment != "" && held[gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: k.namespace, Name: k.deployment}]) {
				in[k.namespace] = true
			}
		}
	}
	out := slices.Sorted(maps.Keys(in))
	// past a few namespaces one list of the cluster is less
	if len(out) > replicaSetNamespaces && v.targets[0] == "" {
		return []string{""}
	}
	return out
}
