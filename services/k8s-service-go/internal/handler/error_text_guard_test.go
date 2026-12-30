package handler

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// A failed call's text names the server it went to, so an error becomes words a screen, a chat or an API caller reads
// only through response.Public (Go's own failed-call text), response.Answer (a store's answer body) or, for the cluster's
// registrar alone, response.WithAddress. This reads the sources, as TestOnlyTheQueryPoolNamesAMetricsStore does, and
// fails on a line that puts an error's own text (err.Error()) in a field a reader sees, or in a response.Error that is
// not a 400, unless the line is one of those below with the reason it may. A line that starts a new kind of thing to
// show is added there with its reason or goes through response.
//
// Known limit: a text built in between (fmt.Sprintf("...%v", err) kept in a variable, then shown) is not seen here; the
// sites that build one are tested where they are.
var errorTextFields = regexp.MustCompile(`(?:\b(?:Detail|Reason|Error|Message|Err|SelectorError)\s*[:=]|\["\w*(?:error|reason|detail|message)"\]\s*=|"(?:error|reason|detail|message)"\s*:)[^\n]*?\b\w*[eE]rr\w*\.Error\(\)`)
var errorResponses = regexp.MustCompile(`response\.Error\(w, (http\.Status[A-Za-z]+), [^\n]*\.Error\(\)`)

// allowedErrorText is the lines that show an error's own text, by "file: a piece of the line", with why that is safe.
var allowedErrorText = map[string]string{
	// the audit row keeps the whole text for whoever reads the audit log; the log lines are what the reader reads
	"handler/audit.go: rec.Error = audit.MaskInvalidValues(err.Error())":            "audit row: the original, secrets masked",
	"handler/query_pool_scope.go: rec.Error = audit.MaskInvalidValues(err.Error())": "audit row: the original, secrets masked",
	"handler/internal_kubeconfig.go: rec.Error = err.Error()":                       "audit row: the original",
	// the cluster's registrar asks what fails and why (holdsClusterRegistration gates the route)
	"handler/connection_check.go: ans = connectioncheck.Answer{Err: err.Error()}":        "connection check, registrar only",
	"handler/connection_check.go: Detail: err.Error(),":                                  "connection check, registrar only",
	"handler/connection_check.go: response.Error(w, http.StatusBadGateway, err.Error())": "connection check fix text, registrar only (the text built from the Services found)",
	"handler/connection_check.go: Detail: err.Error()}}":                                 "SourceProblem: the store names Kubeast has, or a fixed sentence",
	// the cluster's own refusal: the words are the message
	"handler/namespace_scope.go: response.JSON(w, http.StatusForbidden, map[string]string{\"detail\": err.Error()": "protected namespace refusal: Kubeast's own text",
	"handler/namespace_scope.go: response.Error(w, http.StatusForbidden, err.Error())":                             "protected namespace refusal: Kubeast's own text",
	"handler/netpol.go: response.Error(w, http.StatusForbidden, err.Error())":                                      "refusal text: Kubeast's own",
	"handler/cluster_middleware.go: response.Error(w, http.StatusForbidden, err.Error())":                          "refusal text: Kubeast's own",
	"handler/read_gate.go: response.Error(w, http.StatusForbidden, err.Error())":                                   "refusal text: Kubeast's own",
	"handler/logsearch.go: response.Error(w, http.StatusForbidden, denied.Error())":                                "refusal text: Kubeast's own",
	"handler/logsearch.go: response.Error(w, http.StatusTooManyRequests, limited.Error())":                         "limit text: Kubeast's own",
	"handler/logsearch_logql.go: response.Error(w, http.StatusForbidden, denied.Error())":                          "refusal text: Kubeast's own",
	"handler/logsearch_logql.go: response.Error(w, http.StatusTooManyRequests, limited.Error())":                   "limit text: Kubeast's own",
	"handler/yaml_preview.go: response.Error(w, http.StatusForbidden, errAdmissionPoliciesReadOnly.Error())":       "a fixed sentence of Kubeast's",
	"handler/resources.go: response.Error(w, http.StatusForbidden, errAdmissionPoliciesReadOnly.Error())":          "a fixed sentence of Kubeast's",
	"handler/node_drain.go: response.Error(w, http.StatusServiceUnavailable, errDrainStore.Error())":               "a fixed sentence of Kubeast's",
	"handler/audit.go: response.Error(w, http.StatusServiceUnavailable, audit.ErrUnavailable.Error())":             "a fixed sentence of Kubeast's",

	"handler/prom_source.go: response.Error(w, http.StatusServiceUnavailable, k8s.ErrStoresUnreadable.Error())": "a fixed sentence of Kubeast's",
	"handler/pods.go: map[string]string{\"detail\": k8s.ErrPassiveBusy.Error()":                                 "a fixed sentence of Kubeast's",
	"handler/pods.go: map[string]string{\"detail\": k8s.ErrPodsSlow.Error()":                                    "a fixed sentence of Kubeast's",
	"handler/pods.go: map[string]string{\"detail\": k8s.ErrWorkloadsSlow.Error()":                               "a fixed sentence of Kubeast's",
	"handler/applications.go: map[string]string{\"detail\": k8s.ErrTooManyObjects.Error()":                      "a fixed sentence of Kubeast's, not the caught error's text",
	"handler/applications.go: map[string]string{\"detail\": k8s.ErrAppsBusy.Error()":                            "a fixed sentence of Kubeast's, not the caught error's text",

	// the API server's own refusal or the person's own input
	"handler/alerting_rules.go: return &alertrules.ValidationError{Field: field":           "the template the person typed did not expand",
	"handler/prom_source.go: response.Error(w, http.StatusNotFound, err.Error())":          "names the stores Kubeast has (PromSourceMissingError)",
	"handler/cost.go: response.Error(w, http.StatusNotFound, err.Error())":                 "ErrCostNotFound: a fixed sentence",
	"handler/helm.go: response.Error(w, http.StatusNotFound, err.Error())":                 "helm.ErrNotFound: a fixed sentence",
	"handler/helm.go: response.Error(w, http.StatusServiceUnavailable, err.Error())":       "helm.ErrBusy: a fixed sentence",
	"handler/helm.go: response.JSON(w, http.StatusConflict":                                "helm.ErrReleaseMoved: a fixed sentence with two revision numbers",
	"handler/node_debug.go: writeShellStatus(conn, shellStatus{Status: shellImageRejected": "the image name the person typed was refused",
	"handler/pod_debug.go: writeShellStatus(conn, shellStatus{Status: shellImageRejected":  "the image name the person typed was refused",
	"k8s/policyreports.go: out.SelectorError = err.Error()":                                "the label selector the person typed did not parse",
	// the registrar's status of a store (storeStatusFor takes the message away from anyone else, or hides its addresses)
	"logsearch/victorialogs.go: out[\"message\"] = err.Error()": "store status: storeStatusFor",
	"logsearch/search.go: out[\"message\"] = err.Error()":       "store status: storeStatusFor",

	"alertengine/eval_metric.go: res.Failure = &Failure{Class: FailureOwnerCheck, Message: err.Error()}": "errNoOwnerAnswer: a fixed sentence",
	"alertengine/eval_event.go: res.Failure = &Failure{Class: FailureQuery, Message: jerr.Error()}":      "judgeEvents fails only on the rule's own message_regex, shown with the rule",
}

