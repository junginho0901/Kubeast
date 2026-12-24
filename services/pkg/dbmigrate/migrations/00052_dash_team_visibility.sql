-- +goose Up
-- Team sharing of a dashboard (docs/dashboards.md, "Team sharing"): a third visibility, "team", that shows the dashboard to
-- its owner and to the people of the teams it names. A team is a team of auth-service's Teams (organizations of type
-- 'team', or of type 'oidc_team' when they are made from login groups; a person's team is auth_users.team and, with that
-- sync on, auth_user_teams), kept here by the team's id (organizations.id, no foreign key: the id of a deleted team is
-- never used again, so a share of it reaches no one). dash_dashboard_teams holds the teams a dashboard
-- is shared with, written by dashboards-service alone; a row means something only while the dashboard's visibility is
-- 'team' (a dashboard that is not, or a team row left from an earlier share, is read as no team), and a dashboard of
-- visibility 'team' with no row is the owner's alone. Rows go with their dashboard (ON DELETE CASCADE).
-- +goose StatementBegin
ALTER TABLE dash_dashboards DROP CONSTRAINT IF EXISTS dash_dashboards_visibility_check;
ALTER TABLE dash_dashboards ADD CONSTRAINT dash_dashboards_visibility_check CHECK (visibility IN ('private', 'shared', 'team'));
CREATE TABLE IF NOT EXISTS dash_dashboard_teams (
    dashboard_id UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    team_id      INT  NOT NULL,
    PRIMARY KEY (dashboard_id, team_id)
);
CREATE INDEX IF NOT EXISTS dash_dashboard_teams_team ON dash_dashboard_teams (team_id, dashboard_id);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_dashboard_teams;
UPDATE dash_dashboards SET visibility = 'private' WHERE visibility = 'team';
ALTER TABLE dash_dashboards DROP CONSTRAINT IF EXISTS dash_dashboards_visibility_check;
ALTER TABLE dash_dashboards ADD CONSTRAINT dash_dashboards_visibility_check CHECK (visibility IN ('private', 'shared'));
