package k8s

// The alert engine's reads of a target cluster and its metrics store. They go out as the engine's own identity
// (auth.WithAlertEngine), in the engine's process alone, and keep nothing: an evaluation reads the store itself or
// fails, so none of them uses the query cache or PrometheusQueryAt, which answer "no store" as no result.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

var (
	// ErrEngineNoStore: the cluster has no store to read: none, not the one named, one refused for being shared, or
	// metrics are off. Stores that could not be read are ErrStoresUnreadable instead.
	ErrEngineNoStore = errors.New("no metrics store to read")
	// ErrEngineOtherCluster: the expression names a cluster other than the rule's.
	ErrEngineOtherCluster = errors.New("the expression reads another cluster")
	// ErrEnginePartial: the store answered with part of the data.
	ErrEnginePartial = errors.New("partial response")
	// ErrEngineCaller: the read is not the alert engine's, so nothing was sent.
	ErrEngineCaller = errors.New("not a read of the alert engine")
	// ErrEngineOwner: no check of the rule's owner for this cluster came with the query.
	ErrEngineOwner = errors.New("the rule's owner was not checked for this cluster")
	// ErrEngineTooLarge: the answer holds more series or bytes than the read may take; none of it is used.
	ErrEngineTooLarge = errors.New("the answer is too large for a rule")
	// ErrEngineAnswer: what answered 200 does not say what a metrics store says to a rule's query.
	ErrEngineAnswer = errors.New("not a metrics store's answer to the query")
)

const (
	// EngineQueryMaxSeries is the series a rule's query may give unless its caller says otherwise.
	EngineQueryMaxSeries = 1000
	// EngineAnswerMaxBytes is what is taken of one answer: 2 KiB a series at the most series a rule may give, and the
	// engine reads several at once. The engine holds the labels of the series, with the rule's, to the same.
	EngineAnswerMaxBytes = 2 << 20
)

// engineReadLimit ends a read whose answer does not come whole, whatever time the caller gave it.
var engineReadLimit = PromReadLimit

// storeRefusal is a store's 400 or 422: it took the request and refused the expression, so it is ErrBadQuery and says
// nothing of whether the store answers.
type storeRefusal struct {
	status int
	text   string
}

func (e *storeRefusal) Error() string {
	return fmt.Sprintf("the metrics store refused the query (status %d): %s", e.status, e.text)
}

func (e *storeRefusal) Is(target error) bool { return target == ErrBadQuery }

func refusedExpression(status int) bool {
	return status == http.StatusBadRequest || status == http.StatusUnprocessableEntity
}

// enginePartialParams make a store that could answer with part of the data answer an error instead: Thanos reads the
// first, VictoriaMetrics Cluster the second.
const enginePartialParams = "&partial_response=false&deny_partial_response=1"

// EngineStore is what the engine limits one store's queries by.
type EngineStore struct {
	LimitKey   string // queries in flight are capped per this
	BreakerKey string // and failures counted per this
	Label      string // what metrics and messages call it
	External   bool
	// ClusterValue is this cluster's value on a store several clusters share, "" elsewhere.
	ClusterValue string
}

// EngineOwner is the answer of the check of a rule's owner (auth-service's owner grants) for one cluster.
type EngineOwner struct {
	ClusterID string
	Granted   bool
}

// engineBundle is the bundle of the cluster in ctx, for the engine's identity in the engine's process. Without
// impersonation a read would go out as the service account, so none is made.
func (s *Service) engineBundle(ctx context.Context) (*clientBundle, error) {
	id, _ := cluster.FromContext(ctx)
	p, ok := auth.FromContext(ctx)
	if !auth.AlertEngineProcess() || !impersonationEnabled || !ok || p.System != auth.SystemAlertEngine || id == "" || len(p.Perms[string(id)]) == 0 {
		return nil, ErrEngineCaller
	}
	return s.For(ctx, id)
}

// engineSource is where the engine reads the store named store ("" the cluster's default) of the cluster in ctx.
func (s *Service) engineSource(ctx context.Context, store string) (context.Context, *clientBundle, *promSource, error) {
	b, err := s.engineBundle(ctx)
	if err != nil {
		return ctx, nil, nil, err
	}
	return s.ruleSource(ctx, b, store)
}

