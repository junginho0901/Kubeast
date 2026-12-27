package k8s

import (
	"context"
	"fmt"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/tools/cache"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// clusterCountsWait ends a read of a cluster that does not answer, before the console stops waiting for it (10 s).
const clusterCountsWait = 8 * time.Second

// ClusterCounts is one cluster's line of the Fleet screen. A nil count is not known, which is not 0: the caller may not
// list the kind (named in Refused), or the API server did not say how many there are.
type ClusterCounts struct {
	Version string   `json:"cluster_version"`
	Nodes   *int     `json:"node_count"`
	Pods    *int     `json:"pod_count"`
	Refused []string `json:"refused,omitempty"`
	// Estimated names the counts taken from the API server's remainingItemCount, which it does not promise to be exact
	Estimated []string `json:"estimated,omitempty"`
	// Partial names the counts that leave out namespaces of a limited grant the caller may not list
	Partial []string `json:"partial,omitempty"`
}

// GetClusterCounts counts the nodes and pods of the request's cluster as the caller may list them (a grant limited to
// namespaces: the pods of those, no nodes). It starts no watch and reads no whole list: the overview informers when they
// already run, without keeping them running, and otherwise one item of each list.
func (s *Service) GetClusterCounts(ctx context.Context) (*ClusterCounts, error) {
	ctx, cancel := context.WithTimeout(ctx, clusterCountsWait)
	defer cancel()
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, errNotLoaded
	}
	out := &ClusterCounts{}
	var err error
	if ci := b.syncedInformers(); ci != nil {
		err = s.countFromInformers(ctx, b, ci, scopeFromCtx(ctx), out)
	} else {
		err = s.countFromLists(ctx, scopeFromCtx(ctx), out)
	}
	if err != nil {
		return nil, err
	}
	if v, _ := b.serverVersionInfo(ctx, shownVersionTTL); v != nil {
		out.Version = v.GitVersion
	}
	return out, nil
}

// countFromInformers answers from the watched stores, which are read as kubeast:cache: what the caller's own identity
// may list is asked first.
func (s *Service) countFromInformers(ctx context.Context, b *clientBundle, ci *clusterInformers, scope []string, out *ClusterCounts) error {
	namespaces := scope
	if len(scope) == 0 {
		namespaces = []string{""}
	}
	questions := make([]listQuestion, 0, len(namespaces)+1)
	for _, ns := range namespaces {
		questions = append(questions, listQuestion{resource: "pods", namespace: ns})
	}
	if len(scope) == 0 {
		questions = append(questions, listQuestion{resource: "nodes"})
	}
	answers, err := s.mayListAll(ctx, b, questions)
	if err != nil {
		return err
	}
	accesstrail.Cached(ctx, "overview informers (watched as "+overviewCacheUser+")")
	pods, listed, left := 0, false, false
	for i, ns := range namespaces {
		if !answers[i] {
			left = true
			continue
		}
		listed = true
		if ns == "" {
			pods = len(ci.pods.ListKeys())
			continue
		}
		keys, err := ci.pods.IndexKeys(cache.NamespaceIndex, ns)
		if err != nil {
			return fmt.Errorf("pods of %s: %w", ns, err)
		}
		pods += len(keys)
	}
	if listed {
		out.Pods = &pods
		if left {
			out.Partial = append(out.Partial, "pods")
		}
	} else {
		out.Refused = append(out.Refused, "pods")
	}
	if len(scope) == 0 && answers[len(answers)-1] {
		nodes := len(ci.nodes.ListKeys())
		out.Nodes = &nodes
	} else {
		out.Refused = append(out.Refused, "nodes")
	}
	return nil
}

// oneItem is a list asked for one item: how many it holds, unless the API server leaves that out.
type oneItem struct {
	n                         int
	known, estimated, refused bool
}

func countOneItem(items int, meta metav1.ListMeta, err error) (oneItem, error) {
	switch {
	case apierrors.IsForbidden(err):
		return oneItem{refused: true}, nil
	case err != nil:
		return oneItem{}, err
	case meta.Continue == "":
		return oneItem{n: items, known: true}, nil
	case meta.RemainingItemCount != nil:
		return oneItem{n: items + int(*meta.RemainingItemCount), known: true, estimated: true}, nil
	}
	return oneItem{}, nil
}

// countFromLists asks the cluster as the caller for one pod (in each namespace of a limited grant) and one node.
func (s *Service) countFromLists(ctx context.Context, scope []string, out *ClusterCounts) error {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return errNotLoaded
	}
	one := metav1.ListOptions{Limit: 1}
	namespaces := scope
	if len(scope) == 0 {
		namespaces = []string{""}
	}
	answers := make([]oneItem, len(namespaces))
	errs := make([]error, len(namespaces))
	var wg sync.WaitGroup
	places := make(chan struct{}, listFanOutWorkers)
	for i, ns := range namespaces {
		places <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-places }()
			l, err := cs.CoreV1().Pods(ns).List(ctx, one)
			if err != nil {
				answers[i], errs[i] = countOneItem(0, metav1.ListMeta{}, err)
				return
			}
			answers[i], errs[i] = countOneItem(len(l.Items), l.ListMeta, nil)
		}()
	}
	wg.Wait()
	// one namespace whose number is not known leaves the sum not known
	pods, listed, known, estimated, left := 0, false, true, false, false
	for i, a := range answers {
		if errs[i] != nil {
			return fmt.Errorf("list pods: %w", errs[i])
		}
		if a.refused {
			left = true
			continue
		}
		listed = true
		pods += a.n
		known = known && a.known
		estimated = estimated || a.estimated
	}
	switch {
	case !listed:
		out.Refused = append(out.Refused, "pods")
	case known:
		out.Pods = &pods
		if left {
			out.Partial = append(out.Partial, "pods")
		}
		if estimated {
			out.Estimated = append(out.Estimated, "pods")
		}
	}

	if len(scope) > 0 {
		out.Refused = append(out.Refused, "nodes")
		return nil
	}
	var nodes oneItem
	l, err := cs.CoreV1().Nodes().List(ctx, one)
	if err != nil {
		nodes, err = countOneItem(0, metav1.ListMeta{}, err)
	} else {
		nodes, err = countOneItem(len(l.Items), l.ListMeta, nil)
	}
	switch {
	case err != nil:
		return fmt.Errorf("list nodes: %w", err)
	case nodes.refused:
		out.Refused = append(out.Refused, "nodes")
	case nodes.known:
		out.Nodes = &nodes.n
		if nodes.estimated {
			out.Estimated = append(out.Estimated, "nodes")
		}
	}
	return nil
}
