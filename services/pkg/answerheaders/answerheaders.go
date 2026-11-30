// Package answerheaders holds what a service sends to what the gateway counts on (helm/kubeast/files/nginx.conf), for the
// services' tests. The gateway adds Cache-Control: no-store under /api/ and nosniff only to an answer that has none, and
// the page headers to every answer, so each goes out once and nothing in front keeps an API answer only while what the
// service sends itself has no Faults. ai-service's tests hold the same rule (tests/test_response_headers.py;
// ai-service/tests/fixtures/answer_header_cases.json holds the two equal).
package answerheaders

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"strings"
)

// PageHeaders are the headers the gateway adds to every answer; one a service sends too goes out twice.
var PageHeaders = []string{
	"Strict-Transport-Security", "X-Frame-Options", "Referrer-Policy", "Permissions-Policy", "Content-Security-Policy",
}

// Faults says what of an answer is not as the gateway counts on it: its Cache-Control is one line starting with no-store
// or none, its X-Content-Type-Options one nosniff or none, it has no page header of its own, and a body names its type —
// JSON as application/json, a text type with its charset.
func Faults(h http.Header, body []byte) []string {
	var faults []string
	if cc := h.Values("Cache-Control"); len(cc) > 1 || len(cc) == 1 && !startsWithNoStore(cc[0]) {
		faults = append(faults, fmt.Sprintf("Cache-Control %q, want none or one line starting with no-store", cc))
	}
	if sniff := h.Values("X-Content-Type-Options"); len(sniff) > 1 || len(sniff) == 1 && sniff[0] != "nosniff" {
		faults = append(faults, fmt.Sprintf("X-Content-Type-Options %q, want none or one nosniff", sniff))
	}
	for _, name := range PageHeaders {
		if v := h.Values(name); len(v) > 0 {
			faults = append(faults, fmt.Sprintf("%s %q is the gateway's to send", name, v))
		}
	}
	body = bytes.TrimSpace(body)
	if len(body) == 0 {
		return faults
	}
	named := h.Get("Content-Type")
	mediaType, params, err := mime.ParseMediaType(named)
	switch {
	case err != nil:
		faults = append(faults, fmt.Sprintf("Content-Type %q names no type of the body", named))
	case (body[0] == '{' || body[0] == '[') && json.Valid(body) && mediaType != "application/json":
		faults = append(faults, fmt.Sprintf("a JSON body is sent as %q", named))
	case strings.HasPrefix(mediaType, "text/") && !strings.EqualFold(params["charset"], "utf-8"):
		faults = append(faults, fmt.Sprintf("Content-Type %q names no charset", named))
	}
	return faults
}

func startsWithNoStore(cacheControl string) bool {
	first, _, _ := strings.Cut(cacheControl, ",")
	return strings.TrimSpace(first) == "no-store"
}
