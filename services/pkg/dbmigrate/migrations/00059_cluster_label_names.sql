-- +goose Up
-- The label and attribute names a cluster's reads use in place of the install's (logs, traces, profiles, metrics). NULL
-- = the install's names everywhere.
-- +goose StatementBegin
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS label_names JSONB;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE clusters ADD CONSTRAINT clusters_label_names_object CHECK (label_names IS NULL OR jsonb_typeof(label_names) = 'object');
-- +goose StatementEnd

-- +goose Down
ALTER TABLE clusters DROP CONSTRAINT IF EXISTS clusters_label_names_object;
ALTER TABLE clusters DROP COLUMN IF EXISTS label_names;
