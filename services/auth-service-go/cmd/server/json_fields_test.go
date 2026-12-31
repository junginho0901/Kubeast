package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// knownAuthBodies is a body each route of writeBodies takes: every field in it is one its handler reads.
var knownAuthBodies = map[string]string{
	"POST /api/v1/auth/register":                                         `{"name":"New","email":"new@example.com","password":"` + testPassword + `","team":"a"}`,
	"POST /api/v1/auth/login":                                            `{"email":"owner@example.com","password":"` + testPassword + `"}`,
	"POST /api/v1/auth/internal/investigator-token":                      `{"cluster_id":"c","namespace":"shop"}`,
	"POST /api/v1/clusters":                                              `{"mode":"external","display_name":"other","kubeconfig":"apiVersion: v1","api_server_url":"https://other.example.com"}`,
	"POST /api/v1/clusters/validate":                                     `{"mode":"external","kubeconfig":"apiVersion: v1"}`,
	"POST /api/v1/clusters/register-codes":                               `{"display_name":"other"}`,
	"PUT /api/v1/clusters/register-code/credential":                      `{"kubeconfig_base64":"YXBpVmVyc2lvbjogdjE="}`,
	"PATCH /api/v1/clusters/{id}":                                        `{"display_name":"renamed","prometheus_auth":{"type":"none"},"log_search_auth":{"type":"bearer","token":"t"}}`,
	"POST /api/v1/clusters/{id}/stores":                                  `{"signal":"logs","name":"app","display_name":"App","kind":"loki","url":"https://loki.example","tenant":"t","cluster_value":"c","auth":{"type":"none"},"is_default":true}`,
	"PATCH /api/v1/clusters/{id}/stores/{signal}/{name}":                 `{"display_name":"App","kind":"loki","url":"https://loki.example","service":"","tenant":"t","cluster_value":"c","auth":{"type":"none"},"is_default":false}`,
	"PUT /api/v1/clusters/{id}/alerting":                                 `{"write_target":"export","rule_namespace":"m","rule_label_key":"k","rule_label_value":"v","am_target":"none","am_namespace":"m","ruler_store":"s","version":0}`,
	"POST /api/v1/audit/cluster-switch":                                  `{"previous_cluster":"a","new_cluster":"c"}`,
	"POST /api/v1/auth/setup":                                            `{"mode":"in_cluster"}`,
	"POST /api/v1/auth/change-password":                                  `{"current_password":"wrong","new_password":"Another-long-phrase-77"}`,
	"POST /api/v1/auth/confirm":                                          `{"password":"wrong"}`,
	"POST /api/v1/auth/admin/roles":                                      `{"name":"ops","description":"d","permissions":["menu.dashboard"]}`,
	"PUT /api/v1/auth/admin/roles/{id}":                                  `{"name":"ops","description":"d","permissions":["menu.dashboard"]}`,
	"POST /api/v1/auth/admin/organizations":                              `{"type":"team","name":"t"}`,
	"POST /api/v1/auth/admin/users/bulk":                                 `{"users":[{"name":"B","email":"b@example.com","password":"` + testPassword + `","role_id":2,"team":"t"}]}`,
	"PATCH /api/v1/auth/admin/users/bulk-role":                           `{"user_ids":["owner"],"role_id":2}`,
	"POST /api/v1/auth/admin/users":                                      `{"name":"C","email":"c@example.com","password":"` + testPassword + `","role_id":2,"team":"t"}`,
	"PATCH /api/v1/auth/admin/users/{user_id}":                           `{"name":"N","team":"t","role_id":2}`,
	"PUT /api/v1/auth/admin/users/{user_id}/cluster-roles/{cluster_id}":  `{"role":"Read","namespaces":[]}`,
	"PUT /api/v1/auth/admin/users/{user_id}/cluster-addons/{cluster_id}": `{"addons":[]}`,
	"POST /api/v1/auth/access-requests":                                  `{"cluster_id":"c","role":"Write","duration_minutes":30,"reason":"r","namespaces":[]}`,
	"POST /api/v1/auth/admin/access-requests/{id}/approve":               `{"note":"n"}`,
	"POST /api/v1/auth/admin/access-requests/{id}/reject":                `{"note":"n"}`,
	"POST /api/v1/auth/api-keys":                                         `{"name":"k","expires_in_days":1,"cluster_ids":["c"],"role_ceiling":"Read"}`,
	"POST /api/v1/auth/admin/access-review/signoff":                      `{"note":"n"}`,
	"POST /api/v1/auth/admin/audit/integrity/verify":                     `{"from_seq":1,"to_seq":2,"anchors":false}`,
	"POST /api/v1/auth/oauth/register":                                   `{"client_name":"agent","redirect_uris":["https://agent.example.com/callback"],"token_endpoint_auth_method":"none"}`,
	"POST /api/v1/auth/oauth/consent":                                    `{"client_id":"c","redirect_uri":"https://agent.example.com/callback","code_challenge":"x","code_challenge_method":"S256","state":"s","resource":"r","scope":"mcp:read","decision":"deny","cluster_ids":["c"],"role_ceiling":"Read","expires_in_days":1}`,
}

