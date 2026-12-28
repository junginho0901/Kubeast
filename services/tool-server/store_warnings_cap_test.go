package main

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

func TestWarningsOfAFeatureAnswerAreCappedAndTheRegistrationLineIsWhole(t *testing.T) {
	long := strings.Repeat("a ", 400)
	got := cappedWarnings([]interface{}{long, storeurl.ServiceValueWarning, long, long}, nil)
	if len(got) != 3 || got[0] != storeurl.ServiceValueWarning {
		t.Fatalf("%d lines: %q", len(got), got)
	}
	for _, line := range got[1:] {
		if len([]rune(line)) > storeWarningMaxChars+1 {
			t.Errorf("a line of %d characters", len([]rune(line)))
		}
	}
}
