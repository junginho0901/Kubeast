package handler

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// GetAllPods handles GET /api/v1/pods/all.
func (h *Handler) GetAllPods(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	data, err := h.svc.GetAllPods(ctx)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// GetPodPage handles GET /api/v1/pods/page: one page of the Pods list
// (namespace, q, sort, dir, offset, limit up to 500, revision) or of a drawer's pods (config_map, secret, …).
func (h *Handler) GetPodPage(w http.ResponseWriter, r *http.Request) {
	q := k8s.PodPageQuery{
		Namespace: queryParam(r, "namespace", ""),
		Search:    queryParam(r, "q", ""),
		Sort:      queryParam(r, "sort", ""),
		Offset:    queryParamInt(r, "offset", 0),
		Limit:     queryParamInt(r, "limit", 50),
		Revision:  queryParam(r, "revision", ""),
	}
	if q.Sort != "" && !slices.Contains(k8s.PodSortKeys, q.Sort) {
		response.Error(w, http.StatusBadRequest, "sort must be one of "+strings.Join(k8s.PodSortKeys, ", "))
		return
	}
	if raw := queryParam(r, "namespaces", ""); raw != "" {
		if q.Namespace != "" {
			response.Error(w, http.StatusBadRequest, "namespace and namespaces cannot both be given")
			return
		}
		names, msg := podNamespaceList(raw)
		if msg != "" {
			response.Error(w, http.StatusBadRequest, msg)
			return
		}
		if len(names) == 1 {
			q.Namespace = names[0]
		} else {
			q.Namespaces = names
		}
	}
	if q.State = queryParam(r, "state", ""); q.State != "" && !slices.Contains(k8s.PodStateNames, q.State) {
		response.Error(w, http.StatusBadRequest, "state must be one of "+strings.Join(k8s.PodStateNames, ", "))
		return
	}
	if owner := queryParam(r, "owner", ""); owner != "" {
		kind, name, ok := strings.Cut(owner, "/")
		if !ok || kind == "" || name == "" {
			response.Error(w, http.StatusBadRequest, "owner must be <kind>/<name>")
			return
		}
		q.OwnerKind, q.OwnerName = kind, name
	}
	q.Tokens = queryParam(r, "match", "") == "tokens"
	q.Groups = queryParam(r, "groups", "") == "1"
	if q.GroupTop = queryParamInt(r, "group_top", 0); q.GroupTop < 0 || q.GroupTop > k8s.PodGroupTopMax {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("group_top must be 1 to %d", k8s.PodGroupTopMax))
		return
	}
	if v := queryParam(r, "label_selector", ""); v != "" {
		sel, err := labels.Parse(v)
		if err != nil {
			response.Error(w, http.StatusBadRequest, "label_selector: "+err.Error())
			return
		}
		q.LabelSelector, q.LabelSelectorText = sel, v
	}
	q.Phase = queryParam(r, "phase", "")
	q.ConfigMap, q.Secret = queryParam(r, "config_map", ""), queryParam(r, "secret", "")
	if (q.ConfigMap != "" || q.Secret != "") && q.Namespace == "" {
		response.Error(w, http.StatusBadRequest, "config_map and secret need the namespace they are in")
		return
	}
	q.RuntimeClass = queryParam(r, "runtime_class", "")
	q.PriorityClass = queryParam(r, "priority_class", "")
	for _, sa := range splitList(queryParam(r, "service_account", "")) {
		if ns, name, ok := strings.Cut(sa, "/"); !ok || ns == "" || name == "" {
			response.Error(w, http.StatusBadRequest, "service_account must be <namespace>/<name>[,…]")
			return
		}
		q.ServiceAccounts = append(q.ServiceAccounts, sa)
	}
	if q.Health = queryParam(r, "health", ""); q.Health != "" && !slices.Contains(k8s.PodHealthNames, q.Health) {
		response.Error(w, http.StatusBadRequest, "health must be one of "+strings.Join(k8s.PodHealthNames, ", "))
		return
	}
	switch dir := queryParam(r, "dir", "asc"); dir {
	case "asc":
	case "desc":
		q.Desc = true
	default:
		response.Error(w, http.StatusBadRequest, "dir must be asc or desc")
		return
	}
	if q.Offset < 0 || q.Limit < 1 || q.Limit > k8s.PodPageMaxLimit {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("offset must be 0 or more and limit 1 to %d", k8s.PodPageMaxLimit))
		return
	}
	q.Passive = queryParam(r, "passive", "") == "1"
	q.App, q.AppRefresh = queryParam(r, "app", ""), queryParam(r, "refresh", "") == "1"
	raw, err := h.svc.GetPodPageJSON(r.Context(), q)
	if q.Passive && writePassiveListFailure(w, err) || q.App != "" && writeAppFilterFailure(w, err) {
		return
	}
	h.writePodAnswer(w, r, raw, err)
}

