package logsearch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/response"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// Line is one log line with the stream it came from.
type Line struct {
	TS        time.Time `json:"ts"`
	Namespace string    `json:"namespace"`
	Pod       string    `json:"pod"`
	Container string    `json:"container"`
	Line      string    `json:"line"`
	// Service and TraceID come from the stream's labels (Loki returns a line's
	// structured metadata with them) or, for the trace ID, the line text.
	Service string `json:"service,omitempty"`
	TraceID string `json:"traceId,omitempty"`
	// Level, Stream (an index into this answer's Result.Streams) and Fields (structured metadata and parsed fields) are
	// written only for a read that asked for sources (addLineLabels).
	Level  string            `json:"level,omitempty"`
	Stream *int              `json:"stream,omitempty"`
	Fields map[string]string `json:"fields,omitempty"`
	// src is what the reader keeps for them until the lines are sorted and cut.
	src *lineSrc
}

// FieldSources says, for a read that asked for sources (Request.Sources) and was answered with categorized labels, where
// the console's fixed rows came from (Rows: namespace, pod, container, service, traceId to label, metadata or parsed)
// and which keys the query's parser stages extracted (Parsed, at most MaxSourceKeys). One per answer, no value in it. A
// key that two sources carry across the lines is left out.
type FieldSources struct {
	Rows   map[string]string `json:"rows,omitempty"`
	Parsed []string          `json:"parsed,omitempty"`
}

// MaxSourceKeys caps FieldSources.Parsed.
const MaxSourceKeys = 200

// categorizeHeader asks Loki (3.x) to answer each value with a third element {structuredMetadata, parsed} and the
// stream with its indexed labels only; the answer says so in data.encodingFlags.
const categorizeHeader, categorizeFlag = "X-Loki-Response-Encoding-Flags", "categorize-labels"

// lokiValue is one entry of a stream's values: [ts, line] or, categorized, [ts, line, {structuredMetadata, parsed}].
type lokiValue struct {
	TS, Line string
	// Extra is the third element as it came (read by categorizedOf with the read's own name table), none for two elements
	Extra []byte
}

// jsonString reads a JSON string; one with no escape is cut from its quotes without a decode.
func jsonString(raw []byte) (string, error) {
	if n := len(raw); n >= 2 && raw[0] == '"' && raw[n-1] == '"' && !bytes.ContainsRune(raw, '\\') {
		return string(raw[1 : n-1]), nil
	}
	var out string
	err := json.Unmarshal(raw, &out)
	return out, err
}

// stringEnd is the index after the JSON string that starts at b[i], or -1.
func stringEnd(b []byte, i int) int {
	if i >= len(b) || b[i] != '"' {
		return -1
	}
	for i++; i < len(b); i++ {
		switch b[i] {
		case '\\':
			i++
		case '"':
			return i + 1
		}
	}
	return -1
}

// keyName is the field name in raw (a JSON string with no escape), one copy of it for all the values of a read: intern is the
// read's own table, so a name that comes with every line is copied once and nothing is kept past the read.
func keyName(raw []byte, intern map[string]string) (string, bool) {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' || bytes.ContainsRune(raw, '\\') {
		return "", false
	}
	b := raw[1 : len(raw)-1]
	if k, ok := intern[string(b)]; ok {
		return k, true
	}
	k := string(b)
	if intern != nil {
		intern[k] = k
	}
	return k, true
}

func skipSpace(b []byte, i int) int {
	for i < len(b) && (b[i] == ' ' || b[i] == '\n' || b[i] == '\t' || b[i] == '\r') {
		i++
	}
	return i
}

