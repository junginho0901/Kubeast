// gitops_status reads Argo CD Application objects as the user and condenses
// them to what an operator asks: sync and health, the last operation, error
// conditions and the resources that are out of sync or unhealthy. Argo CD
// often runs in another cluster than the workloads it deploys, so the tool
// answers for the cluster it is called on and says so when the CRD is absent.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

const (
	gitopsFluxDefault    = 20
	argoApplicationsType = "applications.argoproj.io"
	gitopsAppsDefault    = 50
	gitopsAppsCap        = 100
	gitopsResourcesCap   = 10
	gitopsConditionsCap  = 5
	gitopsAlternative    = "k8s_get_resources / k8s_describe_resource for the workloads themselves, helm_read for Helm releases."
)

func handleGitopsStatus(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	switch tool := argString(args, "tool", "argocd"); tool {
	case "argocd":
	case "flux", "rollouts":
		return handleGitopsKinds(ctx, args, headers, tool)
	default:
		return "", wrapBadRequest("tool must be argocd, flux or rollouts")
	}
	namespace := argString(args, "namespace", "")
	name := argString(args, "name", "")
	if name != "" && namespace == "" {
		return "", wrapBadRequest("name needs namespace (the Application's own namespace, usually argocd)")
	}
	// A grant limited to namespaces reads each of its own, as a custom resource list does on the screens.
	targets := []string{namespace}
	var scope interface{}
	if granted := scopedNamespaces(ctx); namespace == "" && len(granted) > 0 {
		targets, scope = granted, granted
	}
	var items []interface{}
	var notes []string
	refusal := ""
	for _, target := range targets {
		cmd, where, err := listArgs(ctx, map[string]interface{}{"resource_type": argoApplicationsType, "namespace": target})
		if err != nil {
			return "", err
		}
		if scope == nil {
			scope = where
		}
		if name != "" {
			cmd = append([]string{"get", argoApplicationsType, name}, cmd[2:]...)
		}
		list, res, err := getJSONList(ctx, headers, cmd, "Application", target)
		if err != nil {
			return "", err
		}
		if res != "" {
			var failure map[string]interface{}
			if json.Unmarshal([]byte(res), &failure) == nil && failure["status"] == "unknown_kind" {
				return unavailableResult("gitops_status",
					"Argo CD is not installed in this cluster (no applications.argoproj.io). Application objects live where Argo CD runs — call gitops_status on that cluster (the management cluster when Argo CD is central).",
					gitopsAlternative)
			}
			if refusal == "" {
				refusal = res
			}
			notes = append(notes, fmt.Sprintf("%s: %v (%v)", target, failure["status"], failure["reason"]))
			continue
		}
		found := itemsOf(list)
		if found == nil && list["metadata"] != nil {
			found = []interface{}{list}
		}
		items = append(items, found...)
	}
	if len(notes) == len(targets) {
		return refusal, nil
	}

	project := argString(args, "project", "")
	destNS := argString(args, "destination_namespace", "")
	onlyProblems := argBool(args, "only_problems")
	limit := argInt(args, "limit", gitopsAppsDefault)
	if limit < 1 || limit > gitopsAppsCap {
		limit = gitopsAppsCap
	}

	syncCounts := map[string]int{}
	healthCounts := map[string]int{}
	apps := make([]map[string]interface{}, 0, len(items))
	for _, it := range items {
		app, ok := it.(map[string]interface{})
		if !ok {
			continue
		}
		s := gitops.SummarizeApplication(app)
		if project != "" && fmt.Sprint(s["project"]) != project {
			continue
		}
		if destNS != "" {
			dest, _ := s["destination"].(map[string]interface{})
			if fmt.Sprint(dest["namespace"]) != destNS {
				continue
			}
		}
		syncCounts[s["sync_status"].(string)]++
		healthCounts[s["health_status"].(string)]++
		if onlyProblems && !s["problem"].(bool) {
			continue
		}
		apps = append(apps, s)
	}
	// Problems first, then by namespace/name, so a capped list keeps what matters.
	sort.SliceStable(apps, func(i, j int) bool {
		pi, pj := apps[i]["problem"].(bool), apps[j]["problem"].(bool)
		if pi != pj {
			return pi
		}
		return fmt.Sprint(apps[i]["namespace"], "/", apps[i]["name"]) < fmt.Sprint(apps[j]["namespace"], "/", apps[j]["name"])
	})
	matched := len(apps)
	truncated := false
	if len(apps) > limit {
		apps = apps[:limit]
		truncated = true
	}
	for _, a := range apps {
		for _, key := range []string{"sync_status", "health_status", "problem", "stage", "sync_stage", "health_stage"} {
			delete(a, key)
		}
	}
	out := map[string]interface{}{
		"resource":           argoApplicationsType,
		"scope":              scope,
		"applications_total": len(items),
		"counts":             map[string]interface{}{"sync": syncCounts, "health": healthCounts},
		"matched":            matched,
		"applications":       apps,
	}
	if project != "" || destNS != "" || onlyProblems || name != "" {
		out["filter"] = map[string]interface{}{"name": name, "project": project, "destination_namespace": destNS, "only_problems": onlyProblems}
	}
	if truncated {
		out["truncated"] = true
	}
	if len(notes) > 0 {
		out["notes"] = notes
	}
	if len(items) == 0 {
		out["hint"] = fmt.Sprintf("No Argo CD Applications in %v. If Argo CD runs in another cluster (a management cluster), call gitops_status there; the Application's own namespace is usually argocd.", scope)
	}
	return marshalJSON(out)
}

