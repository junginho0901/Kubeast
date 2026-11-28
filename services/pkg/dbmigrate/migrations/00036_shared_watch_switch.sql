-- +goose Up
-- shared_watch_switch: what a global admin turned off of k8s-service's shared
-- live lists while the servers run (PUT /api/v1/sharedwatch/off), as one row.
-- off is a JSON object {all, groups, kinds, clusters} that only narrows what
-- the chart turns on (features.sharedWatch); no row is nothing turned off.
-- Every k8s-service of the API role reads (version, off) every few seconds
-- (internal/sharedwatch), and at once on a Redis notice; version comes from a
-- sequence, so a value written once never shows again.
-- +goose StatementBegin
CREATE SEQUENCE IF NOT EXISTS shared_watch_switch_version_seq;
CREATE TABLE IF NOT EXISTS shared_watch_switch (
    id         SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    version    BIGINT NOT NULL,
    off        JSONB NOT NULL,
    reason     TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS shared_watch_switch;
DROP SEQUENCE IF EXISTS shared_watch_switch_version_seq;
