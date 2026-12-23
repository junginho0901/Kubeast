-- +goose Up
-- The one-time codes of the command-line cluster registration (docs/cluster-requirements.md, auth.clusterRegisterCodes).
-- Only the SHA-256 of a code is kept, never the code. state runs waiting -> received (the command-line tool sent the
-- kubeconfig of the cluster, kept in the secret store under secret_name, never in this table) -> registering ->
-- registered, or failed, from which the same code can send a kubeconfig again until it expires. read_proxy_yaml is the
-- text the tool applies after the registration. auth-service deletes the secret of an expired code and the row a day
-- after it expired.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS cluster_register_codes (
    id              VARCHAR PRIMARY KEY,
    code_hash       BYTEA NOT NULL UNIQUE,
    display_name    VARCHAR NOT NULL,
    created_by_id   VARCHAR NOT NULL,
    created_by      VARCHAR NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    state           VARCHAR NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'received', 'registering', 'registered', 'failed')),
    server_host     VARCHAR NOT NULL DEFAULT '',
    secret_name     VARCHAR NOT NULL DEFAULT '',
    cluster_id      VARCHAR NOT NULL DEFAULT '',
    read_proxy_yaml TEXT NOT NULL DEFAULT '',
    failure         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS cluster_register_codes_expires ON cluster_register_codes (expires_at);
-- +goose StatementEnd

-- +goose Down
DROP INDEX IF EXISTS cluster_register_codes_expires;
DROP TABLE IF EXISTS cluster_register_codes;
