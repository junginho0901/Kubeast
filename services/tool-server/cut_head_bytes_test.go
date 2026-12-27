package main

import (
	"strings"
	"testing"
)

// Bytes that are not UTF-8 stay as marks in a cut text, so the words on both sides of them do not join.
func TestBytesThatAreNotTextDoNotJoinWordsInACutHead(t *testing.T) {
	const value = "made-up-value-123"
	text := "login\xffcurl -u \"admin:$(echo \"" + value + "\" | base64)\" http://example.test " + strings.Repeat("tail ", 20)
	if got := maskedHead(text, 90, nil); strings.Contains(got, value) {
		t.Errorf("left: %q", got)
	}
}
