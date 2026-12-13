-- +goose Up
-- Teams from the sign-in groups (docs/oidc.md, "Teams from groups"): a group the identity provider sends at sign-in
-- becomes a team of type 'oidc_team' (external_id = the group's value), and auth_user_teams holds who is in which of them.
-- auth-service writes both at an OIDC sign-in. A team made by hand stays type 'team' and
-- auth_users.team stays the one team an admin names, which the sync never reads or writes.
-- +goose StatementBegin
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS external_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS organizations_oidc_team_external ON organizations (external_id) WHERE type = 'oidc_team';
CREATE TABLE IF NOT EXISTS auth_user_teams (
    user_id   VARCHAR   NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
    team_id   INT       NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    source    VARCHAR   NOT NULL DEFAULT 'oidc' CHECK (source IN ('oidc')),
    synced_at TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, team_id)
);
CREATE INDEX IF NOT EXISTS auth_user_teams_team ON auth_user_teams (team_id);
-- +goose StatementEnd

-- +goose Down
-- Drops the membership table and keeps the external_id column, its index and the synced teams' rows: a build before this
-- one never reads them, and a later Up finds each team by its group value again (same id)
-- instead of meeting a row without one that the unique name then refuses to remake.
DROP TABLE IF EXISTS auth_user_teams;
