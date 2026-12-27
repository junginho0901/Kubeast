package traces

import (
	"context"
	"encoding/base64"
	"encoding/hex"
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
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/response"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// ErrTimeout marks a read the store did not answer in time; ErrNotServed a
// path the store does not offer (404); ErrNotFound a trace ID it does not hold.
var (
	ErrTimeout   = errors.New("trace store did not answer in time")
	ErrNotServed = errors.New("not served by this trace store")
	ErrNotFound  = errors.New("trace not found")
)

// ErrMetricsNotServed is a trace store that does not serve TraceQL metrics: a Tempo before 2.4 has no
// /api/metrics/query_range (404), and a Tempo 2.x without the metrics-generator's local-blocks processor answers
// "localblocks processor not found". Tempo 3.0 serves them without the metrics-generator.
var ErrMetricsNotServed = errors.New("this Tempo does not serve TraceQL metrics: Tempo 3.0 or later serves them, and Tempo 2.4 to 2.x with the metrics-generator's local-blocks processor")

// MetricsNotServed says whether err, of a TraceQL metrics read, is the store saying it serves none.
func MetricsNotServed(err error) bool {
	var se *StoreError
	return errors.Is(err, ErrNotServed) || (errors.As(err, &se) && strings.Contains(se.Body, "localblocks processor not found"))
}

// StoreError is a non-200 answer from the store.
type StoreError struct {
	Status int
	Body   string
}

func (e *StoreError) Error() string {
	return fmt.Sprintf("trace store answered %d: %s", e.Status, e.Body)
}

// Caps on what one read returns.
const (
	MaxSeries     = 100
	MaxTraceSpans = 300
	// MaxTraceSpansAsked is the most spans a read may ask for (?spans=); a read that asks for none gets MaxTraceSpans.
	MaxTraceSpansAsked = 2000
	MaxTagValues       = 200
	maxBody            = 32 << 20
)

type tempo struct {
	cfg  Config
	http *http.Client
	// vt reads VictoriaTraces' Tempo API: its path prefix and its tenant headers.
	vt bool
	// jaegerV1 reads VictoriaTraces' Jaeger v1 API instead (a copy used to read one trace's resource attributes).
	jaegerV1 bool
	// service, when set, is read through its cluster's API server as the person, by proxy.
	service *logsearch.ServiceRef
	proxy   jaegerProxy
}

func newTempo(cfg Config) *tempo {
	return &tempo{cfg: cfg, http: &http.Client{Timeout: cfg.Timeout, CheckRedirect: storeurl.InstallerRedirect}}
}

func (t *tempo) prefix() string {
	if t.vt {
		if t.jaegerV1 {
			return victoriaTracesJaegerPrefix
		}
		return victoriaTracesPrefix
	}
	return ""
}

// tenantHeaders is the tenant as the store reads it.
func (t *tempo) tenantHeaders() map[string]string {
	switch {
	case t.cfg.Tenant == "":
		return nil
	case t.vt:
		return victoriaTracesHeaders(t.cfg.Tenant)
	}
	return map[string]string{"X-Scope-OrgID": t.cfg.Tenant}
}

// getByService is getUpTo through the Service: the person's own get on its
// services/proxy first, at most jaegerMaxBody bytes, one deadline.
func (t *tempo) getByService(ctx context.Context, path string, params url.Values, limit int64) ([]byte, error) {
	p, svc := t.proxy, *t.service
	if p.client == nil || p.allowed == nil {
		return nil, errors.New("trace store Service reads are not set up in this k8s-service")
	}
	ctx, cancel := context.WithTimeout(ctx, t.cfg.Timeout)
	defer cancel()
	ok, err := p.allowed(ctx, svc.Namespace, svc.ProxyName())
	if timedOut(err) {
		return nil, ErrTimeout
	}
	if err != nil {
		return nil, fmt.Errorf("access check on the trace store's Service: %w", err)
	}
	if !ok {
		return nil, ErrServiceRefused
	}
	host, client, err := p.client(ctx)
	if err != nil {
		return nil, err
	}
	status, body, err := proxyGet(ctx, host, client, svc, t.prefix()+path, params, min(limit, jaegerMaxBody), t.tenantHeaders())
	if err != nil {
		return nil, err
	}
	if status == http.StatusOK {
		return body, nil
	}
	if st, own := proxypath.APIServerAnswer(status, body); own {
		switch st.ErrStatus.Code {
		case http.StatusNotFound:
			return nil, fmt.Errorf("the trace store's Service %s/%s is not in this cluster: %w", svc.Namespace, svc.Name, ErrNotServed)
		case http.StatusForbidden:
			return nil, ErrServiceRefused
		}
		return nil, fmt.Errorf("the cluster's API server answered %d for the trace store's Service %s/%s: %s", st.ErrStatus.Code, svc.Namespace, svc.Name, st.ErrStatus.Message)
	}
	if status == http.StatusNotFound {
		return body, ErrNotServed
	}
	return nil, &StoreError{Status: status, Body: storeMessage(body)}
}

// get asks the store for path and returns a 200 answer's body.
func (t *tempo) get(ctx context.Context, path string, params url.Values) ([]byte, error) {
	return t.getUpTo(ctx, path, params, maxBody)
}

// timedOut reports whether a failed request ran out of time.
func timedOut(err error) bool {
	var te interface{ Timeout() bool }
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &te) && te.Timeout())
}

