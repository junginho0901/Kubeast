package helm

import (
	"fmt"
	"slices"
	"strings"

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
