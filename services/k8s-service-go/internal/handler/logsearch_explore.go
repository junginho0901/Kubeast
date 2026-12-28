package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// LogLabelsNamespace handles GET /api/v1/namespaces/{namespace}/logsearch/labels.
func (h *Handler) LogLabelsNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveLogLabels(w, r, chi.URLParam(r, "namespace"), nil)
}

// LogLabelsAll handles GET /api/v1/logsearch/labels.
func (h *Handler) LogLabelsAll(w http.ResponseWriter, r *http.Request) {
	h.serveLogLabels(w, r, "", nil)
}

// LogPatternsNamespace handles GET /api/v1/namespaces/{namespace}/logsearch/patterns.
func (h *Handler) LogPatternsNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveLogPatterns(w, r, chi.URLParam(r, "namespace"))
}

// LogPatternsAll handles GET /api/v1/logsearch/patterns.
func (h *Handler) LogPatternsAll(w http.ResponseWriter, r *http.Request) {
	h.serveLogPatterns(w, r, "")
}

// LogQLSearchNamespace handles GET /api/v1/namespaces/{namespace}/logsearch/logql.
func (h *Handler) LogQLSearchNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveLogQLSearch(w, r, chi.URLParam(r, "namespace"), nil)
}

// LogQLSearchAll handles GET /api/v1/logsearch/logql.
func (h *Handler) LogQLSearchAll(w http.ResponseWriter, r *http.Request) {
	h.serveLogQLSearch(w, r, "", nil)
}

// openLogDoor is the structured search's door for the other log store reads
// (the AI's logs_* tools): log search on for the cluster, resource.pod.read, a
// namespace for a namespace-scoped grant, the request read (prepare, 400),
// get pods/log as the user and the per-user rate. Refusals past the request
// read are audited as action ("" = a read that is not audited).
func (h *Handler) openLogDoor(w http.ResponseWriter, r *http.Request, namespace, action string, prepare func() error, after func() json.RawMessage) bool {
	return h.openLogDoorIn(w, r, namespace, action, prepare, after, nil)
}

// openLogDoorIn is openLogDoor with the query pool's part of the door (nil: none).
func (h *Handler) openLogDoorIn(w http.ResponseWriter, r *http.Request, namespace, action string, prepare func() error, after func() json.RawMessage, pool *logDoorPool) bool {
	var limit int
	if h.logSearch != nil {
		limit = h.logSearch.Config().PerUserPerMinute
		id, _ := cluster.FromContext(r.Context())
		if err := h.logSearch.SourceProblem(r.Context(), string(id)); err != nil {
			// the answer names the cluster's stores: only for a person who may read there
			if perr := h.requirePermissionForCluster(r, "resource.pod.read"); perr != nil {
				h.handleError(w, perr)
				return false
			}
			sourceProblemAnswer(w, err)
			return false
		}
	}
	return h.openReadDoorIn(w, r, readStore{h.logSearch, "log search", "log searches", limit}, namespace, action, prepare, after, pool)
}

// logDoorPool is the query pool's part of a log read's door (QueryPool; nil on every other server).
type logDoorPool struct {
	p *QueryPool
	// scope gets the namespaces of a grant limited to them before prepare runs, and again those of them the cluster
	// lets the caller read pod logs in.
	scope func([]string)
	// read is the read as the fold tells reads apart, asked after prepare.
	read func() logRead
}

// door is the pool's part of a door for a read whose request takes the namespaces with scope.
func (p *QueryPool) door(scope func([]string), read func() logRead) *logDoorPool {
	if p == nil {
		return nil
	}
	return &logDoorPool{p: p, scope: scope, read: read}
}

func (d *logDoorPool) pool() *QueryPool {
	if d == nil {
		return nil
	}
	return d.p
}

func (d *logDoorPool) setScope(names []string) {
	if d != nil && d.scope != nil {
		d.scope(names)
	}
}

func (d *logDoorPool) readOf() logRead {
	if d == nil || d.read == nil {
		return logRead{}
	}
	return d.read()
}

// readStore is a store read through the structured log search's door: the
// log store, the trace store (an application's own telemetry: who may read a
// pod's logs may read its traces).
type readStore struct {
	store interface {
		Configured(ctx context.Context, id string) bool
		Allow(user string) bool
	}
	name, reads string
	perMinute   int
}

