package k8s

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// The label names and values of the Pods screen's picker come from the pod rows the informers already hold. It starts no
// watch and lists nothing: while the rows are not there the answer says so and the reader types the condition.

// The most names and values one answer holds; Total says how many there are.
const (
	PodLabelNamesMax  = 500
	PodLabelValuesMax = 200
	// PodLabelValuesCounted is where the values of a name stop being counted in the list of names: a name with a value
	// of its own on every pod (a Job's controller-uid) would cost an entry a pod.
	PodLabelValuesCounted = 1000
)

// PodLabelQuery is what GET /api/v1/pods/labels takes: no Key asks for names, a Key for that name's values.
type PodLabelQuery struct {
	Namespaces  []string // none = every namespace the caller may see
	Key, Search string
}

type PodLabelName struct {
	Key    string `json:"key"`
	Pods   int    `json:"pods"`
	Values int    `json:"values"`
}

type PodLabelValue struct {
	Value string `json:"value"`
	Pods  int    `json:"pods"`
}

type podLabelNames struct {
	Ready bool           `json:"ready"`
	Names []PodLabelName `json:"names"`
	Total int            `json:"total"`
}

type podLabelValues struct {
	Ready  bool            `json:"ready"`
	Key    string          `json:"key"`
	Values []PodLabelValue `json:"values"`
	Total  int             `json:"total"`
}

// GetPodLabelsJSON is the label names, or one name's values, of the pods the caller may see.
func (s *Service) GetPodLabelsJSON(ctx context.Context, q PodLabelQuery) ([]byte, error) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, errNotLoaded
	}
	ci := b.syncedInformers()
	if ci == nil {
		return answerBytes(map[string]bool{"ready": false}), nil
	}
	all, namespaces, err := s.podAccessOfChosen(ctx, b, sortedNames(q.Namespaces))
	if err != nil {
		return nil, err
	}
	q.Search = strings.ToLower(q.Search)
	key := podShareKey{Revision: ci.podRevision() + "." + accessPrint(all, namespaces), All: all, Namespaces: namespaces,
		Query: struct{ Key, Q string }{q.Key, q.Search}}
	accesstrail.Cached(ctx, "pod rows (watched as "+overviewCacheUser+")")
	return s.sharedPodAnswer(ctx, &ci.answers.labels, key, ci.peekPodRows, func(rows []*podRow, _ string, _ time.Time) any {
		if q.Key == "" {
			return podLabelNamesFrom(rows, q.Search)
		}
		return podLabelValuesFrom(rows, q.Key, q.Search)
	})
}

// eachRowLabel calls f with each label of a row, parts of the row's own text, so that nothing is allocated for them.
func eachRowLabel(r *podRow, f func(key, value string)) {
	for rest := r.labels; rest != ""; {
		var pair string
		pair, rest, _ = strings.Cut(rest, "\x1e")
		key, value, _ := strings.Cut(pair, "\x1f")
		f(key, value)
	}
}

func podLabelNamesFrom(rows []*podRow, needle string) podLabelNames {
	type seen struct {
		pods   int
		values map[string]struct{}
	}
	found := map[string]*seen{} // nil: a name the search leaves out
	count := func(key, value string) {
		n, ok := found[key]
		if !ok {
			if needle == "" || strings.Contains(strings.ToLower(key), needle) {
				n = &seen{values: map[string]struct{}{}}
			}
			found[key] = n
		}
		if n != nil {
			n.pods++
			if len(n.values) < PodLabelValuesCounted {
				n.values[value] = struct{}{}
			}
		}
	}
	for _, r := range rows {
		eachRowLabel(r, count)
	}
	names := make([]PodLabelName, 0, len(found))
	for key, n := range found {
		if n != nil {
			names = append(names, PodLabelName{Key: key, Pods: n.pods, Values: len(n.values)})
		}
	}
	slices.SortFunc(names, func(a, b PodLabelName) int { return strings.Compare(a.Key, b.Key) })
	return podLabelNames{Ready: true, Names: names[:min(len(names), PodLabelNamesMax)], Total: len(names)}
}

// podLabelValuesFrom sorts one string header a row and keeps only the values it answers: a name with a value of its own
// on every pod (statefulset.kubernetes.io/pod-name) costs no map of them.
func podLabelValuesFrom(rows []*podRow, key, needle string) podLabelValues {
	all := make([]string, 0, len(rows))
	keep := func(k, value string) {
		if k == key && (needle == "" || strings.Contains(strings.ToLower(value), needle)) {
			all = append(all, value)
		}
	}
	for _, r := range rows {
		eachRowLabel(r, keep)
	}
	slices.Sort(all)
	mostFirst := func(a, b PodLabelValue) int {
		return cmp.Or(cmp.Compare(b.Pods, a.Pods), strings.Compare(a.Value, b.Value))
	}
	values := make([]PodLabelValue, 0, min(len(all), PodLabelValuesMax+1))
	total := 0
	for from, to := 0, 0; from < len(all); from = to {
		for to = from + 1; to < len(all) && all[to] == all[from]; to++ {
		}
		total++
		v := PodLabelValue{Value: all[from], Pods: to - from}
		if at, _ := slices.BinarySearchFunc(values, v, mostFirst); at < PodLabelValuesMax {
			values = slices.Insert(values, at, v)[:min(len(values)+1, PodLabelValuesMax)]
		}
	}
	return podLabelValues{Ready: true, Key: key, Values: values, Total: total}
}
