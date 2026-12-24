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

// pickMetadata is data's first metadata entry of each of names (data: a JSON object of metric name to entries); what
// cannot be read is left out, since metadata is optional.
func pickMetadata(data string, names []string) map[string]PromMetricInfo {
	wanted := make(map[string]bool, len(names))
	for _, n := range names {
		wanted[n] = true
	}
	out := make(map[string]PromMetricInfo, len(names))
	dec := json.NewDecoder(strings.NewReader(data))
	if open, err := dec.Token(); err != nil || open != json.Delim('{') {
		return out
	}
	var skip json.RawMessage
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return out
		}
		name, _ := key.(string)
		if !wanted[name] {
			if dec.Decode(&skip) != nil {
				return out
			}
			continue
		}
		var entries []struct{ Type, Help, Unit string }
		if dec.Decode(&entries) != nil {
			return out
		}
		if len(entries) > 0 {
			out[name] = PromMetricInfo{Type: entries[0].Type, Help: entries[0].Help, Unit: entries[0].Unit}
		}
	}
	return out
}
