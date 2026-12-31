-- +goose Up
-- A library panel and a library variable take the edit_access of a dashboard (00072): 'inherit', whoever writes
-- dashboards of its cluster changes a shared one, or 'owner', only its owner and the cluster's dashboard administrators.
ALTER TABLE dash_library_panels ADD COLUMN IF NOT EXISTS edit_access TEXT NOT NULL DEFAULT 'inherit'
    CHECK (edit_access IN ('inherit', 'owner'));
ALTER TABLE dash_library_variables ADD COLUMN IF NOT EXISTS edit_access TEXT NOT NULL DEFAULT 'inherit'
    CHECK (edit_access IN ('inherit', 'owner'));

-- +goose Down
ALTER TABLE dash_library_panels DROP COLUMN edit_access;
ALTER TABLE dash_library_variables DROP COLUMN edit_access;
