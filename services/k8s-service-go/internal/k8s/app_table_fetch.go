// app_table_fetch.go reads by name the owners a table does not hold, within the caller's namespaces.

package k8s

import (
	"context"
	"errors"
	"sync"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

var errAppOwnerUnread = errors.New("the owner is not read")

// ownerByName reads o for a table made by by: as kubeast:cache only where by's reviews allow its kind there, as the
// caller where kubeast:cache may not; without by, as the caller.
func (s *Service) ownerByName(ctx context.Context, cs kubernetes.Interface, by *appView, o gitops.Owner) (appObject, error) {
	if by == nil {
		return s.appOwnerByName(ctx, cs, nil, o, false)
	}
	if !by.allowed(o.Kind, o.Namespace) {
		return appObject{}, errAppOwnerUnread
	}
	if !by.own[o.Kind] {
		got, err := s.appOwnerByName(ctx, by.cb.cacheClient, by.cb, o, true)
		if !apierrors.IsForbidden(err) {
			return got, err
		}
	}
	return s.appOwnerByName(ctx, cs, nil, o, true)
}

// appOwnerByName is the object o names, as the lists would have read it. shared is the cluster whose list-only client
// reads a Rollout for everyone; nil, it is read as the caller. listed reads a Rollout by a list of its name: in a table
// of several people, one who may list and not get must not leave it unread for the rest.
func (s *Service) appOwnerByName(ctx context.Context, cs kubernetes.Interface, shared *clientBundle, o gitops.Owner, listed bool) (appObject, error) {
	if !inCallerScope(ctx, o.Namespace) {
		return appObject{}, errAppOwnerUnread
	}
	r := &appRead{labels: appPodLabelKeys(s.gitops), track: s.gitops.TrackingAnnotation, left: map[string]map[string]bool{}}
	get := metav1.GetOptions{}
	var err error
	switch o.Group + "/" + o.Kind {
	case "apps/Deployment":
		var v *appsv1.Deployment
		if v, err = cs.AppsV1().Deployments(o.Namespace).Get(ctx, o.Name, get); err == nil {
			r.deployment(v)
		}
	case "apps/StatefulSet":
		var v *appsv1.StatefulSet
		if v, err = cs.AppsV1().StatefulSets(o.Namespace).Get(ctx, o.Name, get); err == nil {
			r.statefulSet(v)
		}
	case "apps/DaemonSet":
		var v *appsv1.DaemonSet
		if v, err = cs.AppsV1().DaemonSets(o.Namespace).Get(ctx, o.Name, get); err == nil {
			r.daemonSet(v)
		}
	case "apps/ReplicaSet":
		var v *appsv1.ReplicaSet
		if v, err = cs.AppsV1().ReplicaSets(o.Namespace).Get(ctx, o.Name, get); err == nil {
			r.add(r.object("apps", "ReplicaSet", &v.ObjectMeta), nil)
		}
	case "batch/Job":
		var v *batchv1.Job
		if v, err = cs.BatchV1().Jobs(o.Namespace).Get(ctx, o.Name, get); err == nil {
			r.job(v)
		}
	case "batch/CronJob":
		var v *batchv1.CronJob
		if v, err = cs.BatchV1().CronJobs(o.Namespace).Get(ctx, o.Name, get); err == nil {
			r.cronJob(v)
		}
	case "argoproj.io/Rollout":
		match, merr := s.resolveResourceMatch(ctx, "rollouts.argoproj.io")
		dyn := s.dynamicCtx(ctx)
		if shared != nil {
			if dyn = shared.listDynamic; dyn == nil {
				dyn = shared.dynamic
			}
		}
		if merr != nil || dyn == nil {
			return appObject{}, errAppOwnerUnread
		}
		if !listed {
			u, gerr := dyn.Resource(match.gvr).Namespace(o.Namespace).Get(ctx, o.Name, get)
			if err = gerr; err == nil {
				r.rollout(u)
			}
			break
		}
		l, lerr := dyn.Resource(match.gvr).Namespace(o.Namespace).List(ctx, metav1.ListOptions{FieldSelector: "metadata.name=" + o.Name})
		switch err = lerr; {
		case err != nil:
		case len(l.Items) == 0:
			err = apierrors.NewNotFound(match.gvr.GroupResource(), o.Name)
		default:
			r.rollout(&l.Items[0])
		}
	default:
		return appObject{}, errAppOwnerUnread
	}
	switch {
	case err != nil:
		return appObject{}, err
	case len(r.objects) != 1 || r.objects[0].Name != o.Name:
		return appObject{}, errAppOwnerUnread
	}
	return *r.objects[0], nil
}

// fetchAppOwners is a table that holds, beside what t does, the owners in want and theirs. One that is not there is
// noted as gone; one that could not be read stays Not read until the table is read again.
func (s *Service) fetchAppOwners(ctx context.Context, t *appTable, want []gitops.Owner) *appTable {
	next := t.clone()
	cs := s.clientsetCtx(ctx)
	var mu sync.Mutex
	var found []appObject
	asked := map[gitops.Owner]bool{}
	for len(want) > 0 {
		for _, p := range want {
			asked[p] = true
		}
		sideBySide(len(want), func(i int) {
			p := want[i]
			var o appObject
			at, err := s.appTables.now(), errAppOwnerUnread
			if cs != nil {
				o, err = s.ownerByName(ctx, cs, t.by, p)
			}
			mu.Lock()
			defer mu.Unlock()
			switch {
			case apierrors.IsNotFound(err):
				next.gone[p] = at
			case err != nil:
				next.answers[p] = appTableNotRead
			default:
				delete(next.gone, p)
				found = append(found, o)
			}
		})
		var more []gitops.Owner
		for _, o := range found {
			for _, p := range o.owners {
				if _, held := next.answers[p]; !held && !asked[p] && !next.goneFor(p, o.created.Unix()) && tableKind(p.Group, p.Kind) && next.read(p.Kind, p.Namespace) {
					asked[p] = true
					more = append(more, p)
				}
			}
		}
		want = more
	}
	x := newAppIndex(s.gitops, func(group, kind, ns string) bool { return tableKind(group, kind) && next.read(kind, ns) })
	for _, o := range found {
		x.add(o)
	}
	for _, o := range found {
		for _, p := range o.owners {
			next.feed(x, p, o.created.Unix())
		}
	}
	for _, o := range found {
		app, answer := x.app(o)
		next.set(appObjectKey(o), app, answer)
	}
	for key, set := range x.claims {
		next.claims[key] = set
	}
	return next
}
