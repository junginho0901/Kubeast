package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// Replacing a temporary password is a sign-in, not a confirmation: an account whose confirmations are closed, the only
// one there is, still signs in with it, and that sign-in opens them again.
func TestPostgresATemporaryPasswordIsReplacedWhileConfirmationsAreClosed(t *testing.T) {
	pool := signInDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	var role int
	if err := pool.QueryRow(ctx, `INSERT INTO roles (name) VALUES ('t-member') RETURNING id`).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO auth_users (id, name, email, password_hash, role_id) VALUES ('only', 'Only', 'only@example.com', 'x', $1)`, role); err != nil {
		t.Fatal(err)
	}
	if err := repo.SetTemporaryPassword(ctx, nil, "only", hash); err != nil {
		t.Fatal(err)
	}
	for authTime := int64(1); authTime <= 4; authTime++ {
		for range 5 {
			if _, err := repo.CountPasswordConfirm(ctx, "only", authTime); err != nil {
				t.Fatal(err)
			}
		}
	}
	if got, err := repo.CountPasswordConfirm(ctx, "only", 9); err != nil || !got.Closed {
		t.Fatalf("not closed: %+v, %v", got, err)
	}
	mgr, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	h := handler.NewAuthHandler(repo, mgr, config.Config{
		AuthCookieName: "kubeast.token", PasswordHashIterations: 1000, PasswordMinLength: 12, TempPasswordHours: 72,
		JWTExpiresMinutes: 5, LoginMaxFailures: 3, LoginLockoutMinutes: 15,
	}, &recordedAudit{})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(jsonBody(t,
		map[string]string{"email": "only@example.com", "password": testPassword, "new_password": ownPassword})))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.Login(w, req)
	if w.Code != http.StatusOK || !setsASession(w) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if got, err := repo.CountPasswordConfirm(ctx, "only", 10); err != nil || got.Closed || got.Account != 1 {
		t.Fatalf("after the sign-in: %+v, %v", got, err)
	}
}
