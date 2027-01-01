// applications.go answers the Applications screen: one row for each application of the objects read
// (applications_read.go), grouped by the rule of app_of.go, with the status of applications_status.go.

package k8s

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appStoppedListed is the most stopped objects a row names.
const appStoppedListed = 5

// replicaSetNamespaces: with more namespaces than this to read ReplicaSets in, they are read in one list.
const replicaSetNamespaces = 50

type ApplicationList struct {
	Applications        []*ApplicationRow `json:"applications"`
	None                map[string]int    `json:"none"`
	NotRead             map[string]int    `json:"not_read"`
	KindsNotRead        []AppKindNotRead  `json:"kinds_not_read"`
	LimitedToNamespaces bool              `json:"limited_to_namespaces"`
	ObjectsRead         int               `json:"objects_read"`
	ReadAt              string            `json:"read_at"`
}

type ApplicationRow struct {
	Key          string         `json:"key"`
	Name         string         `json:"name"`
	Namespace    string         `json:"namespace"`
	Source       string         `json:"source"`
	Installation string         `json:"installation,omitempty"`
	Namespaces   []string       `json:"namespaces"`
	Status       string         `json:"status"`
	Reason       *AppObjectRef  `json:"reason,omitempty"`
	Stopped      []AppObjectRef `json:"stopped"`
	StoppedTotal int            `json:"stopped_total,omitempty"`
	Workloads    map[string]int `json:"workloads"`
	Pods         AppPodCounts   `json:"pods"`
	Services     int            `json:"services"`
	Ingresses    int            `json:"ingresses"`
	PVCs         int            `json:"pvcs"`

	level   appLevel
	running bool // something counted has not just ended well
	app     *gitops.App
	in      map[string]bool
}

type AppObjectRef struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Status    string `json:"status,omitempty"`
	Why       string `json:"why,omitempty"`
	// of a reason in the workload's own word: the word of a failing Pod it owns
	PodStatus string `json:"pod_status,omitempty"`
}

type AppPodCounts struct {
	Ready int `json:"ready"`
	Total int `json:"total"`
	Error int `json:"error"`
	// Failed pods a later pod of the same owner made up for, in none of the above
	PastFailed int `json:"past_failed"`
}

// AppKindNotRead: no namespaces says the kind was read nowhere.
type AppKindNotRead struct {
	Kind       string   `json:"kind"`
	Namespaces []string `json:"namespaces,omitempty"`
}

// GetApplications answers what the caller may see. namespaces chooses some (none: every one); refresh takes only a
// read begun after the asking.
func (s *Service) GetApplications(ctx context.Context, namespaces []string, refresh bool) (*ApplicationList, error) {
	chosen := sortedNames(namespaces)
	if _, err := callerNamespacesIn(ctx, chosen); err != nil {
		return nil, err
	}
	return s.readApplications(ctx, chosen, nil, refresh)
}

// readApplications makes the list's rows. With a detail it also reads the kinds an application's own screen lists and
// keeps the objects of the detail's application; the rows are made the same way. An answer the caller's permissions
// changed under is made once more.
func (s *Service) readApplications(ctx context.Context, chosen []string, detail *appDetail, refresh bool) (*ApplicationList, error) {
	var asked appDetail
	if detail != nil {
		asked = *detail
	}
	// the applications' screens ask hundreds of access checks: the other screens' requests go first (turnClass)
	ctx = behind(ctx, turnBehind)
	out, err := s.readApplicationsOnce(ctx, chosen, detail, refresh)
	if errors.Is(err, errAppAccessChanged) {
		if detail != nil {
			*detail = asked
		}
		out, err = s.readApplicationsOnce(ctx, chosen, detail, refresh)
		if errors.Is(err, errAppAccessChanged) {
			err = apierrors.NewServiceUnavailable(errAppAccessChanged.Error())
		}
	}
	return out, err
}

