-- +goose Up
-- A playlist takes the edit_access of a dashboard (00072): 'inherit', whoever writes dashboards of its cluster changes
-- a shared one, or 'owner', only its owner and the cluster's dashboard administrators.
ALTER TABLE dash_playlists ADD COLUMN IF NOT EXISTS edit_access TEXT NOT NULL DEFAULT 'inherit'
    CHECK (edit_access IN ('inherit', 'owner'));

-- +goose Down
ALTER TABLE dash_playlists DROP COLUMN edit_access;
