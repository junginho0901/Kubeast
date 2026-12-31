package handler

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
	"github.com/junginho0901/kubeast/services/pkg/response"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

const (
	// maxMergedLogPods is the most pods one merged log follows at once.
	maxMergedLogPods = 10
	// mergedFirstWindow is how long the first lines are held to be put in the order of their stamps once.
	mergedFirstWindow = time.Second
	// A pod that ended gives its place back; 2 s later the workload's pods are looked for once, never closer than 5 s to
	// the look before, so a rollout's new pods join without any periodic read.
	mergedRediscoverAfter = 2 * time.Second
	mergedRediscoverMin   = 5 * time.Second
	// mergedResumeOverlap is how far before the last line it got a reconnecting stream reads again; the screen drops the
	// lines it already shows.
	mergedResumeOverlap = 5 * time.Second
	maxMergedTailLines  = 5000
	// maxMergedFirstBatch is how many lines the first second may hold before they are sent in order without waiting.
	maxMergedFirstBatch = 10000
	// and how many bytes: ten pods of long lines would otherwise hold their first second in the server's memory
	maxMergedFirstBatchBytes = 8 << 20
	// A pod that ended and waits to start again (a crash loop) is looked for again, 4 s, 8 s ... up to a minute apart,
	// for as long as a crash loop's backoff grows (it stops growing at 5 minutes: 6 minutes cover it). That is at most
	// about a dozen looks, each a read of the pod rows the informers hold for everyone.
	mergedLookWindow   = 6 * time.Minute
	mergedLookMax      = time.Minute
	maxLogSinceSeconds = 604800
)

var workloadLogKinds = []string{"Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"}

// mergedItem is what a pod's reader hands the one goroutine that writes the stream: a line, or the end of the pod.
type mergedItem struct {
	pod    int
	line   string // the kubelet's line with its stamp
	num    int    // the line's place among those of its stamp, 0 when it has no stamp
	end    string // "" for a line, else ended or failed
	reason string
	// with end failed: its container had not started in the time its reader waited
	starting bool
	run      int32 // with an end: the restart count of the run that was read (mergedPod.run)
	// retryLog while the log of a pod that is still followed cannot be opened again (with the reason), openLog once it is
	notice string
}

const (
	retryLog = "retry"
	openLog  = "open"
)

