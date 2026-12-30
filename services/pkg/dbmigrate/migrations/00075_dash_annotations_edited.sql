-- +goose Up
-- Who changed a hand-written note last and when (both empty for a note nobody changed).
ALTER TABLE dash_annotations ADD COLUMN IF NOT EXISTS updated_by TEXT;
ALTER TABLE dash_annotations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE dash_annotations DROP COLUMN updated_at;
ALTER TABLE dash_annotations DROP COLUMN updated_by;
