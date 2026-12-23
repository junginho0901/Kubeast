package handler

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The links one click asks of the pool's GET /api/v1/logsearch/status with ?link= (the screen's span actions and the
// pod drawer's Traces, and the AI's dashboards_signal_links): lines is the cluster's links as the logs panels read them,
// without the log store's health read; spanToLogs, spanToMetrics, spanToPod and podToTraces one link of the span or the
// pod the query names. A link carries no data: the screen opens its target, which reads again as the person through the
// same routes. Nothing is read for a kind that is off; the log store's label names (spanToLogs) and the span metric names
// (spanToMetrics) are each read once a while for a cluster and kept (linkNames), never once a span; the rest are checks
// of the person's grant and the cluster's answer whether they may read pod logs there. Reads: no audit row.
const (
	linkLines = "lines"
	// labelNamesTTL is how long a cluster's log store label names stand: they change with what collects the logs.
	labelNamesTTL = time.Minute
	// spanMetricNamesTTL is how long a cluster's span metric names stand.
	spanMetricNamesTTL = 5 * time.Minute
	// labelNamesWindow is the time the label names are read over: Loki answers names from its index for the range asked.
	labelNamesWindow = time.Hour
	// linkNamesWait bounds a read of names made for everyone waiting on it.
	linkNamesWait     = 15 * time.Second
	maxLinkAttributes = 32
	maxLinkValue      = 512
	maxSpanDuration   = 24 * time.Hour
)

// serveLink answers ?link=kind.
func (p *QueryPool) serveLink(w http.ResponseWriter, r *http.Request, kind string) {
	id, _ := cluster.FromContext(r.Context())
	cfg, auto := p.opts.SignalLinks, p.h.autoLinkRules(r.Context(), string(id))
	stores := p.h.linkStores(r.Context(), string(id))
	if kind == linkLines {
		response.JSON(w, http.StatusOK, map[string]interface{}{"signalLinks": cfg.For(string(id), auto, stores)})
		return
	}
	var a signallinks.Answer
	switch kind {
	case signallinks.KindSpanToLogs, signallinks.KindSpanToMetrics, signallinks.KindSpanToPod:
		s, err := spanOfLink(r, kind != signallinks.KindSpanToPod)
		if err != nil {
			response.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		var ch signallinks.Checks
		if cfg.Off(kind, string(id), auto, stores) == "" {
			ch = p.spanChecks(r, string(id), kind, cfg, auto, stores, s)
		}
		switch kind {
		case signallinks.KindSpanToLogs:
			a = cfg.SpanToLogs(string(id), auto, stores, s, ch)
		case signallinks.KindSpanToMetrics:
			a = cfg.SpanToMetrics(string(id), auto, stores, s, ch)
		default:
			a = cfg.SpanToPod(string(id), auto, stores, s, ch)
		}
	case signallinks.KindPodToTraces:
		pod, err := podOfLink(r)
		if err != nil {
			response.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		var ch signallinks.Checks
		if cfg.Off(kind, string(id), auto, stores) == "" {
			ch.Traces = p.traceReadsOf(r, string(id), stores, pod.Namespace)
		}
		a = cfg.PodToTraces(string(id), auto, stores, pod, ch)
	default:
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("link must be %s, %s, %s, %s or %s (got %q)", linkLines,
			signallinks.KindSpanToLogs, signallinks.KindSpanToMetrics, signallinks.KindSpanToPod, signallinks.KindPodToTraces, kind))
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"link": a})
}

