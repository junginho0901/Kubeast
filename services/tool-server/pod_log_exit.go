// How a run of the container read ended, in the whole-log read's line of its runs (pod_log_answer.go runsLine): the
// kubelet's reason, exit code and message of a terminated state (lastState for the run before), as kubectl describe
// gives them, read from the same get of the pod as the runs' times (containerRuns). An OOMKilled or a 137 in the answer
// of the run now leads to the run before; the message is what the container wrote to its termination message path, or
// its log's end with FallbackToLogsOnError, masked before it is cut and never cut through personal data (shown).

package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// wholeLogExitChars of a run's termination message are shown.
const wholeLogExitChars = 160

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
	if e.reason != "" {
		parts = append(parts, "reason "+e.reason)
	}
	text := fmt.Sprintf(" %s ended with %s", who, strings.Join(parts, ", "))
	if msg := strings.TrimSpace(e.message); msg != "" {
		masked, stats := redact.Text(msg, r.creds)
		if stats.Count > 0 {
			r.exitMasks = append(r.exitMasks, stats)
		}
		masked = strings.Join(strings.Fields(strings.ReplaceAll(masked, "\n", " | ")), " ")
		text += ", message: " + shown(logLineOut{text: masked}, wholeLogExitChars) // personal data is not cut in two
	}
	return text + "."
}

// exitMasksWritten counts what was masked in the termination messages the answer shows.
func (r *wholeLogRead) exitMasksWritten(ctx context.Context) {
	for _, stats := range r.exitMasks {
		countReadStats(ctx, stats)
	}
}