// writePassiveListFailure answers the three failures of a passive page, each with a code a screen tells them by.
func writePassiveListFailure(w http.ResponseWriter, err error) bool {
	var tooMany *k8s.TooManyPodsError
	var tooManyObjects *k8s.TooManyWorkloadsError
	switch {
	case errors.As(err, &tooMany):
		body := map[string]any{"detail": tooMany.Error(), "code": "too_many_pods", "max": tooMany.Max}
		if tooMany.About > 0 {
			body["about"] = tooMany.About
		}
		response.JSON(w, http.StatusUnprocessableEntity, body)
	case errors.As(err, &tooManyObjects):
		body := map[string]any{"detail": tooManyObjects.Error(), "code": "too_many_objects", "max": tooManyObjects.Max}
		if tooManyObjects.About > 0 {
			body["about"] = tooManyObjects.About
		}
		response.JSON(w, http.StatusUnprocessableEntity, body)
	case errors.Is(err, k8s.ErrPassiveBusy):
		w.Header().Set("Retry-After", strconv.Itoa(int(k8s.PassiveBusyRetryAfter.Seconds())))
		response.JSON(w, http.StatusServiceUnavailable, map[string]string{"detail": k8s.ErrPassiveBusy.Error(), "code": "busy"})
	case errors.Is(err, k8s.ErrPodsSlow):
		response.JSON(w, http.StatusGatewayTimeout, map[string]string{"detail": k8s.ErrPodsSlow.Error(), "code": "slow"})
	case errors.Is(err, k8s.ErrWorkloadsSlow):
		response.JSON(w, http.StatusGatewayTimeout, map[string]string{"detail": k8s.ErrWorkloadsSlow.Error(), "code": "slow"})
	default:
		return false
	}
	return true
}

// podNamespaceList is ?namespaces=a,b as the page takes it: names of namespaces, no repeat, sorted so the same choice in
// another order is one answer, at most k8s.MaxPodNamespaces. A text that is not that is the message of a 400.
func podNamespaceList(raw string) ([]string, string) {
	seen := map[string]bool{}
	var names []string
	for _, n := range splitList(raw) {
		if msg := validation.IsDNS1123Label(n); len(msg) > 0 {
			return nil, fmt.Sprintf("namespaces: %q is not a namespace name", n)
		}
		if !seen[n] {
			seen[n] = true
			names = append(names, n)
		}
	}
	if len(names) == 0 {
		return nil, "namespaces needs at least one namespace"
	}
	if len(names) > k8s.MaxPodNamespaces {
		return nil, fmt.Sprintf("namespaces takes at most %d namespaces", k8s.MaxPodNamespaces)
	}
	slices.Sort(names)
	return names, ""
}

// GetPodNodeSummary handles GET /api/v1/pods/nodes: the Cluster View node
// map — each node's pods by card colour (namespace, q, revision).
func (h *Handler) GetPodNodeSummary(w http.ResponseWriter, r *http.Request) {
	raw, err := h.svc.GetPodNodeSummaryJSON(r.Context(), queryParam(r, "namespace", ""), queryParam(r, "q", ""), queryParam(r, "revision", ""))
	h.writePodAnswer(w, r, raw, err)
}

// GetPodMap handles GET /api/v1/pods/map: every pod the caller may see as
// the Infra Map draws it, or their count alone when there are too many
// (namespace, revision).
func (h *Handler) GetPodMap(w http.ResponseWriter, r *http.Request) {
	raw, err := h.svc.GetPodMapJSON(r.Context(), queryParam(r, "namespace", ""), queryParam(r, "revision", ""))
	h.writePodAnswer(w, r, raw, err)
}

