package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strconv"
	"strings"

	"github.com/hexops/gotextdiff"
	"github.com/hexops/gotextdiff/myers"
	"github.com/hexops/gotextdiff/span"
	appsv1 "k8s.io/api/apps/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/yaml"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// The pod templates of two revisions of a Deployment, StatefulSet or DaemonSet, as a unified diff of their YAML. Nothing
// is stored for it: Kubernetes keeps each revision itself (a Deployment's ReplicaSets, the ControllerRevisions of the
// other two) up to the workload's revisionHistoryLimit. The answer holds no value that looks like a credential: an
// environment variable's literal value, a command or argument that reads as one, and the last-applied annotation are
// masked before the two texts are compared, so the diff cannot show them either. Other text a template carries (labels,
// annotations, an HTTP probe's header values) is shown as it is.

// RevisionDiffMax is the most bytes of diff one answer holds.
const RevisionDiffMax = 256 * 1024

// RevisionDiffMaxBytes is the most memory Myers may be expected to hold for one diff (revisionDiffCost); no diff is made past it.
const RevisionDiffMaxBytes = 48 << 20

// revisionDiffSlots is how many diffs the process computes at once.
var revisionDiffSlots = make(chan struct{}, 2)

// RevisionMasked stands in for an environment variable's value. RevisionMaskedChanged is where the value differs
// between the two revisions: the diff shows that it changed, not what it was. Both start with the upper-case
// "<REDACTED" that redact.Text leaves alone, so a variable named like a secret keeps the mark.
const (
	RevisionMasked        = "<REDACTED>"
	RevisionMaskedChanged = "<REDACTED:changed>"
)

// RevisionDiff is one answer: the two revisions and what differs between their pod templates.
type RevisionDiff struct {
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Namespace   string `json:"namespace"`
	From        int64  `json:"from"`
	To          int64  `json:"to"`
	FromCreated string `json:"from_created,omitempty"`
	ToCreated   string `json:"to_created,omitempty"`
	// Diff is empty when the two templates are the same, or differ only in text that is masked (MaskedOnly).
	Diff       string `json:"diff"`
	Identical  bool   `json:"identical"`
	MaskedOnly bool   `json:"masked_only,omitempty"`
	Truncated  bool   `json:"truncated,omitempty"`
	// TooLarge is set with Truncated when the lines that differ cost more than RevisionDiffMaxBytes to compare; no diff is made then.
	TooLarge bool `json:"too_large,omitempty"`
}

// revisionTemplate is one kept revision: its number, when it was made and its pod template as a JSON object.
type revisionTemplate struct {
	revision int64
	created  string
	template map[string]interface{}
}

// GetRevisionDiff compares two revisions of a workload. to 0 is the newest revision; from 0 is the newest one before to.
func (s *Service) GetRevisionDiff(ctx context.Context, namespace, name, kind string, from, to int64) (*RevisionDiff, error) {
	templates, err := s.revisionTemplates(ctx, namespace, name, kind)
	if err != nil {
		return nil, err
	}
	a, b, err := pickRevisions(templates, from, to)
	if err != nil {
		return nil, fmt.Errorf("%s %s/%s: %w", strings.ToLower(kind), namespace, name, err)
	}
	out, err := compareRevisionsCtx(ctx, a, b)
	if err != nil {
		return nil, err
	}
	out.Kind, out.Name, out.Namespace = kind, name, namespace
	return out, nil
}

