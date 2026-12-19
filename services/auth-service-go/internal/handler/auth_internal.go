package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// TokenVersion handles GET /auth/internal/token-version/{userID}: the current
// token_version of the bearer's own subject and the auth_time of each of its
// sign-ins that was signed out, for the other services' validators
// (services/pkg/auth token_version.go), which cache the answer per user. The
// token is validated for signature, issuer, audience and expiry but not for
// its own "tv" or sign-in — a revoked token must still be able to learn that
// it is revoked. The gateway never routes /api/v1/auth/internal/, so only
// in-cluster callers reach this.
func (h *AuthHandler) TokenVersion(w http.ResponseWriter, r *http.Request) {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(strings.ToLower(header), "bearer ") {
		response.Error(w, http.StatusUnauthorized, "Bearer token required")
		return
	}
	claims, err := h.jwtMgr.ValidateToken(strings.TrimSpace(header[len("bearer "):]))
	if err != nil {
		response.Error(w, http.StatusUnauthorized, "Invalid token")
		return
	}
	sub := strings.TrimSpace(fmt.Sprintf("%v", claims["sub"]))
	userID := chi.URLParam(r, "userID")
	if sub == "" || sub == "<nil>" || sub != userID {
		response.Error(w, http.StatusForbidden, "Token does not belong to this user")
		return
	}
	// The investigator has no user row: its version is 0 while the feature is
	// on; off, the answer is "gone", so validators refuse a token already out.
	if sys, _ := claims["sys"].(string); sys != "" {
		if sys != auth.SystemInvestigator || sub != security.InvestigatorSubject || !h.cfg.AlertInvestigationEnabled {
			auth.AnswerSubjectGone(w, "Unknown user")
			return
		}
		response.JSON(w, http.StatusOK, map[string]int{"tv": 0})
		return
	}
	// A token an API key was exchanged for goes with the key (revoked or expired).
	akid, _ := claims["akid"].(string)
	// A read that failed is no verdict: 503, which the validators bridge from what they last read, where 404 revokes.
	// one limit for the version and the grants of a marked token read after it
	readCtx, cancelRead := security.WithTokenVersionReadLimit(r.Context())
	defer cancelRead()
	state, err := security.ReadTokenVersion(readCtx, security.ReadForInternalRoute, h.repo.SessionStateFor, userID, akid)
	if auth.ReadFailed(err) {
		auth.RefuseSessionUnreadable(w)
		return
	}
	// A subject that is gone is marked (auth.SubjectGoneCode): an auth-service before 0.7.8 gave a read that failed the
	// same 404 unmarked.
	if errors.Is(err, repository.ErrAPIKeyNotFound) {
		auth.AnswerSubjectGone(w, "API key revoked")
		return
	}
	if err != nil {
		auth.AnswerSubjectGone(w, "Unknown user")
		return
	}
	signedOut := state.SignedOut
	if signedOut == nil {
		signedOut = []int64{}
	}
	answer, err := versionAnswer(readCtx, claims, userID, state.Version, signedOut, h.TokenGrants)
	if errors.Is(err, errGrantsUserGone) {
		auth.AnswerSubjectGone(w, "Unknown user")
		return
	}
	if err != nil {
		security.ReadForInternalRoute.NoteCut(readCtx, err)
		auth.RefuseSessionUnreadable(w)
		return
	}
	response.JSON(w, http.StatusOK, answer)
}

// versionAnswer is the body of the token-version answer. A token marked auth.GrantsByLookupClaim holds none of its
// grants: they come in this answer, read as sign-in reads them or, for the token of an API key or an OAuth grant, as
// its exchange does (grantsOf takes the key or grant, "" for a sign-in). A token with no mark gets none, and the
// investigator's never reaches here, so the answer to those is what it always was.
func versionAnswer(ctx context.Context, claims map[string]any, userID string, version int, signedOut []int64, grantsOf func(ctx context.Context, userID, akid string) (auth.TokenGrants, error)) (map[string]any, error) {
	answer := map[string]any{"tv": version, "signed_out": signedOut}
	if auth.GrantsByLookup(claims) {
		akid, _ := claims["akid"].(string)
		grants, err := grantsOf(ctx, userID, akid)
		if err != nil {
			return nil, err
		}
		answer["grants"] = grants
	}
	return answer, nil
}

// dns1123Label is a namespace name (RFC 1123 label).
var dns1123Label = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)

// investigatorTokenRequest is the body of POST /auth/internal/investigator-token.
type investigatorTokenRequest struct {
	ClusterID string `json:"cluster_id"`
	Namespace string `json:"namespace"`
}

// InvestigatorToken handles POST /auth/internal/investigator-token (behind the
// internal token; the gateway never routes /api/v1/auth/internal/): the alert
// investigator's short token for one cluster — read-only AI tools only, the
// namespace of the alert when it has one. 404 while
// features.alertInvestigation is off, 404 for a cluster Kubeast does not
// know. ai-service asks for one per investigation; the investigation itself
// is audited there (ai.investigation.run).
func (h *AuthHandler) InvestigatorToken(w http.ResponseWriter, r *http.Request) {
	if !h.cfg.AlertInvestigationEnabled {
		response.Error(w, http.StatusNotFound, "alert investigation is off (features.alertInvestigation.enabled)")
		return
	}
	var req investigatorTokenRequest
	if err := jsonbody.Decode(http.MaxBytesReader(w, r.Body, 4096), &req); err != nil {
		if limits.TooLarge(err) {
			response.Error(w, http.StatusRequestEntityTooLarge, limits.TooLargeDetail(4096))
			return
		}
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	req.ClusterID = strings.TrimSpace(req.ClusterID)
	req.Namespace = strings.TrimSpace(req.Namespace)
	if req.ClusterID == "" || req.ClusterID == "*" {
		response.Error(w, http.StatusBadRequest, "cluster_id is required")
		return
	}
	if req.Namespace != "" && !dns1123Label.MatchString(req.Namespace) {
		response.Error(w, http.StatusBadRequest, "namespace is not a valid name")
		return
	}
	ids, err := h.clusterIDs(r.Context())
	if err != nil {
		response.Error(w, http.StatusServiceUnavailable, "cluster registry unavailable")
		return
	}
	if !slices.Contains(ids, req.ClusterID) {
		response.Error(w, http.StatusNotFound, "unknown cluster")
		return
	}
	minutes := h.cfg.InvestigatorTokenMinutes
	if minutes <= 0 {
		minutes = 10
	}
	ttl := time.Duration(minutes) * time.Minute
	perms := repository.InvestigatorPermissionsWith(h.cfg.AlertInvestigationNetworkPolicy)
	token, err := h.jwtMgr.CreateInvestigatorToken(req.ClusterID, req.Namespace, perms, ttl)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, "token signing failed")
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"access_token": token, "expires_in": int(ttl.Seconds())})
}

// clusterIDs lists the registered clusters (a test replaces it).
func (h *AuthHandler) clusterIDs(ctx context.Context) ([]string, error) {
	if h.listClusterIDs != nil {
		return h.listClusterIDs(ctx)
	}
	return h.repo.ListClusterIDs(ctx)
}