// flatStrings reads the JSON object of string values at b[i] and the index after it; ok is false for anything else.
func flatStrings(b []byte, i int, intern map[string]string) (m map[string]string, next int, ok bool) {
	i = skipSpace(b, i)
	if i >= len(b) || b[i] != '{' {
		return nil, 0, false
	}
	m = map[string]string{}
	i = skipSpace(b, i+1)
	if i < len(b) && b[i] == '}' {
		return m, i + 1, true
	}
	for {
		ke := stringEnd(b, i)
		if ke < 0 {
			return nil, 0, false
		}
		k, isKey := keyName(b[i:ke], intern)
		if !isKey {
			var err error
			if k, err = jsonString(b[i:ke]); err != nil {
				return nil, 0, false
			}
		}
		i = skipSpace(b, ke)
		if i >= len(b) || b[i] != ':' {
			return nil, 0, false
		}
		i = skipSpace(b, i+1)
		ve := stringEnd(b, i)
		if ve < 0 {
			return nil, 0, false
		}
		v, err := jsonString(b[i:ve])
		if err != nil {
			return nil, 0, false
		}
		m[k] = v
		i = skipSpace(b, ve)
		if i >= len(b) {
			return nil, 0, false
		}
		if b[i] == '}' {
			return m, i + 1, true
		}
		if b[i] != ',' {
			return nil, 0, false
		}
		i = skipSpace(b, i+1)
	}
}

// categorizedOf reads the third element {"structuredMetadata":{…},"parsed":{…}}: by hand for the usual shape, by the
// general decoder for any other.
func categorizedOf(b []byte, intern map[string]string) (meta, parsed map[string]string) {
	i := skipSpace(b, 0)
	if i < len(b) && b[i] == '{' {
		i = skipSpace(b, i+1)
		var m, p map[string]string
		got := 0
		for ke := stringEnd(b, i); ke > 0; ke = stringEnd(b, i) {
			k, err := jsonString(b[i:ke])
			if err != nil {
				break
			}
			i = skipSpace(b, ke)
			if i >= len(b) || b[i] != ':' {
				break
			}
			var next int
			var ok bool
			var dst map[string]string
			if dst, next, ok = flatStrings(b, i+1, intern); !ok {
				break
			}
			switch k {
			case "structuredMetadata":
				m = dst
			case "parsed":
				p = dst
			}
			got++
			i = skipSpace(b, next)
			if i < len(b) && b[i] == '}' && skipSpace(b, i+1) == len(b) {
				return m, p
			}
			if i >= len(b) || b[i] != ',' {
				break
			}
			i = skipSpace(b, i+1)
		}
	}
	// the first value of b, as the general decoder reads the third element of a value
	var extra categorizedExtra
	if json.NewDecoder(bytes.NewReader(b)).Decode(&extra) == nil {
		return extra.Meta, extra.Parsed
	}
	return nil, nil
}

type categorizedExtra struct {
	Meta   map[string]string `json:"structuredMetadata"`
	Parsed map[string]string `json:"parsed"`
}

func (v *lokiValue) UnmarshalJSON(b []byte) error {
	// the usual shape ["ts","line"] or ["ts","line",{...}] is cut by hand; anything else goes the general way
	if len(b) > 1 && b[0] == '[' {
		if end := stringEnd(b, 1); end > 0 && end < len(b) && b[end] == ',' {
			if end2 := stringEnd(b, end+1); end2 > 0 && end2 < len(b) {
				switch b[end2] {
				case ']':
					ts, e1 := jsonString(b[1:end])
					line, e2 := jsonString(b[end+1 : end2])
					if e1 == nil && e2 == nil {
						v.TS, v.Line = ts, line
						return nil
					}
				case ',':
					ts, e1 := jsonString(b[1:end])
					line, e2 := jsonString(b[end+1 : end2])
					if b[len(b)-1] == ']' && e1 == nil && e2 == nil {
						v.TS, v.Line = ts, line
						v.Extra = bytes.Clone(b[end2+1 : len(b)-1])
						return nil
					}
				}
			}
		}
	}
	v.TS, v.Line, v.Extra = "", "", nil
	var parts []json.RawMessage
	if err := json.Unmarshal(b, &parts); err != nil {
		return err
	}
	// fewer than two elements read as an empty line, as the [2]string shape does
	if len(parts) > 0 {
		var err error
		if v.TS, err = jsonString(parts[0]); err != nil {
			return err
		}
	}
	if len(parts) > 1 {
		var err error
		if v.Line, err = jsonString(parts[1]); err != nil {
			return err
		}
	}
	if len(parts) > 2 {
		v.Extra = bytes.Clone(parts[2])
	}
	return nil
}

