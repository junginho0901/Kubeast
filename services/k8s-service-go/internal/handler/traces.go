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

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// SetTraceStore turns on trace reads (chart features.traceStore).
func (h *Handler) SetTraceStore(s *traces.Store) { h.traceStore = s }

// traceStoreFeature is the /cluster/features entry for the cluster in ctx: the clusters
// with trace reads, and the kind of store that cluster reads when it is not Tempo.
func (h *Handler) traceStoreFeature(ctx context.Context) map[string]interface{} {
	if h.traceStore == nil {
		return map[string]interface{}{"enabled": false, "clusters": []string{}}
	}
	listCtx, unread := k8s.WithListMark(ctx)
	out := map[string]interface{}{"enabled": true, "clusters": h.traceStore.ClusterIDs(listCtx)}
	if unread() {
		out["clustersUnread"] = true
	}
	id, _ := cluster.FromContext(ctx)
	if kind := h.traceStore.Kind(ctx, string(id)); kind == traces.BackendJaeger || kind == traces.BackendVictoriaTraces {
		out["backend"] = kind
	}
	// The cluster's registered stores, by name; absent for a cluster that registered none, so its answer is as before.
	// nodeGraph says a node graph can be drawn from the cluster's traces (features.callGraph).
	// With the dashboards module off the list is not shown: only that module's pickers read it.
	if stores := h.traceStore.Stores(ctx, string(id)); len(stores) > 0 && h.ModuleOn("dashboards") {
		list := make([]map[string]interface{}, 0, len(stores))
		for _, s := range stores {
			list = append(list, storeFeature(s.Name, s.DisplayName, s.Kind, s.Default, s.Shared, s.Install, h.cfg.CallGraphEnabled))
		}
		out["stores"] = list
	}
	// namespaceAttribute: the resource attribute a screen filters this cluster's spans by namespace with. Left out where
	// the cluster's settings cannot be read, and with the dashboards module off (only its screens write such a query).
	if h.ModuleOn("dashboards") && (h.traceStore.NamesUnreadable == nil || !h.traceStore.NamesUnreadable(ctx, string(id))) {
		_, out["namespaceAttribute"], _ = h.traceStore.AttributesOf(ctx, string(id))
	}
	return out
}

// traceKind is the kind of trace store cluster id reads ("" = no trace store).
func (h *Handler) traceKind(ctx context.Context, id string) string {
	if h.traceStore == nil {
		return ""
	}
	return h.traceStore.Kind(ctx, id)
}

func (h *Handler) openTraceDoor(w http.ResponseWriter, r *http.Request, namespace, action string, prepare func() error, after func() json.RawMessage) bool {
	return h.openTraceDoorIn(w, r, namespace, action, prepare, after, nil)
}

// openTraceDoorIn is openTraceDoor with the query pool's part of the door (nil: none), as a log read's.
func (h *Handler) openTraceDoorIn(w http.ResponseWriter, r *http.Request, namespace, action string, prepare func() error, after func() json.RawMessage, pool *logDoorPool) bool {
	var limit int
	var source string
	if h.traceStore != nil {
		// a source this cluster does not have: neither "no trace store" nor the install's store answering in its name
		id, _ := cluster.FromContext(r.Context())
		if err := h.traceStore.SourceProblem(r.Context(), string(id)); err != nil {
			// the answer names the cluster's stores: only for a person who may read there
			if perr := h.requirePermissionForCluster(r, "resource.pod.read"); perr != nil {
				h.handleError(w, perr)
				return false
			}
			sourceProblemAnswer(w, err)
			return false
		}
		limit = h.traceStore.Config().PerUserPerMinute
		if stores := h.traceStore.Stores(r.Context(), string(id)); len(stores) > 1 {
			source = readTraceStore(r.Context(), stores)
		}
	}
	if !h.openReadDoorIn(w, r, readStore{h.traceStore, "trace store", "trace reads", limit}, namespace, action, prepare, after, pool) {
		return false // refused before any store was read
	}
	if source != "" {
		w.Header().Set(traceSourceHeader, source)
	}
	return true
}

