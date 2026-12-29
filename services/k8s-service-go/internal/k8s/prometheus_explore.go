package k8s

// Finding what a cluster's Prometheus holds before querying it: metric names
// and metadata, label names and values, alerting and recording rules with
// their active alerts, and scrape targets. Same sources and the same cluster
// scoping as the queries (prometheus_source.go): a shared store only answers
// with this cluster's series.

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

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

var (
	// ErrPrometheusUpstream: the metrics store answered with an error (502 to the caller).
	ErrPrometheusUpstream = errors.New("metrics store error")
	// ErrPrometheusNotServed: the store has no such API (a VictoriaMetrics cluster's
	// vmselect has no targets API; a VictoriaMetrics without -vmalert.proxyURL
	// answers rules with an empty placeholder); the caller gets 404 "not served".
	ErrPrometheusNotServed = errors.New("not served by this metrics store")
	// ErrBadSelector: a selector argument that is not a plain series selector.
	ErrBadSelector = errors.New("bad series selector")
	// ErrBadQuery: a query a shared store's cluster scoping cannot parse (MetricsQL-only
	// syntax included); 400 to the caller, not a server error.
	ErrBadQuery = errors.New("query is not PromQL")
)

const (
	exploreWindow = time.Hour
	exploreSlot   = 30 * time.Second
)

// unsupportedPath is VictoriaMetrics's answer for an API it does not have (400
// "unsupported path requested", e.g. vmselect's /api/v1/targets) — not served,
// unlike a 400 about the request itself.
func unsupportedPath(code int, body []byte) bool {
	return code == http.StatusBadRequest && strings.Contains(string(body), "unsupported path requested")
}

// unsupportedPathError is the same answer through the API server proxy, where
// client-go keeps a text/plain body only as the cause of its StatusError.
func unsupportedPathError(err error) bool {
	var se apierrors.APIStatus
	if !errors.As(err, &se) || se.Status().Details == nil {
		return false
	}
	for _, c := range se.Status().Details.Causes {
		if unsupportedPath(int(se.Status().Code), []byte(c.Message)) {
			return true
		}
	}
	return false
}

// prometheusFlavor tells VictoriaMetrics from Prometheus by the /-/healthy text
// each writes ("VictoriaMetrics is Healthy." / "Prometheus Server is Healthy."),
// "" when it cannot tell.
func (s *Service) prometheusFlavor(ctx context.Context, src *promSource) string {
	body, _ := s.prometheusHealth(ctx, src)
	return flavorOf(body)
}

// prometheusHealth is the store's /-/healthy text; ok is false when it gave none.
func (s *Service) prometheusHealth(ctx context.Context, src *promSource) (body []byte, ok bool) {
	if src.ext != nil {
		b, code, err := src.ext.do(ctx, "/-/healthy")
		if err != nil || code != http.StatusOK {
			return nil, false
		}
		return b, true
	}
	rc, err := s.proxyClientCtx(ctx)
	if err != nil {
		return nil, false
	}
	a := proxyGet(ctx, rc.Get().AbsPath(src.proxy.proxyBase()).Suffix("-", "healthy"))
	if a.err != nil {
		return nil, false
	}
	return a.body, true
}

func flavorOf(body []byte) string {
	switch text := string(body); {
	case strings.Contains(text, "VictoriaMetrics"):
		return "victoriametrics"
	case strings.Contains(text, "Prometheus"):
		return "prometheus"
	}
	return ""
}

