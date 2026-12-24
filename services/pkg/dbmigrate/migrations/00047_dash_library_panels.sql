-- +goose Up
-- The dashboards module's library panels (docs/core-and-modules.md, rule 4: the prefix dash_), written by
-- dashboards-service alone: a panel several dashboards share, that is kept once and changed for all of them (Grafana's
-- library panels).
-- dash_library_panels: one row per library panel. model is the panel as a dashboard draws it (kind, queries, field
-- settings, overrides, transforms, options, title), without what belongs to a dashboard's own place: its repeat and
-- show rule stay in the dashboard. uid is the id the panel has in a Grafana it came from, or was given (an import of a
-- Grafana dashboard links the references to it). A save adds 1 to version, and a save asked at another version than the
-- row's is refused. A delete only sets deleted_at; every read leaves such a row out.
-- dash_library_panel_uses: the connections, one row per panel of a dashboard that is the library panel's, so the
-- number of dashboards that use a panel, and which, is read without a spec; written in the transaction of the
-- dashboard's save, so it is never behind it. A library panel in use is not deleted.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_library_panels (
    id            UUID PRIMARY KEY,
    uid           TEXT,
    name          TEXT NOT NULL,
    folder        TEXT NOT NULL DEFAULT '',
    scope_cluster TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
    kind          TEXT NOT NULL,
    model         JSONB NOT NULL,
    version       INTEGER NOT NULL DEFAULT 1,
    search_name   TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS dash_library_panels_owner_folder_name ON dash_library_panels (owner_user_id, folder, name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS dash_library_panels_uid ON dash_library_panels (uid) WHERE uid IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS dash_library_panels_list ON dash_library_panels (updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS dash_library_panel_uses (
    dashboard_id     UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    panel_key        TEXT NOT NULL,
    library_panel_id UUID NOT NULL REFERENCES dash_library_panels (id),
    PRIMARY KEY (dashboard_id, panel_key)
);
CREATE INDEX IF NOT EXISTS dash_library_panel_uses_panel ON dash_library_panel_uses (library_panel_id);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_library_panel_uses;
DROP TABLE IF EXISTS dash_library_panels;