func (s *Service) revisionTemplates(ctx context.Context, namespace, name, kind string) ([]revisionTemplate, error) {
	switch kind {
	case "Deployment":
		rsList, err := s.ownedReplicaSets(ctx, namespace, name)
		if err != nil {
			return nil, err
		}
		var out []revisionTemplate
		for i := range rsList.Items {
			rs := &rsList.Items[i]
			if !revisionOwnedBy(rs.OwnerReferences, "Deployment", name) {
				continue
			}
			rev, err := strconv.ParseInt(rs.Annotations["deployment.kubernetes.io/revision"], 10, 64)
			if err != nil {
				continue
			}
			raw, err := json.Marshal(rs.Spec.Template)
			if err != nil {
				return nil, err
			}
			var tmpl map[string]interface{}
			if err := json.Unmarshal(raw, &tmpl); err != nil {
				return nil, err
			}
			// the label the ReplicaSet adds to tell its pods apart is not part of what the person wrote
			if labels, ok := tmpl["metadata"].(map[string]interface{}); ok {
				if l, ok := labels["labels"].(map[string]interface{}); ok {
					delete(l, appsv1.DefaultDeploymentUniqueLabelKey)
				}
			}
			out = append(out, revisionTemplate{revision: rev, created: toISO(&rs.CreationTimestamp), template: tmpl})
		}
		return out, nil
	case "StatefulSet", "DaemonSet":
		crList, err := s.ownedControllerRevisions(ctx, namespace, kind, name)
		if err != nil {
			return nil, err
		}
		var out []revisionTemplate
		for i := range crList.Items {
			cr := &crList.Items[i]
			if !revisionOwnedBy(cr.OwnerReferences, kind, name) {
				continue
			}
			tmpl, ok := controllerRevisionTemplate(cr)
			if !ok {
				continue
			}
			out = append(out, revisionTemplate{revision: cr.Revision, created: toISO(&cr.CreationTimestamp), template: tmpl})
		}
		return out, nil
	}
	return nil, fmt.Errorf("%w: revisions of %s are not compared", ErrBadInput, kind)
}

// ownedReplicaSets lists the namespace's ReplicaSets a page at a time and keeps those the Deployment owns: each carries a
// whole pod template, so the namespace's list is never held at once.
func (s *Service) ownedReplicaSets(ctx context.Context, namespace, deployment string) (*appsv1.ReplicaSetList, error) {
	cs := s.clientsetCtx(ctx)
	out := &appsv1.ReplicaSetList{}
	err := eachRolloutPage(ctx, func(o metav1.ListOptions) (*appsv1.ReplicaSetList, error) {
		return cs.AppsV1().ReplicaSets(namespace).List(ctx, o)
	}, func(l *appsv1.ReplicaSetList) {
		for i := range l.Items {
			if revisionOwnedBy(l.Items[i].OwnerReferences, "Deployment", deployment) {
				out.Items = append(out.Items, l.Items[i])
			}
		}
	})
	if err != nil {
		return nil, fmt.Errorf("list replicasets in %s: %w", namespace, err)
	}
	return out, nil
}

// ownedControllerRevisions is ownedReplicaSets for the ControllerRevisions of a StatefulSet or DaemonSet.
func (s *Service) ownedControllerRevisions(ctx context.Context, namespace, kind, name string) (*appsv1.ControllerRevisionList, error) {
	cs := s.clientsetCtx(ctx)
	out := &appsv1.ControllerRevisionList{}
	err := eachRolloutPage(ctx, func(o metav1.ListOptions) (*appsv1.ControllerRevisionList, error) {
		return cs.AppsV1().ControllerRevisions(namespace).List(ctx, o)
	}, func(l *appsv1.ControllerRevisionList) {
		for i := range l.Items {
			if revisionOwnedBy(l.Items[i].OwnerReferences, kind, name) {
				out.Items = append(out.Items, l.Items[i])
			}
		}
	})
	if err != nil {
		return nil, fmt.Errorf("list controller revisions in %s: %w", namespace, err)
	}
	return out, nil
}

func revisionOwnedBy(refs []metav1.OwnerReference, kind, name string) bool {
	for _, r := range refs {
		if r.Kind == kind && r.Name == name {
			return true
		}
	}
	return false
}

func controllerRevisionTemplate(cr *appsv1.ControllerRevision) (map[string]interface{}, bool) {
	if cr.Data.Raw == nil {
		return nil, false
	}
	var raw map[string]interface{}
	if err := json.Unmarshal(cr.Data.Raw, &raw); err != nil {
		return nil, false
	}
	spec, _ := raw["spec"].(map[string]interface{})
	tmpl, ok := spec["template"].(map[string]interface{})
	return tmpl, ok
}

