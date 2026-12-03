// How a run of the container read ended, in the whole-log read's line of its runs (pod_log_answer.go runsLine): the
// kubelet's reason, exit code and message of a terminated state (lastState for the run before), as kubectl describe
// gives them, read from the same get of the pod as the runs' times (containerRuns). An OOMKilled or a 137 in the answer
// of the run now leads to the run before; the message is what the container wrote to its termination message path, or
// its log's end with FallbackToLogsOnError, masked before it is cut and never cut through personal data (exitPart); the
// reason and the message are cut shorter in a short answer, since the line is written whatever its length.

package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// wholeLogExitChars of a run's termination message are shown, or a twentieth of the answer's length when that is less
// (wholeLogExitMin at least), and wholeLogExitReason of its reason: the line of the runs is written whatever its length,
// so a short answer keeps room for the rest. Personal data, which is not cut, is shown whole up to twice that.
const (
	wholeLogExitChars  = 160
	wholeLogExitMin    = 40
	wholeLogExitReason = 40
)

// terminatedState is a container state's terminated as the API gives it.
type terminatedState struct {
	StartedAt  time.Time `json:"startedAt"`
	FinishedAt time.Time `json:"finishedAt"`
	Reason     string    `json:"reason"`
	ExitCode   *int      `json:"exitCode"`
	Message    string    `json:"message"`
}

// runEnd is how a run ended.
type runEnd struct {
	reason, message string
	code            *int
}

func (t *terminatedState) run() containerRun {
	run := containerRun{started: t.StartedAt, finished: t.FinishedAt}
	if t.ExitCode != nil || t.Reason != "" {
		run.ended = &runEnd{reason: t.Reason, message: t.Message, code: t.ExitCode}
	}
	return run
}

// endText is the sentence of how run ended, who being the run's name in it; "" when the kubelet gave no reason or code.
func (r *wholeLogRead) endText(run containerRun, who string) string {
	e := run.ended
	if e == nil {
		return ""
	}
	var parts []string
	if e.code != nil {
		parts = append(parts, fmt.Sprintf("exit code %d", *e.code))
	}
	if reason := strings.TrimSpace(e.reason); reason != "" {
		parts = append(parts, "reason "+r.exitPart(reason, wholeLogExitReason))
	}
	text := fmt.Sprintf(" %s ended with %s", who, strings.Join(parts, ", "))
	if msg := strings.TrimSpace(e.message); msg != "" {
		text += ", message: " + r.exitPart(msg, min(wholeLogExitChars, max(wholeLogExitMin, r.ask.chars/20)))
	}
	return text + "."
}

// exitPart is a reason or a message of a run's end as the line of the runs says it: masked whole, on one line, then cut
// to limit characters; with personal data, which is not cut in two, whole up to twice that and past it only said.
func (r *wholeLogRead) exitPart(s string, limit int) string {
	masked, stats := redact.Text(s, r.creds)
	if stats.Count > 0 {
		r.exitMasks = append(r.exitMasks, stats)
	}
	masked = strings.Join(strings.Fields(strings.ReplaceAll(masked, "\n", " | ")), " ")
	return shownUpTo(logLineOut{text: masked}, limit, 2*limit)
}

// exitMasksWritten counts what was masked in the termination messages the answer shows.
func (r *wholeLogRead) exitMasksWritten(ctx context.Context) {
	for _, stats := range r.exitMasks {
		countReadStats(ctx, stats)
	}
}
