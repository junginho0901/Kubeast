package handler

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// attachStdinOnceText is what a container that closes its input when a terminal leaves is told. The screen says the
// same words before it opens the window (attach.stdinOnce); this is the server's own refusal.
const attachStdinOnceText = "This container closes its input when a terminal leaves, so attaching would end the program."

// attachRefusal is an attach the pod's state does not allow, with the status it is answered with.
type attachRefusal struct {
	status int
	text   string
}

// attachNoTerminalText is what a container that opened no input or no terminal is told. Its output is what Logs
// reads, from a file, without touching the program; an attach to it would only be a second, riskier way to read it.
const attachNoTerminalText = "Attach opens only a container that opened both input (stdin) and a terminal (tty). Read this container's output in Logs."

// planAttach reads off the pod whether one of its containers may be attached to. A container that closes its input
// when a terminal leaves (stdinOnce with stdin) is refused: the program would end the moment the window closes. One
// that opened no stdin or no tty is refused too (the design's rule): reading its output is Logs' job, which goes
// through the log file and cannot slow or stop the program, and a line-reading program with no tty never sees the
// Enter the window sends.
func planAttach(pod *corev1.Pod, container string) *attachRefusal {
	var spec *corev1.Container
	for i := range pod.Spec.Containers {
		if pod.Spec.Containers[i].Name == container {
			spec = &pod.Spec.Containers[i]
			break
		}
	}
	if spec == nil {
		return &attachRefusal{http.StatusNotFound, fmt.Sprintf("container %q is not a container of this pod", container)}
	}
	if spec.Stdin && spec.StdinOnce {
		return &attachRefusal{http.StatusConflict, attachStdinOnceText}
	}
	if !spec.Stdin || !spec.TTY {
		return &attachRefusal{http.StatusConflict, attachNoTerminalText}
	}
	running := false
	for _, cs := range pod.Status.ContainerStatuses {
		if cs.Name == container {
			running = cs.State.Running != nil
			break
		}
	}
	if pod.Status.Phase != corev1.PodRunning || !running {
		return &attachRefusal{http.StatusConflict, fmt.Sprintf("container %q is not running", container)}
	}
	return nil
}

// PodAttachWS handles WebSocket /api/v1/namespaces/{namespace}/pods/{name}/attach/ws: the terminal of the program a
// container runs, not a new shell. It goes the way an exec goes (permission, a server that is leaving, the audit, a
// terminal place, the recording, the upgrade) with the pod read in between, and it differs where the program was
// there first: the bridge types no Enter and no hang-up, and a browser that goes away only closes the stream, so the
// program goes on.
func (h *Handler) PodAttachWS(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.pod.exec"); err != nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if h.refuseTerminalWhileLeaving(w) {
		return
	}

	namespace := chi.URLParam(r, "namespace")
	podName := chi.URLParam(r, "name")
	container := r.URL.Query().Get("container")
	if container == "" {
		response.Error(w, http.StatusBadRequest, "container is required")
		return
	}

	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	payload := map[string]interface{}{"container": container}
	failedRow := func(err error) {
		_ = h.recordAuditWithPayload(r, "k8s.pod.attach", "pod", podName, namespace, err, nil, audit.MustJSON(payload))
	}
	releasePlace, ok := h.takeTerminal(w, r, &execUpgrader, failedRow)
	if !ok {
		return
	}
	defer releasePlace()

	// The pod is read as the signed-in user, before any session or row says a terminal opened.
	cs, err := h.svc.ClientsetFor(r.Context())
	if err != nil {
		failedRow(fmt.Errorf("cluster client: %w", err))
		h.handleError(w, err)
		return
	}
	pod, err := cs.CoreV1().Pods(namespace).Get(r.Context(), podName, metav1.GetOptions{})
	if err != nil {
		failedRow(fmt.Errorf("read pod: %w", err))
		h.handleError(w, err)
		return
	}
	if refusal := planAttach(pod, container); refusal != nil {
		failedRow(fmt.Errorf("%s", refusal.text))
		response.Error(w, refusal.status, refusal.text)
		return
	}

	rec, ok := h.startRecording(w, r, "attach", namespace, podName, container, "k8s.pod.attach", "pod", payload)
	if !ok {
		return
	}
	if werr := h.recordAuditWithPayload(r, "k8s.pod.attach", "pod", podName, namespace, nil,
		nil, audit.MustJSON(payload)); werr != nil {
		h.recorder.Abort(rec)
		h.refuseUnaudited(w, r, werr)
		return
	}
	defer rec.Close()

	conn, err := execUpgrader.Upgrade(w, r, nil)
	if err != nil {
		slog.Error("pod attach ws upgrade failed", "err", err)
		return
	}
	defer conn.Close()
	conn.SetReadLimit(terminalFrameMaxBytes)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	ctx, release := h.holdTerminal(ctx)
	ctx, leave := h.drain.HoldTerminal(ctx)
	defer endTerminal(rec, func() {
		leave()
		release()
	})

	failed := func(err error) {
		_ = h.recordAuditWithPayload(r, "k8s.pod.attach", "pod", podName, namespace, execError(err), nil, audit.MustJSON(payload))
	}
	cfg, err := h.svc.UserRESTConfigFor(ctx)
	if err != nil {
		failed(fmt.Errorf("cluster config: %w", err))
		_ = conn.WriteMessage(websocket.TextMessage, []byte("cluster config: "+response.Public(err)+"\r\n"))
		return
	}

	lang := r.URL.Query().Get("lang")
	slog.Info("pod attach opened", "pod", podName, "namespace", namespace, "container", container)
	// Written out here, not left to a default: the program was running before this terminal, so the bridge sends it
	// no Enter and no hang-up; the keys it passes are the person's own. The browser is never waited on (bounded).
	startID, startRestarts := containerIdentity(pod, container)
	var programEnded atomic.Bool
	var unsent atomic.Bool
	opts := shellOptions{firstEnter: false, hangup: false, stdin: true, tty: true, bounded: true, ended: &programEnded, unsent: &unsent}
	if err := streamShell(ctx, conn, readFrames(ctx, conn), cfg, attachURLFor(cs, namespace, podName, container, true, true), rec, lang, opts); err != nil {
		slog.Error("failed to attach to the pod", "err", execError(err))
		if ctx.Err() == nil {
			failed(err)
		}
		_ = conn.WriteMessage(websocket.TextMessage, []byte("failed to connect to K8s API: "+response.Public(err)+"\r\n"))
		return
	}
	if programEnded.Load() {
		// The stream ended without the browser's doing. What became of the program is said only as far as one read of
		// the pod shows: a restart of the kubelet or the runtime cuts the stream with the program still running.
		reason := h.attachEndReasonAfter(ctx, cs, namespace, podName, container, startID, startRestarts)
		if unsent.Load() {
			reason = outputCutReason // the output the window did not take is in Logs
		}
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, reason), time.Now().Add(time.Second))
	}
	h.auditSessionEnd(ctx, r, "pod", podName, namespace, "attach")
	slog.Info("pod attach ended", "pod", podName, "namespace", namespace)
}

