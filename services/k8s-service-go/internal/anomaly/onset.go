package anomaly

import (
	"time"
)

// When each finding began, out of the reads the checks make anyway, and which findings began before the symptom asked
// about (an Onset: with_onset). Each finding says the earliest time its reads show (first_seen): an issue's from the
// record, a termination reason's earliest end in the window, an error shape's first sample in the window, a failed share's
// first step past ErrorShare, a slow service's first step at the level it was found at. A finding of the issue check, and
// the terminations of its pods only, is background when the record shows it no longer failing, when it has failed without
// a gap since more than OnsetSlack before the symptom's start the caller gave, or, with none given, when it was there all
// through the window before (AlreadyThere) and did not get worse. Background findings are ranked after the rest.

// The reasons of Finding.Background, as k8s.Issue's.
const (
	BackgroundStopped       = "stopped"
	BackgroundBeforeSymptom = "before_symptom"
	BackgroundBeforeWindow  = "before_window"
)

// OnsetSlack is how much earlier than the symptom's start a failure must have begun to be background (k8s.OnsetSlack).
const OnsetSlack = 5 * time.Minute

// BackgroundNote is the answer's background_note when a finding has background.
const BackgroundNote = "Findings with background are ranked after the rest: stopped is no longer failing as the record shows, " +
	"before_symptom has failed without a gap since more than 5 minutes before symptom_start, before_window was failing all through " +
	"the window before this one and an hour or more when this window starts, and got no worse. Such a finding is still a cause when " +
	"the question is about that object or a result shows the symptom coming from it."

// Onset asks for the findings to be marked and ranked by when they began.
type Onset struct {
	// SymptomStart is when the symptom asked about began, as the caller gave it; zero when not given.
	SymptomStart time.Time
}

// mark sets FirstSeen and Background on found and gives the answer's symptom_start and background_note.
func (o *Onset) mark(found []Finding) (string, string) {
	pods := map[string]string{}
	for i := range found {
		f := &found[i]
		if !f.firstSeen.IsZero() {
			f.FirstSeen = f.firstSeen.UTC().Format(time.RFC3339)
		}
		if f.Check != CheckIssues {
			continue
		}
		switch {
		case f.given == BackgroundStopped:
			f.Background = BackgroundStopped
		case !o.SymptomStart.IsZero():
			// a failure that began in the window is not compared with the window before, so growth there says nothing of
			// the time after the symptom's start
			if !f.since.IsZero() && f.since.Before(o.SymptomStart.Add(-OnsetSlack)) && (!f.AlreadyThere || !f.Worse) {
				f.Background = BackgroundBeforeSymptom
			}
		case f.AlreadyThere && !f.Worse:
			f.Background = BackgroundBeforeWindow
		}
		if pod, ok := targetPod(f.Target); ok && f.Background != "" {
			pods[pod] = f.Background
		}
	}
	note := ""
	for i := range found {
		f := &found[i]
		if f.Check == CheckCrashReasons && len(f.pods) > 0 {
			reason := pods[f.pods[0]]
			for _, p := range f.pods {
				if pods[p] == "" {
					reason = ""
				}
			}
			f.Background = reason
		}
		if f.Background != "" {
			note = BackgroundNote
		}
	}
	start := ""
	if !o.SymptomStart.IsZero() {
		start = o.SymptomStart.UTC().Format(time.RFC3339)
	}
	return start, note
}

// backgroundLast ranks a finding with background after every finding without it, each part by tier.
func backgroundLast(tier func(Finding) int) func(Finding) int {
	return func(f Finding) int {
		if f.Background != "" {
			return tier(f) + 10
		}
		return tier(f)
	}
}
