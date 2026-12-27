package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/textdiff"
)

// YAMLPreview is what saving an edited YAML would change, as the cluster worked it out without saving.
type YAMLPreview struct {
	Diff         string `json:"diff"`
	LinesAdded   int    `json:"lines_added"`
	LinesRemoved int    `json:"lines_removed"`
	// Unchanged is left out where the answer would let a value be guessed: a Secret's editor who may not reveal its values.
	Unchanged *bool `json:"unchanged,omitempty"`
	// TooLarge is a change with too many lines for the line by line comparison (textdiff.MaxChangedLines): Diff is empty,
	// ChangedFrom and ChangedTo are the lines between what the two texts keep at their start and end, and the counts of lines
	// added and removed are 0 because nothing was compared.
	TooLarge    bool `json:"too_large,omitempty"`
	ChangedFrom int  `json:"changed_from,omitempty"`
	ChangedTo   int  `json:"changed_to,omitempty"`
	// KeptMasked names the masks a Secret's save would leave as they are; ChangedMasked the values it would write or clear.
	// Both come from the text sent, never from a comparison with the values.
	KeptMasked    []string `json:"kept_masked,omitempty"`
	ChangedMasked []string `json:"changed_masked,omitempty"`
}

// serverKeptForPreview are the fields of an object the cluster sets by itself: they differ between a read and a dry run
// that wrote nothing, and say nothing of the edit.
var serverKeptForPreview = []string{"managedFields", "resourceVersion", "generation", "uid", "creationTimestamp"}

// PreviewEditedYAML works out, with a dry run on the cluster that writes nothing, what ApplyEditedYAML would change. It
// sends the patch the save would send (planApply), as the person, so the cluster's defaults, its admission and its RBAC
// answer as they would to the save. hideSecret is a Secret's editor who may not reveal its values: its masks are left
// out of the patch as in the save, the diff is of the masked objects, and what the text wrote is named, not compared.
func (s *Service) PreviewEditedYAML(ctx context.Context, resourceType, namespace, name, opened, yamlStr string, hideSecret bool) (*YAMLPreview, error) {
	match, err := s.resolveResourceMatch(ctx, resourceType)
	if err != nil {
		return nil, err
	}
	if match.gvr == corev1.SchemeGroupVersion.WithResource("namespaces") {
		return s.previewNamespace(ctx, name, opened, yamlStr)
	}
	var kept, changed []string
	var prepare func(object, before map[string]interface{})
	if hideSecret {
		prepare = func(object, before map[string]interface{}) {
			kept = takeSecretMasks(object, before)
			changed = secretWrites(object, before)
		}
	}
	plan, err := s.planApply(ctx, resourceType, namespace, opened, yamlStr, prepare)
	if err != nil {
		return nil, safeFor(hideSecret, err)
	}
	if err := s.refuseSavedMarks(ctx, plan, name); err != nil {
		return nil, err
	}
	live, err := s.getPlanned(ctx, plan, name)
	if err != nil {
		return nil, safeFor(hideSecret, fmt.Errorf("get %s %s: %w", resourceType, name, err))
	}
	dry, err := s.patchPlanned(ctx, plan, name, metav1.PatchOptions{FieldManager: "k8s-service", DryRun: []string{metav1.DryRunAll}})
	if err != nil {
		return nil, safeFor(hideSecret, fmt.Errorf("preview %s %s: %w", resourceType, name, err))
	}
	// status is the cluster's, unless the text changed it
	statusEdited := plan.before != nil && !reflect.DeepEqual(plan.object["status"], plan.before["status"])
	return previewOf(live.Object, dry.Object, statusEdited, hideSecret, kept, changed)
}

func (s *Service) getPlanned(ctx context.Context, plan applyPlan, name string) (*unstructured.Unstructured, error) {
	if plan.namespace != "" {
		return s.dynamicCtx(ctx).Resource(plan.gvr).Namespace(plan.namespace).Get(ctx, name, metav1.GetOptions{})
	}
	return s.dynamicCtx(ctx).Resource(plan.gvr).Get(ctx, name, metav1.GetOptions{})
}

// previewNamespace is PreviewEditedYAML for a Namespace, whose save is an update of its labels and annotations.
func (s *Service) previewNamespace(ctx context.Context, name, opened, yamlStr string) (*YAMLPreview, error) {
	edited, live, err := s.editedNamespace(ctx, name, opened, yamlStr)
	if err != nil {
		return nil, err
	}
	dry, err := s.clientsetCtx(ctx).CoreV1().Namespaces().Update(ctx, edited, metav1.UpdateOptions{DryRun: []string{metav1.DryRunAll}})
	if err != nil {
		return nil, fmt.Errorf("preview namespace %s: %w", name, err)
	}
	asMap := func(ns *corev1.Namespace) (map[string]interface{}, error) {
		out, err := runtime.DefaultUnstructuredConverter.ToUnstructured(ns)
		if err != nil {
			return nil, err
		}
		out["apiVersion"], out["kind"] = "v1", "Namespace"
		return out, nil
	}
	from, err := asMap(live)
	if err != nil {
		return nil, err
	}
	to, err := asMap(dry)
	if err != nil {
		return nil, err
	}
	return previewOf(from, to, false, false, nil, nil)
}

