-- +goose Up
-- Who besides its owner changes a dashboard: 'inherit', whoever writes dashboards of its cluster, or 'owner', only its
-- owner and the cluster's dashboard administrators (view only for others). A constant default rewrites no row.
ALTER TABLE dash_dashboards ADD COLUMN IF NOT EXISTS edit_access TEXT NOT NULL DEFAULT 'inherit'
    CHECK (edit_access IN ('inherit', 'owner'));

-- +goose Down
ALTER TABLE dash_dashboards DROP COLUMN edit_access;