func (h *Handler) openReadDoor(w http.ResponseWriter, r *http.Request, rs readStore, namespace, action string, prepare func() error, after func() json.RawMessage) bool {
	return h.openReadDoorIn(w, r, rs, namespace, action, prepare, after, nil)
}

// openReadDoorIn is openReadDoor with the query pool's part of the door (nil: none): a grant limited to namespaces
// reads them with NamespaceScope (each one the cluster lets it read pod logs in), the pool's own minute, the refusal
// rows folded.
func (h *Handler) openReadDoorIn(w http.ResponseWriter, r *http.Request, rs readStore, namespace, action string, prepare func() error, after func() json.RawMessage, pool *logDoorPool) bool {
	id, _ := cluster.FromContext(r.Context())
	if !rs.store.Configured(r.Context(), string(id)) {
		response.Error(w, http.StatusNotFound, rs.name+" is not configured for this cluster")
		return false
	}
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return false
	}
	payload, _ := auth.FromContext(r.Context())
	var scoped []string
	if namespace == "" && len(payload.Namespaces[string(id)]) > 0 {
		var ok bool
		if scoped, ok = pool.pool().logScope(w, r, payload.Namespaces[string(id)], "your grant on this cluster is limited to namespaces: ask one of them ("+strings.Join(payload.Namespaces[string(id)], ", ")+")"); !ok {
			return false
		}
		pool.setScope(scoped)
	}
	if err := prepare(); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return false
	}
	held := scoped
	refuse := func(status int, err error, outcome string, retryAfter int) bool {
		if action != "" {
			_ = h.recordLogRead(r, pool.pool(), pool.readOf(), outcome, action, auditNamespace(namespace, held), err, after())
		}
		if retryAfter > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		}
		response.Error(w, status, response.Public(err))
		return false
	}
	var allowed bool
	var err error
	if len(scoped) > 0 {
		var kept []string
		if kept, err = h.podLogNamespaces(r.Context(), scoped); err == nil && len(kept) > 0 {
			allowed = true
			pool.setScope(kept)
			held = kept
		}
	} else {
		allowed, err = h.canReadPodLogs(r.Context(), namespace)
	}
	if err != nil {
		h.handleError(w, err)
		return false
	}
	if !allowed {
		return refuse(http.StatusForbidden, fmt.Errorf("forbidden: the cluster does not let you read pod logs in %s", namespacesOrAll(namespace, scoped)), "denied", 0)
	}
	if handled, limited, retry := pool.pool().takeLog(payload.UserID); handled && limited != nil {
		return refuse(http.StatusTooManyRequests, limited, "limited", retry)
	} else if !handled && !rs.store.Allow(payload.UserID) {
		return refuse(http.StatusTooManyRequests, fmt.Errorf("too many %s: %d per minute", rs.reads, rs.perMinute), "limited", 0)
	}
	if action != "" {
		if rerr := h.auditReady(r); rerr != nil {
			h.refuseUnaudited(w, r, rerr)
			return false
		}
	}
	return true
}

// logReadWindow reads start/end/since (as a structured search does) and checks them.
func (h *Handler) logReadWindow(r *http.Request, clusterID, namespace string) (logsearch.Request, error) {
	req, err := logSearchRequest(r, clusterID, namespace)
	if err == nil {
		err = h.logSearch.Config().NormalizeRange(&req.Start, &req.End, &req.Limit, time.Now())
	}
	return req, err
}

// logReadStatus is the status for a failed store read.
func logReadStatus(err error) int {
	var se *logsearch.StoreError
	switch {
	case errors.Is(err, logsearch.ErrInvalidLogQL), errors.Is(err, logsearch.ErrNotLogQuery), errors.Is(err, logsearch.ErrNotMetricQuery):
		return http.StatusBadRequest
	case errors.As(err, &se) && se.Status == http.StatusBadRequest:
		return http.StatusBadRequest // the store could not parse the query: the caller's to fix
	case errors.Is(err, logsearch.ErrTooLarge):
		return http.StatusBadRequest // the caller's to narrow
	case errors.Is(err, logsearch.ErrNotServed):
		return http.StatusNotFound
	case errors.Is(err, logsearch.ErrNamesUnreadable), errors.Is(err, logsearch.ErrStoresUnlisted):
		return http.StatusServiceUnavailable
	case errors.Is(err, cluster.ErrSharedStoreNoValue):
		return http.StatusConflict
	case errors.Is(err, logsearch.ErrTimeout):
		return http.StatusGatewayTimeout
	}
	return http.StatusBadGateway
}

