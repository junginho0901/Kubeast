package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// LogSourceFromQuery carries the request's `source` query value (the name of one of the cluster's registered stores)
// and `store` language to the log reads under it: logsearch picks the store from them. A value that is no store name is
// a 400 before anything is read; a request with neither reads as before. Only the routes that read a log or trace store
// take it (carriesStoreSource): on the others `source` is something else — the engine of a Policy Reports row, the
// Resource Graph's relay or metrics — and is left to the handler.
func LogSourceFromQuery(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		source := q.Get("source")
		if source == "" || !carriesStoreSource(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		if err := cluster.ValidSourceName(source); err != nil {
			response.Error(w, http.StatusBadRequest, "source: "+err.Error())
			return
		}
		ctx := traces.WithSource(logsearch.WithSource(r.Context(), source), source)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// NamedStoreReadable refuses, after LogSourceFromQuery, a log or trace read that names one of the cluster's stores while
// they cannot be read (503): their names are not known then, and another store would answer it.
func (h *Handler) NamedStoreReadable(next http.Handler) http.Handler {
	return namedStoreReadable(h.svc.PromSourceProblem, next)
}

// namedStoreReadable is NamedStoreReadable with the check of a name: PromSourceProblem says ErrStoresUnreadable while
// the cluster's stores, of every signal, could not be listed.
func namedStoreReadable(problem func(context.Context, string) error, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if source := r.URL.Query().Get("source"); source != "" && carriesStoreSource(r.URL.Path) {
			if errors.Is(problem(r.Context(), source), k8s.ErrStoresUnreadable) {
				w.Header().Set("Retry-After", retryAfterBusy)
				response.Error(w, http.StatusServiceUnavailable, "the cluster's stores cannot be read now: try again shortly")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// carriesStoreSource says whether a route reads the log or trace store: the log search and trace routes, the narrowing
// (which reads both) and the connection check (which asks both stores' labels).
func carriesStoreSource(path string) bool {
	parts := strings.Split(strings.Trim(path, "/"), "/")
	for i := 0; i < len(parts); i++ {
		switch parts[i] {
		case "namespaces":
			i++ // the name after it is a namespace's, whatever it is called
		case "logsearch", "traces", "anomalies", "connection-check":
			return true
		}
	}
	return false
}

// storeFeature is one store as /cluster/features lists it.
func storeFeature(name, display, kind string, isDefault, shared, install, nodeGraph bool) map[string]interface{} {
	m := map[string]interface{}{"name": name, "kind": kind, "default": isDefault, "shared": shared, "nodeGraph": nodeGraph}
	if display != "" {
		m["displayName"] = display
	}
	if install {
		m["install"] = true
	}
	return m
}

// logNotConfigured answers a read that found no log store: a source the cluster does not have names the stores it has,
// to a person who may read there; anything else is the old answer.
func (h *Handler) logNotConfigured(w http.ResponseWriter, r *http.Request, id cluster.ID) {
	if err := h.logSearch.SourceProblem(r.Context(), string(id)); err != nil {
		if perr := h.requirePermissionForCluster(r, "resource.pod.read"); perr != nil {
			h.handleError(w, perr)
			return
		}
		sourceProblemAnswer(w, err)
		return
	}
	response.Error(w, http.StatusNotFound, "log search is not configured for this cluster")
}

// withSource adds the store a read asked for to its audit row's after, when it named one.
func withSource(r *http.Request, after json.RawMessage) json.RawMessage {
	source := logsearch.SourceName(r.Context())
	if source == "" {
		return after
	}
	var m map[string]interface{}
	if json.Unmarshal(after, &m) != nil || m == nil {
		m = map[string]interface{}{}
	}
	m["source"] = source
	b, _ := json.Marshal(m)
	return b
}

// sourceProblemAnswer answers a read that names a log or trace store it cannot be given: 404 for a name the cluster does
// not have, 503 with when to ask again while its settings or stores cannot be read.
func sourceProblemAnswer(w http.ResponseWriter, err error) {
	if errors.Is(err, logsearch.ErrNamesUnreadable) || errors.Is(err, logsearch.ErrStoresUnlisted) ||
		errors.Is(err, traces.ErrNamesUnreadable) || errors.Is(err, traces.ErrStoresUnlisted) {
		w.Header().Set("Retry-After", retryAfterBusy)
		response.Error(w, http.StatusServiceUnavailable, response.Public(err))
		return
	}
	response.Error(w, http.StatusNotFound, response.Public(err))
}
