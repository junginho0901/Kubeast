-- +goose Up
-- One dashboard given to a person or a team (docs/dashboards.md, "Giving a dashboard to a person or a team"). principal is
-- auth_users.id or organizations.id as text, with no foreign key: the id of a deleted one is never used again, so a row
-- left of it reaches no one. origin says what made the row ('share' the only one this release writes). A row past
-- expires_at gives nothing and is kept. Rows go with their dashboard. Written by dashboards-service alone.
CREATE TABLE IF NOT EXISTS dash_dashboard_grants (
    dashboard_id UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('team', 'user')),
    principal    TEXT NOT NULL,
    origin       TEXT NOT NULL CHECK (origin IN ('share', 'transfer', 'admin')),
    level        TEXT NOT NULL CHECK (level IN ('view', 'edit')),
    expires_at   TIMESTAMPTZ,
    created_by   TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (dashboard_id, kind, principal, origin)
);
CREATE INDEX IF NOT EXISTS dash_dashboard_grants_principal ON dash_dashboard_grants (kind, principal, dashboard_id);

-- +goose Down
DROP TABLE IF EXISTS dash_dashboard_grants;
