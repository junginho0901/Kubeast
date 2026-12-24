package alerts

import (
	"fmt"
	"testing"
	"time"
)

// Twelve alerts of one name, the first five the store lists muted and the last seven firing: the cut list must not read
// as if all were muted. The silences are counted before their list is cut too.
func TestExplain_TheStoreAndSilenceCountsAreOfAllNotOfTheListed(t *testing.T) {
	s, f := newFakeAM(t, alpha, routingConfig)
	for i := 0; i < 12; i++ {
		a := firing(fmt.Sprintf("f%02d", i), map[string]string{"alertname": "Same", "alpha": "eks-alpha", "cluster": "eks-alpha"})
		if i < 5 {
			a["status"] = map[string]interface{}{"state": "suppressed", "silencedBy": []string{"run00"}, "inhibitedBy": []string{}}
		}
		f.alerts = append(f.alerts, a)
	}
	for i := 0; i < 25; i++ {
		state := "active"
		if i >= 22 {
			state = "pending"
		}
		f.silences = append(f.silences, silenceJSON(fmt.Sprintf("run%02d", i), state, f.clock.Add(time.Duration(i+1)*time.Hour), sm("alertname", "Same", false)))
	}
	ex := explainOf(t, s, Query{AlertName: "Same"})
	if ex.StoreTotal != 12 || ex.StoreStates[StateFiring] != 7 || ex.StoreStates[StateSilenced] != 5 {
		t.Fatalf("total %d states %v", ex.StoreTotal, ex.StoreStates)
	}
	if len(ex.Store) != maxExplainStore || ex.StoreNote == "" {
		t.Fatalf("%d listed, note %q", len(ex.Store), ex.StoreNote)
	}
	for _, a := range ex.Store {
		if a.State != StateFiring {
			t.Fatalf("firing ones first: %+v", ex.Store)
		}
	}
	if ex.SilencesTotal != 25 || ex.SilencesBlocking == nil || *ex.SilencesBlocking != 22 || len(ex.Silences) != maxExplainSilences {
		t.Fatalf("total %d blocking %v listed %d", ex.SilencesTotal, ex.SilencesBlocking, len(ex.Silences))
	}
}
