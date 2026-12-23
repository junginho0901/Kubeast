package gitops

import (
	"fmt"
	"strings"
)

// The summaries of the GitOps objects, one function each, used by the GitOps screens (k8s-service) and by the AI tool
// gitops_status (tool-server), so the two say the same. Each takes the object as the API serves it and keeps the fields an
// operator reads first; a field the object lacks is left out, never guessed.

const (
	StageOK       = "ok"
	StageWarning  = "warning"
	StageCritical = "critical"
	StageUnknown  = "unknown"

	conditionsCap = 5
	resourcesCap  = 10
)

// worstStage is the more serious of two stages: critical, warning, unknown, ok. An unknown is never taken for an ok.
func worstStage(a, b string) string {
	rank := map[string]int{StageOK: 0, StageUnknown: 1, StageWarning: 2, StageCritical: 3}
	if rank[b] > rank[a] {
		return b
	}
	return a
}

// ArgoSyncStage is the stage of an Argo CD sync status.
func ArgoSyncStage(status string) string {
	switch status {
	case "Synced":
		return StageOK
	case "OutOfSync":
		return StageWarning
	}
	return StageUnknown
}

// ArgoHealthStage is the stage of an Argo CD health status.
func ArgoHealthStage(status string) string {
	switch status {
	case "Healthy":
		return StageOK
	case "Progressing", "Suspended", "Missing":
		return StageWarning
	case "Degraded":
		return StageCritical
	}
	return StageUnknown
}

// RolloutStage is the stage of an Argo Rollouts phase.
func RolloutStage(phase string) string {
	switch phase {
	case "Healthy":
		return StageOK
	case "Progressing", "Paused":
		return StageWarning
	case "Degraded":
		return StageCritical
	}
	return StageUnknown
}

// StripCredentials takes the user and password out of a URL ("https://user:token@host/path" is "https://host/path") and
// the query and fragment, where a token may be passed. A text that is not a URL with a scheme (an scp-style "git@host:org/repo")
// has no password in it and is returned as it is.
func StripCredentials(raw string) string {
	scheme := strings.Index(raw, "://")
	if scheme < 0 {
		return raw
	}
	rest := raw[scheme+3:]
	// An authority with no "@" whose first path segment holds one is a user and password with a "/" in it that was not
	// encoded ("user:12/ss@host/r", "tok/en@host/r"): what is kept is what follows the last "@", the safer part to lose
	// (a path that really holds "@" in its first segment loses its front too).
	if end := strings.IndexByte(rest, '/'); end >= 0 && !strings.ContainsAny(rest[:end], "@?#") && !strings.HasPrefix(rest, "[") {
		seg := rest[end+1:]
		if e := strings.IndexAny(seg, "/?#"); e >= 0 {
			seg = seg[:e]
		}
		if strings.Contains(seg, "@") {
			return raw[:scheme+3] + hostAndPath(rest[strings.LastIndex(rest, "@")+1:])
		}
	}
	// A password with a "/", "?" or "#" it did not encode ends the authority early, before its "@": "user:pa/ss@host". An
	// authority with a colon and no "@", whose part after the colon is not a port, is such a user and password, so what is
	// kept is what follows the last "@" of the text (the hidden part is the safer one to lose).
	if end := strings.IndexAny(rest, "/?#"); end >= 0 && !strings.Contains(rest[:end], "@") && !strings.HasPrefix(rest, "[") {
		if colon := strings.Index(rest[:end], ":"); colon >= 0 && !allDigits(rest[colon+1:end]) {
			if at := strings.LastIndex(rest, "@"); at >= 0 {
				return raw[:scheme+3] + hostAndPath(rest[at+1:])
			}
		}
	}
	return raw[:scheme+3] + hostAndPath(rest)
}

