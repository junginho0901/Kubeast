package k8s

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sort"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// GetAPIResources returns all available API resources in the cluster, cached for 60 seconds.
func (s *Service) GetAPIResources(ctx context.Context) ([]metav1.APIResourceList, error) {
	lists, _, err := s.apiResources(ctx)
	return lists, err
}

// apiResources is GetAPIResources with the time its lists were read from the cluster.
func (s *Service) apiResources(ctx context.Context) ([]metav1.APIResourceList, time.Time, error) {
	d, err := s.discover(ctx)
	return d.lists, d.read, err
}

// discover is the cluster's discovery as apiResources keeps it: the last read while it stands, otherwise a new one.
func (s *Service) discover(ctx context.Context) (discovered, error) {
	cid := ctxClusterID(ctx)
	s.apiResourcesMu.RLock()
	if cached := s.apiResourcesCache[cid]; cached != nil && !s.apiResourcesAgain[cid] && time.Since(s.apiResourcesAt[cid]) < apiResourcesTTL {
		d := discovered{cached, s.apiResourcesRead[cid], s.apiResourcesFailed[cid]}
		s.apiResourcesMu.RUnlock()
		return d, nil
	}
	s.apiResourcesMu.RUnlock()

	// One read per cluster at a time, outside the lock: a cluster slow to answer discovery kept every cluster's
	// requests waiting on it (TestOneClustersSlowDiscoveryKeepsNoOtherClusterWaiting).
	v, err, _ := s.apiResourcesSF.Do(string(cid), func() (interface{}, error) {
		s.apiResourcesMu.RLock()
		cached, at, read, failed, gen := s.apiResourcesCache[cid], s.apiResourcesAt[cid], s.apiResourcesRead[cid], s.apiResourcesFailed[cid], s.apiResourcesGen
		again := s.apiResourcesAgain[cid]
		s.apiResourcesMu.RUnlock()
		if cached != nil && !again && time.Since(at) < apiResourcesTTL {
			return discovered{cached, read, failed}, nil
		}
		dc := s.discoveryCtx(ctx)
		if dc == nil {
			return nil, errNotLoaded
		}
		// one read per cluster kept for everyone for apiResourcesTTL: asked as Kubeast itself
		groups, lists, err := discovery.ToDiscoveryInterfaceWithContext(dc).ServerGroupsAndResourcesWithContext(auth.AsKubeast(carryClusterCalls(context.Background(), ctx)))
		// One aggregated API that does not answer leaves the others known, as kubectl goes on with them. A short cache:
		// the kinds of that API come back when it does.
		partial := discovery.IsGroupDiscoveryFailedError(err)
		// answered or not, the read a miss asked for is done: lists kept from before stand for the rest of their time
		if err != nil && !partial {
			s.apiResourcesMu.Lock()
			delete(s.apiResourcesAgain, cid)
			s.apiResourcesMu.Unlock()
			slog.Warn("API resources were not read", "cluster", cid, "error", err)
			return nil, fmt.Errorf("discover API resources: %w", err)
		}
		result := discovered{lists: preferredFirst(groups, lists), read: time.Now()}
		if partial {
			slog.Warn("some API groups are not answering", "cluster", cid, "err", err)
			var failedErr *discovery.ErrGroupDiscoveryFailed
			if errors.As(err, &failedErr) {
				for gv := range failedErr.Groups {
					result.failed = append(result.failed, gv.Group)
				}
			}
		}
		s.apiResourcesMu.Lock()
		defer s.apiResourcesMu.Unlock()
		// under the lock that keeps the new lists: a miss in between would have them read once more
		delete(s.apiResourcesAgain, cid)
		// lists read from a bundle that was replaced meanwhile are not kept
		if gen != s.apiResourcesGen {
			return result, nil
		}
		if s.apiResourcesCache == nil {
			s.apiResourcesCache = map[cluster.ID][]metav1.APIResourceList{}
			s.apiResourcesAt = map[cluster.ID]time.Time{}
			s.apiResourcesRead = map[cluster.ID]time.Time{}
		}
		if s.apiResourcesFailed == nil {
			s.apiResourcesFailed = map[cluster.ID][]string{}
		}
		s.apiResourcesCache[cid] = result.lists
		s.apiResourcesRead[cid] = result.read
		s.apiResourcesFailed[cid] = result.failed
		s.apiResourcesAt[cid] = result.read
		if partial {
			s.apiResourcesAt[cid] = result.read.Add(-apiResourcesTTL + apiResourcesPartialTTL)
		}
		return result, nil
	})
	if err != nil {
		return discovered{}, err
	}
	return v.(discovered), nil
}

