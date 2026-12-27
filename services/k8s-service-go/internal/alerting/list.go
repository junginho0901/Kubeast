package alerting

import (
	"sort"
	"strings"

	"github.com/prometheus/common/model"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// The limits of one list answer.
const (
	MaxListedRules = 2000
	maxListedText  = 4000
	maxListedBytes = 4 << 20 // the expressions and errors of one answer
)

// Where an object comes from.
const (
	SourceChart   = "chart"
	SourceGitops  = "gitops"
	SourceKubeast = "kubeast"
	SourceOther   = "other"
)

// Row is one alerting rule of a PrometheusRule object.
type Row struct {
	Namespace       string `json:"namespace"`
	Name            string `json:"name"`
	Source          string `json:"source"`
	Managed         string `json:"managed,omitempty"`
	Editable        bool   `json:"editable"`
	Unsupported     string `json:"unsupported,omitempty"` // a field of the object that is not edited here
	ResourceVersion string `json:"resourceVersion"`
	Group           string `json:"group"`
	Alert           string `json:"alert"`
	Expr            string `json:"expr"`
	For             string `json:"for"`
	Severity        string `json:"severity"`
	Loaded          string `json:"loaded"`
	State           string `json:"state"`
	Health          string `json:"health"`
	LastError       string `json:"lastError"`
}

// Origin says where obj comes from and whether Argo CD or Flux applies it.
func Origin(obj *unstructured.Unstructured, track gitops.Config) (source string, tracked bool) {
	return origin(obj, ruleKind, track)
}

func origin(obj *unstructured.Unstructured, kind string, track gitops.Config) (source string, tracked bool) {
	labels, notes := obj.GetLabels(), obj.GetAnnotations()
	tracked = track.Detect(gitops.Object{Group: "monitoring.coreos.com", Kind: kind, Namespace: obj.GetNamespace(),
		Name: obj.GetName(), Labels: labels, Annotations: notes}).Managed || Flux(obj)
	switch {
	case notes["meta.helm.sh/release-name"] != "" || labels[ManagedByLabel] == "Helm":
		return SourceChart, tracked
	case tracked:
		return SourceGitops, tracked
	case labels[ManagedByLabel] == ManagedByKubeast:
		return SourceKubeast, tracked
	}
	return SourceOther, tracked
}

// Editable says whether obj may be written with the cluster's target, and names the field of a Kubeast object that keeps
// it from being written.
func Editable(obj *unstructured.Unstructured, tracked bool, target, clusterID string) (ok bool, unsupported string) {
	if obj.GetLabels()[ManagedByLabel] != ManagedByKubeast {
		return false, ""
	}
	if _, unsupported = Read(obj, ""); unsupported != "" {
		return false, unsupported
	}
	switch target {
	case cluster.WriteTargetDirect:
		return !tracked, ""
	case cluster.WriteTargetPR:
		return obj.GetAnnotations()[ClusterAnnotation] == clusterID, ""
	}
	return false, ""
}

// sameExpr is an expression as the parser prints it, which is how a store's rules list gives it back.
func sameExpr(expr string) string {
	if parsed, err := promscope.Parser.ParseExpr(expr); err == nil {
		return parsed.String()
	}
	return strings.TrimSpace(expr)
}

type ruleRef struct{ group, alert, expr string }

type groupAlert struct{ group, alert string }

// List joins the alerting rules of objects with the states a store answered. A state is put only on a rule of an object:
// nothing of a rule the caller's list does not hold is answered. states is nil when the store could not be read, and
// shared says states of other clusters were left out, so a rule without one is unknown rather than not loaded.
func List(objects []unstructured.Unstructured, states []k8s.PromRule, read, shared bool, track gitops.Config, target, clusterID string) (rows []Row, truncated bool) {
	byRule, byName := map[ruleRef]k8s.PromRule{}, map[groupAlert]bool{}
	for _, s := range states {
		if s.Type != "alerting" {
			continue
		}
		byRule[ruleRef{s.Group, s.Name, sameExpr(s.Query)}] = s
		byName[groupAlert{s.Group, s.Name}] = true
	}
	rows = []Row{}
	listed := 0
	sort.SliceStable(objects, func(i, j int) bool {
		if a, b := objects[i].GetNamespace(), objects[j].GetNamespace(); a != b {
			return a < b
		}
		return objects[i].GetName() < objects[j].GetName()
	})
	for i := range objects {
		obj := &objects[i]
		src, tracked := Origin(obj, track)
		managed := ""
		if src == SourceGitops && obj.GetLabels()[ManagedByLabel] == ManagedByKubeast {
			managed = ManagedByKubeast
		}
		canEdit, unsupported := Editable(obj, tracked, target, clusterID)
		groups, _, _ := unstructured.NestedSlice(obj.Object, "spec", "groups")
		for _, g := range groups {
			gm, ok := g.(map[string]any)
			if !ok {
				continue
			}
			groupName, _ := gm["name"].(string)
			rules, _ := gm["rules"].([]any)
			for _, r := range rules {
				rm, ok := r.(map[string]any)
				if !ok {
					continue
				}
				alert, _ := rm["alert"].(string)
				if alert == "" {
					continue // a recording rule
				}
				if len(rows) == MaxListedRules || listed > maxListedBytes {
					return rows, true
				}
				expr, _ := rm["expr"].(string)
				wait, _ := rm["for"].(string)
				severity, _, _ := unstructured.NestedString(rm, "labels", "severity")
				row := Row{Namespace: obj.GetNamespace(), Name: obj.GetName(), Source: src, Managed: managed, Editable: canEdit, Unsupported: unsupported,
					ResourceVersion: obj.GetResourceVersion(), Group: cut(groupName), Alert: cut(alert), Expr: cut(expr),
					For: cut(wait), Severity: cut(severity), Loaded: "unknown"}
				if d, err := model.ParseDuration(wait); err == nil {
					row.For = d.String()
				}
				if read {
					if s, ok := byRule[ruleRef{groupName, alert, sameExpr(expr)}]; ok {
						row.Loaded, row.State, row.Health, row.LastError = "yes", s.State, s.Health, cut(s.LastError)
					} else if !shared && !byName[groupAlert{groupName, alert}] {
						row.Loaded = "no"
					}
				}
				listed += len(row.Expr) + len(row.LastError)
				rows = append(rows, row)
			}
		}
	}
	return rows, false
}

// AlertNames is the alerting rule names of every object other than namespace/name, however many.
func AlertNames(objects []unstructured.Unstructured, namespace, name string) map[string]bool {
	names := map[string]bool{}
	for i := range objects {
		obj := &objects[i]
		if obj.GetNamespace() == namespace && obj.GetName() == name {
			continue
		}
		groups, _ := obj.Object["spec"].(map[string]any)
		list, _ := groups["groups"].([]any)
		for _, g := range list {
			gm, _ := g.(map[string]any)
			rules, _ := gm["rules"].([]any)
			for _, r := range rules {
				rm, _ := r.(map[string]any)
				if alert, _ := rm["alert"].(string); alert != "" {
					names[alert] = true
				}
			}
		}
	}
	return names
}

func cut(s string) string {
	if len(s) <= maxListedText {
		return s
	}
	return strings.ToValidUTF8(s[:maxListedText], "")
}
