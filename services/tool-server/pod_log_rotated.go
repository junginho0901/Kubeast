// Log rotation in the whole-log read (pod_log_whole.go): kubectl logs gives the newest of the kubelet's files of a
// container's log only (Kubernetes' logging architecture: containerLogMaxSize 10Mi and containerLogMaxFiles 5 by default),
// so the first line read is the first of that file, not always the container's. When the first line of a read of one
// container's run, not of a time range, came more than wholeLogRotatedAfter after that run started, the answer says the
// lines before it may have been rotated out of what kubectl gives, so "the first time it came" means in what was read.

package main

import (
	"fmt"
	"time"
)

// wholeLogRotatedAfter: a first line this long after its run started may follow lines rotated out.
const wholeLogRotatedAfter = 5 * time.Minute

// rotatedLine says the lines before the first line read may have been rotated out.
func (r *wholeLogRead) rotatedLine(t *wholeLogText) {
	if r.ask.allContainers || r.ask.windowed() || r.lines == 0 {
		return
	}
	runs := r.runsOf("")
	i := 0
	if r.ask.previous {
		i = 1
	}
	if len(runs) <= i || runs[i].started.IsZero() {
		return
	}
	started := runs[i].started
	if gap := r.first.Sub(started); gap > wholeLogRotatedAfter {
		t.must(fmt.Sprintf("# The first line read came %s after this run started (%s): kubectl gives only the newest of the kubelet's log files, "+
			"so earlier lines may have been rotated out (or none was written); first and earliest below mean within what was read.",
			shortSpan(gap.Truncate(time.Second)), started.UTC().Format(time.RFC3339)))
	}
}
