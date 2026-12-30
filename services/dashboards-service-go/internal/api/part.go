package api

import (
	"fmt"
	"net/http"
	"slices"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	viewSummary = "summary"
	viewFull    = "full"
	// maxPartPanels is how many panels one read may name.
	maxPartPanels = 50
)

// partial is a dashboard read in part: what ?view=summary or ?panels= asked for, and how many panels the dashboard has.
type partial struct {
	envelope
	Part       string `json:"part"`
	PanelCount int    `json:"panel_count"`
}

// part answers a read of the dashboard that asks for less than the document: ?view=summary keeps each panel's title,
// kind, unit, repeat and its queries (refId, store, expr, hide) and each variable's name, kind, store, query and current
// value, and leaves out the layout, links, annotations, options, overrides, transforms, a variable's options and the
// Grafana source; ?panels=<id> (repeated) keeps those panels alone, whole unless the view is summary. Neither changes
// what the read asks of the caller: the document is the one get resolved and made readable for them. ok is false when
// the request was answered (a refusal).
func (a *API) part(w http.ResponseWriter, r *http.Request, d store.Dashboard) (partial, bool, bool) {
	q := r.URL.Query()
	view, ids := q.Get("view"), q["panels"]
	switch view {
	case "", viewFull, viewSummary:
	default:
		writeError(w, http.StatusBadRequest, "view is summary or full")
		return partial{}, false, false
	}
	if view != viewSummary && len(ids) == 0 {
		return partial{}, false, true
	}
	if len(ids) > maxPartPanels {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("panels names at most %d panels", maxPartPanels))
		return partial{}, false, false
	}
	doc := d.Doc
	all := doc.Spec.Panels
	chosen := all
	if len(ids) > 0 {
		chosen = make(map[string]model.Panel, len(ids))
		for _, id := range ids {
			p, ok := all[id]
			if !ok {
				writeError(w, http.StatusNotFound, fmt.Sprintf("The dashboard has no panel %q", id))
				return partial{}, false, false
			}
			chosen[id] = p
		}
	}
	spec := model.Spec{Time: doc.Spec.Time, Timezone: doc.Spec.Timezone, Panels: chosen}
	name := "panels"
	if view == viewSummary {
		name = viewSummary
		spec.Panels = make(map[string]model.Panel, len(chosen))
		for id, p := range chosen {
			spec.Panels[id] = summaryPanel(p)
		}
		spec.Variables = summaryVariables(doc.Spec.Variables)
	} else {
		spec.Variables = doc.Spec.Variables
	}
	doc.Spec, doc.Source = spec, nil
	d.Doc = doc
	p, _ := auth.FromContext(r.Context())
	return partial{envelope: a.envelopeOf(r.Context(), p, d), Part: name, PanelCount: len(all)}, true, true
}

func summaryPanel(p model.Panel) model.Panel {
	out := model.Panel{Title: p.Title, Kind: p.Kind, FieldDefaults: model.FieldConfig{Unit: p.FieldDefaults.Unit},
		Repeat: p.Repeat, Library: p.Library}
	for _, q := range p.Queries {
		out.Queries = append(out.Queries, model.Query{RefID: q.RefID, Store: q.Store, Expr: q.Expr, Hide: q.Hide})
	}
	return out
}

func summaryVariables(vars []model.Variable) []model.Variable {
	out := make([]model.Variable, 0, len(vars))
	for _, v := range vars {
		out = append(out, model.Variable{Name: v.Name, Label: v.Label, Kind: v.Kind, Store: v.Store, Query: v.Query,
			Multi: v.Multi, IncludeAll: v.IncludeAll, AllValue: v.AllValue, Current: v.Current, Library: v.Library})
	}
	return slices.Clip(out)
}
