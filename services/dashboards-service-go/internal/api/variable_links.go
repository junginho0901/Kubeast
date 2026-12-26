package api

// The dashboards' side of the library variables: a read fills a linked variable with the library's definition, a save
// keeps the link alone.

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/variables"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	ActionVariableConnect    = "dashboard.library_variable.connect"
	ActionVariableDisconnect = "dashboard.library_variable.disconnect"
	// maxVariableLinks is how many variables of a dashboard a save that adds a link may leave linked.
	maxVariableLinks = 20
	// noVariableForLink is one sentence for every link that may not be made: no name, cluster or use count of a
	// library variable that is not the caller's to see.
	noVariableForLink  = "no library variable you may use has this id: unlink or remove it"
	variableGoneDetail = "A library variable the dashboard uses is no longer there"
)

// fillable says whether a read of a dashboard of cluster fills a linked variable with library variable l for p: l is
// shared or p's own, and of the dashboard's cluster or of every cluster. Reading the dashboard is asked before.
func fillable(p auth.TokenPayload, l store.LibraryVariable, cluster string) bool {
	return (l.Visibility == store.Shared || l.Owner == p.UserID) &&
		(clusterKey(l.Cluster) == "*" || clusterKey(l.Cluster) == clusterKey(cluster))
}

// linkedVariable is a stored linked variable: what is the dashboard's own, and the id.
func linkedVariable(own model.Variable) model.Variable {
	return model.Variable{Name: own.Name, Kind: own.Kind, Current: own.Current, Hide: own.Hide,
		Library: &model.VariableRef{ID: own.Library.ID}}
}

func filledVariable(own model.Variable, l store.LibraryVariable) model.Variable {
	out := l.Variable
	out.Name, out.Current, out.Hide = own.Name, own.Current, own.Hide
	out.Library = &model.VariableRef{ID: l.ID, Name: l.Name, Version: l.Version, Uses: l.Uses}
	return out
}

// linksTo says whether any variable of doc is linked to library variable id.
func linksTo(doc *model.Dashboard, id string) bool {
	return doc != nil && slices.ContainsFunc(doc.Spec.Variables, func(v model.Variable) bool {
		return v.Library != nil && strings.EqualFold(v.Library.ID, id)
	})
}

// resolveVariables is doc with its linked variables filled in from the library: one read for all of them, none for a
// document without a link. A link that is not to be filled says missing and holds none of the definition. now, for a
// kept version, is the dashboard as it is: a variable of every cluster fills a version only while the dashboard still
// links it, or for who may read the variable, so that a definition changed after an unlink is not shown through the
// past. doc itself is not changed.
func (a *API) resolveVariables(ctx context.Context, p auth.TokenPayload, doc model.Dashboard, now *model.Dashboard) (model.Dashboard, error) {
	_, ids := store.LibraryVariableRefs(doc)
	if a.LibraryVariables == nil || len(ids) == 0 {
		return doc, nil
	}
	found, err := a.LibraryVariables.LibraryVariableMany(ctx, ids)
	if err != nil {
		return doc, err
	}
	out := slices.Clone(doc.Spec.Variables)
	for i, own := range out {
		if own.Library == nil {
			continue
		}
		l, ok := found[own.Library.ID]
		ok = ok && fillable(p, l, doc.Metadata.Scope.Cluster)
		if ok && now != nil && clusterKey(l.Cluster) == "*" && !linksTo(now, l.ID) {
			ok = mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster)
		}
		if ok {
			out[i] = filledVariable(own, l)
			continue
		}
		out[i] = linkedVariable(own)
		out[i].Library.Missing = true
	}
	doc.Spec.Variables = out
	return doc, nil
}

// definitionOf is a variable's definition as JSON to compare: by what it means, as contentOf compares panels.
func definitionOf(v model.Variable) string {
	b, err := store.VariableDefinition(v)
	if err != nil {
		return ""
	}
	return meaningOf(b)
}

