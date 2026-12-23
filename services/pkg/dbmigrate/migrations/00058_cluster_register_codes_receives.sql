-- +goose Up
-- How many kubeconfigs a command-line registration code has taken (00057). A failed registration lets the same code take
-- another, and auth-service stops at three, so a code that leaked is not a way to try without end. A row made before this
-- migration starts at 0.
-- +goose StatementBegin
ALTER TABLE cluster_register_codes ADD COLUMN IF NOT EXISTS receives INTEGER NOT NULL DEFAULT 0;
-- +goose StatementEnd

-- +goose Down
ALTER TABLE cluster_register_codes DROP COLUMN IF EXISTS receives;