// serveLogLabels lists the label names, or one label's values (?label=), on
// the streams of the cluster (and namespace) only. Label names and values are
// not log lines, so the read is not audited.
func (h *Handler) serveLogLabels(w http.ResponseWriter, r *http.Request, namespace string, p *QueryPool) {
	id, _ := cluster.FromContext(r.Context())
	var window logsearch.Request
	var scoped []string
	label, levels, q := r.URL.Query().Get("label"), r.URL.Query().Get("levels"), ""
	prepare := func() (err error) {
		if window, err = h.logReadWindow(r, string(id), namespace); err != nil {
			return err
		}
		cfg := h.logSearch.ConfigOf(r.Context(), string(id))
		if levels != "only" {
			return cfg.CheckLabelName(label)
		}
		if q = r.URL.Query().Get("q"); strings.TrimSpace(q) == "" {
			return fmt.Errorf("q is required with levels=only")
		}
		_, err = cfg.SelectingPart(q)
		return err
	}
	if !h.openLogDoorIn(w, r, namespace, "", prepare, nil, p.door(func(ns []string) { scoped = ns }, nil)) {
		return
	}
	req := logsearch.LabelsRequest{
		Cluster: string(id), Namespace: namespace, Label: label, Start: window.Start, End: window.End, HiddenNamespace: h.hiddenLogNamespace(r, namespace), Namespaces: scoped,
	}
	var res logsearch.LabelsResult
	var err error
	if levels == "only" {
		res = logsearch.LabelsResult{Values: []string{}, Backend: h.logSearch.BackendOf(r.Context(), string(id))}
	} else if res, err = h.logSearch.Labels(r.Context(), req); err != nil {
		if errors.Is(err, logsearch.ErrNotServed) {
			err = fmt.Errorf("label lists %w", err)
		}
		logStoreError(w, logReadStatus(err), err)
		return
	}
	// the newest lines' level beside the names: names and counts, no line, so not audited either
	if levels == "only" || (levels == "true" && label == "") {
		out, selector, cut, lerr := h.logSearch.Levels(r.Context(), logsearch.LevelsRequest{LabelsRequest: req, Query: q})
		switch {
		case out == nil && levels == "only":
			logStoreError(w, logReadStatus(lerr), lerr)
			return
		case out == nil: // the names are read: they stay, and the answer says the level is not
			out = logsearch.UnreadLevels(!isLokiAnswer(res.Backend), response.Public(lerr))
		case lerr != nil:
			out.Failed = response.Public(lerr)
		}
		if levels == "only" {
			res.Selector = selector
		}
		res.Levels, res.Truncated = out, res.Truncated || cut
	}
	if isLokiAnswer(res.Backend) { // a Loki store: the names this install gives the namespace and service labels
		labels := h.logSearch.ConfigOf(r.Context(), string(id)).Labels
		res.NamespaceLabel, res.ServiceLabel = labels.Namespace, labels.Service
	}
	response.JSON(w, http.StatusOK, res)
}

// isLokiAnswer says whether a read's `backend` tag is a Loki store's: the tag is empty for Loki where the install's
// default store is Loki, and "loki" for a Loki cluster where the default is VictoriaLogs.
func isLokiAnswer(backend string) bool {
	return backend != cluster.LogStoreKindVictoriaLogs
}

// LogEstimateNamespace handles GET /api/v1/namespaces/{namespace}/logsearch/estimate.
func (h *Handler) LogEstimateNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveLogEstimate(w, r, chi.URLParam(r, "namespace"), nil)
}

// LogEstimateAll handles GET /api/v1/logsearch/estimate.
func (h *Handler) LogEstimateAll(w http.ResponseWriter, r *http.Request) {
	h.serveLogEstimate(w, r, "", nil)
}