// discovered is one read of a cluster's API resources, when it was read, and the API groups it names that did not
// answer (an aggregated API registered whose server is down: in the group list, its resources not read).
type discovered struct {
	lists  []metav1.APIResourceList
	read   time.Time
	failed []string
}

// servesGroup says whether this discovery read serves an API group: the read lists it, or names it as not answering
// (registered, its server down).
func (d discovered) servesGroup(group string) bool {
	if slices.Contains(d.failed, group) {
		return true
	}
	for _, l := range d.lists {
		if gv, err := schema.ParseGroupVersion(l.GroupVersion); err == nil && gv.Group == group {
			return true
		}
	}
	return false
}

// lastDiscovery is the cluster's last discovery read while it is younger than apiResourcesTTL, partial or not.
func (s *Service) lastDiscovery(cid cluster.ID) (discovered, bool) {
	s.apiResourcesMu.RLock()
	defer s.apiResourcesMu.RUnlock()
	lists, read := s.apiResourcesCache[cid], s.apiResourcesRead[cid]
	if lists == nil || time.Since(read) >= apiResourcesTTL {
		return discovered{}, false
	}
	return discovered{lists, read, s.apiResourcesFailed[cid]}, true
}

const (
	apiResourcesTTL        = 60 * time.Second
	apiResourcesPartialTTL = 10 * time.Second
	// Lists older than this that lack what a request names are read again, as kubectl's discovery mapper reads again on
	// a miss (client-go restmapper DeferredDiscoveryRESTMapper): a CRD created since is found at once, and requests
	// naming a type no API serves read discovery at most once a second per cluster.
	apiResourcesMissTTL = time.Second
)

// newerAPIResources is asked when the lists read at read lack what a request names. It says whether there are newer
// lists to look in: read since by another request, or marked here so the next read asks the cluster.
func (s *Service) newerAPIResources(ctx context.Context, read time.Time) bool {
	cid := ctxClusterID(ctx)
	s.apiResourcesMu.Lock()
	defer s.apiResourcesMu.Unlock()
	last := s.apiResourcesRead[cid]
	if last.After(read) {
		return true
	}
	if time.Since(last) < apiResourcesMissTTL || s.discoveryCtx(ctx) == nil {
		return false
	}
	if s.apiResourcesAgain == nil {
		s.apiResourcesAgain = map[cluster.ID]bool{}
	}
	s.apiResourcesAgain[cid] = true
	return true
}

// preferredFirst orders discovery lists as kubectl's RESTMapper ranks them (client-go restmapper.NewDiscoveryRESTMapper):
// core v1 first, then the groups in the order discovery names them, each group's preferred version before its other
// versions in the group's own order. Aggregated discovery gives the lists in no fixed order, and the first match wins in
// matchResource; a list of a version the groups do not name goes last, by group/version.
func preferredFirst(groups []*metav1.APIGroup, lists []*metav1.APIResourceList) []metav1.APIResourceList {
	byVersion := make(map[string]*metav1.APIResourceList, len(lists))
	for _, list := range lists {
		if list != nil {
			byVersion[list.GroupVersion] = list
		}
	}
	result := make([]metav1.APIResourceList, 0, len(byVersion))
	take := func(groupVersion string) {
		if list, ok := byVersion[groupVersion]; ok {
			result = append(result, *list)
			delete(byVersion, groupVersion)
		}
	}
	take("v1")
	for _, g := range groups {
		if g == nil {
			continue
		}
		take(g.PreferredVersion.GroupVersion)
		for _, v := range g.Versions {
			take(v.GroupVersion)
		}
	}
	rest := make([]string, 0, len(byVersion))
	for groupVersion := range byVersion {
		rest = append(rest, groupVersion)
	}
	sort.Strings(rest)
	for _, groupVersion := range rest {
		take(groupVersion)
	}
	return result
}

