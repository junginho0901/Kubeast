package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/oauth"
)

// OAuthStore is the PostgreSQL state of the MCP OAuth server (00042_oauth.sql).
// Codes and refresh tokens are stored as SHA-256 hashes only.
type OAuthStore struct{ r *Repository }

// OAuth returns the store of the OAuth server.
func (r *Repository) OAuth() *OAuthStore { return &OAuthStore{r: r} }

var _ oauth.Store = (*OAuthStore)(nil)

// OAuthGrantTokenPrefix starts the "akid" claim of an access token made for an OAuth grant (then the grant's id); the
// session check reads the grant where it reads an API key for any other value.
const OAuthGrantTokenPrefix = "oauth:"

func (s *OAuthStore) CountUnusedClients(ctx context.Context, since time.Time) (int, error) {
	var n int
	err := s.r.pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM oauth_clients c WHERE c.created_at >= $1
		 AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.client_id)`, since.UTC()).Scan(&n)
	return n, err
}

// DeleteClient removes a client; its grants, codes and refresh tokens go with it (ON DELETE CASCADE).
func (s *OAuthStore) DeleteClient(ctx context.Context, id string) error {
	tag, err := s.r.pool.Exec(ctx, `DELETE FROM oauth_clients WHERE client_id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return oauth.ErrNotFound
	}
	return nil
}

// DeleteStale deletes what nobody can use any more, at most batch rows a statement (see oauth.Store).
func (s *OAuthStore) DeleteStale(ctx context.Context, unusedBefore, endedBefore time.Time, batch int) (int64, error) {
	var total int64
	for _, q := range []struct {
		sql  string
		when time.Time
	}{
		{`DELETE FROM oauth_clients WHERE client_id IN (
			SELECT c.client_id FROM oauth_clients c WHERE c.created_at < $1
			AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.client_id) LIMIT $2)`, unusedBefore},
		{`DELETE FROM oauth_grants WHERE id IN (
			SELECT id FROM oauth_grants WHERE revoked_at < $1 OR expires_at < $1 LIMIT $2)`, endedBefore},
		{`DELETE FROM oauth_codes WHERE code_hash IN (SELECT code_hash FROM oauth_codes WHERE expires_at < $1 LIMIT $2)`, endedBefore},
	} {
		tag, err := s.r.pool.Exec(ctx, q.sql, q.when.UTC(), batch)
		if err != nil {
			return total, err
		}
		total += tag.RowsAffected()
	}
	return total, nil
}

func (s *OAuthStore) CreateClient(ctx context.Context, c oauth.Client) error {
	_, err := s.r.pool.Exec(ctx, `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES ($1, $2, $3, $4)`,
		c.ID, c.Name, c.RedirectURIs, c.CreatedAt)
	return err
}

func (s *OAuthStore) GetClient(ctx context.Context, id string) (*oauth.Client, error) {
	var c oauth.Client
	err := s.r.pool.QueryRow(ctx, `SELECT client_id, client_name, redirect_uris, created_at FROM oauth_clients WHERE client_id = $1`, id).
		Scan(&c.ID, &c.Name, &c.RedirectURIs, &c.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, oauth.ErrNotFound
	}
	return &c, err
}

func (s *OAuthStore) CreateGrantWithCode(ctx context.Context, g oauth.Grant, codeHash, challenge, redirectURI string, codeExpires time.Time) error {
	tx, err := s.r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `INSERT INTO oauth_grants (id, client_id, user_id, resource, cluster_ids, role_ceiling, expires_at, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, g.ID, g.ClientID, g.UserID, g.Resource, g.ClusterIDs, g.RoleCeiling, g.ExpiresAt, g.CreatedAt); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO oauth_codes (code_hash, grant_id, code_challenge, redirect_uri, expires_at) VALUES ($1, $2, $3, $4, $5)`,
		codeHash, g.ID, challenge, redirectURI, codeExpires); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

const oauthGrantColumns = `g.id, g.client_id, COALESCE(c.client_name, ''), g.user_id, g.resource, g.cluster_ids, g.role_ceiling, g.expires_at, g.created_at, g.last_used_at, g.revoked_at`

func scanOAuthGrant(row pgx.Row) (*oauth.Grant, error) {
	var g oauth.Grant
	if err := row.Scan(&g.ID, &g.ClientID, &g.ClientName, &g.UserID, &g.Resource, &g.ClusterIDs, &g.RoleCeiling, &g.ExpiresAt, &g.CreatedAt, &g.LastUsedAt, &g.RevokedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, oauth.ErrNotFound
		}
		return nil, err
	}
	return &g, nil
}

