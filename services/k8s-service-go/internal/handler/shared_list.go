package handler

import (
	"context"
	"errors"
	"net/http"
	"net/url"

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

// SharedList answers a list screen's read of share's kind with one read of it as kubeast:cache for everyone asking the
// same list of the same cluster at the same moment who may list it: with features.sharedWatch.listReads on and the
// kind's live lists sharing a watch now, a plain list (no parameter but cluster and force_refresh), and the person let in by
// k8s.SharedListAccess (asked as themselves, a grant reaching the whole cluster for a list of every namespace or of a
// kind of no namespace). A read started before a person asked does not answer them (flight.Group), a person with no
// read to wait for reads as themselves, and a read that did not answer 200 leaves everyone who waited to read as
// themselves. The answer is the handler's own bytes, which hold nothing of who asked: only handlers whose rows are the
// objects alone and that read the cluster through the clientset are wrapped (internal/routes sharedListRoutes). With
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
		if why := h.svc.SharedListAccess(r.Context(), share.Group, share.Kind, chi.URLParam(r, "namespace")); why != "" {
			countListRead(listPersonPath, why)
			next(w, r)
			return
		}
		own := r.Clone(withOwnRoute(r.Context()))
		own.Body = http.NoBody
		answer, joined, err := h.sharedLists.DoOr(own.Context(), string(id)+"|"+r.URL.Path+"?"+query.Encode(),
			func() (*sharedAnswer, error) {
				countListRead(listPersonPath, listAlone)
				next(w, r)
				return nil, nil
			},
			func(ctx context.Context) (*sharedAnswer, error) {
				a := &sharedAnswer{header: http.Header{}}
				next(a, own.WithContext(h.svc.SharedListReader(ctx)))
				a.WriteHeader(http.StatusOK)
				if a.status != http.StatusOK {
					return nil, errListReadFailed
				}
				return a, nil
			})
		switch {
		case err != nil && r.Context().Err() != nil:
			// the person left while waiting
		case err != nil:
			countListRead(listPersonPath, listFailed)
			next(w, r)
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