// WorkloadLogsSSE handles GET /api/v1/namespaces/{namespace}/workloads/{kind}/{name}/logs/stream: the followed log of the
// pods a workload owns (at most 10, the ones not Ready first), merged into one stream. Each pod holds one followed-log
// place of the account, all taken at once or none; a pod that fails says why and the others go on. The first second's
// lines are put in the order of their stamps, after that lines go in the order they arrive. Events: `pods` (the names
// by index, the total, and `looking`: the ones that ended and are looked for again), a line `data: <i> <n> <stamp> <text>` with `id:` its stamp, `pod` (one pod's end, or that its log is being opened again) and
// `finish` (nothing is followed any more); `refused` says why the pods could not be listed.
func (h *Handler) WorkloadLogsSSE(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return
	}
	if h.refuseWhileLeaving(w) {
		return
	}
	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	namespace := chi.URLParam(r, "namespace")
	kind := chi.URLParam(r, "kind")
	name := chi.URLParam(r, "name")
	if !slices.Contains(workloadLogKinds, kind) {
		response.Error(w, http.StatusBadRequest, "the logs of a "+kind+" cannot be followed together: use "+strings.Join(workloadLogKinds, ", "))
		return
	}
	container := queryParam(r, "container", "")
	if container == "" {
		response.Error(w, http.StatusBadRequest, "container is required: the lines of several pods carry no container name")
		return
	}
	tailLines := queryParamInt(r, "tail_lines", 100)
	if tailLines < 1 || tailLines > maxMergedTailLines {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("tail_lines must be from 1 to %d", maxMergedTailLines))
		return
	}
	sinceSeconds := queryParamInt(r, "since_seconds", 0)
	if sinceSeconds < 0 || sinceSeconds > maxLogSinceSeconds {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("since_seconds must be from 1 to %d", maxLogSinceSeconds))
		return
	}
	var asked []string
	if v := queryParam(r, "pods", ""); v != "" {
		asked = strings.Split(v, ",")
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	from, resumed := parseLogLineID(r.Header.Get("Last-Event-ID"))
	started := time.Now()

	// The pods are looked for as the caller: a namespace or a list the caller may not read is told, never an empty log.
	found, err := h.svc.WorkloadLogPods(r.Context(), namespace, kind, name)
	if err != nil {
		// a refused read leaves its row, as the other sensitive reads that fail do
		refused, _ := json.Marshal(map[string]any{"container": container, "follow": true})
		_ = h.recordAuditWithPayload(r, "k8s.pod.logs.read", strings.ToLower(kind), name, namespace, err, nil, refused)
		startSSE(w, flusher)
		status := statusForError(err)
		said := map[string]any{"status": status, "reason": response.Public(err)}
		if body := credentialsRefusal(w, err); body != nil {
			said["reason"], said["code"], said["cluster"] = body["detail"], body["code"], body["cluster"]
		}
		data, _ := json.Marshal(said)
		fmt.Fprintf(w, "event: refused\ndata: %s\n\n", data)
		flusher.Flush()
		return
	}
	chosen := found
	if len(asked) > 0 {
		chosen = nil
		// A name that is not one of this workload's pods is left out: a rollout or a delete takes pods away while the
		// screen still names them. Only pods of `found` are opened.
		for _, a := range asked {
			i := slices.IndexFunc(found, func(p k8s.WorkloadLogPod) bool { return p.Name == a })
			if i >= 0 && !slices.ContainsFunc(chosen, func(p k8s.WorkloadLogPod) bool { return p.Name == a }) {
				chosen = append(chosen, found[i])
			}
		}
		if len(chosen) == 0 {
			startSSE(w, flusher)
			data, _ := json.Marshal(map[string]any{"status": http.StatusNotFound, "reason": "none of the chosen pods is one of this workload's pods any more"})
			fmt.Fprintf(w, "event: refused\ndata: %s\n\n", data)
			flusher.Flush()
			return
		}
	}
	if len(chosen) > maxMergedLogPods {
		chosen = chosen[:maxMergedLogPods]
	}

	names := make([]string, len(chosen))
	for i, p := range chosen {
		names[i] = p.Name
	}
	read := map[string]any{"container": container, "follow": true, "tail_lines": tailLines, "pods": names}
	if sinceSeconds > 0 {
		read["since_seconds"] = sinceSeconds
	}
	var since time.Time
	tail := int64(tailLines)
	switch {
	case resumed:
		read["resume_from"] = from.String()
		tail, since = 0, from.at.Add(-mergedResumeOverlap).Truncate(time.Second)
	case sinceSeconds > 0:
		since = time.Now().Add(-time.Duration(sinceSeconds) * time.Second).Truncate(time.Second)
	}
	after, _ := json.Marshal(read)
	account := streamAccount(r)
	releases, refusal := h.streamCaps.TryN(account, streamcap.FollowedLog, len(chosen))
	if refusal != streamcap.Taken {
		err := streamCapError("followed logs", "maxFollowedLogsPerAccount", h.streamCaps.Max(streamcap.FollowedLog))
		reason := streamcap.FollowedLogReason
		if refusal == streamcap.ByServer {
			err = serverStreamCapError("followed logs", h.streamCaps.ServerMax())
			reason = streamcap.ServerReason
		}
		slog.WarnContext(r.Context(), "merged followed log refused", "err", err, "pods", len(chosen))
		_ = h.recordAuditWithPayload(r, "k8s.pod.logs.read", strings.ToLower(kind), name, namespace, err, nil, after)
		startSSE(w, flusher)
		fmt.Fprintf(w, "retry: %d\nevent: %s\ndata: %s\n\n", followedLogLimitRetryMs, streamcap.Event, reason)
		flusher.Flush()
		return
	}
	giveBack := func() {
		for _, rel := range releases {
			rel()
		}
	}
	// One audit row per stream; no line is sent unless it is stored.
	if werr := h.recordAuditWithPayload(r, "k8s.pod.logs.read", strings.ToLower(kind), name, namespace, nil, nil, after); werr != nil {
		giveBack()
		h.refuseUnaudited(w, r, werr)
		return
	}

	startSSE(w, flusher)
	keep := startSSEKeepalive(w, flusher)
	defer keep.stop()
	w, flusher = keep, keep

	ctx, release := h.holdSession(r.Context())
	defer release()
	ctx, leave := h.drain.HoldStream(ctx)
	defer leave()
	held := ctx // what holds the session and the drain: its end is what the stream says
	ctx, cancel := context.WithCancel(ctx)
	var readers sync.WaitGroup
	// Nothing is left reading when the stream ends: every pod's reader is stopped and waited for, then each place is given back.
	defer func() {
		cancel()
		readers.Wait()
	}()
	slog.Info("workload logs sse connected", "namespace", namespace, "kind", kind, "name", name, "pods", len(chosen), "resumed", resumed)

	out := make(chan mergedItem, 256)
	pods := map[string]*mergedPod{} // by podID
	var keys []string
	var order []string
	active := 0
	attach := func(p k8s.WorkloadLogPod, rel func(), podTail int64, podSince time.Time) {
		i := len(order)
		order = append(order, p.Name)
		key := podID(p)
		keys = append(keys, key)
		if pods[key] == nil {
			pods[key] = &mergedPod{name: p.Name, run: -1, seen: newMergedSeen()}
		}
		st := pods[key]
		st.following, st.restarts = true, p.Restarts
		active++
		readers.Add(1)
		go func() {
			defer readers.Done()
			defer rel()
			h.readMergedPod(ctx, out, i, namespace, p.Name, p.Created, container, podTail, podSince, st.seen) // its last reader ended before this one starts
		}()
	}
	total := len(found)
	var looking []string // the pods that ended and are looked for again, by name
	sendPods := func() {
		list := make([]map[string]any, len(order))
		for i, n := range order {
			list[i] = map[string]any{"i": i, "name": n}
		}
		all := make([]string, 0, min(len(found), 200))
		for _, p := range found[:min(len(found), 200)] {
			all = append(all, p.Name)
		}
		data, _ := json.Marshal(map[string]any{"pods": list, "total": total, "all": all, "looking": looking})
		fmt.Fprintf(w, "event: pods\ndata: %s\n\n", data)
		flusher.Flush()
	}
	for i, p := range chosen {
		attach(p, releases[i], tail, since)
	}
	sendPods()

	// Sorted once: the first second's lines go in the order of their stamps.
	var batch []mergedItem
	batchBytes := 0
	lookStep := 0
	var unaudited time.Time // until when a pod whose row could not be stored is tried again
	sorted := false
	firstTimer := time.NewTimer(mergedFirstWindow)
	defer firstTimer.Stop()
	var rediscover *time.Timer
	var rediscoverC <-chan time.Time
	var lookAt time.Time
	lastLook := time.Now()
	// lookIn sets the next look, or brings one that is further away nearer
	lookIn := func(d time.Duration) {
		at := time.Now().Add(d)
		if rediscoverC != nil {
			if !at.Before(lookAt) {
				return
			}
			rediscover.Stop()
		}
		lookAt, rediscover = at, time.NewTimer(d)
		rediscoverC = rediscover.C
	}
	// a session that ended or a server being replaced is said, and the row of its end written, as a pod's log does
	sayEnded := func() {
		if sayStreamEnded(held, w, flusher) {
			h.auditSessionEnd(held, r, strings.ToLower(kind), name, namespace, "pod-logs")
		}
	}
	defer func() {
		if rediscover != nil {
			rediscover.Stop()
		}
	}()
	unwritten := 0
	write := func(it mergedItem) bool {
		var frame string
		if state := it.end + it.notice; state != "" {
			data, _ := json.Marshal(map[string]any{"i": it.pod, "state": state, "reason": it.reason})
			frame = "event: pod\ndata: " + string(data) + "\n\n"
		} else {
			stamp, text := "-", it.line
			if s, rest, ok := strings.Cut(it.line, " "); ok {
				if _, err := time.Parse(time.RFC3339Nano, s); err == nil {
					stamp, text = s, rest
				}
			}
			frame = fmt.Sprintf("data: %d %d %s %s\n\n", it.pod, it.num, stamp, escapeSSE(text))
			if stamp != "-" {
				frame = fmt.Sprintf("id: %s#%d\n", stamp, max(it.num, 1)) + frame
			}
		}
		if _, err := io.WriteString(w, frame); err != nil {
			slog.Info("workload logs sse write error (client disconnect)", "err", err)
			return false
		}
		unwritten++
		if unwritten >= 100 || len(out) == 0 {
			flusher.Flush()
			unwritten = 0
		}
		return true
	}
	flushBatch := func() bool {
		sorted = true
		slices.SortStableFunc(batch, mergedOrder)
		for _, it := range batch {
			if !write(it) {
				return false
			}
		}
		batch, batchBytes = nil, 0
		return true
	}
	looked := make(chan mergedLook, 1)
	var lookEnds map[string]int // while a look is made: how often each pod had ended when it began
	for active > 0 || rediscoverC != nil || lookEnds != nil {
		due := rediscoverC
		if lookEnds != nil {
			due = nil // one look at a time
		}
		select {
		case <-ctx.Done():
			sayEnded()
			return
		case <-firstTimer.C:
			if !flushBatch() {
				return
			}
		case it := <-out:
			if it.end != "" {
				active--
				p := pods[keys[it.pod]]
				// a container that has still not started is the same wait going on: its time and its pace stay
				if same := it.starting && p.starting; !same {
					p.until, p.judged = time.Now().Add(mergedLookWindow), podVerdict{}
					lookStep = 0
				}
				p.judged.ready, p.judged.waits = false, true // that run was tried; the pod is judged again when it changes
				p.following, p.gone, p.starting, p.run = false, false, it.starting, it.run
				p.ends++
				lookIn(max(mergedRediscoverAfter, mergedRediscoverMin-time.Since(lastLook)))
			}
			if !sorted {
				batch = append(batch, it)
				batchBytes += len(it.line)
				// the first second is held in memory: past this many lines or bytes it is put in order and sent as it is
				if (len(batch) >= maxMergedFirstBatch || batchBytes >= maxMergedFirstBatchBytes) && !flushBatch() {
					return
				}
			} else if !write(it) {
				return
			}
		case <-due:
			rediscover, rediscoverC = nil, nil
			lastLook = time.Now()
			// apart from this loop: the list and the pods may take seconds to answer, and the other pods' lines go on
			lookEnds = map[string]int{}
			ended := map[string]mergedPod{}
			for key, p := range pods {
				if !p.following {
					lookEnds[key], ended[key] = p.ends, *p
				}
			}
			readers.Add(1)
			go func() {
				defer readers.Done()
				looked <- h.lookAgain(ctx, namespace, kind, name, container, ended)
			}()
		case look := <-looked:
			now, err, ends := look.pods, look.err, lookEnds
			lookEnds = nil
			if ctx.Err() != nil {
				sayEnded()
				return
			}
			// What ends the wait: the earliest time one of the pods looked for is given up. Zero: none is looked for.
			var giveUp time.Time
			wait := func(until time.Time) bool {
				if !time.Now().Before(until) {
					return false
				}
				if giveUp.IsZero() || until.Before(giveUp) {
					giveUp = until
				}
				return true
			}
			joined, again, relisted := false, false, false
			waiting := looking
			if err != nil {
				// the pods stay as they are when they could not be read, and are looked for again: nothing is told as gone
				for _, p := range pods {
					if !p.following {
						wait(p.until)
					}
				}
			} else {
				total, waiting = len(now), nil
				listed := map[string]bool{}
				for _, p := range now {
					listed[podID(p)] = true
				}
				// the pods to choose from are those there are now, so a rollout's new pods are among them
				sameName := func(a, b k8s.WorkloadLogPod) bool { return a.Name == b.Name }
				relisted, found = !slices.EqualFunc(found, now, sameName), now
				// the person's choice of pods is by name: one that came back is theirs, another pod is not
				if len(asked) > 0 {
					now = slices.DeleteFunc(slices.Clone(now), func(p k8s.WorkloadLogPod) bool { return !slices.Contains(asked, p.Name) })
				}
				// What the look found of a pod whose reader ended meanwhile is of before that end: the next look, which that end
				// asked for, says more.
				for key := range look.verdicts {
					if st := pods[key]; st == nil || st.following || st.ends != ends[key] {
						delete(look.verdicts, key)
					}
				}
				// A pod looked for keeps its place: one not followed yet would otherwise take it, and the run after a crash
				// would have none. One being deleted does not: the pod that replaces it takes it. One whose reader ended
				// while the look was made is not judged yet, and keeps its place until the next look judges it.
				kept := 0
				for _, p := range now {
					st := pods[podID(p)]
					v, judged := look.verdicts[podID(p)]
					if !judged {
						if st != nil && !st.following && st.ends != ends[podID(p)] {
							kept++
						}
						continue
					}
					if v.rv != "" {
						st.judged = v
					}
					if st.run < 0 && !st.starting {
						st.run = v.run
					}
					stillLooked := (v.waits || v.leaving) && !v.ready && wait(st.until)
					if v.ready || (stillLooked && !v.leaving) {
						kept++
					}
					if stillLooked && !v.leaving {
						waiting = append(waiting, p.Name)
					}
				}
				// A name is read by one reader: while the reader of a pod that was replaced has not ended, it may have opened
				// the new pod's log, which has the same name. Its end is told by one read of the pod, and brings a look.
				read := map[string]bool{}
				for key, p := range pods {
					if p.following {
						read[p.name] = true
					}
					// it went away: the pod that replaces it may not be listed yet, so one look more
					if !p.following && !listed[key] && !p.gone {
						p.gone, again = true, true
					}
				}
				for _, p := range now {
					key := podID(p)
					st := pods[key]
					if read[p.Name] || (st != nil && !look.verdicts[key].ready) {
						continue
					}
					if st != nil {
						kept--
					}
					if active+kept >= maxMergedLogPods {
						if st != nil && wait(st.until) { // it runs again and has no place now: looked for until it has one
							waiting = append(waiting, p.Name)
						}
						continue
					}
					// A pod made since this stream began, or one whose container ran again, is read from its first line; one
					// that was there before from its tail.
					podTail, podSince := tail, since
					if p.Created >= started.Unix()-1 || st != nil {
						podTail, podSince = 0, time.Time{}
					}
					rel, rf := h.streamCaps.Try(account, streamcap.FollowedLog)
					if rf != streamcap.Taken {
						i := len(order)
						order = append(order, p.Name)
						keys = append(keys, key)
						if st == nil {
							st = &mergedPod{name: p.Name, seen: newMergedSeen()}
							pods[key] = st
						}
						st.run, st.restarts, st.until = -1, p.Restarts, time.Time{}
						sendPods()
						_ = write(mergedItem{pod: i, end: "limit", reason: "no place for one more followed log"})
						continue
					}
					added, _ := json.Marshal(map[string]any{"container": container, "follow": true, "pods": []string{p.Name}})
					if werr := h.recordAuditWithPayload(r, "k8s.pod.logs.read", strings.ToLower(kind), name, namespace, nil, nil, added); werr != nil {
						// not read without its row; the store may take it at the next look
						rel()
						if unaudited.IsZero() {
							unaudited = time.Now().Add(mergedLookWindow)
						}
						if st != nil {
							st.judged = podVerdict{}
						}
						if wait(unaudited) {
							waiting = append(waiting, p.Name)
						}
						continue
					}
					unaudited = time.Time{}
					attach(p, rel, podTail, podSince)
					joined = true
				}
			}
			slices.Sort(waiting)
			if changed := !slices.Equal(waiting, looking); joined || changed || relisted {
				looking = waiting
				sendPods()
			}
			if joined || again {
				lookStep = 0
			}
			if again || !giveUp.IsZero() {
				// A pod that ended waits to start again, or is being replaced: look again, further apart each time (4 s, 8 s
				// ... a minute) for a few minutes, which is as long as a crash loop's backoff grows, the last time as it is
				// given up. The look reads the pod rows the informers keep for everyone, and a pod only when it changed.
				lookStep++
				next := min(mergedRediscoverAfter<<lookStep, mergedLookMax)
				if !giveUp.IsZero() {
					next = min(next, time.Until(giveUp)+10*time.Millisecond)
				}
				lookIn(max(next, 0))
			}
		}
	}
	if ctx.Err() != nil {
		sayEnded()
		return
	}
	if !sorted && !flushBatch() {
		return
	}
	fmt.Fprint(w, "event: finish\ndata: {\"reason\":\"no pod is followed any more\"}\n\n")
	flusher.Flush()
	slog.Info("workload logs sse ended", "namespace", namespace, "kind", kind, "name", name)
}

