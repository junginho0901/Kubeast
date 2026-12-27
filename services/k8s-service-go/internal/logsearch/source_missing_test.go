package logsearch

import (
	"strings"
	"testing"
)

func TestSourceMissingErrorListsOnlyStoresThereAre(t *testing.T) {
	if got := (&SourceMissingError{Source: "gone"}).Error(); strings.Contains(got, "(") {
		t.Errorf("no stores: %q", got)
	}
	if got := (&SourceMissingError{Source: "gone", Have: []string{"a", "b"}}).Error(); !strings.HasSuffix(got, "(it has: a, b)") {
		t.Errorf("two stores: %q", got)
	}
}
