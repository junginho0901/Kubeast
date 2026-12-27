package traces

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
)

// Jaeger's query api_v3 over HTTP (tested with Jaeger 1.57). It has no
// TraceQL, no attribute filter and no metrics: a search asks for a service's
// traces and keeps the matching spans of the scope here.
const (
	jaegerMaxBody   = 8 << 20
	jaegerMaxTraces = 20
)

var (
	errJaegerTooLarge = errors.New("the trace store's answer is larger than 8 MiB: narrow the window, or add name or duration")
	errNoJaeger       = fmt.Errorf("no listed Jaeger Service answered: %w", ErrNotServed)
)

type jaeger struct {
	cfg Config
	t   *tempo // the URL's reads: its HTTP client and Authorization
	own bool   // a cluster's own store Service: its service list is not the install's per-cluster list
}

func newJaeger(cfg Config, t *tempo) *jaeger { return &jaeger{cfg: cfg, t: t} }

// jaegerProxy is how a store Service is read as the person.
type jaegerProxy struct {
	client  func(ctx context.Context) (string, *http.Client, error)
	allowed func(ctx context.Context, namespace, name string) (bool, error)
}

// jaegerAnswers is what the store's places answered to one read.
type jaegerAnswers struct {
	bodies  [][]byte
	read    []string // "the store URL", or the Services asked
	refused []string // Services the person may not read
}

// from says where the read went, for the effective query.
func (a jaegerAnswers) from() string {
	var out string
	if len(a.read) > 0 {
		out = "; read " + strings.Join(a.read, ", ")
	}
	for _, s := range a.refused {
		out += "; skipped " + s + ": not allowed"
	}
	return out
}

func (j *jaeger) byPath() bool { return len(j.cfg.JaegerServices) > 0 }

// read asks the URL, or every listed Service the person may read, for path.
// A 404 of the store itself everywhere is ErrNotServed.
func (j *jaeger) read(ctx context.Context, p jaegerProxy, path string, params url.Values) (jaegerAnswers, error) {
	var out jaegerAnswers
	if !j.byPath() {
		body, err := j.t.getUpTo(ctx, path, params, jaegerMaxBody+1)
		out.read = []string{"the store URL"}
		if len(body) > jaegerMaxBody {
			return out, errJaegerTooLarge
		}
		if err != nil {
			return out, err
		}
		out.bodies = [][]byte{body}
		return out, nil
	}
	if p.client == nil || p.allowed == nil {
		return out, errors.New("trace store Service reads are not set up in this k8s-service")
	}
	// the whole read of the Services has one deadline, and the answers one size
	ctx, cancel := context.WithTimeout(ctx, j.cfg.Timeout)
	defer cancel()
	left := int64(jaegerMaxBody)
	var may []logsearch.ServiceRef
	for _, svc := range j.cfg.JaegerServices {
		ok, err := p.allowed(ctx, svc.Namespace, svc.ProxyName())
		if timedOut(err) {
			return out, ErrTimeout
		}
		if err != nil {
			return out, fmt.Errorf("access check on the trace store's Service: %w", err)
		}
		if ok {
			may = append(may, svc)
		} else {
			out.refused = append(out.refused, svc.Namespace+"/"+svc.Name)
		}
	}
	if len(may) == 0 {
		return out, ErrServiceRefused
	}
	host, client, err := p.client(ctx)
	if err != nil {
		return out, err
	}
	notServed := false
	for _, svc := range may {
		status, body, err := proxyGet(ctx, host, client, svc, path, params, left, nil)
		if err != nil {
			return out, err
		}
		left -= int64(len(body))
		name := svc.Namespace + "/" + svc.Name
		if status == http.StatusOK {
			out.read = append(out.read, name)
			out.bodies = append(out.bodies, body)
			continue
		}
		if st, own := proxypath.APIServerAnswer(status, body); own {
			switch st.ErrStatus.Code {
			case http.StatusNotFound: // no such Service or namespace in this cluster
			case http.StatusForbidden:
				out.refused = append(out.refused, name)
			default:
				return out, fmt.Errorf("the cluster's API server answered %d for the trace store's Service %s: %s", st.ErrStatus.Code, name, st.ErrStatus.Message)
			}
			continue
		}
		if status == http.StatusNotFound {
			out.read = append(out.read, name)
			notServed = true
			continue
		}
		return out, &StoreError{Status: status, Body: storeMessage(body)}
	}
	switch {
	case len(out.bodies) > 0:
		return out, nil
	case notServed:
		return out, ErrNotServed
	case len(out.refused) == len(j.cfg.JaegerServices):
		return out, ErrServiceRefused
	}
	return out, errNoJaeger
}

