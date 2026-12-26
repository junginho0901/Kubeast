package api

// What a saved document that others read may name: a person saves into a shared or team dashboard, or a shared library
// panel, only clusters and registered stores they can read themselves.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The words of a refusal. A cluster or store that does not exist is told in the same words as one the person may not
// read, and no name is listed.
const (
	unreadableCluster = "you cannot read this cluster"
	unreadableStore   = "you cannot read a store of this name on this cluster"
)

const (
	installStore  = "install" // the install-wide store, which has no row
	signalMetrics = "metrics"
	// podRead is what a read of logs, traces or an external metrics store asks in the query pool.
	podRead = "resource.pod.read"
)

// alertmanager has no registered stores and nothing reads its source, so it is not here.
var signalOfStore = map[string]string{
	"": signalMetrics, model.StorePrometheus: signalMetrics,
	model.StoreLoki: "logs", model.StoreVictoriaLogs: "logs",
	model.StoreTempo: "traces",
}

// clusterRef is one cluster a cluster variable's saved value names.
type clusterRef struct{ path, cluster string }

func clusterRefs(doc *model.Dashboard) []clusterRef {
	var out []clusterRef
	for i, va := range doc.Spec.Variables {
		// a variable that was a Grafana data source or cluster query keeps that value, which names no cluster here
		if va.Kind != model.VarCluster || isText(va.Ext["datasource.query"]) || isText(va.Ext["clusterQuery"]) {
			continue
		}
		var current map[string]any
		dec := json.NewDecoder(bytes.NewReader(va.Current))
		dec.UseNumber()
		if dec.Decode(&current) != nil {
			continue
		}
		values, ok := current["value"].([]any)
		if !ok {
			values = []any{current["value"]}
		}
		for _, v := range values {
			var s string
			switch t := v.(type) {
			case nil:
			case string:
				s = t
			case json.Number:
				s = t.String()
			default:
				// a screen would read it as some text, so it is a name nobody is granted
				raw, _ := json.Marshal(t)
				s = string(raw)
			}
			if s != "" && s != "$__all" {
				out = append(out, clusterRef{fmt.Sprintf("spec.variables[%d].current", i), s})
			}
		}
	}
	return out
}

func isText(raw json.RawMessage) bool {
	var s *string
	return json.Unmarshal(raw, &s) == nil && s != nil
}

// namedClusters is the clusters doc names by itself, its scope aside: each once, in the order they appear.
func namedClusters(doc model.Dashboard) []string {
	var out []string
	for _, r := range clusterRefs(&doc) {
		if !slices.Contains(out, r.cluster) {
			out = append(out, r.cluster)
		}
	}
	return out
}

// storeRef is one registered store a panel's query or a variable names.
type storeRef struct{ path, signal, name string }

func addStoreRef(out []storeRef, path, kind, name string) []storeRef {
	if signal, ok := signalOfStore[kind]; ok && name != "" {
		out = append(out, storeRef{path, signal, name})
	}
	return out
}

func panelStoreRefs(out []storeRef, path string, p model.Panel) []storeRef {
	for i, q := range p.Queries {
		out = addStoreRef(out, fmt.Sprintf("%s.queries[%d].source", path, i), q.Store, q.Source)
	}
	return out
}

func storeRefs(doc *model.Dashboard) []storeRef {
	var out []storeRef
	for _, k := range slices.Sorted(maps.Keys(doc.Spec.Panels)) {
		out = panelStoreRefs(out, "spec.panels."+k, doc.Spec.Panels[k])
	}
	for i, va := range doc.Spec.Variables {
		out = addStoreRef(out, fmt.Sprintf("spec.variables[%d].source", i), va.Store, va.Source)
	}
	for i, row := range doc.Spec.Layout.Rows {
		for j, va := range row.Variables {
			out = addStoreRef(out, fmt.Sprintf("spec.layout.rows[%d].variables[%d].source", i, j), va.Store, va.Source)
		}
	}
	return out
}

