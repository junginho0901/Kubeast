-- +goose Up
-- A password someone else set, which its person replaces at the next sign-in: when it was set, and the SHA-256 of the
-- password_hash it was set as. The account is on a temporary password only while that hash still stands, so a password
-- the release before writes (it does not know these columns) ends it. Accounts already there have neither.
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS temp_password_set_at TIMESTAMP;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS temp_password_of TEXT;

-- +goose Down
ALTER TABLE auth_users DROP COLUMN IF EXISTS temp_password_of;
ALTER TABLE auth_users DROP COLUMN IF EXISTS temp_password_set_at;