// GetPodLabels handles GET /api/v1/pods/labels: the label names of the pods the caller may see, or with key= that
// name's values (namespace or namespaces as pods/page takes them, q).
func (h *Handler) GetPodLabels(w http.ResponseWriter, r *http.Request) {
	q := k8s.PodLabelQuery{Key: queryParam(r, "key", ""), Search: queryParam(r, "q", "")}
	if namespace := queryParam(r, "namespace", ""); namespace != "" {
		q.Namespaces = []string{namespace}
	}
	if raw := queryParam(r, "namespaces", ""); raw != "" {
		if len(q.Namespaces) > 0 {
			response.Error(w, http.StatusBadRequest, "namespace and namespaces cannot both be given")
			return
		}
		names, msg := podNamespaceList(raw)
		if msg != "" {
			response.Error(w, http.StatusBadRequest, msg)
			return
		}
		q.Namespaces = names
	}
	if q.Key != "" && len(validation.IsQualifiedName(q.Key)) > 0 {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("key: %q is not a label name", q.Key))
		return
	}
	raw, err := h.svc.GetPodLabelsJSON(r.Context(), q)
	h.writePodAnswer(w, r, raw, err)
}

// writePodAnswer writes a shared pods answer as response.JSON writes it, the bytes several callers may share.
func (h *Handler) writePodAnswer(w http.ResponseWriter, r *http.Request, raw []byte, err error) {
	switch {
	case errors.Is(err, flight.ErrPanicked):
		response.InternalError(w, r, err)
	case err != nil:
		h.handleError(w, err)
	default:
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		writeShared(w, r, raw)
	}
}

// GetPodsOnNode handles GET /api/v1/pods/on-node?node=<name>: the pods of one
// node ("" = not scheduled), optionally in one namespace, as a Cluster View
// box draws them — what the caller's own list shows.
func (h *Handler) GetPodsOnNode(w http.ResponseWriter, r *http.Request) {
	if !r.URL.Query().Has("node") {
		response.Error(w, http.StatusBadRequest, "node is required (empty for the pods not scheduled)")
		return
	}
	raw, err := h.svc.GetPodsOnNodeJSON(r.Context(), r.URL.Query().Get("node"), queryParam(r, "namespace", ""))
	if err != nil {
		h.handleError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	writeShared(w, r, raw)
}

// GetPods handles GET /api/v1/namespaces/{namespace}/pods.
func (h *Handler) GetPods(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	labelSelector := queryParam(r, "label_selector", "")
	raw, err := h.svc.GetPodsJSON(ctx, namespace, labelSelector)
	if err != nil {
		h.handleError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

// DescribePod handles GET /api/v1/namespaces/{namespace}/pods/{name}/describe.
func (h *Handler) DescribePod(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	data, err := h.svc.DescribePod(ctx, namespace, name)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// GetPodYAML handles GET /api/v1/namespaces/{namespace}/pods/{name}/yaml.
func (h *Handler) GetPodYAML(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	force := queryParamBool(r, "force_refresh", false)
	data, err := h.svc.GetGenericResourceYAML(ctx, "pods", namespace, name, force)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"yaml": data})
}

// GetPodLogs handles GET /api/v1/namespaces/{namespace}/pods/{name}/logs.
//
// Audit: 명시적 사용자 행위 (PodInfo 의 "Load Logs" 또는 PodLogsTab 의
// "Download" 버튼). logs 에 token / password 가 노출되기도 하니 누가 언제 어떤
// container 의 몇 줄을 가져갔는지 기록. 자동 폴링 없으니 noise X.
func (h *Handler) GetPodLogs(w http.ResponseWriter, r *http.Request) {
	// Logs are a sensitive per-cluster read (may contain tokens/passwords) — gate
	// on the same per-cluster permission as viewing pods so a user with no access
	// to this cluster cannot read its logs.
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return
	}
	// A sensitive read: not served while the audit store cannot record it.
	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	container := queryParam(r, "container", "")
	tailLines := queryParamInt(r, "tail_lines", 100)
	previous := queryParam(r, "previous", "") == "1"
	sinceSeconds, serr := sinceSecondsParam(r)
	if serr != "" {
		response.Error(w, http.StatusBadRequest, serr)
		return
	}
	timestamps := queryParam(r, "timestamps", "") == "true"
	data, err := h.svc.GetPodLogsRead(ctx, namespace, name, container, int64(tailLines), previous, k8s.PodLogRead{SinceSeconds: int64(sinceSeconds), Timestamps: timestamps})

	// after payload — container + tail_lines (logs 본문은 audit 에 저장 X — DB
	// 폭증 + 자체 logs 가 audit 데이터 라 순환 문제).
	payload := map[string]interface{}{
		"container":  container,
		"tail_lines": tailLines,
		"previous":   previous,
	}
	if sinceSeconds > 0 {
		payload["since_seconds"] = sinceSeconds
	}
	after, _ := json.Marshal(payload)
	if werr := h.recordAuditWithPayload(r, "k8s.pod.logs.read", "pod", name, namespace, err, nil, after); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}

	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// GetPodRBAC handles GET /api/v1/namespaces/{namespace}/pods/{name}/rbac.
func (h *Handler) GetPodRBAC(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	data, err := h.svc.GetPodRBAC(ctx, namespace, name, queryParamBool(r, "include_authenticated", false))
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// DeletePod handles DELETE /api/v1/namespaces/{namespace}/pods/{pod_name}.
func (h *Handler) DeletePod(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.pod.delete"); err != nil {
		h.handleError(w, err)
		return
	}
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "pod_name")
	force := queryParamBool(r, "force", false)
	// created (unix seconds): a bulk delete names the pod it was shown, so one of the same name made since (a StatefulSet's
	// pod comes back under its name) is not deleted by a request sent again after no answer
	created := queryParamInt(r, "created", 0)
	// a value that is no whole number reads as none, and a delete with no condition is not what was asked
	if _, bad := strconv.Atoi(r.URL.Query().Get("created")); created < 0 || (r.URL.Query().Get("created") != "" && bad != nil) {
		response.Error(w, http.StatusBadRequest, "created must be a creation time in unix seconds")
		return
	}
	// a forced delete is for a Terminating pod only: the server says no (409) to any other, whatever the screen sent
	err := h.svc.DeletePodChecked(ctx, namespace, name, force, int64(created))
	// a forced delete says so in the row; the plain one's row is as it was
	var after json.RawMessage
	if force {
		after = json.RawMessage(`{"force":true}`)
	}
	h.recordAuditWithPayload(r, "k8s.pod.delete", "pod", name, namespace, err, nil, after)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}

