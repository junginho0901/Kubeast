-- +goose Up
-- Folder permission lists (docs/dashboards.md, "Folder permissions"). A list holds where its path matches a dashboard's
-- folder text (compared in the service, not here); only folders with a list have a row. principal is auth_users.id or
-- organizations.id as text ('' for everyone), with no foreign key, as dash_dashboard_grants. A shared dashboard under a
-- list that has no "Everyone: Edit" line is stored with visibility 'folder': a release that knows no lists shows it to
-- its owner alone. Written by dashboards-service alone.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_folders (
    id         UUID PRIMARY KEY,
    path       TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS dash_folder_grants (
    folder_id  UUID NOT NULL REFERENCES dash_folders (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('everyone', 'team', 'user')),
    principal  TEXT NOT NULL,
    level      TEXT NOT NULL CHECK (level IN ('view', 'edit', 'manage')),
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (folder_id, kind, principal),
    CHECK ((kind = 'everyone') = (principal = '')),
    CHECK (kind <> 'everyone' OR level <> 'manage')
);
ALTER TABLE dash_dashboards DROP CONSTRAINT IF EXISTS dash_dashboards_visibility_check;
ALTER TABLE dash_dashboards ADD CONSTRAINT dash_dashboards_visibility_check CHECK (visibility IN ('private', 'shared', 'team', 'folder'));
-- +goose StatementEnd

-- +goose Down
UPDATE dash_dashboards SET visibility = 'private' WHERE visibility = 'folder';
ALTER TABLE dash_dashboards DROP CONSTRAINT IF EXISTS dash_dashboards_visibility_check;
ALTER TABLE dash_dashboards ADD CONSTRAINT dash_dashboards_visibility_check CHECK (visibility IN ('private', 'shared', 'team'));
DROP TABLE IF EXISTS dash_folder_grants;
DROP TABLE IF EXISTS dash_folders;
