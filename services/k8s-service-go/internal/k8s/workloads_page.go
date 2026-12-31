package k8s

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	dsrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/daemonset"
	deployrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/deployment"
)

// deployments/page, statefulsets/page and daemonsets/page are pods/page's passive read for the other kinds of the
// Fleet table: always a list as the caller, 500 objects at a time, folded into small rows as it comes, with the places,
// the time and a cap of their own kind (passive_lists.go). No watch and no access review: the list is the check.

const (
	WorkloadDeployments  = "deployments"
	WorkloadStatefulSets = "statefulsets"
	WorkloadDaemonSets   = "daemonsets"

	WorkloadPageMaxLimit = 500
)

// WorkloadSortKeys are the columns the workload pages sort by; "" is "health".
var WorkloadSortKeys = []string{"health", "name", "ready", "updated", "available", "status", "image", "age"}

// WorkloadStateNames are the state filter's values for kind: the summary cards of its list screen.
func WorkloadStateNames(kind string) []string {
	if kind == WorkloadDeployments {
		return []string{"healthy", "degraded", "unavailable"}
	}
	return []string{"healthy", "idle", "degraded", "unavailable"}
}

type WorkloadPageQuery struct {
	Kind      string // one of the Workload constants
	Namespace string // "" = every namespace the caller may list
	Search    string // in name, namespace or an image
	State     string // one of WorkloadStateNames
	Sort      string // one of WorkloadSortKeys
	Desc      bool
	Limit     int
}

type WorkloadListItem struct {
	Name       string `json:"name"`
	Namespace  string `json:"namespace"`
	Status     string `json:"status"`
	Reason     string `json:"reason,omitempty"`
	Desired    int32  `json:"desired"`
	Ready      int32  `json:"ready"`
	Updated    int32  `json:"updated"`
	Available  int32  `json:"available"`
	Image      string `json:"image"`                 // the first container's
	ImagesMore int    `json:"images_more,omitempty"` // how many containers more
	// the later image the search matched, on a row nothing else of which did
	ImageMatch string `json:"image_match,omitempty"`
	CreatedAt  string `json:"created_at"`
	Health     string `json:"health"` // one of PodHealthNames

	images []string // for the search
}

type WorkloadPage struct {
	Items []*WorkloadListItem `json:"items"`
	// Total is the rows the search and the state matched, of which Items are the first.
	Total   int  `json:"total"`
	Passive bool `json:"passive"`
	// a page of every namespace for a grant limited to namespaces: how many were read, and which the cluster refused
	NamespacesRead    int      `json:"namespaces_read,omitempty"`
	NamespacesRefused []string `json:"namespaces_refused,omitempty"`
}

var ErrWorkloadsSlow = errors.New("the cluster did not list the objects in time")

// TooManyWorkloadsError is a list past passiveWorkloadCap; About as TooManyPodsError's.
type TooManyWorkloadsError struct {
	Kind       string
	Max, About int
}

func (e *TooManyWorkloadsError) Error() string {
	return fmt.Sprintf("more than %d %s to list; choose a namespace", e.Max, e.Kind)
}

// GetWorkloadPage is one page of q.Kind read as the caller.
func (s *Service) GetWorkloadPage(ctx context.Context, q WorkloadPageQuery) (*WorkloadPage, error) {
	b := s.bundleForCtx(ctx)
	cs := s.clientsetCtx(ctx)
	if b == nil || cs == nil {
		return nil, errNotLoaded
	}
	namespaces, err := callerScopedNamespaces(ctx, q.Kind, q.Namespace)
	if err != nil {
		return nil, err
	}
	release, err := takePassivePlace(ctx, b.id)
	if err != nil {
		return nil, err
	}
	defer release()

	ctx, end := context.WithCancelCause(ctx)
	defer end(nil)
	ctx, cancel := context.WithTimeoutCause(ctx, passiveReadWait, ErrWorkloadsSlow)
	defer cancel()
	capped := &listCap{max: passiveWorkloadCap, single: len(namespaces) <= 1, end: end, over: func(about int) error {
		return &TooManyWorkloadsError{Kind: q.Kind, Max: passiveWorkloadCap, About: about}
	}}
	list := func(ns string) ([]*WorkloadListItem, error) {
		return listWorkloadItems(ctx, cs, q.Kind, ns, capped.list())
	}
	var items []*WorkloadListItem
	var refused []string
	if len(namespaces) == 0 {
		items, err = list("")
	} else {
		items, err = fanOutNamespaces(namespaces, list, func(namespace string, _ error) { refused = append(refused, namespace) })
	}
	if err != nil {
		return nil, passiveFailure(ctx, err, ErrWorkloadsSlow)
	}
	page := workloadPageOf(items, q)
	if q.Namespace == "" && len(scopeFromCtx(ctx)) > 0 {
		page.NamespacesRead, page.NamespacesRefused = len(namespaces)-len(refused), refused
	}
	return page, nil
}

