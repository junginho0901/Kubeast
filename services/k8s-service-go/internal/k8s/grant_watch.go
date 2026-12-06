package k8s

import (
	"context"
	"log/slog"
	"reflect"
	"sync"
	"sync/atomic"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/informers"
	rbacinformers "k8s.io/client-go/informers/rbac/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"
)

// A person's grant in a cluster is RBAC objects the cluster keeps. Where auth.impersonation is on, each k8s-service pod
// watches a cluster's RoleBindings, ClusterRoleBindings, Roles and ClusterRoles as kubeast:cache, so that an answer it
// remembered about a person's access (accessAnswers) is dropped when the cluster's RBAC changes, not when it ends. The
// drop is as narrow as the change: a binding that no longer names a person drops that person's allows that the binding's
// role covers (all of theirs when the role is not found); a role that lost rules drops the allows those rules covered, of
// the people its bindings name; a binding or role that only gives drops the refusals of the people it names, so a grant
// given back is seen at once. What the watch does not see, a grant made by an authorization webhook or the Node
// authorizer, stays as long as the answer is kept (up to a minute). The watch starts with the first check that keeps an
// answer on the cluster (mayDo, askAsGroups, strictAnswer), and stops with the cluster's bundle or when nobody uses it
// for overviewIdleTimeout, as the overview informers do. While it is not in step, or when kubeast:cache may not read
// RBAC, the answers end by their time, as they did before it.

const (
	// grantChangeCoalesce is how often the changes of roles are acted on: the first at once, those that follow within it
	// together at its end.
	grantChangeCoalesce = time.Second
	// grantSyncWait is how long a first rows' turn waits for the watch to come into step.
	grantSyncWait = 2 * time.Second
	// systemAuthenticated is the group the API server puts every signed-in name in.
	systemAuthenticated = "system:authenticated"
	// roleRefIndex is the bindings' index by the role they name (byRoleRef).
	roleRefIndex = "kubeast.io/roleRef"
)

// GrantChange is told, when the RBAC of cluster changed what people may do, the user names and group names whose
// answers were dropped, or all of the cluster's people.
type GrantChange = func(cluster string, users, groups map[string]bool, all bool)

// EnableGrantWatch turns the RBAC watch on for the clusters this process keeps access answers about (main does where
// auth.impersonation is on). Off, nothing watches RBAC and every answer lasts as it did.
func (s *Service) EnableGrantWatch() { s.grantWatchOn.Store(true) }

// OnGrantsChanged has fn told each drop of answers by the RBAC watch.
func (s *Service) OnGrantsChanged(fn GrantChange) {
	s.grantMu.Lock()
	defer s.grantMu.Unlock()
	s.grantSubs = append(s.grantSubs, fn)
}

func (s *Service) notifyGrants(cluster string, users, groups map[string]bool, all bool) {
	s.grantMu.Lock()
	subs := append([]GrantChange(nil), s.grantSubs...)
	s.grantMu.Unlock()
	for _, fn := range subs {
		fn(cluster, users, groups, all)
	}
}

// GrantsGeneration is the count of drops by the RBAC watch now (ws.FirstRows): what a first rows' turn takes before it
// asks for access, and asks GrantChangedSince about before it sends.
func (s *Service) GrantsGeneration(context.Context) uint64 {
	return s.accessAnswers.currentEpoch()
}

// GrantChangedSince says whether the RBAC watch took away something of the person in ctx, on ctx's cluster, after the
// generation since: a drop of allows that named them, or one of a role change that was heard and not yet acted on (the
// changes of roles within a second of each other wait for the end of it). A turn that began before sends nothing then.
func (s *Service) GrantChangedSince(ctx context.Context, since uint64) bool {
	b := s.bundleForCtx(ctx)
	who := s.whoOf(ctx, b, authorizationv1.ResourceAttributes{})
	if s.accessAnswers.changedSince(who, since) {
		return true
	}
	return s.rolesUnapplied(b)
}

// rolesUnapplied says whether b's cluster has a change of roles that may take something away, heard and not yet acted on.
func (s *Service) rolesUnapplied(b *clientBundle) bool {
	if b == nil {
		return false
	}
	b.grantMu.Lock()
	g := b.grants
	b.grantMu.Unlock()
	return g != nil && g.unapplied.Load() > 0
}

