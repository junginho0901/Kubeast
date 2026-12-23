package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
	authzv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/rand"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/recording"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// How long the debug container has to start, and how often it is checked (only while it is waited for).
var (
	podDebugStartSec      = 90
	podDebugPollInterval  = time.Second
	podDebugTimeoutCloses = "debug_timeout"
	shellEndReason        = "shell_ended"
)

const (
	// debugContainerPrefix names the containers this handler adds. Kubernetes cannot remove an ephemeral container, so
	// they pile up in a pod until it is replaced: past debugContainerMax no more are added.
	debugContainerPrefix = "kubeast-debug-"
	debugContainerMax    = 10
	// debugDefaultUser runs the container when its target names no user of its own (the conventional "nobody" of
	// distroless images).
	debugDefaultUser int64 = 65532
	// shellRefused is the status for an admission policy that refused the container: nothing was added.
	shellRefused = "refused"
)

// debugRunAsUser is the user the debug container runs as: the number the target container is written to run as when
// it is not 0, else the pod's when it is not 0, else debugDefaultUser. It never runs as root. It is the target's own
// number on purpose, so it can read what that program reads (its environment and files, Secrets included) and can stop it.
func debugRunAsUser(pod *corev1.Pod, target *corev1.Container) int64 {
	if target != nil && target.SecurityContext != nil && target.SecurityContext.RunAsUser != nil && *target.SecurityContext.RunAsUser != 0 {
		return *target.SecurityContext.RunAsUser
	}
	if pod != nil && pod.Spec.SecurityContext != nil && pod.Spec.SecurityContext.RunAsUser != nil && *pod.Spec.SecurityContext.RunAsUser != 0 {
		return *pod.Spec.SecurityContext.RunAsUser
	}
	return debugDefaultUser
}

// debugContainerFor is the ephemeral container added to a pod: a shell with input and a terminal, sharing the target's
// process space where the runtime allows it, with the restricted pod security profile and no privilege or choice of
// either. It has no host access of its own; a pod that runs with hostNetwork or hostPID gives it those too, as it gives
// an exec. The caller picks the image from the allow list; nothing else of it comes from the request.
func debugContainerFor(name, image string, pod *corev1.Pod, target *corev1.Container) corev1.EphemeralContainer {
	user := debugRunAsUser(pod, target)
	return corev1.EphemeralContainer{
		EphemeralContainerCommon: corev1.EphemeralContainerCommon{
			Name:            name,
			Image:           image,
			ImagePullPolicy: corev1.PullIfNotPresent,
			Command:         []string{"/bin/sh"},
			Stdin:           true,
			TTY:             true,
			SecurityContext: &corev1.SecurityContext{
				AllowPrivilegeEscalation: boolPtr(false),
				Capabilities:             &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
				SeccompProfile:           &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
				RunAsNonRoot:             boolPtr(true),
				RunAsUser:                &user,
			},
		},
		TargetContainerName: target.Name,
	}
}

// debugContainerCount is how many containers of this handler's naming the pod already has.
func debugContainerCount(pod *corev1.Pod) int {
	n := 0
	for _, c := range pod.Spec.EphemeralContainers {
		if strings.HasPrefix(c.Name, debugContainerPrefix) {
			n++
		}
	}
	return n
}

// planDebug says whether a container may be added to the pod for target, with the status frame to answer when not.
func planDebug(pod *corev1.Pod, target string) (*corev1.Container, *shellStatus) {
	if pod.Status.Phase == corev1.PodSucceeded || pod.Status.Phase == corev1.PodFailed {
		reason := pod.Status.Reason
		if reason == "" {
			reason = string(pod.Status.Phase)
		}
		return nil, &shellStatus{Status: shellExited, Reason: reason, Message: "the pod has ended: a container cannot be added to it"}
	}
	if pod.DeletionTimestamp != nil {
		return nil, &shellStatus{Status: shellFailed, Message: "the pod is being deleted: a container cannot be added to it"}
	}
	var spec *corev1.Container
	for i := range pod.Spec.Containers {
		if pod.Spec.Containers[i].Name == target {
			spec = &pod.Spec.Containers[i]
			break
		}
	}
	if spec == nil {
		return nil, &shellStatus{Status: shellFailed, Message: fmt.Sprintf("container %q is not a container of this pod", target)}
	}
	if n := debugContainerCount(pod); n >= debugContainerMax {
		return nil, &shellStatus{Status: shellFailed, Message: fmt.Sprintf("this pod already has %d debug containers, the most Kubeast adds: Kubernetes cannot remove them, so replace the pod", n)}
	}
	return spec, nil
}

