package alertengine

// The words of one group's notification. Everything of an alert is redacted here, after it was grouped and matched by
// its own values.

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/notify"
	"github.com/junginho0901/kubeast/services/pkg/redact"
)

const (
	// maxMessageAlerts is how many alerts one json body or mail names; the rest are counted.
	maxMessageAlerts = 200
	maxLineChars     = 1000
	// moreRoom is kept of a chat message for the line that counts what is left out.
	moreRoom = 80
)

var messageRedaction = redact.Options{Enabled: true, Disabled: map[string]bool{}}

// told is one alert as it leaves: redacted.
type told struct {
	Status      string            `json:"status"`
	Fingerprint string            `json:"fingerprint"`
	Labels      map[string]string `json:"labels"`
	Annotations map[string]string `json:"annotations"`
	StartsAt    string            `json:"startsAt,omitempty"`
	EndsAt      string            `json:"endsAt,omitempty"`
}

const (
	statusFiring   = "firing"
	statusResolved = "resolved"
)

// redactedMap goes through the rules of key names and of free text.
func redactedMap(m map[string]string) map[string]string {
	v := make(map[string]any, len(m))
	for k, s := range m {
		v[k] = s
	}
	clean, _ := redact.Object(v, messageRedaction)
	out := map[string]string{}
	if done, ok := clean.(map[string]any); ok {
		for k, s := range done {
			out[k] = fmt.Sprint(s)
		}
	}
	return out
}

func toldOf(status string, a alert) told {
	annotations := map[string]string{}
	for name, value := range map[string]string{"summary": a.Summary, "description": a.Description, alertrules.AnnotationReason: a.Reason,
		alertrules.AnnotationEventMessage: a.EventMessage} {
		if value != "" {
			annotations[name] = value
		}
	}
	at := func(t time.Time) string {
		if t.IsZero() {
			return ""
		}
		return t.UTC().Format(time.RFC3339)
	}
	t := told{Status: status, Fingerprint: a.Fingerprint, Labels: redactedMap(a.Labels), Annotations: redactedMap(annotations), StartsAt: at(a.StartsAt)}
	if status == statusResolved {
		t.EndsAt = at(a.EndsAt)
	}
	return t
}

// plain is a label value as a line holds it: one that could read as more than a value is quoted, since what writes an
// event chooses its reason.
func plain(v string) string {
	for _, r := range v {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("_./:-", r)) {
			return strconv.Quote(v)
		}
	}
	return v
}

// line is one alert as a line of a chat message or a mail.
func (t told) line() string {
	var s strings.Builder
	s.WriteString("[" + strings.ToUpper(t.Status) + "] ")
	if len(t.Labels) == 0 {
		s.WriteString("an alert whose details are no longer kept")
	}
	s.WriteString(t.Labels[alertrules.LabelAlertName])
	var pairs []string
	for _, name := range slices.Sorted(maps.Keys(t.Labels)) {
		if name != alertrules.LabelAlertName {
			pairs = append(pairs, name+"="+plain(t.Labels[name]))
		}
	}
	if len(pairs) > 0 {
		s.WriteString(" {" + strings.Join(pairs, ", ") + "}")
	}
	for _, name := range []string{"summary", alertrules.AnnotationReason} {
		if v := t.Annotations[name]; v != "" {
			s.WriteString(": " + v)
		}
	}
	// quoted and named, so that what the cluster wrote cannot pass as the program's words
	if v := t.Annotations[alertrules.AnnotationEventMessage]; v != "" {
		s.WriteString(" (cluster wrote: " + strconv.Quote(v) + ")")
	}
	return notify.Truncate(notify.OneLine(s.String()), maxLineChars)
}

// chatRoom is how much of one chat message the lines may take and what a line costs of it, escapes and all: notify
// cuts what is past it without a word. false for a kind that is no chat.
func chatRoom(kind string) (int, func(string) int, bool) {
	// a bullet and a line break
	const around = 3
	escaped := func(marks string, grow int) func(string) int {
		return func(line string) int {
			n := utf8.RuneCountInString(line) + around
			for _, r := range line {
				if strings.ContainsRune(marks, r) {
					n += grow
				}
			}
			return n
		}
	}
	switch kind {
	case "slack":
		// &amp; is the longest
		return 2900, escaped("&<>", 4), true
	case "discord":
		return 1900, escaped("\\*_~`|><[]#", 1), true
	case "telegram":
		return 3900, escaped("", 0), true
	case "teams":
		// bytes of the card, under the size at which notify splits it
		return 20_000, func(line string) int {
			b, _ := json.Marshal(line)
			return len(b) + 150
		}, true
	}
	return 0, nil, false
}

