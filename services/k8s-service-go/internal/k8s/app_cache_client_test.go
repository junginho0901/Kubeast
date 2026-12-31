package k8s

import (
	"maps"
	"testing"
)

// The client and the config of kubeast:cache are used only where listed, discoveryClient handing out that client.
// What one reads is read as no one: a new use is a screen whose answer is kept to what the caller may see, or it
// reads as the caller. A use that only looks whether the client is there counts too. The list-only clients are in TestOnlyTheSharedListReadsReadAsKubeastCache.
func TestTheSharedIdentitysClientIsUsedOnlyWhereListed(t *testing.T) {
	want := map[string]map[string]int{
		// clientBundle.checkTarget lists one ControllerRevision and drops it: only whether the API server answered is used
		"cacheClient": {"appTableAccess": 1, "askTimelineChecks": 1, "awaitReading": 1, "buildClientBundle": 5, "clientBundle.checkTarget": 1, "clientBundle.eventSource": 1, "clientBundle.overviewInformers": 2, "clientBundle.rolloutSource": 1, "discoveryClient": 2, "eventReviews": 1, "eventWindowFor": 1, "followedEventWindow": 1, "grantWatchFor": 2, "keptEventWindow": 1, "listObjectEvents": 1, "ownerByName": 1, "podsOnNodeShared": 1, "readAppPages": 1, "readAppSets": 1, "readApplicationsOnce": 1, "readMetricsGroup": 2, "readSetClaims": 1, "rolloutWindow": 3, "sharedEventWindow": 1, "sharedObjectEvents": 1, "timelineReviewsHold": 1, "type clientBundle": 1},
		"cacheConfig": {"SharedWatchConfig": 2, "buildClientBundle": 1, "sharedListAccess": 1, "type clientBundle": 1},
		// each takes it to find Prometheus or OpenCost among the Services
		"discoveryClient": {"PrometheusStatus": 1, "askPrometheus": 1, "discoverOpenCost": 1, "discoverPrometheus": 1, "serviceGone": 1},
		// hands out the config of kubeast:cache to the hubs outside this package
		"SharedWatchConfig": {},
		// hands out how the followed events are read as kubeast:cache
		"eventSource":   {"followedEventWindow": 1},
		"rolloutSource": {"rolloutWindow": 1},
	}
	got := identUses(t, ".", "cacheClient", "cacheConfig", "discoveryClient", "SharedWatchConfig", "eventSource", "rolloutSource")
	for name, want := range want {
		if got := got[name]; !maps.Equal(got, want) {
			t.Errorf("%s is used in %v, want %v", name, got, want)
		}
	}
}