// pickRevisions finds the two revisions asked for among the kept ones. A revision that Kubernetes no longer keeps is a
// not-found, with the numbers that are kept.
func pickRevisions(all []revisionTemplate, from, to int64) (revisionTemplate, revisionTemplate, error) {
	var zero revisionTemplate
	if len(all) == 0 {
		return zero, zero, apierrors.NewNotFound(schema.GroupResource{Resource: "revisions"}, "kept revisions")
	}
	sort.Slice(all, func(i, j int) bool { return all[i].revision < all[j].revision })
	kept := make([]string, len(all))
	for i, r := range all {
		kept[i] = strconv.FormatInt(r.revision, 10)
	}
	find := func(n int64) (revisionTemplate, bool) {
		for _, r := range all {
			if r.revision == n {
				return r, true
			}
		}
		return zero, false
	}
	if to == 0 {
		to = all[len(all)-1].revision
	}
	b, ok := find(to)
	if !ok {
		return zero, zero, apierrors.NewNotFound(schema.GroupResource{Resource: "revisions"}, fmt.Sprintf("%d (kept: %s)", to, strings.Join(kept, ", ")))
	}
	if from == 0 {
		for _, r := range all {
			if r.revision < to {
				from = r.revision
			}
		}
		if from == 0 {
			return zero, zero, apierrors.NewNotFound(schema.GroupResource{Resource: "revisions"}, fmt.Sprintf("an earlier revision than %d (kept: %s)", to, strings.Join(kept, ", ")))
		}
	}
	a, ok := find(from)
	if !ok {
		return zero, zero, apierrors.NewNotFound(schema.GroupResource{Resource: "revisions"}, fmt.Sprintf("%d (kept: %s)", from, strings.Join(kept, ", ")))
	}
	return a, b, nil
}

var revisionMaskOpts = redact.Options{Enabled: true, Disabled: map[string]bool{}}

func compareRevisions(a, b revisionTemplate) *RevisionDiff {
	out, _ := compareRevisionsCtx(context.Background(), a, b)
	return out
}

func compareRevisionsCtx(ctx context.Context, a, b revisionTemplate) (*RevisionDiff, error) {
	changedEnv := changedEnvValues(a.template, b.template)
	fromText := maskedTemplateYAML(a.template, changedEnv, false)
	toText := maskedTemplateYAML(b.template, changedEnv, true)
	out := &RevisionDiff{From: a.revision, To: b.revision, FromCreated: a.created, ToCreated: b.created}
	if fromText == toText {
		// the same after masking: the same only if the templates themselves are
		if sameTemplates(a.template, b.template) {
			out.Identical = true
		} else {
			out.MaskedOnly = true
		}
		return out, nil
	}
	if revisionTextsTooLarge(fromText, toText) {
		out.Truncated, out.TooLarge = true, true
		return out, nil
	}
	var diff string
	err := inRevisionDiffSlot(ctx, revisionDiffSlots, func() {
		edits := myers.ComputeEdits(span.URIFromPath("revision-"+strconv.FormatInt(a.revision, 10)), fromText, toText)
		diff = fmt.Sprint(gotextdiff.ToUnified(
			"revision-"+strconv.FormatInt(a.revision, 10), "revision-"+strconv.FormatInt(b.revision, 10), fromText, edits))
	})
	if err != nil {
		return nil, err
	}
	if len(diff) > RevisionDiffMax {
		cut := diff[:RevisionDiffMax]
		if i := strings.LastIndexByte(cut, '\n'); i >= 0 {
			cut = cut[:i+1]
		}
		diff, out.Truncated = cut, true
	}
	out.Diff = diff
	return out, nil
}

func inRevisionDiffSlot(ctx context.Context, slots chan struct{}, fn func()) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-slots }()
	fn()
	return nil
}

func revisionTextsTooLarge(from, to string) bool {
	return revisionDiffCost(from, to) > RevisionDiffMaxBytes
}

// revisionDiffCost is what Myers holds for two texts: each of at most n'+m' steps (the lines left once the shared head and
// tail are cut off) keeps a copy of an array of 2(n+m)+1 ints.
func revisionDiffCost(from, to string) int64 {
	a, b := strings.SplitAfter(from, "\n"), strings.SplitAfter(to, "\n")
	if a[len(a)-1] == "" {
		a = a[:len(a)-1]
	}
	if b[len(b)-1] == "" {
		b = b[:len(b)-1]
	}
	head := 0
	for head < len(a) && head < len(b) && a[head] == b[head] {
		head++
	}
	tail := 0
	for tail < len(a)-head && tail < len(b)-head && a[len(a)-1-tail] == b[len(b)-1-tail] {
		tail++
	}
	middle := int64(len(a)-head-tail) + int64(len(b)-head-tail) + 1
	return middle * (2*int64(len(a)+len(b)) + 1) * 8
}

// sameTemplates compares the two templates as they are, before anything is masked; the last-applied annotation, which
// the diff drops, is left out of the comparison too.
func sameTemplates(a, b map[string]interface{}) bool {
	return reflect.DeepEqual(withoutLastApplied(a), withoutLastApplied(b))
}

