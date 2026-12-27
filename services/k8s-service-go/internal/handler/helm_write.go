package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"k8s.io/apimachinery/pkg/util/rand"
	"sigs.k8s.io/yaml"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/helm"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// --- Helm write endpoints (v1.1) ---
//
// Every mutation must:
//   - gate on resource.helm.<verb>
//   - emit an audit record under audit.ServiceHelm before it runs
//     (recordHelmStarted) and one with its outcome (recordHelmAudit)
//   - be safe to invoke with dryRun=true for UI preview before the
//     confirmed apply
//
// The dry-run path is intentionally NOT audited — it performs no
// mutation and auditing every preview keystroke would swamp the log.

// RollbackHelmRelease handles POST /api/v1/helm/releases/{namespace}/{name}/rollback.
func (h *Handler) RollbackHelmRelease(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.rollback"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")

	var req helm.RollbackRequest
	if err := decodeJSON(r, &req); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Revision <= 0 {
		response.Error(w, http.StatusBadRequest, "revision must be positive")
		return
	}

	if !req.DryRun {
		h.recordHelmStarted(r, "helm.release.rollback", name, ns, nil, map[string]any{"toRevision": req.Revision})
	}
	result, err := h.helmSvc.Rollback(r.Context(), ns, name, req.Revision, req.DryRun)

	// The apply path is audited as a rollback. A dry-run changes nothing; its
	// manifest diff is a reveal like the revision diff (revealDryRunDiff).
	if !req.DryRun {
		// A revision that is not known (0) is left out of the row, not written as one.
		var before json.RawMessage
		row := map[string]any{
			"phase":      "finished",
			"toRevision": req.Revision,
		}
		if result != nil && result.FromRevision > 0 {
			before = audit.MustJSON(map[string]any{"revision": result.FromRevision})
		}
		if result != nil && result.NewRevision > 0 {
			row["newRevision"] = result.NewRevision
		}
		if result != nil && len(result.DeletedRevisions) > 0 {
			row["deletedRevisions"] = result.DeletedRevisions
		}
		h.recordHelmAudit(r, "helm.release.rollback", "release", name, ns, err, before, audit.MustJSON(row))
	}

	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	if req.DryRun && !h.revealDryRunDiff(w, r, ns, name, "rollback dry-run", &result.Diff, result.MaskedDiff) {
		return
	}
	response.JSON(w, http.StatusOK, result)
}

// TestHelmRelease handles POST /api/v1/helm/releases/{namespace}/{name}/test.
// Runs the release's helm test hooks (usually Pod kind with the
// helm.sh/hook=test annotation) and reports per-hook pass/fail.
func (h *Handler) TestHelmRelease(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.test"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")

	h.recordHelmStarted(r, "helm.release.test", name, ns, nil, map[string]any{})
	result, err := h.helmSvc.Test(r.Context(), ns, name)

	// Audit whether the test ran, success vs failure is captured via
	// the Result field (error from action.ReleaseTesting means a hook
	// failed, which for operators is a meaningful outcome).
	payload := map[string]any{"phase": "finished"}
	if result != nil {
		payload["success"], payload["hookCount"] = result.Success, len(result.Hooks)
	}
	h.recordHelmAudit(r, "helm.release.test", "release", name, ns, err, nil, audit.MustJSON(payload))

	status, body := helmTestAnswer(result, err)
	if status == 0 {
		h.handleHelmError(w, err)
		return
	}
	response.JSON(w, status, body)
}

// helmTestAnswer is what a test run answers. A hook that failed is the test's result, which the screen shows hook by
// hook, not a failure of the service; status 0 is an error with no result, for handleHelmError.
func helmTestAnswer(result *helm.TestResult, err error) (int, any) {
	if err == nil {
		return http.StatusOK, result
	}
	if result == nil || len(result.Hooks) == 0 {
		return 0, nil
	}
	result.Error = response.Public(err)
	return http.StatusOK, result
}

