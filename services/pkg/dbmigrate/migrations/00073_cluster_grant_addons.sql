-- +goose Up
-- The names of the permission sets added on top of a cluster grant's role, NULL for none. They leave with the row.
ALTER TABLE user_cluster_roles ADD COLUMN IF NOT EXISTS addons TEXT[];

-- +goose Down
-- The tokens of whoever had a set added carry its keys: end them.
UPDATE auth_users SET token_version = token_version + 1, updated_at = NOW()
 WHERE id IN (SELECT user_id FROM user_cluster_roles WHERE addons IS NOT NULL);
ALTER TABLE user_cluster_roles DROP COLUMN IF EXISTS addons;
