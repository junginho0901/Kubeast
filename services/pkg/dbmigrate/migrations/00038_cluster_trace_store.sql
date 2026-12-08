-- +goose Up
-- A cluster's own trace store (Tempo, Jaeger or VictoriaTraces). NULL = the
-- install-wide store, as before. The kind is the prefix of trace_store_url or
-- trace_store_service ("tempo+", "jaeger+", "victoriatraces+").
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS trace_store_url VARCHAR;
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS trace_store_service VARCHAR;
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS trace_store_auth_secret_name VARCHAR;
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS trace_store_tenant VARCHAR;
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS trace_store_cluster_value VARCHAR;

-- +goose Down
ALTER TABLE clusters DROP COLUMN IF EXISTS trace_store_cluster_value;
ALTER TABLE clusters DROP COLUMN IF EXISTS trace_store_tenant;
ALTER TABLE clusters DROP COLUMN IF EXISTS trace_store_auth_secret_name;
ALTER TABLE clusters DROP COLUMN IF EXISTS trace_store_service;
ALTER TABLE clusters DROP COLUMN IF EXISTS trace_store_url;
