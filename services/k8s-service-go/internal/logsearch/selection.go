package logsearch

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
)

// LineFilter is the text a search asks lines to hold.
type LineFilter struct {
	Text       string
	Regex      bool
	IgnoreCase bool
}

// Selection is what a structured search selects, before it is written in a store's language.
type Selection struct {
	Stream []Matcher // scope, then pod (unless Meta), then container
	Meta   *Matcher  // the pod with Labels.PodInMetadata
	Line   LineFilter
}

// Selection collects req's matchers in the order LogQL writes them: the scope, then the pod or the workload's pod
// pattern, then the container.
func (c Config) Selection(req Request, clusterValue string) Selection {
	m := c.scopeIn(clusterValue, req.Namespace, req.Namespaces, req.HiddenNamespace)
	var pod *Matcher
	switch {
	case req.Pod != "":
		pod = &Matcher{Name: c.Labels.Pod, Value: req.Pod}
	case req.WorkloadKind != "":
		pod = &Matcher{Name: c.Labels.Pod, Value: (&anomaly.Workload{Kind: req.WorkloadKind, Name: req.WorkloadName}).PodPattern(), Regex: true}
	}
	s := Selection{Line: LineFilter{Text: req.Text, Regex: req.Regex, IgnoreCase: req.IgnoreCase}}
	if pod != nil && !c.Labels.PodInMetadata {
		m = append(m, *pod)
	}
	if pod != nil && c.Labels.PodInMetadata {
		s.Meta = pod
	}
	if req.Container != "" {
		m = append(m, Matcher{Name: c.Labels.Container, Value: req.Container})
	}
	s.Stream = m
	return s
}

// LogQL is the Loki query of the selection.
func (s Selection) LogQL() string {
	q := string(append(appendMatchers([]byte{'{'}, s.Stream), '}'))
	if s.Meta != nil {
		q = string(s.Meta.appendTo([]byte(q + " | ")))
	}
	l := s.Line
	switch {
	case l.Text == "":
	case l.Regex && l.IgnoreCase:
		q += " |~ " + strconv.Quote("(?i)"+l.Text)
	case l.Regex:
		q += " |~ " + strconv.Quote(l.Text)
	case l.IgnoreCase:
		q += " |~ " + strconv.Quote("(?i)"+regexp.QuoteMeta(l.Text))
	default:
		q += " |= " + strconv.Quote(l.Text)
	}
	return q
}

// StreamFilter writes matchers as a LogsQL stream filter, names and values as quoted literals ("*" for none).
func StreamFilter(m []Matcher) string {
	if len(m) == 0 {
		return "*"
	}
	var b strings.Builder
	b.WriteByte('{')
	for i, x := range m {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.Quote(x.Name))
		switch {
		case x.Not && x.Regex:
			b.WriteString("!~")
		case x.Regex:
			b.WriteString("=~")
		case x.Not:
			b.WriteString("!=")
		default:
			b.WriteByte('=')
		}
		b.WriteString(strconv.Quote(x.Value))
	}
	b.WriteByte('}')
	return b.String()
}

// LogsQL is the VictoriaLogs query of the selection: the stream filter, the metadata filter, the line filter, each
// joined by a space (AND). A line filter is a regular expression on _msg, a partial match as Loki's.
func (s Selection) LogsQL() string {
	parts := []string{StreamFilter(s.Stream)}
	if m := s.Meta; m != nil {
		if m.Regex {
			parts = append(parts, strconv.Quote(m.Name)+":~"+strconv.Quote("^(?:"+m.Value+")$"))
		} else {
			parts = append(parts, strconv.Quote(m.Name)+":="+strconv.Quote(m.Value))
		}
	}
	l := s.Line
	switch {
	case l.Text == "":
	case l.Regex && l.IgnoreCase:
		parts = append(parts, "_msg:~"+strconv.Quote("(?i)"+l.Text))
	case l.Regex:
		parts = append(parts, "_msg:~"+strconv.Quote(l.Text))
	case l.IgnoreCase:
		parts = append(parts, "_msg:~"+strconv.Quote("(?i)"+regexp.QuoteMeta(l.Text)))
	default:
		parts = append(parts, "_msg:~"+strconv.Quote(regexp.QuoteMeta(l.Text)))
	}
	return strings.Join(parts, " ")
}