// sinceSecondsParam is how far back a log read goes: since_seconds from 1 to a week (604800), 0 when it is not given; a
// value outside that is the text of a 400.
func sinceSecondsParam(r *http.Request) (int, string) {
	if r.URL.Query().Get("since_seconds") == "" {
		return 0, ""
	}
	n := queryParamInt(r, "since_seconds", -1)
	if n < 1 || n > maxLogSinceSeconds {
		return 0, fmt.Sprintf("since_seconds must be a whole number from 1 to %d", maxLogSinceSeconds)
	}
	return n, ""
}

// PodLogsSSE handles GET /api/v1/namespaces/{namespace}/pods/{name}/logs/stream
//
// Server-Sent Events 로 pod logs 를 라인 단위로 stream. 단방향이라 client 는
// query param 으로만 제어. browser EventSource 가 자동 reconnect 처리하므로
// frontend retry 로직 불필요.
//
// 이전 WebSocket 구현의 주요 회귀 (`defer stream.Close()` 가 for retry 루프
// 안에 있어 stream cleanup 이 함수 종료까지 지연되며 inotify watcher 누적)
// 도 정상 위치로 옮기며 해결.
func (h *Handler) PodLogsSSE(w http.ResponseWriter, r *http.Request) {
	// Same sensitive-read gate as GetPodLogs — checked before any SSE header is
	// written so an unauthorized caller gets a plain 403, not a stream.
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return
	}
	// A server being replaced sends the browser on before it reads or writes anything.
	if h.refuseWhileLeaving(w) {
		return
	}
	// A sensitive read: not served while the audit store cannot record it.
	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	container := queryParam(r, "container", "")
	tailLines := queryParamInt(r, "tail_lines", 100)
	// A reconnecting EventSource names the last line it got: go on after it instead of the tail again.
	from, resumed := parseLogLineID(r.Header.Get("Last-Event-ID"))
	sinceSeconds, serr := sinceSecondsParam(r)
	if serr != "" {
		response.Error(w, http.StatusBadRequest, serr)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	read := map[string]interface{}{"container": container, "follow": true}
	tail, since := int64(tailLines), time.Time{}
	if resumed {
		// since_seconds is not asked again: the lines go on after the last one the browser got
		read["resume_from"] = from.String()
		tail, since = 0, from.at.Truncate(time.Second)
	} else {
		read["tail_lines"] = tailLines
		if sinceSeconds > 0 {
			read["since_seconds"] = sinceSeconds
			since = time.Now().Add(-time.Duration(sinceSeconds) * time.Second).Truncate(time.Second)
		}
	}
	after, _ := json.Marshal(read)
	releasePlace, ok := h.takeFollowedLog(w, r, func(err error) {
		_ = h.recordAuditWithPayload(r, "k8s.pod.logs.read", "pod", name, namespace, err, nil, after)
	})
	if !ok {
		return
	}
	defer releasePlace()

	w.Header().Set("Content-Type", eventStreamType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	// nginx ingress 의 proxy_buffering 을 응답 단위로 끔
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
	keep := startSSEKeepalive(w, flusher)
	defer keep.stop()
	w, flusher = keep, keep

	ctx, release := h.holdSession(r.Context())
	defer release()
	ctx, leave := h.drain.HoldStream(ctx)
	defer leave()
	slog.Info("pod logs sse connected", "namespace", namespace, "pod", name, "container", container, "resumed", resumed)

	// Pod 가 초기화 중일 때 retry. SSE 헤더 이미 보냈으므로 retry 실패 시
	// error 이벤트로 알림.
	stream, err := h.retryStreamPodLogs(ctx, w, flusher, namespace, name, container, tail, since)
	if err != nil {
		// 이미 client 에 error 이벤트 전송됨
		_ = h.recordAuditAfterClose(r, "k8s.pod.logs.read", "pod", name, namespace, err, nil, after)
		if !sayStreamEnded(ctx, w, flusher) && ctx.Err() == nil {
			h.sayLogNotOpened(ctx, w, flusher, namespace, name, container, err)
		}
		return
	}
	defer stream.Close()
	// One audit row per stream; no line is sent unless it is stored.
	if werr := h.recordAuditWithPayload(r, "k8s.pod.logs.read", "pod", name, namespace, nil, nil, after); werr != nil {
		fmt.Fprintf(w, "event: error\ndata: %s\n\n", escapeSSE("audit unavailable"))
		flusher.Flush()
		return
	}

	// The log is open: an earlier opening of this stream that failed may have asked the browser to wait a minute, and it
	// keeps that time for every later cut until told another.
	fmt.Fprint(w, "retry: 3000\n\n")
	flusher.Flush()

	// Line scanner — 큰 로그 줄도 받게 64KiB → 1MiB buffer.
	scanner := bufio.NewScanner(stream)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var ids logLineIDs
	for scanner.Scan() {
		if ctx.Err() != nil {
			break
		}
		line := scanner.Text()
		id, numbered := ids.next(line)
		if resumed && numbered && !id.after(from) {
			continue // the browser got it before it reconnected
		}
		// SSE 메시지 = 한 로그 줄. data: prefix + 빈 줄로 종료.
		frame := "data: " + escapeSSE(line) + "\n\n"
		if numbered {
			frame = "id: " + id.String() + "\n" + frame
		}
		if _, err := io.WriteString(w, frame); err != nil {
			slog.Info("pod logs sse write error (client disconnect)", "err", err)
			return
		}
		flusher.Flush()
	}

	scanErr := scanner.Err()
	if scanErr != nil && ctx.Err() == nil {
		slog.Warn("pod logs sse scanner error", "err", scanErr)
	}
	if sayStreamEnded(ctx, w, flusher) {
		h.auditSessionEnd(ctx, r, "pod", name, namespace, "pod-logs")
	} else if ctx.Err() == nil {
		if errors.Is(scanErr, bufio.ErrTooLong) {
			// a line over 1 MiB is the log's own stop: it cannot be read past it, and opening it again reads that line again
			fmt.Fprint(w, "event: error\ndata: a line is longer than 1 MiB; the log stops there\n\n")
			fmt.Fprint(w, "event: finish\ndata: {\"reason\":\"line_too_long\"}\n\n")
			flusher.Flush()
		} else {
			// A stream that ended, or broke (the API server went away), is the container's end only if one read of the pod
			// says so, said once as a stream the browser should not open again. With the program running it closes with
			// no word and is opened again, from the last line it got; with the pod not theirs to read it is opened again slowly.
			state, _ := h.podLogState(ctx, namespace, name, container, 0)
			switch state {
			case podOver:
				fmt.Fprint(w, "event: finish\ndata: {\"reason\":\"ended\"}\n\n")
				flusher.Flush()
			case podUnread:
				fmt.Fprintf(w, "retry: %d\n\n", slowRetryMs)
				flusher.Flush()
			}
		}
	}
	slog.Info("pod logs sse ended", "namespace", namespace, "pod", name)
}

// A browser opens a stream that closes with no word again within seconds, and each time leaves a failed row. A followed log
// that could not be opened is told to stop where asking again gives the same answer (the pod is gone or its run over, the
// read is refused or not a valid one), to ask at its usual time where the container has still to start (the server has
// already waited for it), and to ask slowly otherwise.
func (h *Handler) sayLogNotOpened(ctx context.Context, w http.ResponseWriter, flusher http.Flusher, namespace, name, container string, err error) {
	state, _ := h.podLogState(ctx, namespace, name, container, 0)
	if state == podOver || apierrors.IsNotFound(err) || apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err) ||
		(apierrors.IsBadRequest(err) && !logNotStartedYet(err.Error())) {
		// the slow time too, for a reader that does not listen for finish and opens the stream again
		fmt.Fprintf(w, "retry: %d\nevent: finish\ndata: {\"reason\":\"not_read\"}\n\n", slowRetryMs)
	} else if logNotStartedYet(err.Error()) {
		// said, not left out: an earlier opening may have asked for the slow time, which the browser keeps
		fmt.Fprint(w, "retry: 3000\n\n")
	} else {
		fmt.Fprintf(w, "retry: %d\n\n", slowRetryMs)
	}
	flusher.Flush()
}

