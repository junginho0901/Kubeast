package k8s

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// A ConfigMap is answered to one who can neither save it nor reveal Secrets with what redact.Stored masks hidden. One
// who can save it is answered what is stored: a mark in the editor's text would be saved over the value.

// hideConfigMapValues masks a ConfigMap's data and its last-applied annotation in place, and names what it changed: the
// data keys, and the annotation by its path. An annotation that does not read as JSON is hidden whole.
func hideConfigMapValues(data, annotations map[string]string) []string {
	var hidden []string
	for key, value := range data {
		if out, n := redact.Stored(value); n > 0 {
			data[key] = out
			hidden = append(hidden, key)
		}
	}
	if applied, ok := annotations[lastAppliedAnnotation]; ok {
		out, n := "<REDACTED:secret>", 1
		if json.Valid([]byte(applied)) {
			out, n = redact.Stored(applied)
		}
		if n > 0 {
			annotations[lastAppliedAnnotation] = out
			hidden = append(hidden, "metadata.annotations."+lastAppliedAnnotation)
		}
	}
	sort.Strings(hidden)
	return hidden
}

// HideConfigMapAnswer is hideConfigMapValues on the maps of a describe answer.
func HideConfigMapAnswer(answer map[string]interface{}) {
	data, _ := answer["data"].(map[string]string)
	annotations, _ := answer["annotations"].(map[string]string)
	if hidden := hideConfigMapValues(data, annotations); len(hidden) > 0 {
		answer["hidden_keys"] = hidden
	}
}

// HideConfigMapObject is hideConfigMapValues on a whole object as read from the cluster; another kind is left as it is.
func HideConfigMapObject(object map[string]interface{}) []string {
	if object["kind"] != "ConfigMap" || object["apiVersion"] != "v1" {
		return nil
	}
	strs := func(m map[string]interface{}) map[string]string {
		out := make(map[string]string, len(m))
		for k, v := range m {
			if s, ok := v.(string); ok {
				out[k] = s
			}
		}
		return out
	}
	data, _ := object["data"].(map[string]interface{})
	metadata, _ := object["metadata"].(map[string]interface{})
	annotations, _ := metadata["annotations"].(map[string]interface{})
	dataText, annotationText := strs(data), strs(annotations)
	hidden := hideConfigMapValues(dataText, annotationText)
	for k, v := range dataText {
		data[k] = v
	}
	for k, v := range annotationText {
		annotations[k] = v
	}
	return hidden
}

// HiddenConfigMapYAML is GetConfigMapYAML with the values hidden, and the keys hidden. The YAML cache holds what is
// stored, so this neither reads nor fills it.
func (s *Service) HiddenConfigMapYAML(ctx context.Context, namespace, name string) (string, []string, error) {
	cm, err := s.clientsetCtx(ctx).CoreV1().ConfigMaps(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", nil, fmt.Errorf("get configmap %s/%s: %w", namespace, name, err)
	}
	cm.ManagedFields = nil
	hidden := hideConfigMapValues(cm.Data, cm.Annotations)
	data, err := json.Marshal(cm)
	if err != nil {
		return "", nil, fmt.Errorf("marshal configmap: %w", err)
	}
	return jsonToYAML(data), hidden, nil
}

// HiddenResourceConfigMapYAML is HiddenConfigMapYAML for the generic YAML read, printed as GetGenericResourceYAML does.
func (s *Service) HiddenResourceConfigMapYAML(ctx context.Context, namespace, name string) (string, []string, error) {
	object, err := s.GetGenericResourceRaw(ctx, "configmaps", namespace, name)
	if err != nil {
		return "", nil, err
	}
	hidden := HideConfigMapObject(object)
	data, err := json.Marshal(object)
	if err != nil {
		return "", nil, fmt.Errorf("marshal configmaps: %w", err)
	}
	return jsonToYAML(data), hidden, nil
}

// hiddenMarks are what a hidden value reads as. A ConfigMap saved with one would keep the mark in place of the value.
var hiddenMarks = []string{"<REDACTED:alertmanager_secret>", "<REDACTED:webhook>", "<REDACTED:secret>", "<REDACTED:password>@"}

// countMarks counts the marks in a value, also as JSON escapes them in an annotation.
func countMarks(value interface{}) int {
	s, _ := value.(string)
	if !strings.Contains(s, "REDACTED:") {
		return 0
	}
	s = strings.NewReplacer(`\u003c`, "<", `\u003e`, ">", `\u003C`, "<", `\u003E`, ">").Replace(s)
	n := 0
	for _, mark := range hiddenMarks {
		n += strings.Count(s, mark)
	}
	return n
}

// configMapMarks names the keys of a ConfigMap being written that would write more marks than the cluster holds under the
// same key (live, nil for none). A key left as it was in the text the edit began from (before, nil for none) is not written.
func configMapMarks(object, before, live map[string]interface{}) []string {
	section := func(o map[string]interface{}) map[string]interface{} {
		values := map[string]interface{}{}
		data, _ := o["data"].(map[string]interface{})
		for key, value := range data {
			values[key] = value
		}
		metadata, _ := o["metadata"].(map[string]interface{})
		annotations, _ := metadata["annotations"].(map[string]interface{})
		if applied, ok := annotations[lastAppliedAnnotation]; ok {
			values["metadata.annotations."+lastAppliedAnnotation] = applied
		}
		return values
	}
	was, stored := section(before), section(live)
	var keys []string
	for key, value := range section(object) {
		n := countMarks(value)
		if n == 0 || n <= countMarks(stored[key]) {
			continue
		}
		if opened, ok := was[key].(string); ok && opened == value {
			continue
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// refuseSavedMarks refuses a save that would write a mark over the value it hides. What the cluster holds decides, not the
// text the edit began from: a text read masked holds the marks already when its reader is given the edit permission
// later. The cluster is read only when a key being written holds a mark.
func (s *Service) refuseSavedMarks(ctx context.Context, plan applyPlan, name string) error {
	if plan.gvr.Group != "" || plan.gvr.Resource != "configmaps" || len(configMapMarks(plan.object, plan.before, nil)) == 0 {
		return nil
	}
	live, err := s.getPlanned(ctx, plan, name)
	if err != nil {
		return fmt.Errorf("get configmap %s: %w", name, err)
	}
	return refuseMarks(configMapMarks(plan.object, plan.before, live.Object))
}

func refuseMarks(keys []string) error {
	if len(keys) == 0 {
		return nil
	}
	return badInput("a hidden value's mark (<REDACTED:…>) cannot be saved as a value: %s. Write the value itself, or read the YAML again if you may now see it", strings.Join(keys, ", "))
}

// refuseCreatedMarks is refuseMarks for the ConfigMaps a create would make, all of them looked at before any is made.
// Documents past one that cannot be read are the create's to report.
func refuseCreatedMarks(yamlStr string) error {
	if !strings.Contains(yamlStr, "REDACTED") {
		return nil
	}
	decoder := yaml.NewDecoder(bufio.NewReader(bytes.NewBufferString(yamlStr)))
	var keys []string
	for {
		var document map[string]interface{}
		if err := decoder.Decode(&document); err != nil {
			return refuseMarks(keys)
		}
		if document["kind"] == "ConfigMap" && document["apiVersion"] == "v1" {
			keys = append(keys, configMapMarks(document, nil, nil)...)
		}
	}
}
