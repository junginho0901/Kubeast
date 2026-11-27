package handler

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// docs/input-rules.md and docs/ko/input-rules.md give each of these limits on the line that names its constant.
func TestInputRulesPageNumbers(t *testing.T) {
	limits := map[string]int{
		"nameMax":                nameMax,
		"userNameMax":            userNameMax,
		"apiKeyNameMax":          apiKeyNameMax,
		"accessRequestReasonMax": accessRequestReasonMax,
		"maxGrantNamespaces":     maxGrantNamespaces,
		"reviewNoteMax":          reviewNoteMax,
		"PasswordMaxLength":      security.PasswordMaxLength,
	}
	for _, path := range []string{"../../../../docs/input-rules.md", "../../../../docs/ko/input-rules.md"} {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(raw), "\n")
		for name, value := range limits {
			number := regexp.MustCompile(`(^|[^0-9.,])` + strconv.Itoa(value) + `([^0-9,]|$)`)
			found := 0
			for _, line := range lines {
				if !strings.Contains(line, "`"+name+"`") {
					continue
				}
				found++
				if !number.MatchString(line) {
					t.Errorf("%s: the line naming %s does not say %d: %s", path, name, value, line)
				}
			}
			if found == 0 {
				t.Errorf("%s: no line names %s", path, name)
			}
		}
	}
}