// gitopsKindTypes are the kinds each tool other than Argo CD reads, as kubectl names them.
var gitopsKindTypes = map[string][]string{
	"flux": {
		"kustomizations.kustomize.toolkit.fluxcd.io", "helmreleases.helm.toolkit.fluxcd.io", "gitrepositories.source.toolkit.fluxcd.io",
		"ocirepositories.source.toolkit.fluxcd.io", "helmrepositories.source.toolkit.fluxcd.io", "buckets.source.toolkit.fluxcd.io",
	},
	"rollouts": {"rollouts.argoproj.io"},
}

// handleGitopsKinds is gitops_status for Flux and Argo Rollouts: the objects of each kind the cluster serves, summarised
// as the GitOps screens summarise them (services/pkg/gitops), problems first, with counts by stage and, for a kind that
// could not be read, why. Repository addresses are left out; a refused kind is named, never counted as none.
func handleGitopsKinds(ctx context.Context, args map[string]interface{}, headers http.Header, tool string) (string, error) {
	if argString(args, "name", "") != "" {
		return "", wrapBadRequest("name applies to tool argocd only")
	}
	namespace := argString(args, "namespace", "")
	targets := []string{namespace}
	var scope interface{}
	if granted := scopedNamespaces(ctx); namespace == "" && len(granted) > 0 {
		targets, scope = granted, granted
	}
	var items []map[string]interface{}
	var notes []string
	var kindsRead []string
	refusal := ""
	notInstalled := 0
	types := gitopsKindTypes[tool]
	for _, typ := range types {
		read := false
		for _, target := range targets {
			cmd, where, err := listArgs(ctx, map[string]interface{}{"resource_type": typ, "namespace": target})
			if err != nil {
				return "", err
			}
			if scope == nil {
				scope = where
			}
			list, res, err := getJSONList(ctx, headers, cmd, typ, target)
			if err != nil {
				return "", err
			}
			if res != "" {
				var failure map[string]interface{}
				_ = json.Unmarshal([]byte(res), &failure)
				if failure["status"] == "unknown_kind" {
					notInstalled++
					break
				}
				if refusal == "" {
					refusal = res
				}
				notes = append(notes, fmt.Sprintf("%s in %s: not read, %v (%v)", typ, scopeLabel(target), failure["status"], failure["reason"]))
				continue
			}
			read = true
			for _, it := range itemsOf(list) {
				if obj, ok := it.(map[string]interface{}); ok {
					items = append(items, summarizeGitopsKind(tool, obj))
				}
			}
		}
		if read {
			kindsRead = append(kindsRead, typ)
		}
	}
	if notInstalled == len(types) {
		return unavailableResult("gitops_status",
			fmt.Sprintf("%s is not installed in this cluster (none of its kinds is served). Its objects live where the controller runs; call gitops_status on that cluster.", map[string]string{"flux": "Flux", "rollouts": "Argo Rollouts"}[tool]),
			gitopsAlternative)
	}
	if len(kindsRead) == 0 {
		return refusal, nil
	}

	stages := map[string]int{}
	for _, it := range items {
		stages[fmt.Sprint(it["stage"])]++
	}
	onlyProblems := argBool(args, "only_problems")
	limit := argInt(args, "limit", gitopsFluxDefault)
	if limit < 1 || limit > gitopsAppsCap {
		limit = gitopsAppsCap
	}
	shown := make([]map[string]interface{}, 0, len(items))
	for _, it := range items {
		if onlyProblems && it["stage"] == gitops.StageOK {
			continue
		}
		shown = append(shown, it)
	}
	sort.SliceStable(shown, func(i, j int) bool {
		si, sj := gitopsStageRank(shown[i]["stage"]), gitopsStageRank(shown[j]["stage"])
		if si != sj {
			return si > sj
		}
		return fmt.Sprint(shown[i]["namespace"], "/", shown[i]["name"]) < fmt.Sprint(shown[j]["namespace"], "/", shown[j]["name"])
	})
	matched := len(shown)
	truncated := false
	if len(shown) > limit {
		shown, truncated = shown[:limit], true
	}
	out := map[string]interface{}{
		"tool":       tool,
		"scope":      scope,
		"kinds_read": kindsRead,
		"total":      len(items),
		"counts":     map[string]interface{}{"stage": stages},
		"matched":    matched,
		"items":      shown,
	}
	if truncated {
		out["truncated"] = true
	}
	if len(notes) > 0 {
		out["notes"] = notes
	}
	return marshalJSON(out)
}

func scopeLabel(namespace string) string {
	if namespace == "" {
		return "all namespaces"
	}
	return namespace
}

func gitopsStageRank(stage interface{}) int {
	switch stage {
	case gitops.StageCritical:
		return 3
	case gitops.StageWarning:
		return 2
	case gitops.StageUnknown:
		return 1
	}
	return 0
}

// summarizeGitopsKind is one object as the chat reads it: the screens' summary without the repository address.
func summarizeGitopsKind(tool string, obj map[string]interface{}) map[string]interface{} {
	var s map[string]interface{}
	if tool == "flux" {
		s = gitops.SummarizeFlux(obj)
	} else {
		s = gitops.SummarizeRollout(obj)
	}
	delete(s, "problem")
	if src, _ := s["source"].(string); strings.Contains(src, "://") || strings.Contains(src, "@") {
		delete(s, "source")
	}
	return s
}

func stringOr(v interface{}, def string) string {
	if s, ok := v.(string); ok && s != "" {
		return s
	}
	return def
}