// proxyGet (also the Tempo and VictoriaTraces reader's way through a Service) reads path of svc through the cluster's API server on the person's
// client, following a redirect only under that Service's proxy path. The
// store's own Authorization header is not sent: it would replace the person's.
// The answer may be up to limit bytes: what the Services before it left of the
// answers' size.
func proxyGet(ctx context.Context, host string, client *http.Client, svc logsearch.ServiceRef, path string, params url.Values, limit int64, headers map[string]string) (int, []byte, error) {
	host = strings.TrimRight(host, "/")
	if !strings.Contains(host, "://") {
		host = "https://" + host
	}
	target := host + "/api/v1/namespaces/" + svc.Namespace + "/services/" + svc.ProxyName() + "/proxy" + svc.Path + path
	if len(params) > 0 {
		target += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	c := *client // a copy: rest.HTTPClientFor can give http.DefaultClient
	c.CheckRedirect = proxypath.Follow
	failed := func(err error) (int, []byte, error) {
		if timedOut(err) {
			return 0, nil, ErrTimeout
		}
		if nf := proxypath.NotFollowed(err); nf != nil {
			err = nf
		}
		return 0, nil, fmt.Errorf("trace store: %w", err)
	}
	resp, err := c.Do(req)
	if err != nil {
		return failed(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(readroom.Body(ctx, resp.Body), limit+1))
	if err != nil {
		return failed(err)
	}
	if int64(len(body)) > limit {
		return 0, nil, errJaegerTooLarge
	}
	return resp.StatusCode, body, nil
}

// withoutJaegerMarker leaves out the attribute Jaeger puts on every span it
// converts from OTLP: it says nothing about the span.
func withoutJaegerMarker(attrs []keyValue) []keyValue {
	for i, kv := range attrs {
		if kv.Key == "internal.span.format" {
			return append(append([]keyValue{}, attrs[:i]...), attrs[i+1:]...)
		}
	}
	return attrs
}

// jaegerBatches are the answers' resource spans, a span two Services both hold
// kept once. most is the most traces one answer held, the scope's or not.
func jaegerBatches(bodies [][]byte) (out []resourceSpans, most int, err error) {
	seen := map[string]bool{}
	for _, body := range bodies {
		var a struct {
			Result struct {
				ResourceSpans []resourceSpans `json:"resourceSpans"`
			} `json:"result"`
		}
		if err := json.Unmarshal(body, &a); err != nil {
			return nil, 0, fmt.Errorf("trace store: unreadable answer: %w", err)
		}
		here := map[string]bool{}
		traces := map[string]bool{}
		for _, rs := range a.Result.ResourceSpans {
			for i := range rs.ScopeSpans {
				kept := rs.ScopeSpans[i].Spans[:0]
				for _, s := range rs.ScopeSpans[i].Spans {
					s.Attributes = withoutJaegerMarker(s.Attributes)
					traces[hexID(s.TraceID)] = true
					key := hexID(s.TraceID) + "/" + hexID(s.SpanID)
					if !seen[key] {
						kept = append(kept, s)
					}
					here[key] = true
				}
				rs.ScopeSpans[i].Spans = kept
			}
			out = append(out, rs)
		}
		for k := range here {
			seen[k] = true
		}
		most = max(most, len(traces))
	}
	return out, most, nil
}

// asked is the effective query without where it was read.
func (q jaegerFilter) asked() string {
	out := "jaeger api_v3: service_name=" + strconv.Quote(q.service)
	if q.hasOp {
		out += " operation_name=" + strconv.Quote(q.operation)
	}
	min, max := q.bounds()
	if min != nil {
		out += " duration_min=" + min.String()
	}
	if max != nil {
		out += " duration_max=" + max.String()
	}
	var kept []string
	if q.errorOnly {
		kept = append(kept, "status=error")
	}
	for _, c := range q.durations {
		if c.op == ">" || c.op == "<" {
			kept = append(kept, "duration"+c.op+c.d.String())
		}
	}
	for _, a := range q.attrs {
		kept = append(kept, a.scope+"."+a.name+"="+a.text)
	}
	if len(kept) > 0 {
		out += "; kept spans with " + strings.Join(kept, ", ")
	}
	return out
}

func (j *jaeger) search(ctx context.Context, p jaegerProxy, query string, scope map[string][]string, start, end time.Time, limit, spss int) (SearchResult, error) {
	q, err := parseJaegerFilter(query)
	if err != nil {
		return SearchResult{}, err
	}
	// The store cuts to num_traces before the scope is applied here, so it is always the most it gives.
	n := min(j.cfg.MaxTraces, jaegerMaxTraces)
	params := url.Values{
		"query.service_name":   {q.service},
		"query.start_time_min": {start.UTC().Format(time.RFC3339Nano)},
		"query.start_time_max": {end.UTC().Format(time.RFC3339Nano)},
		"query.num_traces":     {strconv.Itoa(n)},
	}
	if q.hasOp {
		params.Set("query.operation_name", q.operation)
	}
	lo, hi := q.bounds()
	if lo != nil {
		params.Set("query.duration_min", lo.String())
	}
	if hi != nil {
		params.Set("query.duration_max", hi.String())
	}
	// the sentence is the same whatever was dropped: a count would tell a limited grant what other namespaces' spans hold
	res := SearchResult{Traces: []FoundTrace{}, EffectiveQuery: q.asked() + "; spans not shown to be in the searched scope are not listed and not counted"}
	answers, err := j.read(ctx, p, "/api/v3/traces", params)
	res.EffectiveQuery += answers.from()
	if err != nil {
		return res, err
	}
	batches, most, err := jaegerBatches(answers.bodies)
	if err != nil {
		return res, err
	}
	if most >= n {
		res.EffectiveQuery += fmt.Sprintf("; the store's limit of %d traces was reached: other matching traces, maybe newer, may not have been read, narrow with name, duration or a shorter window", n)
	}
	type found struct {
		first time.Time // the earliest span of the scope
		spans []MatchedSpan
	}
	byTrace := map[string]*found{}
	absent := pathAttribute(j.byPath() && !j.own, j.cfg.ClusterAttribute, j.cfg.NamespaceAttribute)
	for _, rs := range batches {
		resAttrs := attrMap(rs.Resource.Attributes)
		if !inScope(resAttrs, scope, absent) {
			continue
		}
		for _, ss := range rs.ScopeSpans {
			for _, s := range ss.Spans {
				id := hexID(s.TraceID)
				if id == "" {
					continue
				}
				startNs, endNs := integer(s.StartTimeUnixNano), integer(s.EndTimeUnixNano)
				began := time.Unix(0, startNs).UTC()
				t := byTrace[id]
				if t == nil {
					t = &found{first: began}
					byTrace[id] = t
				} else if began.Before(t.first) {
					t.first = began
				}
				attrs := attrMap(s.Attributes)
				took := time.Duration(endNs - startNs)
				if !q.matches(resAttrs, attrs, s.Name, strings.TrimPrefix(string(s.Status.Code), "STATUS_CODE_"), took) {
					continue
				}
				shown := map[string]string{"service.name": resAttrs["service.name"]}
				for _, a := range q.attrs {
					if a.scope == "resource" {
						shown[a.name] = resAttrs[a.name]
					}
				}
				for _, a := range q.attrs {
					if a.scope == "span" {
						shown[a.name] = attrs[a.name]
					}
				}
				t.spans = append(t.spans, MatchedSpan{
					SpanID: hexID(s.SpanID), Name: s.Name, Start: began,
					DurationMs: float64(endNs-startNs) / 1e6, Attributes: shown,
				})
			}
		}
	}
	ids := make([]string, 0, len(byTrace))
	for id, t := range byTrace {
		if len(t.spans) > 0 {
			ids = append(ids, id)
		}
	}
	sort.Slice(ids, func(a, b int) bool {
		x, y := byTrace[ids[a]].first, byTrace[ids[b]].first
		if !x.Equal(y) {
			return x.After(y)
		}
		return ids[a] < ids[b]
	})
	if len(ids) > limit {
		ids = ids[:limit]
	}
	for _, id := range ids {
		spans := byTrace[id].spans
		sort.SliceStable(spans, func(a, b int) bool { return spans[a].Start.Before(spans[b].Start) })
		matched := len(spans)
		if len(spans) > spss {
			spans = spans[:spss]
		}
		res.Traces = append(res.Traces, FoundTrace{TraceID: id, Matched: matched, Spans: spans})
	}
	return res, nil
}

// trace reads a trace by ID (api_v3 takes no window for it).
func (j *jaeger) trace(ctx context.Context, p jaegerProxy, traceID string, scope map[string][]string) (TraceResult, error) {
	res := TraceResult{TraceID: traceID, Spans: []Span{}}
	answers, err := j.read(ctx, p, "/api/v3/traces/"+url.PathEscape(traceID), nil)
	if err == ErrNotServed { // the store's own 404: an ID it does not hold
		return res, ErrNotFound
	}
	if err != nil {
		return res, err
	}
	batches, _, err := jaegerBatches(answers.bodies)
	if err != nil {
		return res, err
	}
	res = collectSpans(batches, scope, j.cfg.NamespaceAttribute, j.cfg.ClusterAttribute, j.byPath() && !j.own)
	res.TraceID = traceID
	if res.Total == 0 {
		return res, ErrNotFound
	}
	return res, nil
}

// tags answers the service names, or the names a filter may use. Jaeger's
// services carry no namespace, so a read limited to one is not served.
func (j *jaeger) tags(ctx context.Context, p jaegerProxy, tag, namespace string) (TagsResult, error) {
	switch tag {
	case "":
		return TagsResult{Scopes: map[string][]string{"resource": {"service.name"}, "intrinsic": {"duration", "name", "status"}}, FixedList: true}, nil
	case "service.name", "resource.service.name":
	default:
		return TagsResult{}, fmt.Errorf("values of %s are not served by Jaeger's query API: %w", tag, ErrNotServed)
	}
	if namespace != "" {
		return TagsResult{}, fmt.Errorf("Jaeger's services carry no namespace: a grant limited to namespaces cannot list them: %w", ErrNotServed)
	}
	if j.own {
		return TagsResult{}, fmt.Errorf("Jaeger's services carry no cluster: the list of a cluster's own Service may name another cluster's services: %w", ErrNotServed)
	}
	if !j.byPath() {
		return TagsResult{}, fmt.Errorf("Jaeger's services carry no cluster: the list of a store at a URL may name another cluster's services: %w", ErrNotServed)
	}
	answers, err := j.read(ctx, p, "/api/v3/services", nil)
	if err != nil {
		return TagsResult{}, err
	}
	names := map[string]bool{}
	for _, body := range answers.bodies {
		var a struct {
			Services []string `json:"services"`
		}
		if err := json.Unmarshal(body, &a); err != nil {
			return TagsResult{}, fmt.Errorf("trace store: unreadable answer: %w", err)
		}
		for _, n := range a.Services {
			names[n] = true
		}
	}
	res := TagsResult{Tag: tag, Values: []string{}}
	for n := range names {
		res.Values = append(res.Values, n)
	}
	sort.Strings(res.Values)
	if len(res.Values) > MaxTagValues {
		res.Values, res.Truncated = res.Values[:MaxTagValues], true
	}
	return res, nil
}
