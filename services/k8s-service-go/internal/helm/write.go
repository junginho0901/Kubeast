package helm

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage/driver"
	"sigs.k8s.io/yaml"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/textdiff"
	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// Rollback restores the release to a previous revision. When dryRun is
// true no mutation happens; instead the caller gets a unified diff
// between the current manifest and the target revision's manifest so
// the UI can show a preview before the human confirms.
//
// The dry-run diff is computed in our own process rather than routed
// through Helm's DryRun flag: action.Rollback's DryRun emits a manifest
// but not a diff, and we already have gotextdiff wired in for the
// history diff endpoint — reusing it keeps the preview semantics
// identical to what the user sees in the History tab.
func (s *Service) Rollback(ctx context.Context, namespace, name string, revision int, dryRun bool) (*RollbackResult, error) {
	if revision <= 0 {
		return nil, fmt.Errorf("revision must be positive")
	}

	current, err := s.fetchRelease(ctx, namespace, name, 0)
	if err != nil {
		return nil, err
	}
	fromRev := current.Version
	// A failure from here on still says which revision the rollback was sent from, for its audit row.
	failed := &RollbackResult{FromRevision: fromRev, ToRevision: revision}

	// Target revision must actually exist — otherwise the Helm SDK
	// returns a vague "not found" well into the rollback flow. Surface
	// it as ErrNotFound here so the handler can map to 404 before any
	// audit record is written for a guaranteed-failing operation.
	target, err := s.fetchRelease(ctx, namespace, name, revision)
	if err != nil {
		return failed, err
	}

	if dryRun {
		fromLabel := fmt.Sprintf("%s/%s@%d.manifest", namespace, name, fromRev)
		toLabel := fmt.Sprintf("%s/%s@%d.manifest", namespace, name, revision)
		return &RollbackResult{
			DryRun:       true,
			FromRevision: fromRev,
			ToRevision:   revision,
			Diff:         unifiedDiff(fromLabel, toLabel, current.Manifest, target.Manifest),
			MaskedDiff:   maskedDiff(fromLabel, toLabel, current.Manifest, target.Manifest),
		}, nil
	}

	cfg, err := s.actionConfig(ctx, namespace)
	if err != nil {
		return failed, err
	}
	cfg, pruned := notePrunes(cfg)
	r := action.NewRollback(cfg)
	r.Version = revision
	r.MaxHistory = s.maxHistory
	r.Timeout = s.hookTimeout
	// Wait is deliberately left false: we return as soon as Helm has
	// committed the new revision and let the client poll the History
	// tab for rollout progress, same as kubectl rollout.
	started := time.Now()
	err = wholeHistory(ctx, func() error { return r.Run(name) })
	if err != nil {
		var ours *release.Release
		if pruned.created > 0 {
			ours, _ = cfg.Releases.Get(name, pruned.created)
		}
		err = s.timedOut(err, started, ours)
		s.settleRollback(ctx, cfg, namespace, name, pruned.created, err)
	}
	// Before the error check: a failed attempt has recorded a failed revision.
	s.invalidateListCache(ctx)
	if err != nil {
		// pruned.created is 0 when the attempt wrote no revision.
		failed.NewRevision, failed.DeletedRevisions = pruned.created, pruned.deleted()
		return failed, maskedError(actionFailed(translateSDKError(err)), releaseRef{name, namespace}, current.Config, target.Config)
	}

	// Helm rollback bumps the revision (it records a new revision that
	// restores the chosen one), so the post-apply "latest" is not the
	// same number as the target. Fetch it to report the real outcome.
	after, err := s.fetchRelease(ctx, namespace, name, 0)
	if err != nil {
		// The mutation succeeded; surfacing a read-after-write error as
		// a rollback failure would mislead the operator. Return a best-
		// effort result and let the UI refetch history.
		return &RollbackResult{
			DryRun:           false,
			FromRevision:     fromRev,
			ToRevision:       revision,
			DeletedRevisions: pruned.deleted(),
		}, nil
	}

	status := ""
	if after.Info != nil {
		status = after.Info.Status.String()
	}
	return &RollbackResult{
		DryRun:           false,
		FromRevision:     fromRev,
		ToRevision:       revision,
		NewRevision:      after.Version,
		Status:           status,
		DeletedRevisions: pruned.deleted(),
	}, nil
}

