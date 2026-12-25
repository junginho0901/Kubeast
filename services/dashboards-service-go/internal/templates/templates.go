// Package templates holds the dashboards Kubeast ships as starting points (the dashboards list's Templates tab). Each
// is a file under files/ that this project wrote itself: the queries use the standard names of kube-state-metrics, the
// kubelet's container metrics, node_exporter and Tempo's span metrics, and no dashboard of another project was copied.
// A template names the metrics its panels read (Requires, taken from the queries), so a screen can tell whether a
// cluster has the data the template draws. A metric a working setup can lack is listed in the file as optional.
package templates

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"slices"
	"sort"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

//go:embed files/*.json
var files embed.FS

// TagPrefix starts the tag a dashboard made from a template carries (template:<id>); the Templates tab reads it to show
// which templates are in use, and the history screen to offer going back to the template.
const TagPrefix = "template:"

// Template is one starting point: what the gallery shows, and the document a dashboard is made from.
type Template struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Tags        []string `json:"tags"`
	// Variant names the group of templates that draw the same thing from differently named metrics (the Tempo and the
	// OpenTelemetry Collector span metrics); the gallery shows the one of the group whose metrics the cluster has.
	Variant  string   `json:"variant,omitempty"`
	Requires []string `json:"requires"`
	// Optional is metrics the panels read that are not in Requires: a working setup can have no series of them.
	Optional  []string        `json:"optional,omitempty"`
	Panels    int             `json:"panels"`
	Dashboard model.Dashboard `json:"dashboard"`
}

// All is the templates sorted by ID, those tagged aws after the others: an install that reads no AWS sees first what
// it can use. It reads the embedded files on every call and panics on a file that is not a valid
// template, which the package's test rules out.
func All() []Template {
	entries, err := fs.ReadDir(files, "files")
	if err != nil {
		panic(err)
	}
	var out []Template
	for _, e := range entries {
		raw, err := files.ReadFile("files/" + e.Name())
		if err != nil {
			panic(err)
		}
		var t Template
		if err := json.Unmarshal(raw, &t); err != nil {
			panic(fmt.Sprintf("templates/%s: %v", e.Name(), err))
		}
		t.Requires = slices.DeleteFunc(RequiredMetrics(&t.Dashboard), func(n string) bool { return slices.Contains(t.Optional, n) })
		t.Panels = len(t.Dashboard.Spec.Panels)
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool {
		if a, b := slices.Contains(out[i].Tags, "aws"), slices.Contains(out[j].Tags, "aws"); a != b {
			return b
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// RequiredMetrics is the metric names the Prometheus queries of d read, sorted, each once.
func RequiredMetrics(d *model.Dashboard) []string {
	set := map[string]bool{}
	for _, p := range d.Spec.Panels {
		for _, q := range p.Queries {
			if q.Store != model.StorePrometheus {
				continue
			}
			names, _, _ := search.ExprMetrics(q.Expr)
			for _, n := range names {
				set[n] = true
			}
		}
	}
	out := make([]string, 0, len(set))
	for n := range set {
		out = append(out, n)
	}
	slices.Sort(out)
	return out
}
