package k8s

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"reflect"
	"sync"
	"sync/atomic"
	"time"

	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A person's grant in a cluster is RBAC objects the cluster keeps. With features.sharedWatch.listReads on, each
// k8s-service pod watches a cluster's RoleBindings, ClusterRoleBindings, Roles and ClusterRoles as kubeast:cache, so
// that an answer it remembered about a person's access (accessAnswers) is dropped the moment the cluster's RBAC changes,
// not when it ends: a binding drops the answers of the people and groups it names, a change of a role's rules every
// answer of the cluster. What the watch does not see — a grant made by an authorization webhook or the Node authorizer —
// stays as long as the answer is kept (up to a minute). The watch starts with the first use of the shared reads on the
// cluster (SharedListAccess, a hub's join), and stops with the cluster's bundle or when nobody uses it for
// overviewIdleTimeout, as the overview informers do.

const (
	// grantChangeCoalesce is how often a change of roles drops the whole cluster's answers: the first at once, those
	// that follow within it as one drop at its end.
	grantChangeCoalesce = time.Second
	// grantSyncWait is how long a first rows' turn waits for the watch to come into step.
	grantSyncWait = 2 * time.Second
	// rulesMark holds a role's rules' hash in the object the informer keeps in their place.
	rulesMark = "kubeast.io/rules-sha"
	// systemAuthenticated is the group the API server puts every signed-in name in.
	systemAuthenticated = "system:authenticated"
)

// GrantChange is told, when the RBAC of cluster changed, whose answers were dropped: the user names and group names a
// binding names, or all of the cluster's.
type GrantChange = func(cluster string, users, groups map[string]bool, all bool)

// EnableGrantWatch turns the RBAC watch on for the clusters this process answers shared reads about (the chart's
// features.sharedWatch.listReads). Off, nothing watches RBAC and every answer lasts as it did.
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

// grantGen is the count of the cluster's RBAC changes that every first rows' turn begun before must not send after.
func (s *Service) grantGen(cluster string) *atomic.Uint64 {
	if v, ok := s.grantGens.Load(cluster); ok {
		return v.(*atomic.Uint64)
	}
	v, _ := s.grantGens.LoadOrStore(cluster, new(atomic.Uint64))
	return v.(*atomic.Uint64)
}

// GrantsGeneration is the grant generation of the cluster in ctx (ws.FirstRows).
func (s *Service) GrantsGeneration(ctx context.Context) uint64 {
	if id, ok := cluster.FromContext(ctx); ok && id != "" {
		return s.grantGen(string(id)).Load()
	}
	return s.grantGen(clusterKey(ctx, s.bundleForCtx(ctx))).Load()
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
		if b.grants == g {
			b.grants = nil
		}
		if forbidden {
			b.grantsFailedAt = time.Now()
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
		b.grants = nil
	}
}

// grantWatch is one cluster's watch of the RBAC objects.
type grantWatch struct {
	s       *Service
	cluster string
	gen     *atomic.Uint64
	stop    chan struct{}
	synced  chan struct{}
	stopped sync.Once
	lastUse atomic.Int64 // unix nanoseconds

	mu       sync.Mutex
	lastDrop time.Time
	pending  bool
	timer    *time.Timer
}

// slimRBAC is the informers' transform: a binding keeps its subjects and a role the hash of its rules, and nothing else
// of what the cluster wrote, so what the watch holds is a fraction of the objects.
func slimRBAC(obj interface{}) (interface{}, error) {
	meta := func(o metav1.Object) metav1.ObjectMeta {
		return metav1.ObjectMeta{Name: o.GetName(), Namespace: o.GetNamespace(), ResourceVersion: o.GetResourceVersion()}
	}
	switch o := obj.(type) {
	case *rbacv1.RoleBinding:
		return &rbacv1.RoleBinding{ObjectMeta: meta(o), Subjects: o.Subjects}, nil
	case *rbacv1.ClusterRoleBinding:
		return &rbacv1.ClusterRoleBinding{ObjectMeta: meta(o), Subjects: o.Subjects}, nil
	case *rbacv1.Role:
		m := meta(o)
		m.Annotations = map[string]string{rulesMark: rulesHash(o.Rules, nil)}
		return &rbacv1.Role{ObjectMeta: m}, nil
	case *rbacv1.ClusterRole:
		m := meta(o)
		m.Annotations = map[string]string{rulesMark: rulesHash(o.Rules, o.AggregationRule)}
		return &rbacv1.ClusterRole{ObjectMeta: m}, nil
	}
	return obj, nil
}

func rulesHash(rules []rbacv1.PolicyRule, agg *rbacv1.AggregationRule) string {
	b, err := json.Marshal(struct {
		Rules []rbacv1.PolicyRule
		Agg   *rbacv1.AggregationRule
	}{rules, agg})
	if err != nil { // plain strings and lists of them
		return "unreadable"
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:16])
}