// prunedRevisions is a storage driver that notes the revisions it deletes. Helm's storage deletes the oldest
// revisions past MaxHistory as it writes a new one (Storage.Create, removeLeastRecent), and the action's answer
// names none of them; Kubeast's upgrade and rollback are its only deletes of revisions there.
type prunedRevisions struct {
	driver.Driver
	versions []int
	// created is the revision the action wrote last with Create: a rollback's own.
	created int
}

func (p *prunedRevisions) Create(key string, rel *release.Release) error {
	err := p.Driver.Create(key, rel)
	if err == nil {
		p.created = rel.Version
	}
	return err
}

func (p *prunedRevisions) Delete(key string) (*release.Release, error) {
	rel, err := p.Driver.Delete(key)
	if err == nil && rel != nil {
		p.versions = append(p.versions, rel.Version)
	}
	return rel, err
}

// deleted is the revisions deleted, in order, or nil.
func (p *prunedRevisions) deleted() []int {
	if len(p.versions) == 0 {
		return nil
	}
	out := slices.Clone(p.versions)
	slices.Sort(out)
	return out
}

// notePrunes is cfg with a storage whose deletes are noted; cfg and its storage stay as they were.
func notePrunes(cfg *action.Configuration) (*action.Configuration, *prunedRevisions) {
	if cfg.Releases == nil || cfg.Releases.Driver == nil {
		return cfg, &prunedRevisions{}
	}
	pruned := &prunedRevisions{Driver: cfg.Releases.Driver}
	store := *cfg.Releases
	store.Driver = pruned
	noted := *cfg
	noted.Releases = &store
	return &noted, pruned
}

// nextRevisionOnly stores a new revision only as the one after the release that was read. The SDK numbers it after
// the latest it finds itself, so a later number means another save arrived since, and this one carries the older chart.
type nextRevisionOnly struct {
	driver.Driver
	next int
}

func (d nextRevisionOnly) moved(to int) error {
	return fmt.Errorf("%w: revision %d was saved while this change was prepared; preview again", ErrReleaseMoved, to)
}

// Query is how the SDK reads the history, also just before it deletes the revisions past MaxHistory, which it does
// before Create: a revision already there stops the save while nothing is deleted.
func (d nextRevisionOnly) Query(labels map[string]string) ([]*release.Release, error) {
	rels, err := d.Driver.Query(labels)
	for _, rel := range rels {
		if rel.Version >= d.next {
			return nil, d.moved(rel.Version)
		}
	}
	return rels, err
}

func (d nextRevisionOnly) Create(key string, rel *release.Release) error {
	if rel.Version != d.next {
		return d.moved(rel.Version - 1)
	}
	err := d.Driver.Create(key, rel)
	if errors.Is(err, driver.ErrReleaseExists) {
		return d.moved(rel.Version)
	}
	return err
}

func onlyNextRevision(cfg *action.Configuration, next int) *action.Configuration {
	if cfg.Releases == nil || cfg.Releases.Driver == nil {
		return cfg
	}
	store := *cfg.Releases
	store.Driver = nextRevisionOnly{Driver: cfg.Releases.Driver, next: next}
	guarded := *cfg
	guarded.Releases = &store
	return &guarded
}

// unifiedDiff is the shared myers-diff rendering used by both the
// history diff endpoint and the rollback preview. Keeping it in one
// helper means future diff-format changes (context lines, colour hints)
// land everywhere at once.
func unifiedDiff(fromLabel, toLabel, fromText, toText string) string {
	return textdiff.Unified(fromLabel, toLabel, fromText, toText)
}

// maskedDiff is unifiedDiff of the two texts masked first (Secret documents
// stripped, credential-looking values masked — services/pkg/redact). Masking
// the diff output instead does not work: its +/- line prefixes hide the YAML
// the masking reads.
func maskedDiff(fromLabel, toLabel, fromText, toText string) string {
	return unifiedDiff(fromLabel, toLabel, maskText(fromText), maskText(toText))
}

var maskOpts = redact.Options{Enabled: true, Disabled: map[string]bool{}}

