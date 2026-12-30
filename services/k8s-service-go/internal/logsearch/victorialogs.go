package logsearch

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
)

// vlogs reads VictoriaLogs (/select/logsql/…), asking with the same transport, credentials and turns as loki.
type vlogs struct {
	cfg Config
	l   *loki
}

func newVlogs(cfg Config) *vlogs { return &vlogs{cfg: cfg, l: newLoki(cfg)} }

// The paths a read may ask; a read of any other path is refused before it is sent.
const (
	vlQueryPath       = "/select/logsql/query"
	vlStatsPath       = "/select/logsql/stats_query"
	vlStatsRangePath  = "/select/logsql/stats_query_range"
	vlFieldNamesPath  = "/select/logsql/field_names"
	vlFieldValuesPath = "/select/logsql/field_values"
)

var vlPaths = map[string]bool{vlQueryPath: true, vlStatsPath: true, vlStatsRangePath: true, vlFieldNamesPath: true, vlFieldValuesPath: true}

// vlBodyMax is the most of an answer's lines that is read, as Loki's.
const vlBodyMax = 32 << 20

// tenantError is a registered tenant that is not AccountID[:ProjectID].
type tenantError struct{ tenant string }

func (e *tenantError) Error() string {
	return fmt.Sprintf("log store: tenant %q is not AccountID[:ProjectID] (VictoriaLogs)", e.tenant)
}

// vlDuration writes d as VictoriaLogs reads it: whole seconds as "<n>s", else milliseconds.
func vlDuration(d time.Duration) string {
	if d%time.Second == 0 {
		return strconv.FormatInt(int64(d/time.Second), 10) + "s"
	}
	return strconv.FormatInt(d.Milliseconds(), 10) + "ms"
}

func vlTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

// get asks store for one of the paths, the range and the scope on every request: scope is also what the store is
// told to keep every stream of the query to (extra_stream_filters).
func (v *vlogs) get(ctx context.Context, store Store, path string, params url.Values, scope []Matcher, start, end time.Time) (*http.Response, error) {
	if !vlPaths[path] {
		return nil, fmt.Errorf("log store: %s is not a path the console reads", path)
	}
	account, project, err := ParseTenant(store.Tenant)
	if err != nil {
		return nil, &tenantError{tenant: store.Tenant}
	}
	if len(scope) > 0 {
		params.Set("extra_stream_filters", vlExtraFilter(scope))
	}
	params.Set("timeout", vlDuration(v.cfg.Timeout))
	params.Set("start", vlTime(start))
	params.Set("end", vlTime(end))
	var h map[string]string
	if account != "" {
		h = map[string]string{"AccountID": account, "ProjectID": project}
	}
	return v.l.sendWith(ctx, store, path, params, true, h)
}

// failed is a read that went wrong before an answer: a tenant of another form as it is, the rest as Loki's.
func vlFailed(err error) error {
	var te *tenantError
	if errors.As(err, &te) {
		return err
	}
	return readFailed(err)
}

// vlStatus is a non-200 answer as an error: 400 says the LogsQL was not run.
func vlStatus(status int, body []byte) error {
	msg := storeAnswer(body, 300)
	if status == http.StatusBadRequest {
		msg = "VictoriaLogs could not run the LogsQL: " + msg
		return &StoreError{Status: status, Body: msg, NotRun: true}
	}
	return &StoreError{Status: status, Body: msg}
}

// readAll reads a 200 answer's body (at most limit bytes); other answers come back as errors.
func vlReadAll(resp *http.Response, limit int64) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(readroom.Body(resp.Request.Context(), resp.Body), limit))
	if err != nil {
		return nil, readFailed(err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, vlStatus(resp.StatusCode, body)
	}
	return body, nil
}

// effective is what a read is told, for the audit row and the screen: the stream filter and the query as sent.
func vlEffective(scope []Matcher, query string) string {
	if len(scope) == 0 {
		return "query=" + query
	}
	return "extra_stream_filters=" + vlExtraFilter(scope) + " query=" + query
}