func allDigits(s string) bool {
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// hostAndPath is the text after the scheme without its query, fragment and user information.
func hostAndPath(rest string) string {
	if cut := strings.IndexAny(rest, "?#"); cut >= 0 {
		rest = rest[:cut]
	}
	authorityEnd := strings.Index(rest, "/")
	if authorityEnd < 0 {
		authorityEnd = len(rest)
	}
	if at := strings.LastIndex(rest[:authorityEnd], "@"); at >= 0 {
		rest = rest[at+1:]
	}
	return rest
}

// SummarizeApplication keeps the fields of an Argo CD Application an operator reads first. The keys sync_status,
// health_status and problem drive sorting and filtering by the AI tool, which removes them from its answer; the stage
// keys are for the screens.
func SummarizeApplication(app map[string]interface{}) map[string]interface{} {
	meta, _ := app["metadata"].(map[string]interface{})
	spec, _ := app["spec"].(map[string]interface{})
	status, _ := app["status"].(map[string]interface{})
	out := map[string]interface{}{
		"name":      meta["name"],
		"namespace": meta["namespace"],
		"project":   spec["project"],
	}
	if src, ok := spec["source"].(map[string]interface{}); ok {
		out["source"] = sourceSummary(src)
	}
	if srcs, ok := spec["sources"].([]interface{}); ok && len(srcs) > 0 {
		list := make([]map[string]interface{}, 0, len(srcs))
		for _, s := range srcs {
			if m, ok := s.(map[string]interface{}); ok {
				list = append(list, sourceSummary(m))
			}
		}
		out["sources"] = list
	}
	if dest, ok := spec["destination"].(map[string]interface{}); ok {
		d := map[string]interface{}{}
		for _, k := range []string{"server", "name", "namespace"} {
			if v, ok := dest[k].(string); ok && v != "" {
				if k == "server" {
					v = StripCredentials(v)
				}
				d[k] = v
			}
		}
		out["destination"] = d
	}
	if policy, ok := spec["syncPolicy"].(map[string]interface{}); ok {
		if auto, ok := policy["automated"].(map[string]interface{}); ok {
			out["automated"] = map[string]interface{}{"prune": auto["prune"] == true, "self_heal": auto["selfHeal"] == true}
		}
	}

	sync, _ := status["sync"].(map[string]interface{})
	health, _ := status["health"].(map[string]interface{})
	syncStatus := stringOr(sync["status"], "Unknown")
	healthStatus := stringOr(health["status"], "Unknown")
	out["sync"] = map[string]interface{}{"status": syncStatus, "revision": ShortRevision(sync["revision"])}
	h := map[string]interface{}{"status": healthStatus}
	if msg, _ := health["message"].(string); msg != "" {
		h["message"] = msg
	}
	out["health"] = h
	problem := syncStatus != "Synced" || healthStatus != "Healthy"
	syncStage, healthStage := ArgoSyncStage(syncStatus), ArgoHealthStage(healthStatus)
	stage := worstStage(syncStage, healthStage)

	if op, ok := status["operationState"].(map[string]interface{}); ok {
		o := map[string]interface{}{"phase": op["phase"]}
		for k, key := range map[string]string{"message": "message", "startedAt": "started_at", "finishedAt": "finished_at", "retryCount": "retry_count"} {
			if v := op[k]; v != nil && v != "" {
				o[key] = v
			}
		}
		if phase, _ := op["phase"].(string); phase == "Failed" || phase == "Error" {
			problem = true
			stage = worstStage(stage, StageCritical)
			o["stage"] = StageCritical
		}
		out["operation"] = o
	}
	if conds, ok := status["conditions"].([]interface{}); ok && len(conds) > 0 {
		list := make([]map[string]interface{}, 0, conditionsCap)
		for _, c := range conds {
			m, _ := c.(map[string]interface{})
			if t, _ := m["type"].(string); strings.HasSuffix(t, "Error") {
				problem = true
				stage = worstStage(stage, StageCritical)
			}
			if len(list) < conditionsCap {
				list = append(list, map[string]interface{}{"type": m["type"], "message": m["message"]})
			}
		}
		out["conditions"] = list
		out["conditions_total"] = len(conds)
	}
	if resources, ok := status["resources"].([]interface{}); ok {
		problems := make([]map[string]interface{}, 0)
		for _, r := range resources {
			m, _ := r.(map[string]interface{})
			rs, _ := m["status"].(string)
			rh, _ := m["health"].(map[string]interface{})
			hs, _ := rh["status"].(string)
			if (rs == "" || rs == "Synced") && (hs == "" || hs == "Healthy") {
				continue
			}
			p := map[string]interface{}{"kind": m["kind"], "name": m["name"], "sync": rs, "health": hs}
			if ns, _ := m["namespace"].(string); ns != "" {
				p["namespace"] = ns
			}
			if msg, _ := rh["message"].(string); msg != "" {
				p["message"] = msg
			}
			problems = append(problems, p)
		}
		out["resources"] = map[string]interface{}{"total": len(resources), "problems": len(problems)}
		if len(problems) > 0 {
			if len(problems) > resourcesCap {
				problems = problems[:resourcesCap]
				out["problem_resources_truncated"] = true
			}
			out["problem_resources"] = problems
		}
	}
	if ra := status["reconciledAt"]; ra != nil {
		out["reconciled_at"] = ra
	}
	out["sync_status"] = syncStatus
	out["health_status"] = healthStatus
	out["sync_stage"] = syncStage
	out["health_stage"] = healthStage
	out["stage"] = stage
	out["problem"] = problem
	return out
}

func sourceSummary(src map[string]interface{}) map[string]interface{} {
	s := map[string]interface{}{}
	for k, key := range map[string]string{"repoURL": "repo", "path": "path", "chart": "chart", "targetRevision": "target_revision"} {
		if v, ok := src[k].(string); ok && v != "" {
			if key == "repo" {
				v = StripCredentials(v)
			}
			s[key] = v
		}
	}
	return s
}

// SummarizeFlux keeps the fields of a Flux object (a Kustomization, a HelmRelease or a source) an operator reads first:
// the Ready condition with its reason, whether it is suspended, the revision and where it comes from. The stage is
// critical for Ready False, also while it is reconciling: Flux keeps Reconciling True (ProgressingWithRetry) on an object
// that failed and is tried again. It is warning for one otherwise reconciling, whatever Ready says then (Flux writes
// Unknown), and for a suspended one, and unknown for one with neither condition.
func SummarizeFlux(obj map[string]interface{}) map[string]interface{} {
	meta, _ := obj["metadata"].(map[string]interface{})
	spec, _ := obj["spec"].(map[string]interface{})
	status, _ := obj["status"].(map[string]interface{})
	out := map[string]interface{}{
		"name":      meta["name"],
		"namespace": meta["namespace"],
		"kind":      obj["kind"],
	}
	suspended := spec["suspend"] == true
	out["suspended"] = suspended

	ready := map[string]interface{}{"status": "Unknown"}
	reconciling := false
	hasReady := false
	if conds, ok := status["conditions"].([]interface{}); ok {
		for _, c := range conds {
			m, _ := c.(map[string]interface{})
			switch m["type"] {
			case "Ready":
				hasReady = true
				ready["status"] = stringOr(m["status"], "Unknown")
				if v, _ := m["reason"].(string); v != "" {
					ready["reason"] = v
				}
				if v, _ := m["message"].(string); v != "" {
					ready["message"] = v
				}
			case "Reconciling":
				reconciling = m["status"] == "True"
			}
		}
	}
	stage := StageUnknown
	switch {
	case hasReady && ready["status"] == "False":
		stage = StageCritical
	case reconciling, suspended:
		stage = StageWarning
	case hasReady && ready["status"] == "True":
		stage = StageOK
	}
	out["ready"] = ready

	revision := ""
	for _, key := range []string{"lastAppliedRevision", "lastAttemptedRevision"} {
		if v, _ := status[key].(string); v != "" {
			revision = v
			break
		}
	}
	if artifact, ok := status["artifact"].(map[string]interface{}); ok && revision == "" {
		revision, _ = artifact["revision"].(string)
	}
	if history, ok := status["history"].([]interface{}); ok && revision == "" && len(history) > 0 {
		first, _ := history[0].(map[string]interface{})
		revision, _ = first["chartVersion"].(string)
	}
	if revision != "" {
		out["revision"] = ShortRevision(revision)
	}

	if ref := fluxSourceRef(spec); ref != "" {
		out["source"] = ref
	}
	out["stage"] = stage
	out["problem"] = stage != StageOK
	return out
}

// fluxSourceRef names where a Flux object reads from: a Kustomization's or HelmRelease's source reference, or a source's own URL.
func fluxSourceRef(spec map[string]interface{}) string {
	ref, _ := spec["sourceRef"].(map[string]interface{})
	if ref == nil {
		ref, _ = spec["chartRef"].(map[string]interface{})
	}
	if ref == nil {
		if chart, ok := spec["chart"].(map[string]interface{}); ok {
			if cs, ok := chart["spec"].(map[string]interface{}); ok {
				ref, _ = cs["sourceRef"].(map[string]interface{})
			}
		}
	}
	if ref != nil {
		kind, _ := ref["kind"].(string)
		name, _ := ref["name"].(string)
		if name == "" {
			return ""
		}
		text := name
		if kind != "" {
			text = kind + "/" + name
		}
		if ns, _ := ref["namespace"].(string); ns != "" {
			text = ns + "/" + text
		}
		return text
	}
	if url, _ := spec["url"].(string); url != "" {
		return StripCredentials(url)
	}
	if bucket, _ := spec["bucketName"].(string); bucket != "" {
		return bucket
	}
	return ""
}

// SummarizeRollout keeps the fields of an Argo Rollouts Rollout an operator reads first: the strategy, the phase, the step
// of a canary and its weight (when the status gives one), the replicas and the image.
func SummarizeRollout(obj map[string]interface{}) map[string]interface{} {
	meta, _ := obj["metadata"].(map[string]interface{})
	spec, _ := obj["spec"].(map[string]interface{})
	status, _ := obj["status"].(map[string]interface{})
	out := map[string]interface{}{
		"name":      meta["name"],
		"namespace": meta["namespace"],
	}
	strategy, _ := spec["strategy"].(map[string]interface{})
	if canary, ok := strategy["canary"].(map[string]interface{}); ok {
		out["strategy"] = "canary"
		if steps, ok := canary["steps"].([]interface{}); ok && len(steps) > 0 {
			current := 0
			if v, ok := number(status["currentStepIndex"]); ok {
				current = int(v)
			}
			out["step"] = fmt.Sprintf("%d/%d", current, len(steps))
		}
		if st, ok := status["canary"].(map[string]interface{}); ok {
			if weights, ok := st["weights"].(map[string]interface{}); ok {
				if c, ok := weights["canary"].(map[string]interface{}); ok {
					if v, ok := number(c["weight"]); ok {
						out["weight"] = int(v)
					}
				}
			}
		}
	} else if _, ok := strategy["blueGreen"].(map[string]interface{}); ok {
		out["strategy"] = "blueGreen"
	}
	phase := stringOr(status["phase"], "")
	if phase != "" {
		out["phase"] = phase
	}
	if msg, _ := status["message"].(string); msg != "" {
		out["message"] = msg
	}
	desired := int64(1)
	if v, ok := number(spec["replicas"]); ok {
		desired = int64(v)
	}
	ready := int64(0)
	if v, ok := number(status["readyReplicas"]); ok {
		ready = int64(v)
	}
	out["ready"] = ready
	out["desired"] = desired
	if template, ok := spec["template"].(map[string]interface{}); ok {
		if tspec, ok := template["spec"].(map[string]interface{}); ok {
			if containers, ok := tspec["containers"].([]interface{}); ok && len(containers) > 0 {
				first, _ := containers[0].(map[string]interface{})
				if image, _ := first["image"].(string); image != "" {
					if len(containers) > 1 {
						image = fmt.Sprintf("%s (+%d)", image, len(containers)-1)
					}
					out["image"] = image
				}
			}
		}
	}
	stage := RolloutStage(phase)
	out["stage"] = stage
	out["problem"] = stage != StageOK
	return out
}

// Row is the summary of one object as a screen's list row: the summary (without the keys the AI tool sorts by) and the
// creation time.
func Row(tool string, obj map[string]interface{}) map[string]interface{} {
	var row map[string]interface{}
	switch tool {
	case "argocd":
		row = SummarizeApplication(obj)
		for _, key := range []string{"sync_status", "health_status", "problem", "conditions", "conditions_total", "resources", "problem_resources", "problem_resources_truncated", "automated", "reconciled_at"} {
			delete(row, key)
		}
	case "flux":
		row = SummarizeFlux(obj)
		delete(row, "problem")
	default:
		row = SummarizeRollout(obj)
		delete(row, "problem")
	}
	if meta, ok := obj["metadata"].(map[string]interface{}); ok {
		if created, _ := meta["creationTimestamp"].(string); created != "" {
			row["created_at"] = created
		}
	}
	return row
}

func stringOr(v interface{}, def string) string {
	if s, ok := v.(string); ok && s != "" {
		return s
	}
	return def
}

func number(v interface{}) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case int64:
		return float64(n), true
	case int:
		return float64(n), true
	}
	return 0, false
}

// ShortRevision shortens a commit hash to 8 characters and leaves a tag, a branch or a version as it is.
func ShortRevision(v interface{}) string {
	s, _ := v.(string)
	if i := strings.LastIndex(s, "@sha1:"); i >= 0 { // Flux: "main@sha1:0123…"
		s = s[:i] + "@" + shortHash(s[i+len("@sha1:"):])
		return s
	}
	if len(s) > 8 && !strings.ContainsAny(s, "./") {
		return s[:8]
	}
	return s
}

func shortHash(h string) string {
	if len(h) > 8 {
		return h[:8]
	}
	return h
}
