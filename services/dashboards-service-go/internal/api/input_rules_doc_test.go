package api

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/jsonpatch"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// docs/input-rules.md and docs/ko/input-rules.md give each of these limits on the line that names its constant, as
// auth-service's TestInputRulesPageNumbers holds its own.
func TestInputRulesPageHoldsTheDashboardsLimits(t *testing.T) {
	limits := map[string]int{
		"MaxImportBytes": MaxImportBytes,
		"MaxSpecBytes":   model.MaxSpecBytes,
		"MaxStoredBytes": model.MaxStoredBytes,
		"MaxOperations":  jsonpatch.MaxOperations,
		"maxTitle":       maxTitle,
		"maxFolder":      maxFolder,
		"maxMessage":     maxMessage,
		"MaxJSONDepth":   model.MaxJSONDepth,
	}
	thousands := regexp.MustCompile(`([0-9]),([0-9]{3})`)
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
				plain := line
				for thousands.MatchString(plain) { // 1,048,576 is 1048576
					plain = thousands.ReplaceAllString(plain, "$1$2")
				}
				if !number.MatchString(plain) {
					t.Errorf("%s: the line naming %s does not say %d: %s", path, name, value, line)
				}
			}
			if found == 0 {
				t.Errorf("%s: no line names %s", path, name)
			}
		}
	}
}
