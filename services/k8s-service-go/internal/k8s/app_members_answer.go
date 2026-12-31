// app_members_answer.go resolves what app_members.go read into the applications of the objects.

package k8s

import (
	"context"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// oneNamespace is the namespace of the table an answer for chosen is made by: the one chosen, else every one.
func oneNamespace(chosen []string) string {
	if len(chosen) == 1 {
		return chosen[0]
	}
	return ""
}

// needsTable says whether o's application may come from a workload.
func (s *Service) needsTable(o appObject) bool {
	if _, ok := s.gitops.SelfApp(o.gitopsObject(s.gitops.TrackingAnnotation, nil)); ok {
		return false
	}
	if o.target != nil && tableKind(o.target.Group, o.target.Kind) {
		return true
	}
	return slices.ContainsFunc(o.owners, func(p gitops.Owner) bool { return tableKind(p.Group, p.Kind) })
}

// setClaim: a claim without an owner that is named like one a StatefulSet makes.
func setClaim(o appObject) bool {
	if o.Group != "" || o.Kind != "PersistentVolumeClaim" || len(o.owners) > 0 {
		return false
	}
	_, ok := cutOrdinal(o.Name)
	return ok
}

// unsureClaim: a claim of no known StatefulSet that may have one made since the table's read.
func unsureClaim(x *appIndex, o appObject) bool {
	return setClaim(o) && x.unsure != nil && len(x.owners(o)) == 0 && x.unsure(o)
}

// appCounts gathers the applications of the objects answered for.
type appCounts struct {
	out   *AppMembers
	place map[string]int
	apps  []*gitops.App
}

func newAppCounts() *appCounts {
	return &appCounts{out: &AppMembers{Apps: []AppMember{}}, place: map[string]int{}}
}

// add counts n objects with r and returns their place among the applications.
func (c *appCounts) add(r appResult, n int) int64 {
	switch r.answer {
	case appNone:
		c.out.None += n
		return int64(appTableNone)
	case appNotRead:
		c.out.NotRead += n
		return int64(appTableNotRead)
	}
	i, ok := c.place[r.app.Key]
	if !ok {
		i = len(c.apps)
		c.place[r.app.Key] = i
		c.apps = append(c.apps, nil)
		c.out.Apps = append(c.out.Apps, AppMember{Key: r.app.Key})
	}
	c.apps[i] = earlierApp(c.apps[i], &r.app)
	c.out.Apps[i].Count += n
	return int64(i)
}

func (c *appCounts) answer(readAt time.Time) *AppMembers {
	for i, a := range c.apps {
		m := &c.out.Apps[i]
		m.Name, m.Namespace, m.Source, m.Installation = a.Name, a.Namespace, a.Source, a.Installation
	}
	if readAt.IsZero() {
		readAt = time.Now()
	}
	c.out.ReadAt = readAt.UTC().Format(time.RFC3339)
	return c.out
}

// readOwners reads up to appOwnersByName of the owners missing from table and returns a table with them; the rest
// have the whole table read again.
func (s *Service) readOwners(ctx context.Context, table *appTable, missing map[gitops.Owner]bool, key, namespace string) *appTable {
	if len(missing) == 0 {
		return table
	}
	want := slices.SortedFunc(maps.Keys(missing), compareOwners)
	if len(want) > appOwnersByName {
		want = want[:appOwnersByName]
		defer s.rereadAppTable(ctx, key, namespace)
	}
	next := s.fetchAppOwners(ctx, table, want)
	s.appTables.replace(key, table, next)
	return next
}

func (s *Service) answerMembers(ctx context.Context, got *memberRead, namespace string, named, refresh bool) (*AppMembers, error) {
	deadline := s.appTableDeadline()
	return againIfChanged(func() (*AppMembers, error) {
		return s.answerMembersOnce(ctx, got, namespace, named, refresh, deadline)
	})
}

func (s *Service) answerMembersOnce(ctx context.Context, got *memberRead, namespace string, named, refresh bool, deadline time.Time) (*AppMembers, error) {
	need, claims := len(got.pods) > 0 && slices.ContainsFunc(slices.Collect(maps.Values(got.pods)), func(p memberPod) bool {
		return tableKind(p.key.group, p.key.kind)
	}), false
	for _, o := range got.objects {
		need = need || s.needsTable(o.appObject)
		claims = claims || setClaim(o.appObject)
	}
	for _, o := range got.pointees {
		need = need || s.needsTable(o)
		claims = claims || setClaim(o)
	}
	need = need || claims
	// a request for some objects reads their owners by name, not every workload; the templates that name the claims of
	// a StatefulSet are only in a table
	table, key := (*appTable)(nil), ""
	var view *appView
	var err error
	switch {
	case !need:
	case named && !claims:
		table, key, view, err = s.peekAppTableOf(ctx, namespace)
	default:
		table, key, view, err = s.appTableOf(ctx, namespace, refresh, deadline)
	}
	if err != nil {
		return nil, err
	}
	held := table != nil
	if !held {
		table = newEmptyAppTable()
	}

	// claims that a StatefulSet makes now though the table knows none of theirs; unchecked: whether it does could not
	// be read
	var remade map[string]bool
	unchecked := false
	madeBySet := func(o appObject) bool {
		stem, ok := cutOrdinal(o.Name)
		return ok && setClaim(o) && (unchecked || remade[o.Namespace+"/"+stem])
	}
	index := func() (*appIndex, map[gitops.Owner]bool) {
		x := newAppIndex(s.gitops, func(group, kind, ns string) bool {
			if tableKind(group, kind) {
				return table.read(kind, ns)
			}
			read := got.read[kind]
			return group == "" && read != nil && read(ns)
		})
		x.unsure = func(o appObject) bool { return madeSince(o.created.Unix(), table.started) || madeBySet(o) }
		var pods []appObject
		apps := s.newPodApps(table, nil)
		for ref, p := range got.pods {
			o := appPodObject(p.key, ref.name, s.gitops.TrackingAnnotation, apps.owner(p.key, p.made))
			o.created = time.Unix(p.made, 0)
			pods = append(pods, o)
		}
		all := slices.Concat(got.pointees, pods)
		for _, o := range got.objects {
			all = append(all, o.appObject)
		}
		for _, o := range all {
			x.add(o)
		}
		for claim, set := range table.claims {
			if _, ok := x.claims[claim]; !ok {
				x.claims[claim] = set
			}
		}
		missing := map[gitops.Owner]bool{}
		for _, o := range all {
			// its own mark answers: what it points to is not asked
			if _, ok := s.gitops.SelfApp(x.gitopsObject(o)); ok {
				continue
			}
			refs := x.owners(o)
			if o.target != nil {
				refs = append(slices.Clone(refs), *o.target)
			}
			for _, p := range refs {
				if table.feed(x, p, o.created.Unix()) {
					missing[p] = true
				}
			}
		}
		return x, missing
	}
	x, missing := index()
	if len(missing) > 0 {
		table = s.readOwners(ctx, table, missing, key, namespace)
		x, _ = index()
	}
	// a StatefulSet deleted and made again leaves claims older than the table, which would be of no application
	noApp := func(o appObject) bool {
		_, answer := x.app(o)
		return answer == appNone && setClaim(o) && len(x.owners(o)) == 0
	}
	ofObjects := func(o appMemberObject) bool { return noApp(o.appObject) }
	if held && (slices.ContainsFunc(got.objects, ofObjects) || slices.ContainsFunc(got.pointees, noApp)) {
		sets, err := s.readSetClaims(ctx, s.clientsetCtx(ctx), table.by, key, namespace)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		// a table read after them says what it says; a failed read leaves only these claims not known
		if !table.started.After(sets.at) {
			remade, unchecked = sets.claims, err != nil
			x, _ = index()
		}
	}

	counts := newAppCounts()
	rows := map[string]map[string][2]int64{}
	// a claim not known only because the check failed does not have the table read again: a slow cluster would be read
	// whole every minute
	rereads := func(o appObject) bool {
		return unsureClaim(x, o) && (!unchecked || madeSince(o.created.Unix(), table.started))
	}
	newClaim := false
	for _, o := range got.objects {
		app, answer := x.app(o.appObject)
		newClaim = newClaim || answer == appNotRead && rereads(o.appObject)
		if rows[o.Namespace] == nil {
			rows[o.Namespace] = map[string][2]int64{}
		}
		rows[o.Namespace][strings.Clone(o.Name)] = [2]int64{counts.add(appResult{app, answer}, 1), o.made}
	}
	newClaim = newClaim || slices.ContainsFunc(got.pointees, func(o appObject) bool {
		_, answer := x.app(o)
		return answer == appNotRead && rereads(o)
	})
	// a claim made since the table's read may be a StatefulSet's that the table does not know
	if newClaim && held {
		s.rereadAppTable(ctx, key, namespace)
	}
	// asked again after the last read; an answer of no table used no one else's
	if held {
		if err := unchangedSince(ctx, view); err != nil {
			return nil, err
		}
	}
	var readAt time.Time
	if held {
		readAt = table.built
	}
	out := counts.answer(readAt)
	out.Rows = &rows
	return out, nil
}

// podAppMembers is the applications of the pods and their counts, for the application picker of the Pods page.
func (s *Service) podAppMembers(ctx context.Context, chosen []string, refresh bool) (*AppMembers, error) {
	deadline := s.appTableDeadline()
	return againIfChanged(func() (*AppMembers, error) { return s.podAppMembersOnce(ctx, chosen, refresh, deadline) })
}

func (s *Service) podAppMembersOnce(ctx context.Context, chosen []string, refresh bool, deadline time.Time) (*AppMembers, error) {
	namespace := oneNamespace(chosen)
	table, key, view, err := s.appTableOf(ctx, namespace, refresh, deadline)
	if err != nil {
		return nil, err
	}
	groups, names, newest := map[appPodKey]int{}, map[appPodKey]string{}, map[appPodKey]int64{}
	err = func() error {
		set, err := s.callerPodRowsIn(ctx, chosen, "", false)
		if err != nil {
			return err
		}
		defer set.done() // before the owners are read
		labels := appPodLabelKeys(s.gitops)
		for _, p := range set.rows {
			k := appPodKeyOf(p, labels)
			groups[k]++
			if first, ok := names[k]; !ok || p.name < first {
				names[k] = p.name
			}
			newest[k] = max(newest[k], p.created)
		}
		return nil
	}()
	if err != nil {
		return nil, err
	}
	missing := map[gitops.Owner]bool{}
	apps := s.newPodApps(table, func(o gitops.Owner) { missing[o] = true })
	for k := range groups {
		apps.of(k, names[k], newest[k])
	}
	if len(missing) > 0 {
		table = s.readOwners(ctx, table, missing, key, namespace)
		apps = s.newPodApps(table, nil)
	}
	counts := newAppCounts()
	for _, k := range slices.SortedFunc(maps.Keys(groups), func(a, b appPodKey) int {
		return strings.Compare(a.namespace+"/"+names[a], b.namespace+"/"+names[b])
	}) {
		counts.add(apps.of(k, names[k], newest[k]), groups[k])
	}
	if err := unchangedSince(ctx, view); err != nil {
		return nil, err
	}
	return counts.answer(table.built), nil
}