func maskText(s string) string {
	out, _ := redact.Text(s, maskOpts)
	return out
}

// Test runs the release's helm test hooks (usually Pod kind with the
// helm.sh/hook=test annotation) and returns a per-hook result. Helm's
// action.ReleaseTesting streams logs which we collect into the response
// — the UI should show failures prominently because a failed test
// often indicates a broken upgrade that hasn't rolled out yet.
func (s *Service) Test(ctx context.Context, namespace, name string) (*TestResult, error) {
	cfg, err := s.actionConfig(ctx, namespace)
	if err != nil {
		return nil, err
	}

	tester := action.NewReleaseTesting(cfg)
	tester.Namespace = namespace
	tester.Timeout = s.hookTimeout

	started := time.Now()
	rel, err := tester.Run(name)
	err = s.timedOut(err, started, rel)
	// Helm returns an error when any hook fails but the release object
	// still contains the hook results, so we don't early-return here.
	result := &TestResult{Success: err == nil, Hooks: []TestHookResult{}}
	if rel == nil {
		if err != nil {
			return nil, maskedError(translateSDKError(err), releaseRef{name, namespace})
		}
		return result, nil
	}

	for _, h := range rel.Hooks {
		if !isTestHook(h.Events) {
			continue
		}
		entry := TestHookResult{Name: h.Name, Phase: string(h.LastRun.Phase)}
		// Phase "Failed" or a non-Succeeded phase marks the hook as failed.
		if h.LastRun.Phase != "Succeeded" && h.LastRun.Phase != "" {
			entry.Failed = true
		}
		// Helm stores hook logs on Release.Hooks[i].LastRun when fetch-logs
		// is enabled; the SDK does not expose a direct accessor so we
		// fall back to the rendered manifest header as a breadcrumb.
		if h.LastRun.Phase == "" {
			entry.Phase = "NotRun"
		}
		result.Hooks = append(result.Hooks, entry)
	}

	if err != nil {
		// Surface Helm's error message; the per-hook breakdown above
		// already tells the UI which hook failed.
		return result, maskedError(translateSDKError(err), releaseRef{name, namespace}, rel.Config)
	}
	return result, nil
}

// isTestHook reports whether any of a hook's registered events is "test".
// Helm v3 replaced "test-success" / "test-failure" with a single "test"
// event; we accept both for compatibility with older charts.
func isTestHook(events []release.HookEvent) bool {
	for _, e := range events {
		switch string(e) {
		case "test", "test-success", "test-failure":
			return true
		}
	}
	return false
}

// Uninstall removes a release from the cluster. When dryRun is true we
// skip the Helm call entirely and return the resource list derived
// from the stored manifest — the UI shows it as "will be deleted" so
// the operator can scan the blast radius before confirming.
//
// keepHistory controls whether Helm retains the release's revision
// secrets. Keeping history lets a later `helm rollback` resurrect the
// release; dropping it is equivalent to Helm v3's default.
func (s *Service) Uninstall(ctx context.Context, namespace, name string, keepHistory, dryRun bool) (*UninstallResult, error) {
	if dryRun {
		// GetResources fetches the release first, so a missing release
		// surfaces as ErrNotFound just like the apply path — no need
		// to fetch twice.
		resources, err := s.GetResources(ctx, namespace, name)
		if err != nil {
			return nil, err
		}
		return &UninstallResult{
			DryRun:      true,
			Release:     name,
			Namespace:   namespace,
			Resources:   resources,
			KeepHistory: keepHistory,
		}, nil
	}

	cfg, err := s.actionConfig(ctx, namespace)
	if err != nil {
		return nil, err
	}
	// The values the errors may quote, read before the release is gone; a failed read is Run's to report.
	var values map[string]interface{}
	if current, ferr := s.fetchRelease(ctx, namespace, name, 0); ferr == nil {
		values = current.Config
	}
	u := action.NewUninstall(cfg)
	u.KeepHistory = keepHistory
	u.Timeout = s.hookTimeout
	// Wait=false: return once Helm has issued the deletions, let the
	// UI refresh to show the result rather than block the request
	// for potentially minutes while finalizers drain.
	var resp *release.UninstallReleaseResponse
	started := time.Now()
	err = wholeHistory(ctx, func() (err error) {
		resp, err = u.Run(name)
		return err
	})
	// Before the error check: a failed attempt has left the release uninstalling.
	s.invalidateListCache(ctx)
	if err != nil {
		var rel *release.Release
		if resp != nil {
			rel = resp.Release
		}
		if rel != nil {
			values = rel.Config
		}
		err = actionFailed(deletedWithErrors(err, s.timedOut(translateSDKError(err), started, rel)))
		return nil, maskedError(err, releaseRef{name, namespace}, values)
	}

	info := ""
	if resp != nil && resp.Release != nil && resp.Release.Info != nil {
		info = MaskReason(resp.Release.Info.Description, name, namespace, resp.Release.Config)
	}
	return &UninstallResult{
		DryRun:      false,
		Release:     name,
		Namespace:   namespace,
		KeepHistory: keepHistory,
		Info:        info,
	}, nil
}

