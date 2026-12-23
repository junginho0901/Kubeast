package registercode

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The upgrade pages tell an administrator how to find a left-over Secret, by the name the code gives it.
func TestAttemptSecretNameIsTheOneTheUpgradePagesName(t *testing.T) {
	if name := AttemptSecretName("c1"); !regexp.MustCompile(`^cluster-register-code-c1-[0-9a-f]{8}$`).MatchString(name) {
		t.Fatalf("name %q", name)
	}
	for _, page := range []string{"../../../../docs/upgrade-0.9.0.md", "../../../../docs/ko/upgrade-0.9.0.md"} {
		text, err := os.ReadFile(page)
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"`cluster-register-code-<id>-<suffix>`", "grep " + SecretName("")} {
			if !strings.Contains(string(text), want) {
				t.Errorf("%s does not hold %q", page, want)
			}
		}
	}
}
