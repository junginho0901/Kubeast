-- +goose Up
-- OAuth for MCP clients (auth-service, mcp.oauth.enabled). A client registers
-- (oauth_clients), a signed-in person consents to it (oauth_grants, narrowed
-- to cluster_ids and role_ceiling as an API key is), the client trades a
-- one-use code (oauth_codes) for an access token and a refresh token
-- (oauth_refresh_tokens). Codes and refresh tokens are stored as SHA-256
-- hashes only. A refresh token is used once; presenting a used one revokes the
-- grant. Deleting a client, a person or a grant takes what hangs from it.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id     VARCHAR PRIMARY KEY,
    client_name   VARCHAR NOT NULL DEFAULT '',
    redirect_uris TEXT[] NOT NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS oauth_grants (
    id           VARCHAR PRIMARY KEY,
    client_id    VARCHAR NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id      VARCHAR NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    resource     VARCHAR NOT NULL DEFAULT '',
    cluster_ids  TEXT[],
    role_ceiling VARCHAR NOT NULL DEFAULT 'Read',
    expires_at   TIMESTAMP NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMP,
    revoked_at   TIMESTAMP
);
-- +goose StatementEnd
CREATE INDEX IF NOT EXISTS idx_oauth_grants_user ON oauth_grants(user_id, created_at);
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash      VARCHAR PRIMARY KEY,
    grant_id       VARCHAR NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
    code_challenge VARCHAR NOT NULL,
    redirect_uri   TEXT NOT NULL,
    expires_at     TIMESTAMP NOT NULL,
    used_at        TIMESTAMP
);
-- +goose StatementEnd
CREATE INDEX IF NOT EXISTS idx_oauth_codes_grant ON oauth_codes(grant_id);
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
    token_hash VARCHAR PRIMARY KEY,
    grant_id   VARCHAR NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
    expires_at TIMESTAMP NOT NULL,
    used_at    TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
-- +goose StatementEnd
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_grant ON oauth_refresh_tokens(grant_id);

-- +goose Down
DROP TABLE IF EXISTS oauth_refresh_tokens;
DROP TABLE IF EXISTS oauth_codes;
DROP TABLE IF EXISTS oauth_grants;
DROP TABLE IF EXISTS oauth_clients;
