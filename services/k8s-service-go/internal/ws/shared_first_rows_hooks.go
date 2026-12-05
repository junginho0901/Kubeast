//go:build firstrows_testhooks

package ws

import (
	"context"
	"log/slog"
	"os"
	"strconv"
	"time"
)

// A test build of the server (go build -tags firstrows_testhooks; the image's GO_TAGS) puts faults into the first
// rows that a cluster cannot be made to give on demand: KUBEAST_TEST_FIRST_ROWS_DELAY_MS waits that long between a
// cycle's RESYNC and its read, so an object made meanwhile is one the rows must hold; KUBEAST_TEST_FIRST_ROWS_SSAR set
// to error or timeout fails the cycle's access check alone (FirstRows.Access), as a failed or unanswered
// SelfSubjectAccessReview would, while the join's own check and the list's place on its hub stay. A default or release
// build has none of this file: every name in it starts firstRowsTestHook, every variable it reads
// KUBEAST_TEST_FIRST_ROWS_, and TestTheFirstRowsTestHooksAreInTheirBuildAlone and the release checks look for them.

func init() { firstRowsTestHookInstall(os.Getenv) }

// firstRowsTestHookUnsure is k8s.ListUnsure, what an access check that failed or was not answered says.
const firstRowsTestHookUnsure = "unsure"

//go:noinline
func firstRowsTestHookInstall(env func(string) string) {
	if ms, err := strconv.Atoi(env("KUBEAST_TEST_FIRST_ROWS_DELAY_MS")); err == nil && ms > 0 {
		wait := time.Duration(ms) * time.Millisecond
		firstRowsPause = func(ctx context.Context) { pause(ctx, wait) }
		slog.Warn("first rows: a test build waits between each cycle's RESYNC and its read", "wait", wait)
	}
	switch fault := env("KUBEAST_TEST_FIRST_ROWS_SSAR"); fault {
	case "error":
		firstRowsAccessOf = func(context.Context, FirstRows, string, string, string) (string, uint64) {
			return firstRowsTestHookUnsure, 0
		}
		slog.Warn("first rows: a test build fails each cycle's access check", "fault", fault)
	case "timeout":
		firstRowsAccessOf = func(ctx context.Context, _ FirstRows, _, _, _ string) (string, uint64) {
			<-ctx.Done()
			return firstRowsTestHookUnsure, 0
		}
		slog.Warn("first rows: a test build leaves each cycle's access check unanswered until the cycle's time is up", "fault", fault)
	}
}
