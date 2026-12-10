-- +goose Up
-- The model configs an administrator listed to try, in order, when a config's
-- provider fails (ai-service). A config with no rows has no list and fails as
-- it did before this table. Deleting a config, on the screen or with its
-- ModelConfig resource, takes the rows where it is either side.
-- context_tokens is the size of a model's context window, NULL when not set;
-- the answer's context percentage is drawn only when it is.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS model_fallbacks (
    config_id   INTEGER NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    fallback_id INTEGER NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
    PRIMARY KEY (config_id, position),
    CONSTRAINT model_fallbacks_distinct UNIQUE (config_id, fallback_id),
    CONSTRAINT model_fallbacks_not_itself CHECK (config_id <> fallback_id)
);
-- +goose StatementEnd
ALTER TABLE model_configs ADD COLUMN IF NOT EXISTS context_tokens INTEGER CHECK (context_tokens IS NULL OR context_tokens > 0);

-- +goose Down
ALTER TABLE model_configs DROP COLUMN IF EXISTS context_tokens;
DROP TABLE IF EXISTS model_fallbacks;