// ruleSource is the store a rule reads of b's cluster, or why there is none: the same for the engine's reads and for the
// check a person's save makes.
func (s *Service) ruleSource(ctx context.Context, b *clientBundle, store string) (context.Context, *clientBundle, *promSource, error) {
	if !PrometheusFeatureEnabled() {
		return ctx, nil, nil, fmt.Errorf("%w: metrics are off", ErrEngineNoStore)
	}
	// Stores that could not be listed and no address from the cluster's own settings: a search of the cluster would
	// read something else than what is registered.
	if b.storesUnlisted && b.promExt == nil && b.promSvc == nil {
		return ctx, nil, nil, ErrStoresUnreadable
	}
	ctx = WithPromSource(ctx, store)
	if err := s.PromSourceProblem(ctx, store); err != nil {
		if errors.Is(err, ErrStoresUnreadable) {
			return ctx, nil, nil, err
		}
		return ctx, nil, nil, fmt.Errorf("%w: %w", ErrEngineNoStore, err)
	}
	src := s.getPromSource(ctx)
	switch {
	case src == nil:
		return ctx, nil, nil, ErrEngineNoStore
	case errors.Is(src.refused, cluster.ErrSharedStoreNoValue):
		return ctx, nil, nil, fmt.Errorf("%w: %w", ErrEngineNoStore, src.refused)
	case src.refused != nil:
		return ctx, nil, nil, src.refused
	case src.unapplied:
		// the console reads it with a warning; a rule has no reader to warn
		return ctx, nil, nil, fmt.Errorf("%w: %w", ErrEngineNoStore, ErrPrometheusServiceValue)
	}
	return ctx, b, src, nil
}

// StoreHasAlertRule reports whether the rules of the store of ctx's cluster hold an alerting rule of exactly this name.
func (s *Service) StoreHasAlertRule(ctx context.Context, store, name string) (bool, error) {
	list, err := s.PrometheusRules(WithPromSource(ctx, store), "alert", name)
	if err != nil {
		return false, err
	}
	// a rule of a shared store without a cluster label may alert for this cluster too
	if list.unlabelledNames[name] {
		return true, nil
	}
	for _, r := range list.Rules {
		if r.Name == name {
			return true, nil
		}
	}
	return false, nil
}

// EngineStore says which store a rule's queries go to, without asking it anything.
func (s *Service) EngineStore(ctx context.Context, store string) (EngineStore, error) {
	ctx, b, src, err := s.engineSource(ctx, store)
	if err != nil {
		return EngineStore{}, err
	}
	if src.ext != nil {
		addr := cluster.StoreAddr(src.ext.baseURL)
		return EngineStore{LimitKey: addr, BreakerKey: cluster.StoreKey(src.ext.baseURL, src.ext.tenant), Label: addr, External: true, ClusterValue: src.ext.labelValue}, nil
	}
	// through the API server's proxy the cluster is the store
	key := "cluster:" + string(b.id)
	return EngineStore{LimitKey: key, BreakerKey: key, Label: string(b.id)}, nil
}

// EngineStoreDelayed says whether the store named store is one that takes samples in late (VictoriaMetrics), which it
// asks the store's health text; known is false when the store gave none.
func (s *Service) EngineStoreDelayed(ctx context.Context, store string) (late, known bool) {
	ctx, _, src, err := s.engineSource(ctx, store)
	if err != nil {
		return false, false
	}
	body, ok := s.prometheusHealth(ctx, src)
	return ok && flavorOf(body) == "victoriametrics", ok
}

