-- +goose Up
-- What the alerted workload's author declared about its service (owner, tier, lifecycle, runbook) as ai-service read it
-- when the investigation started (serviceKnowledge.enabled, investigation/service_context.py). NULL = nothing was read.
ALTER TABLE alert_investigations ADD COLUMN IF NOT EXISTS service_context JSONB;

-- +goose Down
ALTER TABLE alert_investigations DROP COLUMN IF EXISTS service_context;
