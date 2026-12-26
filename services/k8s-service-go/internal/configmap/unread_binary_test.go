package configmap

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
)

// kubectl's DATA column counts binaryData too.
func TestInfo_CountsBinaryData(t *testing.T) {
	if got := Info(&corev1.ConfigMap{BinaryData: map[string][]byte{"a": {1}}, Data: map[string]string{"b": "x"}})["data_count"]; got != 2 {
		t.Errorf("data_count %v", got)
	}
}
