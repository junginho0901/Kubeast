-- +goose Up
-- The dashboards module's library variables (docs/core-and-modules.md, rule 4: the prefix dash_), written by
-- dashboards-service alone: a variable kept once that several dashboards use.
-- dash_library_variables: one row per library variable. model is the variable's definition as a dashboard holds it
-- (kind, store, query, options and the like), without what belongs to a dashboard's own place: its name there, the
-- value picked and whether it is hidden. A save adds 1 to version, and a save asked at another version than the row's
-- is refused. A delete only sets deleted_at and the row stays, since an old version or a deleted dashboard that names it
-- is unlinked from it (Down, below).
-- dash_library_variable_uses: the connections, one row per variable of a dashboard that is the library variable's.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_library_variables (
    id            UUID PRIMARY KEY,
    uid           TEXT,
    name          TEXT NOT NULL,
    folder        TEXT NOT NULL DEFAULT '',
    scope_cluster TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
    kind          TEXT NOT NULL,
    model         JSONB NOT NULL,
    version       INTEGER NOT NULL DEFAULT 1,
    search_name   TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS dash_library_variables_owner_folder_name ON dash_library_variables (owner_user_id, folder, name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS dash_library_variables_uid ON dash_library_variables (uid) WHERE uid IS NOT NULL AND deleted_at IS NULL AND visibility = 'shared';
CREATE INDEX IF NOT EXISTS dash_library_variables_list ON dash_library_variables (updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS dash_library_variable_uses (
    dashboard_id        UUID NOT NULL REFERENCES dash_dashboards (id) ON DELETE CASCADE,
    variable_name       TEXT NOT NULL,
    library_variable_id UUID NOT NULL REFERENCES dash_library_variables (id),
    PRIMARY KEY (dashboard_id, variable_name)
);
CREATE INDEX IF NOT EXISTS dash_library_variable_uses_variable ON dash_library_variable_uses (library_variable_id);
-- +goose StatementEnd

-- +goose Down
-- A dashboard keeps its variables when the tables go: each linked one takes the library's definition under its own
-- name, value and hide, where the dashboard could be filled from it (its cluster, and shared or the dashboard owner's
-- on a private dashboard). One that could not stays as its link. A version of a library variable of every cluster is
-- unlinked only while the dashboard still uses it.
UPDATE dash_dashboards d SET spec = jsonb_set(d.spec, '{variables}', (
  SELECT jsonb_agg(CASE WHEN v.id IS NULL THEN e.x ELSE v.model || (e.x - 'libraryVariable' - 'kind') END ORDER BY e.n)
  FROM jsonb_array_elements(d.spec->'variables') WITH ORDINALITY AS e(x, n)
  LEFT JOIN dash_library_variables v ON v.id = (e.x #>> '{libraryVariable,id}')::uuid
    AND v.scope_cluster IN ('*', d.scope_cluster)
    AND (v.visibility = 'shared' OR (d.visibility = 'private' AND v.owner_user_id = d.owner_user_id))))
WHERE jsonb_path_exists(d.spec, '$.variables[*].libraryVariable');
UPDATE dash_versions w SET document = jsonb_set(w.document, '{spec,variables}', (
  SELECT jsonb_agg(CASE WHEN v.id IS NULL THEN e.x ELSE v.model || (e.x - 'libraryVariable' - 'kind') END ORDER BY e.n)
  FROM jsonb_array_elements(w.document->'spec'->'variables') WITH ORDINALITY AS e(x, n)
  LEFT JOIN dash_library_variables v ON v.id = (e.x #>> '{libraryVariable,id}')::uuid
    AND (v.scope_cluster = w.scope_cluster OR (v.scope_cluster = '*' AND EXISTS (
      SELECT 1 FROM dash_library_variable_uses u WHERE u.dashboard_id = d.id AND u.library_variable_id = v.id)))
    AND (v.visibility = 'shared' OR (d.visibility = 'private' AND v.owner_user_id = d.owner_user_id))))
FROM dash_dashboards d
WHERE d.id = w.dashboard_id AND jsonb_path_exists(w.document, '$.spec.variables[*].libraryVariable');
DROP TABLE IF EXISTS dash_library_variable_uses;
DROP TABLE IF EXISTS dash_library_variables;
