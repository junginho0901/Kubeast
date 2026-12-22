package main

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
)

func TestBootstrapNameError_RefusesAColonAndNamesTheSetting(t *testing.T) {
	for name, setting := range map[string]string{"admin": "DEFAULT_ADMIN_EMAIL", "read": "DEFAULT_READ_EMAIL", "write": "DEFAULT_WRITE_EMAIL"} {
		err := bootstrapNameError(name, "system:kube-controller-manager")
		if err == nil || !strings.Contains(err.Error(), setting) || !strings.Contains(err.Error(), "colon") {
			t.Fatalf("%s: err %v, want one naming %s and the colon rule", name, err, setting)
		}
	}
}

func TestBootstrapNameError_TakesAPlainName(t *testing.T) {
	for _, email := range []string{"admin", "ops@example.com"} {
		if err := bootstrapNameError("admin", email); err != nil {
			t.Fatalf("%q refused: %v", email, err)
		}
	}
}

func TestRecoverAccount_RefusesToCreateAColonName(t *testing.T) {
	store := &fakeRecovery{users: map[string]*model.User{}}
	rows := &fakeAudit{}
	_, created, err := recoverAccount(context.Background(), store, rows, recoveryConfig("the-secret-value"), "system:admin")
	if err == nil || created || !strings.Contains(err.Error(), "may not contain a colon") {
		t.Fatalf("created %v err %v, want the account name refusal", created, err)
	}
	if store.created != nil || len(rows.rows) != 0 {
		t.Fatalf("an account %v or an audit row %v was made", store.created, rows.rows)
	}
}

func TestRecoverAccount_CreatesAPlainName(t *testing.T) {
	store := &fakeRecovery{users: map[string]*model.User{}}
	_, created, err := recoverAccount(context.Background(), store, &fakeAudit{}, recoveryConfig("the-secret-value"), "ops@example.com")
	if err != nil || !created || store.created == nil || store.created.Email != "ops@example.com" {
		t.Fatalf("created %v err %v account %v", created, err, store.created)
	}
}

func TestRecoverAccount_AnExistingColonNameStillRecovers(t *testing.T) {
	store := &fakeRecovery{users: map[string]*model.User{"old:name": {ID: "u1", Email: "old:name", RoleID: 1, RoleName: "Admin", AuthSource: model.AuthSourcePassword}}}
	_, created, err := recoverAccount(context.Background(), store, &fakeAudit{}, recoveryConfig("the-secret-value"), "old:name")
	if err != nil || created {
		t.Fatalf("created %v err %v, an account that exists keeps its name", created, err)
	}
}
