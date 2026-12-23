package logsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// NameProbe is what a store holds under the names a cluster's streams may carry, read without the namespace matcher a
// search adds (the label list of a cluster whose namespace label is not the install's is empty under it).
type NameProbe struct {
	// Cluster is the label whose value is the cluster's in the store; "" for a store that holds this cluster alone.
	Cluster string
	// Namespace is, for such a store, the label that names namespaces ("" when the cluster label was found).
	Namespace string
	// Names are the label (field) names the streams it matched carry.
	Names []string
	// Reads is how many reads the probe made.
	Reads int
}

// The names the collectors usually give the cluster and the namespace, tried after the cluster's effective one: a
// fixed table, never a name read from the store or the request.
var (
	probeLokiCluster = []string{"k8s_cluster_name", "cluster", "cluster_name", "k8s_cluster"}
	probeLokiNS      = []string{"k8s_namespace_name", "namespace"}
	probeVLCluster   = []string{"k8s.cluster.name", "cluster"}
	probeVLNS        = []string{"k8s.namespace.name", "namespace"}
)

// Most reads a probe makes: Loki with a cluster value 5, a store of this cluster alone 3, VictoriaLogs 3.
const (
	probeMaxLokiCluster = 5
	probeMaxOther       = 3
)

func distinctNames(lists ...[]string) []string {
	var out []string
	seen := map[string]bool{}
	for _, l := range lists {
		for _, n := range l {
			if n != "" && !seen[n] {
				seen[n] = true
				out = append(out, n)
			}
		}
	}
	return out
}

// NameProbe finds the names cluster id's streams carry in its store: for a store with a cluster value, the cluster
// label that holds it (each candidate is read as the one matcher {label="value"}); for a store of this cluster alone,
// the namespace label (each read as {label=~".+"}). It stops at the first read that answers names. Only names are read,
// never a line or a value but the cluster's own, and the selectors are the table's with the cluster's registered
// value quoted. A probe that finds nothing returns the zero NameProbe, with Reads.
func (s *Searcher) NameProbe(ctx context.Context, id string, start, end time.Time) (NameProbe, error) {
	store, value, err := s.readStore(ctx, id)
	if err != nil {
		return NameProbe{}, err
	}
	cfg := s.cfgOf(store)
	vl := store.Kind == cluster.LogStoreKindVictoriaLogs
	var labels []string
	limit := probeMaxOther
	switch {
	case value != "" && vl:
		labels = distinctNames([]string{cfg.Labels.Cluster}, probeVLCluster)
	case value != "":
		labels, limit = distinctNames([]string{cfg.Labels.Cluster}, probeLokiCluster), probeMaxLokiCluster
	case vl:
		labels = distinctNames([]string{cfg.Labels.Namespace}, probeVLNS)
	default:
		labels = distinctNames([]string{cfg.Labels.Namespace}, probeLokiNS)
	}
	if len(labels) > limit {
		labels = labels[:limit]
	}
	var out NameProbe
	for _, label := range labels {
		m := Matcher{Name: label, Value: value}
		if value == "" {
			m = Matcher{Name: label, Value: ".+", Regex: true}
		}
		var names []string
		var err error
		out.Reads++
		if vl {
			names, err = s.vlOf(store).fieldNames(ctx, store, []Matcher{m}, start, end)
		} else {
			var res LabelsResult
			res, err = s.lokiOf(store).labels(ctx, store, "", Selection{Stream: []Matcher{m}}.LogQL(), start, end)
			names = res.Values
		}
		if err != nil {
			return out, err
		}
		if len(names) == 0 {
			continue
		}
		out.Names = names
		if value != "" {
			out.Cluster = label
		} else {
			out.Namespace = label
		}
		return out, nil
	}
	return out, nil
}

// BaseConfigOf is the configuration cluster id's store is read with before the cluster's own label names: the
// install's names for the kind of the store (what a PATCH of the cluster's names is compared with).
func (s *Searcher) BaseConfigOf(ctx context.Context, id string) Config {
	c := s.lcfg
	if s.Kind(ctx, id) == cluster.LogStoreKindVictoriaLogs {
		c = s.vl.cfg
	}
	return c
}

// fieldNames lists the field names of the streams scope matches (no namespace matcher is added).
func (v *vlogs) fieldNames(ctx context.Context, store Store, scope []Matcher, start, end time.Time) ([]string, error) {
	params := url.Values{"query": {StreamFilter(scope)}}
	resp, err := v.get(ctx, store, vlFieldNamesPath, params, scope, start, end)
	if err != nil {
		return nil, vlFailed(err)
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, 8<<20)
	if err != nil {
		return nil, err
	}
	var lr struct {
		Values []struct {
			Value string `json:"value"`
		} `json:"values"`
	}
	if err := json.Unmarshal(body, &lr); err != nil {
		return nil, fmt.Errorf("log store: unreadable answer: %w", err)
	}
	var names []string
	for _, x := range lr.Values {
		if !strings.HasPrefix(x.Value, "_") { // the store's own fields (_time, _msg, _stream …)
			names = append(names, x.Value)
		}
	}
	sort.Strings(names)
	return names, nil
}
