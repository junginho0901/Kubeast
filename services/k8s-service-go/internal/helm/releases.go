package helm

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// listCacheTTL bounds how stale the release-list response may be. Release
// mutations happen at human timescales (install/upgrade minutes apart),
// so 30s is a good trade between freshness and API pressure.
const listCacheTTL = 30 * time.Second

const (
	// outside the pattern invalidateListCache deletes, which would take the mark with it
	listGenerationKey = "helm|releases-generation"
	// longer than a read of the releases takes
	listGenerationTTL = time.Hour
)

// listCacheKey scopes the cached list by cluster and by the identity the list
// was read as (auth.TokenPayload.CacheIdentity).
func listCacheKey(ctx context.Context, clusterID, namespace, status string) string {
	actor := ""
	if p, ok := auth.FromContext(ctx); ok {
		actor = p.CacheIdentity(clusterID)
	}
	return fmt.Sprintf("helm|releases|%s|%s|%s|%s", clusterID, actor, namespace, status)
}

// ListReleases returns every release known to Helm in the cluster, or in
// the given namespace when non-empty. From the Secrets driver each
// release's newest revision is read from its one Secret (newestSummaries),
// else Helm's List decodes every revision; we still cache it because the
// UI polls the list page.
//
// The status filter is applied before the cache is consulted, as Helm's
// List applies it, so per-status queries are cached under distinct keys.
func (s *Service) ListReleases(ctx context.Context, namespace, status string, force bool) ([]ReleaseSummary, error) {
	if scope := k8s.CallerScope(ctx); namespace == "" && len(scope) > 0 {
		out, err := k8s.FanOutNamespaces(scope, func(ns string) ([]ReleaseSummary, error) {
			return s.ListReleases(ctx, ns, status, force)
		})
		if err != nil {
			return nil, err
		}
		sortReleases(out)
		return out, nil
	}
	// Scope the cache by cluster — otherwise one cluster's release list is served
	// for another (the list page would show the prior cluster's releases after a
	// switch, then 404 on click). force (the page's Refresh) reads the cluster
	// again: a change made outside Kubeast does not clear the cache.
	clusterID := "default"
	if id, ok := cluster.FromContext(ctx); ok && id != "" {
		clusterID = string(id)
	}
	cacheKey := listCacheKey(ctx, clusterID, namespace, status)
	if s.cache != nil && !force {
		var cached []ReleaseSummary
		if s.cache.Get(ctx, cacheKey, &cached) {
			return cached, nil
		}
	}
	generation, markRead := s.listGeneration(ctx)

	// For cluster-wide listing, the Helm SDK requires an action config
	// initialized with an empty namespace AND AllNamespaces=true.
	cfg, err := s.actionConfig(ctx, namespace)
	if err != nil {
		return nil, err
	}

	lister := action.NewList(cfg)
	lister.All = true // include uninstalled-but-kept revisions
	lister.AllNamespaces = namespace == ""
	lister.SetStateMask()

	if status != "" {
		lister.StateMask = parseStateMask(status)
	}

	// Superseded alone is every superseded revision to action.List, not each release's newest: the SDK answers it.
	out, err := []ReleaseSummary(nil), errSDKRead
	if cs, ok := secretsClient(cfg); ok && lister.StateMask != action.ListSuperseded {
		// action.List asks first whether the cluster answers, and gives that error
		if err := cfg.KubeClient.IsReachable(); err != nil {
			return nil, translateSDKError(err)
		}
		out, err = newestSummaries(context.WithoutCancel(ctx), cs, namespace, lister.StateMask)
	}
	if errors.Is(err, errSDKRead) {
		out, err = listedSummaries(lister)
	}
	if err != nil {
		return nil, err
	}

	sortReleases(out)

	// A mark the cache did not read (Redis left out) cannot show an invalidation since: the list is not kept.
	if s.cache != nil && markRead {
		s.cache.Set(ctx, cacheKey, out, listCacheTTL)
		// Checked after the Set: an invalidation later than this check deletes what was just stored, an earlier one is seen.
		if now, read := s.listGeneration(ctx); !read || now != generation {
			s.cache.Delete(ctx, cacheKey)
		}
	}
	return out, nil
}

// listedSummaries is the list through action.List, which decodes every revision of every release to keep the newest.
func listedSummaries(lister *action.List) ([]ReleaseSummary, error) {
	releases, err := lister.Run()
	if err != nil {
		return nil, translateSDKError(err)
	}
	out := make([]ReleaseSummary, 0, len(releases))
	for _, r := range releases {
		out = append(out, toSummary(r))
	}
	return out, nil
}

// listGeneration is the mark of the last invalidation, and whether the cache was read for it. In the cache, so a
// replica's read sees another replica's write.
func (s *Service) listGeneration(ctx context.Context) (string, bool) {
	var generation string
	if s.cache == nil {
		return generation, false
	}
	_, read := s.cache.PeekRead(ctx, listGenerationKey, &generation)
	return generation, read
}

// sortReleases gives a deterministic order: namespace then name. Helm itself returns
// releases in storage-iteration order which is not stable.
func sortReleases(out []ReleaseSummary) {
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
}