// spanOfLink reads a span from the query: traceId, spanId, name, service, namespace, pod, start (RFC 3339) with end
// (RFC 3339) or durationMs, and attr, repeated, each <attribute>=<value>. timed: start is required.
func spanOfLink(r *http.Request, timed bool) (signallinks.Span, error) {
	q := r.URL.Query()
	s := signallinks.Span{TraceID: q.Get("traceId"), SpanID: q.Get("spanId"), Name: q.Get("name"), Service: q.Get("service"),
		Namespace: q.Get("namespace"), Pod: q.Get("pod")}
	for name, v := range map[string]string{"traceId": s.TraceID, "spanId": s.SpanID, "name": s.Name, "service": s.Service, "namespace": s.Namespace, "pod": s.Pod} {
		if len(v) > maxLinkValue {
			return s, fmt.Errorf("%s is longer than %d bytes", name, maxLinkValue)
		}
	}
	if v := q.Get("start"); v != "" || timed {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return s, fmt.Errorf("start must be RFC 3339 (the span's start)")
		}
		s.Start, s.End = t, t
	}
	switch end, ms := q.Get("end"), q.Get("durationMs"); {
	case end != "" && ms != "":
		return s, fmt.Errorf("end and durationMs are exclusive")
	case end != "":
		t, err := time.Parse(time.RFC3339Nano, end)
		if err != nil || t.Before(s.Start) {
			return s, fmt.Errorf("end must be RFC 3339, not before start")
		}
		s.End = t
	case ms != "":
		d, err := strconv.ParseFloat(ms, 64)
		if err != nil || d < 0 || d > float64(maxSpanDuration/time.Millisecond) {
			return s, fmt.Errorf("durationMs must be a number of milliseconds from 0 to %d", maxSpanDuration/time.Millisecond)
		}
		s.End = s.Start.Add(time.Duration(d * float64(time.Millisecond)))
	}
	if s.End.Sub(s.Start) > maxSpanDuration {
		return s, fmt.Errorf("a span of more than %s", maxSpanDuration)
	}
	attrs := q["attr"]
	if len(attrs) > maxLinkAttributes {
		return s, fmt.Errorf("at most %d attr", maxLinkAttributes)
	}
	for _, kv := range attrs {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || k == "" || len(k) > 255 || len(v) > maxLinkValue || strings.ContainsAny(k, " \t\r\n\"{}") {
			return s, fmt.Errorf("attr must be <attribute>=<value> (got %q)", cutText(kv, 80))
		}
		if s.Attributes == nil {
			s.Attributes = map[string]string{}
		}
		s.Attributes[k] = v
	}
	return s, nil
}

// podOfLink reads a pod from the query: namespace, pod and service.
func podOfLink(r *http.Request) (signallinks.Pod, error) {
	q := r.URL.Query()
	p := signallinks.Pod{Namespace: q.Get("namespace"), Name: q.Get("pod"), Service: q.Get("service")}
	for name, v := range map[string]string{"namespace": p.Namespace, "pod": p.Name, "service": p.Service} {
		if len(v) > maxLinkValue {
			return p, fmt.Errorf("%s is longer than %d bytes", name, maxLinkValue)
		}
	}
	return p, nil
}

func cutText(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}