func startSSE(w http.ResponseWriter, flusher http.Flusher) {
	w.Header().Set("Content-Type", eventStreamType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
}

// podID tells one pod from another that has its name: the name and when it was made.
func podID(p k8s.WorkloadLogPod) string {
	return fmt.Sprintf("%s@%d", p.Name, p.Created)
}

// mergedOrder puts the lines of the first second in the order of their stamps, a line with none first and keeping its
// place among such lines, and the end of a pod after the lines it wrote.
func mergedOrder(a, b mergedItem) int {
	if (a.end != "") != (b.end != "") {
		if a.end != "" {
			return 1
		}
		return -1
	}
	if a.end != "" {
		return 0
	}
	return stampOf(a).Compare(stampOf(b))
}

// stampOf is a line's time; a line with none sorts first and keeps its place among such lines.
func stampOf(it mergedItem) time.Time {
	s, _, _ := strings.Cut(it.line, " ")
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}
	}
	return t
}

// mergedSeen remembers which lines of a pod were sent in the last two seconds of its log, so that a stream opened again (the
// node cut the first, with the program running) does not send a line twice: the kubelet reads again from the second before
// that of the newest line sent, which repeats those lines and nothing before them. The second before too, as a line of
// stderr may be written a little after one of stdout with a later stamp. Only hashes of those lines are kept, so what it
// holds is a few numbers a second, not the lines.
type mergedSeen struct {
	counts map[int64]map[uint64]int // by the second of the stamp: the newest and the one before
	skip   map[uint64]int
	last   time.Time // the newest stamp sent
}