// UpgradeHelmValues handles PUT /api/v1/helm/releases/{namespace}/{name}/values.
// Chart version is preserved — only the user-supplied values map is
// replaced. See docs/helm-plan.md Q5 for why chart upgrade is deferred.
func (h *Handler) UpgradeHelmValues(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.upgrade"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")

	var req helm.UpgradeValuesRequest
	if err := decodeJSON(r, &req); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	var result *helm.UpgradeResult
	var err error
	ctx := r.Context()
	if len(req.ConfirmRemoved) > 0 {
		ctx = helm.ConfirmRemovals(ctx, req.ConfirmRemoved...)
	}
	if !req.DryRun {
		h.recordHelmStarted(r, "helm.release.upgrade", name, ns, audit.MustJSON(map[string]any{"fromRevision": req.FromRevision}),
			map[string]any{"values_keys": helmValuesKeys(req.Values), "values_len": len(req.Values)})
	}
	if h.canForCluster(r, "resource.secret.reveal") {
		result, err = h.helmSvc.UpgradeValues(ctx, ns, name, req.Values, req.DryRun, req.FromRevision)
	} else {
		result, err = h.helmSvc.UpgradeValuesWithoutReveal(ctx, ns, name, req.Values, req.DryRun, req.FromRevision)
	}

	if !req.DryRun {
		fromRev := req.FromRevision // a write with no result still says which revision it was sent from
		newRev := 0
		var kept, changed []string
		var deleted []int
		if result != nil && err == nil {
			fromRev = result.FromRevision
			newRev = result.NewRevision
			kept = result.KeptMasked
			changed = result.ChangedMasked
		}
		if result != nil {
			deleted = result.DeletedRevisions
		}
		before := audit.MustJSON(map[string]any{"fromRevision": fromRev})
		after := helmValuesAudit(newRev, req.Values, kept, changed, deleted)
		h.recordHelmAudit(r, "helm.release.upgrade", "release", name, ns, helmValuesAuditError(helm.Recorded(err), req.Values), before, after)
	}

	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	if req.DryRun && !h.revealDryRunDiff(w, r, ns, name, "upgrade dry-run", &result.Diff, result.MaskedDiff) {
		return
	}
	response.JSON(w, http.StatusOK, result)
}

// recordHelmStarted writes a Helm write's row before it runs: a service that stops under the write writes no other.
// The result is unknown, since this row does not say how the write ended; the row of the outcome follows it. The two have
// one Request-ID, made here when the request came with none.
func (h *Handler) recordHelmStarted(r *http.Request, action, name, ns string, before json.RawMessage, after map[string]any) {
	if h == nil || h.auditStore == nil {
		return
	}
	if r.Header.Get("X-Request-ID") == "" {
		r.Header.Set("X-Request-ID", rand.String(12))
	}
	rec := auditBase(r, audit.ServiceHelm, action, "release", name, ns)
	after["phase"] = "started"
	rec.Before, rec.After, rec.Result = before, audit.MustJSON(after), audit.ResultUnknown
	_, _ = h.auditStore.Write(r.Context(), rec) // the store counts and logs a failure
}

// helmValuesKeys are the top-level key names of values YAML, none when it does not parse as a map.
func helmValuesKeys(values string) []string {
	keys := []string{}
	var parsed map[string]any
	if yaml.Unmarshal([]byte(values), &parsed) == nil {
		for k := range parsed {
			keys = append(keys, k)
		}
		sort.Strings(keys)
	}
	return keys
}

// helmValuesAudit says what an upgrade sent without its text: the row reaches the
// log pipeline and the sinks and cannot be deleted, and values hold passwords. No
// hash either, since it can be guessed against a short value; newRevision names
// the values in the release's own history. kept names where a value hidden from the caller stayed, by its keys, and
// changed where one was written over or removed. deleted are the revisions Helm deleted to keep the newest
// features.helmReleases.maxHistory, which no later read of the release shows.
func helmValuesAudit(newRevision int, values string, kept, changed []string, deleted []int) json.RawMessage {
	keys := helmValuesKeys(values)
	row := map[string]any{
		"phase":       "finished",
		"newRevision": newRevision,
		"values_keys": keys,
		"values_len":  len(values),
	}
	if len(kept) > 0 {
		row["kept_masked"] = kept
	}
	if len(changed) > 0 {
		row["changed_masked"] = changed
	}
	if len(deleted) > 0 {
		row["deletedRevisions"] = deleted
	}
	return audit.MustJSON(row)
}

