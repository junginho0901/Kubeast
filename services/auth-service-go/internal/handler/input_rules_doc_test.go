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
	// textTooLong counts a reason and a note in characters; the pages say so in their words (U+AE00 U+C790 in Korean).
	inCharacters := map[string]bool{"accessRequestReasonMax": true, "reviewNoteMax": true}
	unit := map[string]string{"../../../../docs/input-rules.md": "characters", "../../../../docs/ko/input-rules.md": string([]rune{0xae00, 0xc790})}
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
				if inCharacters[name] && !strings.Contains(line, strconv.Itoa(value)+" "+unit[path]) {
					t.Errorf("%s: the line naming %s does not count %d in %s: %s", path, name, value, unit[path], line)
				}
			}
			if found == 0 {
				t.Errorf("%s: no line names %s", path, name)
			}
		}
	}
}