// ResourceServed reports whether the request's cluster serves resource in
// group (any version) — false when its CRD is not installed. A discovery
// failure counts as served, so the caller lists as it would without the check,
// and so does a group that is registered and does not answer: whether it has the
// resource is not known.
func (s *Service) ResourceServed(ctx context.Context, group, resource string) bool {
	d, err := s.discover(ctx)
	if err != nil {
		return true
	}
	for _, l := range d.lists {
		gv, err := schema.ParseGroupVersion(l.GroupVersion)
		if err != nil || gv.Group != group {
			continue
		}
		for _, r := range l.APIResources {
			if r.Name == resource {
				return true
			}
		}
	}
	return slices.Contains(d.failed, group)
}

// ResolveResource resolves a resource type string to a GroupVersionResource.
// It accepts formats like: "pods", "deployments.apps", "gateways.gateway.networking.k8s.io"
func (s *Service) ResolveResource(ctx context.Context, resourceType string) (schema.GroupVersionResource, bool, error) {
	m, err := s.resolveResourceMatch(ctx, resourceType)
	return m.gvr, m.namespaced, err
}

// ResourceScope says whether a resource type is namespaced and whether it is the Namespace kind. A type that does not
// resolve counts as namespaced, the side that has to name a namespace.
func (s *Service) ResourceScope(ctx context.Context, resourceType string) (namespaced, isNamespace bool) {
	m, err := s.resolveResourceMatch(ctx, resourceType)
	if err != nil {
		return true, false
	}
	return m.namespaced, isNamespaceKind(m.gvr)
}

// ResourceKind is the kind of the resource a resource type string resolves to
// ("horizontalpodautoscalers" → "HorizontalPodAutoscaler").
func (s *Service) ResourceKind(ctx context.Context, resourceType string) (string, error) {
	m, err := s.resolveResourceMatch(ctx, resourceType)
	return m.kind, err
}

// ResolveKind resolves an object's apiVersion and kind to the resource that
// serves it in exactly that group and version.
func (s *Service) ResolveKind(ctx context.Context, apiVersion, kind string) (schema.GroupVersionResource, bool, error) {
	gv, err := schema.ParseGroupVersion(apiVersion)
	if err != nil {
		return schema.GroupVersionResource{}, false, badInput("%v", err)
	}
	lists, read, err := s.apiResources(ctx)
	if err != nil {
		return schema.GroupVersionResource{}, false, err
	}
	if gvr, namespaced, ok := kindIn(lists, gv, kind); ok {
		return gvr, namespaced, nil
	}
	if s.newerAPIResources(ctx, read) {
		if lists, _, err = s.apiResources(ctx); err != nil {
			return schema.GroupVersionResource{}, false, err
		}
		if gvr, namespaced, ok := kindIn(lists, gv, kind); ok {
			return gvr, namespaced, nil
		}
	}
	// kubectl's words for a kind discovery does not list, then what it suggests
	return schema.GroupVersionResource{}, false, badInput("no matches for kind %q in version %q on this cluster (ensure CRDs are installed first)", kind, apiVersion)
}

func kindIn(lists []metav1.APIResourceList, gv schema.GroupVersion, kind string) (schema.GroupVersionResource, bool, bool) {
	for _, l := range lists {
		if l.GroupVersion != gv.String() {
			continue
		}
		for _, r := range l.APIResources {
			if r.Kind == kind && !strings.Contains(r.Name, "/") {
				return gv.WithResource(r.Name), r.Namespaced, true
			}
		}
	}
	return schema.GroupVersionResource{}, false, false
}

type resourceMatch struct {
	gvr        schema.GroupVersionResource
	namespaced bool
	kind       string
}

// errResourceTypeNotServed: discovery answered and no resource goes by that name.
var errResourceTypeNotServed = errors.New("not found")

func (s *Service) resolveResourceMatch(ctx context.Context, resourceType string) (resourceMatch, error) {
	lists, read, err := s.apiResources(ctx)
	if err != nil {
		return resourceMatch{}, err
	}
	m, err := matchResource(lists, resourceType)
	if errors.Is(err, errResourceTypeNotServed) && s.newerAPIResources(ctx, read) {
		if lists, _, err = s.apiResources(ctx); err != nil {
			return resourceMatch{}, err
		}
		return matchResource(lists, resourceType)
	}
	return m, err
}

