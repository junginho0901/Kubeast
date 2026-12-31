package handler_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/labels"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// A request that is not one is a 400 before anything is read.
func TestPodLabelsRefusesBadParameters(t *testing.T) {
	h := handler.New(&k8s.Service{}, config.Config{}, nil)
	for query, says := range map[string]string{
		"namespace=a&namespaces=b": "cannot both be given",
		"namespaces=A_B":           "is not a namespace name",
		"key=not%20a%20name":       "is not a label name",
		"key=a%2Fb%2Fc":            "is not a label name",
	} {
		rec := httptest.NewRecorder()
		h.GetPodLabels(rec, httptest.NewRequest(http.MethodGet, "/api/v1/pods/labels?"+query, nil))
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), says) {
			t.Errorf("%s: %d %s", query, rec.Code, rec.Body)
		}
	}
}

// The screen reads a condition before it sends it (frontend utils/labelSelector.ts), so both readers are tested with the
// same texts.
func TestLabelSelectorCasesShared(t *testing.T) {
	raw, err := os.ReadFile("../../../../frontend/src/utils/labelSelector.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct{ Valid, Invalid []string }
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases.Valid) == 0 || len(cases.Invalid) == 0 {
		t.Fatalf("cases: %v", err)
	}
	for _, text := range cases.Valid {
		if _, err := labels.Parse(text); err != nil {
			t.Errorf("%q is in valid: %v", text, err)
		}
	}
	for _, text := range cases.Invalid {
		if _, err := labels.Parse(text); err == nil {
			t.Errorf("%q is in invalid and the server reads it", text)
		}
	}
}