// Result is a page of lines, newest first unless the request was forward.
// Truncated means the store had more in the range: ask again with End (or
// Start, going forward) set to Oldest (Newest).
type Result struct {
	Lines     []Line    `json:"lines"`
	Truncated bool      `json:"truncated"`
	Oldest    time.Time `json:"oldest,omitempty"`
	Newest    time.Time `json:"newest,omitempty"`
	Bytes     int64     `json:"bytes"`
	Query     string    `json:"-"`
	// EffectiveQuery is the LogQL actually sent for a query someone wrote
	// (Searcher.Query): theirs with the cluster and namespace matchers added.
	EffectiveQuery string `json:"effectiveQuery,omitempty"`
	// HiddenNamespace says a search across namespaces left this one out, which a structured search's answer shows nowhere else.
	HiddenNamespace string `json:"hiddenNamespace,omitempty"`
	// ResultType is set for a query run with QueryRequest.Metric: "streams"
	// (Lines) or "matrix" (Series, at most MaxSeries, Truncated past it).
	ResultType string   `json:"resultType,omitempty"`
	Series     []Series `json:"series,omitempty"`
	// FieldSources: see the type; only on a read of Loki that asked for sources and was answered with categorized labels.
	FieldSources *FieldSources `json:"fieldSources,omitempty"`
	// Streams are the stream label sets Line.Stream points into, and LabelsCut says a cap left labels out; both only
	// for a read that asked for sources.
	Streams     []map[string]string `json:"streams,omitempty"`
	LabelsCut   bool                `json:"labelsCut,omitempty"`
	StepSeconds int64               `json:"stepSeconds,omitempty"`
	// EstimatedBytes is what the store's index put the query's streams at before it ran (Config.QueryMaxBytes set).
	EstimatedBytes *int64 `json:"estimatedBytes,omitempty"`
	// SeriesTotal is how many series the store answered a metric query with, Series' length or more when Truncated.
	SeriesTotal int `json:"seriesTotal,omitempty"`
	// Backend is the kind of the store that answered, set only where the cluster's store is VictoriaLogs or the deployment's default is.
	Backend string `json:"backend,omitempty"`
	// NamespaceLabel is the name this cluster's store keeps a stream's namespace under, on a query someone wrote.
	NamespaceLabel string `json:"namespaceLabel,omitempty"`
	// Warnings are why the answer may not be whole: what the store said about it, or lines it sent that could not be
	// shown (at most maxWarnings, each cut at maxWarningRunes).
	Warnings []string `json:"warnings,omitempty"`
}

const (
	maxWarnings     = 5
	maxWarningRunes = 300
)

// keptWarnings is warnings as an answer keeps them.
func keptWarnings(warnings []string) []string {
	if len(warnings) > maxWarnings {
		warnings = warnings[:maxWarnings]
	}
	var out []string
	for _, w := range warnings {
		w = response.Answer(w)
		if r := []rune(w); len(r) > maxWarningRunes {
			w = string(r[:maxWarningRunes]) + "…"
		}
		out = append(out, w)
	}
	return out
}

// Series is one series of a metric query, in the shape of a Prometheus range
// result: its labels and [unix seconds, value] points.
type Series struct {
	Metric map[string]string `json:"metric"`
	Points []Point           `json:"points"`
}

// Point is one sample of a Series.
type Point struct {
	T float64 `json:"t"`
	V float64 `json:"v"`
}

// MaxSeries caps a metric query's series.
const MaxSeries = 100

// ErrTimeout marks a search the store did not answer in time.
var ErrTimeout = errors.New("log store did not answer in time")

// ErrNotLogQuery is a query the store answered with samples, not log lines.
var ErrNotLogQuery = errors.New("only log queries are run here, not metric queries")

// StoreError is a non-200 answer from the store.
type StoreError struct {
	Status int
	Body   string
	// NotRun is a VictoriaLogs 400: the store said the query was not run, which the caller is to fix.
	NotRun bool
}

func (e *StoreError) Error() string {
	return fmt.Sprintf("log store answered %d: %s", e.Status, e.Body)
}

// loki reads /loki/api/v1/query_range.
type loki struct {
	cfg        Config
	http       *http.Client
	registered *http.Client // for a Store with Registered set
}

