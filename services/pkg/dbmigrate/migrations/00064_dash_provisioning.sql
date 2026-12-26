-- +goose Up
-- Dashboards kept from files (docs/core-and-modules.md, rule 4: the prefix dash_), written by dashboards-service alone:
-- provision_source names the source of a row made from a file, provision_hash what was last written from it and
-- provision_missing_since when its file was first not found. A row with a source takes no change from a person.
-- A row whose owner is provisioner:<source> gets its source back after a Down and an Up (12 characters before the name);
-- a person's id is a UUID, so no person's row is matched.
-- +goose StatementBegin
ALTER TABLE dash_dashboards
    ADD COLUMN IF NOT EXISTS provision_source        TEXT,
    ADD COLUMN IF NOT EXISTS provision_hash          TEXT,
    ADD COLUMN IF NOT EXISTS provision_missing_since TIMESTAMPTZ;
UPDATE dash_dashboards SET provision_source = substr(owner_user_id, 13) WHERE owner_user_id LIKE 'provisioner:%' AND provision_source IS NULL;
CREATE INDEX IF NOT EXISTS dash_dashboards_provision ON dash_dashboards (provision_source, folder, slug) WHERE provision_source IS NOT NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS dash_dashboards_provision;
ALTER TABLE dash_dashboards
    DROP COLUMN IF EXISTS provision_missing_since,
    DROP COLUMN IF EXISTS provision_hash,
    DROP COLUMN IF EXISTS provision_source;
-- +goose StatementEnd