// unreadableStores is the refs that name no store of cluster p may read, those already in had aside.
func (a *API) unreadableStores(ctx context.Context, p auth.TokenPayload, cluster string, refs, had []storeRef) ([]model.Problem, error) {
	kept := map[[2]string]bool{}
	for _, r := range had {
		kept[[2]string{r.signal, r.name}] = true
	}
	refs = slices.DeleteFunc(refs, func(r storeRef) bool { return kept[[2]string{r.signal, r.name}] })
	if len(refs) == 0 {
		return nil, nil
	}
	// each store by signal and name: whether it is read at an address of its own
	external := map[[2]string]bool{}
	namer, ok := a.Store.(store.StoreNamer)
	if !ok {
		return nil, errors.New("the store does not name a cluster's registered stores")
	}
	names, err := namer.StoreNames(ctx, cluster)
	if err != nil {
		return nil, err
	}
	for _, n := range names {
		external[[2]string{n.Signal, n.Name}] = n.External
	}
	pods := p.HasPermissionForCluster(podRead, cluster)
	var problems []model.Problem
	for _, r := range refs {
		ext, found := external[[2]string{r.signal, r.name}]
		if !found && r.name != installStore || !pods && (r.signal != signalMetrics || ext) {
			problems = append(problems, model.Problem{Path: r.path, Message: unreadableStore})
		}
	}
	return problems, nil
}

// widens says whether a save lets somebody read the dashboard who could not before: it was private, or a team one that
// becomes shared or is shared with another team.
func widens(from string, fromTeams []int, to string, toTeams []int) bool {
	switch from {
	case store.Private:
		return to != store.Private
	case store.Team:
		return to == store.Shared || to == store.Team && slices.ContainsFunc(toTeams, func(id int) bool { return !slices.Contains(fromTeams, id) })
	}
	return false
}

// reachProblems is why p may not save doc for others to read: a cluster variable's saved value of a cluster p does not
// reach, or a source that names no store of the scope's cluster p may read. A private save is not looked at. prev is the
// stored document, whose values are not refused again; nil when the save looks at all of them.
func (a *API) reachProblems(ctx context.Context, p auth.TokenPayload, doc *model.Dashboard, visibility string, prev *model.Dashboard) ([]model.Problem, error) {
	if visibility == store.Private {
		return nil, nil
	}
	var had []string
	var hadStores []storeRef
	cluster := doc.Metadata.Scope.Cluster
	if prev != nil {
		had = namedClusters(*prev)
		// a store's name is another store on another cluster
		if prev.Metadata.Scope.Cluster == cluster {
			hadStores = storeRefs(prev)
		}
	}
	var problems []model.Problem
	for _, r := range clusterRefs(doc) {
		if !slices.Contains(had, r.cluster) && !p.ReachesCluster(r.cluster) {
			problems = append(problems, model.Problem{Path: r.path, Message: unreadableCluster})
		}
	}
	// with a scope of "*" the cluster a source is read on is picked at the view
	if clusterKey(cluster) == "*" {
		return problems, nil
	}
	stores, err := a.unreadableStores(ctx, p, cluster, storeRefs(doc), hadStores)
	return append(problems, stores...), err
}

// libraryReachProblems is reachProblems of a shared library panel, which names stores alone.
func (a *API) libraryReachProblems(ctx context.Context, p auth.TokenPayload, body *libraryBody, prev *store.LibraryPanel) ([]model.Problem, error) {
	var had []storeRef
	if prev != nil && prev.Visibility == store.Shared && prev.Cluster == body.Cluster {
		had = panelStoreRefs(nil, "panel", prev.Panel)
	}
	return a.sharedReach(ctx, p, body.Visibility, body.Cluster, panelStoreRefs(nil, "panel", body.Panel), had)
}

// sharedReach is the store rule of a library item saved with visibility on cluster: only a shared one of one cluster
// is looked at, had being the refs its stored shared version already held there.
func (a *API) sharedReach(ctx context.Context, p auth.TokenPayload, visibility, cluster string, refs, had []storeRef) ([]model.Problem, error) {
	if visibility != store.Shared || clusterKey(cluster) == "*" {
		return nil, nil
	}
	return a.unreadableStores(ctx, p, cluster, refs, had)
}

// unreached is a save's reach problems, answered by the check on the row the write holds, after its other refusals.
type unreached struct{ problems []model.Problem }

func (e *unreached) Error() string { return unreadableCluster }