// traceSourceHeader names the store a trace read was read from, on a cluster with two or more.
const traceSourceHeader = "X-Kubeast-Trace-Source"

// readTraceStore is the store the read names, else the first of stores: Stores lists the default first and then by name,
// which is the order a read picks in where no store is the default (its default was removed).
func readTraceStore(ctx context.Context, stores []traces.StoreInfo) string {
	if named := traces.SourceFrom(ctx); named != "" {
		return named
	}
	return stores[0].Name
}

// traceWindow reads start/end (RFC 3339) or since and checks them; optional
// leaves an empty window empty (a trace read by ID searches all the store holds).
func (h *Handler) traceWindow(r *http.Request, optional bool) (time.Time, time.Time, error) {
	q := r.URL.Query()
	var start, end time.Time
	for key, dst := range map[string]*time.Time{"start": &start, "end": &end} {
		if v := q.Get(key); v != "" {
			t, err := time.Parse(time.RFC3339Nano, v)
			if err != nil {
				return start, end, fmt.Errorf("%s must be RFC 3339", key)
			}
			*dst = t
		}
	}
	if v := q.Get("since"); v != "" {
		if q.Get("start") != "" {
			return start, end, fmt.Errorf("since and start are exclusive")
		}
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return start, end, fmt.Errorf("since must be a positive duration")
		}
		if end.IsZero() {
			end = time.Now()
		}
		start = end.Add(-d)
	}
	if optional && start.IsZero() && end.IsZero() {
		return start, end, nil
	}
	err := h.traceStore.Config().NormalizeRange(&start, &end, time.Now())
	return start, end, err
}

// traceReadStatus is the status for a failed trace read.
func traceReadStatus(err error) int {
	var se *traces.StoreError
	var missing *traces.SourceMissingError
	switch {
	case errors.As(err, &missing):
		return http.StatusNotFound
	case errors.Is(err, traces.ErrInvalidTraceQL), errors.Is(err, traces.ErrInvalidRequest):
		return http.StatusBadRequest
	case errors.As(err, &se) && se.Status == http.StatusBadRequest:
		return http.StatusBadRequest // the store could not run the query: the caller's to fix
	case errors.Is(err, traces.ErrServiceRefused):
		return http.StatusForbidden
	case errors.Is(err, traces.ErrNotServed), errors.Is(err, traces.ErrNotFound), errors.Is(err, traces.ErrNotConfigured), errors.Is(err, traces.ErrMetricsNotServed):
		return http.StatusNotFound
	case errors.Is(err, traces.ErrNamesUnreadable), errors.Is(err, traces.ErrStoresUnlisted):
		return http.StatusServiceUnavailable
	case errors.Is(err, traces.ErrTimeout):
		return http.StatusGatewayTimeout
	}
	return http.StatusBadGateway
}

// traceAudit is the after payload of a trace read: what was asked and sent and
// how much came back, never span contents.
func traceAudit(kind, query, effective string, start, end time.Time, counts map[string]interface{}) json.RawMessage {
	cut := func(s string, n int) string {
		if r := []rune(s); len(r) > n {
			return string(r[:n])
		}
		return s
	}
	after := map[string]interface{}{"kind": kind}
	if query != "" {
		after["traceql"] = cut(query, 1000)
	}
	if effective != "" {
		after["effective"] = cut(effective, 1200)
	}
	if !start.IsZero() {
		after["range_seconds"] = int64(end.Sub(start).Seconds())
	}
	for k, v := range counts {
		after[k] = v
	}
	b, _ := json.Marshal(after)
	return b
}