// ignoresUnknownFields are the routes whose standard says to ignore the metadata a client sends that the server does
// not read: RFC 7591 client registration (software_id, contacts, tos_uri, ...).
var ignoresUnknownFields = map[string]bool{"POST /api/v1/auth/oauth/register": true}

const strayField = "kubeast_unknown_field"

// fieldsAuthAPI is newAuthAPI's router with every switch a write route needs on (sign-up, the alert investigator's
// token, the access review, the audit log's integrity, the setup wizard's registry), so each handler reaches its body.
func fieldsAuthAPI(t *testing.T, settings ...func(*config.Config)) (http.Handler, *authAPI, chi.Routes) {
	t.Helper()
	api := newAuthAPI(t, pendingRequest{owner: "requester"},
		pgRule{match: "FROM roles WHERE id", oids: roleOIDs(), rows: [][]any{{2, "ops", "", "f", "2026-01-01 00:00:00+00", "2026-01-01 00:00:00+00"}}})
	cfg := config.Config{
		AllowRegistration:         true,
		AlertingMode:              "b",
		AlertInvestigationEnabled: true,
		InternalAPIToken:          "an-internal-token-of-32-characters!",
		APIKeys:                   config.APIKeysConfig{Enabled: true, MaxDays: 90},
		AccessRequests:            config.AccessRequestsConfig{Enabled: true, MaxHours: 8, Roles: []string{"Write"}},
		AccessReview:              config.AccessReviewConfig{Enabled: true},
		AuditIntegrity:            config.AuditIntegrityConfig{Enabled: true},
		ClusterRegisterCodes:      config.ClusterRegisterCodesConfig{Enabled: true, TTLMinutes: 15},
		PasswordHashIterations:    1000,
		PasswordMinLength:         12,
		JWTExpiresMinutes:         5,
	}
	for _, set := range settings {
		set(&cfg)
	}
	repo := repository.New(api.pool)
	registry := cluster.NewPostgresRegistry(api.pool, nil)
	authHandler := handler.NewAuthHandler(repo, api.mgr, cfg, api.store)
	authHandler.SetAuditChain(&handler.AuditChain{})
	authHandler.SetOAuth(handler.OAuthServiceFor(repo, "https://kubeast.example.com", true))
	roleHandler := handler.NewRoleHandler(repo, api.store, nil)
	setupHandler := handler.NewSetupHandler(cfg, registry, nil, api.store)
	authMiddleware := security.AuthMiddleware(api.mgr, repo.SessionStateFor, "kubeast.token")
	clusterListAuth := security.InvestigatorReadMiddleware(api.mgr, repo.SessionStateFor, "kubeast.token", cfg.AlertInvestigationEnabled)
	r := chi.NewRouter()
	r.Route("/api/v1/auth", func(r chi.Router) {
		publicAuthRoutes(r, authHandler, setupHandler, cfg.InternalAPIToken)
		r.Group(func(r chi.Router) {
			r.Use(authMiddleware)
			r.Use(handler.AdminWritesGate(api.store))
			protectedAuthRoutes(r, authHandler, roleHandler, setupHandler, api.store)
		})
	})
	clustersHandler := handler.NewClustersHandler(registry, cluster.NewFilesystemSecretStore(t.TempDir()), api.store, cfg)
	clustersHandler.SetRegisterCodes(registercode.NewMemory())
	topLevelRoutes(r, authMiddleware, clusterListAuth, authHandler, clustersHandler, setupHandler, api.store)
	// as main.go: the fakes answer some reads with a panic
	return chimw.Recoverer(r), api, r
}

