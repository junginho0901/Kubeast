package notify

import (
	"strings"
	"testing"
)

// A line is what a cluster wrote: it must not call a channel or a person.
func TestAMentionInALineCallsNoOne(t *testing.T) {
	b := Batch{Items: []Item{{Line: "<!channel> @everyone <@U1>"}}, Title: func(int, int) string { return "<!here>" }}
	blocks := slackMessage(b, 0, 1)["blocks"].([]map[string]any)
	for _, block := range blocks {
		if text := block["text"].(map[string]string)["text"]; strings.Contains(text, "<") {
			t.Errorf("slack: %q", text)
		}
	}
	allowed := discordMessage(b, 0, 1)["allowed_mentions"].(map[string]any)["parse"].([]string)
	if len(allowed) != 0 {
		t.Errorf("discord may mention %v", allowed)
	}
}
