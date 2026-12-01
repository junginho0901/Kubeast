// The run before of a container that restarted, with the whole-log read of the run now (pod_log_whole.go): HolmesGPT reads
// both runs of a container and k8sgpt the run before of one with restarts, since a container that restarted mostly says
// why at the end of the run before. When the runs read say the container read ran before, a read of the run now — not
// of a time range, a search, around_line or head_lines, nor of every container — reads the run before's last
// wholeLogBeforeLines lines once more (kubectl logs --previous --tail, wholeLogBeforeWait at most) and the answer gives,
// after what was read and within wholeLogBeforeChars of its characters, their error and warning shapes in the order they
// first came, at most wholeLogBeforeShapes, and the last wholeLogBeforeLast lines; previous=true still reads it whole.
// The lines are comment lines numbered by time only, apart from the run now's shapes and line numbers.

package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

const (
	wholeLogBeforeLines  = 300
	wholeLogBeforeShapes = 3
	wholeLogBeforeLast   = 2
	wholeLogBeforeChars  = 800
	wholeLogBeforeWait   = 5 * time.Second
	// wholeLogBeforeLineChars of each of its lines are shown.
	wholeLogBeforeLineChars = 160
	// wholeLogBeforeShapesHeld shapes of error and warning lines are counted at most.
	wholeLogBeforeShapesHeld = 50
)

// beforeRun is what the answer says of the run before.
type beforeRun struct {
	lines  int
	shapes map[string]*wholeLogShape
	order  []*wholeLogShape
	last   *logRing
	failed string
}

// wantsBefore: the read is of the run now of one container that ran before, and asks for no part of it.
func (r *wholeLogRead) wantsBefore() bool {
	a := r.ask
	if a.previous || a.allContainers || a.windowed() || len(a.needles) > 0 || a.aroundLine > 0 || a.head > 0 || r.readContainer == "" {
		return false
	}
	runs := r.runsOf("")
	return len(runs) > 1 && !runs[1].started.IsZero()
}

// readBefore reads the last lines of the run before.
func (r *wholeLogRead) readBefore(ctx context.Context) {
	b := &beforeRun{shapes: map[string]*wholeLogShape{}, last: newLogRing(wholeLogBeforeLast)}
	r.before = b
	args := []string{"logs", r.ask.pod, "-n", r.ask.namespace, "-c", r.readContainer, "--previous", "--tail", fmt.Sprint(wholeLogBeforeLines), "--timestamps"}
	readCtx, cancel := context.WithTimeout(ctx, wholeLogBeforeWait)
	defer cancel()
	_, err := runKubectlLines(readCtx, args, func(line []byte, size int) bool {
		_, at, raw, stamped := splitLogLine(line, false)
		if !stamped {
			return true
		}
		b.lines++
		text := string(raw)
		b.last.push(r.lineOut(b.lines, at, "", text, false)) // a long line is masked whole before it is cut
		shape := podLineShape(text[:min(len(text), wholeLogShapeBytes)], true)
		level := levelOf(shape)
		if level == levelOther {
			return true
		}
		s := b.shapes[shape]
		if s == nil {
			if len(b.shapes) >= wholeLogBeforeShapesHeld {
				return true
			}
			s = &wholeLogShape{level: level, first: at, example: r.lineOut(b.lines, at, "", text, true)}
			b.shapes[shape] = s
			b.order = append(b.order, s)
		}
		s.count++
		s.last = at
		return true
	})
	if err != nil && b.lines == 0 {
		masked, _ := redact.Text(strings.TrimPrefix(err.Error(), "kubectl failed: "), r.creds)
		b.failed = cutRunes(strings.TrimSpace(masked), 200)
	}
}

// beforePart is what the answer says of the run before, within wholeLogBeforeChars and a quarter of the room left.
func (r *wholeLogRead) beforePart(ctx context.Context, t *wholeLogText) {
	b := r.before
	if b == nil {
		return
	}
	if b.failed != "" {
		t.must("# The run before (previous=true) could not be read: " + b.failed)
		return
	}
	if b.lines == 0 {
		t.must("# The run before (previous=true) holds no line.")
		return
	}
	limit := t.used + min(wholeLogBeforeChars, t.left()/4)
	which := fmt.Sprintf("its %d lines", b.lines)
	if b.lines >= wholeLogBeforeLines {
		which = fmt.Sprintf("its last %d lines", b.lines)
	}
	shapes := b.order[:min(len(b.order), wholeLogBeforeShapes)]
	last := b.last.inOrder()
	if len(b.order) == 0 {
		t.must(fmt.Sprintf("# The run before (previous=true), %s read again: no error or warning line; its last %d lines.", which, len(last)))
	} else {
		t.must(fmt.Sprintf("# The run before (previous=true), %s read again: %d error and warning shapes, the first %d in the order they first came, then its last %d lines.",
			which, len(b.order), len(shapes), len(last)))
	}
	var lines []string
	var held []logLineOut
	for _, s := range shapes {
		line := fmt.Sprintf("# %s ×%d %s", levelLetter(s.level), s.count, r.beforeClock(s.first))
		if s.count > 1 && !s.last.Equal(s.first) {
			line += "→" + r.beforeClock(s.last)
		}
		lines = append(lines, line+": "+shown(s.example, wholeLogBeforeLineChars))
		held = append(held, s.example)
	}
	for _, l := range last {
		l.mask(r.creds)
		lines = append(lines, "# "+r.beforeClock(l.at)+" "+shown(l, wholeLogBeforeLineChars))
		held = append(held, l)
	}
	for i, line := range lines {
		if t.used+runes(line)+1 > limit {
			break
		}
		t.must(line)
		written(ctx, held[i])
	}
}

// beforeClock is a time of the run before: as the run now's times are written when it is on their day, else whole.
func (r *wholeLogRead) beforeClock(at time.Time) string {
	if r.oneDay() && at.Format("2006-01-02") == r.first.Format("2006-01-02") {
		return r.clock(at)
	}
	return at.UTC().Format(time.RFC3339)
}
