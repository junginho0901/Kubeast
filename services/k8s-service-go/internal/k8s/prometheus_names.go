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
		entries, own := found[n]
		if said := saying(entries, nil); len(said) > 0 {
			out[n] = metaInfo(said, true)
			continue
		}
		// a histogram's, a summary's and an OpenMetrics counter's metadata is under the root name; their series take
		// the type and help (the unit is not the count's)
		root, types := seriesRoot(n)
		if said := saying(found[root], types); len(said) > 0 {
			out[n] = metaInfo(said, false)
		} else if own {
			// no entry says a type: the help is still told
			out[n] = metaInfo(entries, true)
		}
	}
	return out
}

type metricMeta struct{ Type, Help, Unit string }

// saying is the entries that say a type, and with types one of those: a federated series says unknown.
func saying(entries []metricMeta, types []string) []metricMeta {
	var out []metricMeta
	for _, e := range entries {
		switch {
		case e.Type == "" || e.Type == "unknown" || e.Type == "untyped":
		case types == nil || slices.Contains(types, e.Type):
			out = append(out, e)
		}
	}
	return out
}

// metaInfo is the first of entries with the first help any of them has, and whether they say two types or two helps.
func metaInfo(entries []metricMeta, withUnit bool) PromMetricInfo {
	info := PromMetricInfo{Type: entries[0].Type}
	if withUnit {
		info.Unit = entries[0].Unit
	}
	for _, e := range entries {
		info.TypesDiffer = info.TypesDiffer || e.Type != info.Type
		if info.Help == "" {
			info.Help = e.Help
		}
		info.HelpDiffers = info.HelpDiffers || (e.Help != "" && e.Help != info.Help)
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
