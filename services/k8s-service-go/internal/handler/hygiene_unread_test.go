package handler

import (
	"bytes"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// The downloaded file says what was not read and that it was cut.
func TestHygieneCSV_SaysUnreadAndCut(t *testing.T) {
	var b bytes.Buffer
	writeHygieneCSV(&b, k8s.HygieneReport{Collectors: []k8s.HygieneCollector{{What: "pods", Error: "forbidden"}}, Truncated: true,
		Counts: k8s.HygieneCounts{Info: 7}})
	out := b.String()
	if !strings.Contains(out, "not-read,,,,pods,,,forbidden") || !strings.Contains(out, "truncated,") || !strings.Contains(out, "of the 7 findings") {
		t.Errorf("%s", out)
	}
}