// roleOIDs are the columns GetRoleByID scans: id, name, description, is_system, created_at, updated_at.
func roleOIDs() []uint32 {
	text, stamp := uint32(pgtype.TextOID), uint32(pgtype.TimestamptzOID)
	return []uint32{pgtype.Int4OID, text, text, pgtype.BoolOID, stamp, stamp}
}

func (s *recordedAudit) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.rows)
}

func withStrayField(t *testing.T, body string) string {
	t.Helper()
	fields := map[string]json.RawMessage{}
	if err := json.Unmarshal([]byte(body), &fields); err != nil {
		t.Fatal(err)
	}
	fields[strayField] = json.RawMessage(`1`)
	return jsonBody(t, fields)
}

func refusedForTheField(w *httptest.ResponseRecorder) bool {
	var answer struct {
		Detail string `json:"detail"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &answer)
	return w.Code == http.StatusBadRequest && strings.Contains(answer.Detail, `unknown field "`+strayField+`"`)
}

// refusedForItsBody says whether an answer refuses what the body is: a field, its JSON or its size.
func refusedForItsBody(w *httptest.ResponseRecorder) bool {
	text := w.Body.String()
	return w.Code == http.StatusRequestEntityTooLarge || (w.Code == http.StatusBadRequest && (strings.Contains(text, "unknown field") ||
		strings.Contains(text, "Invalid request body") || strings.Contains(text, "Invalid JSON body") || strings.Contains(text, "invalid body")))
}

// Every write route on the router, whichever a new one turns out to be: a body naming a field its handler does not read
// is a 400 naming that field, and the row its action leaves is not written; a route of writeBodies takes a body of its
// own fields, and every other route its empty body and {}.
func TestEveryWriteRouteRefusesAFieldItDoesNotRead(t *testing.T) {
	served, api, routes := fieldsAuthAPI(t)
	admin, person := api.grantor([]string{"*"}), api.sessionToken()
	fill := strings.NewReplacer("{id}", "2", "{user_id}", "owner", "{cluster_id}", "c", "{signal}", "logs", "{name}", "app")
	ask := func(token, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(internalauth.Header, "an-internal-token-of-32-characters!")
		w := httptest.NewRecorder()
		served.ServeHTTP(w, req)
		return w
	}
	walked, bodies := 0, map[string]bool{}
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
			return nil
		}
		walked++
		key := method + " " + route
		t.Run(key, func(t *testing.T) {
			path := fill.Replace(route)
			known, readsABody := knownAuthBodies[key]
			if readsABody != writeBodies[key] {
				t.Fatalf("in writeBodies %v, a body here %v: a route that reads a body is in both", writeBodies[key], readsABody)
			}
			if !readsABody {
				// a person without the admin keys: what passes the field check is refused by the handler, or is theirs
				rows := api.store.count()
				if w := ask(person, method, path, `{"`+strayField+`":1}`); !refusedForTheField(w) {
					t.Errorf("a field: %d %s", w.Code, w.Body.String())
				}
				if n := api.store.count() - rows; n != 0 {
					t.Errorf("a field: %d rows written", n)
				}
				for _, body := range []string{"", "{}"} {
					if w := ask(person, method, path, body); refusedForItsBody(w) {
						t.Errorf("the body %q: %d %s", body, w.Code, w.Body.String())
					}
				}
				return
			}
			bodies[key] = true
			if w := ask(admin, method, path, withStrayField(t, known)); !ignoresUnknownFields[key] && !refusedForTheField(w) {
				t.Errorf("a field more: %d %s", w.Code, w.Body.String())
			}
			if w := ask(admin, method, path, known); refusedForItsBody(w) {
				t.Errorf("its own fields: %d %s", w.Code, w.Body.String())
			}
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range writeBodies {
		if !bodies[key] {
			t.Errorf("%s is in writeBodies and not on the router", key)
		}
	}
	for key := range knownAuthBodies {
		if !writeBodies[key] {
			t.Errorf("%s has a body here and is not in writeBodies", key)
		}
	}
	if walked < 35 {
		t.Fatalf("walked %d write routes", walked)
	}
	t.Logf("%d write routes walked, %d of them read a body", walked, len(bodies))
}