func newLoki(cfg Config) *loki {
	return &loki{cfg: cfg, http: &http.Client{Timeout: cfg.Timeout, CheckRedirect: storeurl.InstallerRedirect}, registered: storeurl.Client(cfg.Timeout)}
}

// lokiAnswer is a query_range answer whose stream values are V: [2]string, or lokiValue where categorized labels were asked.
type lokiAnswer[V any] struct {
	Status string `json:"status"`
	Data   struct {
		ResultType    string   `json:"resultType"`
		EncodingFlags []string `json:"encodingFlags"`
		Result        []struct {
			Stream map[string]string `json:"stream"`
			Values []V               `json:"values"`
		} `json:"result"`
		Stats struct {
			Summary struct {
				TotalBytesProcessed int64 `json:"totalBytesProcessed"`
			} `json:"summary"`
		} `json:"stats"`
	} `json:"data"`
}

// get asks store for path with the store's headers.
func (l *loki) get(ctx context.Context, store Store, path string, params url.Values) (*http.Response, error) {
	return l.send(ctx, store, path, params, true)
}

// send is get; a Service store's read goes through its cluster's API server,
// and without wait it is answered busy at once when that cluster has no free place.
func (l *loki) send(ctx context.Context, store Store, path string, params url.Values, wait bool) (*http.Response, error) {
	var headers map[string]string
	if store.Tenant != "" {
		headers = map[string]string{"X-Scope-OrgID": store.Tenant}
	}
	return l.sendWith(ctx, store, path, params, wait, headers)
}

// sendSources is send that asks for categorized labels.
func (l *loki) sendSources(ctx context.Context, store Store, path string, params url.Values) (*http.Response, error) {
	headers := map[string]string{categorizeHeader: categorizeFlag}
	if store.Tenant != "" {
		headers["X-Scope-OrgID"] = store.Tenant
	}
	return l.sendWith(ctx, store, path, params, true, headers)
}

