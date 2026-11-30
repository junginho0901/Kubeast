package logsearch

import (
	"fmt"
	"regexp"
	"strconv"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
)

// Request is one search, after the caller is authorized for the cluster and
// namespace. An empty Namespace searches every namespace.
type Request struct {
	Cluster      string
	Namespace    string
	Pod          string
	Container    string
	WorkloadKind string
	WorkloadName string
	Text         string
	Regex        bool
	IgnoreCase   bool
	Start        time.Time
	End          time.Time
	Limit        int
	Forward      bool
	// HiddenNamespace is left out of a search across namespaces.
	HiddenNamespace string
}

// MaxTextLength caps the search text.
const MaxTextLength = 256

var (
	dnsLabel     = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?$`)
	dnsSubdomain = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$`)
)

// Normalize checks the request and fills the defaults: the range (default
// window, at most MaxRange, end not in the future) and the line limit.
func (c Config) Normalize(req *Request, now time.Time) error {
	if req.Namespace != "" && (len(req.Namespace) > 63 || !dnsLabel.MatchString(req.Namespace)) {
		return fmt.Errorf("invalid namespace %q", req.Namespace)
	}
	if req.Pod != "" && (len(req.Pod) > 253 || !dnsSubdomain.MatchString(req.Pod)) {
		return fmt.Errorf("invalid pod name %q", req.Pod)
	}
	if req.Container != "" && (len(req.Container) > 63 || !dnsLabel.MatchString(req.Container)) {
		return fmt.Errorf("invalid container name %q", req.Container)
	}
	if req.WorkloadKind != "" || req.WorkloadName != "" {
		if !anomaly.WorkloadKinds[req.WorkloadKind] {
			return fmt.Errorf("workload_kind must be one of Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob")
		}
		if len(req.WorkloadName) > 253 || !dnsSubdomain.MatchString(req.WorkloadName) {
			return fmt.Errorf("invalid workload name %q", req.WorkloadName)
		}
		if req.Pod != "" {
			return fmt.Errorf("pod and workload are exclusive")
		}
		if req.Namespace == "" {
			return fmt.Errorf("a workload search needs its namespace")
		}
	}
	if len(req.Text) > MaxTextLength {
		return fmt.Errorf("search text is longer than %d characters", MaxTextLength)
	}
	if req.Regex && req.Text != "" {
		if _, err := regexp.Compile(req.Text); err != nil {
			return fmt.Errorf("invalid regular expression: %v", err)
		}
	}

	return c.NormalizeRange(&req.Start, &req.End, &req.Limit, now)
}

// NormalizeRange fills and checks the range (the default window, at most
// MaxRange, end not in the future) and the line limit.
func (c Config) NormalizeRange(start, end *time.Time, limit *int, now time.Time) error {
	if end.IsZero() || end.After(now) {
		*end = now
	}
	if start.IsZero() {
		*start = end.Add(-c.DefaultRange)
	}
	if !start.Before(*end) {
		return fmt.Errorf("start must be before end")
	}
	if end.Sub(*start) > c.MaxRange {
		return fmt.Errorf("the range is longer than %s", c.MaxRange)
	}
	if *limit <= 0 || *limit > c.MaxLines {
		*limit = c.MaxLines
	}
	return nil
}

// LogQL builds the Loki query for req on cluster value clusterValue. Every
// user value is a quoted literal; the matchers of scope (the cluster's when
// the store has a cluster label and this cluster a value in it — a cluster's
// own store may hold it alone — and a namespace matcher) are always present.
// With Labels.PodInMetadata the pod matcher follows the selector as a label
// filter, which reads structured metadata: {…} | pod="…".
func (c Config) LogQL(req Request, clusterValue string) string {
	m := c.scope(clusterValue, req.Namespace, req.HiddenNamespace)
	var pod *Matcher
	switch {
	case req.Pod != "":
		pod = &Matcher{Name: c.Labels.Pod, Value: req.Pod}
	case req.WorkloadKind != "":
		pod = &Matcher{Name: c.Labels.Pod, Value: (&anomaly.Workload{Kind: req.WorkloadKind, Name: req.WorkloadName}).PodPattern(), Regex: true}
	}
	if pod != nil && !c.Labels.PodInMetadata {
		m = append(m, *pod)
	}
	if req.Container != "" {
		m = append(m, Matcher{Name: c.Labels.Container, Value: req.Container})
	}
	q := string(append(appendMatchers([]byte{'{'}, m), '}'))
	if pod != nil && c.Labels.PodInMetadata {
		q = string(pod.appendTo([]byte(q + " | ")))
	}
	switch {
	case req.Text == "":
	case req.Regex && req.IgnoreCase:
		q += " |~ " + strconv.Quote("(?i)"+req.Text)
	case req.Regex:
		q += " |~ " + strconv.Quote(req.Text)
	case req.IgnoreCase:
		q += " |~ " + strconv.Quote("(?i)"+regexp.QuoteMeta(req.Text))
	default:
		q += " |= " + strconv.Quote(req.Text)
	}
	return q
}