// invalidateListCache drops every cached release-list response. Called after
// each rollback, upgrade or uninstall attempt, a failed one too, so the next
// GET sees what the attempt left.
func (s *Service) invalidateListCache(ctx context.Context) {
	if s.cache == nil {
		return
	}
	// A browser that stopped waiting cancels ctx while the write goes on.
	ctx = context.WithoutCancel(ctx)
	// The mark goes first: a read under way that stores its older list after the delete below finds the mark moved.
	s.cache.Mark(ctx, listGenerationKey, strconv.FormatInt(time.Now().UnixNano(), 36), listGenerationTTL)
	s.cache.DeletePattern(ctx, "helm|releases|*")
}

// toSummary extracts the list-view fields from a Helm *release.Release.
// Guard against partial data — the SDK sometimes returns releases whose
// Chart or Info pointer is nil for malformed storage entries.
func toSummary(r *release.Release) ReleaseSummary {
	s := ReleaseSummary{
		Name:      r.Name,
		Namespace: r.Namespace,
		Revision:  r.Version,
	}
	if r.Info != nil {
		s.Status = r.Info.Status.String()
		s.Updated = r.Info.LastDeployed.Time
		if s.Updated.IsZero() {
			s.Updated = r.Info.FirstDeployed.Time
		}
	}
	if r.Chart != nil && r.Chart.Metadata != nil {
		s.Chart = r.Chart.Metadata.Name
		s.ChartVersion = r.Chart.Metadata.Version
		s.AppVersion = r.Chart.Metadata.AppVersion
	}
	return s
}

// parseStateMask turns a status string (possibly comma-separated) into
// the bitmask Helm's lister expects. Unknown tokens are silently ignored
// — callers can assume "nothing was typoed" and get a broad result.
func parseStateMask(status string) action.ListStates {
	var mask action.ListStates
	for _, tok := range splitAndTrim(status, ',') {
		switch tok {
		case "deployed":
			mask |= action.ListDeployed
		case "uninstalled":
			mask |= action.ListUninstalled
		case "uninstalling":
			mask |= action.ListUninstalling
		case "pending", "pending-install":
			mask |= action.ListPendingInstall
		case "pending-upgrade":
			mask |= action.ListPendingUpgrade
		case "pending-rollback":
			mask |= action.ListPendingRollback
		case "superseded":
			mask |= action.ListSuperseded
		case "failed":
			mask |= action.ListFailed
		}
	}
	if mask == 0 {
		mask = action.ListAll
	}
	return mask
}

// splitAndTrim is a tiny helper to avoid pulling strings.Split just to
// immediately TrimSpace every token.
func splitAndTrim(s string, sep rune) []string {
	var out []string
	start := 0
	for i, r := range s {
		if r == sep {
			out = append(out, trimSpace(s[start:i]))
			start = i + 1
		}
	}
	out = append(out, trimSpace(s[start:]))
	return out
}

func trimSpace(s string) string {
	for len(s) > 0 && (s[0] == ' ' || s[0] == '\t') {
		s = s[1:]
	}
	for len(s) > 0 && (s[len(s)-1] == ' ' || s[len(s)-1] == '\t') {
		s = s[:len(s)-1]
	}
	return s
}

// ListManifests returns every release's stored manifest across namespaces
// (the hygiene report's removed-API check reads it); the caller's own Helm
// permissions apply, no cache. These are the releases Helm's List gives by
// default, each release's newest revision when deployed or failed: from the
// Secrets driver read from its one Secret as ListReleases reads them
// (newestManifests), else through action.List.
func (s *Service) ListManifests(ctx context.Context) ([]k8s.HelmManifest, error) {
	cfg, err := s.actionConfig(ctx, "")
	if err != nil {
		return nil, err
	}
	lister := action.NewList(cfg)
	lister.AllNamespaces = true
	lister.SetStateMask()

	out, err := []k8s.HelmManifest(nil), errSDKRead
	if cs, ok := secretsClient(cfg); ok && lister.StateMask != action.ListSuperseded {
		if err := cfg.KubeClient.IsReachable(); err != nil {
			return nil, Refusal(fmt.Errorf("list releases: %w", err))
		}
		out, err = newestManifests(context.WithoutCancel(ctx), cs, lister.StateMask)
	}
	if errors.Is(err, errSDKRead) {
		out, err = listedManifests(lister)
	}
	return out, err
}

// listedManifests is the manifests through action.List, which decodes every revision of every release to keep the newest.
func listedManifests(lister *action.List) ([]k8s.HelmManifest, error) {
	releases, err := lister.Run()
	if err != nil {
		return nil, Refusal(fmt.Errorf("list releases: %w", err))
	}
	out := make([]k8s.HelmManifest, 0, len(releases))
	for _, r := range releases {
		out = append(out, manifestOf(r))
	}
	return out, nil
}

// newestManifests is the manifests of the releases action.List gives with mask across namespaces, read with eachNewest,
// in action.List's order: by name.
func newestManifests(ctx context.Context, cs kubernetes.Interface, mask action.ListStates) ([]k8s.HelmManifest, error) {
	out := []k8s.HelmManifest{}
	if err := eachNewest(ctx, cs, "", mask, func(r *release.Release) { out = append(out, manifestOf(r)) }); err != nil {
		return nil, err
	}
	slices.SortStableFunc(out, func(a, b k8s.HelmManifest) int { return cmp.Compare(a.Name, b.Name) })
	return out, nil
}

func manifestOf(r *release.Release) k8s.HelmManifest {
	return k8s.HelmManifest{Namespace: r.Namespace, Name: r.Name, Manifest: r.Manifest}
}