func (v *vlogs) search(ctx context.Context, req Request, store Store, value string) (Result, error) {
	sel := v.cfg.Selection(req, value)
	return v.lines(ctx, store, sel.LogsQL(), sel.Stream, req.Start, req.End, req.Limit, req.Forward, false)
}

// lines reads query's lines as a Result, newest first unless forward, at most limit; with sources, with their labels.
func (v *vlogs) lines(ctx context.Context, store Store, query string, scope []Matcher, start, end time.Time, limit int, forward, sources bool) (Result, error) {
	params := url.Values{}
	params.Set("query", query)
	params.Set("limit", strconv.Itoa(limit))
	if forward {
		params.Set("sort_direction", "asc")
	}
	resp, err := v.get(ctx, store, vlQueryPath, params, scope, start, end)
	if err != nil {
		return Result{Query: query}, vlFailed(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, err := vlReadAll(resp, 8<<10)
		return Result{Query: query}, err
	}
	res := Result{Query: query, Lines: []Line{}}
	lr := &io.LimitedReader{R: readroom.Body(ctx, resp.Body), N: vlBodyMax}
	br := bufio.NewReaderSize(lr, 64<<10)
	unshown := 0
	var sets map[string]*labelSet
	if sources {
		sets = map[string]*labelSet{}
	}
	for {
		raw, err := br.ReadBytes('\n')
		if err != nil && err != io.EOF {
			return Result{Query: query}, readFailed(err)
		}
		if err == io.EOF && lr.N == 0 && (len(raw) == 0 || raw[len(raw)-1] != '\n') {
			// the read stopped at its cap in the middle of a line: that half is dropped
			res.Truncated = true
			break
		}
		if line, ok := v.lineOf(raw, sets); ok {
			res.Lines = append(res.Lines, line)
		} else if len(bytes.TrimSpace(raw)) > 0 {
			unshown++
		}
		if err == io.EOF {
			break
		}
	}
	if lr.N == 0 {
		res.Truncated = true
	}
	warnings := vlPartial(resp)
	if unshown > 0 {
		warnings = append(warnings, fmt.Sprintf("%d rows of the answer have no _time and are not shown as log lines: a pipe such as uniq or fields removes it (a stats query gives numbers)", unshown))
	}
	res.Warnings = keptWarnings(warnings)
	sort.SliceStable(res.Lines, func(i, j int) bool {
		if forward {
			return res.Lines[i].TS.Before(res.Lines[j].TS)
		}
		return res.Lines[i].TS.After(res.Lines[j].TS)
	})
	if len(res.Lines) > limit {
		res.Lines = res.Lines[:limit]
	}
	if len(res.Lines) == limit {
		res.Truncated = true
	}
	if sources {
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

// vlPartial is the warning of an answer a VictoriaLogs cluster made without all of its storage nodes, which it gives
// only where partial answers are allowed and marks with the VL-Partial-Response header
// (docs.victoriametrics.com/victorialogs/querying, "Partial responses").
func vlPartial(resp *http.Response) []string {
	switch resp.Header.Get("VL-Partial-Response") {
	case "true":
		return []string{"the log store answered with part of the data: not all of its storage nodes answered, so lines or counts may be missing"}
	case "unknown":
		return []string{"the log store cannot say whether all of its storage nodes answered, so lines or counts may be missing"}
	}
	return nil
}

// lineOf reads one answer line (one JSON object, its fields strings).
func (v *vlogs) lineOf(raw []byte, sets map[string]*labelSet) (Line, bool) {
	raw = []byte(strings.TrimSpace(string(raw)))
	if len(raw) == 0 {
		return Line{}, false
	}
	var f map[string]string
	if json.Unmarshal(raw, &f) != nil {
		return Line{}, false
	}
	ts, err := time.Parse(time.RFC3339Nano, f["_time"])
	if err != nil {
		return Line{}, false
	}
	line := Line{TS: ts.UTC(), Namespace: f[v.cfg.Labels.Namespace], Pod: f[v.cfg.Labels.Pod], Container: f[v.cfg.Labels.Container], Line: f["_msg"]}
	if v.cfg.Labels.Service != "" {
		line.Service = f[v.cfg.Labels.Service]
	}
	if v.cfg.TraceID != nil {
		line.TraceID = v.cfg.TraceID(f, f["_msg"])
	}
	// sets is nil for a read that did not ask for sources: nothing of the fields is kept then
	if sets != nil {
		line.src = vlLineLabels(f, sets)
	}
	return line, true
}

// query runs a LogsQL query written by hand or by the AI: its text goes as it is and the scope goes as
// extra_stream_filters, which the store applies to every stream the query reads.
func (v *vlogs) query(ctx context.Context, req QueryRequest, store Store, value string) (Result, error) {
	scope := v.cfg.scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace)
	eff := vlEffective(scope, req.Query)
	if err := checkLogsQL(req.Query); err != nil {
		return Result{}, err
	}
	var res Result
	var err error
	switch metric := isStats(req.Query); {
	case metric && !req.Metric:
		err = fmt.Errorf("%w (the query ends in a stats pipe)", ErrNotLogQuery)
	case metric && req.Instant:
		res, err = v.statsInstant(ctx, store, req.Query, scope, req.Start, req.End)
	case metric:
		res, err = v.statsRange(ctx, store, req.Query, scope, req.Start, req.End, req.Step)
	case req.Metric && req.Instant:
		err = fmt.Errorf("%w (with VictoriaLogs a read at one time takes a stats query, one ending in | stats …)", ErrNotMetricQuery)
	default:
		res, err = v.lines(ctx, store, req.Query, scope, req.Start, req.End, req.Limit, req.Forward, req.Sources && !req.Metric)
		if req.Metric && err == nil {
			res.ResultType = "streams"
		}
	}
	res.EffectiveQuery = eff
	return res, err
}

// statsRange reads a stats query's points per step. A step of 0 is what Loki's server picks: a 250th of the range, at
// least a second (grafana/loki v3.7.0 pkg/loghttp/params.go defaultQueryRangeStep).
func (v *vlogs) statsRange(ctx context.Context, store Store, query string, scope []Matcher, start, end time.Time, step time.Duration) (Result, error) {
	if step <= 0 {
		step = time.Duration(math.Max(math.Floor(end.Sub(start).Seconds()/250), 1)) * time.Second
	}
	// VictoriaLogs documents no limit of its own on the points: at most as many as Loki and Prometheus answer
	// (11 000 a series), and never a step under a second.
	step = max(step, time.Duration(math.Ceil(end.Sub(start).Seconds()/vlMaxSteps))*time.Second, time.Second)
	params := url.Values{}
	params.Set("query", query)
	params.Set("step", strconv.FormatInt(int64(step/time.Second), 10)+"s")
	resp, err := v.get(ctx, store, vlStatsRangePath, params, scope, start, end)
	if err != nil {
		return Result{Query: query}, vlFailed(err)
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, vlBodyMax)
	if err != nil {
		return Result{Query: query}, err
	}
	res, err := readMatrix(body, query, step)
	res.Warnings = keptWarnings(append(res.Warnings, vlPartial(resp)...))
	return res, err
}

// vlMaxSteps is the most steps a stats range read asks.
const vlMaxSteps = 11000

// statsInstant reads a stats query at one time, end: a vector, a series a sample.
func (v *vlogs) statsInstant(ctx context.Context, store Store, query string, scope []Matcher, start, end time.Time) (Result, error) {
	params := url.Values{}
	params.Set("query", query)
	params.Set("time", vlTime(end))
	resp, err := v.get(ctx, store, vlStatsPath, params, scope, start, end)
	if err != nil {
		return Result{Query: query}, vlFailed(err)
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, vlBodyMax)
	if err != nil {
		return Result{Query: query}, err
	}
	res, err := readVector(body, query)
	res.Warnings = keptWarnings(append(res.Warnings, vlPartial(resp)...))
	return res, err
}

// labels lists the field names (name empty) or name's values of the scope's streams.
func (v *vlogs) labels(ctx context.Context, store Store, req LabelsRequest, value string) (LabelsResult, error) {
	scope := v.cfg.scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace)
	selector := StreamFilter(scope)
	params := url.Values{}
	params.Set("query", selector)
	path := vlFieldNamesPath
	if req.Label != "" {
		path = vlFieldValuesPath
		params.Set("field", req.Label)
		params.Set("limit", strconv.Itoa(MaxLabelValues+1))
	}
	resp, err := v.get(ctx, store, path, params, scope, req.Start, req.End)
	if err != nil {
		return LabelsResult{}, vlFailed(err)
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, 8<<20)
	if err != nil {
		return LabelsResult{}, err
	}
	var lr struct {
		Values []struct {
			Value string `json:"value"`
			Hits  int64  `json:"hits"`
		} `json:"values"`
	}
	if err := json.Unmarshal(body, &lr); err != nil {
		return LabelsResult{}, fmt.Errorf("log store: unreadable answer: %w", err)
	}
	res := LabelsResult{Label: req.Label, Values: []string{}, Selector: selector, Warnings: vlPartial(resp)}
	hits := map[string]int64{}
	for _, x := range lr.Values {
		if req.Label == "" && strings.HasPrefix(x.Value, "_") {
			continue // the store's own fields (_time, _msg, _stream …)
		}
		res.Values = append(res.Values, x.Value)
		hits[x.Value] = x.Hits
	}
	if req.Label == "" {
		res.Values, res.Truncated = keepNames(res.Values, v.cfg.Labels)
	} else {
		sort.Strings(res.Values)
		if len(res.Values) > MaxLabelValues {
			res.Values, res.Truncated = res.Values[:MaxLabelValues], true
		}
	}
	// field_values zeroes every hits once its limit is reached, so counts are given only for a whole list in which
	// each value has at least one hit; field names (no label) are not counted.
	if req.Label != "" && !res.Truncated && len(res.Values) > 0 {
		counts := make([]int64, len(res.Values))
		for i, v := range res.Values {
			if hits[v] <= 0 {
				counts = nil
				break
			}
			counts[i] = hits[v]
		}
		res.Counts = counts
	}
	return res, nil
}

// patterns groups the scope's lines by their shape, most lines first.
func (v *vlogs) patterns(ctx context.Context, store Store, req QueryRequest, value string) (PatternsResult, error) {
	scope := v.cfg.scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace)
	selector := strings.TrimSpace(req.Query)
	if selector == "" || selector == "{}" {
		selector = "*"
	}
	if hasPipe(selector) {
		return PatternsResult{}, fmt.Errorf("%w: the patterns selector is a LogsQL filter without pipes", ErrInvalidLogQL)
	}
	if err := checkLogsQL(selector); err != nil {
		return PatternsResult{}, err
	}
	sep := " "
	if strings.Contains(selector, "#") {
		sep = "\n " // a comment at the selector's end must not take the pipes after it
	}
	query := selector + sep + "| collapse_nums prettify | stats by (_msg) count() hits, min(_time) first, max(_time) last | sort by (hits desc) | limit 500"
	eff := vlEffective(scope, query)
	rows, err := v.rows(ctx, store, query, scope, req.Start, req.End)
	if err != nil {
		return PatternsResult{EffectiveQuery: eff}, err
	}
	res := PatternsResult{Patterns: []Pattern{}, Total: len(rows), EffectiveQuery: eff}
	for _, f := range rows {
		p := Pattern{Pattern: f["_msg"]}
		if r := []rune(p.Pattern); len(r) > maxPatternText {
			p.Pattern = string(r[:maxPatternText]) + "…"
		}
		p.Count, _ = strconv.ParseInt(f["hits"], 10, 64)
		p.First = parseTime(f["first"])
		p.Last = parseTime(f["last"])
		res.Patterns = append(res.Patterns, p)
	}
	if len(res.Patterns) > MaxPatterns {
		res.Patterns, res.Truncated = res.Patterns[:MaxPatterns], true
	}
	return res, nil
}

