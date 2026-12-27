package k8s

import (
	"context"
	"net/url"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// PrometheusStoreMixedWarning is what an answer says when its store holds several clusters and nothing narrows it to
// this one.
const PrometheusStoreMixedWarning = "This store holds several clusters and this cluster has no cluster value, so the numbers may include other clusters': set it in Admin → Clusters."

const (
	storeMixedFor     = 10 * time.Minute
	storeMixedRetry   = time.Minute
	storeMixedTimeout = 2 * time.Second
)

// storeMixedMemo keeps, per store, whether it was last seen to hold several clusters.
type storeMixedMemo struct {
	sf    singleflight.Group
	mu    sync.Mutex
	until map[string]storeMixedAnswer
}

type storeMixedAnswer struct {
	mixed bool
	until time.Time
}

// storeMixesClusters asks a URL store read without a cluster value, when an answer of it is served and at most once in
// ten minutes, whether its nodes carry more than one value of the cluster label. An unread store is not called either.
func (s *Service) storeMixesClusters(ctx context.Context, src *promSource) bool {
	if src == nil || src.ext == nil || src.ext.labelValue != "" || src.refused != nil {
		return false
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return false
	}
	m, label := &b.storeMixed, src.ext.clusterLabelName()
	key := src.address() + "|" + label
	m.mu.Lock()
	have, ok := m.until[key]
	m.mu.Unlock()
	if ok && time.Now().Before(have.until) {
		return have.mixed
	}
	// the count is of the whole store: a person held to namespaces does not send it, and hears what others' reads found
	if s.limitedToNamespaces(ctx) {
		return false
	}
	v, _, _ := m.sf.Do(key, func() (any, error) {
		// shared by the requests waiting on it, so not ended with the first one
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeMixedTimeout)
		defer cancel()
		rows, err := s.prometheusExternalRead(ctx, src.ext, "/api/v1/query?query="+url.QueryEscape("count by ("+label+") (kube_node_info)"), false)
		got := storeMixedAnswer{mixed: len(rows) > 1, until: time.Now().Add(storeMixedFor)}
		if err != nil || len(rows) == 0 {
			got = storeMixedAnswer{until: time.Now().Add(storeMixedRetry)}
		}
		m.mu.Lock()
		if m.until == nil {
			m.until = map[string]storeMixedAnswer{}
		}
		m.until[key] = got
		m.mu.Unlock()
		return got.mixed, nil
	})
	mixed, _ := v.(bool)
	return mixed
}
