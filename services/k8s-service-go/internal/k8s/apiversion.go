package k8s

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// resolvedResource is what API discovery says about one resource of a group:
// the version it is served under, its kind and whether it is namespaced.
type resolvedResource struct {
	GVR        schema.GroupVersionResource
	Kind       string
	Namespaced bool
}

type resolvedEntry struct {
	res resolvedResource
	ok  bool
	err error // discovery did not answer: not the same as not served
	at  time.Time
}

// negativeResolveTTL bounds how long "this cluster does not serve the resource"
// is remembered, so a CRD installed later shows up without a restart.
const negativeResolveTTL = 60 * time.Second

// failedResolveTTL is how long a discovery that failed is remembered.
const failedResolveTTL = 5 * time.Second

// resolveResource finds the version under which the cluster serves
// group/resource, through API discovery: the group's versions are tried in the
// server's preferred order and the first one listing the resource wins. The
// same group can serve different kinds under different versions (Gateway API:
// gateways v1, referencegrants v1beta1; resource.k8s.io: v1 since 1.34), which
// is why the lookup is per resource rather than per group. Positive answers
// are cached per cluster until the kubeconfig is reloaded; negative ones for
// negativeResolveTTL.
func (s *Service) resolveResource(ctx context.Context, group, resource string) (resolvedResource, bool) {
	key := string(ctxClusterID(ctx)) + "|" + group + "/" + resource
	if e, hit := s.rememberedResource(key); hit {
		return e.res, e.ok
	}
	// One question per resource at a time, and those who waited take the kept answer. It runs to its end as the
	// discovery does, so no caller's cancel reads as "not served".
	e, _, err := s.resolveReads.Do(context.WithoutCancel(ctx), key, func(ctx context.Context) (resolvedEntry, error) {
		if e, hit := s.rememberedResource(key); hit {
			return e, nil
		}
		return s.askResource(ctx, key, group, resource), nil
	})
	if err != nil {
		slog.Warn("api resource lookup", "cluster", ctxClusterID(ctx), "group", group, "resource", resource, "err", err)
	}
	return e.res, e.ok
}

// rememberedResource is the kept answer for key while it holds.
func (s *Service) rememberedResource(key string) (resolvedEntry, bool) {
	s.resolveMu.RLock()
	e, hit := s.resolveCache[key]
	s.resolveMu.RUnlock()
	ttl := negativeResolveTTL
	if e.err != nil {
		ttl = failedResolveTTL
	}
	return e, hit && (e.ok || time.Since(e.at) < ttl)
}

// askResource asks the cluster about group/resource and keeps the answer.
func (s *Service) askResource(ctx context.Context, key, group, resource string) resolvedEntry {
	res, ok, err := s.discoverResource(ctx, group, resource)

	s.resolveMu.Lock()
	if s.resolveCache == nil {
		s.resolveCache = map[string]resolvedEntry{}
	}
	e := resolvedEntry{res: res, ok: ok, err: err, at: time.Now()}
	s.resolveCache[key] = e
	s.resolveMu.Unlock()
	if ok {
		slog.Info("api version resolved", "cluster", ctxClusterID(ctx), "group", group, "resource", resource, "version", res.GVR.Version)
	} else {
		// every built-in / configured policy kind is probed on a cluster that lacks it: keep that quiet
		slog.Debug("api resource not served", "cluster", ctxClusterID(ctx), "group", group, "resource", resource)
	}
	return e
}

// resolveError is why the last lookup of group/resource could not tell whether it is served; nil when it could.
func (s *Service) resolveError(ctx context.Context, group, resource string) error {
	s.resolveMu.RLock()
	defer s.resolveMu.RUnlock()
	return s.resolveCache[string(ctxClusterID(ctx))+"|"+group+"/"+resource].err
}

func (s *Service) discoverResource(ctx context.Context, group, resource string) (resolvedResource, bool, error) {
	// Outside the people's queue (ownDiscovery): many requests wait on this one answer.
	dc := s.ownDiscoveryCtx(ctx)
	if dc == nil {
		return resolvedResource{}, false, nil
	}
	// resolveCache keeps the answer per cluster for everyone: asked as Kubeast itself
	disc, own := discovery.ToDiscoveryInterfaceWithContext(dc), auth.AsKubeast(carryClusterCalls(context.Background(), ctx))
	groups, err := disc.ServerGroupsWithContext(own)
	if err != nil || groups == nil {
		return resolvedResource{}, false, fmt.Errorf("API discovery did not answer: %w", cmp.Or(err, errors.New("no groups")))
	}
	for _, g := range groups.Groups {
		if g.Name != group {
			continue
		}
		versions := make([]string, 0, len(g.Versions)+1)
		if g.PreferredVersion.Version != "" {
			versions = append(versions, g.PreferredVersion.Version)
		}
		for _, v := range g.Versions {
			if v.Version != g.PreferredVersion.Version {
				versions = append(versions, v.Version)
			}
		}
		var failed error
		for _, v := range versions {
			list, err := disc.ServerResourcesForGroupVersionWithContext(own, schema.GroupVersion{Group: group, Version: v}.String())
			if err != nil || list == nil {
				if err != nil && !apierrors.IsNotFound(err) {
					failed = fmt.Errorf("API discovery of %s/%s did not answer: %w", group, v, err)
				}
				continue
			}
			for _, r := range list.APIResources {
				if r.Name == resource {
					return resolvedResource{
						GVR:        schema.GroupVersionResource{Group: group, Version: v, Resource: resource},
						Kind:       r.Kind,
						Namespaced: r.Namespaced,
					}, true, nil
				}
			}
		}
		return resolvedResource{}, false, failed
	}
	return resolvedResource{}, false, nil
}

// resolveGVR is resolveResource for callers that only need the GVR.
func (s *Service) resolveGVR(ctx context.Context, group, resource string) (schema.GroupVersionResource, bool) {
	res, ok := s.resolveResource(ctx, group, resource)
	return res.GVR, ok
}

// ResolveGVR is resolveGVR for the live list updates (ws.GVRResolver), so a watch reads the version the list does.
func (s *Service) ResolveGVR(ctx context.Context, group, resource string) (schema.GroupVersionResource, bool) {
	return s.resolveGVR(ctx, group, resource)
}

// forgetResolved drops one answer of the cluster in ctx, for a read its version no longer serves.
func (s *Service) forgetResolved(ctx context.Context, group, resource string) {
	s.resolveMu.Lock()
	delete(s.resolveCache, string(ctxClusterID(ctx))+"|"+group+"/"+resource)
	s.resolveMu.Unlock()
}

// invalidateResolveCache forgets every discovery answer (kubeconfig reload).
func (s *Service) invalidateResolveCache() {
	s.resolveMu.Lock()
	s.resolveCache = map[string]resolvedEntry{}
	s.resolveMu.Unlock()
}