// grantWatchFor is the running RBAC watch of b's cluster, started when there is none (not before EnableGrantWatch,
// without a kubeast:cache client, on a closed bundle, or within overviewRetryAfter of a refusal), else nil.
func (s *Service) grantWatchFor(ctx context.Context, b *clientBundle) *grantWatch {
	if b == nil || !s.grantWatchOn.Load() {
		return nil
	}
	b.grantMu.Lock()
	defer b.grantMu.Unlock()
	if b.grantsClosed || b.cacheClient == nil {
		return nil
	}
	if g := b.grants; g != nil && !g.isStopped() {
		g.touch()
		return g
	}
	if !b.grantsFailedAt.IsZero() && time.Since(b.grantsFailedAt) < overviewRetryAfter {
		return nil
	}
	cluster := clusterKey(ctx, b)
	slog.Info("grant watch: starting", "cluster", cluster)
	b.grants = newGrantWatch(s, cluster, b.cacheClient, overviewIdleTimeout, func(g *grantWatch, forbidden bool) {
		b.grantMu.Lock()
		defer b.grantMu.Unlock()
		current := b.grants == g
		if current {
			b.grants = nil
		}
		if forbidden {
			b.grantsFailedAt = time.Now()
		} else if current {
			// a newer watch of the cluster that started meanwhile keeps its series
			grantWatchUp.DeleteLabelValues(g.cluster)
		}
	})
	return b.grants
}

// stopGrants ends the bundle's RBAC watch and keeps another from starting (Close).
func (b *clientBundle) stopGrants() {
	b.grantMu.Lock()
	defer b.grantMu.Unlock()
	b.grantsClosed = true
	if b.grants != nil {
		b.grants.stopNow()
		grantWatchUp.DeleteLabelValues(b.grants.cluster)
		b.grants = nil
	}
}

// grantWatch is one cluster's watch of the RBAC objects.
type grantWatch struct {
	s       *Service
	cluster string
	stop    chan struct{}
	synced  chan struct{}
	stopped sync.Once
	lastUse atomic.Int64 // unix nanoseconds

	// what the informers hold, for the roles a binding names and the bindings a role is named by
	rbs, crbs, roles, croles cache.Indexer

	// intern shares the lists of words inside the rules of the roles held
	intern *grantIntern

	// unapplied counts the changes of roles that may take a right away and were heard but not yet acted on
	unapplied atomic.Int64

	mu       sync.Mutex
	lastDrop time.Time
	pending  bool
	pendN    int64                          // the unapplied changes the pending window holds
	pend     map[string][]rbacv1.PolicyRule // roles changed within the window: their rules before it
	timer    *time.Timer
}

// roleRefKey names the role a binding in ns names: a Role of the binding's namespace, or a ClusterRole.
func roleRefKey(ns string, ref rbacv1.RoleRef) string {
	if ref.Kind == "Role" {
		return "Role/" + ns + "/" + ref.Name
	}
	return "ClusterRole/" + ref.Name
}

// bindingRoleRefKeys is the informers' index by the role a binding names.
func bindingRoleRefKeys(obj interface{}) ([]string, error) {
	switch o := obj.(type) {
	case *grantBinding:
		if len(o.subjects) == 0 {
			return nil, nil
		}
		return []string{o.roleKey}, nil
	case *rbacv1.RoleBinding:
		return []string{roleRefKey(o.Namespace, o.RoleRef)}, nil
	case *rbacv1.ClusterRoleBinding:
		return []string{roleRefKey("", o.RoleRef)}, nil
	}
	return nil, nil
}

func unwrapTombstone(obj interface{}) interface{} {
	if tomb, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		return tomb.Obj
	}
	return obj
}

