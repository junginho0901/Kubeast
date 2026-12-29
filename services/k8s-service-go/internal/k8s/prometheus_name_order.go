package k8s

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"time"
)

// promNameNamespaceTimeout is how long the read of a namespace's names may take; the list is given in the other order
// without it.
var promNameNamespaceTimeout = 2500 * time.Millisecond

// PromNameOrder says which metric names a list cut at its limit keeps. The zero value keeps the first by name.
type PromNameOrder struct {
	// Namespaces: the names the series of these namespaces have come first, whatever was searched for
	Namespaces []string
	// Spread: a cut list takes one name of each first word in turn, so that one large family does not fill it
	Spread bool
	// Prefer: of the names matched, those that hold this stand first (what was written, where its shorter form was searched)
	Prefer string
}

func (o PromNameOrder) asked() bool { return len(o.Namespaces) > 0 || o.Spread || o.Prefer != "" }

// preferred puts the names that hold prefer, of every group, in a group before the others.
func preferred(groups [][]string, prefer string) [][]string {
	if prefer == "" {
		return groups
	}
	prefer = strings.ToLower(prefer)
	out := make([][]string, 1, len(groups)+1)
	for _, group := range groups {
		var rest []string
		for _, n := range group {
			if strings.Contains(strings.ToLower(n), prefer) {
				out[0] = append(out[0], n)
			} else {
				rest = append(rest, n)
			}
		}
		out = append(out, rest)
	}
	return out
}

// namespaceNameSet is the metric names that the series of namespaces have in the last hour, within what the caller may
// read; a collector's exported namespace label counts too.
func (s *Service) namespaceNameSet(ctx context.Context, src *promSource, namespaces []string) (map[string]bool, error) {
	labels := []string{PrometheusNamespaceLabelName()}
	if exported := PrometheusExportedNamespaceLabelName(); exported != "" {
		labels = append(labels, exported)
	}
	q := url.Values{}
	for _, label := range labels {
		match, err := src.matchParam(ctx, namespaceSelector(label, namespaces))
		if err != nil {
			return nil, err
		}
		q.Add("match[]", match)
	}
	window := windowParams("", 0, 0)
	q.Set("start", window.Get("start"))
	q.Set("end", window.Get("end"))
	ctx, cancel := context.WithTimeout(ctx, promNameNamespaceTimeout)
	defer cancel()
	data, err := s.promSharedData(ctx, src, "/api/v1/label/__name__/values?"+q.Encode())
	if err != nil {
		return nil, err
	}
	out := map[string]bool{}
	_, _, err = pickNames(data, func(n string) bool { out[n] = true; return false }, 0)
	return out, err
}

// namespaceSelector selects the series of the namespaces on label; the names are Kubernetes names (no quoting needed
// past the dots a regular expression reads).
func namespaceSelector(label string, namespaces []string) string {
	if len(namespaces) == 1 {
		return "{" + label + `="` + namespaces[0] + `"}`
	}
	return "{" + label + `=~"` + strings.ReplaceAll(strings.Join(namespaces, "|"), ".", `\\.`) + `"}`
}

// orderNames is the limit names of groups (the names matched, the closer matches' group first) that order keeps: those of
// the namespaces before the others, and in each a few of every first word when the order spreads.
func orderNames(groups [][]string, inNamespaces map[string]bool, order PromNameOrder, limit int) []string {
	out := []string{}
	for _, inside := range []bool{true, false} {
		for _, group := range groups {
			var tier []string
			for _, n := range group {
				if inNamespaces[n] == inside {
					tier = append(tier, n)
				}
			}
			slices.Sort(tier)
			if order.Spread && len(tier) > limit-len(out) {
				tier = spreadByWord(tier)
			}
			out = append(out, tier[:min(len(tier), max(limit-len(out), 0))]...)
		}
	}
	return out
}

// spreadByWord is sorted names taken one of each first word in turn.
func spreadByWord(names []string) []string {
	var words []string
	byWord := map[string][]string{}
	for _, n := range names {
		w := nameWord(n)
		if _, seen := byWord[w]; !seen {
			words = append(words, w)
		}
		byWord[w] = append(byWord[w], n)
	}
	out := make([]string, 0, len(names))
	for i := 0; len(out) < len(names); i++ {
		for _, w := range words {
			if i < len(byWord[w]) {
				out = append(out, byWord[w][i])
			}
		}
	}
	return out
}