// logNotStartedYet says a refused log read is of a container that has still to start.
func logNotStartedYet(msg string) bool {
	for _, marker := range []string{"waiting to start", "podinitializing", "containercreating", "is waiting"} {
		if containsLower(msg, marker) {
			return true
		}
	}
	return false
}

// retryStreamPodLogs — Pod 가 ContainerCreating 등 아직 초기화 중인 경우
// exponential backoff 으로 재시도. 성공 시 io.ReadCloser 반환, 영구 실패 시
// SSE error 이벤트 전송 후 error 반환.
func (h *Handler) retryStreamPodLogs(ctx context.Context, w http.ResponseWriter, flusher http.Flusher, namespace, name, container string, tailLines int64, since time.Time) (io.ReadCloser, error) {
	const maxRetries = 6
	backoff := time.Second

	for attempt := 0; attempt <= maxRetries; attempt++ {
		stream, err := h.svc.StreamPodLogs(ctx, namespace, name, container, tailLines, since)
		if err == nil {
			return stream, nil
		}

		errMsg := err.Error()
		if !logNotStartedYet(errMsg) || attempt >= maxRetries {
			slog.Error("stream pod logs failed", "err", err)
			reason := response.Public(err)
			if body := credentialsRefusal(w, err); body != nil {
				reason = fmt.Sprint(body["detail"])
			}
			fmt.Fprintf(w, "event: error\ndata: %s\n\n", escapeSSE(reason))
			flusher.Flush()
			return nil, err
		}

		slog.Info("pod not ready, retrying", "attempt", attempt+1, "err", errMsg)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(backoff):
			backoff *= 2
			if backoff > 10*time.Second {
				backoff = 10 * time.Second
			}
		}
	}

	return nil, fmt.Errorf("max retries reached")
}

// escapeSSE is a text made safe to be one message's data: a carriage return is a line end in an event stream, like a line
// feed, so a log line holding one (a progress bar written with \r, or a line written to look like another message) would
// cut the message or start one of its own. It leaves as the visible character ␍, where a line feed becomes a space. Every
// stream of log lines — a pod's, a workload's pods merged and a file's — and the texts of errors are made safe by this.
func escapeSSE(s string) string {
	s = strings.ReplaceAll(s, "\r", "\u240d")
	s = strings.ReplaceAll(s, "\n", " ")
	return s
}

func containsLower(s, substr string) bool {
	return strings.Contains(strings.ToLower(s), substr)
}
