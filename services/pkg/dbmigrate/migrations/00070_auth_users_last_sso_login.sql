-- +goose Up
-- When each account last signed in through single sign-on, and through which provider: auth-service reads them to
-- tell which admins can get in while the built-in admin is off. The release before names its columns, so it leaves
-- these alone; its sign-ins do not write them.
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS last_sso_login_at TIMESTAMP;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS last_sso_issuer TEXT;
-- +goose StatementBegin
UPDATE auth_users u SET last_sso_login_at = l.created_at, last_sso_issuer = l.issuer
  FROM (SELECT DISTINCT ON (actor_user_id) actor_user_id, created_at, after->>'issuer' AS issuer
          FROM auth_audit_logs
         WHERE action = 'user.login.success' AND actor_user_id IS NOT NULL AND after->>'method' = 'oidc'
         ORDER BY actor_user_id, created_at DESC) l
 WHERE u.id = l.actor_user_id AND u.last_sso_login_at IS NULL;
-- +goose StatementEnd

-- +goose Down
ALTER TABLE auth_users DROP COLUMN IF EXISTS last_sso_issuer;
ALTER TABLE auth_users DROP COLUMN IF EXISTS last_sso_login_at;
