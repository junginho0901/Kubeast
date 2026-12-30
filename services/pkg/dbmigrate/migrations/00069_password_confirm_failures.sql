-- +goose Up
-- Passwords a signed-in person was asked to confirm and got wrong (auth-service change-password). A row per sign-in,
-- by the auth_time its tokens carry, and one per account at auth_time 0, which counts from first_at. A row is counted
-- before the password is compared and deleted when it was right. The release before does not know the table.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS password_confirm_failures (
    user_id   VARCHAR     NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    auth_time BIGINT      NOT NULL,
    failures  INTEGER     NOT NULL,
    first_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, auth_time)
);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS password_confirm_failures;
