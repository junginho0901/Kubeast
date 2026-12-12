package traces

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTagsResultKeepsEmptyValuesOfATag(t *testing.T) {
	b, _ := json.Marshal(TagsResult{Tag: "service.name", Values: []string{}})
	if !strings.Contains(string(b), `"values":[]`) {
		t.Errorf("values dropped: %s", b)
	}
	b, _ = json.Marshal(TagsResult{Scopes: map[string][]string{"span": {"a"}}})
	if strings.Contains(string(b), "values") {
		t.Errorf("names list carries values: %s", b)
	}
}
