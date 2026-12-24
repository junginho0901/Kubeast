package profiles

import (
	"strings"
	"testing"
)

// A store's failed answer in a message hides the store's addresses before the text is cut, and is the same on a second pass.
func TestAProfileStoreAnswerNamesNoAddress(t *testing.T) {
	got := message([]byte("  ingester 10.1.2.3:4040 unhealthy " + strings.Repeat("x", 400)))
	if strings.Contains(got, "10.1.2.3") || !strings.HasPrefix(got, "ingester <address> unhealthy ") || len(got) > 300 {
		t.Fatalf("%q", got)
	}
	if message([]byte(got)) != got {
		t.Fatalf("a second pass changed %q", got)
	}
}