// newGrantWatch starts the four informers on client. onStop is called once when the watch stops on its own: idle, or
// forbidden=true when kubeast:cache may not read RBAC. It is not called for stopNow.
func newGrantWatch(s *Service, cluster string, client kubernetes.Interface, idle time.Duration, onStop func(g *grantWatch, forbidden bool)) *grantWatch {
	g := &grantWatch{s: s, cluster: cluster, gen: s.grantGen(cluster), stop: make(chan struct{}), synced: make(chan struct{})}
	g.touch()
	f := informers.NewSharedInformerFactoryWithOptions(client, 0, informers.WithTransform(slimRBAC))
	rbac := f.Rbac().V1()
	rbs, crbs, roles, croles := rbac.RoleBindings().Informer(), rbac.ClusterRoleBindings().Informer(), rbac.Roles().Informer(), rbac.ClusterRoles().Informer()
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
		DeleteFunc: func(obj interface{}) { g.bindingChanged(obj, nil) },
	}
	roleEvents := cache.ResourceEventHandlerFuncs{
		UpdateFunc: func(oldObj, newObj interface{}) {
			if rulesOf(oldObj) != rulesOf(newObj) {
				g.rulesChanged()
			}
		},
		DeleteFunc: func(interface{}) { g.rulesChanged() },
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
				slog.Warn("grant watch: kubeast:cache may not list and watch RBAC, first rows go to the person", "cluster", cluster)
				g.stopNow()
				if onStop != nil {
					go onStop(g, true)
				}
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
		// what was answered before the watch was in step was not covered by it
		g.dropCluster(droppedSync, false)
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

func rulesOf(obj interface{}) string {
	if m, ok := obj.(metav1.Object); ok {
		return m.GetAnnotations()[rulesMark]
	}
	return ""
}

// subjectsOf is the binding's subjects and the namespace a ServiceAccount of none belongs to.
func subjectsOf(obj interface{}) ([]rbacv1.Subject, string) {
	if tomb, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		obj = tomb.Obj
	}
	switch o := obj.(type) {
	case *rbacv1.RoleBinding:
		return o.Subjects, o.Namespace
	case *rbacv1.ClusterRoleBinding:
		return o.Subjects, ""
	}
	return nil, ""
}

// bindingChanged drops the answers of the people and groups a binding named, before or after (old or new is nil for one
// made or deleted), and tells those who follow. A binding whose subjects did not change drops nothing.
func (g *grantWatch) bindingChanged(oldObj, newObj interface{}) {
	if g.isStopped() {
		return
	}
	oldSubjects, oldNS := subjectsOf(oldObj)
	newSubjects, newNS := subjectsOf(newObj)
	if oldObj != nil && newObj != nil && reflect.DeepEqual(oldSubjects, newSubjects) {
		return
	}
	users, groups := map[string]bool{}, map[string]bool{}
	name := func(subjects []rbacv1.Subject, bindingNS string) {
		for _, sub := range subjects {
			switch sub.Kind {
			case rbacv1.UserKind:
				users[sub.Name] = true
			case rbacv1.GroupKind:
				groups[sub.Name] = true
			case rbacv1.ServiceAccountKind:
				ns := sub.Namespace
				if ns == "" {
					ns = bindingNS
				}
				users["system:serviceaccount:"+ns+":"+sub.Name] = true
			}
		}
	}
	name(oldSubjects, oldNS)
	name(newSubjects, newNS)
	if groups[systemAuthenticated] {
		// everyone is named: as a role's change
		g.rulesChanged()
		return
	}
	if len(users) == 0 && len(groups) == 0 {
		return
	}
	n := g.s.accessAnswers.forgetWho(g.cluster, users, groups)
	accessAnswersDropped.WithLabelValues(droppedBinding).Add(float64(n))
	// a first rows' turn begun before sends nothing, whoever's lists the hubs could stop at once
	g.gen.Add(1)
	g.s.notifyGrants(g.cluster, users, groups, false)
}

// rulesChanged is a role's rules changing, or a role going: every answer of the cluster is dropped, the first change at
// once and those within grantChangeCoalesce of the last drop as one drop at its end. The generation moves with each
// change, so a turn begun before it sends nothing whether or not the drop has come.
func (g *grantWatch) rulesChanged() {
	if g.isStopped() {
		return
	}
	g.gen.Add(1)
	g.dropClusterPaced()
}

// dropClusterPaced is the one place the whole-cluster drop of a role change is paced (once per grantChangeCoalesce);
// a further limit on how often a cluster is dropped goes here.
func (g *grantWatch) dropClusterPaced() {
	g.mu.Lock()
	if g.pending {
		g.mu.Unlock()
		return
	}
	since := time.Since(g.lastDrop)
	if since >= grantChangeCoalesce {
		g.lastDrop = time.Now()
		g.mu.Unlock()
		g.dropCluster(droppedRole, true)
		return
	}
	g.pending = true
	g.timer = time.AfterFunc(grantChangeCoalesce-since, func() {
		g.mu.Lock()
		g.pending = false
		g.lastDrop = time.Now()
		g.mu.Unlock()
		if g.isStopped() {
			return
		}
		g.gen.Add(1)
		g.dropCluster(droppedRole, true)
	})
	g.mu.Unlock()
}

// dropCluster drops every answer of the cluster, moves the generation and, with tell, tells those who follow.
func (g *grantWatch) dropCluster(reason string, tell bool) {
	n := g.s.accessAnswers.forgetCluster(g.cluster)
	accessAnswersDropped.WithLabelValues(reason).Add(float64(n))
	g.gen.Add(1)
	if tell {
		g.s.notifyGrants(g.cluster, nil, nil, true)
	}
}