func parseTime(s string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}
	}
	return t.UTC()
}

// rows runs a query that ends in stats and reads its rows (each a JSON object of string fields).
func (v *vlogs) rows(ctx context.Context, store Store, query string, scope []Matcher, start, end time.Time) ([]map[string]string, error) {
	params := url.Values{}
	params.Set("query", query)
	resp, err := v.get(ctx, store, vlQueryPath, params, scope, start, end)
	if err != nil {
		return nil, vlFailed(err)
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, vlBodyMax)
	if err != nil {
		return nil, err
	}
	var out []map[string]string
	for _, raw := range strings.Split(string(body), "\n") {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		var f map[string]string
		if json.Unmarshal([]byte(raw), &f) != nil {
			continue
		}
		out = append(out, f)
	}
	return out, nil
}

// health asks for the field names of the last five minutes of the cluster's streams: a 200 means the URL, the
// credentials and the tenant all work. The names come back for the status.
func (v *vlogs) health(ctx context.Context, store Store, value string) ([]string, error) {
	var scope []Matcher
	if v.cfg.Labels.Cluster != "" && value != "" {
		scope = append(scope, Matcher{Name: v.cfg.Labels.Cluster, Value: value})
	}
	now := time.Now()
	params := url.Values{}
	params.Set("query", StreamFilter(scope))
	resp, err := v.get(ctx, store, vlFieldNamesPath, params, scope, now.Add(-5*time.Minute), now)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || isTimeout(err) {
			return nil, ErrTimeout
		}
		return nil, err
	}
	defer resp.Body.Close()
	body, err := vlReadAll(resp, 4<<20)
	if err != nil {
		return nil, err
	}
	var lr struct {
		Values []struct {
			Value string `json:"value"`
		} `json:"values"`
	}
	_ = json.Unmarshal(body, &lr)
	names := make([]string, 0, len(lr.Values))
	for _, x := range lr.Values {
		names = append(names, x.Value)
	}
	return names, nil
}

