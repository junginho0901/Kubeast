-- +goose Up
-- The dashboards module's personal marks (docs/core-and-modules.md, rule 4: the prefix dash_), written by
-- dashboards-service alone: the dashboards a person starred, and the ones they opened last. Each row is the person's own
-- (user_id is the signed-in user, never one a request names) and no read answers another person's rows.
-- dash_stars: one row per starred dashboard; dashboards-service keeps at most 1000 a person, counted in the transaction
-- of the add. dash_recent_views: one row per dashboard a person opened, the time of the last open; dashboards-service keeps
-- the newest 20 a person and writes a row again at most once a minute. A mark goes with its dashboard (ON DELETE CASCADE);
-- the delete of a dashboard only sets deleted_at, and every read leaves out the dashboards that are deleted.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_stars (
    user_id      TEXT NOT NULL,
    dashboard_id UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, dashboard_id)
);
CREATE TABLE IF NOT EXISTS dash_recent_views (
    user_id      TEXT NOT NULL,
    dashboard_id UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    viewed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, dashboard_id)
);
CREATE INDEX IF NOT EXISTS dash_recent_views_user_time ON dash_recent_views (user_id, viewed_at DESC);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_recent_views;
DROP TABLE IF EXISTS dash_stars;
