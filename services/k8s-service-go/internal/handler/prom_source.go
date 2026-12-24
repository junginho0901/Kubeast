package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// PromSourceFromQuery is the query pool's reading of the request's `source` for the metrics reads: the name of one of
// the cluster's registered metrics stores, which the reads under it go to (k8s.WithPromSource). A value that is no store
// name is a 400 (LogSourceFromQuery says it first), and a name the cluster has no metrics store of is a 404 that lists the
// ones it has: no other store answers a read that named one. A request with no source reads as before. Only the pool's
// routes take it, so the console's Prometheus reads never read any store but the cluster's default one.
func (h *Handler) PromSourceFromQuery(next http.Handler) http.Handler {
	return promSourceFromQuery(h.svc.PromSourceProblem, next)
}

// promSourceFromQuery is PromSourceFromQuery with the check of the name: why a read that names it finds no store.
func promSourceFromQuery(problem func(context.Context, string) error, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		source := r.URL.Query().Get("source")
		if source == "" {
			next.ServeHTTP(w, r)
			return
		}
		if err := cluster.ValidSourceName(source); err != nil {
			response.Error(w, http.StatusBadRequest, "source: "+err.Error())
			return
		}
		ctx := r.Context()
		if err := problem(ctx, source); err != nil {
			var missing *k8s.PromSourceMissingError
			if errors.As(err, &missing) {
				response.Error(w, http.StatusNotFound, err.Error())
				return
			}
			if errors.Is(err, k8s.ErrStoresUnreadable) {
				w.Header().Set("Retry-After", retryAfterBusy)
				response.Error(w, http.StatusServiceUnavailable, k8s.ErrStoresUnreadable.Error())
				return
			}
			response.InternalError(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(k8s.WithPromSource(ctx, source)))
	})
}

// RefuseStoreChoice is the console's metrics routes' answer to a read that names a store (?source=): a 400. Only the
// query pool reads a named store, and a request with a source reaches these routes only when the pool is off (the
// gateway sends /api/v1/obs/ to the pool while it is on), where it would be read from the default store under the
// name the person chose.
func RefuseStoreChoice(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("source") != "" {
			response.Error(w, http.StatusBadRequest, "source: choosing a metrics store needs modules.dashboards.queryPool")
			return
		}
		next.ServeHTTP(w, r)
	})
}
