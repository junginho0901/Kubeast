// Package provision keeps dashboards from files: it reads the folders the chart mounts from ConfigMaps, at the start,
// on a change and on a timer, and hands each file to an Applier (internal/api), which checks it and writes it.
package provision

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
)

// Root is where the chart mounts the folders: Root/<source>/<ConfigMap>.
const Root = "/provisioning"

// The bounds of the settings, the chart's too.
const (
	maxSources    = 10
	maxConfigMaps = 20
	minReconcile  = 10
)

// Source is one named set of dashboard files, and who sees the dashboards made from them.
type Source struct {
	Name       string   `json:"name"`
	ConfigMaps []string `json:"configMaps"`
	Visibility string   `json:"visibility,omitempty"`
	Teams      []int    `json:"teams,omitempty"`
}

var (
	sourceName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?$`)
	// a ConfigMap's name is a DNS subdomain: it names one folder
	configMapName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$`)
)

// ParseSources reads DASHBOARD_PROVISIONING_SOURCES: a JSON list of sources, none for an empty text.
func ParseSources(text string) ([]Source, error) {
	if strings.TrimSpace(text) == "" {
		return nil, nil
	}
	var sources []Source
	if err := jsonbody.Decode(strings.NewReader(text), &sources); err != nil {
		return nil, fmt.Errorf("not a list of sources: %w", err)
	}
	if len(sources) < 1 || len(sources) > maxSources {
		return nil, fmt.Errorf("1 to %d sources, not %d", maxSources, len(sources))
	}
	names, total := map[string]bool{}, 0
	for i := range sources {
		s := &sources[i]
		if !sourceName.MatchString(s.Name) || names[s.Name] {
			return nil, fmt.Errorf("source %d: the name %q is not a name of its own (lower case letters, digits and -, at most 32)", i, s.Name)
		}
		names[s.Name] = true
		if len(s.ConfigMaps) == 0 {
			return nil, fmt.Errorf("source %q: no ConfigMap", s.Name)
		}
		for j, cm := range s.ConfigMaps {
			if len(cm) > 253 || !configMapName.MatchString(cm) || slices.Contains(s.ConfigMaps[:j], cm) {
				return nil, fmt.Errorf("source %q: %q is not a ConfigMap name, or is named twice", s.Name, cm)
			}
		}
		total += len(s.ConfigMaps)
		if s.Visibility == "" {
			s.Visibility = store.Shared
		}
		switch s.Visibility {
		case store.Shared:
			if len(s.Teams) > 0 {
				return nil, fmt.Errorf("source %q: teams go with visibility team", s.Name)
			}
		case store.Team:
			if len(s.Teams) < 1 || len(s.Teams) > store.MaxTeamsPerDashboard || slices.ContainsFunc(s.Teams, func(id int) bool { return id < 1 }) {
				return nil, fmt.Errorf("source %q: visibility team needs 1 to %d team ids", s.Name, store.MaxTeamsPerDashboard)
			}
		default:
			return nil, fmt.Errorf("source %q: visibility is shared or team", s.Name)
		}
	}
	if total > maxConfigMaps {
		return nil, fmt.Errorf("at most %d ConfigMaps in all, not %d", maxConfigMaps, total)
	}
	return sources, nil
}

// Reconcile is DASHBOARD_PROVISIONING_RECONCILE_MINUTES as a time: 0 is no timer.
func Reconcile(minutes int) (time.Duration, error) {
	if minutes != 0 && minutes < minReconcile {
		return 0, errors.New("the minutes between two scans are 0 or at least 10")
	}
	return time.Duration(minutes) * time.Minute, nil
}

// Names are the sources' names.
func Names(sources []Source) []string {
	out := make([]string, len(sources))
	for i, s := range sources {
		out[i] = s.Name
	}
	return out
}
