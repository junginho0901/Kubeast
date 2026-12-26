package notify

import (
	"strings"
	"testing"
)

// A line is what a cluster wrote: it must not call a channel or a person.
func TestAMentionInALineCallsNoOne(t *testing.T) {
	b := Batch{Items: []Item{{Line: "<!channel> @everyone <@U1>"}}, Title: func(int, int) string { return "<!here>" }}
	message := slackMessage(b, 0, 1)
	blocks := message["blocks"].([]map[string]any)
	if len(blocks) != 2 {
		t.Fatalf("slack: %d blocks", len(blocks))
	}
	for _, block := range blocks {
		text := block["text"].(map[string]any)
		if words := text["text"].(string); strings.Contains(words, "<") {
			t.Errorf("slack: %q", words)
		}
		// without verbatim Slack reads a bare @here as a mention
		if text["type"] != "mrkdwn" || text["verbatim"] != true {
			t.Errorf("slack: a text Slack may rewrite: %v", text)
		}
	}
	if message["unfurl_links"] != false || message["unfurl_media"] != false {
		t.Errorf("slack: previews are on: %v", message)
	}
	allowed := discordMessage(b, 0, 1)["allowed_mentions"].(map[string]any)["parse"].([]string)
	if len(allowed) != 0 {
		t.Errorf("discord may mention %v", allowed)
	}
}