// UseCode marks a code used in one statement: of two requests with the same code, one gets the row.
func (s *OAuthStore) UseCode(ctx context.Context, codeHash string, now time.Time) (*oauth.Code, error) {
	var code oauth.Code
	var grantID string
	err := s.r.pool.QueryRow(ctx,
		`UPDATE oauth_codes SET used_at = $2 WHERE code_hash = $1 AND used_at IS NULL
		 RETURNING grant_id, code_challenge, redirect_uri, expires_at`, codeHash, now.UTC()).
		Scan(&grantID, &code.CodeChallenge, &code.RedirectURI, &code.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		// unknown, or used before
		err = s.r.pool.QueryRow(ctx, `SELECT grant_id, code_challenge, redirect_uri, expires_at FROM oauth_codes WHERE code_hash = $1`, codeHash).
			Scan(&grantID, &code.CodeChallenge, &code.RedirectURI, &code.ExpiresAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, oauth.ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		code.Grant.ID = grantID
		return &code, oauth.ErrCodeReused
	}
	if err != nil {
		return nil, err
	}
	g, err := scanOAuthGrant(s.r.pool.QueryRow(ctx,
		`SELECT `+oauthGrantColumns+` FROM oauth_grants g LEFT JOIN oauth_clients c ON c.client_id = g.client_id WHERE g.id = $1`, grantID))
	if err != nil {
		return nil, err
	}
	code.Grant = *g
	return &code, nil
}

func (s *OAuthStore) StoreRefresh(ctx context.Context, tokenHash, grantID string, expires time.Time) error {
	_, err := s.r.pool.Exec(ctx, `INSERT INTO oauth_refresh_tokens (token_hash, grant_id, expires_at) VALUES ($1, $2, $3)`, tokenHash, grantID, expires.UTC())
	return err
}

func (s *OAuthStore) UseRefresh(ctx context.Context, tokenHash string, now time.Time) (string, time.Time, error) {
	var gid string
	var exp time.Time
	err := s.r.pool.QueryRow(ctx,
		`UPDATE oauth_refresh_tokens SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2
		 RETURNING grant_id, expires_at`, tokenHash, now.UTC()).Scan(&gid, &exp)
	if errors.Is(err, pgx.ErrNoRows) {
		var usedAt *time.Time
		err = s.r.pool.QueryRow(ctx, `SELECT grant_id, expires_at, used_at FROM oauth_refresh_tokens WHERE token_hash = $1`, tokenHash).Scan(&gid, &exp, &usedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", time.Time{}, oauth.ErrNotFound
		}
		if err != nil {
			return "", time.Time{}, err
		}
		if usedAt != nil {
			return gid, exp, oauth.ErrRefreshReused
		}
		return "", time.Time{}, oauth.ErrNotFound // past its expiry
	}
	return gid, exp, err
}

func (s *OAuthStore) GrantOfRefresh(ctx context.Context, tokenHash string) (string, error) {
	var gid string
	err := s.r.pool.QueryRow(ctx, `SELECT grant_id FROM oauth_refresh_tokens WHERE token_hash = $1`, tokenHash).Scan(&gid)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", oauth.ErrNotFound
	}
	return gid, err
}

func (s *OAuthStore) GetGrant(ctx context.Context, id string) (*oauth.Grant, error) {
	return scanOAuthGrant(s.r.pool.QueryRow(ctx,
		`SELECT `+oauthGrantColumns+` FROM oauth_grants g LEFT JOIN oauth_clients c ON c.client_id = g.client_id WHERE g.id = $1`, id))
}

// RevokeGrant sets revoked_at once and returns the grant. A set userID limits it to that person's grant.
func (s *OAuthStore) RevokeGrant(ctx context.Context, id, userID string, now time.Time) (*oauth.Grant, error) {
	g, err := scanOAuthGrant(s.r.pool.QueryRow(ctx,
		`SELECT `+oauthGrantColumns+` FROM oauth_grants g LEFT JOIN oauth_clients c ON c.client_id = g.client_id
		 WHERE g.id = $1 AND ($2 = '' OR g.user_id = $2)`, id, userID))
	if err != nil {
		return nil, err
	}
	if _, err := s.r.pool.Exec(ctx, `UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, $2) WHERE id = $1`, id, now.UTC()); err != nil {
		return nil, err
	}
	return g, nil
}

// ListGrants lists the person's grants a client has redeemed, newest first.
func (s *OAuthStore) ListGrants(ctx context.Context, userID string) ([]oauth.Grant, error) {
	rows, err := s.r.pool.Query(ctx,
		`SELECT `+oauthGrantColumns+` FROM oauth_grants g LEFT JOIN oauth_clients c ON c.client_id = g.client_id
		 WHERE g.user_id = $1 AND EXISTS (SELECT 1 FROM oauth_codes k WHERE k.grant_id = g.id AND k.used_at IS NOT NULL)
		 ORDER BY g.created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []oauth.Grant{}
	for rows.Next() {
		g, err := scanOAuthGrant(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *g)
	}
	return out, rows.Err()
}

func (s *OAuthStore) TouchGrant(ctx context.Context, id string, now time.Time) error {
	_, err := s.r.pool.Exec(ctx, `UPDATE oauth_grants SET last_used_at = $2 WHERE id = $1`, id, now.UTC())
	return err
}

// OAuthGrantState is what a presented OAuth access token is checked against: the grant stands (not revoked, not past
// its expiry) and is the person's.
func (r *Repository) oauthGrantStands(ctx context.Context, grantID, userID string) (bool, error) {
	var exp time.Time
	var revoked *time.Time
	err := r.pool.QueryRow(ctx, `SELECT expires_at, revoked_at FROM oauth_grants WHERE id = $1 AND user_id = $2`, grantID, userID).Scan(&exp, &revoked)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return revoked == nil && exp.After(time.Now()), nil
}
