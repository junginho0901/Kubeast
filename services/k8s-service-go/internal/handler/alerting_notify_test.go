package handler_test

// The notification settings' API by path: who may touch them, what is refused and what the audit rows hold.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routes"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

type notifySettings struct {
	writes []string
	err    error
}

func (f *notifySettings) ContactPoints(context.Context) ([]alertrules.ContactPoint, error) {
	return nil, nil
}

func (f *notifySettings) ContactPoint(_ context.Context, id string) (alertrules.ContactPoint, error) {
	return alertrules.ContactPoint{ID: id, Name: "ops", Kind: "slack", SecretName: "ops-slack", Version: 1}, nil
}

func (f *notifySettings) CreateContactPoint(_ context.Context, c alertrules.ContactPoint) (alertrules.ContactPoint, error) {
	f.writes = append(f.writes, "create "+c.Name)
	return c, f.err
}

func (f *notifySettings) UpdateContactPoint(_ context.Context, c alertrules.ContactPoint) (alertrules.ContactPoint, error) {
	f.writes = append(f.writes, "update "+c.ID)
	return c, f.err
}

func (f *notifySettings) DeleteContactPoint(_ context.Context, id string, _ int) error {
	f.writes = append(f.writes, "delete "+id)
	return f.err
}

func (f *notifySettings) RequestContactTest(_ context.Context, id string) error {
	f.writes = append(f.writes, "test "+id)
	return f.err
}

func (f *notifySettings) Policy(context.Context) (alertrules.Policy, error) {
	return alertrules.Policy{}, nil
}

func (f *notifySettings) PutPolicy(_ context.Context, _ alertrules.Route, _ int, _ string) (alertrules.Policy, error) {
	f.writes = append(f.writes, "policy")
	return alertrules.Policy{}, f.err
}

func TestNotificationSettingsAreTheAdminsAndHoldNoSecret(t *testing.T) {
	store, rows := &notifySettings{}, &engineRows{}
	h := handler.NewAlertEngineHandler(&engineRules{}, &engineClusters{}, rows)
	handler.SetAlertNotify(h, store, []string{"ops-slack"})
	r := chi.NewRouter()
	routes.RegisterAlertEngine(r, h)
	do := func(p auth.TokenPayload, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req.WithContext(auth.WithPayload(req.Context(), p)))
		return w
	}
	admin := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"*": {"admin.alerting.manage"}}}
	reader := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"*": {"resource.pod.read", "resource.alertrule.write"}}}
	const base = "/api/v1/alertengine/contact-points"
	const good = `{"name":"ops","kind":"slack","secret_name":"ops-slack","all_clusters":true}`

	for _, c := range []struct{ method, path, body string }{
		{"GET", base, ""}, {"POST", base, good}, {"DELETE", base + "/c1?version=1", ""}, {"POST", base + "/c1/test", ""},
		{"GET", "/api/v1/alertengine/policy", ""}, {"PUT", "/api/v1/alertengine/policy", `{"tree":{"contact_point":"c1"},"version":0}`},
	} {
		if w := do(reader, c.method, c.path, c.body); w.Code != http.StatusForbidden {
			t.Errorf("%s %s without the permission: %d", c.method, c.path, w.Code)
		}
	}
	for _, body := range []string{
		`{"name":"x","kind":"sms","secret_name":"ops-slack","all_clusters":true}`,
		`{"name":"x","kind":"slack","secret_name":"another","all_clusters":true}`,
		`{"name":"x","kind":"slack","secret_name":"ops-slack","all_clusters":true,"url":"https://hooks.example/T"}`,
		`{"name":"x","kind":"slack","secret_name":"ops-slack","all_clusters":true,"settings":{"url":"https://hooks.example/T"}}`,
		`{"name":"x","kind":"slack","secret_name":"ops-slack"}`,
	} {
		if w := do(admin, "POST", base, body); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
	if len(store.writes) != 0 || len(rows.rows) != 0 {
		t.Fatalf("refused calls wrote %v, %d rows", store.writes, len(rows.rows))
	}

	// the settings are the install's: the permission in one cluster is not enough
	oneCluster := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": {"admin.alerting.manage"}}}
	if w := do(oneCluster, "POST", base, good); w.Code != http.StatusForbidden {
		t.Errorf("an admin of one cluster: %d", w.Code)
	}
	otherKind := `{"name":"ops","kind":"teams","secret_name":"ops-slack","all_clusters":true,"version":1}`
	if w := do(admin, "PUT", base+"/c1", otherKind); w.Code != http.StatusBadRequest {
		t.Errorf("another kind: %d %s", w.Code, w.Body.String())
	}
	if len(store.writes) != 0 || len(rows.rows) != 0 {
		t.Fatalf("refused calls wrote %v, %d rows", store.writes, len(rows.rows))
	}

	if w := do(admin, "POST", base, good); w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body.String())
	}
	if w := do(admin, "POST", base+"/c1/test", ""); w.Code != http.StatusAccepted {
		t.Fatalf("test: %d %s", w.Code, w.Body.String())
	}
	store.err = alertrules.ErrContactInUse
	if w := do(admin, "DELETE", base+"/c1?version=1", ""); w.Code != http.StatusConflict {
		t.Errorf("delete of a named one: %d", w.Code)
	}
	var actions []string
	for _, row := range rows.rows {
		actions = append(actions, row.Action)
		var after map[string]any
		if err := json.Unmarshal(row.After, &after); err != nil {
			t.Fatal(err)
		}
		for name := range after {
			if name != "name" && name != "kind" && name != "secret_name" && name != "all_clusters" && name != "clusters" && name != "chatId" && name != "to" && name != "watchdog" {
				t.Errorf("a row holds %q", name)
			}
		}
	}
	want := "alert.contactpoint.create alert.contactpoint.test alert.contactpoint.delete"
	if got := strings.Join(actions, " "); got != want {
		t.Errorf("rows %s, want %s", got, want)
	}
	if last := rows.rows[len(rows.rows)-1]; last.Result != audit.ResultFailure {
		t.Errorf("the refused delete is recorded as %s", last.Result)
	}
}