// EngineQuery runs expr as an instant query at ts on the store named store, for a rule whose owner was checked. It
// gives the store's series, a scalar answer as one without labels; an answer of any other kind is a failed read, and
// one of more than max series (EngineQueryMaxSeries for 0) is ErrEngineTooLarge, never a part of it.
func (s *Service) EngineQuery(ctx context.Context, owner EngineOwner, store, expr string, ts time.Time, max int) ([]PrometheusInstantSeries, error) {
	if max <= 0 {
		max = EngineQueryMaxSeries
	}
	ctx, b, src, err := s.engineSource(ctx, store)
	if err != nil {
		return nil, err
	}
	// an external store is read with Kubeast's own credentials, so no cluster RBAC stands in for this check
	if !owner.Granted || owner.ClusterID != string(b.id) {
		return nil, ErrEngineOwner
	}
	if _, err := promscope.Parser.ParseExpr(expr); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadQuery, err)
	}
	// scoped would replace another cluster's matcher with this one's, and the rule would judge what it did not ask
	if src.ext != nil && src.ext.labelValue != "" {
		if err := alertrules.CheckOtherCluster(expr, alertrules.ClusterScope{Label: src.ext.clusterLabelName(), Value: src.ext.labelValue}); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrEngineOtherCluster, err)
		}
	}
	if err := promExternalRead(ctx, src); err != nil {
		return nil, err
	}
	query, err := src.scoped(ctx, expr)
	if err != nil {
		return nil, err
	}
	path := "/api/v1/query?query=" + url.QueryEscape(query) + "&time=" + strconv.FormatInt(ts.Unix(), 10) + enginePartialParams
	ctx, cancel := context.WithTimeout(ctx, engineReadLimit)
	defer cancel()
	body, err := s.engineRead(withPromKind(ctx, src), b, src, path)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	series, warnings, err := readRuleAnswer(body, max)
	if err != nil {
		return nil, err
	}
	if len(warnings) > 0 {
		logStoreWarnings(b.id, path, warnings, time.Now())
	}
	return series, nil
}

// readRuleAnswer reads a store's answer to a rule's query. An answer that is not whole gives no series.
func readRuleAnswer(body io.Reader, max int) ([]PrometheusInstantSeries, []string, error) {
	limited := &io.LimitedReader{R: body, N: EngineAnswerMaxBytes + 1}
	var shape answerShape
	series, more, _, warnings, err := decodeAnswerCut(limited, max, nil, &shape, nil)
	switch {
	case limited.N <= 0:
		return nil, nil, fmt.Errorf("%w: more than %d MiB: keep fewer labels in the result, with sum by (…) for one", ErrEngineTooLarge, EngineAnswerMaxBytes>>20)
	case more > 0:
		return nil, nil, fmt.Errorf("%w: more than %d series: aggregate them, with sum by (…) for one", ErrEngineTooLarge, max)
	case errors.Is(err, ErrTooManySamples):
		return nil, nil, err
	case err != nil:
		if read := upstreamIfRead(err); errors.Is(read, ErrPrometheusUpstream) {
			return nil, nil, read
		}
		return nil, nil, fmt.Errorf("%w: %w: %v", ErrPrometheusUpstream, ErrEngineAnswer, err)
	// whatever answered is not a store's answer to a rule's query: reading it as no series, or as a value of 0, would
	// resolve or fire alerts
	case !shape.instant():
		return nil, nil, fmt.Errorf("%w: %w: it holds no vector or scalar result with every value readable", ErrPrometheusUpstream, ErrEngineAnswer)
	case slices.Contains(warnings, promPartialWarning):
		return nil, nil, ErrEnginePartial
	}
	// Prometheus and the stores like it start a remark on the expression "PromQL "; any other warning is a part of the
	// data it could not read (a remote read store, say), and an answer without it must not resolve what fires
	for _, w := range warnings {
		if !strings.HasPrefix(w, "PromQL ") {
			return nil, nil, fmt.Errorf("%w: the metrics store warned: %s", ErrEnginePartial, storeBody([]byte(w), 120))
		}
	}
	return series, warnings, nil
}

// engineRead opens the answer of one GET of the store, the engine's own each time; the caller closes it.
func (s *Service) engineRead(ctx context.Context, b *clientBundle, src *promSource, path string) (io.ReadCloser, error) {
	if src.ext != nil {
		resp, err := src.ext.send(ctx, path)
		if err != nil {
			return nil, fmt.Errorf("%w: prometheus request failed: %v", ErrPrometheusUpstream, err)
		}
		if resp.StatusCode != http.StatusOK {
			defer resp.Body.Close()
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
			if refusedExpression(resp.StatusCode) {
				return nil, &storeRefusal{resp.StatusCode, storeBody(body, 200)}
			}
			return nil, fmt.Errorf("%w: prometheus request failed (status %d): %s", ErrPrometheusUpstream, resp.StatusCode, storeBody(body, 200))
		}
		return resp.Body, nil
	}
	rc, err := proxyClient(b.clientset)
	if err != nil {
		return nil, err
	}
	body, a := proxyStream(ctx, rc, promProxyRequest(rc, src.proxy, path))
	switch {
	case a.err != nil && !a.cluster && refusedExpression(a.code):
		return nil, &storeRefusal{a.code, a.bodyText()}
	case a.err != nil:
		return nil, promProxyError(src.proxy, a)
	case a.code != http.StatusOK:
		body.Close()
		return nil, fmt.Errorf("%w: %w: status %d", ErrPrometheusUpstream, ErrEngineAnswer, a.code)
	}
	return body, nil
}

