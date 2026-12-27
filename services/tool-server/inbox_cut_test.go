package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The inbox was read only so far: the one match seen is not "the" alert, so nothing starts on it.
func TestAnAlertFoundInAPartOfTheInboxStartsNothing(t *testing.T) {
	seen := fakeAIService(t, func(r *http.Request) (int, string) {
		rows := make([]string, inboxPageSize)
		for i := range rows {
			rows[i] = `{"id":"x","alertname":"Other","status":"firing"}`
		}
		if r.URL.Query().Get("offset") == "0" {
			rows[0] = `{"id":"a1","alertname":"Down","status":"firing"}`
		}
		return 200, fmt.Sprintf(`{"items":[%s],"total":%d}`, strings.Join(rows, ","), inboxPageSize*inboxPagesMax+1)
	})
	id, out, err := inboxAlertNamed(ctxWithPayload("c1", auth.TokenPayload{}), map[string]interface{}{"alertname": "Down"}, bearer())
	if err != nil || id != "" || !strings.Contains(out, `"ambiguous"`) || !strings.Contains(out, "a1") || len(*seen) != inboxPagesMax {
		t.Fatalf("id %q, %s %v", id, out, err)
	}
	// none in the part read is not none in the inbox
	_, out, err = inboxAlertNamed(ctxWithPayload("c1", auth.TokenPayload{}), map[string]interface{}{"alertname": "Up"}, bearer())
	if err != nil || strings.Contains(out, "Say the alert is not in the inbox") || !strings.Contains(out, "first part") {
		t.Fatalf("%s %v", out, err)
	}
}