// promGetData calls one Prometheus API path on the cluster's source and returns the "data" member of the reply.
func (s *Service) promGetData(ctx context.Context, src *promSource, promPath string) (json.RawMessage, error) {
	if !sharedPromData(promPath) {
		return s.promReadData(ctx, src, promPath)
	}
	data, err := s.promSharedData(ctx, src, promPath)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

// promSharedData is promGetData for a read of names (label names and values, metadata), without a copy of the answer:
// shared as promFetch's, one under way and the answer of the last MC_QUERY_CACHE_TTL_SEC for everyone with the same key
// (promCacheKey), after the caller's own permission check. The caller's room holds it while the store is read only.
func (s *Service) promSharedData(ctx context.Context, src *promSource, promPath string) (string, error) {
	if err := promExternalRead(ctx, src); err != nil {
		return "", err
	}
	rows, err := s.promQ.doCtx(withPromKind(ctx, src), promCacheKey(ctx, src, promPath)+"|data", func(ctx context.Context) ([]map[string]interface{}, error) {
		if room := ReadRoomOf(ctx); room != nil {
			defer room.During()()
		}
		// the store's "part of the data" is kept with the answer, for each one it is given to
		noted, warnings := WithPartialNote(ctx)
		data, err := s.promReadData(noted, src, promPath)
		if err != nil {
			return nil, lateForRoom(ctx, err)
		}
		return []map[string]interface{}{{"data": string(data), "partial": len(warnings()) > 0}}, nil
	})
	if err != nil {
		return "", err
	}
	if partial, _ := rows[0]["partial"].(bool); partial {
		notePromPartial(ctx)
	}
	data, _ := rows[0]["data"].(string)
	return data, nil
}

func sharedPromData(promPath string) bool {
	return strings.HasPrefix(promPath, "/api/v1/labels?") || strings.HasPrefix(promPath, "/api/v1/label/") || strings.HasPrefix(promPath, "/api/v1/metadata?")
}

func (s *Service) promReadData(ctx context.Context, src *promSource, promPath string) (json.RawMessage, error) {
	if err := promExternalRead(ctx, src); err != nil {
		return nil, err
	}
	var body []byte
	// a caller that holds room for the answer is told of it as it arrives
	counted := ReadRoomOf(ctx) != nil
	if src.ext != nil {
		var (
			b    []byte
			code int
			err  error
		)
		if counted {
			b, code, err = src.ext.doCounted(ctx, promPath)
		} else {
			b, code, err = src.ext.do(ctx, promPath)
		}
		if errors.Is(err, ErrReadRoom) {
			return nil, err
		}
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrPrometheusUpstream, err)
		}
		if code == http.StatusNotFound || unsupportedPath(code, b) {
			return nil, fmt.Errorf("%w: %s", ErrPrometheusNotServed, strings.SplitN(promPath, "?", 2)[0])
		}
		if code != http.StatusOK {
			return nil, fmt.Errorf("%w (status %d): %s", ErrPrometheusUpstream, code, storeBody(b, 200))
		}
		body = b
	} else {
		sub, query, _ := strings.Cut(promPath, "?")
		rc, err := s.proxyClientCtx(ctx)
		if err != nil {
			return nil, err
		}
		req := rc.Get().AbsPath(src.proxy.proxyBase()).Suffix(sub)
		params, _ := url.ParseQuery(query)
		for k, vals := range params {
			for _, v := range vals {
				req = req.Param(k, v)
			}
		}
		var wrap func(io.Reader) io.Reader
		if counted {
			wrap = func(r io.Reader) io.Reader { return readroom.Body(ctx, r) }
		}
		a, err := proxyGetBounded(ctx, rc, req, promPath, wrap)
		if err != nil {
			return nil, err
		}
		if errors.Is(a.err, ErrReadRoom) {
			return nil, a.err
		}
		if a.err != nil {
			switch {
			case a.clusterRefusal():
				return nil, a.err
			case a.cluster, a.storeOwnAuth(), proxypath.NotFollowed(a.err) != nil:
				// the API server's 404 is the Service missing, not an API the store has not
				return nil, promProxyError(src.proxy, a)
			case a.code == http.StatusNotFound || unsupportedPathError(a.err):
				return nil, fmt.Errorf("%w: %s", ErrPrometheusNotServed, sub)
			}
			return nil, fmt.Errorf("%w: %v", ErrPrometheusUpstream, a.err)
		}
		body = a.body
	}
	var env struct {
		Status string          `json:"status"`
		Data   json.RawMessage `json:"data"`
		Error  string          `json:"error"`
		// VictoriaMetrics' cluster version answers from the nodes it reached
		IsPartial bool `json:"isPartial"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, fmt.Errorf("%w: unreadable reply: %v", ErrPrometheusUpstream, err)
	}
	if env.Status != "success" {
		return nil, fmt.Errorf("%w: %s", ErrPrometheusUpstream, env.Error)
	}
	if env.IsPartial {
		notePromPartial(ctx)
	}
	return env.Data, nil
}

// ValidSeriesSelector accepts a plain series selector (`up`, `x{a="b"}`,
// `{job="j"}`) — not an expression.
func ValidSeriesSelector(sel string) error {
	if strings.TrimSpace(sel) == "" {
		return nil
	}
	expr, err := promParser.ParseExpr(sel)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadSelector, err)
	}
	if _, ok := expr.(*parser.VectorSelector); !ok {
		return fmt.Errorf("%w: %q is an expression, not a series selector", ErrBadSelector, sel)
	}
	return nil
}

// matchParam is the match[] value for a find call: the caller's selector with
// the cluster matcher of a shared store and the namespace matcher of ctx's
// scope (WithPromNamespaces), or those matchers alone; "" = none. A read in a
// namespace scope always has one, so the store never lists names or values
// of every series.
func (src *promSource) matchParam(ctx context.Context, sel string) (string, error) {
	sel = strings.TrimSpace(sel)
	if err := ValidSeriesSelector(sel); err != nil {
		return "", err
	}
	scopedStore := src.ext != nil && src.ext.labelValue != ""
	ns, nsScoped := promNamespacesOf(ctx)
	if sel == "" {
		if !nsScoped {
			if !scopedStore {
				return "", nil
			}
			return fmt.Sprintf(`{%s=%q}`, src.ext.clusterLabelName(), src.ext.labelValue), nil
		}
		ms, err := ns.matchers()
		if err != nil {
			return "", err
		}
		if scopedStore {
			ms = append([]*labels.Matcher{labels.MustNewMatcher(labels.MatchEqual, src.ext.clusterLabelName(), src.ext.labelValue)}, ms...)
		}
		return (&parser.VectorSelector{LabelMatchers: ms}).String(), nil
	}
	return src.scoped(ctx, sel)
}

func windowParams(match string, since time.Duration, limit int) url.Values {
	if since <= 0 {
		since = exploreWindow
	}
	end := exploreEnd(time.Now())
	return windowParamsBetween(match, end.Add(-since), end, limit)
}

// exploreEnd is the end of the slot now is in, so reads of one slot ask the same path and share its answer.
func exploreEnd(now time.Time) time.Time { return now.Truncate(exploreSlot).Add(exploreSlot) }

func windowParamsBetween(match string, start, end time.Time, limit int) url.Values {
	q := url.Values{}
	q.Set("start", strconv.FormatInt(start.Unix(), 10))
	q.Set("end", strconv.FormatInt(end.Unix(), 10))
	if match != "" {
		q.Set("match[]", match)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	return q
}

// PromMetricInfo is one metric name with the metadata the store keeps for it.
type PromMetricInfo struct {
	Name string `json:"name"`
	Type string `json:"type,omitempty"`
	Help string `json:"help,omitempty"`
	Unit string `json:"unit,omitempty"`
	// the two entries read for the metric differ in their type, or their help; false says nothing of the other targets
	TypesDiffer bool `json:"types_differ,omitempty"`
	HelpDiffers bool `json:"help_differs,omitempty"`
}

// PrometheusMetricNames lists metric names seen in the last hour whose name
// contains pattern (case-insensitive), up to limit, with their metadata.
// total counts every match.
func (s *Service) PrometheusMetricNames(ctx context.Context, pattern string, limit int) ([]PromMetricInfo, int, error) {
	out, total, _, err := s.PrometheusMetricNamesFor(ctx, pattern, nil, limit, 0)
	return out, total, err
}

// PromNameStarts counts the names a list leaves out by the word each starts with.
type PromNameStarts struct {
	Count    int             `json:"count"`
	ByPrefix []PromNameStart `json:"by_prefix"`
	Other    int             `json:"other_prefixes,omitempty"`
}

// PromNameStart is how many unlisted names start with one word (the text before the first underscore or colon).
type PromNameStart struct {
	Prefix string `json:"prefix"`
	Count  int    `json:"count"`
}

// PrometheusMetricNamesFor is PrometheusMetricNames that also takes the names holding every one of parts in order
// (after the names holding pattern as written, each group by name), over all the names the store has, and, with
// startsMax above 0 and a list cut at limit, counts the names it leaves out by their first word, the startsMax largest
// first (equal counts by word).
func (s *Service) PrometheusMetricNamesFor(ctx context.Context, pattern string, parts []string, limit, startsMax int) ([]PromMetricInfo, int, *PromNameStarts, error) {
	out, total, starts, _, err := s.PrometheusMetricNamesOrdered(ctx, pattern, parts, limit, startsMax, PromNameOrder{})
	return out, total, starts, err
}

// PrometheusMetricNamesOrdered is PrometheusMetricNamesFor in the order asked. The last count is how many of the names
// listed are those of order's namespaces (they stand first), -1 when those could not be read.
func (s *Service) PrometheusMetricNamesOrdered(ctx context.Context, pattern string, parts []string, limit, startsMax int, order PromNameOrder) ([]PromMetricInfo, int, *PromNameStarts, int, error) {
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, 0, nil, 0, nil
	}
	match, err := src.matchParam(ctx, "")
	if err != nil {
		return nil, 0, nil, 0, err
	}
	data, err := s.promSharedData(ctx, src, "/api/v1/label/__name__/values?"+windowParams(match, 0, 0).Encode())
	if err != nil {
		return nil, 0, nil, 0, err
	}
	// the answer is read one name at a time (pickNames), so the words of the names left out are counted on the way
	p := strings.ToLower(strings.TrimSpace(pattern))
	words := map[string]int{}
	var matched []string
	var groups [][]string
	pick := func(keep func(string) bool) ([]string, int, error) {
		return pickNames(data, func(n string) bool {
			if !keep(n) {
				return false
			}
			if order.asked() {
				matched = append(matched, n)
			}
			if startsMax > 0 {
				words[nameWord(n)]++
			}
			return true
		}, limit)
	}
	asWritten := func(n string) bool { return p == "" || strings.Contains(strings.ToLower(n), p) }
	picked, total, err := pick(asWritten)
	if err != nil {
		return nil, 0, nil, 0, fmt.Errorf("%w: metric names: %v", ErrPrometheusUpstream, err)
	}
	groups, matched = append(groups, matched), nil
	if len(parts) > 1 {
		byParts, n, err := pick(func(n string) bool { return !asWritten(n) && holdsPartsInOrder(n, parts) })
		if err != nil {
			return nil, 0, nil, 0, fmt.Errorf("%w: metric names: %v", ErrPrometheusUpstream, err)
		}
		groups = append(groups, matched)
		picked, total = append(picked, byParts...), total+n
		if limit > 0 && len(picked) > limit {
			picked = picked[:limit]
		}
	}
	listedInside := 0
	if order.asked() {
		var inside map[string]bool
		if len(order.Namespaces) > 0 {
			// without that read the names are still listed, in the order without it
			if inside, err = s.namespaceNameSet(ctx, src, order.Namespaces); err != nil {
				listedInside = -1
			}
		}
		if len(inside) > 0 || order.Prefer != "" || order.Spread && total > len(picked) {
			picked = orderNames(preferred(groups, order.Prefer), inside, order, max(len(picked), min(limit, total)))
		}
		for _, n := range picked {
			if inside[n] {
				listedInside++
			}
		}
	}
	var starts *PromNameStarts
	if startsMax > 0 && total > len(picked) {
		for _, n := range picked {
			word := nameWord(n)
			if words[word]--; words[word] == 0 {
				delete(words, word)
			}
		}
		starts = nameStarts(words, total-len(picked), startsMax)
	}
	// Metadata is optional (a remote-written store may have none): names alone then. The store keeps it for a metric,
	// not for a series, so no namespace matcher narrows it: a read held to namespaces gets the names of its series
	// and none of it (docs/threat-model/v0.9.0.md row 42).
	var meta map[string]PromMetricInfo
	if _, nsScoped := promNamespacesOf(ctx); !nsScoped {
		// refused room for it too: names alone, not a refusal of the names
		if raw, err := s.promSharedData(ctx, src, "/api/v1/metadata?limit_per_metric=2"); err == nil {
			meta = pickMetadata(raw, picked)
		}
	}
	out := make([]PromMetricInfo, 0, len(picked))
	for _, n := range picked {
		info := meta[n]
		info.Name = n
		out = append(out, info)
	}
	return out, total, starts, listedInside, nil
}

// holdsPartsInOrder reports whether every part is in name, each after the one before (case-insensitive).
func holdsPartsInOrder(name string, parts []string) bool {
	rest := strings.ToLower(name)
	for _, part := range parts {
		part = strings.ToLower(part)
		i := strings.Index(rest, part)
		if i < 0 {
			return false
		}
		rest = rest[i+len(part):]
	}
	return true
}

// nameWord is the text before a name's first underscore or colon.
func nameWord(n string) string {
	if i := strings.IndexAny(n, "_:"); i > 0 {
		return n[:i]
	}
	return n
}

// nameStarts is the count of the names left out by their word (count), the max largest groups first.
func nameStarts(count map[string]int, names, most int) *PromNameStarts {
	groups := make([]PromNameStart, 0, len(count))
	for w, c := range count {
		groups = append(groups, PromNameStart{Prefix: w, Count: c})
	}
	sort.Slice(groups, func(i, j int) bool {
		if groups[i].Count != groups[j].Count {
			return groups[i].Count > groups[j].Count
		}
		return groups[i].Prefix < groups[j].Prefix
	})
	out := &PromNameStarts{Count: names}
	if len(groups) > most {
		out.Other = len(groups) - most
		groups = groups[:most]
	}
	out.ByPrefix = groups
	return out
}

// PrometheusLabels lists label names (label == "") or the values of one label
// on the series selector matches within since, at most limit+1 (so the caller
// can tell it was cut).
func (s *Service) PrometheusLabels(ctx context.Context, label, selector string, since time.Duration, limit int) ([]string, error) {
	return s.prometheusLabels(ctx, label, selector, func(match string) url.Values { return windowParams(match, since, limit+1) })
}

// PrometheusLabelsBetween is PrometheusLabels over start–end instead of since back from now.
func (s *Service) PrometheusLabelsBetween(ctx context.Context, label, selector string, start, end time.Time, limit int) ([]string, error) {
	return s.prometheusLabels(ctx, label, selector, func(match string) url.Values { return windowParamsBetween(match, start, end, limit+1) })
}

func (s *Service) prometheusLabels(ctx context.Context, label, selector string, params func(match string) url.Values) ([]string, error) {
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, nil
	}
	match, err := src.matchParam(ctx, selector)
	if err != nil {
		return nil, err
	}
	path := "/api/v1/labels"
	if label != "" {
		path = "/api/v1/label/" + url.PathEscape(label) + "/values"
	}
	asked := params(match)
	data, err := s.promSharedData(ctx, src, path+"?"+asked.Encode())
	if err != nil {
		return nil, err
	}
	// a store that takes no limit answers every name: only the ones asked for are kept
	limit, _ := strconv.Atoi(asked.Get("limit"))
	vals, _, err := pickNames(data, func(string) bool { return true }, limit)
	if err != nil {
		return nil, fmt.Errorf("%w: labels: %v", ErrPrometheusUpstream, err)
	}
	return vals, nil
}

// PromRuleAlert is one active alert of an alerting rule.
type PromRuleAlert struct {
	Labels   map[string]string `json:"labels"`
	State    string            `json:"state"`
	ActiveAt string            `json:"active_at,omitempty"`
	Value    string            `json:"value,omitempty"`
}

// PromRule is one alerting or recording rule, flattened out of its group.
type PromRule struct {
	Group       string            `json:"group"`
	Name        string            `json:"name"`
	Type        string            `json:"type"`
	Query       string            `json:"query"`
	ForSeconds  float64           `json:"for_seconds,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
	State       string            `json:"state,omitempty"`
	Health      string            `json:"health,omitempty"`
	LastError   string            `json:"last_error,omitempty"`
	Alerts      []PromRuleAlert   `json:"alerts,omitempty"`
	// Hidden: the rule carries no cluster label, so only its name and this cluster's alert states are here.
	Hidden bool `json:"hidden,omitempty"`
}