// UpgradeValues re-runs a release with a new user-supplied values map,
// keeping the already-installed chart version intact. Chart version
// upgrades are deferred to v1.2 (docs/helm-plan.md Q5) because their
// failure modes (CRD breaking changes, image tag jumps) deserve more
// explicit confirmation than a values edit.
//
// valuesYAML is parsed here rather than in the handler so tests that
// drive the service directly do not have to hand-shape a
// map[string]interface{}.
func (s *Service) UpgradeValues(ctx context.Context, namespace, name, valuesYAML string, dryRun bool, previewed ...int) (*UpgradeResult, error) {
	differs := false
	result, err := s.upgradeValues(ctx, namespace, name, valuesYAML, dryRun, previewed, func(current *release.Release, vals map[string]interface{}) (map[string]interface{}, error) {
		differs = valuesDiffer(vals, plainValues(current.Config))
		return vals, nil
	})
	if err != nil {
		return result, err // the revisions deleted before the error, if any
	}
	result.ValuesChanged = differs
	return result, nil
}

// UpgradeValuesWithoutReveal is UpgradeValues for an editor who read the values masked (masked_values.go). Its result names
// where a hidden value stayed and where one was written over or removed, and no value comes back in its error.
func (s *Service) UpgradeValuesWithoutReveal(ctx context.Context, namespace, name, valuesYAML string, dryRun bool, previewed ...int) (*UpgradeResult, error) {
	kept := &keptValues{}
	var stored, sent map[string]interface{}
	ref := releaseRef{name, namespace}
	result, err := s.upgradeValues(ctx, namespace, name, valuesYAML, dryRun, previewed, func(current *release.Release, vals map[string]interface{}) (map[string]interface{}, error) {
		var restored map[string]interface{}
		stored, sent = current.Config, vals
		restored, kept = keepMaskedValues(vals, current.Config)
		return restored, kept.refusal()
	})
	if err != nil {
		kept.texts = slices.DeleteFunc(kept.texts, ref.holds)
		return result, kept.scrubBoth(answeredTo(err, ref, stored, sent)) // as UpgradeValues
	}
	result.KeptMasked = kept.places
	result.ChangedMasked = kept.changed
	result.ValuesChanged = kept.differs
	return result, nil
}