// listWorkloadItems is the rows of one namespace's list ("" = every namespace), page by page; count ends it past the cap.
func listWorkloadItems(ctx context.Context, cs kubernetes.Interface, kind, namespace string, count func(items int, remaining *int64, more bool) error) ([]*WorkloadListItem, error) {
	var out []*WorkloadListItem
	opts := metav1.ListOptions{Limit: podListChunk}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		before := len(out)
		var meta metav1.ListMeta
		var err error
		switch kind {
		case WorkloadDeployments:
			meta, err = listJSON(ctx, cs.AppsV1().RESTClient(), namespace, "deployments", opts, func(raw []byte) error {
				row, err := deployrow.RowOfJSON(raw)
				if err != nil {
					return err
				}
				out = append(out, workloadItem(kind, row, "replicas", "ready_replicas", "updated_replicas", "available_replicas"))
				return nil
			})
		case WorkloadStatefulSets:
			l, listErr := cs.AppsV1().StatefulSets(namespace).List(ctx, opts)
			if err = listErr; err == nil {
				meta = l.ListMeta
				for i := range l.Items {
					out = append(out, workloadItem(kind, formatStatefulSetDetail(&l.Items[i]), "replicas", "ready_replicas", "updated_replicas", "available_replicas"))
				}
			}
		case WorkloadDaemonSets:
			l, listErr := cs.AppsV1().DaemonSets(namespace).List(ctx, opts)
			if err = listErr; err == nil {
				meta = l.ListMeta
				for i := range l.Items {
					out = append(out, workloadItem(kind, dsrow.Info(&l.Items[i]), "desired", "ready", "updated", "available"))
				}
			}
		default:
			return nil, fmt.Errorf("no workload page for %q", kind)
		}
		if err != nil {
			return nil, fmt.Errorf("list %s: %w", kind, err)
		}
		if err := count(len(out)-before, meta.RemainingItemCount, meta.Continue != ""); err != nil {
			return nil, err
		}
		if meta.Continue == "" {
			return out, nil
		}
		opts.Continue = meta.Continue
	}
}

// workloadItem folds a list screen's row (the /…/all answer) into the table's, so both say the same numbers.
func workloadItem(kind string, row map[string]interface{}, desired, ready, updated, available string) *WorkloadListItem {
	text := func(key string) string { s, _ := row[key].(string); return s }
	number := func(key string) int32 { n, _ := row[key].(int32); return n }
	images, _ := row["images"].([]string)
	it := &WorkloadListItem{
		Name: text("name"), Namespace: text("namespace"), Status: text("status"), Reason: text("progressing_reason"),
		Desired: number(desired), Ready: number(ready), Updated: number(updated), Available: number(available),
		Image: text("image"), ImagesMore: max(len(images)-1, 0), CreatedAt: text("created_at"), images: images,
	}
	it.Health = workloadStateHealth(workloadState(kind, it.Status, it.Desired, it.Available))
	return it
}

// workloadState is the summary card a row counts on, as the list screens say (frontend pages/workloads/stateCards.ts).
func workloadState(kind, status string, desired, available int32) string {
	s := strings.ToLower(status)
	if kind == WorkloadDeployments {
		// none available while some are wanted is Unavailable whatever the conditions say
		switch {
		case desired > 0 && available == 0, strings.Contains(s, "unavailable"), strings.Contains(s, "failed"):
			return "unavailable"
		case strings.Contains(s, "healthy"), strings.Contains(s, "available"):
			return "healthy"
		}
		return "degraded"
	}
	for _, state := range []string{"healthy", "idle", "unavailable"} {
		if strings.Contains(s, state) {
			return state
		}
	}
	return "degraded"
}

func workloadStateHealth(state string) string {
	switch state {
	case "unavailable":
		return "error"
	case "degraded":
		return "warn"
	}
	return "ok"
}

// workloadPageOf filters, sorts and cuts the rows.
func workloadPageOf(items []*WorkloadListItem, q WorkloadPageQuery) *WorkloadPage {
	needle := strings.ToLower(strings.TrimSpace(q.Search))
	has := func(s string) bool { return strings.Contains(strings.ToLower(s), needle) }
	matched := make([]*WorkloadListItem, 0, len(items))
	for _, it := range items {
		if needle != "" && !has(it.Name) && !has(it.Namespace) {
			i := slices.IndexFunc(it.images, has)
			if i < 0 {
				continue
			}
			if i > 0 {
				it.ImageMatch = it.images[i]
			}
		}
		if q.State != "" && workloadState(q.Kind, it.Status, it.Desired, it.Available) != q.State {
			continue
		}
		matched = append(matched, it)
	}
	sortWorkloadItems(matched, q.Sort, q.Desc)
	return &WorkloadPage{Items: matched[:min(len(matched), q.Limit)], Total: len(matched), Passive: true}
}

// sortWorkloadItems orders the rows by key, ties by "namespace/name" whichever way; the screen merges clusters in the
// same order (frontend pages/fleet/resources.ts).
func sortWorkloadItems(items []*WorkloadListItem, key string, desc bool) {
	rank := func(health string) int { return slices.Index(PodHealthNames, health) }
	ratio := func(it *WorkloadListItem) float64 {
		if it.Desired == 0 {
			return 1 // nothing is missing
		}
		return float64(it.Ready) / float64(it.Desired)
	}
	made := func(it *WorkloadListItem) int64 {
		t, err := time.Parse(time.RFC3339, it.CreatedAt)
		if err != nil {
			return 1<<63 - 1 // as young as can be
		}
		return t.Unix()
	}
	column := func(a, b *WorkloadListItem) int {
		switch key {
		case "name":
			return foldCompare(a.Name, b.Name)
		case "ready":
			return cmp.Compare(ratio(a), ratio(b))
		case "updated":
			return cmp.Compare(a.Updated, b.Updated)
		case "available":
			return cmp.Compare(a.Available, b.Available)
		case "status":
			return foldCompare(a.Status, b.Status)
		case "image":
			return foldCompare(a.Image, b.Image)
		case "age": // youngest first
			return cmp.Compare(made(b), made(a))
		}
		return cmp.Compare(rank(b.Health), rank(a.Health)) // errors first, then warnings
	}
	sign := 1
	if desc {
		sign = -1
	}
	slices.SortFunc(items, func(a, b *WorkloadListItem) int {
		return cmp.Or(column(a, b)*sign, cmp.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name))
	})
}
