package handler

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// SharedListSwitch is the shared live lists' switch as this server reads it now (sharedwatch.Sync).
type SharedListSwitch interface {
	Now() *sharedwatch.Snapshot
}

// SetSharedListReads turns on the list reads read once for everyone (features.sharedWatch.listReads), under sw.
func (h *Handler) SetSharedListReads(sw SharedListSwitch) { h.listReads = sw }

// ListShare is what a list route reads, as the shared list reads know it: Kind is the resource of sharedwatch.Kinds
// whose switch it follows and the person is asked about, Group its API group.
type ListShare struct {
	Kind  string
	Group string
}

// The results and the reasons kubeast_shared_list_reads_total counts a list read by.
const (
	listRan        = "ran"         // answered by the one read its request started
	listJoined     = "joined"      // answered by the one read another request started
	listPersonPath = "person_path" // read as the person, as with listReads off
	listOff        = "off"         // the switch turns the kind's sharing off now
	listQuery      = "query"       // the query asks for more than the plain list (a selector, a page, usage)
	listAlone      = "alone"       // no one else was reading it: the person reads it themselves
	listFailed     = "failed"      // the one read did not answer 200
)

var sharedListReads = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name: "kubeast_shared_list_reads_total",
	Help: "List screen reads with features.sharedWatch.listReads on, by whether one read as kubeast:cache answered them " +
		"(ran, joined) or the person read it themselves (person_path), and why.",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"result", "reason"})

// SharedListCollectors are the shared list reads' counts, for the service's registry.
func SharedListCollectors() []prometheus.Collector { return []prometheus.Collector{sharedListReads} }

func countListRead(result, reason string) { sharedListReads.WithLabelValues(result, reason).Inc() }

// errListReadFailed is a one read that did not answer 200: each of those who waited for it reads as themselves.
var errListReadFailed = errors.New("the shared list read did not answer 200")

// plainList says whether a list read asks for the list and nothing else: the cluster (ClusterMiddleware's) and
// force_refresh, which the list handlers do not read, and no other parameter (a selector, a page, a list's usage).
func plainList(q url.Values) bool {
	for k := range q {
		if k != "cluster" && k != "force_refresh" {
			return false
		}
	}
	return true
}

// answerStatus is w keeping the status the handler answered with.
type answerStatus struct {
	http.ResponseWriter
	code int
}

func (a *answerStatus) WriteHeader(code int) {
	if a.code == 0 {
		a.code = code
	}
	a.ResponseWriter.WriteHeader(code)
}

func (a *answerStatus) Write(b []byte) (int, error) {
	if a.code == 0 {
		a.code = http.StatusOK
	}
	return a.ResponseWriter.Write(b)
}

func (a *answerStatus) Flush() {
	if f, ok := a.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (a *answerStatus) Unwrap() http.ResponseWriter { return a.ResponseWriter }

// SharedList answers a list screen's read of share's kind with one read of it as kubeast:cache for everyone asking the
// same list of the same cluster at the same moment who may list it: with features.sharedWatch.listReads on and the
// kind's live lists sharing a watch now, a plain list (no parameter but cluster and force_refresh), and the person let in by
// k8s.SharedListAccess (asked as themselves, a grant reaching the whole cluster for a list of every namespace or of a
// kind of no namespace). A read started before a person asked does not answer them (flight.Group), a person with no
// read to wait for reads as themselves, and a read that did not answer 200 leaves everyone who waited to read as
// themselves; a 403 to such a person's own read drops the answer kept that let them in (k8s.ForgetSharedListAccess), so
// their next read asks the cluster again instead of joining a shared read on it. The answer is the handler's own bytes, which hold nothing of who asked: only handlers whose rows are the
// objects alone and that read the cluster through the clientset or the list-only dynamic client are wrapped (internal/routes sharedListRoutes). With
// listReads off nothing here runs.
func (h *Handler) SharedList(share ListShare, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if h.listReads == nil {
			next(w, r)
			return
		}
		id, _ := cluster.FromContext(r.Context())
		if !h.listReads.Now().SharesListReads(string(id), share.Kind) {
			countListRead(listPersonPath, listOff)
			next(w, r)
			return
		}
		query := r.URL.Query()
		if !plainList(query) {
			countListRead(listPersonPath, listQuery)
			next(w, r)
			return
		}
		namespace := chi.URLParam(r, "namespace")
		if why := h.svc.SharedListAccess(r.Context(), share.Group, share.Kind, namespace); why != "" {
			countListRead(listPersonPath, why)
			next(w, r)
			return
		}
		// the person's own read of the list let in: a 403 is the cluster's no, which the kept answer then no longer is
		readAsPerson := func() {
			status := &answerStatus{ResponseWriter: w}
			next(status, r)
			if status.code == http.StatusForbidden {
				h.svc.ForgetSharedListAccess(r.Context(), share.Group, share.Kind, namespace)
			}
		}
		own := r.Clone(withOwnRoute(r.Context()))
		own.Body = http.NoBody
		answer, joined, err := h.sharedLists.DoOr(own.Context(), h.sharedListKey(id, r.URL.Path, query),
			func() (*sharedAnswer, error) {
				countListRead(listPersonPath, listAlone)
				readAsPerson()
				return nil, nil
			},
			h.readShared(own, next))
		switch {
		case err != nil && r.Context().Err() != nil:
			// the person left while waiting
		case err != nil:
			countListRead(listPersonPath, listFailed)
			readAsPerson()
		case answer != nil:
			result := listRan
			if joined {
				result = listJoined
			}
			countListRead(result, "")
			accesstrail.Cached(r.Context(), "the list read once as kubeast:cache for everyone who may list it")
			answer.writeTo(w, r)
		}
	}
}

// sharedListKey is the one read's key: the cluster, the list's path and, with the first rows off, the query. A plain
// list holds no parameter but cluster, which the key holds as the cluster ClusterMiddleware resolved, and force_refresh,
// which no list handler reads; with the first rows on the key leaves the query out, so the screens' reads of a list and
// the live lists' first rows of it (firstRowsReader, which has no query) wait for one read.
func (h *Handler) sharedListKey(id cluster.ID, path string, query url.Values) string {
	if h.firstRowsOn {
		return string(id) + "|" + path
	}
	return string(id) + "|" + path + "?" + query.Encode()
}

// readShared is the one read of a list as kubeast:cache that those asking it at one moment are answered by: next run once
// on req as SharedListReader reads, its route its own (the route req holds, set on the read's context, whoever's context
// that is). started is when it began. A run that does not answer 200 is errListReadFailed, which leaves each who waited
// to read as themselves.
func (h *Handler) readShared(req *http.Request, next http.HandlerFunc) func(context.Context) (*sharedAnswer, error) {
	route := chi.RouteContext(req.Context())
	return func(ctx context.Context) (*sharedAnswer, error) {
		a := &sharedAnswer{header: http.Header{}, started: time.Now()}
		if route != nil {
			ctx = context.WithValue(ctx, chi.RouteCtxKey, route)
		}
		next(a, req.WithContext(h.svc.SharedListReader(ctx)))
		a.WriteHeader(http.StatusOK)
		if a.status != http.StatusOK {
			return nil, errListReadFailed
		}
		return a, nil
	}
}