func newMergedSeen() *mergedSeen { return &mergedSeen{counts: map[int64]map[uint64]int{}} }

// from is where the log is read again from.
func (s *mergedSeen) from() time.Time { return s.last.Truncate(time.Second).Add(-time.Second) }

// replay starts a run that reads again from there: each line is skipped as often as it was sent.
func (s *mergedSeen) replay() {
	s.skip = map[uint64]int{}
	for _, lines := range s.counts {
		for h, n := range lines {
			s.skip[h] += n
		}
	}
}

func lineHash(line string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(line))
	return h.Sum64()
}

// take says whether a line is new, and remembers it if a read again would repeat it.
func (s *mergedSeen) take(line string) bool {
	h := lineHash(line)
	if s.skip[h] > 0 {
		s.skip[h]--
		return false
	}
	stamp, _, ok := strings.Cut(line, " ")
	if !ok {
		return true
	}
	t, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil {
		return true
	}
	if t.After(s.last) {
		s.last = t
		maps.DeleteFunc(s.counts, func(sec int64, _ map[uint64]int) bool { return sec < s.from().Unix() })
	}
	if !t.Before(s.from()) {
		sec := t.Unix()
		if s.counts[sec] == nil {
			s.counts[sec] = map[uint64]int{}
		}
		s.counts[sec][h]++
	}
	return true
}

