package netflows

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

// The Relay's or Whisker's own failed answer names no address; the API server's own answer, a Kubernetes Status, is
// its words as they are.
func TestAFlowSourcesFailedAnswerNamesNoAddress(t *testing.T) {
	answer := func(code int, body string) *http.Response {
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}
	}
	detail, cluster := failedAnswer(answer(http.StatusBadGateway, "upstream connect error: 10.1.2.3:4245 refused, whisker.calico-system.svc:8443"))
	if cluster || strings.Contains(detail, "10.1.2.3") || strings.Contains(detail, "calico-system.svc") || !strings.Contains(detail, "upstream connect error") {
		t.Errorf("%v %q", cluster, detail)
	}
	status := apiStatus(http.StatusForbidden, "Forbidden", `services "https:hubble-relay:443" is forbidden: no access to 10.96.0.10`)
	detail, cluster = failedAnswer(answer(http.StatusForbidden, status))
	if !cluster || !strings.Contains(detail, "10.96.0.10") {
		t.Errorf("the API server's own words were rewritten: %v %q", cluster, detail)
	}
}
