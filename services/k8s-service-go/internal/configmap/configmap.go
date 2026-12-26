// Package configmap is a ConfigMap as Kubeast lists it, one row for the list, the drawer and the live list updates
// alike.
package configmap

import (
	"errors"
	"sort"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	utiljson "k8s.io/apimachinery/pkg/util/json"
)

// Info is the ConfigMap's row: the names of its keys and how many, never a value. Only the drawer's describe answer
// holds those.
func Info(cm *corev1.ConfigMap) map[string]interface{} {
	created := ""
	if !cm.CreationTimestamp.IsZero() {
		created = cm.CreationTimestamp.UTC().Format(time.RFC3339)
	}
	return map[string]interface{}{
		"name":        cm.Name,
		"namespace":   cm.Namespace,
		"data_count":  len(cm.Data) + len(cm.BinaryData), // kubectl's DATA column
		"data_keys":   keys(cm.Data),
		"binary_keys": keys(cm.BinaryData),
		"labels":      cm.Labels,
		"created_at":  created,
	}
}

// RowOfJSON is Info's row of one ConfigMap of a list as the API server sends it in JSON, decoded only as far as Info
// reads it (listed): the names of its keys, no value (up to 1 MiB each), field manager or annotation (kubectl's copy
// of the object among them). A value is skipped in the bytes when it is a string, as the live updates read a
// ConfigMap's keys (configMapShape); an item with a field of another type than an API server sends is decoded whole,
// as the typed client decodes it, and gives its row or that decoder's error.
func RowOfJSON(raw []byte) (map[string]interface{}, error) {
	var l listed
	if err := utiljson.Unmarshal(raw, &l); err == nil {
		return Info(l.configMap()), nil
	}
	var cm corev1.ConfigMap
	if err := utiljson.Unmarshal(raw, &cm); err != nil {
		return nil, err
	}
	return Info(&cm), nil
}

// listed is what Info reads of a ConfigMap, in the types corev1.ConfigMap gives those fields, its values left unread.
type listed struct {
	Metadata struct {
		Name              string            `json:"name"`
		Namespace         string            `json:"namespace"`
		Labels            map[string]string `json:"labels"`
		CreationTimestamp metav1.Time       `json:"creationTimestamp"`
	} `json:"metadata"`
	Data       map[string]unread `json:"data"`
	BinaryData map[string]unread `json:"binaryData"`
}

// unread is a value Info does not read: a string or null, left in the bytes. Anything else is refused, as the whole
// decoder refuses it for a map of strings.
type unread struct{}

var errNotAString = errors.New("a ConfigMap value that is not a string")

func (*unread) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && (b[0] == '"' || string(b) == "null") {
		return nil
	}
	return errNotAString
}

// configMap is the part of the ConfigMap l read, each value empty.
func (l *listed) configMap() *corev1.ConfigMap {
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{
		Name: l.Metadata.Name, Namespace: l.Metadata.Namespace, Labels: l.Metadata.Labels, CreationTimestamp: l.Metadata.CreationTimestamp,
	}}
	if l.Data != nil {
		cm.Data = make(map[string]string, len(l.Data))
		for k := range l.Data {
			cm.Data[k] = ""
		}
	}
	if l.BinaryData != nil {
		cm.BinaryData = make(map[string][]byte, len(l.BinaryData))
		for k := range l.BinaryData {
			cm.BinaryData[k] = nil
		}
	}
	return cm
}

// keys lists a map's keys in one order, [] for none.
func keys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