// mergedRereadAfter is how long a pod whose stream the node cut, with its program running, waits to be read again; it
// waits longer (up to mergedRereadMax) while the person may not read the pod, so one who may read logs but not pods costs
// a look a minute, and while the log cannot be opened again, for as long as mergedLookWindow.
const (
	mergedRereadAfter = 3 * time.Second
	mergedRereadMax   = time.Minute
)

// readMergedPod reads one pod's log into out until its program is over, it fails or ctx ends, and says which. A stream
// that ends, or breaks while the program may run, is the program's end only if one read of the pod says so: otherwise the
// log is read again from the second of the last line it sent (or, when none was sent, as the person first asked: the
// period and the lines), as the browser opens a pod's own stream again.
func (h *Handler) readMergedPod(ctx context.Context, out chan<- mergedItem, i int, namespace, pod string, born int64, container string, tail int64, since time.Time, seen *mergedSeen) {
	tail0, since0 := tail, since
	wait := mergedRereadAfter
	var brokenSince time.Time
	send := func(it mergedItem) bool {
		select {
		case out <- it:
			return true
		case <-ctx.Done():
			return false
		}
	}
	for round := 0; ; round++ {
		if round > 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
		// a pod read again: in this reader, or by one before it whose run ended
		if round > 0 || !seen.last.IsZero() {
			if seen.last.IsZero() {
				tail, since = tail0, since0
			} else {
				tail, since = 0, seen.from()
			}
			seen.replay()
		}
		lastTry := !brokenSince.IsZero() && time.Since(brokenSince) > mergedLookWindow
		// what stops the log from opening again is said once, and that it opened
		opened := func() bool { return true }
		if !brokenSince.IsZero() {
			opened = func() bool { return send(mergedItem{pod: i, notice: openLog}) }
		}
		switch end, why := h.readMergedRun(ctx, send, i, namespace, pod, born, container, tail, since, seen, round > 0 || !seen.last.IsZero(), lastTry, opened); end {
		case "broken":
			if brokenSince.IsZero() {
				brokenSince = time.Now()
				send(mergedItem{pod: i, notice: retryLog, reason: why})
			}
			wait = min(wait*2, mergedRereadMax)
		case "ended":
			brokenSince = time.Time{}
			state, run := h.podLogState(ctx, namespace, pod, container, born)
			switch state {
			case podOver:
				send(mergedItem{pod: i, end: "ended", run: run})
				return
			case podUnread:
				wait = min(wait*2, mergedRereadMax)
			default:
				wait = mergedRereadAfter
			}
		default:
			return
		}
	}
}

