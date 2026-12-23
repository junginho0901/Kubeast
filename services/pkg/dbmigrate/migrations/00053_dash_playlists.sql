-- +goose Up
-- The dashboards module's playlists (docs/core-and-modules.md, rule 4: the prefix dash_), written by dashboards-service
-- alone: an ordered list of dashboards that a screen plays one after the other, each for interval_seconds.
-- dash_playlists: one row per playlist. scope_cluster is the cluster (or "*") whose dashboard permissions say who reads
-- and who changes it, as a library panel's does; a private playlist is its owner's alone. interval_seconds is how long a
-- dashboard stays on the screen: at least 30, so a playlist never turns into a tight refresh loop, and at most a day.
-- A save adds 1 to version, and a save asked at another version than the row's is refused. A delete removes the row.
-- dash_playlist_items: the dashboards of a playlist in their order (position from 0, at most 50 of them). The list of a
-- playlist names dashboards and nothing of them: a dashboard the reader may not read is left out of what they see.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_playlists (
    id               UUID PRIMARY KEY,
    name             TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    scope_cluster    TEXT NOT NULL,
    owner_user_id    TEXT NOT NULL,
    visibility       TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
    interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK (interval_seconds BETWEEN 30 AND 86400),
    version          INTEGER NOT NULL DEFAULT 1,
    search_name      TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dash_playlists_owner_name ON dash_playlists (owner_user_id, name);
CREATE INDEX IF NOT EXISTS dash_playlists_list ON dash_playlists (updated_at DESC, id);
CREATE TABLE IF NOT EXISTS dash_playlist_items (
    playlist_id  UUID NOT NULL REFERENCES dash_playlists (id) ON DELETE CASCADE,
    position     INTEGER NOT NULL CHECK (position BETWEEN 0 AND 49),
    dashboard_id UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    PRIMARY KEY (playlist_id, position)
);
CREATE INDEX IF NOT EXISTS dash_playlist_items_dashboard ON dash_playlist_items (dashboard_id);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_playlist_items;
DROP TABLE IF EXISTS dash_playlists;