// newGrantWatch starts the four informers on client. onStop is called once when the watch stops on its own: idle, or
// forbidden=true when kubeast:cache may not read RBAC. It is not called for stopNow.
func newGrantWatch(s *Service, cluster string, client kubernetes.Interface, idle time.Duration, onStop func(g *grantWatch, forbidden bool)) *grantWatch {
	g := &grantWatch{s: s, cluster: cluster, stop: make(chan struct{}), synced: make(chan struct{}), pend: map[string][]rbacv1.PolicyRule{}, intern: newGrantIntern()}
	g.touch()
	grantWatchUp.WithLabelValues(cluster).Set(0)
	f := informers.NewSharedInformerFactoryWithOptions(client, 0, informers.WithTransform(g.slim))
	// the factory's own informers would index by namespace, which nothing here reads: the four are made here with only
	// the index of the bindings by the role they name
	byRole := cache.Indexers{roleRefIndex: bindingRoleRefKeys}
	rbs := f.InformerFor(&rbacv1.RoleBinding{}, func(c kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
		return rbacinformers.NewFilteredRoleBindingInformer(c, metav1.NamespaceAll, resync, byRole, nil)
	})
	crbs := f.InformerFor(&rbacv1.ClusterRoleBinding{}, func(c kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
		return rbacinformers.NewFilteredClusterRoleBindingInformer(c, resync, byRole, nil)
	})
	roles := f.InformerFor(&rbacv1.Role{}, func(c kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
		return rbacinformers.NewFilteredRoleInformer(c, metav1.NamespaceAll, resync, cache.Indexers{}, nil)
	})
	croles := f.InformerFor(&rbacv1.ClusterRole{}, func(c kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
		return rbacinformers.NewFilteredClusterRoleInformer(c, resync, cache.Indexers{}, nil)
	})
	g.rbs, g.crbs, g.roles, g.croles = rbs.GetIndexer(), crbs.GetIndexer(), roles.GetIndexer(), croles.GetIndexer()
	var regs []cache.ResourceEventHandlerRegistration
	add := func(inf cache.SharedIndexInformer, h cache.ResourceEventHandler) {
		if reg, err := inf.AddEventHandler(h); err == nil {
			regs = append(regs, reg)
		}
	}
	bindings := cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: func(obj interface{}, initial bool) {
			if !initial {
				g.bindingChanged(nil, obj)
			}
		},
		UpdateFunc: func(oldObj, newObj interface{}) { g.bindingChanged(oldObj, newObj) },
		DeleteFunc: func(obj interface{}) { g.bindingChanged(unwrapTombstone(obj), nil) },
	}
	roleEvents := cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: func(obj interface{}, initial bool) {
			if !initial {
				g.roleEvent(nil, obj)
			}
		},
		UpdateFunc: func(oldObj, newObj interface{}) { g.roleEvent(oldObj, newObj) },
		DeleteFunc: func(obj interface{}) { g.roleEvent(unwrapTombstone(obj), nil) },
	}
	add(rbs, bindings)
	add(crbs, bindings)
	add(roles, roleEvents)
	add(croles, roleEvents)

	var forbiddenOnce sync.Once
	for _, inf := range []cache.SharedIndexInformer{rbs, crbs, roles, croles} {
		_ = inf.SetWatchErrorHandlerWithContext(func(ctx context.Context, r *cache.Reflector, err error) {
			if !apierrors.IsForbidden(err) {
				cache.DefaultWatchErrorHandler(ctx, r, err)
				return
			}
			forbiddenOnce.Do(func() {
				slog.Warn("grant watch: kubeast:cache may not list and watch RBAC, answers about access end by their time", "cluster", cluster)
				grantWatchUp.WithLabelValues(cluster).Set(0)
				// the refusal is noted before the watch stops, so a check that comes between does not start another
				if onStop != nil {
					onStop(g, true)
				}
				g.stopNow()
			})
		})
	}
	f.Start(g.stop)
	go func() {
		for _, ok := range f.WaitForCacheSync(g.stop) {
			if !ok {
				return
			}
		}
		hasSynced := make([]cache.InformerSynced, 0, len(regs))
		for _, reg := range regs {
			hasSynced = append(hasSynced, reg.HasSynced)
		}
		if !cache.WaitForCacheSync(g.stop, hasSynced...) {
			return
		}
		// what was asked before the watch was in step was not covered by it
		n := s.accessAnswers.forgetBefore(cluster, time.Now())
		accessAnswersDropped.WithLabelValues(droppedSync).Add(float64(n))
		grantWatchUp.WithLabelValues(cluster).Set(1)
		close(g.synced)
	}()

	period := idle / 4
	if period > time.Minute {
		period = time.Minute
	}
	if period <= 0 {
		period = time.Millisecond
	}
	go func() {
		t := time.NewTicker(period)
		defer t.Stop()
		for {
			select {
			case <-g.stop:
				return
			case <-t.C:
				if time.Since(g.lastUsed()) < idle {
					continue
				}
				slog.Info("grant watch: idle, stopping", "cluster", cluster)
				g.stopNow()
				if onStop != nil {
					onStop(g, false)
				}
				return
			}
		}
	}()
	return g
}

func (g *grantWatch) touch()              { g.lastUse.Store(time.Now().UnixNano()) }
func (g *grantWatch) lastUsed() time.Time { return time.Unix(0, g.lastUse.Load()) }

// stopNow stops the watch; safe to call more than once.
func (g *grantWatch) stopNow() {
	g.stopped.Do(func() {
		close(g.stop)
		g.mu.Lock()
		if g.timer != nil {
			g.timer.Stop()
		}
		g.mu.Unlock()
	})
}

func (g *grantWatch) isStopped() bool {
	select {
	case <-g.stop:
		return true
	default:
		return false
	}
}