// storeMessage is the start of a failed answer's body, as a StoreError holds it: the store's addresses hidden before
// the text is cut.
func storeMessage(body []byte) string {
	msg := response.Answer(strings.TrimSpace(string(body[:min(len(body), answerRead)])))
	if len(msg) > 300 {
		msg = strings.ToValidUTF8(msg[:300], "")
	}
	return msg
}

// answerRead is how much of a failed answer's body is read for its message.
const answerRead = 4096

// getUpTo is get reading at most limit bytes of the answer.
func (t *tempo) getUpTo(ctx context.Context, path string, params url.Values, limit int64) ([]byte, error) {
	if t.service != nil {
		return t.getByService(ctx, path, params, limit)
	}
	target := t.cfg.URL + t.prefix() + path
	if len(params) > 0 {
		target += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if t.cfg.AuthHeader != "" {
		req.Header.Set("Authorization", t.cfg.AuthHeader)
	}
	for k, v := range t.tenantHeaders() {
		req.Header.Set(k, v)
	}
	resp, err := t.http.Do(req)
	if err != nil {
		if timedOut(err) {
			return nil, ErrTimeout
		}
		return nil, fmt.Errorf("trace store: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(readroom.Body(ctx, resp.Body), limit))
	if err != nil {
		return nil, fmt.Errorf("trace store: %w", err)
	}
	if resp.StatusCode == http.StatusNotFound {
		return body, ErrNotServed
	}
	if resp.StatusCode != http.StatusOK {
		return nil, &StoreError{Status: resp.StatusCode, Body: storeMessage(body)}
	}
	return body, nil
}

func window(params url.Values, start, end time.Time) {
	params.Set("start", strconv.FormatInt(start.Unix(), 10))
	params.Set("end", strconv.FormatInt(end.Unix(), 10))
}

// keyValue is an OTLP attribute as Tempo's JSON writes it.
type keyValue struct {
	Key   string `json:"key"`
	Value struct {
		StringValue *string          `json:"stringValue"`
		IntValue    *json.RawMessage `json:"intValue"`
		DoubleValue *float64         `json:"doubleValue"`
		BoolValue   *bool            `json:"boolValue"`
	} `json:"value"`
}

func (kv keyValue) text() string {
	switch v := kv.Value; {
	case v.StringValue != nil:
		return *v.StringValue
	case v.IntValue != nil:
		return strings.Trim(string(*v.IntValue), `"`)
	case v.DoubleValue != nil:
		return strconv.FormatFloat(*v.DoubleValue, 'g', -1, 64)
	case v.BoolValue != nil:
		return strconv.FormatBool(*v.BoolValue)
	}
	return ""
}

func attrMap(kvs []keyValue) map[string]string {
	m := make(map[string]string, len(kvs))
	for _, kv := range kvs {
		m[kv.Key] = kv.text()
	}
	return m
}

// number reads a JSON number that protobuf JSON may have written as a string.
func number(raw json.RawMessage) float64 {
	f, _ := strconv.ParseFloat(strings.Trim(string(raw), `"`), 64)
	return f
}

// integer reads an int64 the same way: Unix nanoseconds lose digits as float64.
func integer(raw json.RawMessage) int64 {
	s := strings.Trim(string(raw), `"`)
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		return n
	}
	return int64(number(raw))
}

// MatchedSpan is a span a search matched.
type MatchedSpan struct {
	SpanID     string            `json:"spanId"`
	Name       string            `json:"name,omitempty"`
	Start      time.Time         `json:"start"`
	DurationMs float64           `json:"durationMs"`
	Attributes map[string]string `json:"attributes,omitempty"`
}

// FoundTrace is one trace of a search: its ID and the spans that matched.
// Trace-level fields Tempo adds (root service, root span name, whole-trace
// duration) are left out: the root may be outside the caller's scope.
type FoundTrace struct {
	TraceID string        `json:"traceId"`
	Matched int           `json:"matched"`
	Spans   []MatchedSpan `json:"spans"`
}

// SearchResult is a page of traces, Tempo's in the order it gives them (the first N matches of a parallel search, no order promised), Jaeger's newest first among the traces Kubeast read.
type SearchResult struct {
	Traces         []FoundTrace `json:"traces"`
	EffectiveQuery string       `json:"effectiveQuery"`
	// Hidden counts spans a VictoriaTraces answer held that are not the scope's or could not be shown to be (no resource, another one, no answer in time).
	Hidden int `json:"hidden,omitempty"`
	// Limit is the traces the store was asked for: the caller's, or the install's cap where that is lower.
	Limit int `json:"limit,omitempty"`
	// Namespaces is what a grant limited to namespaces was searched in (Scope.Namespaces), set by the handler.
	Namespaces []string `json:"namespaces,omitempty"`
}

type searchResponse struct {
	Traces []struct {
		TraceID  string `json:"traceID"`
		SpanSets []struct {
			Matched int `json:"matched"`
			Spans   []struct {
				SpanID            string          `json:"spanID"`
				Name              string          `json:"name"`
				StartTimeUnixNano json.RawMessage `json:"startTimeUnixNano"`
				DurationNanos     json.RawMessage `json:"durationNanos"`
				Attributes        []keyValue      `json:"attributes"`
			} `json:"spans"`
		} `json:"spanSets"`
	} `json:"traces"`
}

func (t *tempo) search(ctx context.Context, query string, start, end time.Time, limit, spss int) (SearchResult, error) {
	params := url.Values{"q": {query}, "limit": {strconv.Itoa(limit)}, "spss": {strconv.Itoa(spss)}}
	window(params, start, end)
	body, err := t.get(ctx, "/api/search", params)
	if err != nil {
		return SearchResult{EffectiveQuery: query}, err
	}
	var sr searchResponse
	if err := json.Unmarshal(body, &sr); err != nil {
		return SearchResult{EffectiveQuery: query}, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	res := SearchResult{Traces: []FoundTrace{}, EffectiveQuery: query}
	for _, tr := range sr.Traces {
		ft := FoundTrace{TraceID: padHex(tr.TraceID, 32), Spans: []MatchedSpan{}}
		for _, set := range tr.SpanSets {
			ft.Matched += set.Matched
			for _, s := range set.Spans {
				ft.Spans = append(ft.Spans, MatchedSpan{
					SpanID: padHex(s.SpanID, 16), Name: s.Name,
					Start:      time.Unix(0, integer(s.StartTimeUnixNano)).UTC(),
					DurationMs: float64(integer(s.DurationNanos)) / 1e6, Attributes: attrMap(s.Attributes),
				})
			}
		}
		res.Traces = append(res.Traces, ft)
	}
	return res, nil
}

// Point is one sample of a Series; Series one TraceQL metrics series, in the
// shape of a Prometheus range result.
type Point struct {
	T float64 `json:"t"`
	V float64 `json:"v"`
}

type Series struct {
	Metric map[string]string `json:"metric"`
	Points []Point           `json:"points"`
}

// MetricsResult is a TraceQL metrics range answer: at most MaxSeries series,
// Truncated past it; SeriesTotal is how many the store answered.
type MetricsResult struct {
	Series         []Series `json:"series"`
	Truncated      bool     `json:"truncated"`
	SeriesTotal    int      `json:"seriesTotal"`
	StepSeconds    int64    `json:"stepSeconds"`
	EffectiveQuery string   `json:"effectiveQuery"`
}

type metricsResponse struct {
	Series []struct {
		Labels  []keyValue `json:"labels"`
		Samples []struct {
			TimestampMs json.RawMessage `json:"timestampMs"`
			Value       float64         `json:"value"`
		} `json:"samples"`
	} `json:"series"`
}

func (t *tempo) metrics(ctx context.Context, query string, start, end time.Time, step time.Duration) (MetricsResult, error) {
	params := url.Values{"q": {query}, "step": {strconv.FormatInt(int64(step/time.Second), 10) + "s"}}
	window(params, start, end)
	res := MetricsResult{Series: []Series{}, StepSeconds: int64(step / time.Second), EffectiveQuery: query}
	body, err := t.get(ctx, "/api/metrics/query_range", params)
	if err != nil {
		return res, err
	}
	var mr metricsResponse
	if err := json.Unmarshal(body, &mr); err != nil {
		return res, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	res.SeriesTotal = len(mr.Series)
	for _, s := range mr.Series {
		if len(res.Series) == MaxSeries {
			res.Truncated = true
			break
		}
		series := Series{Metric: attrMap(s.Labels), Points: make([]Point, 0, len(s.Samples))}
		for _, p := range s.Samples {
			series.Points = append(series.Points, Point{T: float64(integer(p.TimestampMs)) / 1000, V: p.Value})
		}
		sort.Slice(series.Points, func(i, j int) bool { return series.Points[i].T < series.Points[j].T })
		res.Series = append(res.Series, series)
	}
	return res, nil
}

// Span is one span of a trace read by ID. Pod is the resource's k8s.pod.name (the dashboards' signal links of a span
// read it), left out when the resource has none. Host, Node and Container are the resource's host.name, k8s.node.name
// and k8s.container.name, which the waterfall's colour bases read, each held to resourceValueMax bytes.
type Span struct {
	SpanID       string            `json:"spanId"`
	ParentSpanID string            `json:"parentSpanId,omitempty"`
	Service      string            `json:"service,omitempty"`
	Namespace    string            `json:"namespace,omitempty"`
	Pod          string            `json:"pod,omitempty"`
	Host         string            `json:"host,omitempty"`
	Node         string            `json:"node,omitempty"`
	Container    string            `json:"container,omitempty"`
	Name         string            `json:"name"`
	Kind         string            `json:"kind,omitempty"`
	Start        time.Time         `json:"start"`
	DurationMs   float64           `json:"durationMs"`
	Status       string            `json:"status,omitempty"`
	Message      string            `json:"statusMessage,omitempty"`
	Attributes   map[string]string `json:"attributes,omitempty"`
}

// TraceResult is the caller's part of a trace: the spans whose resource
// carries the scope, errors first then by start, at most MaxTraceSpans.
// Hidden counts the spans of the trace outside the scope.
type TraceResult struct {
	TraceID   string `json:"traceId"`
	Spans     []Span `json:"spans"`
	Total     int    `json:"total"`
	Hidden    int    `json:"hidden"`
	Errors    int    `json:"errors"`
	Truncated bool   `json:"truncated"`
	// Partial says the store answered that it holds back part of the trace.
	Partial bool `json:"partial,omitempty"`
	// AttributesCut counts the attribute values HoldAttributes cut or left out (none unless it ran).
	AttributesCut int `json:"attributesCut,omitempty"`
}

// HoldAttributes holds the spans' attributes and status messages to a size: each attribute name and value cut at
// valueBytes (on a rune's edge, "…" after it), and the attributes' names and values together kept within total bytes
// as they are added (a span's in the order of their names), the ones that would pass it left out; AttributesCut counts
// every cut and every one left out. The spans themselves, their names, times and parents, stay.
func (r *TraceResult) HoldAttributes(valueBytes, total int) {
	cut := func(s string) (string, bool) {
		if len(s) <= valueBytes {
			return s, false
		}
		end := valueBytes
		for end > 0 && !utf8.RuneStart(s[end]) {
			end--
		}
		return s[:end] + "…", true
	}
	used := 0
	for i := range r.Spans {
		sp := &r.Spans[i]
		if m, c := cut(sp.Message); c {
			sp.Message = m
			r.AttributesCut++
		}
		if len(sp.Attributes) == 0 {
			continue
		}
		names := make([]string, 0, len(sp.Attributes))
		for k := range sp.Attributes {
			names = append(names, k)
		}
		sort.Strings(names)
		held := make(map[string]string, len(names))
		for _, k := range names {
			name, nameCut := cut(k)
			value, valueCut := cut(sp.Attributes[k])
			if used+len(name)+len(value) > total {
				r.AttributesCut++
				continue
			}
			if nameCut {
				r.AttributesCut++
			}
			if valueCut {
				r.AttributesCut++
			}
			held[name] = value
			used += len(name) + len(value)
		}
		sp.Attributes = held
	}
}

type traceResponse struct {
	Trace *struct {
		ResourceSpans []resourceSpans `json:"resourceSpans"`
	} `json:"trace"`
	ResourceSpans []resourceSpans `json:"resourceSpans"`
	Batches       []resourceSpans `json:"batches"`
	// Status is "PARTIAL" (1) when Tempo's v2 answer holds only part of the trace.
	Status json.RawMessage `json:"status"`
}

func (r traceResponse) partial() bool {
	s := string(r.Status)
	return s == `"PARTIAL"` || s == "1"
}

type resourceSpans struct {
	Resource struct {
		Attributes []keyValue `json:"attributes"`
	} `json:"resource"`
	ScopeSpans []struct {
		Spans []otlpSpan `json:"spans"`
	} `json:"scopeSpans"`
}

type otlpSpan struct {
	TraceID           string          `json:"traceId"` // read by the Jaeger search only
	SpanID            string          `json:"spanId"`
	ParentSpanID      string          `json:"parentSpanId"`
	Name              string          `json:"name"`
	Kind              spanKind        `json:"kind"`
	StartTimeUnixNano json.RawMessage `json:"startTimeUnixNano"`
	EndTimeUnixNano   json.RawMessage `json:"endTimeUnixNano"`
	Attributes        []keyValue      `json:"attributes"`
	Status            struct {
		Code    statusCode `json:"code"`
		Message string     `json:"message"`
	} `json:"status"`
}

// spanKind and statusCode are OTLP enums by name. Tempo writes the name;
// Jaeger's api_v3 writes the number.
type spanKind string
type statusCode string

func (k *spanKind) UnmarshalJSON(b []byte) error {
	name, err := enumName(b, "SPAN_KIND_", "UNSPECIFIED", "INTERNAL", "SERVER", "CLIENT", "PRODUCER", "CONSUMER")
	*k = spanKind(name)
	return err
}

func (c *statusCode) UnmarshalJSON(b []byte) error {
	name, err := enumName(b, "STATUS_CODE_", "UNSET", "OK", "ERROR")
	*c = statusCode(name)
	return err
}

// enumName reads an enum written as its name, or as its number among names.
func enumName(b []byte, prefix string, names ...string) (string, error) {
	var n int
	if json.Unmarshal(b, &n) == nil && string(b) != "null" {
		if n < 0 || n >= len(names) {
			return "", nil
		}
		return prefix + names[n], nil
	}
	var s string
	err := json.Unmarshal(b, &s)
	return s, err
}

// hexID turns an OTLP JSON ID (base64, or already hex) into hex.
func hexID(id string) string {
	if id == "" {
		return ""
	}
	if _, err := hex.DecodeString(id); err == nil && (len(id) == 16 || len(id) == 32) {
		return strings.ToLower(id)
	}
	if b, err := base64.StdEncoding.DecodeString(id); err == nil {
		return hex.EncodeToString(b)
	}
	return id
}

// trace reads a trace by ID and keeps the spans whose resource has every
// scope attribute at one of its values.
func (t *tempo) trace(ctx context.Context, traceID string, start, end time.Time, scope map[string][]string) (TraceResult, error) {
	params := url.Values{}
	if !start.IsZero() {
		window(params, start, end) // no window: everything the store holds
	}
	res := TraceResult{TraceID: traceID, Spans: []Span{}}
	body, err := t.get(ctx, "/api/v2/traces/"+url.PathEscape(traceID), params)
	if err == ErrNotServed { // the store's own 404, not a Service that is missing (which says so)
		return res, ErrNotFound // Tempo answers 404 for an ID it does not hold
	}
	if err != nil {
		return res, err
	}
	var tr traceResponse
	if err := json.Unmarshal(body, &tr); err != nil {
		return res, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	batches := tr.ResourceSpans
	if tr.Trace != nil {
		batches = tr.Trace.ResourceSpans
	}
	if len(batches) == 0 {
		batches = tr.Batches
	}
	res = collectSpans(batches, scope, t.cfg.NamespaceAttribute, t.cfg.ClusterAttribute, false)
	res.TraceID = traceID
	res.Partial = tr.partial()
	if res.Total == 0 {
		return res, ErrNotFound
	}
	return res, nil
}

// inScope reports whether a resource carries every scope attribute at one of
// its values. mayBeAbsent names one attribute that may also be missing
// ("" = none): present, it still has to be one of the scope's values.
func inScope(resAttrs map[string]string, scope map[string][]string, mayBeAbsent string) bool {
	for k, values := range scope {
		got, ok := resAttrs[k]
		if !ok && k == mayBeAbsent {
			continue
		}
		if !oneOf(got, values) {
			return false
		}
	}
	return true
}

// pathAttribute is the attribute inScope may find missing. With clusterByPath
// the read went through the cluster's own API server, so the cluster is known
// without it; the namespace attribute is never excused.
func pathAttribute(clusterByPath bool, clusterAttr, nsAttr string) string {
	if !clusterByPath || clusterAttr == nsAttr {
		return ""
	}
	return clusterAttr
}

// resourceValueMax is the most bytes of a resource value a span carries beside its attributes (Host, Node, Container).
const resourceValueMax = 256

func resourceValue(attrs map[string]string, key string) string {
	v := attrs[key]
	if len(v) > resourceValueMax {
		v = strings.ToValidUTF8(v[:resourceValueMax], "")
	}
	return v
}

// collectSpans is the caller's part of OTLP batches: the spans whose resource
// is in scope, errors first then by start, at most MaxTraceSpansAsked (Store.TraceSpans cuts it to what was asked).
func collectSpans(batches []resourceSpans, scope map[string][]string, nsAttr, clusterAttr string, clusterByPath bool) TraceResult {
	res := TraceResult{Spans: []Span{}}
	absent := pathAttribute(clusterByPath, clusterAttr, nsAttr)
	for _, rs := range batches {
		resAttrs := attrMap(rs.Resource.Attributes)
		in := inScope(resAttrs, scope, absent)
		for _, ss := range rs.ScopeSpans {
			for _, s := range ss.Spans {
				res.Total++
				if !in {
					res.Hidden++
					continue
				}
				startNs, endNs := integer(s.StartTimeUnixNano), integer(s.EndTimeUnixNano)
				span := Span{
					SpanID: hexID(s.SpanID), ParentSpanID: hexID(s.ParentSpanID), Name: s.Name,
					Service: resAttrs["service.name"], Namespace: resAttrs[nsAttr], Pod: resAttrs["k8s.pod.name"],
					Host: resourceValue(resAttrs, "host.name"), Node: resourceValue(resAttrs, "k8s.node.name"), Container: resourceValue(resAttrs, "k8s.container.name"),
					Kind: strings.TrimPrefix(string(s.Kind), "SPAN_KIND_"), Start: time.Unix(0, startNs).UTC(),
					DurationMs: float64(endNs-startNs) / 1e6, Status: strings.TrimPrefix(string(s.Status.Code), "STATUS_CODE_"),
					Message: s.Status.Message, Attributes: attrMap(s.Attributes),
				}
				if span.Status == "ERROR" {
					res.Errors++
				}
				res.Spans = append(res.Spans, span)
			}
		}
	}
	sort.SliceStable(res.Spans, func(i, j int) bool {
		ei, ej := res.Spans[i].Status == "ERROR", res.Spans[j].Status == "ERROR"
		if ei != ej {
			return ei
		}
		return res.Spans[i].Start.Before(res.Spans[j].Start)
	})
	if len(res.Spans) > MaxTraceSpansAsked {
		res.Spans, res.Truncated = res.Spans[:MaxTraceSpansAsked], true
	}
	return res
}

// oneOf: v is one of values (a span with no such attribute, v empty, is none of them).
func oneOf(v string, values []string) bool {
	for _, w := range values {
		if v == w && v != "" {
			return true
		}
	}
	return false
}

// TagsResult lists attribute names by scope (resource, span, intrinsic …),
// or one attribute's values.
type TagsResult struct {
	Scopes    map[string][]string `json:"scopes,omitempty"`
	Tag       string              `json:"tag,omitempty"`
	Values    []string            `json:"values,omitempty"`
	Truncated bool                `json:"truncated"`
	// FixedList says the names are a list the store's API gives whatever it holds (Jaeger's), not read from the spans;
	// the handler answers it only to a caller that asks (?fixed=1).
	FixedList bool `json:"fixed_list,omitempty"`
}

// MarshalJSON keeps "values" when a tag was asked for even if it is empty (the caller's hint for an empty window
// reads it), and leaves it out of the list of names.
func (r TagsResult) MarshalJSON() ([]byte, error) {
	out := struct {
		Scopes    map[string][]string `json:"scopes,omitempty"`
		Tag       string              `json:"tag,omitempty"`
		Values    *[]string           `json:"values,omitempty"`
		Truncated bool                `json:"truncated"`
		FixedList bool                `json:"fixed_list,omitempty"`
	}{Scopes: r.Scopes, Tag: r.Tag, Truncated: r.Truncated, FixedList: r.FixedList}
	if r.Tag != "" {
		v := r.Values
		if v == nil {
			v = []string{}
		}
		out.Values = &v
	}
	return json.Marshal(out)
}

func (t *tempo) tags(ctx context.Context, scopeName, query string, start, end time.Time) (TagsResult, error) {
	params := url.Values{"q": {query}}
	if scopeName != "" {
		params.Set("scope", scopeName)
	}
	window(params, start, end)
	body, err := t.get(ctx, "/api/v2/search/tags", params)
	if err != nil {
		return TagsResult{}, err
	}
	var tr struct {
		Scopes []struct {
			Name string   `json:"name"`
			Tags []string `json:"tags"`
		} `json:"scopes"`
	}
	if err := json.Unmarshal(body, &tr); err != nil {
		return TagsResult{}, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	res := TagsResult{Scopes: map[string][]string{}}
	for _, s := range tr.Scopes {
		tags := append([]string{}, s.Tags...)
		sort.Strings(tags)
		if len(tags) > MaxTagValues {
			tags, res.Truncated = tags[:MaxTagValues], true
		}
		res.Scopes[s.Name] = tags
	}
	return res, nil
}

func (t *tempo) tagValues(ctx context.Context, tag, query string, start, end time.Time) (TagsResult, error) {
	params := url.Values{"q": {query}}
	window(params, start, end)
	body, err := t.get(ctx, "/api/v2/search/tag/"+url.PathEscape(tag)+"/values", params)
	if err != nil {
		return TagsResult{}, err
	}
	var vr struct {
		TagValues []struct {
			Value string `json:"value"`
		} `json:"tagValues"`
	}
	if err := json.Unmarshal(body, &vr); err != nil {
		return TagsResult{}, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	res := TagsResult{Tag: tag, Values: []string{}}
	for _, v := range vr.TagValues {
		res.Values = append(res.Values, v.Value)
	}
	sort.Strings(res.Values)
	if len(res.Values) > MaxTagValues {
		res.Values, res.Truncated = res.Values[:MaxTagValues], true
	}
	return res, nil
}