// previewed, when given and above 0, is the revision the caller's preview was made of: a save onto any other is refused.
func (s *Service) upgradeValues(ctx context.Context, namespace, name, valuesYAML string, dryRun bool, previewed []int, prepare func(*release.Release, map[string]interface{}) (map[string]interface{}, error)) (*UpgradeResult, error) {
	current, err := s.fetchRelease(ctx, namespace, name, 0)
	if err != nil {
		return nil, err
	}
	if current.Chart == nil {
		return nil, fmt.Errorf("release %q has no stored chart; cannot upgrade", name)
	}
	if !dryRun && len(previewed) > 0 && previewed[0] > 0 && previewed[0] != current.Version {
		return nil, fmt.Errorf("%w: it is at revision %d, the preview was made of revision %d; preview again", ErrReleaseMoved, current.Version, previewed[0])
	}

	vals := map[string]interface{}{}
	if trimmed := trimSpace(valuesYAML); trimmed != "" {
		if err := yaml.Unmarshal([]byte(valuesYAML), &vals); err != nil {
			return nil, fmt.Errorf("%w: %w", ErrInvalidValues, err)
		}
	}
	if prepare != nil {
		if vals, err = prepare(current, vals); err != nil {
			return nil, err
		}
	}

	cfg, err := s.actionConfig(ctx, namespace)
	if err != nil {
		return nil, err
	}
	base, err := deployedRevision(cfg, current)
	if err != nil {
		return nil, err
	}
	if err := refuseSubchartLoss(current, base); err != nil {
		return nil, err
	}
	if err := refuseSubchartTurnOn(current, vals); err != nil {
		return nil, err
	}
	cfg, pruned := notePrunes(cfg)
	if !dryRun {
		cfg = onlyNextRevision(cfg, current.Version+1)
	}
	guard := &removalGuard{base: base, refuse: !dryRun, confirmed: confirmedRemovals(ctx), render: func() (string, error) {
		again := action.NewUpgrade(cfg)
		// "server": lookups read the cluster as the save's render does; a client dry run finds nothing
		again.Namespace, again.DryRun, again.DryRunOption, again.ResetValues = namespace, true, "server", true
		rel, err := again.Run(name, current.Chart, base.Config)
		if err != nil {
			return "", err
		}
		return rel.Manifest, nil
	}}
	up := action.NewUpgrade(cfg)
	up.PostRenderer = guard
	up.Namespace = namespace
	up.DryRun = dryRun
	// ReuseValues=false + ResetValues=true: replace the stored values
	// with the new map. Without ResetValues the SDK merges into chart
	// defaults in a way that makes "remove this override" impossible.
	up.ReuseValues = false
	up.ResetValues = true
	up.MaxHistory = s.maxHistory
	up.Timeout = s.hookTimeout
	// Wait=false for the same reason as rollback/uninstall: the UI
	// refreshes history/status, not the HTTP request.

	var newRel *release.Release
	started := time.Now()
	err = wholeHistory(ctx, func() (err error) {
		newRel, err = up.Run(name, current.Chart, vals)
		return err
	})
	// Before the error check: a failed attempt has recorded a failed revision.
	if !dryRun {
		s.invalidateListCache(ctx)
	}
	if errors.Is(err, ErrReleaseMoved) {
		if deleted := pruned.deleted(); len(deleted) > 0 {
			return &UpgradeResult{DeletedRevisions: deleted}, err
		}
		return nil, err
	}
	if err != nil {
		err = actionFailed(s.timedOut(translateSDKError(err), started, newRel))
		if !errors.Is(err, ErrNotFound) {
			err = &recordedError{error: err, base: base.Config, recorded: maskedError(err, releaseRef{name, namespace}, current.Config, base.Config, vals)}
		}
		if deleted := pruned.deleted(); len(deleted) > 0 {
			return &UpgradeResult{DeletedRevisions: deleted}, err
		}
		return nil, err
	}

	chartVersion := ""
	if newRel.Chart != nil && newRel.Chart.Metadata != nil {
		chartVersion = newRel.Chart.Metadata.Version
	}

	if dryRun {
		fromLabel := fmt.Sprintf("%s/%s@%d.manifest", namespace, name, current.Version)
		toLabel := fmt.Sprintf("%s/%s@next.manifest", namespace, name)
		fromStatus := ""
		if current.Info != nil {
			fromStatus = current.Info.Status.String()
		}
		return &UpgradeResult{
			DryRun:       true,
			FromRevision: current.Version,
			FromStatus:   fromStatus,
			ChartVersion: chartVersion,
			Diff:         unifiedDiff(fromLabel, toLabel, current.Manifest, newRel.Manifest),
			MaskedDiff:   maskedDiff(fromLabel, toLabel, current.Manifest, newRel.Manifest),
			Removes:      guard.removes,
		}, nil
	}

	status := ""
	if newRel.Info != nil {
		status = newRel.Info.Status.String()
	}
	return &UpgradeResult{
		DryRun:           false,
		FromRevision:     current.Version,
		NewRevision:      newRel.Version,
		Status:           status,
		ChartVersion:     chartVersion,
		DeletedRevisions: pruned.deleted(),
	}, nil
}