// traceRead runs one audited trace read: the door, the read, the audit row, the answer.
func (h *Handler) traceRead(w http.ResponseWriter, r *http.Request, namespace, kind string, prepare func() error, read func(sc traces.Scope, start, end time.Time) (interface{}, string, map[string]interface{}, error)) {
	h.traceReadIn(w, r, namespace, kind, prepare, read, nil)
}

// traceReadIn is traceRead with the query pool's options (p, nil: none): with NamespaceScope a grant limited to
// namespaces reads the spans of those of them the cluster lets it read pod logs in (traces.Scope.Namespaces, every
// filter asking one of them), and a read made for a dashboard the person may read takes the pool's log minute and its
// row is folded, as a log read's (QueryPool.forLogRead). Its row names those namespaces; nil answers as before.
func (h *Handler) traceReadIn(w http.ResponseWriter, r *http.Request, namespace, kind string, prepare func() error, read func(sc traces.Scope, start, end time.Time) (interface{}, string, map[string]interface{}, error), p *QueryPool) {
	id, _ := cluster.FromContext(r.Context())
	query := r.URL.Query().Get("q")
	var start, end time.Time
	var effective string
	var counts map[string]interface{}
	var scoped []string
	after := func() json.RawMessage {
		if len(scoped) > 0 {
			counts = withNamespaces(counts, scoped)
		}
		return traceAudit(kind, query, effective, start, end, counts)
	}
	wrapped := func() error {
		var err error
		if start, end, err = h.traceWindow(r, kind == "trace"); err != nil {
			return err
		}
		return prepare()
	}
	payload, _ := auth.FromContext(r.Context())
	door := p.door(func(ns []string) { scoped = ns }, func() logRead {
		where := scoped
		if namespace != "" {
			where = []string{namespace}
		}
		target := query
		if kind == "trace" {
			target = chi.URLParam(r, "traceID") + r.URL.Query().Get("id")
		}
		return logRead{person: payload.UserID, cluster: string(id), route: "traces " + kind, namespaces: where, query: target,
			start: start, end: end, limit: queryParamInt(r, "limit", 0)}
	})
	if !h.openTraceDoorIn(w, r, namespace, "k8s.traces.query", wrapped, after, door) {
		return
	}
	out, eff, c, rerr := read(traces.Scope{Cluster: string(id), Namespace: namespace, Namespaces: scoped}, start, end)
	effective, counts = eff, c
	outcome := "200"
	if rerr != nil {
		outcome = strconv.Itoa(traceReadStatus(rerr))
	}
	if werr := h.recordLogRead(r, p, door.readOf(), outcome, "k8s.traces.query", auditNamespace(namespace, scoped), rerr, after()); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}
	if rerr != nil {
		switch kind := h.traceKind(r.Context(), string(id)); {
		case !errors.Is(rerr, traces.ErrNotServed), strings.HasPrefix(rerr.Error(), "the trace store's Service "):
		case kind == traces.BackendVictoriaTraces:
			rerr = fmt.Errorf("this %w (VictoriaTraces's Tempo API does not serve this read)", rerr)
		case kind != traces.BackendJaeger:
			rerr = fmt.Errorf("this %w (Tempo's HTTP API at the configured URL?)", rerr)
		case rerr == traces.ErrNotServed: // a Jaeger reader's own reason stands as it is
			rerr = fmt.Errorf("this %w (Jaeger's query API does not serve this read)", rerr)
		}
		response.Error(w, traceReadStatus(rerr), response.Public(rerr))
		return
	}
	response.JSON(w, http.StatusOK, out)
}

func needQuery(r *http.Request) error {
	if strings.TrimSpace(r.URL.Query().Get("q")) == "" {
		return fmt.Errorf("q (TraceQL) is required")
	}
	return nil
}

// TraceSearchNamespace / TraceSearchAll handle GET /api/v1/[namespaces/{namespace}/]traces/search.
func (h *Handler) TraceSearchNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveTraceSearch(w, r, chi.URLParam(r, "namespace"))
}
func (h *Handler) TraceSearchAll(w http.ResponseWriter, r *http.Request) {
	h.serveTraceSearch(w, r, "")
}