// variableSave is a document a save is about to write.
type variableSave struct {
	// stored has each linked variable as its link; filled and filledBefore have the definitions in, for the check of
	// what others may be shown, filledBefore being the stored dashboard's (nil for a new one).
	stored, filled model.Dashboard
	filledBefore   *model.Dashboard
}

// linkVariables prepares a document for a save, as linkLibrary does for panels: each linked variable must be a library
// variable the caller may read (one the dashboard already links stays, whoever reads it), of the dashboard's cluster or
// of every cluster, shared unless the dashboard is private and the variable its owner's. A definition that is sent must
// be the library's as read at the version it names. owner is the dashboard's, current the stored dashboard (nil for a
// new one), panelValues the JSON values of the dashboard with its library panels filled in (0 without one).
func (a *API) linkVariables(ctx context.Context, p auth.TokenPayload, doc model.Dashboard, current *model.Dashboard, visibility, owner string, restore bool, panelValues int) (variableSave, []model.Problem, error) {
	vars := slices.Clone(doc.Spec.Variables)
	for i := range vars {
		if vars[i].Library != nil {
			ref := *vars[i].Library
			ref.ID = strings.ToLower(ref.ID) // as the store gives it
			vars[i].Library = &ref
		}
	}
	doc.Spec.Variables = vars
	out := variableSave{stored: doc, filled: doc, filledBefore: current}
	_, ids := store.LibraryVariableRefs(doc)
	linked, before := len(ids) > 0, 0
	if current != nil {
		_, had := store.LibraryVariableRefs(*current)
		ids, before = append(ids, had...), len(had)
	}
	if len(ids) == 0 {
		return out, nil, nil
	}
	if a.LibraryVariables == nil {
		if !linked {
			return out, nil, nil
		}
		return out, []model.Problem{{Path: "spec.variables", Message: "library variables are not served here"}}, nil
	}
	found, err := a.LibraryVariables.LibraryVariableMany(ctx, ids)
	if err != nil {
		return out, nil, err
	}
	fill := func(d model.Dashboard) model.Dashboard {
		filled := slices.Clone(d.Spec.Variables)
		for i, own := range filled {
			if own.Library == nil {
				continue
			}
			if l, ok := found[own.Library.ID]; ok && fillable(p, l, d.Metadata.Scope.Cluster) {
				filled[i] = filledVariable(own, l)
			}
		}
		d.Spec.Variables = filled
		return d
	}
	if current != nil {
		was := fill(*current)
		out.filledBefore = &was
	}
	if !linked {
		return out, nil, nil
	}

	cluster := clusterKey(doc.Metadata.Scope.Cluster)
	moved := current != nil && clusterKey(current.Metadata.Scope.Cluster) != cluster
	names := make([]string, len(vars))
	for i, v := range vars {
		names[i] = v.Name
	}
	var problems []model.Problem
	stored := slices.Clone(vars)
	links, values, firstAdded, last := 0, 0, "", ""
	for i, own := range vars {
		if own.Library == nil {
			continue
		}
		links++
		path := fmt.Sprintf("spec.variables[%d].libraryVariable.id", i)
		refuse := func(msg string) { problems = append(problems, model.Problem{Path: path, Message: msg}) }
		l, ok := found[own.Library.ID]
		kept := linksTo(current, own.Library.ID)
		readable := ok && mayReadLibrary(p, l.Visibility, l.Owner, l.Cluster)
		if !ok || !(kept || readable) {
			refuse(noVariableForLink)
			continue
		}
		// told only of a variable the caller may read
		why := func(msg string) string {
			if readable {
				return msg
			}
			return noVariableForLink
		}
		if lk := clusterKey(l.Cluster); (!kept || moved) && lk != "*" && lk != cluster {
			refuse(why(fmt.Sprintf("library variable %q is of cluster %q: a dashboard links only library variables of its own cluster or of every cluster", l.Name, l.Cluster)))
			continue
		}
		if l.Visibility != store.Shared && (visibility != store.Private || l.Owner != owner) {
			refuse(why(fmt.Sprintf("library variable %q is private: only a private dashboard of its owner links it", l.Name)))
			continue
		}
		sent := definitionOf(own)
		defined := sent != definitionOf(model.Variable{Kind: own.Kind})
		if defined && !fillable(p, l, doc.Metadata.Scope.Cluster) {
			refuse(noVariableForLink)
			continue
		}
		// another kind alone is a change too, told only to who reads the version it was made on
		v := own.Library.Version
		if defined && (v == 0 || v == l.Version) && sent != definitionOf(l.Variable) ||
			v == l.Version && own.Kind != l.Variable.Kind && fillable(p, l, doc.Metadata.Scope.Cluster) {
			refuse(fmt.Sprintf("the variable differs from library variable %q, which %d dashboards use: save the change to the library variable, or unlink the variable", l.Name, l.Uses))
			continue
		}
		if !kept {
			var expr []string
			if l.Variable.Query != nil {
				expr = variables.Names(l.Variable.Query.Expr)
			}
			for _, name := range expr {
				if !slices.Contains(names[:i], name) {
					refuse(fmt.Sprintf("it reads $%s: add a variable of that name above it first", name))
				}
			}
			for _, name := range variables.Names(l.Variable.AllValue) {
				if !slices.Contains(names, name) && !slices.Contains(expr, name) {
					refuse(fmt.Sprintf("it reads $%s: add a variable of that name", name))
				}
			}
			if firstAdded == "" {
				firstAdded = path
			}
		}
		if fillable(p, l, doc.Metadata.Scope.Cluster) {
			values += valuesOf(l.Variable)
		}
		stored[i] = linkedVariable(own)
		stored[i].Kind = l.Variable.Kind
		last = path
	}
	out.stored.Spec.Variables = stored
	// one more link of a library variable the dashboard links already is one more to fill in
	if firstAdded == "" && links > before {
		firstAdded = last
	}
	if firstAdded != "" && links > maxVariableLinks {
		problems = append(problems, model.Problem{Path: firstAdded, Message: fmt.Sprintf("a dashboard links at most %d library variables", maxVariableLinks)})
	}
	// a screen sends the definitions back, so what a read fills in must fit a body; a restore brings back a version's
	// links whatever they add up to, as it does its panels'
	if firstAdded != "" && !restore {
		if panelValues == 0 {
			panelValues = valuesOf(linkForm(&out.stored))
		}
		if panelValues+values > maxBodyValues {
			problems = append(problems, model.Problem{Path: firstAdded, Message: fmt.Sprintf(
				"the dashboard and what it links hold %d JSON values together, past the %d a read fills in", panelValues+values, maxBodyValues)})
		}
	}
	if len(problems) == 0 {
		out.filled = fill(out.stored)
	}
	return out, problems, nil
}

// variableLinkMap is the library variable of each linked variable of doc, by the variable's name.
func variableLinkMap(doc *model.Dashboard) map[string]string {
	out := map[string]string{}
	if doc == nil {
		return out
	}
	names, ids := store.LibraryVariableRefs(*doc)
	for i, name := range names {
		out[name] = ids[i]
	}
	return out
}

// variableLinkRows is libraryLinkRows for the linked variables, before and after being the links by variable name.
func (a *API) variableLinkRows(r *http.Request, p auth.TokenPayload, dash, cluster string, before, after map[string]string) {
	names := make([]string, 0, len(before)+len(after))
	for name := range before {
		names = append(names, name)
	}
	for name := range after {
		if _, ok := before[name]; !ok {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	emit := func(action, id, name string) {
		row := a.beginVariable(r, p, action)
		row.target(id, cluster)
		row.store(nil, map[string]any{"dashboard_id": dash, "variable": name}, "")
	}
	for _, name := range names {
		was, now := before[name], after[name]
		if was == now {
			continue
		}
		if was != "" {
			emit(ActionVariableDisconnect, was, name)
		}
		if now != "" {
			emit(ActionVariableConnect, now, name)
		}
	}
}