// spanChecks are the checks of one span's link of kind, made on that click only.
func (p *QueryPool) spanChecks(r *http.Request, id, kind string, cfg signallinks.Config, auto signallinks.Auto, stores signallinks.Stores, s signallinks.Span) signallinks.Checks {
	var ch signallinks.Checks
	switch kind {
	case signallinks.KindSpanToLogs:
		if ch.Logs = p.logReadsOf(r, id, s.Namespace); ch.Logs != "" || !cfg.LogLabelsNeeded(id, auto, stores, s) {
			return ch
		}
		// the names are kept for the readers of one scope: every reader of the whole cluster shares them, a grant limited
		// to namespaces shares them with the same namespaces only
		grant := scopeOfGrant(r, id)
		names, err := p.linkNames.get(r.Context(), "labels\x00"+id+"\x00"+strings.Join(grant, ","), labelNamesTTL, func(ctx context.Context) ([]string, error) {
			end := time.Now()
			res, err := p.h.logSearch.Labels(ctx, logsearch.LabelsRequest{Cluster: id, Start: end.Add(-labelNamesWindow), End: end, HiddenNamespace: p.h.cfg.NodeShellNamespace, Namespaces: grant})
			return res.Values, err
		})
		if err != nil {
			ch.Logs = "the log store's label names could not be read (" + response.Public(err) + "), and no link is made without them"
			return ch
		}
		ch.LogLabels = map[string]bool{}
		for _, n := range names {
			ch.LogLabels[n] = true
		}
	case signallinks.KindSpanToMetrics:
		ch.Traces = p.traceReadsOf(r, id, stores, s.Namespace)
		var scope []string
		ch.Metrics, scope = p.promReadsOf(r, id, s.Namespace)
		if ch.Metrics == "" && s.Service != "" {
			key := "spanmetrics\x00" + id + "\x00" + k8s.PromSourceName(r.Context()) + "\x00" + strings.Join(scope, ",")
			names, err := p.linkNames.get(r.Context(), key, spanMetricNamesTTL, func(ctx context.Context) ([]string, error) {
				if len(scope) > 0 {
					ctx = k8s.WithPromNamespaces(ctx, scope)
				}
				infos, _, err := p.h.svc.PrometheusMetricNames(ctx, "traces_span", 50)
				out := make([]string, 0, len(infos))
				for _, i := range infos {
					out = append(out, i.Name)
				}
				return out, err
			})
			if err == nil {
				ch.SpanMetrics = names
			}
		}
	case signallinks.KindSpanToPod:
		ch.Pod = outsideGrant(r, id, s.Namespace)
	}
	return ch
}

// scopeOfGrant are the namespaces a grant limited to namespaces holds on the cluster, sorted (none for the whole
// cluster's grant).
func scopeOfGrant(r *http.Request, id string) []string {
	payload, _ := auth.FromContext(r.Context())
	names := append([]string(nil), payload.Namespaces[id]...)
	sort.Strings(names)
	return names
}

// outsideGrant is why a namespace is not the person's on a grant limited to namespaces ("" = it is, or the grant is the
// whole cluster's, or there is no namespace to say of).
func outsideGrant(r *http.Request, id, namespace string) string {
	payload, _ := auth.FromContext(r.Context())
	grant := payload.Namespaces[id]
	if len(grant) == 0 || namespace == "" {
		return ""
	}
	for _, n := range grant {
		if n == namespace {
			return ""
		}
	}
	return "the namespace " + namespace + " is outside your grant on this cluster (" + strings.Join(grant, ", ") + ")"
}

// logReadsOf is why the person's log reads of the namespace cannot go on the pool: resource.pod.read, a grant limited
// to namespaces (read only with namespaceScope, and of its namespaces), and the cluster's answer whether they may read
// pod logs there (get pods/log, as the person). "" = they can, or the span has no namespace to ask of.
func (p *QueryPool) logReadsOf(r *http.Request, id, namespace string) string {
	if !p.h.canForCluster(r, "resource.pod.read") {
		return "you may not read pod logs on this cluster (resource.pod.read)"
	}
	if !signallinks.NamespaceName(namespace) {
		return ""
	}
	payload, _ := auth.FromContext(r.Context())
	if len(payload.Namespaces[id]) > 0 && !p.opts.NamespaceScope {
		return "your grant on this cluster is limited to namespaces, and the query pool reads logs for a grant of the whole cluster only (modules.dashboards.queryPool.namespaceScope)"
	}
	if why := outsideGrant(r, id, namespace); why != "" {
		return why
	}
	ok, err := p.h.canReadPodLogs(r.Context(), namespace)
	if err != nil {
		return "the cluster could not be asked whether you may read pod logs in " + namespace
	}
	if !ok {
		return "the cluster does not let you read pod logs in " + namespace
	}
	return ""
}