func withoutLastApplied(tmpl map[string]interface{}) map[string]interface{} {
	raw, _ := json.Marshal(tmpl)
	var cp map[string]interface{}
	_ = json.Unmarshal(raw, &cp)
	if meta, ok := cp["metadata"].(map[string]interface{}); ok {
		if ann, ok := meta["annotations"].(map[string]interface{}); ok {
			delete(ann, "kubectl.kubernetes.io/last-applied-configuration")
		}
	}
	return cp
}

// envKey names one environment variable of one container.
type envKey struct{ container, name string }

// changedEnvValues are the variables both templates hold with a literal value that differs. After masking the two
// texts would read the same there, so the diff is told where the value changed.
func changedEnvValues(a, b map[string]interface{}) map[envKey]bool {
	before := envLiterals(a)
	out := map[envKey]bool{}
	for k, v := range envLiterals(b) {
		if old, ok := before[k]; ok && old != v {
			out[k] = true
		}
	}
	return out
}

func envLiterals(tmpl map[string]interface{}) map[envKey]string {
	out := map[envKey]string{}
	eachContainer(tmpl, func(group, cname string, c map[string]interface{}) {
		envs, _ := c["env"].([]interface{})
		for _, e := range envs {
			m, _ := e.(map[string]interface{})
			if v, ok := m["value"].(string); ok {
				n, _ := m["name"].(string)
				out[envKey{group + cname, n}] = v
			}
		}
	})
	return out
}

func eachContainer(tmpl map[string]interface{}, fn func(group, name string, c map[string]interface{})) {
	spec, _ := tmpl["spec"].(map[string]interface{})
	for _, group := range []string{"initContainers", "containers", "ephemeralContainers"} {
		list, _ := spec[group].([]interface{})
		for _, item := range list {
			c, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			name, _ := c["name"].(string)
			fn(group+"/", name, c)
		}
	}
}

// maskArgv replaces m[field], a list of words, with the words as redact.Command masks them.
func maskArgv(m map[string]interface{}, field string) {
	list, _ := m[field].([]interface{})
	argv := make([]string, 0, len(list))
	for _, w := range list {
		s, _ := w.(string)
		argv = append(argv, s)
	}
	if len(argv) == 0 {
		return
	}
	masked := redact.Command(argv, revisionMaskOpts)
	out := make([]interface{}, len(masked))
	for i, w := range masked {
		out[i] = w
	}
	m[field] = out
}

// maskedTemplateYAML is the template as YAML with no value in it: the template is copied first, so the revision the
// caller holds is not changed.
func maskedTemplateYAML(tmpl map[string]interface{}, changed map[envKey]bool, newer bool) string {
	raw, _ := json.Marshal(tmpl)
	var cp map[string]interface{}
	_ = json.Unmarshal(raw, &cp)
	if meta, ok := cp["metadata"].(map[string]interface{}); ok {
		if ann, ok := meta["annotations"].(map[string]interface{}); ok {
			delete(ann, "kubectl.kubernetes.io/last-applied-configuration")
		}
	}
	eachContainer(cp, func(group, cname string, c map[string]interface{}) {
		envs, _ := c["env"].([]interface{})
		for _, e := range envs {
			m, _ := e.(map[string]interface{})
			if _, ok := m["value"].(string); !ok {
				continue
			}
			n, _ := m["name"].(string)
			if newer && changed[envKey{group + cname, n}] {
				m["value"] = RevisionMaskedChanged
			} else {
				m["value"] = RevisionMasked
			}
		}
		for _, field := range []string{"command", "args"} {
			maskArgv(c, field)
		}
		// an exec probe or lifecycle hook runs a command too
		for _, probe := range []string{"livenessProbe", "readinessProbe", "startupProbe"} {
			if p, ok := c[probe].(map[string]interface{}); ok {
				if ex, ok := p["exec"].(map[string]interface{}); ok {
					maskArgv(ex, "command")
				}
			}
		}
		if lc, ok := c["lifecycle"].(map[string]interface{}); ok {
			for _, hook := range []string{"postStart", "preStop"} {
				if h, ok := lc[hook].(map[string]interface{}); ok {
					if ex, ok := h["exec"].(map[string]interface{}); ok {
						maskArgv(ex, "command")
					}
				}
			}
		}
	})
	text, err := yaml.Marshal(cp)
	if err != nil {
		return ""
	}
	masked, _ := redact.Text(string(text), revisionMaskOpts)
	return masked
}