// serveLogEstimate answers what the store's index says ?q= would read over the range (Searcher.Estimate: bytes,
// streams, chunks, entries and the query as it would be sent), with the cluster and namespace matchers added and no
// line read. Sizes are not log lines, so the read is not audited (as the labels and the trace tags are not). It asks
// the store's index once; Loki only (a store without the stats answers 404 not served).
func (h *Handler) serveLogEstimate(w http.ResponseWriter, r *http.Request, namespace string, p *QueryPool) {
	id, _ := cluster.FromContext(r.Context())
	req := logsearch.QueryRequest{Cluster: string(id), Namespace: namespace, Query: r.URL.Query().Get("q"), HiddenNamespace: h.hiddenLogNamespace(r, namespace)}
	prepare := func() error {
		window, err := h.logReadWindow(r, string(id), namespace)
		if err == nil && strings.TrimSpace(req.Query) == "" {
			err = fmt.Errorf("q (LogQL) is required")
		}
		req.Start, req.End = window.Start, window.End
		return err
	}
	if !h.openLogDoorIn(w, r, namespace, "", prepare, nil, p.door(func(ns []string) { req.Namespaces = ns }, nil)) {
		return
	}
	vol, effective, err := h.logSearch.Estimate(r.Context(), req)
	if err != nil {
		if errors.Is(err, logsearch.ErrNotServed) {
			err = fmt.Errorf("size estimates %w (they read Loki's /loki/api/v1/index/stats)", err)
		}
		logStoreError(w, logReadStatus(err), err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{
		"bytes": vol.Bytes, "streams": vol.Streams, "chunks": vol.Chunks, "entries": vol.Entries, "effectiveQuery": effective,
	})
}

// serveLogPatterns returns the log patterns (Loki's pattern ingester) of the
// streams ?q= selects, with the cluster and namespace matchers added.
func (h *Handler) serveLogPatterns(w http.ResponseWriter, r *http.Request, namespace string) {
	id, _ := cluster.FromContext(r.Context())
	req := logsearch.QueryRequest{Cluster: string(id), Namespace: namespace, Query: r.URL.Query().Get("q"), HiddenNamespace: h.hiddenLogNamespace(r, namespace)}
	var res *logsearch.PatternsResult
	after := func() json.RawMessage { return logReadAudit("patterns", req, res, nil) }
	prepare := func() error {
		window, err := h.logReadWindow(r, string(id), namespace)
		if err == nil && strings.TrimSpace(req.Query) == "" {
			err = fmt.Errorf("q (a stream selector) is required")
		}
		req.Start, req.End = window.Start, window.End
		return err
	}
	if !h.openLogDoor(w, r, namespace, "k8s.pod.logs.logql", prepare, after) {
		return
	}
	out, perr := h.logSearch.Patterns(r.Context(), req)
	if perr == nil {
		res = &out
	} else if errors.Is(perr, logsearch.ErrNotServed) {
		perr = fmt.Errorf("log patterns %w (Loki needs pattern_ingester.enabled)", perr)
	}
	if werr := h.recordAuditWithPayload(r, "k8s.pod.logs.logql", "namespace", namespace, namespace, perr, nil, after()); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}
	if perr != nil {
		logStoreError(w, logReadStatus(perr), perr)
		return
	}
	out.NamespaceLabel = h.logSearch.ConfigOf(r.Context(), req.Cluster).Labels.Namespace
	response.JSON(w, http.StatusOK, out)
}