// Close reasons of an attach whose stream ended on its own, and what each lets the window say.
const (
	programRunningReason = "program_running" // the same container is still running: only the connection ended
	programUnknownReason = "program_unknown" // the pod could not be read: nothing is said of the program
)

// containerIdentity is which run of the container the window attached to: its id and how many times it had restarted.
func containerIdentity(pod *corev1.Pod, name string) (id string, restarts int32) {
	for _, cs := range pod.Status.ContainerStatuses {
		if cs.Name == name {
			return cs.ContainerID, cs.RestartCount
		}
	}
	return "", 0
}

// attachEndReason says what became of the program when its stream ended, from one read of the pod: programEndReason
// when that run is over (it exited, or a new run replaced it), programRunningReason when it still runs, else
// programUnknownReason. A window never says the program ended on less.
func attachEndReason(pod *corev1.Pod, readErr error, name, id string, restarts int32) string {
	if readErr != nil || pod == nil {
		return programUnknownReason
	}
	for _, cs := range pod.Status.ContainerStatuses {
		if cs.Name != name {
			continue
		}
		switch {
		case cs.State.Terminated != nil || cs.RestartCount > restarts || (id != "" && cs.ContainerID != id && cs.ContainerID != ""):
			return programEndReason
		case cs.State.Running != nil:
			return programRunningReason
		}
		return programUnknownReason
	}
	return programUnknownReason
}

// How long, and how often, a stream that ended is checked against the pod: the kubelet shows a container that exited a
// second or so after it did, so one read right at the end finds a program that is over still "running".
var (
	attachEndWait = 5 * time.Second
	attachEndPoll = 500 * time.Millisecond
)

// attachEndReasonAfter reads the pod, again every attachEndPoll up to attachEndWait while it still shows the same run
// going, and says what became of the program (attachEndReason). Only a pod that keeps showing the run going for the
// whole wait is "running"; one that cannot be read, or shows nothing, is "not known".
func (h *Handler) attachEndReasonAfter(ctx context.Context, cs kubernetes.Interface, namespace, podName, container, id string, restarts int32) string {
	base := context.WithoutCancel(ctx)
	deadline := time.Now().Add(attachEndWait)
	for {
		readCtx, stop := context.WithTimeout(base, 3*time.Second)
		now, readErr := cs.CoreV1().Pods(namespace).Get(readCtx, podName, metav1.GetOptions{})
		stop()
		reason := attachEndReason(now, readErr, container, id, restarts)
		if reason == programEndReason || !time.Now().Add(attachEndPoll).Before(deadline) || ctx.Err() != nil {
			return reason
		}
		time.Sleep(attachEndPoll)
	}
}
