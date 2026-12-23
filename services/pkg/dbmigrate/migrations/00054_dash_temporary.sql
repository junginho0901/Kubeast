-- +goose Up
-- The dashboards module's temporary dashboards (docs/dashboards.md, "Temporary dashboards"): expires_at is the time a
-- dashboard made as temporary ends, and is NULL for every other one, which this migration leaves as it is. Every read
-- leaves out a dashboard whose expires_at has passed, as it leaves out one that is deleted, and dashboards-service's
-- own sweep marks such a dashboard deleted (deleted_at), one service at a time. The index serves that sweep: it holds
-- the temporary dashboards that are not deleted, by their end.
-- +goose StatementBegin
ALTER TABLE dash_dashboards ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS dash_dashboards_expires ON dash_dashboards (expires_at, id) WHERE expires_at IS NOT NULL AND deleted_at IS NULL;
-- +goose StatementEnd

-- +goose Down
DROP INDEX IF EXISTS dash_dashboards_expires;
ALTER TABLE dash_dashboards DROP COLUMN IF EXISTS expires_at;