// helmValueMinLen is the shortest value taken out of an error: shorter words are no
// credential and would cut into the reason.
const helmValueMinLen = 4

// helmValuesAuditError is an upgrade's error as the audit row keeps it: a chart schema's
// or the API server's refusal quotes the value it refused. The caller's answer keeps the original.
func helmValuesAuditError(err error, values string) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, helm.ErrInvalidValues) {
		return helm.ErrInvalidValues
	}
	if errors.Is(err, helm.ErrMaskedValues) || errors.Is(err, helm.ErrSubcharts) {
		return err // names keys or subcharts, no value
	}
	var parsed any
	if yaml.Unmarshal([]byte(values), &parsed) != nil {
		return err // failed before the values were read, so the error cannot quote them
	}
	texts := helmValueTexts(parsed, nil)
	sort.Slice(texts, func(i, j int) bool { return len(texts[i]) > len(texts[j]) }) // a value inside a longer one goes last
	msg := err.Error()
	for _, text := range texts {
		quoted := strconv.Quote(text)
		quoted = quoted[1 : len(quoted)-1]
		// as is, as Go and the API server quote it, and as the chart schema's validator does
		for _, form := range []string{text, quoted, strings.ReplaceAll(strings.ReplaceAll(quoted, `\"`, `"`), `'`, `\'`)} {
			msg = strings.ReplaceAll(msg, form, "***")
		}
	}
	return errors.New(msg)
}

// helmValueTexts lists the string values of parsed YAML, at any depth.
func helmValueTexts(v any, out []string) []string {
	switch tv := v.(type) {
	case map[string]any:
		for _, inner := range tv {
			out = helmValueTexts(inner, out)
		}
	case []any:
		for _, inner := range tv {
			out = helmValueTexts(inner, out)
		}
	case string:
		if utf8.RuneCountInString(tv) >= helmValueMinLen {
			out = append(out, tv)
		}
	}
	return out
}

// UninstallHelmRelease handles DELETE /api/v1/helm/releases/{namespace}/{name}.
// Query params: keepHistory=true|false (default false), dryRun=true|false.
// The UI is expected to call with dryRun=true first, then re-POST with
// dryRun=false only after the user types the release name into the
// confirm modal — this endpoint itself does not enforce that workflow.
// uninstallConfirmed enforces the "type the release name" confirmation on the
// server: a real uninstall must carry ?confirm=<release name>. Dry runs are
// read-only previews and need no confirmation.
func uninstallConfirmed(confirm, name string, dryRun bool) bool {
	return dryRun || (name != "" && confirm == name)
}

func (h *Handler) UninstallHelmRelease(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.uninstall"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	keepHistory := queryParamBool(r, "keepHistory", false)
	dryRun := queryParamBool(r, "dryRun", false)
	if !uninstallConfirmed(r.URL.Query().Get("confirm"), name, dryRun) {
		response.Error(w, http.StatusBadRequest, "confirm must equal the release name")
		return
	}

	if !dryRun {
		h.recordHelmStarted(r, "helm.release.uninstall", name, ns, audit.MustJSON(map[string]any{"keepHistory": keepHistory}), map[string]any{})
	}
	result, err := h.helmSvc.Uninstall(r.Context(), ns, name, keepHistory, dryRun)

	if !dryRun {
		before := audit.MustJSON(map[string]any{
			"keepHistory": keepHistory,
		})
		h.recordHelmAudit(r, "helm.release.uninstall", "release", name, ns, err, before, audit.MustJSON(map[string]any{"phase": "finished"}))
	}

	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, result)
}