// serveLogQLSearch runs LogQL through the structured search's door: a log
// query answers lines, a metric query series (?step= seconds), and with
// ?instant=true a metric query is read at end alone (resultType "vector", the
// dashboards' instant panels). The cluster and namespace matchers go into
// every selector, as on the screen's LogQL (/logsearch/query), so it reads no
// more than a structured search would.
func (h *Handler) serveLogQLSearch(w http.ResponseWriter, r *http.Request, namespace string, p *QueryPool) {
	id, _ := cluster.FromContext(r.Context())
	req := logsearch.QueryRequest{Cluster: string(id), Namespace: namespace, Query: r.URL.Query().Get("q"), Metric: true, HiddenNamespace: h.hiddenLogNamespace(r, namespace)}
	// ?instant= is read on the pool, or on the console while the dashboards module is on; with it off the console is 0.8.4's.
	req.Instant = (p != nil || h.ModuleOn("dashboards")) && queryParamBool(r, "instant", false)
	payload, _ := auth.FromContext(r.Context())
	door := p.door(func(ns []string) { req.Namespaces = ns }, func() logRead {
		where := req.Namespaces
		if namespace != "" {
			where = []string{namespace}
		}
		route := "logql"
		if req.Instant {
			route = "logql instant"
		}
		return logRead{person: payload.UserID, cluster: string(id), route: route, namespaces: where, query: req.Query,
			start: req.Start, end: req.End, limit: req.Limit, forward: req.Forward}
	})
	var res *logsearch.Result
	var estimated *int64
	after := func() json.RawMessage { return withEstimate(logReadAudit("", req, nil, res), estimated) }
	prepare := func() error {
		window, err := h.logReadWindow(r, string(id), namespace)
		if err == nil && strings.TrimSpace(req.Query) == "" {
			err = fmt.Errorf("q (LogQL) is required")
		}
		if step := queryParamInt(r, "step", 0); err == nil && step > 0 {
			req.Step = time.Duration(step) * time.Second
			if req.Step > window.End.Sub(window.Start) {
				err = fmt.Errorf("step is longer than the range")
			}
		}
		req.Start, req.End, req.Limit, req.Forward = window.Start, window.End, window.Limit, window.Forward
		return err
	}
	if !h.openLogDoorIn(w, r, namespace, "k8s.pod.logs.logql", prepare, after, door) {
		return
	}
	var out logsearch.Result
	var qerr error
	if limit := h.logSearch.ConfigOf(r.Context(), req.Cluster).QueryMaxBytes; limit > 0 {
		estimated, qerr = h.estimateLogQuery(r, req, limit)
	}
	if qerr == nil {
		out, qerr = h.logSearch.Query(r.Context(), req)
	}
	outcome := "200"
	if qerr == nil {
		out.EstimatedBytes = estimated
		res = &out
	} else {
		outcome = strconv.Itoa(logAnswerStatus(logReadStatus(qerr), qerr))
	}
	if werr := h.recordLogRead(r, p, door.readOf(), outcome, "k8s.pod.logs.logql", auditNamespace(namespace, req.Namespaces), qerr, after()); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}
	if qerr != nil {
		logStoreError(w, logReadStatus(qerr), qerr)
		return
	}
	out.NamespaceLabel = h.logSearch.ConfigOf(r.Context(), req.Cluster).Labels.Namespace
	response.JSON(w, http.StatusOK, out)
}

// logReadAudit is the after payload of a LogQL or patterns read: the query as
// written and as sent, the range, the kind of answer and how much came back,
// never the lines or patterns.
func logReadAudit(kind string, req logsearch.QueryRequest, patterns *logsearch.PatternsResult, res *logsearch.Result) json.RawMessage {
	var after map[string]interface{}
	_ = json.Unmarshal(logQLAudit(req, res), &after)
	switch {
	case patterns != nil:
		after["effective"] = patterns.EffectiveQuery
		after["patterns"] = len(patterns.Patterns)
	case res != nil && (res.ResultType == "matrix" || res.ResultType == "vector"):
		kind = "metric"
		after["series"] = len(res.Series)
		delete(after, "lines")
		if res.ResultType == "vector" {
			after["instant"] = true
		}
	case res != nil:
		kind = "log"
	}
	if kind != "" {
		after["kind"] = kind
	}
	b, _ := json.Marshal(after)
	return b
}

// estimateLogQuery asks the store's index how much req would read (features.logSearch.queryMaxBytes, as
// mcp-grafana's lokiguard does) and refuses it past limit with how to narrow it. The bytes come back with a refusal too.
func (h *Handler) estimateLogQuery(r *http.Request, req logsearch.QueryRequest, limit int64) (*int64, error) {
	vol, _, err := h.logSearch.Estimate(r.Context(), req)
	switch {
	case errors.Is(err, logsearch.ErrNotServed):
		return nil, fmt.Errorf("the log store's index stats are %w (features.logSearch.queryMaxBytes reads Loki's /loki/api/v1/index/stats first)", err)
	case err != nil:
		return nil, err
	case vol.Bytes > limit:
		return &vol.Bytes, fmt.Errorf("%w: the log store's index puts the streams of this query over the range at %s, past features.logSearch.queryMaxBytes (%s); narrow the time range or add label matchers",
			logsearch.ErrTooLarge, logsearch.Size(vol.Bytes), logsearch.Size(limit))
	}
	return &vol.Bytes, nil
}

// withEstimate adds the estimated bytes to an audit payload when they were asked.
func withEstimate(after json.RawMessage, estimated *int64) json.RawMessage {
	if estimated == nil {
		return after
	}
	var m map[string]interface{}
	if json.Unmarshal(after, &m) != nil || m == nil {
		return after
	}
	m["estimated_bytes"] = *estimated
	b, _ := json.Marshal(m)
	return b
}