func TestNoErrorTextReachesAReaderUnlessItIsListed(t *testing.T) {
	seen := map[string]bool{}
	err := filepath.WalkDir("..", func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || strings.Contains(path, "nfmtest") {
			return err
		}
		rel, _ := filepath.Rel("..", path)
		rel = filepath.ToSlash(rel)
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for n, line := range strings.Split(string(b), "\n") {
			text := strings.TrimSpace(line)
			if strings.HasPrefix(text, "//") || strings.Contains(text, "response.Public(") || strings.Contains(text, "response.Answer(") || strings.Contains(text, "response.WithAddress(") {
				continue
			}
			hit := errorTextFields.MatchString(text)
			if m := errorResponses.FindStringSubmatch(text); m != nil && m[1] != "http.StatusBadRequest" {
				hit = true
			}
			if !hit {
				continue
			}
			key := ""
			for k := range allowedErrorText {
				if file, start, _ := strings.Cut(k, ": "); file == rel && strings.Contains(text, start) {
					key = k
					break
				}
			}
			if key == "" {
				t.Errorf("%s:%d shows an error's own text, which can name a server: use response.Public (a failed call) or response.Answer (a store's answer body), or list it in allowedErrorText with its reason:\n\t%s", rel, n+1, text)
				continue
			}
			seen[key] = true
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for k := range allowedErrorText {
		if !seen[k] {
			t.Errorf("allowedErrorText lists %q, which no line matches any more: remove it", k)
		}
	}
}
