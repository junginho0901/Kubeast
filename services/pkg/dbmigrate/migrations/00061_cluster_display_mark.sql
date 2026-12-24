-- +goose Up
-- The colour and the label a cluster is shown with ({"color": "red|amber|green|gray", "label": "1 to 16 characters"}),
-- so a person tells one cluster from another at a glance. NULL = none; the service checks the shape before it writes.
-- +goose StatementBegin
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS display_mark JSONB;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE clusters ADD CONSTRAINT clusters_display_mark_object CHECK (display_mark IS NULL OR jsonb_typeof(display_mark) = 'object');
-- +goose StatementEnd

-- +goose Down
ALTER TABLE clusters DROP CONSTRAINT IF EXISTS clusters_display_mark_object;
ALTER TABLE clusters DROP COLUMN IF EXISTS display_mark;
