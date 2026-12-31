// app_view.go cuts a bundle (app_shared.go) to what one caller may list, before any application or status is decided
// from it: the caller's own reviews, asked again after the last read. What kubeast:cache may not list is read as the
// caller, for that answer alone.

package k8s

import (
	"context"
	"errors"
	"fmt"
	"slices"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

var errAppAccessChanged = errors.New("your permissions changed while the applications were read; try again")

// appKindQuestions is what a kind is asked about.
var appKindQuestions = map[string]listQuestion{
	"Deployment":            {group: "apps", resource: "deployments"},
	"StatefulSet":           {group: "apps", resource: "statefulsets"},
	"DaemonSet":             {group: "apps", resource: "daemonsets"},
	"Rollout":               {group: "argoproj.io", resource: "rollouts"},
	"ReplicaSet":            {group: "apps", resource: "replicasets"},
	"CronJob":               {group: "batch", resource: "cronjobs"},
	"Job":                   {group: "batch", resource: "jobs"},
	"Service":               {resource: "services"},
	"Ingress":               {group: "networking.k8s.io", resource: "ingresses"},
	"PersistentVolumeClaim": {resource: "persistentvolumeclaims"},
	"Pod":                   {resource: "pods"},
}

// appView is one caller's cut of the bundles.
type appView struct {
	s               *Service
	cb              *clientBundle
	r               *appRead
	targets         []string
	kinds           []appKind // served, read as the caller
	spec            appSpec
	refresh, synced bool
	// a table is read: ReplicaSets are reviewed with the rest, and a kind past the cap is Not read, not an error
	table bool

	whole   map[string]bool            // the kinds the caller may list across the cluster
	may     map[string]map[string]bool // kind → target
	asked   []listQuestion
	answers []bool
	own     map[string]bool // kinds read as the caller
	bundles []*appBundle
	// the bundles this request started or waited for: only their outcome is the request's
	waited map[*appBundle]bool
	added  string // the namespace a screen's read added for its key

	dropped                              map[string]bool // kinds past the cap, left out of a table
	objectsBase, setsBase, workloadsBase int             // what was held before the cut
	found                                []appSetsCut    // the bundles' ReplicaSets, not yet put into r
	setsRead                             bool
	cutObjects, cutWorkloads             int  // what takeView counted
	detail                               bool // of one application's screen
	made                                 *appMade
}

func (s *Service) newAppView(ctx context.Context, cb *clientBundle, r *appRead, targets []string, kinds []appKind, refresh bool) *appView {
	v := &appView{s: s, cb: cb, r: r, targets: targets, kinds: kinds, refresh: refresh,
		whole: map[string]bool{}, may: map[string]map[string]bool{}, own: map[string]bool{},
		waited: map[*appBundle]bool{}, dropped: map[string]bool{},
		spec: appSpec{labels: r.labels, track: r.track}}
	if match, err := s.resolveResourceMatch(ctx, "rollouts.argoproj.io"); err == nil {
		v.spec.rollout = &match.gvr
	}
	return v
}

func (v *appView) place(namespace string) *appPlace { return v.cb.apps.place(v.spec.key(namespace)) }

func (v *appView) mayAll(ctx context.Context, questions []listQuestion) ([]bool, error) {
	answers, err := v.s.mayListAll(ctx, v.cb, questions)
	if err != nil {
		return nil, err
	}
	v.asked, v.answers = append(v.asked, questions...), append(v.answers, answers...)
	return answers, nil
}

// ask reviews kinds in the targets: the whole cluster first where the grant is not limited, then each place refused.
func (v *appView) ask(ctx context.Context, kinds []string) error {
	for _, kind := range kinds {
		v.may[kind] = map[string]bool{}
	}
	each := kinds
	if len(scopeFromCtx(ctx)) == 0 {
		questions := make([]listQuestion, len(kinds))
		for i, kind := range kinds {
			questions[i] = appKindQuestions[kind]
		}
		answers, err := v.mayAll(ctx, questions)
		if err != nil {
			return err
		}
		each = nil
		for i, kind := range kinds {
			v.whole[kind] = answers[i]
			if !answers[i] {
				if v.targets[0] != "" {
					each = append(each, kind)
				}
				continue
			}
			for _, t := range v.targets {
				v.may[kind][t] = true
			}
		}
	}
	var questions []listQuestion
	for _, kind := range each {
		for _, t := range v.targets {
			q := appKindQuestions[kind]
			q.namespace = t
			questions = append(questions, q)
		}
	}
	answers, err := v.mayAll(ctx, questions)
	if err != nil {
		return err
	}
	for i, kind := range each {
		for j, t := range v.targets {
			v.may[kind][t] = answers[i*len(v.targets)+j]
		}
	}
	return nil
}

// allowed says whether the caller may list kind in namespace.
func (v *appView) allowed(kind, namespace string) bool {
	if v.targets[0] == "" {
		namespace = ""
	}
	return v.may[kind][namespace]
}

// anyIn says whether the caller may list kind somewhere a bundle of namespace holds.
func (v *appView) anyIn(kind, namespace string) bool {
	if namespace != "" {
		return v.allowed(kind, namespace)
	}
	return slices.ContainsFunc(v.targets, func(t string) bool { return v.may[kind][t] })
}

// wholeFirst says whether a caller of each, some namespaces, asks the cluster's bundle rather than one for each. Not
// one that is split, nor one older than a fresh bundle of every namespace; and a few namespaces are read by themselves
// where the cluster takes more than a page.
func (v *appView) wholeFirst(each []string) bool {
	whole, paged, split := v.kept("")
	if split {
		return false
	}
	if whole == nil {
		return v.places() > appNamespaceLists || !paged
	}
	return slices.ContainsFunc(each, func(ns string) bool {
		b, _, _ := v.kept(ns)
		return b == nil || !b.started.After(whole.started)
	})
}

// places is how many namespaces were asked for, the one added for an application's key not counted.
func (v *appView) places() int {
	if v.added != "" && slices.Contains(v.targets, v.added) {
		return len(v.targets) - 1
	}
	return len(v.targets)
}

// kept is the fresh bundle of a place, nil without one, and what the place's last read told.
func (v *appView) kept(namespace string) (b *appBundle, paged, split bool) {
	p := v.place(namespace)
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.kept != nil && appNow().Before(p.kept.until) {
		b = p.kept
	}
	return b, p.paged, p.split
}

// read asks the reviews, takes the bundles and points v.r at what the caller may see of them.
func (v *appView) read(ctx context.Context) error {
	if err := v.ask(ctx, v.names()); err != nil {
		return err
	}
	return v.load(ctx)
}

// names is what is reviewed.
func (v *appView) names() []string {
	names := []string{"Pod"}
	if v.table {
		names = append(names, "ReplicaSet")
	}
	for _, k := range v.kinds {
		names = append(names, k.name)
	}
	return names
}

// load is read after the reviews.
func (v *appView) load(ctx context.Context) error {
	names := v.names()
	for _, k := range v.kinds {
		for _, t := range v.targets {
			if !v.may[k.name][t] {
				v.r.notRead(k.name, t)
			}
		}
	}
	ci := v.cb.overviewInformers()
	v.synced = ci != nil && ci.isSynced() && !ci.isStopped()
	var each []string
	for _, t := range v.targets {
		if slices.ContainsFunc(names, func(kind string) bool { return v.may[kind][t] }) {
			each = append(each, t)
		}
	}
	if len(each) == 0 {
		return nil
	}
	places := each
	if v.targets[0] != "" && v.wholeFirst(each) {
		places = []string{""}
	}
	if err := v.fetch(ctx, places, each); err != nil {
		return err
	}
	// a kind read as the caller has said for itself where it was read; the rest, what the reviews allow
	for _, k := range v.kinds {
		for _, t := range v.targets {
			if v.may[k.name][t] && !v.own[k.name] && appDecidesStatus(k.name) {
				v.r.gave(t)
			}
		}
	}
	for _, b := range v.bundles {
		if v.waited[b] {
			carryOutcome(ctx, v.cb.id, b.answered, false)
		}
	}
	return v.judge(ctx)
}

// fetch takes the bundles of places, reading as the caller first what kubeast:cache may not list: those kinds, then
// bundles begun after that.
func (v *appView) fetch(ctx context.Context, places, each []string) error {
	refused := map[string]bool{}
	for {
		for _, ns := range places {
			p := v.place(ns)
			p.mu.Lock()
			for kind := range p.refused {
				refused[kind] = true
			}
			p.mu.Unlock()
		}
		if err := v.readOwn(ctx, refused); err != nil {
			return err
		}
		got, split, err := v.bundlesOf(ctx, places)
		if err != nil {
			return err
		}
		// a probe that found more, or a split read: each namespace instead
		if split {
			places = each
			continue
		}
		again := false
		for _, b := range got {
			for _, k := range v.kinds {
				if b.refused[k.name] && !v.own[k.name] && v.anyIn(k.name, b.namespace) {
					refused[k.name], again = true, true
				}
			}
		}
		if !again {
			v.bundles = got
			return nil
		}
	}
}

// bundlesOf asks for the bundles of places side by side and ends at the first that fails the caller, without waiting
// for the others. split: the cluster's read does not answer them.
func (v *appView) bundlesOf(ctx context.Context, places []string) (got []*appBundle, split bool, err error) {
	type answer struct {
		i      int
		b      *appBundle
		waited bool
		err    error
	}
	ctx2, cancel := context.WithCancel(ctx)
	defer cancel()
	answers := make(chan answer, len(places))
	for i, ns := range places {
		p := v.place(ns)
		var after uint64
		if v.refresh || !v.synced || len(v.own) > 0 {
			p.mu.Lock()
			after = p.seq
			p.mu.Unlock()
		}
		probe := ns == "" && v.targets[0] != "" && v.places() <= appNamespaceLists
		cb, spec, synced := v.cb, v.spec, v.synced
		appApart.Go(func() {
			b, waited, err := v.s.appBundleOf(ctx2, cb, p, ns, spec, after, probe, synced)
			answers <- answer{i, b, waited, err}
		})
	}
	got = make([]*appBundle, len(places))
	for range places {
		a := <-answers
		if a.err != nil {
			return nil, false, a.err
		}
		if places[a.i] == "" && v.targets[0] != "" && (a.b == nil || a.b.split()) {
			return nil, true, nil
		}
		v.waited[a.b] = a.waited
		if err := v.told(ctx, a.b); err != nil {
			return nil, false, err
		}
		got[a.i] = a.b
	}
	return got, false, nil
}

// told is the failure of b the caller is answered with: a cap or a failed kind it may list. A table leaves a kind past
// the cap out instead.
func (v *appView) told(ctx context.Context, b *appBundle) error {
	for _, k := range v.kinds {
		if v.own[k.name] || b.refused[k.name] || !v.anyIn(k.name, b.namespace) {
			continue
		}
		if b.over[k.name] && !v.table {
			return ErrTooManyObjects
		}
		if err := b.failed[k.name]; err != nil {
			return v.failure(ctx, b, k.name, err)
		}
	}
	return nil
}

// ownCtx bounds a table's reads as the person by appTableReadLimit: they hold a place of appOwnShare, and the table's
// longer limit is for the bundles.
func (v *appView) ownCtx(ctx context.Context) (context.Context, context.CancelFunc) {
	if v.table {
		return context.WithTimeout(ctx, appTableReadLimit)
	}
	return ctx, func() {}
}

// readOwn reads as the caller the kinds of refused it may list and has not read yet.
func (v *appView) readOwn(ctx context.Context, refused map[string]bool) error {
	var read []appKind
	for _, k := range v.kinds {
		if refused[k.name] && !v.own[k.name] && v.anyIn(k.name, "") {
			read = append(read, k)
		}
	}
	if len(read) == 0 {
		return nil
	}
	ctx, cancel := v.ownCtx(ctx)
	defer cancel()
	give, err := appOwnShare.take(ctx, v.cb.id)
	if err != nil {
		return err
	}
	defer give()
	for _, k := range read {
		var in []string
		for _, t := range v.targets {
			if v.may[k.name][t] {
				in = append(in, t)
			}
		}
		if err := readAppKinds(ctx, v.r, []appKind{k}, in, func(string) error { return ErrTooManyObjects }); err != nil {
			return err
		}
		v.own[k.name] = true
	}
	return nil
}

// failure is what a caller who may list kind is told of its failed read, noted in the request's record. The cluster's
// read says only the kind and status to who may not list it across the cluster: the server's words may name objects.
func (v *appView) failure(ctx context.Context, b *appBundle, kind string, err error) error {
	if v.waited[b] {
		carryOutcome(ctx, v.cb.id, false, b.unreached[kind])
		noteNoAnswer(ctx, v.cb.id, err)
	}
	if b.namespace != "" || v.whole[kind] {
		return fmt.Errorf("list %s: %w", kind, err)
	}
	var status apierrors.APIStatus
	switch {
	case errors.As(err, &status):
		code := status.Status().Code
		return &apierrors.StatusError{ErrStatus: metav1.Status{Status: metav1.StatusFailure, Code: code,
			Reason: status.Status().Reason, Message: fmt.Sprintf("list %s: the cluster answered %d", kind, code)}}
	case errors.Is(err, ErrClusterNoAnswer):
		return fmt.Errorf("list %s: %w", kind, ErrClusterNoAnswer)
	}
	return fmt.Errorf("list %s: not read", kind)
}

// takes says whether the caller's cut holds the bundles' objects of kind in namespace.
func (v *appView) takes(kind, namespace string) bool {
	return !v.own[kind] && !v.dropped[kind] && v.allowed(kind, namespace)
}

// judge decides, copying nothing, whether the caller is answered: a cap or a failed kind is told only to who may list it.
func (v *appView) judge(ctx context.Context) error {
	counts := map[string]int{}
	for _, b := range v.bundles {
		for _, k := range v.kinds {
			if !v.own[k.name] && v.anyIn(k.name, b.namespace) && b.over[k.name] {
				v.unread(k.name)
			}
		}
		for _, o := range b.objects {
			if v.takes(o.Kind, o.Namespace) {
				counts[o.Kind]++
			}
		}
		if b.started.Before(v.r.started) {
			v.r.started = b.started
		}
	}
	for kind, n := range counts {
		if n <= appObjectCap {
			continue
		}
		if !v.table {
			return ErrTooManyObjects
		}
		v.unread(kind)
		v.dropped[kind] = true
	}
	return nil
}

func (v *appView) unread(kind string) {
	for _, t := range v.targets {
		v.r.notRead(kind, t)
	}
}

// takeView is a place of the views for the caller's cut. A cut of more than appLargeCut is counted first, copying
// nothing, and waits for its places of the large ones before it takes a place of the views.
func (v *appView) takeView(ctx context.Context) (func(), error) {
	v.cutObjects, v.cutWorkloads = 0, 0
	for _, b := range v.bundles {
		for _, o := range b.objects {
			if v.takes(o.Kind, o.Namespace) && v.r.wanted(o.Namespace) {
				v.cutObjects++
			}
		}
		for _, w := range b.workloads {
			if v.takes(w.Kind, w.Namespace) && v.r.wanted(w.Namespace) {
				v.cutWorkloads++
			}
		}
	}
	large, err := takeLargeView(ctx, v.weight())
	if err != nil {
		return nil, err
	}
	give, err := appViewShare.take(ctx, v.cb.id)
	if err != nil {
		large()
		return nil, err
	}
	return func() {
		give()
		large()
	}, nil
}

// weight is what takeView sorts a counted cut by: its objects and workloads, and what its pods add in the namespaces
// the caller may see them: a row of each on a screen of one application, a group of each owner in a list. A table makes
// neither.
func (v *appView) weight() int {
	w := v.cutObjects + v.cutWorkloads
	if v.table {
		return w
	}
	seen := func(namespace string) bool { return v.allowed("Pod", namespace) && v.r.wanted(namespace) }
	pods := 0
	switch {
	case !v.watched(): // listed as the caller and folded already
		for _, g := range v.made.groups {
			if v.detail {
				pods += len(g.pods)
			} else {
				pods++
			}
		}
	case v.detail:
		for _, b := range v.bundles {
			for _, p := range b.pods {
				if seen(p.namespace) {
					pods++
				}
			}
		}
	default:
		for _, b := range v.bundles {
			for namespace, n := range b.owners {
				if seen(namespace) {
					pods += n
				}
			}
		}
	}
	return w + appPodWeight*pods
}

// takeLargeView is what a cut of n takes of the large places: none, one, or both. Only the holder of appHugeView takes
// a second one, so no two cuts hold one each and wait for the other; a place given back goes to who has waited longest.
func takeLargeView(ctx context.Context, n int) (func(), error) {
	var places []*limits.Slots
	switch {
	case n > appHugeCut:
		places = []*limits.Slots{appHugeView, appLargeView, appLargeView}
	case n > appLargeCut:
		places = []*limits.Slots{appLargeView}
	}
	var gives []func()
	back := func() {
		for _, give := range gives {
			give()
		}
	}
	for _, p := range places {
		give, err := p.Take(ctx)
		if err != nil {
			back()
			return nil, err
		}
		gives = append(gives, give)
	}
	return back, nil
}

// appCutSeen is told of each cut of a caller's made and let go; for the tests.
var appCutSeen func(delta int, v *appView)

// appMade is what a list makes of a cut.
type appMade struct {
	groups      []*appPodGroup
	owning      map[string]*appPodGroup
	deployments map[gitops.Owner]bool // those held
}

// appAnswerMade is handed what a list or a screen holds when its rows are made and nothing is let go; for the tests.
var appAnswerMade func(held ...any)

// cut points v.r at what the caller may see of the bundles. It is made and used holding one place of the views, and let
// go (uncut, done) before anything else is waited for.
func (v *appView) cut() {
	if appCutSeen != nil {
		appCutSeen(1, v)
	}
	v.objectsBase, v.setsBase, v.workloadsBase = len(v.r.objects), len(v.r.replicaSets), len(v.r.workloads)
	// counted by takeView: taken at once
	v.r.objects, v.r.workloads = slices.Grow(v.r.objects, v.cutObjects), slices.Grow(v.r.workloads, v.cutWorkloads)
	for _, b := range v.bundles {
		for i := range b.objects {
			if o := &b.objects[i]; v.takes(o.Kind, o.Namespace) && v.r.wanted(o.Namespace) {
				v.r.objects = append(v.r.objects, o)
			}
		}
		for i := range b.workloads {
			if w := &b.workloads[i]; v.takes(w.Kind, w.Namespace) && v.r.wanted(w.Namespace) {
				v.r.workloads = append(v.r.workloads, w)
			}
		}
	}
}

func (v *appView) uncut() {
	v.r.objects = slices.Clone(v.r.objects[:v.objectsBase])
	v.r.replicaSets = slices.Clone(v.r.replicaSets[:v.setsBase])
	// those read as the caller stay: they are not made again
	v.r.workloads = slices.Clone(v.r.workloads[:v.workloadsBase])
	// nothing made of the cut is held while ReplicaSets are waited for; unwatched pods are not made again
	if v.made == nil {
		return
	}
	v.made.deployments = nil
	if v.watched() {
		v.made.groups, v.made.owning = nil, nil
	}
}

func (v *appView) done() {
	if appCutSeen != nil {
		appCutSeen(-1, v)
	}
}

// claimPods is the pods that own a claim the caller may see, read off the bundles without copying them.
func (v *appView) claimPods() map[string]bool {
	out := appClaimPods(v.r.objects)
	for _, b := range v.bundles {
		for _, o := range b.objects {
			if v.takes(o.Kind, o.Namespace) && v.r.wanted(o.Namespace) {
				for _, owner := range o.owners {
					if owner.Group == "" && owner.Kind == "Pod" {
						out[owner.Namespace+"/"+owner.Name] = true
					}
				}
			}
		}
	}
	return out
}

func appClaimPods(objects []*appObject) map[string]bool {
	out := map[string]bool{}
	for _, o := range objects {
		for _, owner := range o.owners {
			if owner.Group == "" && owner.Kind == "Pod" {
				out[owner.Namespace+"/"+owner.Name] = true
			}
		}
	}
	return out
}

// watched says whether the pods are folded from the bundles' rows.
func (v *appView) watched() bool {
	return v.synced && len(v.bundles) > 0 && !slices.ContainsFunc(v.bundles, func(b *appBundle) bool { return !b.watched })
}

// fold folds the pod rows of the bundles the caller may see; watched only.
func (v *appView) fold(claimPods map[string]bool, named bool) ([]*appPodGroup, map[string]*appPodGroup) {
	for _, t := range v.targets {
		if v.may["Pod"][t] {
			v.r.gave(t)
		} else {
			v.r.notRead("Pod", t)
		}
	}
	fold := newAppFold(v.r.labels, claimPods, named)
	for _, b := range v.bundles {
		for _, p := range b.pods {
			if v.allowed("Pod", p.namespace) && v.r.wanted(p.namespace) {
				fold.add(p)
			}
		}
	}
	return fold.list(), fold.owning
}

// sets reads the ReplicaSets of in ("" alone: every namespace) the caller may list; putSets points v.r at those of
// the bundles.
func (v *appView) sets(ctx context.Context, cs kubernetes.Interface, in []string) error {
	const kind = "ReplicaSet"
	allowed, all := map[string]bool{}, false
	if len(scopeFromCtx(ctx)) == 0 {
		answers, err := v.mayAll(ctx, []listQuestion{appKindQuestions[kind]})
		if err != nil {
			return err
		}
		all = answers[0]
	}
	if all {
		for _, ns := range in {
			allowed[ns] = true
		}
	} else if in[0] != "" {
		questions := make([]listQuestion, len(in))
		for i, ns := range in {
			questions[i] = appKindQuestions[kind]
			questions[i].namespace = ns
		}
		answers, err := v.mayAll(ctx, questions)
		if err != nil {
			return err
		}
		for i, ns := range in {
			allowed[ns] = answers[i]
		}
	}
	return v.gatherSets(ctx, cs, in, func(ns string) bool { return allowed[ns] }, in)
}

// gatherSets is sets after the reviews; more than the cap marks mark as not read.
func (v *appView) gatherSets(ctx context.Context, cs kubernetes.Interface, in []string, allowed func(string) bool, mark []string) error {
	const kind = "ReplicaSet"
	type answer struct {
		ns  string
		st  *appSets
		err error
	}
	ctx2, cancel := context.WithCancel(ctx)
	defer cancel()
	answers := make(chan answer, len(in))
	var mine []string
	asked := 0
	// namespaces served from the ReplicaSets of the whole cluster, which a bundle of it already holds
	var whole []appObject
	fromWhole := map[string]bool{}
	for _, ns := range in {
		if !allowed(ns) {
			v.r.notRead(kind, ns)
			continue
		}
		i := slices.IndexFunc(v.bundles, func(b *appBundle) bool { return b.namespace == "" || b.namespace == ns })
		if i < 0 {
			mine = append(mine, ns)
			continue
		}
		b, cb, spec := v.bundles[i], v.cb, v.spec
		if b.namespace == "" && ns != "" {
			if st := b.wholeSets(); st != nil {
				whole, fromWhole[ns] = st.objects, true
				continue
			}
		}
		p := v.place(b.namespace)
		asked++
		appApart.Go(func() {
			st, err := v.s.appSetsOf(ctx2, cb, p, b, ns, spec)
			answers <- answer{ns, st, err}
		})
	}
	var found []appSetsCut
	over, total := false, 0
	if len(fromWhole) > 0 {
		found = append(found, appSetsCut{whole, fromWhole})
		for i := range whole {
			if fromWhole[whole[i].Namespace] {
				total++
			}
		}
	}
	for range asked {
		a := <-answers
		if a.err != nil {
			return a.err
		}
		if a.st.refused {
			v.own[kind] = true
			mine = append(mine, a.ns)
			continue
		}
		over = over || a.st.over
		found = append(found, appSetsCut{objects: a.st.objects})
		total += len(a.st.objects)
	}
	slices.Sort(mine)
	if len(mine) > 0 {
		ctx, cancel := v.ownCtx(ctx)
		defer cancel()
		give, err := appOwnShare.take(ctx, v.cb.id)
		if err != nil {
			return err
		}
		defer give()
		if err := readAppKinds(ctx, v.r, []appKind{appSetKind(cs, v.r)}, mine, func(string) error {
			over = true
			return nil
		}); err != nil {
			return err
		}
	}
	// more ReplicaSets than the cap are not an error: they are not read, and the pods they own say so
	if over || total+len(v.r.replicaSets) > appObjectCap {
		v.r.replicaSets = nil
		for _, ns := range mark {
			v.r.notRead(kind, ns)
		}
		found = nil
	}
	v.found, v.setsRead = found, true
	return nil
}

// appSetsCut is ReplicaSets of a bundle, those of the namespaces of in; nil keeps every one.
type appSetsCut struct {
	objects []appObject
	in      map[string]bool
}

// putSets takes the bundles' ReplicaSets gatherSets found, as part of the cut: those pointed names, every one for nil.
func (v *appView) putSets(pointed map[gitops.Owner]bool) {
	for _, f := range v.found {
		for i := range f.objects {
			if o := &f.objects[i]; (f.in == nil || f.in[o.Namespace]) && v.r.wanted(o.Namespace) &&
				(pointed == nil || pointed[appObjectKey(*o)]) {
				v.r.replicaSets = append(v.r.replicaSets, o)
			}
		}
	}
}

// unchanged asks every review of this answer again. A cluster registered anew meanwhile is asked anew.
func (v *appView) unchanged(ctx context.Context) error {
	if v.s.bundleForCtx(ctx) != v.cb {
		return errAppAccessChanged
	}
	answers, err := v.s.mayListAll(ctx, v.cb, v.asked)
	if err != nil {
		return err
	}
	if !slices.Equal(answers, v.answers) {
		return errAppAccessChanged
	}
	return nil
}
