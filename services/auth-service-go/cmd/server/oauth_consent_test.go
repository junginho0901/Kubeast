package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	consentIssuer = "https://kubeast.example.com"
	consentChall  = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
)

// consentAPI is the consent handler over the fake database: the client kbo_1, the person "owner" who holds
// roleOnC on cluster "c" (a role name as the cluster role grants store it).
func consentAPI(t *testing.T, roleOnC string, writeTools bool, extra ...pgRule) (*handler.AuthHandler, *authAPI) {
	t.Helper()
	text, stamp, list := uint32(pgtype.TextOID), uint32(pgtype.TimestamptzOID), uint32(pgtype.TextArrayOID)
	now := time.Now().UTC().Format(pgTimestamp)
	api := newAuthAPI(t, pendingRequest{owner: "requester"}, append(extra,
		pgRule{match: "FROM oauth_clients WHERE client_id", oids: []uint32{text, text, list, stamp},
			rows: [][]any{{"kbo_1", "Agent", "{https://app.example.com/cb}", now}}},
		pgRule{match: "SELECT DISTINCT cluster_id FROM user_cluster_roles", oids: []uint32{text}, rows: [][]any{{"c"}}},
		pgRule{match: "FROM user_cluster_roles ucr JOIN roles ro", oids: []uint32{text, text}, rows: [][]any{{"c", roleOnC}}},
	)...)
	cfg := config.Config{APIKeys: config.APIKeysConfig{Enabled: true, MaxDays: 90}, JWTExpiresMinutes: 5}
	repo := repository.New(api.pool)
	h := handler.NewAuthHandler(repo, api.mgr, cfg, api.store)
	h.SetOAuth(handler.OAuthServiceFor(repo, consentIssuer, writeTools))
	return h, api
}

func consentBody(mut func(map[string]any)) string {
	b := map[string]any{"client_id": "kbo_1", "redirect_uri": "https://app.example.com/cb", "code_challenge": consentChall, "code_challenge_method": "S256",
		"state": "xyz", "resource": consentIssuer + "/api/v1/ai/mcp", "scope": "mcp:read mcp:write", "decision": "allow", "cluster_ids": []string{"c"},
		"role_ceiling": "Read", "expires_in_days": 7}
	if mut != nil {
		mut(b)
	}
	raw, _ := json.Marshal(b)
	return string(raw)
}

func postConsent(h *handler.AuthHandler, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/consent", strings.NewReader(body))
	req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "owner", Email: "owner@example.com"}))
	w := httptest.NewRecorder()
	h.OAuthConsent(w, req)
	return w
}

func TestConsentGrantsReadAndTheAuditRowNamesTheGrant(t *testing.T) {
	h, api := consentAPI(t, "Write", true)
	w := postConsent(h, consentBody(nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "code=") {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	if !api.db.ran("INSERT INTO oauth_grants") {
		t.Error("a grant is written")
	}
	rows := api.store.successes("user.oauth.consent")
	if len(rows) != 1 || rows[0].TargetType != "oauth_grant" || rows[0].TargetID == "" || rows[0].TargetID == "kbo_1" {
		t.Fatalf("the consent row names the grant: %+v", rows)
	}
	if rows[0].ActorUserID != "owner" {
		t.Errorf("actor %q", rows[0].ActorUserID)
	}
}

func TestConsentRefusesACeilingAboveTheRoleHeldNow(t *testing.T) {
	// the person was a Write holder when they started, and a Read holder now: the page's own answer is not trusted
	h, api := consentAPI(t, "Read", true)
	w := postConsent(h, consentBody(func(b map[string]any) { b["role_ceiling"] = "Write" }))
	if w.Code != http.StatusForbidden {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	if api.db.ran("INSERT INTO oauth_grants") {
		t.Error("no grant is written")
	}
	if rows := api.store.failures("user.oauth.consent"); len(rows) != 1 {
		t.Errorf("one failure row: %+v", rows)
	}
}

func TestConsentRefusesAClusterThePersonCannotReach(t *testing.T) {
	h, api := consentAPI(t, "Write", true)
	w := postConsent(h, consentBody(func(b map[string]any) { b["cluster_ids"] = []string{"other"} }))
	if w.Code != http.StatusBadRequest || api.db.ran("INSERT INTO oauth_grants") {
		t.Fatalf("status %d, a grant was written: %v", w.Code, api.db.ran("INSERT INTO oauth_grants"))
	}
}

func TestConsentRefusesWriteWhileTheWriteToolsAreOff(t *testing.T) {
	h, api := consentAPI(t, "Write", false)
	w := postConsent(h, consentBody(func(b map[string]any) { b["role_ceiling"] = "Write" }))
	if w.Code != http.StatusBadRequest || api.db.ran("INSERT INTO oauth_grants") {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
}

func TestAnOAuthTokenStopsWhenItsGrantEndsOrExpires(t *testing.T) {
	text, stamp := uint32(pgtype.TextOID), uint32(pgtype.TimestamptzOID)
	future := time.Now().Add(time.Hour).UTC().Format(pgTimestamp)
	past := time.Now().Add(-time.Hour).UTC().Format(pgTimestamp)
	_ = text
	cases := map[string]struct {
		rows  [][]any
		stand bool
	}{
		"a grant that stands":  {[][]any{{future, nil}}, true},
		"a revoked grant":      {[][]any{{future, past}}, false},
		"an expired grant":     {[][]any{{past, nil}}, false},
		"a grant nobody holds": {nil, false},
	}
	for name, c := range cases {
		api := newAuthAPI(t, pendingRequest{owner: "requester"}, pgRule{match: "FROM oauth_grants WHERE id", oids: []uint32{stamp, stamp}, rows: c.rows})
		_, err := repository.New(api.pool).SessionStateFor(context.Background(), "owner", repository.OAuthGrantTokenPrefix+"g1")
		if c.stand && err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if !c.stand && (err == nil || !errors.Is(err, auth.ErrSubjectGone)) {
			t.Errorf("%s: the token must stop working, got %v", name, err)
		}
	}
}

func TestAdministratorDeletesARegisteredClient(t *testing.T) {
	h, api := consentAPI(t, "Write", true)
	call := func(perms auth.PermissionMatrix) *httptest.ResponseRecorder {
		r := chi.NewRouter()
		r.Delete("/admin/oauth/clients/{id}", h.OAuthAdminDeleteClient)
		req := httptest.NewRequest(http.MethodDelete, "/admin/oauth/clients/kbo_1", nil)
		req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "admin", Perms: perms}))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	if w := call(auth.PermissionMatrix{"*": {readPerm}}); w.Code != http.StatusForbidden || api.db.ran("DELETE FROM oauth_clients") {
		t.Errorf("without the permission: %d", w.Code)
	}
	if w := call(auth.PermissionMatrix{"*": {"admin.users.update"}}); w.Code != http.StatusNoContent || !api.db.ran("DELETE FROM oauth_clients") {
		t.Errorf("with the permission: %d", w.Code)
	}
	if rows := api.store.successes("admin.oauth.client.delete"); len(rows) != 1 || rows[0].TargetID != "kbo_1" {
		t.Errorf("audit rows: %+v", rows)
	}
}
