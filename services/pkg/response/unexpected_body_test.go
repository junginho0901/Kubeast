package response

import (
	"net/http"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// A body that is no Kubernetes Status reads as a store's answer does.
func TestPublicReadsAnUnexpectedBodyAsAnAnswer(t *testing.T) {
	was := ForeignBody
	t.Cleanup(func() { ForeignBody = was })
	ForeignBody = func(err error) bool { return apierrors.HasStatusCause(err, metav1.CauseTypeUnexpectedServerResponse) }
	err := apierrors.NewGenericServerResponse(http.StatusBadGateway, "get", schema.GroupResource{}, "", "<html>upstream 10.1.2.3:6443 gone</html>", 0, true)
	got := Public(err)
	if strings.Contains(got, "10.1.2.3") {
		t.Errorf("%q", got)
	}
	// the API server's own words stay
	own := apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "x", nil)
	if Public(own) != own.Error() {
		t.Errorf("%q", Public(own))
	}
	invalid := apierrors.NewBadRequest("cidr 10.0.0.0/8 and 10.1.2.3 are wrong")
	if Public(invalid) != invalid.Error() {
		t.Errorf("%q", Public(invalid))
	}
}

// An address at the start of a line or after a tab of a quoted body reads as any other.
func TestAnswerReadsAddressesAfterQuotedBreaks(t *testing.T) {
	for _, text := range []string{`body "<html>\n10.1.2.3:6443 gone"`, `body "x\r\n10.1.2.3 refused"`, `body "upstream:\t10.1.2.3"`, `body "x\nproxy.corp.example:8443"`} {
		if got := Answer(text); strings.Contains(got, "10.1.2.3") || strings.Contains(got, "proxy.corp") {
			t.Errorf("%q reads %q", text, got)
		}
	}
}

// A doubled backslash before n, r or t is the text's own and stays.
func TestAnswerKeepsDoubledBackslashes(t *testing.T) {
	const text = `parse error at C:\\new\\temp`
	if got := Answer(text); got != text {
		t.Errorf("%q reads %q", text, got)
	}
}

// A body that is no Status is quoted again around a JSON body: its addresses read as any other.
func TestPublicReadsAddressesInATwiceQuotedBody(t *testing.T) {
	was := ForeignBody
	t.Cleanup(func() { ForeignBody = was })
	ForeignBody = func(err error) bool { return apierrors.HasStatusCause(err, metav1.CauseTypeUnexpectedServerResponse) }
	for name, body := range map[string]string{
		"a line end":                 "dial failed:\n10.1.2.3:6443 refused",
		"a JSON line end":            `{"error":"dial failed:\n10.1.2.3:6443 refused"}`,
		"a JSON line end and a name": `{"error":"upstream:\ninternal.example.corp:6443 refused"}`,
		"a JSON tab":                 `{"error":"dial failed:\t10.1.2.3:6443 refused"}`,
		"a JSON line end and a URL":  `{"error":"upstream:\nhttps://10.1.2.3:6443/x refused"}`,
	} {
		for _, code := range []int{http.StatusBadGateway, http.StatusForbidden} {
			got := Public(apierrors.NewGenericServerResponse(code, "get", schema.GroupResource{Resource: "pods"}, "", body, 0, true))
			if strings.Contains(got, "10.1.2.3") || strings.Contains(got, "example.corp") {
				t.Errorf("%s (%d) reads %q", name, code, got)
			}
		}
	}
}