// promReadsOf is why the person's Prometheus reads cannot go on the pool, and the namespaces a read of a grant limited
// to them is held to (none for the whole cluster).
func (p *QueryPool) promReadsOf(r *http.Request, id, namespace string) (string, []string) {
	if p.h.svc == nil || !p.h.svc.PrometheusAvailable(r.Context()) {
		return "no Prometheus for this cluster (features.prometheus)", nil
	}
	payload, _ := auth.FromContext(r.Context())
	grant := payload.Namespaces[id]
	if len(grant) == 0 {
		return "", nil
	}
	if !p.opts.NamespaceScope {
		return "your grant on this cluster is limited to namespaces, and the query pool reads Prometheus for a grant of the whole cluster only (modules.dashboards.queryPool.namespaceScope)", nil
	}
	if why := outsideGrant(r, id, namespace); why != "" {
		return why, nil
	}
	names := append([]string(nil), grant...)
	sort.Strings(names)
	return "", names
}

// traceReadsOf is why the person's trace reads cannot go: the pool reads no traces of the cluster, resource.pod.read
// (who may read a pod's logs may read its traces), a grant limited to namespaces on a pool that reads for the whole
// cluster's grant only (namespaceScope), or a namespace outside that grant.
func (p *QueryPool) traceReadsOf(r *http.Request, id string, stores signallinks.Stores, namespace string) string {
	switch {
	case !stores.Traces:
		return "the query pool reads no traces of this cluster (features.traceStore)"
	case !p.h.canForCluster(r, "resource.pod.read"):
		return "you may not read traces on this cluster (resource.pod.read)"
	}
	payload, _ := auth.FromContext(r.Context())
	if len(payload.Namespaces[id]) > 0 && !p.opts.NamespaceScope {
		return "your grant on this cluster is limited to namespaces, and the query pool reads traces for a grant of the whole cluster only (modules.dashboards.queryPool.namespaceScope)"
	}
	return outsideGrant(r, id, namespace)
}

// linkNames keeps the names a link is checked against, by key, each for its time: one read at once for everyone asking
// (a second asker waits for the first), a failure kept by no one. The names are a cluster's facts — the log store's
// label names, the span metric names of a grant's reach — not anyone's data, so they are kept for everyone.
type linkNames struct {
	now  func() time.Time
	mu   sync.Mutex
	kept map[string]*linkNamesEntry
	// reads counts the reads made, for the tests.
	reads int
}

type linkNamesEntry struct {
	ready chan struct{}
	names []string
	err   error
	until time.Time
}

// linkNamesMax bounds the keys kept: past it the expired go first, and a new key is read without being kept.
const linkNamesMax = 1000

func newLinkNames() *linkNames {
	return &linkNames{now: time.Now, kept: map[string]*linkNamesEntry{}}
}

func (l *linkNames) get(ctx context.Context, key string, ttl time.Duration, read func(context.Context) ([]string, error)) ([]string, error) {
	l.mu.Lock()
	if e, ok := l.kept[key]; ok {
		select {
		case <-e.ready:
			if e.err == nil && l.now().Before(e.until) {
				l.mu.Unlock()
				return e.names, nil
			}
		default:
			l.mu.Unlock()
			select {
			case <-e.ready:
				return e.names, e.err
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	}
	if len(l.kept) >= linkNamesMax {
		now := l.now()
		for k, e := range l.kept {
			select {
			case <-e.ready:
				if !now.Before(e.until) {
					delete(l.kept, k)
				}
			default:
			}
		}
	}
	e := &linkNamesEntry{ready: make(chan struct{})}
	keep := len(l.kept) < linkNamesMax
	if keep {
		l.kept[key] = e
	}
	l.reads++
	l.mu.Unlock()
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), linkNamesWait)
	names, err := read(rctx)
	cancel()
	l.mu.Lock()
	e.names, e.err, e.until = names, err, l.now().Add(ttl)
	if err != nil && keep && l.kept[key] == e {
		delete(l.kept, key)
	}
	close(e.ready)
	l.mu.Unlock()
	return names, err
}

// readCount is the reads made so far.
func (l *linkNames) readCount() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.reads
}
