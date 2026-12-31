package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// GetClusterTimeline handles GET /api/v1/timeline — events and rollout history
// across every namespace.
func (h *Handler) GetClusterTimeline(w http.ResponseWriter, r *http.Request) {
	h.serveNamespaceTimeline(w, r, metav1.NamespaceAll)
}

// GetNamespaceTimeline handles GET /api/v1/cluster/namespaces/{namespace}/timeline
func (h *Handler) GetNamespaceTimeline(w http.ResponseWriter, r *http.Request) {
	h.serveNamespaceTimeline(w, r, chi.URLParam(r, "namespace"))
}

func (h *Handler) serveNamespaceTimeline(w http.ResponseWriter, r *http.Request, namespace string) {
	ctx := r.Context()
	hours, limit, err := timelineWindow(r)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	if k8s.TimelineFromMemoryOnly(ctx) {
		result, ok := h.svc.TimelineFromMemory(ctx, namespace, hours, limit, timelineEventType(r), queryParamBool(r, "late_ok", false))
		if !ok { // a right or a list was lost since the middleware looked
			id, _ := cluster.FromContext(ctx)
			response.Error(w, http.StatusServiceUnavailable, "cluster "+string(id)+" is currently unreachable")
			return
		}
		response.JSON(w, http.StatusOK, result) // not kept for the person: their rights are asked again each time
		return
	}

	// a dashboard's annotations take one read made for everyone who may list what the timeline reads
	if queryParamBool(r, "shared", false) && onlyParams(r, "cluster", "namespace", "shared", "hours", "limit", "type") && h.sharedTimeline(w, r, namespace, hours, limit) {
		return
	}

	// the screen says when the list was read, so it may be given one past its time while the next takes long
	if queryParamBool(r, "late_ok", false) {
		ctx = k8s.WithLateReads(ctx)
	}
	// the screen asks again while the first read of a long list goes on
	if queryParamBool(r, "progress_ok", false) {
		ctx = k8s.WithProgressReads(ctx)
	}

	// read as the caller, so kept per identity: another user's answer is never served
	cacheKey := h.svc.IdentityCacheKey(ctx, "timeline|ns|"+namespace+"|"+r.URL.RawQuery)

	var cached interface{}
	if h.svc.Cache().Get(ctx, cacheKey, &cached) {
		response.JSON(w, http.StatusOK, cached)
		return
	}

	result, err := h.svc.GetNamespaceTimeline(ctx, namespace, hours, limit, timelineEventType(r))
	var reading *k8s.StillReading
	if errors.As(err, &reading) {
		response.JSON(w, http.StatusOK, map[string]any{"reading": reading}) // no list, and not kept
		return
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	withEnded := queryParamBool(r, "with_ended", false)
	if withEnded {
		h.svc.MarkTimelineEnded(ctx, result, time.Now())
		result.SayAsOf()
	}

	if keep := timelineKeepFor(result, withEnded, time.Now()); keep > 0 {
		h.svc.Cache().Set(ctx, cacheKey, result, keep)
	}
	response.JSON(w, http.StatusOK, result)
}

// timelineFromMemory says whether r is a Timeline of a cluster marked unreachable that what is held answers. Its
// parameters are read as serveNamespaceTimeline reads them.
func (h *Handler) timelineFromMemory(r *http.Request, id cluster.ID) bool {
	if r.Method != http.MethodGet || !h.svc.ClusterDown(id) || queryParamBool(r, "shared", false) {
		return false
	}
	pattern := routePattern(r)
	if pattern != "/api/v1/timeline" && pattern != "/api/v1/namespaces/{namespace}/timeline" {
		return false
	}
	_, limit, err := timelineWindow(r)
	return err == nil && h.svc.TimelineInMemory(r.Context(), chi.URLParam(r, "namespace"), limit, queryParamBool(r, "late_ok", false))
}

// timelineKeepFor is how long a person's timeline answer is kept (0: not at all): 30 s with no kept read in it
// (FreshUntil zero). An answer of kept reads alone is made from their rows each time, which checks the person again; one
// that costs reads of its own to make again (ended marks, a read that is not kept) is kept, and no longer than the kept
// reads answer. One that says a newer list is not ready is kept 5 s at most, so Refresh soon asks for it.
func timelineKeepFor(result *k8s.TimelineResult, withEnded bool, now time.Time) time.Duration {
	keep := 30 * time.Second
	if result.Summary["newer_not_ready"] == true {
		keep = 5 * time.Second
	}
	switch {
	case result.Live && !withEnded:
		return 0
	case result.FreshUntil.IsZero():
		return keep
	case !withEnded && !result.ReadAnew:
		return 0
	}
	return max(0, min(keep, result.FreshUntil.Sub(now)))
}

// sharedTimeline is the timeline through sharedForAll. One with a list it could not read is not whole.
func (h *Handler) sharedTimeline(w http.ResponseWriter, r *http.Request, namespace string, hours, limit int) bool {
	lists := []listNeeded{{"", "events", namespace}}
	for _, resource := range []string{"deployments", "replicasets", "statefulsets", "daemonsets", "controllerrevisions"} {
		lists = append(lists, listNeeded{"apps", resource, namespace})
	}
	eventType := timelineEventType(r)
	key := fmt.Sprintf("timeline|%s|%d|%d|%s", namespace, hours, limit, eventType)
	return h.sharedForAll(w, r, key, lists, func(ctx context.Context) (any, bool, error) {
		result, err := h.svc.GetNamespaceTimeline(ctx, namespace, hours, limit, eventType)
		if err != nil {
			return nil, false, err
		}
		result.SayAsOf()
		return result, result.Summary["rollouts_error"] == nil && result.Summary["not_read_in"] == nil, nil
	})
}

// GetResourceTimeline handles GET /api/v1/cluster/namespaces/{namespace}/timeline/{kind}/{name}
func (h *Handler) GetResourceTimeline(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := chi.URLParam(r, "namespace")
	kind := chi.URLParam(r, "kind")
	name := chi.URLParam(r, "name")
	hours, limit, err := timelineWindow(r)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	cacheKey := h.svc.IdentityCacheKey(ctx, "timeline|res|"+namespace+"|"+kind+"|"+name+"|"+r.URL.RawQuery)

	var cached interface{}
	if h.svc.Cache().Get(ctx, cacheKey, &cached) {
		response.JSON(w, http.StatusOK, cached)
		return
	}

	result, err := h.svc.GetResourceTimeline(ctx, namespace, kind, name, hours, limit, timelineEventType(r))
	if err != nil {
		h.handleError(w, err)
		return
	}
	if queryParamBool(r, "with_ended", false) {
		h.svc.MarkTimelineEnded(ctx, result, time.Now())
		result.SayAsOf()
	}

	h.svc.Cache().Set(ctx, cacheKey, result, 30*time.Second)
	response.JSON(w, http.StatusOK, result)
}

// GetClusterTimelineChanges handles GET /api/v1/timeline/changes — what changed in every namespace the caller reads.
func (h *Handler) GetClusterTimelineChanges(w http.ResponseWriter, r *http.Request) {
	h.serveTimelineChanges(w, r, metav1.NamespaceAll)
}

// GetNamespaceTimelineChanges handles GET /api/v1/namespaces/{namespace}/timeline/changes
func (h *Handler) GetNamespaceTimelineChanges(w http.ResponseWriter, r *http.Request) {
	h.serveTimelineChanges(w, r, chi.URLParam(r, "namespace"))
}

func (h *Handler) serveTimelineChanges(w http.ResponseWriter, r *http.Request, namespace string) {
	if !h.cfg.TimelineChangesView {
		http.NotFound(w, r) // no route, as before the view
		return
	}
	ctx := r.Context()
	// to the second, so callers asking for the window up to now at one moment share one read (GetTimelineChanges)
	since, until, limit, err := timelineChangesWindow(r, time.Now().Truncate(time.Second))
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	// the further sources with ai.timelineChangesMore, or for a request that asks for them (with_more) with ai.causeMode,
	// as the incident brief's reads do, and the users of ConfigMap and Secret writes and the replica counts with
	// ai.quietChanges; a server without one never answers with one that has it
	more := h.cfg.TimelineChangesMore || (h.cfg.TimelineChangesMoreAsked && queryParamBool(r, "with_more", false))
	opts := k8s.ChangesOptions{More: more, Quiet: h.cfg.QuietChanges, LimitEffect: queryParamBool(r, "with_limit_effect", false)}

	// read as the caller, so kept per identity
	cacheKey := h.svc.IdentityCacheKey(ctx, "timeline|"+opts.View()+"|"+namespace+"|"+r.URL.RawQuery)
	var cached interface{}
	if h.svc.Cache().Get(ctx, cacheKey, &cached) {
		response.JSON(w, http.StatusOK, cached)
		return
	}

	result, err := h.svc.GetTimelineChangesWith(ctx, namespace, since, until, limit, opts)
	if err != nil {
		h.handleError(w, err)
		return
	}

	h.svc.Cache().Set(ctx, cacheKey, result, 30*time.Second)
	response.JSON(w, http.StatusOK, result)
}

// timelineChangesSpan is a changes view's window when no start is given: the four hours before its end.
const timelineChangesSpan = 4 * time.Hour

// timelineChangesWindow is a changes view's since and until (RFC3339; until defaults to now and is cut there, since to
// timelineChangesSpan before until, at most timelineMaxHours back) and limit (1 to k8s.TimelineChangesMax, the default).
func timelineChangesWindow(r *http.Request, now time.Time) (since, until time.Time, limit int, err error) {
	until = now
	if raw := r.URL.Query().Get("until"); raw != "" {
		t, perr := time.Parse(time.RFC3339, raw)
		if perr != nil {
			return since, until, 0, fmt.Errorf("until must be an RFC3339 time")
		}
		if t.Before(now) {
			until = t
		}
	}
	since = until.Add(-timelineChangesSpan)
	if raw := r.URL.Query().Get("since"); raw != "" {
		t, perr := time.Parse(time.RFC3339, raw)
		if perr != nil {
			return since, until, 0, fmt.Errorf("since must be an RFC3339 time")
		}
		since = t
	}
	if !since.Before(until) {
		return since, until, 0, fmt.Errorf("since must be before until and before now")
	}
	if now.Sub(since) > timelineMaxHours*time.Hour {
		return since, until, 0, fmt.Errorf("since reaches at most %d days back", timelineMaxHours/24)
	}
	if limit, err = timelineNumber(r, "limit", k8s.TimelineChangesMax, k8s.TimelineChangesMax); err != nil {
		return since, until, 0, err
	}
	return since, until, limit, nil
}

// timelineMaxHours is the longest window a timeline reads, the AI tool's 90 days. Far past it the hours overflow into a
// start in the future, which reads no events and answers as if there were none.
const timelineMaxHours = 90 * 24

// timelineWindow is the hours (default 24) and limit (default 500, at most eventsLimitMax) a timeline asks for; what is
// no number in its range is an error to answer with, not a window that reads nothing or a default nobody asked for.
func timelineWindow(r *http.Request) (hours, limit int, err error) {
	if hours, err = timelineNumber(r, "hours", 24, timelineMaxHours); err != nil {
		return 0, 0, err
	}
	if limit, err = timelineNumber(r, "limit", 500, eventsLimitMax); err != nil {
		return 0, 0, err
	}
	return hours, limit, nil
}

func timelineNumber(r *http.Request, key string, fallback, most int) (int, error) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > most {
		return 0, fmt.Errorf("%s must be a whole number from 1 to %d", key, most)
	}
	return n, nil
}

// timelineEventType is the events a timeline lists (type=Normal or Warning); anything else lists both.
func timelineEventType(r *http.Request) string {
	switch t := queryParam(r, "type", ""); t {
	case corev1.EventTypeNormal, corev1.EventTypeWarning:
		return t
	}
	return ""
}
