package k8s

import (
	"context"

	authorizationv1 "k8s.io/api/authorization/v1"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
)

// A list screen's read of a kind whose live lists share a watch (features.sharedWatch.listReads) is read once as
// kubeast:cache for everyone asking it at one moment who may list it: the handler that reads it for a person runs once
// on a context of SharedListReader, whose reads of the cluster go out through the bundle's kubeast:cache client, and
// each person passes SharedListAccess first. The handler's side is internal/handler SharedList.

// Why a person's list read is not one read for everyone: the reasons SharedListAccess gives, one word each.
const (
	ListNoIdentity = "identity"  // requests do not go out as the person here, or the cluster has no kubeast:cache client
	ListNoPerson   = "person"    // no signed-in person in the request
	ListRecorded   = "recorded"  // a recorded AI tool call, whose cluster requests are listed as the person's own
	ListScope      = "scope"     // every namespace, or a kind of no namespace, asked by a grant limited to namespaces
	ListProtected  = "protected" // the guarded namespaces' rule refuses the person the read
	ListRefused    = "refused"   // the cluster answered the person may not list the kind there
	ListUnsure     = "unsure"    // the question could not be answered
)

// sharedListRefusal is protectedns.Namespaces.Refusal; tests give one that refuses reads.
var sharedListRefusal = protectedns.Namespaces.Refusal

// readsAsCacheKey marks a context of SharedListReader.
type readsAsCacheKey struct{}

// SharedListAccess says why the person in ctx may not be answered with the list of resource (of API group group) in
// namespace on the cluster in ctx read once as kubeast:cache, or "" when they may: requests go out as the person and the
// cluster has the kubeast:cache client, the request is a person's and no recorded AI tool call, a read of every namespace
// or of a kind of no namespace comes from a grant that reaches the whole cluster, the guarded namespaces' rule refuses
// the person nothing there, and the cluster answers, asked as the person, that they may list it there — the answer the
// shared watches' check of that person keeps up to a minute (strictAnswer, never a group's). An answer not known is a
// no.
func (s *Service) SharedListAccess(ctx context.Context, group, resource, namespace string) string {
	return s.sharedListAccess(ctx, group, resource, namespace, false)
}

// SharedListAccessAgain is SharedListAccess asking the cluster again, without the answer kept: for a person's own read
// the cluster refused, to tell a grant taken away from a fault.
func (s *Service) SharedListAccessAgain(ctx context.Context, group, resource, namespace string) string {
	return s.sharedListAccess(ctx, group, resource, namespace, true)
}

// FirstRowsAccess is SharedListAccess for the live lists' first rows, and the grant generation to hold the answer to:
// the first rows go only while the cluster's RBAC watch is in step (else ListUnsure, the person reads the list), and the
// generation is read once the watch is in step and before the access is asked, so a drop that names the person between
// that and the send is found by GrantChangedSince. A change of roles heard and not yet acted on leaves the access unsure.
func (s *Service) FirstRowsAccess(ctx context.Context, group, resource, namespace string) (why string, gen uint64) {
	b := s.bundleForCtx(ctx)
	g := s.grantWatchFor(ctx, b)
	synced := g != nil && g.waitSynced(ctx, grantSyncWait)
	gen = s.GrantsGeneration(ctx)
	why = s.SharedListAccess(ctx, group, resource, namespace)
	if why == "" && (!synced || s.rolesUnapplied(b)) {
		why = ListUnsure
	}
	return why, gen
}

func (s *Service) sharedListAccess(ctx context.Context, group, resource, namespace string, fresh bool) string {
	b := s.bundleForCtx(ctx)
	if b == nil || !impersonationEnabled || b.cacheConfig == nil || b.listClient == nil || b.listDynamic == nil || b.authz == nil {
		return ListNoIdentity
	}
	s.grantWatchFor(ctx, b)
	p, ok := auth.FromContext(ctx)
	if !ok || p.UserID == "" {
		return ListNoPerson
	}
	if accesstrail.FromContext(ctx) != nil {
		return ListRecorded
	}
	id := string(ctxClusterID(ctx))
	if namespace == "" && len(p.Namespaces[id]) > 0 {
		return ListScope
	}
	rules := b.protected.get()
	act := protectedns.ActOf(group, "list", resource, "")
	guarded := []string{namespace}
	if namespace == "" {
		guarded = []string{rules.Install, rules.NodeShell}
	}
	for _, ns := range guarded {
		if sharedListRefusal(rules, p, id, ns, act) != nil {
			return ListProtected
		}
	}
	// the answer the shared watches ask of the same person, kind and place (strictAnswer), so a list already open there
	// asks nothing more
	allowed, _, err := s.strictAnswer(ctx, b, authorizationv1.ResourceAttributes{Verb: "list", Group: group, Resource: resource, Namespace: namespace}, fresh)
	switch {
	case err != nil:
		return ListUnsure
	case !allowed:
		return ListRefused
	}
	return ""
}

// ForgetSharedListAccess drops the answer kept for the person in ctx to whether they may list resource (of API group
// group) in namespace on the cluster in ctx, after the cluster refused their own read of it: the answer SharedListAccess
// and the shared live lists' joins (SharedReadAnswer, its list question) read, under one key (strictAnswerKey). The
// next of either asks the cluster again, so a person whose grant was taken away is not answered from a shared read on
// the answer kept from before. The live lists already on a hub keep their own end and are asked again by its sweep.
func (s *Service) ForgetSharedListAccess(ctx context.Context, group, resource, namespace string) {
	_, key := s.strictAnswerKey(ctx, authorizationv1.ResourceAttributes{Verb: "list", Group: group, Resource: resource, Namespace: namespace})
	if s.accessAnswers.forget(key) {
		accessAnswersDropped.WithLabelValues(droppedRefused).Inc()
	}
}

// SharedListReader is the one place a request's reads change identity: the context it gives names no person, and the
// reads of the cluster made with it go out through the cluster's kubeast:cache client (clientsetCtx), or its list-only
// dynamic client (listDynamicCtx) — one read whose answer everyone SharedListAccess let in is given. Only the shared
// list reads call it (TestOnlyTheSharedListReadsReadAsKubeastCache).
func (s *Service) SharedListReader(ctx context.Context) context.Context {
	ctx = context.WithValue(ctx, auth.TokenPayloadContextKey(), nil)
	return context.WithValue(ctx, readsAsCacheKey{}, true)
}

// readsAsCache says whether ctx is SharedListReader's.
func readsAsCache(ctx context.Context) bool {
	as, _ := ctx.Value(readsAsCacheKey{}).(bool)
	return as
}
