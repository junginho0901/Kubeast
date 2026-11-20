-- +goose Up
-- A cluster's log store as a Loki Service in the cluster
-- ("namespace/[https:]service:port[/path]"), read through the cluster's API
-- server as the person searching. NULL = its log_search_url, else the
-- deployment-wide store (features.logSearch).
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS log_search_service VARCHAR;

-- +goose Down
ALTER TABLE clusters DROP COLUMN IF EXISTS log_search_service;