// EngineEventPageMaxBytes is the most one page of the engine's event list may take: the objects have no size of their
// own that the API server holds them to, short of what it stores at all.
const EngineEventPageMaxBytes = 32 << 20

var errEventsFull = errors.New("more events than asked for")

// EngineWarningEvents reads the Warning events of the cluster in ctx, every namespace, and gives each to keep, at most
// max of them; complete is false when the cluster holds more, and the read stops there. A page is decoded one event at
// a time, so what is held is what keep holds.
func (s *Service) EngineWarningEvents(ctx context.Context, max int, keep func(*corev1.Event)) (complete bool, err error) {
	b, err := s.engineBundle(ctx)
	if err != nil {
		return false, err
	}
	kept := 0
	each := func(e *corev1.Event) error {
		if kept >= max {
			return errEventsFull
		}
		kept++
		keep(e)
		return nil
	}
	opts := metav1.ListOptions{FieldSelector: "type=" + corev1.EventTypeWarning, Limit: eventPageSize}
	err = eachPage(ctx, opts, func(o metav1.ListOptions) (*corev1.EventList, error) {
		body, err := b.clientset.CoreV1().RESTClient().Get().Resource("events").VersionedParams(&o, scheme.ParameterCodec).
			SetHeader("Accept", "application/json").Stream(ctx)
		if err != nil {
			return nil, err
		}
		defer body.Close()
		meta, err := readEventPage(body, EngineEventPageMaxBytes, each)
		return &corev1.EventList{ListMeta: meta}, err
	}, func(*corev1.EventList) {})
	switch {
	case errors.Is(err, errEventsFull):
		return false, nil
	case err != nil:
		return false, err
	}
	return true, nil
}

// readEventPage decodes an EventList of at most most bytes, giving each event of it to each. A body that is not a whole
// event list is an error: read as fewer events it would resolve alerts.
func readEventPage(body io.Reader, most int64, each func(*corev1.Event) error) (metav1.ListMeta, error) {
	limited := &io.LimitedReader{R: body, N: most + 1}
	dec := json.NewDecoder(limited)
	var meta metav1.ListMeta
	items := false
	took := map[string]int64{} // bytes of each namespace's events, to say whose fill a page past the cap
	open := func(want json.Delim) error {
		t, err := dec.Token()
		if err == nil && t != want {
			err = fmt.Errorf("the answer is not a list of events")
		}
		return err
	}
	read := func() error {
		if err := open('{'); err != nil {
			return err
		}
		for dec.More() {
			key, err := dec.Token()
			if err != nil {
				return err
			}
			switch key {
			case "metadata":
				if err := dec.Decode(&meta); err != nil {
					return err
				}
			case "items":
				items = true
				t, err := dec.Token()
				if err != nil {
					return err
				}
				if t == nil {
					continue
				}
				if t != json.Delim('[') {
					return fmt.Errorf("the answer is not a list of events")
				}
				for dec.More() {
					var e corev1.Event
					before := dec.InputOffset()
					if err := dec.Decode(&e); err != nil {
						return err
					}
					took[e.Namespace] += dec.InputOffset() - before
					if err := each(&e); err != nil {
						return err
					}
				}
				if err := open(']'); err != nil {
					return err
				}
			default:
				var skipped json.RawMessage
				if err := dec.Decode(&skipped); err != nil {
					return err
				}
			}
		}
		if err := open('}'); err != nil {
			return err
		}
		if !items {
			return fmt.Errorf("the answer is not a list of events")
		}
		return nil
	}
	err := read()
	if limited.N <= 0 {
		of, much := "", int64(0)
		for ns, n := range took {
			if n > much || n == much && ns < of {
				of, much = ns, n
			}
		}
		if of != "" {
			of = ", most of what was read of it in namespace " + of
		}
		err = fmt.Errorf("%w: a page of the Warning events is more than %d MiB%s", ErrEngineTooLarge, most>>20, of)
	}
	return meta, err
}
