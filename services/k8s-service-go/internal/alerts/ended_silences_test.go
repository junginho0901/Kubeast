package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// endedFake holds silences that ended at several times before the clock, and one still running.
func endedFake(t *testing.T) *Store {
	t.Helper()
	t.Setenv("AI_ALERT_ROUTING", "true")
	s, f := newFakeAM(t, alpha, routingConfig)
	now := f.clock
	foo := sm("alertname", "Foo", false)
	f.silences = []map[string]interface{}{
		silenceJSON("running", "active", now.Add(time.Hour), foo),
		silenceJSON("e-old", "expired", now.Add(-121*time.Hour), foo),
		silenceJSON("e-edge", "expired", now.Add(-119*time.Hour), foo),
		silenceJSON("e-other-alert", "expired", now.Add(-time.Minute), sm("alertname", "Bar", false)),
		silenceJSON("e-other-cluster", "expired", now.Add(-time.Minute), foo, sm("cluster", "eks-beta", false)),
		silenceJSON("e-unsure", "expired", now.Add(-time.Second), sm("pod", "a", false)),
	}
	for i := 1; i <= 5; i++ {
		f.silences = append(f.silences, silenceJSON(fmt.Sprintf("e%d", i), "expired", now.Add(-time.Duration(i)*time.Hour), foo))
	}
	// expired before it started: it never muted anything
	never := silenceJSON("e-never", "expired", now.Add(-time.Minute), foo)
	never["startsAt"] = now.Add(-time.Minute)
	f.silences = append(f.silences, never)
	return s
}

func TestExplain_EndedSilencesStandApartWithTheirEnd(t *testing.T) {
	ex := explainOf(t, endedFake(t), Query{AlertName: "Foo"})
	if len(ex.Silences) != 1 || ex.Silences[0].ID != "running" {
		t.Fatalf("silences holds the running one alone: %+v", ex.Silences)
	}
	var ids []string
	for _, sl := range ex.EndedSilences.Silences {
		ids = append(ids, sl.ID)
		if sl.State != "expired" || sl.EndedAt.IsZero() || !sl.EndedAt.Equal(sl.EndsAt) {
			t.Fatalf("%+v", sl)
		}
	}
	// those that cover for sure first, the latest ended first, at most five
	if strings.Join(ids, ",") != "e1,e2,e3,e4,e5" {
		t.Fatalf("%v", ids)
	}
	// six cover for sure within the window (e-edge the oldest) and one may
	if ex.EndedSilences.Total != 7 || !strings.Contains(ex.EndedSilences.Note, "block nothing now") || !strings.Contains(ex.EndedSilences.Note, "120 hours") {
		t.Fatalf("%+v", ex.EndedSilences)
	}
	b, _ := json.Marshal(ex)
	if !strings.Contains(string(b), `"ended_at":"2026-12-22T09:00:00Z"`) {
		t.Fatalf("%s", b)
	}
}

func TestSilences_EndedOnesAreNotInTheList(t *testing.T) {
	out, ended, err := endedFake(t).Silences(context.Background(), "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 || out[0].ID != "running" {
		t.Fatalf("%+v", out)
	}
	var ids []string
	for _, sl := range ended.Silences {
		ids = append(ids, sl.ID)
	}
	// the list matches no alert, so another alert's silence is one of them; past 120h and another cluster's are not
	if strings.Join(ids, ",") != "e-unsure,e-other-alert,e1,e2,e3" {
		t.Fatalf("%v", ids)
	}
}

// one that ended just past the window is not listed, with nothing else to push it out of the latest five
func TestSilences_PastTheWindowIsGoneWithNothingElseEnded(t *testing.T) {
	t.Setenv("AI_ALERT_ROUTING", "true")
	s, f := newFakeAM(t, alpha, routingConfig)
	f.silences = []map[string]interface{}{silenceJSON("e-old", "expired", f.clock.Add(-121*time.Hour), sm("alertname", "Foo", false))}
	_, ended, err := s.Silences(context.Background(), "alpha")
	ex := explainOf(t, s, Query{AlertName: "Foo"})
	if err != nil || ended != nil || ex.EndedSilences != nil {
		t.Fatalf("%v %+v %+v", err, ended, ex.EndedSilences)
	}
}

// with AI_ALERT_ROUTING off the store's answers hold what they held before
func TestRouting_OffThereIsNoEndedSilenceNorInheritedReceiver(t *testing.T) {
	s := endedFake(t)
	t.Setenv("AI_ALERT_ROUTING", "")
	_, ended, err := s.Silences(context.Background(), "alpha")
	ex := explainOf(t, s, Query{AlertName: "Foo", Labels: map[string]string{"team": "db", "namespace": "x"}})
	b, _ := json.Marshal(ex)
	if err != nil || ended != nil || strings.Contains(string(b), "ended_") || strings.Contains(string(b), "receiver_inherited") {
		t.Fatalf("%v %+v %s", err, ended, b)
	}
}
