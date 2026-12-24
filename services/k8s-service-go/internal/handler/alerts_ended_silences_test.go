package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The silences route gives the ended ones beside the list with AI_ALERT_ROUTING on, and the routing route the
// receivers' settings only to a read that asks with settings=true.
func TestAlertStore_EndedSilencesAndSettingsAreAskedFor(t *testing.T) {
	ended := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	started := time.Now().Add(-2 * time.Hour).UTC().Format(time.RFC3339)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v2/status" {
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"config": map[string]string{"original": "route: {receiver: a}\nreceivers:\n  - name: a\n    slack_configs: [{channel: '#x'}]\n"}})
			return
		}
		_, _ = w.Write([]byte(`[{"id":"e1","status":{"state":"expired"},"matchers":[{"name":"a","value":"b","isRegex":false}],"startsAt":"` + started + `","endsAt":"` + ended + `"}]`))
	}))
	t.Cleanup(srv.Close)
	s, err := alerts.New(alerts.Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"self": ""},
		MaxAlerts: 100, Timeout: 5 * time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{}
	h.SetAlertStore(s)
	who := auth.TokenPayload{UserID: "u1", Email: "dev@example.com", Perms: auth.PermissionMatrix{"*": {"resource.pod.read", "ai.tool.alerts_list"}}}
	get := func(serve http.HandlerFunc, path string) string {
		w := httptest.NewRecorder()
		serve(w, logSearchRequestAs(path, "self", "", who))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	for _, on := range []string{"true", ""} {
		t.Setenv("AI_ALERT_ROUTING", on)
		body := get(h.AlertStoreSilences, "/api/v1/alertstore/silences")
		if strings.Contains(body, `"ended"`) != (on != "") || strings.Contains(body, `"total":1`) != (on != "") {
			t.Fatalf("AI_ALERT_ROUTING=%q: %s", on, body)
		}
	}
	t.Setenv("AI_ALERT_ROUTING", "true")
	if body := get(h.AlertStoreRouting, "/api/v1/alertstore/routing"); strings.Contains(body, "settings") || strings.Contains(body, "#x") {
		t.Fatalf("the screen's read: %s", body)
	}
	if body := get(h.AlertStoreRouting, "/api/v1/alertstore/routing?settings=true"); !strings.Contains(body, `"channel":"#x"`) {
		t.Fatalf("%s", body)
	}
	who = podReader // without the permission of the AI's alert tool: the answer without the settings
	if body := get(h.AlertStoreRouting, "/api/v1/alertstore/routing?settings=true"); strings.Contains(body, "#x") || !strings.Contains(body, `"name":"a"`) {
		t.Fatalf("without ai.tool.alerts_list: %s", body)
	}
}