// sendWith is send with the store's tenant headers given by the caller: Loki's send gives X-Scope-OrgID, a
// VictoriaLogs read AccountID and ProjectID.
func (l *loki) sendWith(ctx context.Context, store Store, path string, params url.Values, wait bool, headers map[string]string) (*http.Response, error) {
	if store.Service != nil {
		return store.through.getWith(ctx, *store.Service, headers, path, params, wait)
	}
	hreq, err := http.NewRequestWithContext(ctx, http.MethodGet, store.URL+path+"?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	hreq.Header.Set("Accept", "application/json")
	if store.AuthHeader != "" {
		hreq.Header.Set("Authorization", store.AuthHeader)
	}
	for k, v := range headers {
		hreq.Header.Set(k, v)
	}
	client := l.http
	if store.Registered {
		client = l.registered
	}
	if store.urlPlaces == nil {
		return client.Do(hreq)
	}
	// the URL's turns (LOG_SEARCH_URL_CONCURRENCY): the client's timeout starts once the turn is taken
	release, err := takeTurn(ctx, store.urlPlaces, store.urlQueue, wait, &BusyError{Places: store.urlPlaces.Cap(), RetryAfter: store.urlQueue, URL: true})
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(hreq)
	if err != nil {
		release()
		return nil, err
	}
	resp.Body = &placeBody{ReadCloser: resp.Body, done: release}
	return resp, nil
}

// healthy asks store for its label names over the last five minutes: a 200
// means the URL, the credentials and the tenant all work.
func (l *loki) healthy(ctx context.Context, store Store) (bool, string) {
	if err := l.health(ctx, store); err != nil {
		return false, err.Error()
	}
	return true, ""
}

// health is healthy's answer as an error. A Service store whose cluster has no
// free place is not asked (ErrBusy).
func (l *loki) health(ctx context.Context, store Store) error {
	now := time.Now()
	params := url.Values{}
	params.Set("start", strconv.FormatInt(now.Add(-5*time.Minute).UnixNano(), 10))
	params.Set("end", strconv.FormatInt(now.UnixNano(), 10))
	resp, err := l.send(ctx, store, "/loki/api/v1/labels", params, false)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || isTimeout(err) {
			return ErrTimeout
		}
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
	if resp.StatusCode != http.StatusOK {
		return &StoreError{Status: resp.StatusCode, Body: storeAnswer(body, 0)}
	}
	return nil
}

// search runs a structured request: the query is built from its filters.
func (l *loki) search(ctx context.Context, req Request, store Store, clusterValue string) (Result, error) {
	return l.run(ctx, store, l.cfg.LogQL(req, clusterValue), req.Start, req.End, req.Limit, req.Forward, false)
}

// run sends query to store's query_range and reads the streams back.
func (l *loki) run(ctx context.Context, store Store, query string, start, end time.Time, limit int, forward, sources bool) (Result, error) {
	return l.rangeQuery(ctx, store, query, start, end, limit, forward, 0, false, sources)
}

// rangeQuery is run that, with metric, also reads a metric query's samples
// (at step, when set) instead of refusing them.
func (l *loki) rangeQuery(ctx context.Context, store Store, query string, start, end time.Time, limit int, forward bool, step time.Duration, metric, sources bool) (Result, error) {
	params := url.Values{}
	params.Set("query", query)
	params.Set("start", strconv.FormatInt(start.UnixNano(), 10))
	params.Set("end", strconv.FormatInt(end.UnixNano(), 10))
	params.Set("limit", strconv.Itoa(limit))
	direction := "backward"
	if forward {
		direction = "forward"
	}
	params.Set("direction", direction)
	if step > 0 {
		params.Set("step", strconv.FormatInt(int64(step/time.Second), 10))
	}

	var resp *http.Response
	var err error
	if sources && !metric {
		resp, err = l.sendSources(ctx, store, "/loki/api/v1/query_range", params)
	} else {
		resp, err = l.get(ctx, store, "/loki/api/v1/query_range", params)
	}
	if err != nil {
		return Result{Query: query}, readFailed(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(readroom.Body(ctx, resp.Body), 32<<20))
	if err != nil {
		return Result{Query: query}, readFailed(err)
	}
	if resp.StatusCode != http.StatusOK {
		msg := storeAnswer(body, 300)
		return Result{Query: query}, &StoreError{Status: resp.StatusCode, Body: msg}
	}
	// the kind first: a metric query's samples are [number, string] pairs,
	// which the streams shape would not read
	var kind struct {
		Data struct {
			ResultType string `json:"resultType"`
		} `json:"data"`
		// Loki's own account of an answer it made with part of the data
		Warnings []string `json:"warnings"`
	}
	if err := json.Unmarshal(body, &kind); err != nil {
		return Result{Query: query}, fmt.Errorf("log store: unreadable answer: %w", err)
	}
	if metric && kind.Data.ResultType == "matrix" {
		return readMatrix(body, query, step)
	}
	if kind.Data.ResultType != "streams" {
		return Result{Query: query}, fmt.Errorf("%w (the store answered with %q)", ErrNotLogQuery, kind.Data.ResultType)
	}
	res := Result{Query: query, Lines: []Line{}, Warnings: keptWarnings(kind.Warnings)}
	if metric {
		res.ResultType = "streams"
	}
	if sources && !metric {
		var lr lokiAnswer[lokiValue]
		if err := json.Unmarshal(body, &lr); err != nil {
			return Result{Query: query}, fmt.Errorf("log store: unreadable answer: %w", err)
		}
		res.Bytes = lr.Data.Stats.Summary.TotalBytesProcessed
		l.readCategorized(&res, lr)
	} else {
		var lr lokiAnswer[[2]string]
		if err := json.Unmarshal(body, &lr); err != nil {
			return Result{Query: query}, fmt.Errorf("log store: unreadable answer: %w", err)
		}
		res.Bytes = lr.Data.Stats.Summary.TotalBytesProcessed
		for _, s := range lr.Data.Result {
			for _, v := range s.Values {
				ns, err := strconv.ParseInt(v[0], 10, 64)
				if err != nil {
					continue
				}
				res.Lines = append(res.Lines, l.line(ns, v[1], s.Stream))
			}
		}
	}
	// Loki applies the limit across streams but returns them stream by stream.
	sort.SliceStable(res.Lines, func(i, j int) bool {
		if forward {
			return res.Lines[i].TS.Before(res.Lines[j].TS)
		}
		return res.Lines[i].TS.After(res.Lines[j].TS)
	})
	if len(res.Lines) > limit {
		res.Lines = res.Lines[:limit]
	}
	res.Truncated = len(res.Lines) == limit
	if sources && !metric {
		addLineLabels(&res)
	}
	if n := len(res.Lines); n > 0 {
		first, last := res.Lines[0].TS, res.Lines[n-1].TS
		if forward {
			res.Oldest, res.Newest = first, last
		} else {
			res.Oldest, res.Newest = last, first
		}
	}
	return res, nil
}

// line is one log line of a stream (or of all a line's fields): the console's rows read from labels by the configured names.
func (l *loki) line(ns int64, text string, labels map[string]string) Line {
	line := Line{
		TS:        time.Unix(0, ns).UTC(),
		Namespace: labels[l.cfg.Labels.Namespace],
		Pod:       labels[l.cfg.Labels.Pod],
		Container: labels[l.cfg.Labels.Container],
		Line:      text,
	}
	if l.cfg.Labels.Service != "" {
		line.Service = labels[l.cfg.Labels.Service]
	}
	if l.cfg.TraceID != nil {
		line.TraceID = l.cfg.TraceID(labels, text)
	}
	return line
}

// view is one value's fields where a categorized answer keeps them: the stream's indexed labels, the value's structured
// metadata and what the query's parser stages extracted. A key is read from the stream first, then the metadata, then
// the parsed fields, which is what the one label set of an uncategorized answer is.
type view struct{ stream, meta, parsed map[string]string }

// find is the value of key and the source that has it ("label", "metadata" or "parsed").
func (v view) find(key string) (value, source string, ok bool) {
	if x, ok := v.stream[key]; ok {
		return x, "label", true
	}
	if x, ok := v.meta[key]; ok {
		return x, "metadata", true
	}
	x, ok := v.parsed[key]
	return x, "parsed", ok
}

func (v view) get(key string) string {
	x, _, _ := v.find(key)
	return x
}

// traceID is the trace ID of a value as the configured reader finds it in the fields and the text, and the source it came
// from ("" for the text, or where the reader is not told its labels). Only the labels the reader looks at are put together,
// and only where one of them is not on the stream (in scratch, which the next value reuses).
func (l *loki) traceID(v view, text string, scratch map[string]string) (id, source string) {
	if l.cfg.TraceID == nil {
		return "", ""
	}
	labels := v.stream
	tl := l.cfg.TraceLabels
	switch {
	case len(tl) > 0:
		var small map[string]string
		for _, n := range tl {
			if _, onStream := v.stream[n]; onStream {
				continue
			}
			if x, _, ok := v.find(n); ok {
				if small == nil {
					small = scratch
					clear(small)
					for _, m := range tl {
						if y, ok := v.stream[m]; ok {
							small[m] = y
						}
					}
				}
				small[n] = x
			}
		}
		if small != nil {
			labels = small
		}
	case len(v.meta) > 0 || len(v.parsed) > 0:
		labels = make(map[string]string, len(v.stream)+len(v.meta)+len(v.parsed))
		for _, m := range []map[string]string{v.stream, v.meta, v.parsed} {
			for k, x := range m {
				if _, dup := labels[k]; !dup {
					labels[k] = x
				}
			}
		}
	}
	id = l.cfg.TraceID(labels, text)
	if id == "" {
		return "", ""
	}
	if len(tl) > 0 {
		for _, n := range tl {
			if x, src, ok := v.find(n); ok && strings.EqualFold(strings.TrimSpace(x), id) {
				return id, src
			}
		}
		return id, ""
	}
	for _, c := range []struct {
		name string
		m    map[string]string
	}{{"label", v.stream}, {"metadata", v.meta}, {"parsed", v.parsed}} {
		if len(c.m) > 0 && l.cfg.TraceID(c.m, "") == id {
			return id, c.name
		}
	}
	return id, ""
}

// readCategorized reads an answer to a read that asked for sources into res. Categorized, the stream has only the indexed
// labels and each value its structured metadata and parsed fields: the rows are read from all three (what an
// uncategorized answer's stream is), and FieldSources says which of the three each row came from, for an answer with
// lines. An answer without the flag (an older Loki) is read as it is, with no sources.
func (l *loki) readCategorized(res *Result, lr lokiAnswer[lokiValue]) {
	categorized := slices.Contains(lr.Data.EncodingFlags, categorizeFlag)
	labelKeys, metaKeys, parsedKeys := map[string]bool{}, map[string]bool{}, map[string]bool{}
	note := func(set map[string]bool, m map[string]string) {
		for k := range m {
			if !set[k] {
				set[k] = true
			}
		}
	}
	lb := l.cfg.Labels
	intern := map[string]string{}
	scratch := make(map[string]string, len(l.cfg.TraceLabels))
	var traceSource string
	traceSeen, traceMixed := false, false
	for _, s := range lr.Data.Result {
		if categorized {
			note(labelKeys, s.Stream)
		}
		set := keptSet(s.Stream)
		for _, x := range s.Values {
			ns, err := strconv.ParseInt(x.TS, 10, 64)
			if err != nil {
				continue
			}
			// a third element that is not the categorized object is left out, not an error
			var meta, parsed map[string]string
			if len(x.Extra) > 0 {
				meta, parsed = categorizedOf(x.Extra, intern)
			}
			v := view{s.Stream, meta, parsed}
			if categorized {
				note(metaKeys, meta)
				note(parsedKeys, parsed)
			}
			line := Line{TS: time.Unix(0, ns).UTC(), Namespace: v.get(lb.Namespace), Pod: v.get(lb.Pod), Container: v.get(lb.Container), Line: x.Line}
			if lb.Service != "" {
				line.Service = v.get(lb.Service)
			}
			id, src := l.traceID(v, x.Line, scratch)
			line.TraceID = id
			if id != "" {
				if traceSeen && src != traceSource {
					traceMixed = true
				}
				traceSeen, traceSource = true, src
			}
			// without the flag the stream's set is all there is
			kept := levelLine{label: s.Stream}
			if categorized {
				kept.meta, kept.field = meta, parsed
			}
			line.src = keptLine(kept, set)
			res.Lines = append(res.Lines, line)
		}
	}
	if !categorized || len(res.Lines) == 0 {
		return
	}
	of := func(key string) string {
		if key == "" {
			return ""
		}
		n, name := 0, ""
		for _, c := range []struct {
			name string
			set  map[string]bool
		}{{"label", labelKeys}, {"metadata", metaKeys}, {"parsed", parsedKeys}} {
			if c.set[key] {
				n, name = n+1, c.name
			}
		}
		if n == 1 {
			return name
		}
		return ""
	}
	fs := &FieldSources{Rows: map[string]string{}}
	for row, key := range map[string]string{"namespace": lb.Namespace, "pod": lb.Pod, "container": lb.Container, "service": lb.Service} {
		if src := of(key); src != "" {
			fs.Rows[row] = src
		}
	}
	if traceSeen && !traceMixed && traceSource != "" {
		fs.Rows["traceId"] = traceSource
	}
	for k := range parsedKeys {
		if of(k) == "parsed" {
			fs.Parsed = append(fs.Parsed, k)
		}
	}
	sort.Strings(fs.Parsed)
	if len(fs.Parsed) > MaxSourceKeys {
		fs.Parsed = fs.Parsed[:MaxSourceKeys]
	}
	res.FieldSources = fs
}

// readFailed is a read of the store that failed, asking or reading the
// answer: ErrTimeout once its time ran out, a busy or refused read of a
// Service store as it is.
func readFailed(err error) error {
	var serr *ServiceError
	switch {
	case errors.Is(err, context.DeadlineExceeded) || isTimeout(err):
		return ErrTimeout
	case errors.Is(err, ErrBusy), errors.As(err, &serr):
		return err
	}
	return fmt.Errorf("log store: %w", err)
}

func isTimeout(err error) bool {
	var t interface{ Timeout() bool }
	return errors.As(err, &t) && t.Timeout()
}