// ephemeralStartState reads off the pod whether the debug container is up, ended or still coming, with the reason.
func ephemeralStartState(pod *corev1.Pod, name string) (state int, reason, message string) {
	for _, cs := range pod.Status.EphemeralContainerStatuses {
		if cs.Name != name {
			continue
		}
		switch {
		case cs.State.Running != nil:
			return podStartRunning, "", ""
		case cs.State.Terminated != nil:
			return podStartEnded, cs.State.Terminated.Reason, cs.State.Terminated.Message
		case cs.State.Waiting != nil:
			return podStartPending, cs.State.Waiting.Reason, cs.State.Waiting.Message
		}
	}
	return podStartPending, "", ""
}

// debugRefusedByPolicy says whether a refused patch is an admission policy's refusal (Pod Security, a webhook) and not
// the person's missing right to patch pods/ephemeralcontainers, which is told in the cluster's words as it is.
func debugRefusedByPolicy(err error) bool {
	return apierrors.IsForbidden(err) && !strings.Contains(err.Error(), "cannot patch resource")
}

// PodDebugWS handles WebSocket /api/v1/namespaces/{namespace}/pods/{name}/debug/ws: a debug container added to a pod,
// with a terminal into it. Off (chart podDebug.enabled) the route is not there: 404 before anything is read. The pod
// is changed only after the socket is upgraded, which is where a wrong Origin is refused.
func (h *Handler) PodDebugWS(w http.ResponseWriter, r *http.Request) {
	if !h.cfg.PodDebugEnabled {
		http.NotFound(w, r)
		return
	}
	if err := h.requirePermissionForCluster(r, "resource.pod.debug"); err != nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if h.refuseTerminalWhileLeaving(w) {
		return
	}

	namespace := chi.URLParam(r, "namespace")
	podName := chi.URLParam(r, "name")
	target := r.URL.Query().Get("target")
	if target == "" {
		response.Error(w, http.StatusBadRequest, "target is required")
		return
	}
	image, imageErr := nodeShellImage(h.cfg.PodDebugImages, r.URL.Query().Get("image"))
	if imageErr != nil {
		imageErr = errors.New(strings.NewReplacer("NODE_SHELL_IMAGES", "POD_DEBUG_IMAGES", "node shell", "debug container").Replace(imageErr.Error()))
	}

	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	payload := map[string]interface{}{"target": target, "image": image}
	releasePlace, ok := h.takeTerminal(w, r, &execUpgrader, func(err error) {
		_ = h.recordAuditWithPayload(r, "k8s.pod.debug", "pod", podName, namespace, err, nil, audit.MustJSON(payload))
	})
	if !ok {
		return
	}
	defer releasePlace()
	var rec *recording.Session
	if imageErr == nil { // a rejected image never opens a shell: nothing to record
		if rec, ok = h.startRecording(w, r, "pod-debug", namespace, podName, "", "k8s.pod.debug", "pod", payload); !ok {
			return
		}
	}
	fail := func(err error) {
		h.recorder.Abort(rec)
		_ = h.recordAuditWithPayload(r, "k8s.pod.debug", "pod", podName, namespace, err, nil, audit.MustJSON(payload))
	}

	conn, err := execUpgrader.Upgrade(w, r, nil)
	if err != nil {
		slog.Error("pod debug ws upgrade failed", "err", err)
		fail(fmt.Errorf("websocket upgrade: %w", err))
		return // nothing of the pod was touched
	}
	defer conn.Close()
	conn.SetReadLimit(terminalFrameMaxBytes)

	if imageErr != nil {
		fail(imageErr)
		writeShellStatus(conn, shellStatus{Status: shellImageRejected, Message: imageErr.Error()})
		return
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	ctx, release := h.holdTerminal(ctx)
	ctx, leave := h.drain.HoldTerminal(ctx)
	defer leave()
	defer release()
	in := readFrames(ctx, conn)

	cs, err := h.svc.ClientsetFor(ctx)
	if err != nil {
		fail(fmt.Errorf("cluster client: %w", err))
		writeShellStatus(conn, shellStatus{Status: shellFailed, Message: "cluster client: " + response.Public(err)})
		return
	}
	cfg, err := h.svc.UserRESTConfigFor(ctx)
	if err != nil {
		fail(fmt.Errorf("cluster config: %w", err))
		writeShellStatus(conn, shellStatus{Status: shellFailed, Message: "cluster config: " + response.Public(err)})
		return
	}

	pod, err := cs.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
	if err != nil {
		fail(fmt.Errorf("read pod: %w", err))
		writeShellStatus(conn, shellStatus{Status: shellFailed, Message: response.Public(err)})
		return
	}
	targetSpec, refusal := planDebug(pod, target)
	if refusal != nil {
		fail(errors.New(refusal.Message))
		writeShellStatus(conn, *refusal)
		return
	}

	// The shell is opened by an attach, which needs its own right: a person who may add the container and not attach
	// would leave a container nobody can use or end, so the right is asked first, as the person, and nothing is
	// changed without it.
	if ok, why := mayAttach(ctx, cs, namespace, podName); !ok {
		fail(errors.New(why))
		writeShellStatus(conn, shellStatus{Status: shellFailed, Message: why})
		return
	}

	name := debugContainerPrefix + rand.String(5)
	patch, _ := json.Marshal(map[string]interface{}{"spec": map[string]interface{}{
		"ephemeralContainers": []corev1.EphemeralContainer{debugContainerFor(name, image, pod, targetSpec)},
	}})
	payload["container"] = name
	// The row comes before the pod is changed: a server that dies after the patch still leaves the attempt, and one
	// whose store cannot take the row changes nothing.
	attempt := map[string]interface{}{"container": name, "target": target, "image": image, "stage": "add"}
	if rec != nil {
		attempt["recording_id"] = rec.ID
	}
	if werr := h.recordAuditWithPayload(r, "k8s.pod.debug", "pod", podName, namespace, nil, nil, audit.MustJSON(attempt)); werr != nil {
		h.recorder.Abort(rec)
		slog.WarnContext(r.Context(), "audit: refusing unrecorded action", "method", r.Method, "path", r.URL.Path, "error", werr)
		writeShellStatus(conn, shellStatus{Status: shellAuditUnavailable})
		return
	}
	// As the signed-in user: the cluster's own rights decide, and its admission policies (Pod Security) answer.
	if _, err := cs.CoreV1().Pods(namespace).Patch(ctx, podName, types.StrategicMergePatchType, patch, metav1.PatchOptions{}, "ephemeralcontainers"); err != nil {
		fail(fmt.Errorf("add debug container: %w", err))
		status := shellStatus{Status: shellFailed, Message: response.Public(err)}
		if debugRefusedByPolicy(err) {
			status.Status = shellRefused
		}
		writeShellStatus(conn, status)
		return
	}

	// The container is in the pod now and cannot be removed. A window that leaves before its shell opens would leave
	// that shell waiting for input until the pod is replaced: endLater ends it once it is up.
	endLater := func() { h.endLateDebugShell(ctx, cs, cfg, namespace, podName, name) }

	// Waited for with one read of this pod a second, only while it is waited for.
	writeShellStatus(conn, shellStatus{Status: shellWaiting})
	timeout := time.After(time.Duration(podDebugStartSec) * time.Second)
	ticker := time.NewTicker(podDebugPollInterval)
	defer ticker.Stop()
	var lastReason, lastMessage string
	for running := false; !running; {
		select {
		case <-ctx.Done():
			endLater()
			fail(context.Cause(ctx))
			if notice, closeCode, reason, ended := serverEnded(ctx, r.URL.Query().Get("lang")); ended {
				_ = conn.WriteMessage(websocket.TextMessage, []byte(notice))
				_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(closeCode, reason), time.Now().Add(time.Second))
			}
			return
		case _, open := <-in:
			if !open { // the window closed while the container was coming up: it stays in the pod
				endLater()
				fail(errors.New("closed before the debug container started"))
				return
			}
		case <-timeout:
			endLater()
			err := fmt.Errorf("debug container did not start within %d s", podDebugStartSec)
			if lastReason != "" {
				err = fmt.Errorf("%w: %s %s", err, lastReason, lastMessage)
			}
			fail(err)
			writeShellStatus(conn, shellStatus{Status: shellTimeout, Reason: lastReason, Message: lastMessage, Seconds: podDebugStartSec})
			return
		case <-ticker.C:
			p, err := cs.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
			if err != nil {
				continue
			}
			switch state, reason, message := ephemeralStartState(p, name); state {
			case podStartRunning:
				running = true
			case podStartEnded:
				fail(fmt.Errorf("debug container ended before the shell opened: %s %s", reason, message))
				writeShellStatus(conn, shellStatus{Status: shellExited, Reason: reason, Message: message})
				return
			default:
				if reason != lastReason || message != lastMessage {
					lastReason, lastMessage = reason, message
					if reason != "" {
						writeShellStatus(conn, shellStatus{Status: shellWaiting, Reason: reason, Message: message})
					}
				}
			}
		}
	}

	payload["stage"] = "open"
	if werr := h.recordAuditWithPayload(r, "k8s.pod.debug", "pod", podName, namespace, nil, nil, audit.MustJSON(payload)); werr != nil {
		endLater()
		h.recorder.Abort(rec)
		slog.WarnContext(r.Context(), "audit: refusing unrecorded action", "method", r.Method, "path", r.URL.Path, "error", werr)
		writeShellStatus(conn, shellStatus{Status: shellAuditUnavailable, Reason: "added"})
		return
	}
	// Deferred after the hold, so the recording closes before the hold is let go.
	defer rec.Close()
	writeShellStatus(conn, shellStatus{Status: shellStarting})

	if sec := h.cfg.PodDebugTimeoutSec; sec > 0 {
		// A time limit closes the socket, and the bridge then ends the shell as for a browser that went away.
		limit := time.AfterFunc(time.Duration(sec)*time.Second, func() {
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, podDebugTimeoutCloses), time.Now().Add(time.Second))
			_ = conn.Close()
		})
		defer limit.Stop()
	}

	slog.Info("pod debug attached", "pod", podName, "namespace", namespace, "container", name)
	// A shell this handler started in a container of its own: it may be told to draw its prompt and to end.
	var shellEnded atomic.Bool
	opts := shellOptions{firstEnter: true, hangup: true, stdin: true, tty: true, ended: &shellEnded}
	if err := streamShell(ctx, conn, in, cfg, attachURLFor(cs, namespace, podName, name, true, true), rec, r.URL.Query().Get("lang"), opts); err != nil {
		slog.Error("failed to attach to the debug container", "err", execError(err))
		if ctx.Err() == nil {
			_ = h.recordAuditWithPayload(r, "k8s.pod.debug", "pod", podName, namespace, execError(err), nil, audit.MustJSON(payload))
		}
		_ = conn.WriteMessage(websocket.TextMessage, []byte("failed to connect to K8s API: "+response.Public(err)+"\r\n"))
		return
	}
	if shellEnded.Load() {
		// the shell ended by itself (exit): the window says so, not that the connection was lost
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, shellEndReason), time.Now().Add(time.Second))
	}
	h.auditSessionEnd(ctx, r, "pod", podName, namespace, "pod-debug")
	slog.Info("pod debug ended", "pod", podName, "namespace", namespace)
}

