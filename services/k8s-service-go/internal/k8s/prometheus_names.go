package k8s

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// Every caller of a list of names turns the store's answer, shared between them or kept, into its own reply, and waits
// for no room to do so: the answer is read one entry at a time and only what the reply holds is kept of it.

// pickNames is the first limit of data's names that keep, in order (all of them for limit 0 or less), and how many
// there are. data is a JSON array of strings, or null for none.
func pickNames(data string, keep func(string) bool, limit int) ([]string, int, error) {
	dec := json.NewDecoder(strings.NewReader(data))
	open, err := dec.Token()
	if err != nil {
		return nil, 0, err
	}
	if open == nil {
		return []string{}, 0, nil
	}
	if open != json.Delim('[') {
		return nil, 0, fmt.Errorf("not a list")
	}
	// an empty list is answered [], not null
	picked := []string{}
	total := 0
	for dec.More() {
		var name string
		if err := dec.Decode(&name); err != nil {
			return nil, 0, err
		}
		if !keep(name) {
			continue
		}
		total++
		picked = append(picked, name)
		if limit > 0 && len(picked) >= 2*limit {
			slices.Sort(picked)
			picked = picked[:limit]
		}
	}
	if _, err := dec.Token(); err != nil {
		return nil, 0, err
	}
	slices.Sort(picked)
	if limit > 0 && len(picked) > limit {
		picked = picked[:limit]
	}
	return picked, total, nil
}

// pickMetadata is data's first metadata entry of each of names (data: a JSON object of metric name to entries), with
// whether the next ones differ from it; what cannot be read is left out, since metadata is optional.
func pickMetadata(data string, names []string) map[string]PromMetricInfo {
	wanted := make(map[string]bool, len(names))
	for _, n := range names {
		wanted[n] = true
		if root, _ := seriesRoot(n); root != "" {
			wanted[root] = true
		}
	}
	found := make(map[string][]metricMeta, len(names))
	out := make(map[string]PromMetricInfo, len(names))
	dec := json.NewDecoder(strings.NewReader(data))
	if open, err := dec.Token(); err != nil || open != json.Delim('{') {
		return out
	}
	var skip json.RawMessage
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			break
		}
		name, _ := key.(string)
		if !wanted[name] {
			if dec.Decode(&skip) != nil {
				break
			}
			continue
		}
		var entries []metricMeta
		if dec.Decode(&entries) != nil {
			break
		}
		if len(entries) > 0 {
			found[name] = entries
		}
	}
	for _, n := range names {
		if entries, ok := found[n]; ok {
			out[n] = metaInfo(entries, 0, true)
			continue
		}
		// a histogram's, a summary's and an OpenMetrics counter's metadata is under the root name; their series take
		// the type and help (the unit is not the count's)
		root, types := seriesRoot(n)
		for i, e := range found[root] {
			if slices.Contains(types, e.Type) {
				out[n] = metaInfo(found[root], i, false)
				break
			}
		}
	}
	return out
}

type metricMeta struct{ Type, Help, Unit string }

// metaInfo is entries[at], with whether any other entry says another type or help.
func metaInfo(entries []metricMeta, at int, withUnit bool) PromMetricInfo {
	info := PromMetricInfo{Type: entries[at].Type, Help: entries[at].Help}
	if withUnit {
		info.Unit = entries[at].Unit
	}
	for _, e := range entries {
		info.TypesDiffer = info.TypesDiffer || e.Type != info.Type
		info.HelpDiffers = info.HelpDiffers || e.Help != info.Help
	}
	return info
}

// seriesRoot is name without the ending of a series that has no metadata of its own, with the types of a root that has
// such a series; "" for a name without one.
func seriesRoot(name string) (string, []string) {
	for _, s := range []struct {
		end   string
		types []string
	}{
		{"_bucket", []string{"histogram", "gaugehistogram"}},
		{"_count", []string{"histogram", "gaugehistogram", "summary"}},
		{"_sum", []string{"histogram", "gaugehistogram", "summary"}},
		{"_total", []string{"counter"}},
	} {
		if root, ok := strings.CutSuffix(name, s.end); ok {
			return root, s.types
		}
	}
	return "", nil
}
