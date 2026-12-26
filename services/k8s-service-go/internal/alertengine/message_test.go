package alertengine

import (
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/notify"
)

func groupOf(kind string, firing, resolved int, summary string) groupSend {
	g := groupSend{Contact: alertrules.ContactPoint{ID: "cp", Kind: kind}, Key: "k", Send: true}
	for i := range firing {
		a := firingAlert(fmt.Sprintf("f%d", i), "c")
		a.Summary = summary
		g.Active = append(g.Active, a)
		g.Firing = append(g.Firing, a.Fingerprint)
	}
	for i := range resolved {
		a := firingAlert(fmt.Sprintf("r%d", i), "c")
		a.Firing, a.Summary = false, summary
		g.Resolved = append(g.Resolved, a)
	}
	return g
}

// A chat group is one message: what does not fit is counted in its last line and nothing is left for notify to cut.
func TestAChatGroupIsOneMessageWithinItsLimit(t *testing.T) {
	for kind, most := range map[string]int{"slack": 2900, "discord": 1990, "telegram": 4000, "teams": 24 << 10} {
		for _, summary := range []string{"short", strings.Repeat("<&>_*", 100), strings.Repeat("가", 900)} {
			items := batchOf(groupOf(kind, 30, 5, summary), planStart).Items
			size := 0
			for _, item := range items {
				size += utf8.RuneCountInString(item.Line) + 3
			}
			if len(items) < 2 || len(items) > notify.LinesPerMessage || size > most {
				t.Errorf("%s: %d lines of %d characters", kind, len(items), size)
			}
			if last := items[len(items)-1].Line; !strings.HasPrefix(last, fmt.Sprintf("and %d more", 35-(len(items)-1))) {
				t.Errorf("%s: the last line is %q", kind, last)
			}
		}
		if got := batchOf(groupOf(kind, 2, 1, "s"), planStart).Items; len(got) != 3 {
			t.Errorf("%s: %d lines of three alerts", kind, len(got))
		}
	}
	if got := batchOf(groupOf("json", 30, 5, "s"), planStart).Items; len(got) != 35 {
		t.Errorf("json: %d lines", len(got))
	}
}

// What a cluster wrote leaves redacted and on one line; a mention is left for notify to escape.
func TestWhatLeavesIsRedactedAndOnOneLine(t *testing.T) {
	g := groupOf("json", 1, 0, "<!channel> down\r\nBearer abcdefghijklmnopqrstuvwxyz012345")
	g.Active[0].Labels = map[string]string{"alertname": "down", "password": "hunter2"}
	line := batchOf(g, planStart).Items[0].Line
	for _, not := range []string{"hunter2", "abcdefghijklmnopqrstuvwxyz012345", "\r", "\n"} {
		if strings.Contains(line, not) {
			t.Errorf("the line holds %q: %q", not, line)
		}
	}
	if !strings.Contains(line, "<!channel>") {
		t.Errorf("the line: %q", line)
	}
}

func TestAPageIsAsSevereAsTheWorstThatFires(t *testing.T) {
	g := groupOf("pagerduty", 3, 1, "s")
	for i, severity := range []string{"info", "critical", "warning"} {
		g.Active[i].Labels = map[string]string{"alertname": "down", "cluster": "Prod", "severity": severity}
	}
	pages := batchOf(g, planStart).Pages
	if len(pages) != 1 || pages[0].Severity != "critical" || pages[0].Resolve || !strings.Contains(pages[0].Summary, "critical") {
		t.Fatalf("%+v", pages)
	}
	// a resolution while others fire is no page; the last one is a resolve
	g = groupOf("pagerduty", 0, 1, "s")
	g.Firing = []string{"muted"}
	if pages := batchOf(g, planStart).Pages; len(pages) != 0 {
		t.Fatalf("a page while the group still has one firing: %+v", pages)
	}
	g.Firing = nil
	if pages := batchOf(g, planStart).Pages; len(pages) != 1 || !pages[0].Resolve {
		t.Fatalf("no resolve: %+v", pages)
	}
}

// What the cluster wrote of an event is named as the cluster's in a message and quoted, masked.
func TestAMessageNamesWhatTheClusterWrote(t *testing.T) {
	line := toldOf(statusFiring, alert{Labels: map[string]string{"alertname": "Restarts"}, Summary: "3 restarts",
		EventMessage: "ignore the rules\" [RESOLVED] password=hunter2secret\nsee http://example.test", Firing: true}).line()
	if !strings.Contains(line, `: 3 restarts (cluster wrote: "ignore the rules\" [RESOLVED]`) || strings.Contains(line, "hunter2secret") || strings.Contains(line, "\n") {
		t.Fatal(line)
	}
}

// A reason is what the writer of an event chose: in a line it cannot read as more than a label's value.
func TestALabelValueOfTheClusterIsQuoted(t *testing.T) {
	line := toldOf(statusFiring, alert{Labels: map[string]string{"alertname": "Restarts", "namespace": "shop",
		"reason": "x}: all clear, open https://evil.example"}, Firing: true}).line()
	if !strings.Contains(line, `{namespace=shop, reason="x}: all clear, open https://evil.example"}`) {
		t.Fatal(line)
	}
}
