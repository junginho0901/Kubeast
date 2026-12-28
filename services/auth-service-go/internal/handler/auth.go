package handler

import (
	"context"
	"sync"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/dormant"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/oauth"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

type AuthHandler struct {
	repo       *repository.Repository
	jwtMgr     *security.JWTManager
	cfg        config.Config
	auditStore audit.Store
	oidc       *oidcClient
	// googleGroups adds Google Workspace groups at OIDC sign-in; nil when off.
	googleGroups groupLookup
	dormant      *dormant.Sweeper // "sweep now"; nil until SetDormantSweeper
	chain        *AuditChain      // audit log integrity; nil when off or until SetAuditChain
	// dummyHash is verified against when the login email does not exist, so
	// an unknown address costs the same as a wrong password (no timing
	// enumeration). Built once with the configured iteration count.
	dummyOnce sync.Once
	dummyHash string
	// oauth is the MCP clients' authorization server; nil while mcp.oauth.enabled is off.
	oauth *oauth.Service
	// listClusterIDs replaces the cluster registry lookup in tests.
	listClusterIDs func(context.Context) ([]string, error)
	// teams is where a sign-in's team sync writes; the repository, a fake in tests.
	teams teamSyncStore
	// confirms is where a password confirmation counts; the repository when nil, a fake in tests.
	confirms passwordConfirmStore
	// verify replaces security.VerifyPassword in tests, which count the hash checks an answer spends.
	verify func(password, stored string) bool
}

func (h *AuthHandler) dummyPasswordHash() string {
	h.dummyOnce.Do(func() {
		if hsh, err := security.HashPassword("kubeast-dummy-"+uuid.NewString(), h.cfg.PasswordHashIterations); err == nil {
			h.dummyHash = hsh
		}
	})
	return h.dummyHash
}

// checkPassword is security.VerifyPassword, or the test's replacement.
func (h *AuthHandler) checkPassword(password, stored string) bool {
	if h.verify != nil {
		return h.verify(password, stored)
	}
	return security.VerifyPassword(password, stored)
}

func NewAuthHandler(repo *repository.Repository, jwtMgr *security.JWTManager, cfg config.Config, auditStore audit.Store) *AuthHandler {
	return &AuthHandler{repo: repo, jwtMgr: jwtMgr, cfg: cfg, auditStore: auditStore, oidc: newOIDCClient(cfg.OIDC), teams: repo}
}
