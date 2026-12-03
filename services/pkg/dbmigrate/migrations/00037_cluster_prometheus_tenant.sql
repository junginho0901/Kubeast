-- +goose Up
-- The tenant k8s-service sends as X-Scope-OrgID to a cluster's own Prometheus
-- URL (prometheus_url), for a Grafana Mimir with multi-tenancy on. NULL = no
-- header, as before.
ALTER TABLE clusters ADD COLUMN IF NOT EXISTS prometheus_tenant VARCHAR;

-- +goose Down
ALTER TABLE clusters DROP COLUMN IF EXISTS prometheus_tenant;
