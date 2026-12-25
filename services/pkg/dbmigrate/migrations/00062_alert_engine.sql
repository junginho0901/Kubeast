-- +goose Up
-- The tables of Kubeast's own alert engine (console). k8s-service writes them; no reference into the core's tables.
CREATE TABLE IF NOT EXISTS alert_rules (
    id                VARCHAR PRIMARY KEY,
    cluster_id        VARCHAR NOT NULL,
    kind              VARCHAR NOT NULL DEFAULT 'metric' CHECK (kind IN ('metric','event')),
    name              VARCHAR NOT NULL,
    store_name        VARCHAR NOT NULL DEFAULT '',
    expr              TEXT    NOT NULL DEFAULT '',
    event_match       JSONB   NOT NULL DEFAULT '{}',
    window_s          INTEGER NOT NULL DEFAULT 0,
    threshold         INTEGER NOT NULL DEFAULT 1,
    group_by          JSONB   NOT NULL DEFAULT '[]',
    for_s             INTEGER NOT NULL DEFAULT 0 CHECK (for_s >= 0),
    keep_firing_for_s INTEGER NOT NULL DEFAULT 0 CHECK (keep_firing_for_s >= 0),
    interval_s        INTEGER NOT NULL DEFAULT 60 CHECK (interval_s BETWEEN 60 AND 3600),
    labels            JSONB   NOT NULL DEFAULT '{}',
    annotations       JSONB   NOT NULL DEFAULT '{}',
    severity          VARCHAR NOT NULL DEFAULT '',
    no_data_state     VARCHAR NOT NULL DEFAULT 'ok'    CHECK (no_data_state IN ('ok','nodata','alerting','keep_last')),
    error_state       VARCHAR NOT NULL DEFAULT 'error' CHECK (error_state IN ('ok','error','alerting','keep_last')),
    enabled           BOOLEAN NOT NULL DEFAULT TRUE,
    disabled_reason   VARCHAR NOT NULL DEFAULT '',
    owner_user_id     VARCHAR NOT NULL,
    ns_scope          JSONB   NOT NULL DEFAULT '[]',
    version           INTEGER NOT NULL DEFAULT 1,
    created_by        VARCHAR NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at        TIMESTAMPTZ,
    CONSTRAINT alert_rules_event_shape CHECK (kind <> 'event' OR (expr = '' AND store_name = '' AND window_s BETWEEN 120 AND 3600 AND window_s >= 2 * interval_s AND no_data_state = 'ok'))
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_rules_name ON alert_rules (cluster_id, name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS alert_rules_enabled ON alert_rules (cluster_id) WHERE enabled;

-- A normal series is not stored; a resolved one stays until no firing list of the notify log names it. A pending row may carry fired_at and resolved_at.
CREATE TABLE IF NOT EXISTS alert_instances (
    rule_id     VARCHAR NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
    fingerprint VARCHAR NOT NULL,
    labels      JSONB   NOT NULL,
    annotations JSONB   NOT NULL DEFAULT '{}',
    state       VARCHAR NOT NULL CHECK (state IN ('normal','pending','firing')),
    active_at   TIMESTAMPTZ NOT NULL,
    fired_at    TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    keep_since  TIMESTAMPTZ,
    last_value  DOUBLE PRECISION,
    PRIMARY KEY (rule_id, fingerprint)
);

-- rule_version is the rule's version at the last evaluation.
CREATE TABLE IF NOT EXISTS alert_rule_health (
    rule_id            VARCHAR PRIMARY KEY REFERENCES alert_rules(id) ON DELETE CASCADE,
    health             VARCHAR NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown','ok','nodata','error')),
    consecutive_errors INTEGER NOT NULL DEFAULT 0,
    last_eval_at       TIMESTAMPTZ,
    last_duration_ms   INTEGER NOT NULL DEFAULT 0,
    last_error         TEXT NOT NULL DEFAULT '',
    rule_version       INTEGER NOT NULL DEFAULT 0
);

-- No reference to alert_rules: the history of a deleted rule stays for the retention period.
CREATE TABLE IF NOT EXISTS alert_state_history (
    id          BIGSERIAL PRIMARY KEY,
    rule_id     VARCHAR NOT NULL,
    cluster_id  VARCHAR NOT NULL,
    fingerprint VARCHAR NOT NULL,
    labels      JSONB NOT NULL,
    from_state  VARCHAR NOT NULL,
    to_state    VARCHAR NOT NULL,
    reason      VARCHAR NOT NULL DEFAULT '',
    value       DOUBLE PRECISION,
    at          TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_state_history_rule ON alert_state_history (rule_id, at DESC);
CREATE INDEX IF NOT EXISTS alert_state_history_cluster ON alert_state_history (cluster_id, at DESC);
CREATE INDEX IF NOT EXISTS alert_state_history_at ON alert_state_history (at);

-- settings holds no secret value and no address.
CREATE TABLE IF NOT EXISTS alert_contact_points (
    id                VARCHAR PRIMARY KEY,
    name              VARCHAR NOT NULL UNIQUE,
    kind              VARCHAR NOT NULL CHECK (kind IN ('json','slack','teams','discord','telegram','pagerduty','email','alertmanager')),
    secret_name       VARCHAR NOT NULL DEFAULT '',
    settings          JSONB NOT NULL DEFAULT '{}',
    all_clusters      BOOLEAN NOT NULL DEFAULT FALSE,
    clusters          JSONB NOT NULL DEFAULT '[]',
    watchdog          BOOLEAN NOT NULL DEFAULT FALSE,
    test_requested_at TIMESTAMPTZ,
    last_error        TEXT NOT NULL DEFAULT '',
    version           INTEGER NOT NULL DEFAULT 1,
    created_by        VARCHAR NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_contact_points_watchdog ON alert_contact_points (watchdog) WHERE watchdog;

-- One routing tree for the install.
CREATE TABLE IF NOT EXISTS alert_policies (
    id         INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    tree       JSONB NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    updated_by VARCHAR NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alert_notify_log (
    contact_point_id VARCHAR NOT NULL REFERENCES alert_contact_points(id) ON DELETE CASCADE,
    group_key        VARCHAR NOT NULL,
    firing           JSONB NOT NULL DEFAULT '[]',
    resolved         JSONB NOT NULL DEFAULT '[]',
    sent_at          TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (contact_point_id, group_key)
);

CREATE TABLE IF NOT EXISTS alert_engine_silences (
    id         VARCHAR PRIMARY KEY,
    cluster_id VARCHAR NOT NULL,
    matchers   JSONB NOT NULL,
    starts_at  TIMESTAMPTZ NOT NULL,
    ends_at    TIMESTAMPTZ NOT NULL,
    comment    VARCHAR NOT NULL CHECK (char_length(comment) BETWEEN 1 AND 500),
    created_by VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alert_engine_silences_live ON alert_engine_silences (cluster_id, ends_at);

-- The engine's status line; epoch fences the writes of an earlier evaluator.
CREATE TABLE IF NOT EXISTS alert_engine_status (
    id           INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    epoch        BIGINT NOT NULL DEFAULT 0,
    holder       VARCHAR NOT NULL DEFAULT '',
    last_pass_at TIMESTAMPTZ,
    rules        INTEGER NOT NULL DEFAULT 0,
    qps          DOUBLE PRECISION NOT NULL DEFAULT 0,
    missed_total BIGINT NOT NULL DEFAULT 0
);

ALTER TABLE alert_inbox ADD COLUMN IF NOT EXISTS source VARCHAR NOT NULL DEFAULT 'webhook';

-- +goose Down
ALTER TABLE alert_inbox DROP COLUMN IF EXISTS source;
DROP TABLE IF EXISTS alert_engine_status;
DROP TABLE IF EXISTS alert_engine_silences;
DROP TABLE IF EXISTS alert_notify_log;
DROP TABLE IF EXISTS alert_policies;
DROP TABLE IF EXISTS alert_contact_points;
DROP TABLE IF EXISTS alert_state_history;
DROP TABLE IF EXISTS alert_rule_health;
DROP TABLE IF EXISTS alert_instances;
DROP TABLE IF EXISTS alert_rules;