// PromRuleList is what one read of the store's rules found.
type PromRuleList struct {
	Rules []PromRule
	// Read is false when there was no store to read.
	Read bool
	// Shared: only the rules labelled for this cluster are listed in full.
	Shared bool
	// Unlabelled counts the rules of a shared store that carry no cluster label at all.
	Unlabelled      int
	unlabelledNames map[string]bool
}

// PrometheusRules lists the store's rules (ruleType "alert"/"record"/""),
// those whose name contains name. On a shared store only the rules whose own
// cluster label is this cluster's value are listed, with this cluster's active
// alerts alone and the state worked out from them; a rule of another cluster or
// of none would show its expression and annotations. A rule of none is counted,
// and while it alerts for this cluster it is listed by name and state (Hidden).
func (s *Service) PrometheusRules(ctx context.Context, ruleType, name string) (PromRuleList, error) {
	var list PromRuleList
	src := s.getPromSource(ctx)
	if src == nil {
		return list, nil
	}
	q := url.Values{}
	if ruleType == "alert" || ruleType == "record" {
		q.Set("type", ruleType)
	}
	data, err := s.promGetData(ctx, src, "/api/v1/rules?"+q.Encode())
	if err != nil {
		return list, err
	}
	var reply struct {
		Groups []struct {
			Name  string `json:"name"`
			Rules []struct {
				Name        string            `json:"name"`
				Type        string            `json:"type"`
				Query       string            `json:"query"`
				Duration    float64           `json:"duration"`
				Labels      map[string]string `json:"labels"`
				Annotations map[string]string `json:"annotations"`
				State       string            `json:"state"`
				Health      string            `json:"health"`
				LastError   string            `json:"lastError"`
				Alerts      []struct {
					Labels   map[string]string `json:"labels"`
					State    string            `json:"state"`
					ActiveAt string            `json:"activeAt"`
					Value    string            `json:"value"`
				} `json:"alerts"`
			} `json:"rules"`
		} `json:"groups"`
	}
	if err := json.Unmarshal(data, &reply); err != nil {
		return list, fmt.Errorf("%w: rules: %v", ErrPrometheusUpstream, err)
	}
	// VictoriaMetrics keeps its rules in vmalert and, unless -vmalert.proxyURL
	// points there, answers with an empty placeholder: no rules is not a fact here.
	if len(reply.Groups) == 0 && s.prometheusFlavor(ctx, src) == "victoriametrics" {
		return list, fmt.Errorf("%w: /api/v1/rules (VictoriaMetrics without -vmalert.proxyURL)", ErrPrometheusNotServed)
	}
	shared := src.ext != nil && src.ext.labelValue != ""
	labelName := ""
	if shared {
		labelName = src.ext.clusterLabelName()
	}
	n := strings.ToLower(strings.TrimSpace(name))
	list.Read, list.Shared, list.unlabelledNames = true, shared, map[string]bool{}
	for _, g := range reply.Groups {
		for _, r := range g.Rules {
			if n != "" && !strings.Contains(strings.ToLower(r.Name), n) {
				continue
			}
			if shared && r.Labels[labelName] != src.ext.labelValue {
				if _, labelled := r.Labels[labelName]; labelled {
					continue
				}
				list.Unlabelled++
				if r.Type != "alerting" {
					continue
				}
				list.unlabelledNames[r.Name] = true
				hidden := PromRule{Group: g.Name, Name: r.Name, Type: r.Type, Hidden: true}
				for _, a := range r.Alerts {
					if a.Labels[labelName] != src.ext.labelValue || (a.State != "firing" && a.State != "pending") {
						continue
					}
					hidden.Alerts = append(hidden.Alerts, PromRuleAlert{Labels: map[string]string{}, State: a.State})
					if hidden.State != "firing" {
						hidden.State = a.State
					}
				}
				if len(hidden.Alerts) > 0 {
					list.Rules = append(list.Rules, hidden)
				}
				continue
			}
			rule := PromRule{Group: g.Name, Name: r.Name, Type: r.Type, Query: r.Query, ForSeconds: r.Duration,
				Labels: r.Labels, Annotations: r.Annotations, State: r.State, Health: r.Health, LastError: r.LastError}
			if rule.Type == "alerting" {
				firing, pending := false, false
				for _, a := range r.Alerts {
					if shared && a.Labels[labelName] != src.ext.labelValue {
						continue
					}
					rule.Alerts = append(rule.Alerts, PromRuleAlert{Labels: a.Labels, State: a.State, ActiveAt: a.ActiveAt, Value: a.Value})
					firing = firing || a.State == "firing"
					pending = pending || a.State == "pending"
				}
				if shared {
					switch {
					case firing:
						rule.State = "firing"
					case pending:
						rule.State = "pending"
					default:
						rule.State = "inactive"
					}
				}
			}
			list.Rules = append(list.Rules, rule)
		}
	}
	return list, nil
}

