package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

func TestOnsetOfReadsTheSymptomsStartOnlyWithOnset(t *testing.T) {
	now := time.Date(2026, 11, 15, 1, 30, 0, 0, time.UTC)
	for target, want := range map[string]struct {
		on    bool
		start time.Time
		bad   bool
	}{
		"/x":                                    {},
		"/x?symptom_start=2026-11-15T01:20:00Z": {},
		"/x?with_onset=true":                    {on: true},
		"/x?with_onset=true&symptom_start=2026-11-15T01:20:00Z": {on: true, start: now.Add(-10 * time.Minute)},
		"/x?with_onset=true&symptom_start=2026-11-15T02:20:00Z": {on: true, start: now},
		"/x?with_onset=true&symptom_start=10m":                  {on: true, bad: true},
	} {
		on, start, err := onsetOf(httptest.NewRequest(http.MethodGet, target, nil), now)
		if on != want.on || !start.Equal(want.start) || (err != nil) != want.bad {
			t.Errorf("%s: %v %v %v", target, on, start, err)
		}
	}
	if k8s.OnsetSlack != anomaly.OnsetSlack || k8s.BackgroundStopped != anomaly.BackgroundStopped ||
		k8s.BackgroundBeforeSymptom != anomaly.BackgroundBeforeSymptom || k8s.BackgroundBeforeWindow != anomaly.BackgroundBeforeWindow {
		t.Fatal("the issues and the anomalies say background in different words")
	}
}

// with_onset: the issue check is asked for it, a state that failed from more than five minutes before symptom_start is
// background and ranked after the rest, a state another check found worse is not, and each start is an answer of its own.
func TestAnomaliesWithOnsetSetTheirFindingsAgainstTheSymptomsStart(t *testing.T) {
	f := &sinceAnomalies{}
	h := anomalyHandler(&f.fakeAnomalies, config.Config{})
	h.anomalySrc = f
	const target = "/api/v1/namespaces/shop/anomalies?start=2026-11-15T00:30:00Z&end=2026-11-15T01:30:00Z&with_since=true"
	plain, _ := getAnomalies(h, target, flowReader)
	if plain.Code != http.StatusOK || strings.Contains(plain.Body.String(), "first_seen") || strings.Contains(plain.Body.String(), "background") {
		t.Fatalf("%d %s", plain.Code, plain.Body)
	}
	find := func(res anomaly.Result, target string) anomaly.Finding {
		for _, fd := range res.Findings {
			if fd.Check == anomaly.CheckIssues && fd.Target == target {
				return fd
			}
		}
		t.Fatalf("%s not found: %+v", target, res.Findings)
		return anomaly.Finding{}
	}
	_, late := getAnomalies(h, target+"&with_onset=true&symptom_start=2026-11-15T01:20:00Z", flowReader)
	if fd := find(late, "Pod/web-1-b"); fd.Background != anomaly.BackgroundBeforeSymptom || late.Findings[len(late.Findings)-1].Target != "Pod/web-1-b" {
		t.Fatalf("%+v", late.Findings)
	}
	// web-1-a was there before the window, and its OOMKilled terminations are new in it: worse, so not set apart
	if fd := find(late, "Pod/web-1-a"); fd.Background != "" || !fd.AlreadyThere || !fd.Worse {
		t.Fatalf("%+v", fd)
	}
	if late.SymptomStart != "2026-11-15T01:20:00Z" || late.BackgroundNote != anomaly.BackgroundNote {
		t.Fatalf("%+v", late)
	}
	_, early := getAnomalies(h, target+"&with_onset=true&symptom_start=2026-11-15T01:12:00Z", flowReader)
	if fd := find(early, "Pod/web-1-b"); fd.Background != "" {
		t.Fatalf("%+v", fd)
	}
	if bad, _ := getAnomalies(h, target+"&with_onset=true&symptom_start=yesterday", flowReader); bad.Code != http.StatusBadRequest {
		t.Fatalf("%d %s", bad.Code, bad.Body)
	}
	last := f.issueOpts[len(f.issueOpts)-1]
	if !last.Onset || !last.Since || f.issueOpts[0].Onset {
		t.Fatalf("asked %+v", f.issueOpts)
	}
}