// matchResource finds a resource type in lists ordered by preferredFirst as kubectl's mapper finds it (cli-runtime
// Builder.mappingFor over client-go's shortcut expander and PriorityRESTMapper): a plural or singular name in any group
// first, then a short name, each the first in that order. Kubeast also takes a kind after both, which kubectl reads only
// in the core group; subresources are never a match. A ".group" after the name keeps to that group.
func matchResource(lists []metav1.APIResourceList, resourceType string) (resourceMatch, error) {
	parts := strings.SplitN(resourceType, ".", 2)
	searchName := strings.ToLower(parts[0])
	searchGroup := ""
	if len(parts) > 1 {
		searchGroup = parts[1]
	}
	byName := func(r metav1.APIResource) bool {
		singular := r.SingularName
		if singular == "" {
			// a server that lists no singular: client-go guesses the lower-case kind
			singular = r.Kind
		}
		return strings.ToLower(r.Name) == searchName || strings.ToLower(singular) == searchName
	}
	byShortName := func(r metav1.APIResource) bool {
		for _, sn := range r.ShortNames {
			if strings.ToLower(sn) == searchName {
				return true
			}
		}
		return false
	}
	byKind := func(r metav1.APIResource) bool { return strings.ToLower(r.Kind) == searchName }
	for _, matches := range []func(metav1.APIResource) bool{byName, byShortName, byKind} {
		for _, list := range lists {
			gv, err := schema.ParseGroupVersion(list.GroupVersion)
			if err != nil || (searchGroup != "" && gv.Group != searchGroup) {
				continue
			}
			for _, r := range list.APIResources {
				if strings.Contains(r.Name, "/") || !matches(r) {
					continue
				}
				return resourceMatch{gvr: gv.WithResource(r.Name), namespaced: r.Namespaced, kind: r.Kind}, nil
			}
		}
	}
	return resourceMatch{}, fmt.Errorf("resource type %q %w", resourceType, errResourceTypeNotServed)
}

// GetAPIResourcesFlat returns all API resources as a flat list of maps.
func (s *Service) GetAPIResourcesFlat(ctx context.Context) ([]map[string]interface{}, error) {
	lists, err := s.GetAPIResources(ctx)
	if err != nil {
		return nil, err
	}

	var result []map[string]interface{}
	for _, list := range lists {
		gv, parseErr := schema.ParseGroupVersion(list.GroupVersion)
		if parseErr != nil {
			continue
		}
		for _, r := range list.APIResources {
			verbs := make([]string, 0, len(r.Verbs))
			for _, v := range r.Verbs {
				verbs = append(verbs, string(v))
			}
			result = append(result, map[string]interface{}{
				"group":       gv.Group,
				"version":     gv.Version,
				"resource":    r.Name,
				"kind":        r.Kind,
				"namespaced":  r.Namespaced,
				"verbs":       verbs,
				"short_names": r.ShortNames,
			})
		}
	}
	return result, nil
}

// GetClusterConfig returns sanitized cluster configuration (no credentials).
func (s *Service) GetClusterConfig(ctx context.Context) (map[string]interface{}, error) {
	result := map[string]interface{}{}

	// Server URL
	if rc := s.restConfigCtx(ctx); rc != nil {
		result["server"] = cluster.WithoutURLUser(rc.Host)
	}

	b := s.bundleForCtx(ctx)
	if b == nil {
		return result, nil
	}
	// Cluster version, the one read kept for everyone
	if sv, err := b.serverVersionInfo(ctx, shownVersionTTL); err == nil {
		result["version"] = map[string]interface{}{
			"major":       sv.Major,
			"minor":       sv.Minor,
			"git_version": sv.GitVersion,
			"git_commit":  sv.GitCommit,
			"build_date":  sv.BuildDate,
			"go_version":  sv.GoVersion,
			"compiler":    sv.Compiler,
			"platform":    sv.Platform,
		}
	}

	// API groups
	groups, err := discovery.ToDiscoveryInterfaceWithContext(b.discovery).ServerGroupsWithContext(ctx)
	if err == nil {
		groupNames := make([]string, 0, len(groups.Groups))
		for _, g := range groups.Groups {
			if g.Name == "" {
				groupNames = append(groupNames, "core")
			} else {
				groupNames = append(groupNames, g.Name)
			}
		}
		result["api_groups"] = groupNames
	}

	return result, nil
}

// APIGroupsNotAnswering is the registered groups the cluster's last discovery read had no answer from.
func (s *Service) APIGroupsNotAnswering(ctx context.Context) []string {
	d, err := s.discover(ctx)
	if err != nil {
		return nil
	}
	return d.failed
}
