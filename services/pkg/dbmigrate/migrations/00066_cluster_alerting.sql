-- +goose Up
-- Where Kubeast writes a cluster's alert rules and receivers (alerting.mode b). No row = the defaults.
-- +goose StatementBegin
CREATE SEQUENCE IF NOT EXISTS cluster_alerting_version_seq;
CREATE TABLE IF NOT EXISTS cluster_alerting (
    cluster_id        VARCHAR   PRIMARY KEY REFERENCES clusters(id) ON DELETE CASCADE,
    write_target      VARCHAR   NOT NULL DEFAULT 'export',
    rule_namespace    VARCHAR,
    rule_label_key    VARCHAR,
    rule_label_value  VARCHAR,
    am_target         VARCHAR   NOT NULL DEFAULT 'none',
    am_namespace      VARCHAR,
    ruler_store       VARCHAR,
    has_write_auth    BOOLEAN   NOT NULL DEFAULT FALSE,
    git_repo          VARCHAR,
    git_base          VARCHAR,
    git_path          VARCHAR,
    version           BIGINT    NOT NULL DEFAULT nextval('cluster_alerting_version_seq'),
    created_at        TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMP NOT NULL DEFAULT NOW(),
    CONSTRAINT cluster_alerting_write_target CHECK (write_target IN ('direct', 'pr', 'export')),
    CONSTRAINT cluster_alerting_am_target CHECK (am_target IN ('none', 'alertmanagerconfig', 'mimir')),
    CONSTRAINT cluster_alerting_rule_label CHECK ((rule_label_key IS NULL) = (rule_label_value IS NULL)),
    CONSTRAINT cluster_alerting_pr_git CHECK (write_target <> 'pr' OR (git_repo IS NOT NULL AND git_base IS NOT NULL)),
    CONSTRAINT cluster_alerting_git_path CHECK (git_path IS NULL OR (git_path NOT LIKE '/%' AND git_path !~ '(^|/)\.\.(/|$)'))
);
-- Two clusters never write their rules to one place of a repository.
CREATE UNIQUE INDEX IF NOT EXISTS cluster_alerting_pr_place ON cluster_alerting (git_repo, git_base, COALESCE(git_path, '')) WHERE write_target = 'pr';
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS cluster_alerting;
DROP SEQUENCE IF EXISTS cluster_alerting_version_seq;
