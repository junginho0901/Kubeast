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

// LogQLNamespace handles GET /api/v1/namespaces/{namespace}/logsearch/query.
func (h *Handler) LogQLNamespace(w http.ResponseWriter, r *http.Request) {
	h.serveLogQL(w, r, chi.URLParam(r, "namespace"), nil)
}

// LogQLAll handles GET /api/v1/logsearch/query (/api/v1/cluster/logsearch/query
// at the gateway) — every namespace, for a grant not limited to namespaces.
func (h *Handler) LogQLAll(w http.ResponseWriter, r *http.Request) {
	h.serveLogQL(w, r, "", nil)
}

// serveLogQL runs a LogQL query a person wrote (features.logSearch.logql) on
// the request's cluster, behind the structured search's door: resource.pod.read,
// get pods/log as the user, the per-user rate, the audit. The cluster and
// namespace matchers are added to every stream selector before it leaves, so
// the query reads no more than a structured search would. p is the query
// pool's options (nil everywhere else): a grant limited to namespaces reads
// them with NamespaceScope (each one the cluster lets it read pod logs in),
// the pool's own minute, and the rows folded (QueryPool).
func (h *Handler) serveLogQL(w http.ResponseWriter, r *http.Request, namespace string, p *QueryPool) {
	id, _ := cluster.FromContext(r.Context())
	if h.logSearch == nil || !h.logSearch.Config().LogQLEnabled {
		response.Error(w, http.StatusNotFound, "LogQL queries are off (features.logSearch.logql)")
		return
	}
	if !h.logSearch.Configured(r.Context(), string(id)) {
		h.logNotConfigured(w, r, id)
		return
	}
	if err := h.requirePermissionForCluster(r, "resource.pod.read"); err != nil {
		h.handleError(w, err)
		return
	}
	payload, _ := auth.FromContext(r.Context())
	var scoped []string
	if namespace == "" && len(payload.Namespaces[string(id)]) > 0 {
		var ok bool
		if scoped, ok = p.logScope(w, r, payload.Namespaces[string(id)], "your grant on this cluster is limited to namespaces: query one of them ("+strings.Join(payload.Namespaces[string(id)], ", ")+")"); !ok {
			return
		}
	}

	// the range, limit and direction are read the way a structured search's are
	base, err := logSearchRequest(r, string(id), namespace)
	req := logsearch.QueryRequest{Cluster: string(id), Namespace: namespace, Query: r.URL.Query().Get("q"), Start: base.Start, End: base.End, Limit: base.Limit, Forward: base.Forward, Sources: queryParamBool(r, "sources", false), HiddenNamespace: h.hiddenLogNamespace(r, namespace), Namespaces: scoped}
	if err == nil {
		err = h.logSearch.Config().NormalizeRange(&req.Start, &req.End, &req.Limit, time.Now())
	}
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	read := logRead{person: payload.UserID, cluster: string(id), route: "query", namespaces: scoped, query: req.Query,
		start: req.Start, end: req.End, limit: req.Limit, forward: req.Forward}
	if namespace != "" {
		read.namespaces = []string{namespace}
	}

	asked := req
	allowed, err := h.mayReadLogsOf(r.Context(), namespace, &req)
	if err != nil {
		h.handleError(w, err)
		return
	}
	if !allowed {
		denied := fmt.Errorf("forbidden: the cluster does not let you read pod logs in %s", namespacesOrAll(namespace, asked.Namespaces))
		_ = h.recordLogRead(r, p, read, "denied", "k8s.pod.logs.logql", auditNamespace(namespace, asked.Namespaces), denied, logQLAudit(asked, nil))
		response.Error(w, http.StatusForbidden, denied.Error())
		return
	}
	where := auditNamespace(namespace, req.Namespaces)
	if handled, limited, retry := p.takeLog(payload.UserID); handled && limited != nil {
		_ = h.recordLogRead(r, p, read, "limited", "k8s.pod.logs.logql", where, limited, logQLAudit(req, nil))
		w.Header().Set("Retry-After", strconv.Itoa(retry))
		response.Error(w, http.StatusTooManyRequests, limited.Error())
		return
	} else if !handled && !h.logSearch.Allow(payload.UserID) {
		limited := fmt.Errorf("too many log searches: %d per minute", h.logSearch.Config().PerUserPerMinute)
		_ = h.recordLogRead(r, p, read, "limited", "k8s.pod.logs.logql", where, limited, logQLAudit(req, nil))
		response.Error(w, http.StatusTooManyRequests, limited.Error())
		return
	}
	if rerr := h.auditReady(r); rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}

	res, qerr := h.logSearch.Query(r.Context(), req)
	status := http.StatusOK
	if qerr != nil {
		status = http.StatusBadGateway
		var se *logsearch.StoreError
		switch {
		case errors.As(qerr, &se) && se.NotRun:
			status = http.StatusBadRequest
		case errors.Is(qerr, logsearch.ErrInvalidLogQL), errors.Is(qerr, logsearch.ErrNotLogQuery):
			status = http.StatusBadRequest
		case errors.Is(qerr, logsearch.ErrTimeout):
			status = http.StatusGatewayTimeout
		}
		status = logAnswerStatus(status, qerr)
	}
	if werr := h.recordLogRead(r, p, read, strconv.Itoa(status), "k8s.pod.logs.logql", where, qerr, logQLAudit(req, &res)); werr != nil {
		h.refuseUnaudited(w, r, werr)
		return
	}
	if qerr != nil {
		logStoreError(w, status, qerr)
		return
	}
	response.JSON(w, http.StatusOK, res)
}

// mayReadLogsOf says whether the cluster lets the caller read pod logs where req reads (get pods/log, as the user): in
// namespace, or every namespace when it is empty — or, for a read held to req.Namespaces, in each of them, keeping in
// req those it does and refusing when none is left.
func (h *Handler) mayReadLogsOf(ctx context.Context, namespace string, req *logsearch.QueryRequest) (bool, error) {
	if namespace != "" || len(req.Namespaces) == 0 {
		return h.canReadPodLogs(ctx, namespace)
	}
	kept, err := h.podLogNamespaces(ctx, req.Namespaces)
	if err != nil {
		return false, err
	}
	req.Namespaces = kept
	return len(kept) > 0, nil
}

// namespacesOrAll is namespaceOrAll for a read held to namespaces too.
func namespacesOrAll(namespace string, namespaces []string) string {
	if namespace == "" && len(namespaces) > 0 {
		return "namespaces " + strings.Join(namespaces, ", ")
	}
	return namespaceOrAll(namespace)
}

// logQLAudit is the after payload: the query as written and as sent, the
// range and how much came back, never the lines.
func logQLAudit(req logsearch.QueryRequest, res *logsearch.Result) json.RawMessage {
	cut := func(s string, n int) string {
		if r := []rune(s); len(r) > n {
			return string(r[:n])
		}
		return s
	}
	after := map[string]interface{}{
		"logql": cut(req.Query, 1000), "range_seconds": int64(req.End.Sub(req.Start).Seconds()), "limit": req.Limit,
	}
	if len(req.Namespaces) > 0 {
		after["namespaces"] = req.Namespaces
	}
	if res != nil {
		if res.EffectiveQuery != "" {
			after["effective"] = cut(res.EffectiveQuery, 1200)
		}
		after["lines"] = len(res.Lines)
		after["truncated"] = res.Truncated
		after["bytes"] = res.Bytes
	}
	b, _ := json.Marshal(after)
	return b
}
