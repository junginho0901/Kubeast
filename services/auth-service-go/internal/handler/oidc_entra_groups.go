package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
)

// entraGraphMaxBytes bounds the answer read: Graph gives a person's groups as object IDs in one answer, with no pages.
const entraGraphMaxBytes = 4 << 20

// entraGraphClient sends the sign-in's access token to Microsoft Graph and follows no redirect, so the token goes to
// that address only.
var entraGraphClient = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// entraGraphGroups reads the groups of the person an access token is for from Microsoft Graph
// (POST <graphUrl>/v1.0/me/getMemberGroups), as Argo CD's group overage resolution does.
func (h *AuthHandler) entraGraphGroups(ctx context.Context, accessToken string) ([]string, error) {
	eg := h.cfg.OIDC.EntraGroups
	if accessToken == "" {
		return nil, errors.New("the token response holds no access token")
	}
	body, err := json.Marshal(map[string]bool{"securityEnabledOnly": eg.SecurityGroupsOnly})
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, groupLookupTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(strings.TrimSpace(eg.GraphURL), "/")+"/v1.0/me/getMemberGroups", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := entraGraphClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		return nil, fmt.Errorf("getMemberGroups: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var out struct {
		Value []string `json:"value"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, entraGraphMaxBytes)).Decode(&out); err != nil {
		return nil, fmt.Errorf("getMemberGroups answer: %w", err)
	}
	return out.Value, nil
}

// addEntraGraphGroups puts the mapped groups Microsoft Graph gives in place of the groups the ID token left out, and
// says how the read went for the login's audit row; the claims stay as they were when it fails.
func (h *AuthHandler) addEntraGraphGroups(ctx context.Context, claims *oidcClaims, accessToken string) string {
	groups, err := h.entraGraphGroups(ctx, accessToken)
	if err != nil {
		slog.Warn("microsoft graph group read failed; the sign-in is refused", "email", claims.Email, "error", err)
		return "failed: " + truncate(err.Error(), 200)
	}
	claims.Groups, claims.TeamGroups = nil, nil
	for _, g := range groups {
		if h.mappedGroup(g) {
			claims.Groups = append(claims.Groups, g)
		} else if _, ok := teamNameOf(h.cfg.OIDC, g); ok {
			claims.TeamGroups = append(claims.TeamGroups, g)
		}
	}
	claims.HasGroups, claims.GroupsElsewhere = true, false
	return fmt.Sprintf("microsoft graph ok: %d read, %d mapped", len(groups), len(claims.Groups))
}
