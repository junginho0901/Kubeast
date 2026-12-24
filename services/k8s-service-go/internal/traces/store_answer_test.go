package traces

import (
	"strings"
	"testing"
)

// A trace store's failed answer in a message hides the store's addresses before the text is cut; the words the
// searcher reads (localblocks processor not found) stay.
func TestATraceStoreAnswerNamesNoAddress(t *testing.T) {
	got := storeMessage([]byte("querier 10.1.2.3:3200 down: localblocks processor not found " + strings.Repeat("x", 400)))
	if strings.Contains(got, "10.1.2.3") || !strings.Contains(got, "localblocks processor not found") || len(got) > 300 {
		t.Fatalf("%q", got)
	}
	if storeMessage([]byte(got)) != got {
		t.Fatalf("a second pass changed %q", got)
	}
}
