package k8s

import (
	"context"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// pods/page with passive=1 is the read of a screen that shows many clusters at once: it starts no watch and keeps none
// running, and a list as the caller is bounded, so opening it costs a cluster no more than one look. It answers from
// the informers only when they already run and have synced.

// passivePodPageJSON is GetPodPageJSON of a passive query. A caller's revision is not looked at. Its failures are told
// apart by why the read's context ended, not by the words of the error.
func (s *Service) passivePodPageJSON(ctx context.Context, q PodPageQuery) ([]byte, error) {
	chosen := q.chosenNamespaces()
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, errNotLoaded
	}
	if ci := b.syncedInformers(); ci != nil {
		return s.passiveInformerPage(ctx, b, ci, sortedNames(chosen), q)
	}
	return s.passiveListPage(ctx, b, sortedNames(chosen), q)
}

func (s *Service) passiveInformerPage(ctx context.Context, b *clientBundle, ci *clusterInformers, chosen []string, q PodPageQuery) ([]byte, error) {
	ctx, cancel := context.WithTimeoutCause(ctx, passiveReadWait, ErrPodsSlow)
	defer cancel()
	all, namespaces, err := s.podAccessOfChosen(ctx, b, chosen)
	if err != nil {
		return nil, passiveFailure(ctx, err, ErrPodsSlow)
	}
	set := &podRowSet{revision: ci.podRevision() + "." + accessPrint(all, namespaces), source: "index", ci: ci, all: all, namespaces: namespaces}
	if scope := scopeFromCtx(ctx); len(scope) > 0 && len(chosen) == 0 {
		set.refused = namesNotIn(scope, namespaces)
	}
	accesstrail.Cached(ctx, "pod rows (watched as "+overviewCacheUser+")")
	// everything the build says comes from key, which is all the callers it answers have in common
	key := podPageShareKey(set, q)
	raw, err := s.sharedPodAnswer(ctx, &ci.answers.page, key, ci.peekPodRows, func(rows []*podRow, rev string, now time.Time) any {
		page := podPageFrom(rows, rev, "index", q, now)
		page.Passive = true
		if len(q.chosenNamespaces()) == 0 && !key.All {
			page.NamespacesRead, page.NamespacesRefused = len(key.Namespaces), key.Refused
		}
		return page
	})
	if err != nil {
		return nil, passiveFailure(ctx, err, ErrPodsSlow)
	}
	return raw, nil
}

func (s *Service) passiveListPage(ctx context.Context, b *clientBundle, chosen []string, q PodPageQuery) ([]byte, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	namespaces, err := callerListNamespaces(ctx, chosen)
	if err != nil {
		return nil, err
	}
	release, err := takePassivePlace(ctx, b.id)
	if err != nil {
		return nil, err
	}
	set := &podRowSet{source: "list", release: release}
	defer set.done()

	ctx, end := context.WithCancelCause(ctx)
	defer end(nil)
	ctx, cancel := context.WithTimeoutCause(ctx, passiveReadWait, ErrPodsSlow)
	defer cancel()
	capped := &listCap{max: passivePodCap, single: len(namespaces) <= 1, end: end, over: func(about int) error {
		return &TooManyPodsError{Max: passivePodCap, About: about}
	}}
	var refused []string
	set.rows, err = listPodRowsCapped(ctx, cs.CoreV1(), namespaces, capped, func(namespace string, _ error) { refused = append(refused, namespace) })
	if err == nil && len(chosen) > 1 {
		err = chosenRefusal(refused)
	}
	if err != nil {
		return nil, passiveFailure(ctx, err, ErrPodsSlow)
	}
	page := podPageOf(set, q, s.podNow())
	page.Passive = true
	if len(chosen) == 0 && len(scopeFromCtx(ctx)) > 0 {
		page.NamespacesRead, page.NamespacesRefused = len(namespaces)-len(refused), refused
	}
	return ownPodAnswer(set, func() any { return page }), nil
}
