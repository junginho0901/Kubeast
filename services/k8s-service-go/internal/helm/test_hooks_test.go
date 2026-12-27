package helm

import (
	"encoding/json"
	"strings"
	"testing"
)

// A release with no test hook answers an empty list, not null.
func TestATestWithNoTestHooksAnswersAnEmptyList(t *testing.T) {
	svc, store, _, _ := hookedRelease(t)
	rel, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	rel.Hooks = nil
	if err := store.Update(rel); err != nil {
		t.Fatal(err)
	}
	res, err := svc.Test(identity("admin"), testNS, testRelease)
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(res); !strings.Contains(string(raw), `"hooks":[]`) {
		t.Errorf("%s", raw)
	}
}
