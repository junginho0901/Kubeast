-- +goose Up
-- A dashboard imported from Grafana keeps its uid in source.uid; the list finds one by it (a link /d/<uid>), so the
-- lookup reads this index and not every row's source. The index holds uids up to 128 characters (the most a dashboard
-- may keep, model.MaxSourceUID) and no others, so a longer one an earlier version stored cannot stop this migration, and
-- the lookup carries the same condition to use the index. A plain build, as the table is small (as 00033).
-- +goose StatementBegin
CREATE INDEX IF NOT EXISTS dash_dashboards_source_uid ON dash_dashboards ((source->>'uid'))
    WHERE source IS NOT NULL AND deleted_at IS NULL AND length(source->>'uid') <= 128;
-- +goose StatementEnd

-- +goose Down
DROP INDEX IF EXISTS dash_dashboards_source_uid;
