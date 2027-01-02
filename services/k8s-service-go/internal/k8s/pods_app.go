// pods_app.go keeps one application's pods of a Pods page, by the table of app_table.go.

package k8s

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// The values of app= beside an application's key, as the Resource Graph names them.
const (
	appKeyNone    = "(none)"
	appKeyNotRead = "(not read)"
)

// appPodSeen is the pods one answer covers: those of one key, apart for those made since an owner of theirs was found
// to be gone.
type appPodSeen struct {
	appPodKey
	since bool
}

// podApps finds the application of pod rows by one table. One goroutine uses it.
type podApps struct {
	table   *appTable
	index   *appIndex
	labels  []string
	track   string
	seen    map[appPodSeen]appResult
	missing func(gitops.Owner)
}

func (s *Service) newPodApps(t *appTable, missing func(gitops.Owner)) *podApps {
	return &podApps{table: t, labels: appPodLabelKeys(s.gitops), track: s.gitops.TrackingAnnotation, seen: map[appPodSeen]appResult{},
		missing: missing,
		index:   newAppIndex(s.gitops, func(group, kind, ns string) bool { return tableKind(group, kind) && t.read(kind, ns) })}
}

// deploymentOfSet is the Deployment the name of k's ReplicaSet says, if it says one.
func deploymentOfSet(k appPodKey) (gitops.Owner, bool) {
	return gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: k.namespace, Name: k.deployment},
		k.group == "apps" && k.kind == "ReplicaSet" && k.deployment != ""
}

// owner is the owner that covers the pods of k, one of them made at made: a ReplicaSet's Deployment where its name says
// one.
func (p *podApps) owner(k appPodKey, made int64) *gitops.Owner {
	if k.kind == "" {
		return nil
	}
	owner := gitops.Owner{Group: k.group, Kind: k.kind, Namespace: k.namespace, Name: k.owner}
	if d, ok := deploymentOfSet(k); ok {
		_, hasDeployment := p.table.answers[d]
		_, hasSet := p.table.answers[owner]
		_, gone := p.table.gone[d]
		if hasDeployment || gone && !p.table.goneFor(d, made) || !gone && !hasSet && p.table.read("Deployment", k.namespace) {
			return &d
		}
	}
	return &owner
}

// madeSinceGone reports whether a pod of k made at made is newer than the look that found an owner of k gone.
func (p *podApps) madeSinceGone(k appPodKey, made int64) bool {
	if len(p.table.gone) == 0 || k.kind == "" {
		return false
	}
	owners := []gitops.Owner{{Group: k.group, Kind: k.kind, Namespace: k.namespace, Name: k.owner}}
	if d, ok := deploymentOfSet(k); ok {
		owners = append(owners, d)
	}
	return slices.ContainsFunc(owners, func(o gitops.Owner) bool {
		_, gone := p.table.gone[o]
		return gone && !p.table.goneFor(o, made)
	})
}

// of is the application of the pods of k, one of them named name and made at made (in seconds).
func (p *podApps) of(k appPodKey, name string, made int64) appResult {
	seen := appPodSeen{k, p.madeSinceGone(k, made)}
	if r, ok := p.seen[seen]; ok {
		return r
	}
	owner := p.owner(k, made)
	if owner != nil && p.table.feed(p.index, *owner, made) && p.missing != nil {
		p.missing(*owner)
	}
	app, answer := p.index.app(appPodObject(k, name, p.track, owner))
	r := appResult{app, answer}
	p.seen[seen] = r
	return r
}

// filterKey is the value of app= that r answers to.
func (r appResult) filterKey() string {
	switch r.answer {
	case appNone:
		return appKeyNone
	case appNotRead:
		return appKeyNotRead
	}
	return r.app.Key
}

// appPodPageJSON is GetPodPageJSON of a query with an application. The table is found before a place for pod rows is
// taken, and the owners it lacks are read after the place is given back.
func (s *Service) appPodPageJSON(ctx context.Context, q PodPageQuery) ([]byte, error) {
	chosen := sortedNames(q.chosenNamespaces())
	if _, err := callerNamespacesIn(ctx, chosen); err != nil {
		return nil, err
	}
	namespace := ""
	if len(chosen) == 1 {
		namespace = chosen[0]
	}
	deadline := s.appTableDeadline()
	return againIfChanged(func() ([]byte, error) { return s.appPodPageOnce(ctx, q, chosen, namespace, deadline) })
}

func (s *Service) appPodPageOnce(ctx context.Context, q PodPageQuery, chosen []string, namespace string, deadline time.Time) ([]byte, error) {
	// what only the filter needs waits behind the screens on the line to the cluster; the pod rows do not
	asked := behind(ctx, turnBehind)
	table, key, view, err := s.appTableOf(asked, namespace, q.AppRefresh, deadline)
	if err != nil {
		return nil, err
	}
	// The revision is the rows' and the table's: another table leaves no revision current. It is in the share key, so a
	// shared answer is one table's: without the number here one person's pods would answer another's.
	suffix := ".a" + strconv.FormatUint(table.id, 36)
	seen, ok := strings.CutSuffix(q.Revision, suffix)
	if !ok {
		seen = ""
	}
	set, err := s.callerPodRowsIn(ctx, chosen, seen, true)
	if err != nil {
		return nil, err
	}
	if set.revision != "" {
		set.revision += suffix
	}
	defer s.fetchPending(asked, key, namespace)
	filtered := func(q PodPageQuery) PodPageQuery {
		apps := s.newPodApps(table, func(o gitops.Owner) { s.appTables.want(key, table, o) })
		q.appKeep = func(r *podRow) bool {
			return apps.of(appPodKeyOf(r, apps.labels), r.name, r.created).filterKey() == q.App
		}
		return q
	}
	var out []byte
	if set.ci == nil {
		out = ownPodAnswer(set, func() any { return podPageOf(set, filtered(q), s.podNow()) })
	} else {
		out, err = s.sharedPodAnswer(ctx, &set.ci.answers.page, podPageShareKey(set, q), set.ci.podRows, func(rows []*podRow, rev string, now time.Time) any {
			page := podPageFrom(rows, rev, "index", filtered(q), now)
			page.ReadAt = set.readAt
			return page
		})
		if err != nil {
			return nil, err
		}
	}
	// asked after the wait for a place of pod rows
	if err := unchangedSince(asked, view); err != nil {
		return nil, err
	}
	return out, nil
}