// endLateDebugShell ends the shell of a debug container whose window left before it opened: the container starts later
// (an image still being pulled) with /bin/sh waiting for input, and nobody would end it. It waits, on its own, as long
// as the window would have, then types the hang-up keys into it as a closed window does. It runs as the person, from
// the values of ctx, and is lost with the server if that restarts first.
func (h *Handler) endLateDebugShell(ctx context.Context, cs kubernetes.Interface, cfg *rest.Config, namespace, podName, name string) {
	base := context.WithoutCancel(ctx)
	pause, grace, interval, wait := shellHangupPause, shellHangupGrace, podDebugPollInterval, time.Duration(podDebugStartSec)*time.Second
	go func() {
		ctx, cancel := context.WithTimeout(base, wait+30*time.Second)
		defer cancel()
		deadline := time.Now().Add(wait)
		for {
			p, err := cs.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
			if err == nil {
				switch state, _, _ := ephemeralStartState(p, name); state {
				case podStartRunning:
					goto up
				case podStartEnded:
					return
				}
			}
			if time.Now().After(deadline) {
				slog.Warn("debug container did not start: its shell is not ended", "pod", podName, "container", name)
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(interval):
			}
		}
	up:
		exec, err := newShellExecutor(cfg, attachURLFor(cs, namespace, podName, name, true, true))
		if err != nil {
			return
		}
		stdinR, stdinW := io.Pipe()
		go func() {
			hangUp(stdinW, pause)
			time.Sleep(grace)
			_ = stdinW.Close()
		}()
		sctx, scancel := context.WithTimeout(ctx, 10*time.Second)
		defer scancel()
		_ = exec.StreamWithContext(sctx, remotecommand.StreamOptions{Stdin: stdinR, Stdout: io.Discard, Stderr: io.Discard, Tty: true})
		_ = stdinR.Close()
	}()
}

// mayAttach asks the cluster, as the person, whether they may create pods/attach on the pod, with the words to say when
// not. A check that cannot be made counts as no: nothing is changed on a guess.
func mayAttach(ctx context.Context, cs kubernetes.Interface, namespace, podName string) (bool, string) {
	review, err := cs.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authzv1.SelfSubjectAccessReview{
		Spec: authzv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &authzv1.ResourceAttributes{
			Namespace: namespace, Verb: "create", Resource: "pods", Subresource: "attach", Name: podName,
		}},
	}, metav1.CreateOptions{})
	if err != nil {
		return false, "could not check whether you may attach to this pod, so nothing was added: " + response.Public(err)
	}
	if !review.Status.Allowed {
		why := review.Status.Reason
		if why == "" {
			why = "the cluster does not allow it"
		}
		return false, fmt.Sprintf("you may not create pods/attach in %q (the debug shell is opened through it), so nothing was added: %s", namespace, why)
	}
	return true, ""
}
