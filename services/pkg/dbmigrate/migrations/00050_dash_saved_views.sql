-- +goose Up
-- The dashboards module's saved views (docs/core-and-modules.md, rule 4: the prefix dash_), written by
-- dashboards-service alone: a search a person keeps from an Explore screen (its signal, queries and range) to open
-- again, private to them or shared with everyone who may read dashboards on its cluster.
-- dash_saved_views: one row per view. scope_cluster is the cluster the view is for ("*" for every cluster, the same
-- word a dashboard's scope uses); signal is the Explore screen it opens on; state is what that screen needs (a JSON
-- object of at most 16 KiB, which dashboards-service checks on the way in); search_title (the title in lower case) is
-- what the list searches. owner_user_id is the only person who changes or removes it. dashboards-service keeps at most
-- 200 views of an owner, counted in the transaction of the add. A removal deletes the row.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_saved_views (
    id             UUID PRIMARY KEY,
    owner_user_id  TEXT NOT NULL,
    scope_cluster  TEXT NOT NULL,
    signal         TEXT NOT NULL CHECK (signal IN ('metrics', 'logs', 'traces', 'profiles')),
    title          TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
    search_title   TEXT NOT NULL DEFAULT '',
    visibility     TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
    state          JSONB NOT NULL CHECK (jsonb_typeof(state) = 'object'),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dash_saved_views_owner_title ON dash_saved_views (owner_user_id, scope_cluster, signal, search_title);
CREATE INDEX IF NOT EXISTS dash_saved_views_list ON dash_saved_views (updated_at DESC, id);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_saved_views;
