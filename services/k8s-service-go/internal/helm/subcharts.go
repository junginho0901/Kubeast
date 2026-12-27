package helm

import (
	"fmt"
	"slices"
	"strings"

	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/release"
)

// refuseSubchartLoss refuses a release with subcharts: its stored chart has none of them (chart.Chart keeps
// its dependencies unexported), so the SDK would render without them and delete what they had made.
func refuseSubchartLoss(current, base *release.Release) error {
	names := subchartsOf(current)
	if base != current {
		names = append(names, subchartsOf(base)...)
	}
	if len(names) == 0 {
		return nil
	}
	slices.Sort(names)
	return fmt.Errorf("%w: a release does not store its subcharts (%s), so rendering it again would leave them out and could delete their resources. Run helm upgrade with the original chart instead",
		ErrSubcharts, strings.Join(slices.Compact(names), ", "))
}

// refuseSubchartTurnOn refuses values that turn on a subchart the stored release was rendered without: the save
// would succeed and create nothing. Only the chart's lock still names such a subchart, so it is read for the usual
// "<name>.enabled" condition; a subchart behind a tag or another key is not told apart.
func refuseSubchartTurnOn(current *release.Release, vals map[string]interface{}) error {
	if current.Chart == nil || current.Chart.Lock == nil {
		return nil
	}
	// the values as Helm reads them: the override over the chart's defaults, a null taking a default away
	before, err := chartutil.CoalesceValues(current.Chart, current.Config)
	if err != nil {
		return err
	}
	after, err := chartutil.CoalesceValues(current.Chart, vals)
	if err != nil {
		return err
	}
	for _, d := range current.Chart.Lock.Dependencies {
		if d == nil {
			continue
		}
		was, wasKnown := enabledIn(before, d.Name)
		will, willKnown := enabledIn(after, d.Name)
		// a condition no value answers leaves the subchart on
		if (will && !was) || (!willKnown && wasKnown && !was) {
			return turnOnRefusal(d.Name)
		}
	}
	return nil
}

// turnOnRefusal is an ErrSubcharts with words of its own: the release's other values can still be changed.
type turnOnRefusal string

func (e turnOnRefusal) Error() string {
	return fmt.Sprintf("subchart %s cannot be turned on here: a release does not store its subcharts, and this one was made without it. Run helm upgrade with the original chart instead", string(e))
}

func (turnOnRefusal) Is(target error) bool { return target == ErrSubcharts }

// enabledIn reads values[name].enabled, and whether it is there as a boolean (what a Helm condition reads).
func enabledIn(values map[string]interface{}, name string) (bool, bool) {
	sub, _ := values[name].(map[string]interface{})
	v, ok := sub["enabled"].(bool)
	return v, ok
}

// subchartsOf names the subcharts a release shows: those its Chart.yaml declares (the SDK drops the disabled
// ones before storing) and those its manifest or hooks came from, which covers one put in charts/ undeclared.
func subchartsOf(rel *release.Release) []string {
	var names, sources []string
	root := ""
	if rel.Chart != nil && rel.Chart.Metadata != nil {
		root = rel.Chart.Metadata.Name
		for _, d := range rel.Chart.Metadata.Dependencies {
			if d != nil {
				names = append(names, d.Name)
			}
		}
	}
	for _, line := range strings.Split(rel.Manifest, "\n") {
		if source, ok := strings.CutPrefix(line, "# Source: "); ok {
			sources = append(sources, source)
		}
	}
	for _, h := range rel.Hooks {
		sources = append(sources, h.Path)
	}
	for _, source := range sources {
		if rest, ok := strings.CutPrefix(source, root+"/charts/"); ok {
			name, _, _ := strings.Cut(rest, "/")
			names = append(names, name)
		}
	}
	return names
}
