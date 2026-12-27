package k8s

import (
	"context"
	"net/url"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// PrometheusStoreMixedWarning is what an answer says when its store holds several clusters and nothing narrows it to
// this one; PrometheusStoreUncheckedInfo when whether it does is not known.
const (
	PrometheusStoreMixedWarning  = storeurl.MixedClustersWarning
	PrometheusStoreUncheckedInfo = "Whether this store holds several clusters was not checked: this cluster has no cluster value in it."
)

const (
	storeMixedFor     = 10 * time.Minute
	storeMixedTimeout = 2 * time.Second
)

// storeMixedMemo keeps, per store, whether it was last seen to hold several clusters.
type storeMixedMemo struct {
	sf    singleflight.Group
	mu    sync.Mutex
	until map[string]storeMixedAnswer
}

// storeMixedAnswer: known says a count has been read, now or earlier; a later read that fails keeps it.
type storeMixedAnswer struct {
	mixed, known bool
	until        time.Time
}

// storeMixesClusters asks a URL store read without a cluster value, when an answer of it is served and at most once in
// ten minutes, whether its nodes carry more than one value of the cluster label. unknown: there is something to ask
// and no count was ever read.
func (s *Service) storeMixesClusters(ctx context.Context, src *promSource) (mixed, unknown bool) {
	if src == nil || src.ext == nil || src.ext.labelValue != "" || src.refused != nil {
		return false, false
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return false, false
	}
	m, label := &b.storeMixed, src.ext.clusterLabelName()
	key := src.address() + "|" + label
	m.mu.Lock()
	have, ok := m.until[key]
	m.mu.Unlock()
	// the count is of the whole store: a person held to namespaces does not send it, and hears what others' reads found
	if (ok && time.Now().Before(have.until)) || s.limitedToNamespaces(ctx) {
		return have.mixed, !have.known
	}
	v, _, _ := m.sf.Do(key, func() (any, error) {
		// shared by the requests waiting on it, so not ended with the first one
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeMixedTimeout)
		defer cancel()
		rows, err := s.prometheusExternalRead(ctx, src.ext, "/api/v1/query?query="+url.QueryEscape("count by ("+label+") (kube_node_info)"), false)
		m.mu.Lock()
		defer m.mu.Unlock()
		got := m.until[key]
		if err == nil && len(rows) > 0 {
			got.mixed, got.known = len(rows) > 1, true
		}
		got.until = time.Now().Add(storeMixedFor)
		if m.until == nil {
			m.until = map[string]storeMixedAnswer{}
		}
		m.until[key] = got
		return got, nil
	})
	got, _ := v.(storeMixedAnswer)
	return got.mixed, !got.known
}