func (s *Service) readApplicationsOnce(ctx context.Context, chosen []string, detail *appDetail, refresh bool) (*ApplicationList, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	r := &appRead{started: s.appTables.now(), labels: appPodLabelKeys(s.gitops), track: s.gitops.TrackingAnnotation,
		left: map[string]map[string]bool{}}
	// the namespaces listed: the chosen ones, one by one up to appNamespaceLists; else, for a caller limited to
	// namespaces, those (the chosen ones); else one list of the cluster, cut to the chosen ones
	targets := []string{""}
	// the namespace a screen's read adds for the key does not count against appNamespaceLists
	picked := len(chosen)
	if detail != nil && detail.added != "" {
		picked--
	}
	switch scope := scopeFromCtx(ctx); {
	case len(chosen) == 1 || len(scope) == 0 && picked >= 1 && picked <= appNamespaceLists:
		targets = chosen
	case len(scope) > 0:
		targets = scope
		if len(chosen) > 0 {
			targets = chosen
		}
	case len(chosen) > 0:
		r.keep = map[string]bool{}
		for _, ns := range chosen {
			r.keep[ns] = true
		}
	}
	kinds, err := s.appKinds(ctx, cs, r)
	if err != nil {
		return nil, err
	}
	// with a kubeast:cache client the list's kinds come from one read for everyone, cut to what this caller may list
	var view *appView
	generation := s.GrantsGeneration(ctx)
	if b := s.bundleForCtx(ctx); b != nil && b.cacheClient != nil {
		view = s.newAppView(ctx, b, r, targets, kinds, refresh)
		if detail != nil {
			view.added, view.detail = detail.added, true
		}
		if err := view.read(ctx); err != nil {
			return nil, err
		}
	} else if err := readAppKinds(ctx, r, kinds, targets, func(string) error { return ErrTooManyObjects }); err != nil {
		return nil, err
	}

	// searched reports whether the objects of a namespace were asked for
	searched := func(namespace string) bool {
		return r.wanted(namespace) && (targets[0] == "" || slices.Contains(targets, namespace))
	}
	// the other kinds of an application's screen; they join the index only after what the list reads is decided
	var more []appKind
	if detail != nil {
		give := func() {}
		if view != nil {
			if give, err = appOwnShare.take(ctx, view.cb.id); err != nil {
				return nil, err
			}
		}
		more, err = s.readAppDetailKinds(ctx, cs, r, targets, searched)
		give()
		if err != nil {
			return nil, err
		}
		detail.clusterScoped = len(scopeFromCtx(ctx)) == 0
		detail.searched = targets
		if targets[0] == "" {
			detail.searched = chosen
		}
	}

	added := ""
	if detail != nil {
		added = detail.added
	}
	made := &appMade{}
	if view != nil {
		view.made = made
	}
	// the pods listed as the caller are folded before a place of the views is taken
	switch {
	case view == nil:
		made.groups, made.owning, err = s.appPods(ctx, r, chosen, targets, appClaimPods(r.objects), detail != nil, added)
	case !view.watched():
		made.groups, made.owning, err = s.appPods(ctx, r, chosen, targets, view.claimPods(), detail != nil, added)
	}
	if err != nil {
		return nil, err
	}
	var deploymentOf func(appPodKey) (gitops.Owner, bool)
	// with a view: everything is waited for first, then the cut is made, folded and decided in one place of the views.
	// Where it turns out to need ReplicaSets it is let go, they are read, and it is made again.
	release := func() {}
	defer func() { release() }()
	for {
		if view != nil {
			// asked again after the last read: what was taken away meanwhile is not told
			if err := view.unchanged(ctx); err != nil {
				return nil, err
			}
			give, err := view.takeView(ctx)
			if err != nil {
				return nil, err
			}
			// taken away while this request stood in line
			if s.grantTakenSince(ctx, view.cb, generation) {
				give()
				return nil, errAppAccessChanged
			}
			release = func() {
				view.done()
				give()
			}
			view.cut()
			if view.watched() {
				made.groups, made.owning = view.fold(appClaimPods(r.objects), detail != nil)
			}
		}
		made.deployments = map[gitops.Owner]bool{}
		for _, o := range r.objects {
			if o.Group == "apps" && o.Kind == "Deployment" {
				made.deployments[appObjectKey(*o)] = true
			}
		}
		deploymentOf = func(k appPodKey) (gitops.Owner, bool) {
			d := gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: k.namespace, Name: k.deployment}
			return d, k.deployment != "" && made.deployments[d]
		}
		replicaSetsIn := map[string]bool{}
		for _, g := range made.groups {
			k := g.key
			if _, ok := deploymentOf(k); !ok && k.group == "apps" && k.kind == "ReplicaSet" {
				replicaSetsIn[k.namespace] = true
			}
		}
		if len(replicaSetsIn) == 0 || view != nil && view.setsRead {
			if view != nil {
				view.putSets(appPointedSets(made.groups, r.objects))
			}
			break
		}
		in := slices.Sorted(maps.Keys(replicaSetsIn))
		if len(in) > replicaSetNamespaces && len(scopeFromCtx(ctx)) == 0 {
			in = []string{""}
		}
		if view != nil {
			view.uncut()
			release()
			release = func() {}
			if err := view.sets(ctx, cs, in); err != nil {
				return nil, err
			}
			continue
		}
		// more ReplicaSets than the cap are not an error: they are not read, and the pods they own say so
		err := readAppKinds(ctx, r, []appKind{appSetKind(cs, r)}, in, func(string) error {
			r.replicaSets = nil
			for _, ns := range in {
				r.notRead("ReplicaSet", ns)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		break
	}
	// A namespace added for the key that gave neither pods nor a kind that decides a status was not asked for: it leaves
	// the search, with whatever else was read there.
	if added != "" && slices.Contains(targets, added) && !r.answered[added] {
		isAdded := func(ns string) bool { return ns == added }
		targets = slices.DeleteFunc(slices.Clone(targets), isAdded)
		detail.searched = slices.DeleteFunc(slices.Clone(detail.searched), isAdded)
		r.forget(added)
		r.objects = slices.DeleteFunc(r.objects, func(o *appObject) bool { return o.Namespace == added })
		// a volume read for the cluster may be bound to a claim of the namespace that left
		r.objects = s.volumesWithout(r.objects, added)
	}

	served := map[gitops.Owner]bool{}
	for _, k := range kinds {
		served[gitops.Owner{Group: k.group, Kind: k.name}] = true
	}
	read := func(group, kind, namespace string) bool {
		if namespace != "" && !searched(namespace) {
			return false
		}
		if group == "apps" && kind == "ReplicaSet" || group == "" && kind == "Pod" || served[gitops.Owner{Group: group, Kind: kind}] {
			return r.isRead(kind, namespace)
		}
		// a cluster that has no Rollouts has none to read
		return group == "argoproj.io" && kind == "Rollout" && r.isRead(kind, namespace)
	}
	index := newAppIndex(s.gitops, read)
	index.reserve(len(r.objects) + len(r.replicaSets))
	for _, o := range r.objects {
		if appListKind(o.Kind) {
			index.addAt(o)
		}
	}
	for _, o := range r.replicaSets {
		index.addAt(o)
	}

	// the owner that covers each pod group
	for _, g := range made.groups {
		k := g.key
		if k.kind == "" {
			continue
		}
		owner := gitops.Owner{Group: k.group, Kind: k.kind, Namespace: k.namespace, Name: k.owner}
		if d, ok := deploymentOf(k); ok && k.group == "apps" && k.kind == "ReplicaSet" {
			owner = d
		} else if set, ok := index.object(owner); ok && owner.Group == "apps" && owner.Kind == "ReplicaSet" && len(set.owners) > 0 {
			g.Owner = &set.owners[0]
			continue
		}
		covering := owner
		g.Owner = &covering
	}
	// an owner of a kind that was read and is not there: what it points to cannot be told
	listed := slices.DeleteFunc(slices.Clone(r.objects), func(o *appObject) bool { return !appListKind(o.Kind) })
	markMissingOwners(index, slices.Concat(listed, r.replicaSets))
	ownerOf := func(g *appPodGroup) *gitops.Owner {
		if g.key.kind != "" {
			return g.Owner
		}
		return nil
	}
	podObject := func(g *appPodGroup, name string) appObject { return appPodObject(g.key, name, r.track, ownerOf(g)) }
	for _, g := range made.groups {
		owner := ownerOf(g)
		if owner != nil && tableKind(owner.Group, owner.Kind) && !index.wasRead(*owner) && read(owner.Group, owner.Kind, owner.Namespace) {
			index.put(*owner, gitops.App{}, appNotRead)
		}
	}
	for id, g := range made.owning {
		_, name, _ := strings.Cut(id, "/")
		index.add(podObject(g, name))
	}

	slices.SortFunc(r.objects, compareAppObjects)
	slices.SortFunc(r.workloads, func(a, b *appWorkload) int { return compareOwners(a.Owner, b.Owner) })
	slices.SortFunc(made.groups, func(a, b *appPodGroup) int {
		return cmp.Or(cmp.Compare(a.key.namespace, b.key.namespace), cmp.Compare(a.Name, b.Name))
	})
	workloadSays, podsSay := appStatuses(r.workloads, made.groups, index.wasRead, read)
	// r.workloads are in the order of their owners
	says := func(owner gitops.Owner) appVerdict {
		i, ok := slices.BinarySearchFunc(r.workloads, owner, func(w *appWorkload, o gitops.Owner) int { return compareOwners(w.Owner, o) })
		if !ok {
			return appVerdict{}
		}
		return workloadSays[i]
	}

	out := &ApplicationList{Applications: []*ApplicationRow{}, None: map[string]int{}, NotRead: map[string]int{},
		KindsNotRead: []AppKindNotRead{}, LimitedToNamespaces: len(scopeFromCtx(ctx)) > 0,
		ObjectsRead: len(r.objects), ReadAt: time.Now().UTC().Format(time.RFC3339)}
	if view != nil && len(view.bundles) > 0 {
		out.ReadAt = r.started.UTC().Format(time.RFC3339)
	}
	rows := map[string]*ApplicationRow{}
	// row is the application app of o; nil after counting count of its kind as having none or not read
	row := func(o appObject, count int, app gitops.App, answer appAnswer) *ApplicationRow {
		switch answer {
		case appNone:
			out.None[o.Kind] += count
			return nil
		case appNotRead:
			out.NotRead[o.Kind] += count
			return nil
		}
		a := rows[app.Key]
		if a == nil {
			a = &ApplicationRow{Key: app.Key, Stopped: []AppObjectRef{}, Workloads: map[string]int{}, in: map[string]bool{}}
			rows[app.Key] = a
		}
		// the other kinds of an application's screen do not rename what the list's kinds named
		if a.app == nil || appListKind(o.Kind) || o.Kind == "Pod" {
			a.app = earlierApp(a.app, &app)
		}
		if o.Namespace != "" {
			a.in[o.Namespace] = true
		}
		return a
	}
	// the list's kinds first, so that a row is named as the list names it
	for _, o := range r.objects {
		if !appListKind(o.Kind) {
			continue
		}
		app, answer := index.app(*o)
		a := row(*o, 1, app, answer)
		if a == nil {
			continue
		}
		var v appVerdict
		switch o.Kind {
		case "Service":
			a.Services++
		case "Ingress":
			a.Ingresses++
		case "PersistentVolumeClaim":
			a.PVCs++
		default:
			if !(o.Kind == "Job" && madeByCronJob(*o)) {
				a.Workloads[o.Kind]++
			}
			v = says(appObjectKey(*o))
			a.say(v, o.Kind, o.Namespace, o.Name)
		}
		detail.add(a.Key, *o, v)
	}
	ownedUnread := false // a pod whose application a ReplicaSet that was not read would say
	for i, g := range made.groups {
		k := g.key
		o := podObject(g, g.Name)
		app, answer := index.appOnce(o)
		a := row(o, g.Count, app, answer)
		if a == nil {
			// a Deployment found for the pod does not wait on its ReplicaSet
			_, found := deploymentOf(k)
			if answer == appNotRead && !found && k.group == "apps" && k.kind == "ReplicaSet" &&
				!read("apps", "ReplicaSet", k.namespace) {
				ownedUnread = true
			}
			continue
		}
		a.Pods.Ready += g.Ready
		a.Pods.Total += g.Total - podsSay[i].Past
		a.Pods.Error += g.Failing - podsSay[i].PastErrors
		a.Pods.PastFailed += podsSay[i].Past
		a.say(podsSay[i], "Pod", g.Namespace, podsSay[i].Name)
		if detail != nil && a.Key == detail.key {
			detail.pods = append(detail.pods, g.pods...)
		}
	}
	if detail != nil {
		// Only now: an owner the list does not read must not answer for an object or a pod of the list's.
		for _, k := range more {
			served[gitops.Owner{Group: k.group, Kind: k.name}] = true
		}
		var others []*appObject
		for _, o := range r.objects {
			if !appListKind(o.Kind) {
				others = append(others, o)
				index.addAt(o)
			}
		}
		markMissingOwners(index, others)
		for _, o := range others {
			app, answer := index.app(*o)
			if a := row(*o, 1, app, answer); a != nil {
				detail.add(a.Key, *o, appVerdict{})
			}
		}
	}

	if detail != nil {
		detail.runs(r.workloads)
	}

	unknown := false
	for _, kind := range append([]string{"Deployment", "StatefulSet", "DaemonSet", "Rollout", "CronJob", "Job", "ReplicaSet", "Pod",
		"Service", "Ingress", "PersistentVolumeClaim"}, appDetailKindNames...) {
		left := r.left[kind]
		if len(left) == 0 {
			continue
		}
		item := AppKindNotRead{Kind: kind}
		if !left[""] {
			item.Namespaces = slices.Sorted(maps.Keys(left))
		}
		out.KindsNotRead = append(out.KindsNotRead, item)
		unknown = unknown || appDecidesStatus(kind)
	}
	for _, key := range slices.Sorted(maps.Keys(rows)) {
		a := rows[key]
		a.Name, a.Namespace, a.Source, a.Installation = a.app.Name, a.app.Namespace, a.app.Source, a.app.Installation
		a.Namespaces = slices.Sorted(maps.Keys(a.in))
		// a pod whose application is not known may be any application's
		a.close(unknown || ownedUnread)
		out.Applications = append(out.Applications, a)
	}
	if appAnswerMade != nil {
		appAnswerMade(r, index, made.groups, workloadSays, podsSay, rows, out)
	}
	return out, nil
}

// close names the row's status; unknown says a kind that decides one was not read, so the row may hold objects of it.
func (a *ApplicationRow) close(unknown bool) {
	// something is stopped and all that succeeded has ended: nothing runs to be called healthy
	if a.level == appHealthy && a.StoppedTotal > 0 && !a.running {
		a.level, a.Reason = appNotCounted, nil
	}
	if unknown && a.level < appUnknown {
		a.level, a.Reason = appUnknown, nil
	}
	if a.level == appHealthy {
		a.Reason = nil
	}
	a.Status = appLevelNames[a.level]
}

// say takes an object's verdict: the worst stays, with the first object that said it.
func (a *ApplicationRow) say(v appVerdict, kind, namespace, name string) {
	if v.Stopped != "" {
		a.StoppedTotal++
		if len(a.Stopped) < appStoppedListed {
			a.Stopped = append(a.Stopped, AppObjectRef{Kind: kind, Namespace: namespace, Name: name, Why: v.Stopped})
		}
	}
	a.running = a.running || v.Level != appNotCounted && !v.Done
	if v.Level <= a.level {
		return
	}
	a.level = v.Level
	a.Reason = &AppObjectRef{Kind: kind, Namespace: namespace, Name: name, Status: v.Status, PodStatus: v.PodStatus}
	if name == "" {
		a.Reason = nil
	}
}

func compareOwners(a, b gitops.Owner) int {
	return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.Name, b.Name), cmp.Compare(a.Group, b.Group))
}

func compareAppObjects(a, b *appObject) int { return compareOwners(appObjectKey(*a), appObjectKey(*b)) }

// appPointedSets is the ReplicaSets the pod groups or the objects point to: a list or a screen reads no other.
func appPointedSets(groups []*appPodGroup, objects []*appObject) map[gitops.Owner]bool {
	out := map[gitops.Owner]bool{}
	for _, g := range groups {
		k := g.key
		if k.group == "apps" && k.kind == "ReplicaSet" {
			out[gitops.Owner{Group: k.group, Kind: k.kind, Namespace: k.namespace, Name: k.owner}] = true
		}
	}
	point := func(p gitops.Owner) {
		if p.Group == "apps" && p.Kind == "ReplicaSet" {
			out[p] = true
		}
	}
	for _, o := range objects {
		for _, p := range o.owners {
			point(p)
		}
		if o.target != nil {
			point(*o.target)
		}
	}
	return out
}
