package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A report with no finding answers an empty list, not null: the screen filters it.
func TestHygiene_NoFindingsIsAnEmptyList(t *testing.T) {
	for name, in := range map[string]HygieneInput{
		"clean cluster": {ServerVersion: "v1.36.0"},
		"nothing read":  {Failed: map[string]bool{"pods": true, "namespaces": true}},
	} {
		raw, err := json.Marshal(EvaluateHygiene(in, HygieneOptions{}))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(raw), `"findings":[]`) {
			t.Errorf("%s: %s", name, raw[:200])
		}
	}
}

// A count whose checks read a list that was not read is marked, so its 0 is not "none found".
func TestHygiene_UnreadListsMarkTheirChecksAndCounts(t *testing.T) {
	notRead := func(rep HygieneReport) []string {
		var ids []string
		for _, c := range rep.Checks {
			if c.NotRead {
				ids = append(ids, c.ID)
			}
		}
		return ids
	}
	if rep := EvaluateHygiene(HygieneInput{ServerVersion: "v1.36.0"}, HygieneOptions{}); len(notRead(rep)) != 0 || len(rep.Counts.NotRead) != 0 {
		t.Errorf("all read: %v %v", notRead(rep), rep.Counts.NotRead)
	}
	// one list: only its check, and the severity that check gives
	rep := EvaluateHygiene(HygieneInput{ServerVersion: "v1.36.0", Failed: map[string]bool{"roles": true}}, HygieneOptions{})
	if !slices.Equal(notRead(rep), []string{"rbac.wildcard"}) || !slices.Equal(rep.Counts.NotRead, []string{"warning", "exempt"}) {
		t.Errorf("roles: %v %v", notRead(rep), rep.Counts.NotRead)
	}
	// a TLS certificate's finding can be critical, above its check's severity
	rep = EvaluateHygiene(HygieneInput{ServerVersion: "v1.36.0", Failed: map[string]bool{"secrets": true}}, HygieneOptions{})
	if !slices.Equal(rep.Counts.NotRead, []string{"critical", "warning", "exempt"}) {
		t.Errorf("secrets: %v", rep.Counts.NotRead)
	}
	// without the server version no upgrade check ran
	rep = EvaluateHygiene(HygieneInput{Failed: map[string]bool{"serverversion": true}}, HygieneOptions{})
	if ids := notRead(rep); !slices.Contains(ids, "upgrade.node.skew") || slices.Contains(ids, "rbac.wildcard") {
		t.Errorf("serverversion: %v", ids)
	}
}

// Every check names the lists it reads.
func TestHygiene_EveryCheckNamesItsLists(t *testing.T) {
	for _, c := range hygieneCheckList(true) {
		if len(hygieneCheckReads[c.ID]) == 0 {
			t.Errorf("%s: no lists", c.ID)
		}
	}
}

// A cluster that never served scheduling.k8s.io/v1alpha2 is not a failure; a discovery that fails is a list not read.
func TestHygiene_FailedAlphaDiscoveryIsNotRead(t *testing.T) {
	for status, want := range map[int]bool{http.StatusNotFound: false, http.StatusInternalServerError: true} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/version":
				_, _ = w.Write([]byte(`{"major":"1","minor":"35","gitVersion":"v1.35.0"}`))
			case "/apis/scheduling.k8s.io/v1alpha2":
				w.WriteHeader(status)
			default:
				http.NotFound(w, r)
			}
		}))
		rc := &rest.Config{Host: srv.URL}
		cs, err := kubernetes.NewForConfig(rc)
		if err != nil {
			t.Fatal(err)
		}
		dyn, err := dynamic.NewForConfig(rc)
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{}
		s.defaultBundle.Store(&clientBundle{clientset: cs, dynamic: dyn, discovery: cs.Discovery(), restConfig: rc})
		rep, err := s.CollectHygiene(context.Background(), HygieneOptions{TargetMinor: 37})
		srv.Close()
		if err != nil {
			t.Fatal(err)
		}
		listed := slices.ContainsFunc(rep.Collectors, func(c HygieneCollector) bool { return c.What == "scheduling.k8s.io/v1alpha2" })
		marked := slices.ContainsFunc(rep.Checks, func(c HygieneCheckSummary) bool { return c.ID == "upgrade.scheduling.v1alpha2" && c.NotRead })
		if listed != want || marked != want {
			t.Errorf("%d: listed %v, marked %v, want %v", status, listed, marked, want)
		}
	}
}