// PromTarget is one scrape target, from the targets API or from `up`.
type PromTarget struct {
	Job        string `json:"job"`
	Instance   string `json:"instance"`
	Health     string `json:"health"`
	LastError  string `json:"last_error,omitempty"`
	LastScrape string `json:"last_scrape,omitempty"`
	ScrapePool string `json:"scrape_pool,omitempty"`
	// ScrapeInterval is the targets API's ("1m"); `up` says none.
	ScrapeInterval string `json:"scrape_interval,omitempty"`
}

// PrometheusTargets reports the scrape targets: the targets API of a
// Prometheus that belongs to this cluster, or the `up` series (this cluster's
// only, on a shared store, wherever the targets API is not served, and where its
// answer is too large to read).
func (s *Service) PrometheusTargets(ctx context.Context) ([]PromTarget, string, error) {
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, "", nil
	}
	if src.ext == nil || src.ext.labelValue == "" {
		data, err := s.promGetData(ctx, src, "/api/v1/targets?state=active")
		if err == nil {
			var reply struct {
				ActiveTargets []struct {
					Labels     map[string]string `json:"labels"`
					ScrapePool string            `json:"scrapePool"`
					Health     string            `json:"health"`
					LastError  string            `json:"lastError"`
					LastScrape string            `json:"lastScrape"`
					Every      string            `json:"scrapeInterval"`
				} `json:"activeTargets"`
			}
			if err := json.Unmarshal(data, &reply); err != nil {
				return nil, "", fmt.Errorf("%w: targets: %v", ErrPrometheusUpstream, err)
			}
			// a store fed by remote write (VictoriaMetrics behind vmagent) scrapes
			// nothing itself: an empty list says nothing, `up` does
			if len(reply.ActiveTargets) > 0 {
				out := make([]PromTarget, 0, len(reply.ActiveTargets))
				for _, t := range reply.ActiveTargets {
					out = append(out, PromTarget{Job: t.Labels["job"], Instance: t.Labels["instance"], Health: t.Health,
						LastError: t.LastError, LastScrape: t.LastScrape, ScrapePool: t.ScrapePool, ScrapeInterval: t.Every})
				}
				return out, "targets_api", nil
			}
		} else if !errors.Is(err, ErrPrometheusNotServed) && !errors.Is(err, errPromAnswerTooLarge) {
			// past the read's cap (thousands of targets), `up` still answers
			return nil, "", err
		}
	}
	query, err := src.scoped(ctx, "up")
	if err != nil {
		return nil, "", err
	}
	raw, err := s.promFetch(ctx, src, "/api/v1/query?query="+url.QueryEscape(query))
	if err != nil {
		return nil, "", err
	}
	out := make([]PromTarget, 0, len(raw))
	for _, r := range raw {
		metric, _ := r["metric"].(map[string]interface{})
		job, _ := metric["job"].(string)
		instance, _ := metric["instance"].(string)
		health := "down"
		if extractPrometheusValue(r) == 1 {
			health = "up"
		}
		out = append(out, PromTarget{Job: job, Instance: instance, Health: health})
	}
	return out, "up_metric", nil
}
