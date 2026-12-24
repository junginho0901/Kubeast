-- +goose Up
-- The dashboards module's hand-written annotations (docs/core-and-modules.md, rule 4: the prefix dash_), written by
-- dashboards-service alone: a note a person leaves on a dashboard's time axis, that everyone who reads the dashboard
-- sees (Grafana's annotations, kept in the module's own table).
-- dash_annotations: one row per note. panel_key names a panel of the dashboard the note is for and is empty for a note
-- on the whole dashboard; at_time is where the note stands and end_time, when it is not null, the end of a note that
-- spans a range. text is at most 500 characters and tags at most 5, each at most 30; dashboards-service keeps at most
-- 1000 notes a dashboard, counted in the transaction of the add. A note goes with its dashboard (ON DELETE CASCADE), and
-- the module's delete of a dashboard, which only sets deleted_at, removes its notes in its own transaction; every read
-- leaves out the notes of a dashboard that is deleted.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_annotations (
    id             UUID PRIMARY KEY,
    dashboard_id   UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    panel_key      TEXT NOT NULL DEFAULT '',
    at_time        TIMESTAMPTZ NOT NULL,
    end_time       TIMESTAMPTZ,
    text           TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
    tags           TEXT[] NOT NULL DEFAULT '{}',
    author_user_id TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (end_time IS NULL OR end_time >= at_time),
    CHECK (cardinality(tags) <= 5)
);
CREATE INDEX IF NOT EXISTS dash_annotations_dashboard_time ON dash_annotations (dashboard_id, at_time, id);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_annotations;