// mergedStartWait is the first wait for a container that has not started, twice as long each time up to 10 s; a variable
// so a test can shorten it.
var mergedStartWait = time.Second

// passes is whether a log that could not be opened may open a little later: the API server or the node did not answer,
// rather than answered that it will not.
func passes(err error) bool {
	var st apierrors.APIStatus
	if !errors.As(err, &st) {
		return true
	}
	code := st.Status().Code
	return code >= http.StatusInternalServerError || code == http.StatusTooManyRequests
}

// readMergedRun is one stream of a pod's log: "ended" when it closed, "failed" when it could not be read (said with send),
// "broken" and why when it could not be opened for a reason that passes and lastTry is off (nothing said), "stop" when ctx
// ended. opened is called once the stream is open. reopened: the pod's log was opened before, so that of its name may now be
// another pod's, which a reader of its own reads.
func (h *Handler) readMergedRun(ctx context.Context, send func(mergedItem) bool, i int, namespace, pod string, born int64, container string, tail int64, since time.Time, seen *mergedSeen, reopened, lastTry bool, opened func() bool) (string, string) {
	var stream io.ReadCloser
	var err error
	backoff := mergedStartWait
	waited := false
	for attempt := 0; ; attempt++ {
		stream, err = h.svc.StreamPodLogs(ctx, namespace, pod, container, tail, since)
		if err == nil {
			break
		}
		msg := err.Error()
		// as long as a pod's log waits as a pod's own stream does: a new pod can take a while to start its container
		starting := containsLower(msg, "waiting to start") || containsLower(msg, "podinitializing") || containsLower(msg, "containercreating") || containsLower(msg, "is waiting")
		if starting && attempt == 0 && reopened && h.podReplaced(ctx, namespace, pod, born) {
			send(mergedItem{pod: i, end: "ended", run: -1})
			return "stop", ""
		}
		if attempt >= 6 || !starting {
			if ctx.Err() == nil {
				if !lastTry && passes(err) {
					return "broken", response.Public(err)
				}
				send(mergedItem{pod: i, end: "failed", reason: response.Public(err), starting: starting, run: -1})
				return "failed", ""
			}
			return "stop", ""
		}
		select {
		case <-ctx.Done():
			return "stop", ""
		case <-time.After(backoff):
			waited = true
			backoff = min(backoff*2, 10*time.Second)
		}
	}
	defer stream.Close()
	// asked once the log is open: asked before, a pod replaced in between would be missed
	if (reopened || waited) && h.podReplaced(ctx, namespace, pod, born) {
		send(mergedItem{pod: i, end: "ended", run: -1})
		return "stop", ""
	}
	if !opened() {
		return "stop", ""
	}
	scanner := bufio.NewScanner(stream)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var ids logLineIDs
	for scanner.Scan() {
		line := scanner.Text()
		id, numbered := ids.next(line)
		n := 0
		if numbered {
			n = id.n
		}
		if !seen.take(line) {
			continue // read again by a stream opened after the node cut the first
		}
		if !send(mergedItem{pod: i, line: line, num: n}) {
			return "stop", ""
		}
	}
	if ctx.Err() != nil {
		return "stop", ""
	}
	// A line over 1 MiB is the one read error that is the log's own: it stops there. Any other (a connection broken by the
	// API server going away, a reset) tells nothing of the program, and goes the way of a clean end: the pod is asked.
	if serr := scanner.Err(); errors.Is(serr, bufio.ErrTooLong) {
		_, run := h.podLogState(ctx, namespace, pod, container, born)
		send(mergedItem{pod: i, end: "failed", reason: "a line is longer than 1 MiB; the log of this pod stops there", run: run})
		return "failed", ""
	}
	return "ended", ""
}