// status is Searcher.Status's answer for a VictoriaLogs store.
func (v *vlogs) status(ctx context.Context, store Store, value, source string) map[string]interface{} {
	names, err := v.health(ctx, store, value)
	out := map[string]interface{}{
		"available":     err == nil,
		"backend":       "victorialogs",
		"source":        source,
		"endpoint":      store.URL,
		"auth":          store.AuthHeader != "",
		"tenant":        store.Tenant,
		"cluster_label": value,
		"label_name":    v.cfg.Labels.Cluster,
	}
	if store.Service != nil {
		out["via"] = "service"
		out["endpoint"] = store.Service.String()
		out["auth"] = false
	}
	if err != nil {
		out["message"] = err.Error()
		if errors.Is(err, ErrBusy) {
			out["busy"] = true
		}
		return out
	}
	seen := map[string]bool{}
	for _, n := range names {
		seen[n] = true
	}
	var missing []string
	for _, f := range []string{v.cfg.Labels.Cluster, v.cfg.Labels.Namespace, v.cfg.Labels.Pod, v.cfg.Labels.Container} {
		if f != "" && !seen[f] {
			missing = append(missing, f)
		}
	}
	if len(missing) > 0 {
		out["missing_fields"] = missing
	}
	return out
}

// checkLogsQL refuses a LogsQL query the console cannot hold to its scope or its range: too long, not text, empty,
// or one that sets its own time range or scope with options(...).
func checkLogsQL(q string) error {
	if len(q) > MaxLogQLLength {
		return fmt.Errorf("%w: longer than %d bytes", ErrInvalidLogQL, MaxLogQLLength)
	}
	if !utf8.ValidString(q) || strings.ContainsRune(q, 0) {
		return fmt.Errorf("%w: not valid UTF-8", ErrInvalidLogQL)
	}
	if strings.TrimSpace(q) == "" {
		return fmt.Errorf("%w: empty query", ErrInvalidLogQL)
	}
	toks, ok := vlTokens(q)
	if !ok {
		return fmt.Errorf("%w: a quote that does not end, or a byte the store's lexer cannot read", ErrInvalidLogQL)
	}
	if optionsIn(toks) {
		return fmt.Errorf("%w: options(...) is not allowed here: the console sets the time range and the scope", ErrInvalidLogQL)
	}
	return nil
}

// vlExtraFilter is the stream filter as extra_stream_filters takes it: LogsQL, as _stream:{...} (a value that starts
// with { is read as JSON by the store).
func vlExtraFilter(scope []Matcher) string {
	return "_stream:" + StreamFilter(scope)
}