func (g *grantWatch) isSynced() bool {
	select {
	case <-g.synced:
		return !g.isStopped()
	default:
		return false
	}
}

// waitSynced says whether the watch is in step, waiting up to d.
func (g *grantWatch) waitSynced(ctx context.Context, d time.Duration) bool {
	g.touch()
	if g.isSynced() {
		return true
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-g.synced:
		return !g.isStopped()
	case <-g.stop:
		return false
	case <-t.C:
		return false
	case <-ctx.Done():
		return false
	}
}

// bindingOf is a binding's subjects, the namespace it is in ("" for a ClusterRoleBinding) and the key of the role it
// names (roleRefKey's).
func bindingOf(obj interface{}) ([]rbacv1.Subject, string, string) {
	switch o := obj.(type) {
	case *grantBinding:
		if o.cluster {
			return o.subjects, "", o.roleKey
		}
		return o.subjects, o.namespace, o.roleKey
	case *rbacv1.RoleBinding:
		return o.Subjects, o.Namespace, roleRefKey(o.Namespace, o.RoleRef)
	case *rbacv1.ClusterRoleBinding:
		return o.Subjects, "", roleRefKey("", o.RoleRef)
	}
	return nil, "", ""
}

// roleOf is a role's key (roleRefKey's) and rules.
func roleOf(obj interface{}) (string, []rbacv1.PolicyRule, bool) {
	switch o := obj.(type) {
	case *grantRole:
		if o.cluster {
			return "ClusterRole/" + o.name, o.rules, true
		}
		return "Role/" + o.namespace + "/" + o.name, o.rules, true
	case *rbacv1.Role:
		return "Role/" + o.Namespace + "/" + o.Name, o.Rules, true
	case *rbacv1.ClusterRole:
		return "ClusterRole/" + o.Name, o.Rules, true
	}
	return "", nil, false
}

// subjectsMinus is the subjects of a that b does not have.
func subjectsMinus(a, b []rbacv1.Subject) []rbacv1.Subject {
	var out []rbacv1.Subject
	for _, s := range a {
		found := false
		for _, t := range b {
			if s == t {
				found = true
				break
			}
		}
		if !found {
			out = append(out, s)
		}
	}
	return out
}

func rulesIn(store cache.Indexer, key string) ([]rbacv1.PolicyRule, bool) {
	obj, ok, err := store.GetByKey(key)
	if err != nil || !ok {
		return nil, false
	}
	_, rules, ok := roleOf(obj)
	return rules, ok
}

// scopesOfRole are the people the bindings that name the role (a roleRefKey) name, by the bindings' namespaces.
func (g *grantWatch) scopesOfRole(key string) grantScopes {
	scopes := grantScopes{}
	for _, store := range []cache.Indexer{g.rbs, g.crbs} {
		objs, err := store.ByIndex(roleRefIndex, key)
		if err != nil {
			continue
		}
		for _, obj := range objs {
			subjects, ns, _ := bindingOf(obj)
			set := scopes.of(ns)
			for _, sub := range subjects {
				set.add(sub, ns)
			}
		}
	}
	return scopes
}

// subjectsOfList names the people the subjects are, in bindingNS.
func subjectsOfList(subjects []rbacv1.Subject, bindingNS string) *subjectSet {
	set := newSubjectSet()
	for _, sub := range subjects {
		set.add(sub, bindingNS)
	}
	return set
}

// bindingChanged acts on a binding made, changed or deleted (old or new is nil for one made or deleted): the people it
// no longer names lose every allow they had in its scope, the people it now names lose their refusals. A binding whose subjects
// did not change, or that names no one a person can be, does nothing.
func (g *grantWatch) bindingChanged(oldObj, newObj interface{}) {
	if g.isStopped() {
		return
	}
	oldSubjects, oldNS, _ := bindingOf(oldObj)
	newSubjects, newNS, _ := bindingOf(newObj)
	if oldObj != nil && newObj != nil && reflect.DeepEqual(oldSubjects, newSubjects) {
		return
	}
	if removed := subjectsOfList(subjectsMinus(oldSubjects, newSubjects), oldNS); !removed.empty() {
		// a turn that sends while this is being acted on sends nothing (GrantChangedSince)
		g.unapplied.Add(1)
		defer g.unapplied.Add(-1)
		// every allow of theirs in that scope, whatever the role holds now: a change that took a rule from the role and
		// the binding from the person in one go (a Helm upgrade) is heard by the two informers in either order, and the
		// role's rules as they are now no longer say what the person had
		scopes := grantScopes{oldNS: removed}
		n := g.s.accessAnswers.forgetAllowsMatching(g.cluster, scopes, nil, true)
		g.counted(droppedBinding, n)
		g.s.notifyGrants(g.cluster, removed.users, removed.groups, removed.everyone)
	}
	if added := subjectsOfList(subjectsMinus(newSubjects, oldSubjects), newNS); !added.empty() {
		n := g.s.accessAnswers.forgetRefusals(g.cluster, grantScopes{newNS: added})
		g.counted(droppedBinding, n)
	}
}