// previewOf is the difference between the object as it is and as the dry run left it, both as the YAML tab shows an object.
func previewOf(live, dry map[string]interface{}, keepStatus, hideSecret bool, kept, changed []string) (*YAMLPreview, error) {
	from, err := previewText(live, keepStatus, hideSecret)
	if err != nil {
		return nil, err
	}
	to, err := previewText(dry, keepStatus, hideSecret)
	if err != nil {
		return nil, err
	}
	label := previewLabel(dry)
	out := &YAMLPreview{KeptMasked: kept, ChangedMasked: changed}
	if from != to {
		bounded := textdiff.Bounded(label, label, from, to)
		out.Diff, out.TooLarge, out.ChangedFrom, out.ChangedTo = bounded.Diff, bounded.TooLarge, bounded.FromLines, bounded.ToLines
	}
	// the two header lines (--- and +++) come first; a content line that starts with "--" or "++" is counted
	diffLines := strings.Split(out.Diff, "\n")
	if len(diffLines) > 2 {
		diffLines = diffLines[2:]
	}
	for _, line := range diffLines {
		switch {
		case strings.HasPrefix(line, "+"):
			out.LinesAdded++
		case strings.HasPrefix(line, "-"):
			out.LinesRemoved++
		}
	}
	// With no value written, a masked diff that is empty is no change at all; with one, the masks would say the same
	// whether the value moved or not, and the answer would be a guess at it.
	if !hideSecret || len(changed) == 0 {
		same := from == to
		out.Unchanged = &same
	}
	return out, nil
}

// previewText is an object as YAML, without what the cluster keeps by itself, and for a Secret without reveal masked.
func previewText(object map[string]interface{}, keepStatus, hideSecret bool) (string, error) {
	raw, err := json.Marshal(object)
	if err != nil {
		return "", fmt.Errorf("read object: %w", err)
	}
	var copied map[string]interface{}
	if err := json.Unmarshal(raw, &copied); err != nil {
		return "", fmt.Errorf("read object: %w", err)
	}
	if metadata, ok := copied["metadata"].(map[string]interface{}); ok {
		for _, key := range serverKeptForPreview {
			delete(metadata, key)
		}
	}
	if !keepStatus {
		delete(copied, "status")
	}
	if hideSecret {
		MaskSecretObject(copied)
	}
	text, err := json.Marshal(copied)
	if err != nil {
		return "", fmt.Errorf("read object: %w", err)
	}
	return jsonToYAML(text), nil
}

func previewLabel(object map[string]interface{}) string {
	kind, _ := object["kind"].(string)
	name := nestedString(object, "metadata", "name")
	if ns := nestedString(object, "metadata", "namespace"); ns != "" {
		return fmt.Sprintf("%s %s/%s", kind, ns, name)
	}
	return fmt.Sprintf("%s %s", kind, name)
}

// secretWrites names the values a Secret's text writes or clears, with the masks already taken out of it: a key still in
// the text holds a value written, a key of the text it began from that is gone is cleared. Keys only.
func secretWrites(object, before map[string]interface{}) []string {
	var out []string
	for _, section := range []string{"data", "stringData"} {
		written, _ := object[section].(map[string]interface{})
		opened, _ := before[section].(map[string]interface{})
		for key := range written {
			out = append(out, section+"."+key)
		}
		for key := range opened {
			if _, still := written[key]; !still {
				out = append(out, section+"."+key)
			}
		}
	}
	// kubectl's last-applied annotation repeats the values, so it is masked as they are and a change of it is a value written
	annotation := func(o map[string]interface{}) (interface{}, bool) {
		metadata, _ := o["metadata"].(map[string]interface{})
		annotations, _ := metadata["annotations"].(map[string]interface{})
		value, ok := annotations[lastAppliedAnnotation]
		return value, ok
	}
	written, inText := annotation(object)
	opened, wasThere := annotation(before)
	if inText != wasThere || (inText && written != opened) {
		out = append(out, "metadata.annotations."+lastAppliedAnnotation)
	}
	sort.Strings(out)
	return out
}

// safeFor is err for a Secret's editor who may not reveal its values: what the cluster says of a refusal can hold the
// values (an admission webhook's message repeats what it refused), so a status answer keeps its kind and loses its words.
func safeFor(hideSecret bool, err error) error {
	var api apierrors.APIStatus
	if !hideSecret || err == nil || !errors.As(err, &api) {
		return err
	}
	status := api.Status()
	message := "the cluster refused to preview this Secret"
	switch status.Reason {
	case metav1.StatusReasonConflict:
		message = "the Secret was changed by someone else after the editor was opened"
	case metav1.StatusReasonNotFound:
		message = "the Secret was not found"
	case metav1.StatusReasonForbidden:
		message = "the cluster refused this request for the Secret"
	case metav1.StatusReasonInvalid:
		var fields []string
		if status.Details != nil {
			for _, cause := range status.Details.Causes {
				if cause.Field != "" {
					fields = append(fields, cause.Field)
				}
			}
		}
		message = "the cluster found the Secret invalid"
		if len(fields) > 0 {
			message += " at " + strings.Join(fields, ", ")
		}
	}
	return &apierrors.StatusError{ErrStatus: metav1.Status{Status: metav1.StatusFailure, Code: status.Code, Reason: status.Reason, Message: message}}
}
