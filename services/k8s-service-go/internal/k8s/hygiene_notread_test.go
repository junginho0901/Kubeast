package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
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
	marks := func(rep HygieneReport) [4]int {
		c := rep.Counts
		return [4]int{c.CriticalNotRead, c.WarningNotRead, c.InfoNotRead, c.ExemptNotRead}
	}
	eval := func(failed ...string) HygieneReport {
		in := HygieneInput{ServerVersion: "v1.36.0", Failed: map[string]bool{}}
		for _, f := range failed {
			in.Failed[f] = true
		}
		return EvaluateHygiene(in, HygieneOptions{})
	}
	if rep := eval(); len(notRead(rep)) != 0 || marks(rep) != [4]int{} {
		t.Errorf("all read: %v %v", notRead(rep), marks(rep))
	}
	// one list: only its check, and the counts that check gives
	rep := eval("roles")
	if !slices.Equal(notRead(rep), []string{"rbac.wildcard"}) || marks(rep) != [4]int{0, CountShort, 0, CountShort} {
		t.Errorf("roles: %v %v", notRead(rep), marks(rep))
	}
	// a finding of this check is never exempt, so the exempt count is whole
	if got := marks(eval("metrics")); got != [4]int{CountShort, CountShort, 0, 0} {
		t.Errorf("metrics: %v", got)
	}
	// a TLS certificate's finding can be critical, above its check's severity
	if got := marks(eval("secrets")); got[0] != CountShort {
		t.Errorf("secrets: %v", got)
	}
	// no list at all: nothing to say
	var all []string
	for _, lists := range hygieneCheckReads {
		all = append(all, lists...)
	}
	if got := marks(eval(all...)); got != [4]int{CountNoneRead, CountNoneRead, CountNoneRead, CountNoneRead} {
		t.Errorf("nothing read: %v", got)
	}
	// without the server version no upgrade check ran
	rep = EvaluateHygiene(HygieneInput{Failed: map[string]bool{"serverversion": true}}, HygieneOptions{})
	if ids := notRead(rep); !slices.Contains(ids, "upgrade.node.skew") || slices.Contains(ids, "rbac.wildcard") || rep.Counts.CriticalNotRead != CountShort {
		t.Errorf("serverversion: %v %v", ids, marks(rep))
	}
}

// The release before this one reads a stored report's counts as map[string]int.
func TestHygiene_CountsDecodeAsNumbers(t *testing.T) {
	raw, err := json.Marshal(EvaluateHygiene(HygieneInput{ServerVersion: "v1.36.0", Failed: map[string]bool{"pods": true}}, HygieneOptions{}).Counts)
	if err != nil {
		t.Fatal(err)
	}
	var counts map[string]int
	if err := json.Unmarshal(raw, &counts); err != nil {
		t.Fatalf("%s: %v", raw, err)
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

// Refused credentials are the report's error, not one unread list after another.
func TestHygiene_RefusedCredentialsAreTheError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","message":"Unauthorized","code":401}`))
	}))
	defer srv.Close()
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
	rep, err := s.CollectHygiene(context.Background(), HygieneOptions{})
	if !apierrors.IsUnauthorized(err) || len(rep.Checks) != 0 {
		t.Fatalf("err %v, %d checks", err, len(rep.Checks))
	}
}

// Credentials refused after the first lists were read are the report's error too.
func TestHygiene_CredentialsRefusedPartWayAreTheError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/version" || r.URL.Path == "/api/v1/pods" {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","message":"Unauthorized","code":401}`))
	}))
	defer srv.Close()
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
	rep, err := s.CollectHygiene(context.Background(), HygieneOptions{})
	if !apierrors.IsUnauthorized(err) || len(rep.Checks) != 0 {
		t.Fatalf("err %v, %d checks", err, len(rep.Checks))
	}
}
