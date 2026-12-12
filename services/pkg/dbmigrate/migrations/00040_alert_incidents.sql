-- +goose Up
-- Incidents (ai-service, features.alertInvestigation): alerts of one cluster
-- grouped as one problem. An alert_inbox row joins an incident through
-- incident_id; incident_state says how it joined: '' (none), 'auto' (same
-- Alertmanager group_key as an open incident), 'suggested' (close in time and
-- place, waiting for a person), 'accepted' (a person confirmed it). The values
-- are not constrained, so a later rule can add one without a migration.
-- Deleting an incident leaves its alerts, ungrouped.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS alert_incidents (
    id          VARCHAR PRIMARY KEY,
    cluster     VARCHAR NOT NULL,
    title       VARCHAR NOT NULL DEFAULT '',
    state       VARCHAR NOT NULL DEFAULT 'open',
    created_by  VARCHAR NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMP
);
-- +goose StatementEnd
CREATE INDEX IF NOT EXISTS idx_alert_incidents_cluster_state ON alert_incidents(cluster, state, updated_at DESC);

ALTER TABLE alert_inbox ADD COLUMN IF NOT EXISTS incident_id VARCHAR REFERENCES alert_incidents(id) ON DELETE SET NULL;
ALTER TABLE alert_inbox ADD COLUMN IF NOT EXISTS incident_state VARCHAR NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_alert_inbox_incident ON alert_inbox(incident_id);

-- +goose Down
DROP INDEX IF EXISTS idx_alert_inbox_incident;
ALTER TABLE alert_inbox DROP COLUMN IF EXISTS incident_state;
ALTER TABLE alert_inbox DROP COLUMN IF EXISTS incident_id;
DROP TABLE IF EXISTS alert_incidents;