func (h *Handler) serveTraceSearch(w http.ResponseWriter, r *http.Request, namespace string) {
	h.serveTraceSearchIn(w, r, namespace, nil)
}

// serveTraceSearchIn is serveTraceSearch with the query pool's options (p, nil: none).
func (h *Handler) serveTraceSearchIn(w http.ResponseWriter, r *http.Request, namespace string, p *QueryPool) {
	h.traceReadIn(w, r, namespace, "search", func() error { return needQuery(r) }, func(sc traces.Scope, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		res, err := h.traceStore.Search(r.Context(), sc, r.URL.Query().Get("q"), start, end, queryParamInt(r, "limit", 0), queryParamInt(r, "spss", 0))
		res.Namespaces = sc.Namespaces
		return res, res.EffectiveQuery, map[string]interface{}{"traces": len(res.Traces)}, err
	}, p)
}

// TraceMetricsNamespace / TraceMetricsAll handle GET …/traces/metrics (TraceQL metrics, ?step= seconds).
func (h *Handler) TraceMetricsNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveTraceMetrics(w, r, chi.URLParam(r, "namespace"))
}
func (h *Handler) TraceMetricsAll(w http.ResponseWriter, r *http.Request) {
	h.serveTraceMetrics(w, r, "")
}

func (h *Handler) serveTraceMetrics(w http.ResponseWriter, r *http.Request, namespace string) {
	h.serveTraceMetricsIn(w, r, namespace, nil)
}

// serveTraceMetricsIn is serveTraceMetrics with the query pool's options (p, nil: none): on the pool a store that
// serves no TraceQL metrics is said so in those words (traces.ErrMetricsNotServed).
func (h *Handler) serveTraceMetricsIn(w http.ResponseWriter, r *http.Request, namespace string, p *QueryPool) {
	h.traceReadIn(w, r, namespace, "metrics", func() error { return needQuery(r) }, func(sc traces.Scope, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		step := time.Duration(queryParamInt(r, "step", 0)) * time.Second
		res, err := h.traceStore.Metrics(r.Context(), sc, r.URL.Query().Get("q"), start, end, step)
		id, _ := cluster.FromContext(r.Context())
		if p != nil && h.traceKind(r.Context(), string(id)) == traces.BackendTempo && traces.MetricsNotServed(err) {
			err = traces.ErrMetricsNotServed
		}
		return res, res.EffectiveQuery, map[string]interface{}{"series": len(res.Series)}, err
	}, p)
}

// TraceCompareNamespace / TraceCompareAll handle GET …/traces/compare.
func (h *Handler) TraceCompareNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveTraceCompare(w, r, chi.URLParam(r, "namespace"))
}
func (h *Handler) TraceCompareAll(w http.ResponseWriter, r *http.Request) {
	h.serveTraceCompare(w, r, "")
}

func (h *Handler) serveTraceCompare(w http.ResponseWriter, r *http.Request, namespace string) {
	h.traceRead(w, r, namespace, "compare", func() error { return needQuery(r) }, func(sc traces.Scope, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		res, err := h.traceStore.Compare(r.Context(), sc, r.URL.Query().Get("q"), start, end, queryParamInt(r, "limit", 0), queryParamInt(r, "per_group", 0))
		return res, res.EffectiveQuery, map[string]interface{}{"traces": res.Traces}, err
	})
}

// TraceGetNamespace / TraceGetAll handle GET …/traces/trace/{traceID}: the
// trace's spans in the caller's cluster (and namespace) only.
func (h *Handler) TraceGetNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveTraceGet(w, r, chi.URLParam(r, "namespace"))
}
func (h *Handler) TraceGetAll(w http.ResponseWriter, r *http.Request) { h.serveTraceGet(w, r, "") }