// roleEvent acts on a role made, changed or deleted.
func (g *grantWatch) roleEvent(oldObj, newObj interface{}) {
	if g.isStopped() {
		return
	}
	key, oldRules, oldOK := roleOf(oldObj)
	newKey, newRules, newOK := roleOf(newObj)
	if !oldOK && !newOK {
		return
	}
	if !oldOK {
		key = newKey
	}
	if oldOK && newOK && reflect.DeepEqual(oldRules, newRules) {
		return
	}
	counted := len(removedRules(oldRules, newRules)) > 0
	if counted {
		// heard and not yet acted on: a first rows turn sends nothing, and begins none, until it is (rolesUnapplied)
		g.unapplied.Add(1)
	}
	g.paceRoleDrops(key, oldRules, counted)
}

// paceRoleDrops is the one place the drops of role changes are paced: the first at once, those within
// grantChangeCoalesce of it together at its end, each role acted on once against the rules it had before the window.
func (g *grantWatch) paceRoleDrops(key string, oldRules []rbacv1.PolicyRule, counted bool) {
	g.mu.Lock()
	if g.pending {
		if _, seen := g.pend[key]; !seen {
			g.pend[key] = oldRules
		}
		if counted {
			g.pendN++
		}
		g.mu.Unlock()
		return
	}
	since := time.Since(g.lastDrop)
	if since >= grantChangeCoalesce {
		g.lastDrop = time.Now()
		g.mu.Unlock()
		g.applyRoleChange(key, oldRules)
		if counted {
			g.unapplied.Add(-1)
		}
		return
	}
	g.pending = true
	g.pend[key] = oldRules
	g.pendN = 0
	if counted {
		g.pendN = 1
	}
	g.timer = time.AfterFunc(grantChangeCoalesce-since, g.flushRoleDrops)
	g.mu.Unlock()
}

func (g *grantWatch) flushRoleDrops() {
	g.mu.Lock()
	pend, n := g.pend, g.pendN
	g.pend = map[string][]rbacv1.PolicyRule{}
	g.pending, g.pendN = false, 0
	g.lastDrop = time.Now()
	g.mu.Unlock()
	if !g.isStopped() {
		for key, oldRules := range pend {
			g.applyRoleChange(key, oldRules)
		}
	}
	g.unapplied.Add(-n)
}

// applyRoleChange drops, for the people the role's bindings name, the allows the rules it lost cover and their refusals.
// A role that only gained rules drops the refusals alone.
func (g *grantWatch) applyRoleChange(key string, oldRules []rbacv1.PolicyRule) {
	scopes := g.scopesOfRole(key)
	if scopes.empty() {
		return
	}
	n := g.s.accessAnswers.forgetRefusals(g.cluster, scopes)
	g.counted(droppedRole, n)
	newRules, _ := g.rulesOfKey(key)
	removed := removedRules(oldRules, newRules)
	if len(removed) == 0 {
		return
	}
	n = g.s.accessAnswers.forgetAllowsMatching(g.cluster, scopes, removed, false)
	g.counted(droppedRole, n)
	all := scopes.all()
	g.s.notifyGrants(g.cluster, all.users, all.groups, all.everyone)
}

func (g *grantWatch) rulesOfKey(key string) ([]rbacv1.PolicyRule, bool) {
	switch {
	case len(key) > len("Role/") && key[:len("Role/")] == "Role/":
		return rulesIn(g.roles, key[len("Role/"):])
	case len(key) > len("ClusterRole/"):
		return rulesIn(g.croles, key[len("ClusterRole/"):])
	}
	return nil, false
}

// counted counts n answers dropped for reason, and one broad change when n is past broadDropAnswers.
func (g *grantWatch) counted(reason string, n int) {
	if n == 0 {
		return
	}
	accessAnswersDropped.WithLabelValues(reason).Add(float64(n))
	if n > broadDropAnswers {
		accessAnswersDropped.WithLabelValues(droppedBroad).Inc()
		slog.Warn("grant watch: one change of RBAC dropped many access answers", "cluster", g.cluster, "reason", reason, "dropped", n)
	}
}
