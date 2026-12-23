-- +goose Up
-- The dashboards module's tables (docs/core-and-modules.md, rule 4: the prefix
-- dash_), written by dashboards-service alone.
-- dash_dashboards: one row per dashboard. The document's metadata are columns
-- (slug = metadata.name, unique among its owner's dashboards of a folder not
-- deleted: a name taken says nothing of another person's dashboards) and
-- its spec and the source it was imported from are JSONB. version counts its
-- saves. A delete only sets deleted_at; every read leaves such a row out.
-- search_title (the title in lower case) and metrics (the metric names its
-- queries read) are what the list searches, so a list reads no spec or source.
-- dash_versions: one row per save of a dashboard, the whole document as it was
-- saved (metadata without id and version, spec, source), so a restore brings
-- back its title and scope too. scope_cluster is that document's scope cluster,
-- which the versions list reads to leave out the versions of a cluster the
-- reader does not read, so the list reads no document. dashboards-service keeps
-- a dashboard's newest modules.dashboards.versions.keep and drops the others
-- older than modules.dashboards.versions.maxAgeDays, in the transaction of each
-- save.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_dashboards (
    id               UUID PRIMARY KEY,
    slug             TEXT NOT NULL,
    title            TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    tags             TEXT[] NOT NULL DEFAULT '{}',
    folder           TEXT NOT NULL DEFAULT '',
    scope_cluster    TEXT NOT NULL,
    scope_namespaces TEXT[] NOT NULL DEFAULT '{}',
    owner_user_id    TEXT NOT NULL,
    visibility       TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
    api_version      TEXT NOT NULL,
    spec             JSONB NOT NULL,
    source           JSONB,
    version          INTEGER NOT NULL DEFAULT 1,
    search_title     TEXT NOT NULL DEFAULT '',
    metrics          TEXT[] NOT NULL DEFAULT '{}',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at       TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS dash_dashboards_owner_folder_slug ON dash_dashboards (owner_user_id, folder, slug) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS dash_dashboards_list ON dash_dashboards (updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS dash_versions (
    dashboard_id   UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    version        INTEGER NOT NULL,
    document       JSONB NOT NULL,
    scope_cluster  TEXT NOT NULL,
    author_user_id TEXT NOT NULL,
    message        TEXT NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (dashboard_id, version)
);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_versions;
DROP TABLE IF EXISTS dash_dashboards;