// TraceGetByQuery handles GET /api/v1/traces/trace?id=<traceID>: TraceGetAll with the ID in the query, the path the
// dashboards' traces panel reads through the gateway's /api/v1/obs/ (whose locations are whole paths), on the query pool
// and, with the pool off, here.
func (h *Handler) TraceGetByQuery(w http.ResponseWriter, r *http.Request) {
	h.serveTraceGetIn(w, r, "", r.URL.Query().Get("id"), nil)
}

func (h *Handler) serveTraceGet(w http.ResponseWriter, r *http.Request, namespace string) {
	h.serveTraceGetIn(w, r, namespace, chi.URLParam(r, "traceID"), nil)
}

// serveTraceGetIn is serveTraceGet of traceID with the query pool's options (p, nil: none): on the pool the answer's
// span attributes are held to poolTraceAttributeBytes (traces.TraceResult.HoldAttributes).
func (h *Handler) serveTraceGetIn(w http.ResponseWriter, r *http.Request, namespace, traceID string, p *QueryPool) {
	// ?spans= asks for more of a long trace than the 300 of the default (at most traces.MaxTraceSpansAsked); anything else is a 400
	spans := traces.MaxTraceSpans
	var spansErr error
	if v := r.URL.Query().Get("spans"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			spansErr = fmt.Errorf("%w: spans is a number from 1 to %d", traces.ErrInvalidRequest, traces.MaxTraceSpansAsked)
		} else if spansErr = traces.CheckSpanCount(n); spansErr == nil {
			spans = n
		}
	}
	h.traceReadIn(w, r, namespace, "trace", func() error {
		if err := traces.CheckTraceID(traceID); err != nil {
			return err
		}
		return spansErr
	}, func(sc traces.Scope, start, end time.Time) (interface{}, string, map[string]interface{}, error) {
		res, err := h.traceStore.TraceSpans(r.Context(), sc, traceID, start, end, spans)
		counts := map[string]interface{}{"trace_id": traceID, "spans": len(res.Spans), "hidden": res.Hidden}
		if p != nil && err == nil {
			res.HoldAttributes(poolTraceValueBytes, poolTraceAttributeBytes)
			if res.AttributesCut > 0 {
				counts["attributes_cut"] = res.AttributesCut
			}
		}
		return res, "", counts, err
	}, p)
}

// TraceTagsNamespace / TraceTagsAll handle GET …/traces/tags: attribute names
// by scope (?scope=), or one attribute's values (?tag=), on the caller's
// spans. Names and values are not span contents, so the read is not audited.
func (h *Handler) TraceTagsNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveTraceTags(w, r, chi.URLParam(r, "namespace"))
}
func (h *Handler) TraceTagsAll(w http.ResponseWriter, r *http.Request) { h.serveTraceTags(w, r, "") }

func (h *Handler) serveTraceTags(w http.ResponseWriter, r *http.Request, namespace string) {
	id, _ := cluster.FromContext(r.Context())
	var start, end time.Time
	prepare := func() (err error) {
		start, end, err = h.traceWindow(r, false)
		return err
	}
	if !h.openTraceDoor(w, r, namespace, "", prepare, nil) {
		return
	}
	q := r.URL.Query()
	res, err := h.traceStore.Tags(r.Context(), traces.Scope{Cluster: string(id), Namespace: namespace}, q.Get("scope"), q.Get("tag"), start, end)
	if err != nil {
		if errors.Is(err, traces.ErrNotServed) && h.traceKind(r.Context(), string(id)) != traces.BackendJaeger {
			err = fmt.Errorf("attribute lists %w", err)
		}
		response.Error(w, traceReadStatus(err), response.Public(err))
		return
	}
	if q.Get("fixed") != "1" {
		res.FixedList = false
	}
	response.JSON(w, http.StatusOK, res)
}