// oneMessage is the lines of a group that fit one chat message, the last counting those left out: a group sent in
// parts would be sent again from the first part when a later one fails.
func oneMessage(alerts []told, firing, resolved int, room int, cost func(string) int) []notify.Item {
	var items []notify.Item
	used, shown := 0, map[string]int{}
	for i, t := range alerts {
		line := t.line()
		left := room
		most := notify.LinesPerMessage
		if i < firing+resolved-1 {
			left, most = room-moreRoom, most-1
		}
		if i == 0 {
			for cost(line) > left && utf8.RuneCountInString(line) > 16 {
				line = notify.Truncate(line, utf8.RuneCountInString(line)*3/4)
			}
		}
		if len(items) >= most || used+cost(line) > left {
			break
		}
		used += cost(line)
		shown[t.Status]++
		items = append(items, notify.Item{Line: line, Record: t})
	}
	if more := firing + resolved - len(items); more > 0 {
		items = append(items, notify.Item{Line: fmt.Sprintf("and %d more (%d firing, %d resolved)",
			more, firing-shown[statusFiring], resolved-shown[statusResolved])})
	}
	return items
}

var severityRank = map[string]int{"info": 1, "warning": 2, "error": 3, "critical": 4}

// batchOf is one group's notification in every form a destination may take. Titles are the program's own words and
// counts; what a rule or a cluster wrote is in the lines.
func batchOf(g groupSend, now time.Time) notify.Batch {
	var alerts []told
	add := func(status string, list []alert) {
		for _, a := range list {
			if len(alerts) == maxMessageAlerts {
				return
			}
			alerts = append(alerts, toldOf(status, a))
		}
	}
	add(statusFiring, g.Active)
	add(statusResolved, g.Resolved)
	var items []notify.Item
	if room, cost, chat := chatRoom(g.Contact.Kind); chat {
		items = oneMessage(alerts, len(g.Active), len(g.Resolved), room, cost)
	} else {
		for _, t := range alerts {
			items = append(items, notify.Item{Line: t.line(), Record: t})
		}
		if more := len(g.Active) + len(g.Resolved) - len(alerts); more > 0 {
			items = append(items, notify.Item{Line: fmt.Sprintf("and %d more", more)})
		}
	}

	title := fmt.Sprintf("Kubeast alerts: %d firing, %d resolved", len(g.Active), len(g.Resolved))
	status := statusFiring
	if len(g.Active) == 0 {
		status = statusResolved
	}
	dedup := hashOf(g.Contact.ID + "\xff" + g.Key)
	page := notify.Page{DedupKey: dedup, Summary: title, Class: "kubeast-alert", At: now,
		// the page is closed only when nothing of the group is left
		Resolve: len(g.Firing) == 0}
	// the page is as severe as the worst that fires, and named by it
	worst := -1
	for i, t := range alerts {
		if worst < 0 || t.Status == statusFiring && severityRank[t.Labels[alertrules.LabelSeverity]] > severityRank[alerts[worst].Labels[alertrules.LabelSeverity]] {
			worst = i
		}
	}
	if worst >= 0 {
		labels := alerts[worst].Labels
		page.Summary = alerts[worst].line()
		page.Component, page.Group = labels[alertrules.LabelCluster], labels[alertrules.LabelAlertName]
		page.Severity = labels[alertrules.LabelSeverity]
	}
	lines := make([]string, 0, min(len(alerts), 50))
	for _, t := range alerts[:min(len(alerts), 50)] {
		lines = append(lines, t.line())
	}
	page.Details = map[string]any{"alerts": lines}
	count := len(g.Active)
	page.CutDetails = func() any { return map[string]any{"firing": count} }

	b := notify.Batch{
		Items:     items,
		Title:     func(int, int) string { return title },
		MessageID: fmt.Sprintf("<%s.%d@kubeast>", dedup, now.UnixNano()),
		JSONBody: func() ([]byte, error) {
			return json.Marshal(map[string]any{"version": "1", "source": "kubeast", "status": status, "groupKey": dedup, "alerts": alerts,
				"truncated": len(g.Active) + len(g.Resolved) - len(alerts)})
		},
	}
	// a resolution of one alert of a group that still fires is not a page of its own
	if len(g.Active) > 0 || page.Resolve {
		b.Pages = []notify.Page{page}
	}
	return b
}

// testBatch is the message of the Test button.
func testBatch(contactID string, now time.Time) notify.Batch {
	const title, line = "Kubeast test notification", "This is a test of this contact point; no alert is firing."
	dedup := hashOf("test\xff" + contactID)
	page := notify.Page{DedupKey: dedup, Summary: title, Severity: "info", Class: "kubeast-test", At: now}
	ended := page
	ended.Resolve = true
	return notify.Batch{
		Items:     []notify.Item{{Line: line}},
		Title:     func(int, int) string { return title },
		MessageID: fmt.Sprintf("<%s.%d@kubeast>", dedup, now.UnixNano()),
		JSONBody: func() ([]byte, error) {
			return json.Marshal(map[string]any{"version": "1", "source": "kubeast", "status": "test", "alerts": []told{}})
		},
		// opened and closed at once: a test leaves no incident behind
		Pages: []notify.Page{page, ended},
	}
}
