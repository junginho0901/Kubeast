-- +goose Up
-- The dashboards module's marks on the screen AI's answers (docs/core-and-modules.md, rule 4: the prefix dash_), written
-- by dashboards-service alone and never sent to a model. The panel editor's, the view's and Explore's help makes no
-- messages row, so 00039's ai_answer_feedback (keyed on a message) cannot hold them, and a mark here is a value from
-- fixed lists: no text of a question, of an answer or of a query is stored.
-- dash_ai_feedback: one row per person and answer (answer_id is a UUID the screen makes for each answer; a changed mind
-- is the same row). dashboard_id is null for Explore, and for a dashboard later removed. dashboards-service drops the rows
-- older than modules.dashboards.aiFeedback.keepDays.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS dash_ai_feedback (
    id           UUID PRIMARY KEY,
    user_id      TEXT NOT NULL,
    cluster_id   TEXT NOT NULL CHECK (char_length(cluster_id) BETWEEN 1 AND 100),
    dashboard_id UUID REFERENCES dash_dashboards (id) ON DELETE SET NULL,
    surface      TEXT NOT NULL CHECK (surface IN ('view', 'editor', 'explore')),
    task         TEXT NOT NULL CHECK (task IN ('explain_panel', 'fix_query', 'write_query', 'adjust')),
    answer_id    UUID NOT NULL,
    value        TEXT NOT NULL CHECK (value IN ('up', 'down')),
    reason       TEXT NOT NULL DEFAULT '' CHECK (reason IN ('', 'wrong', 'unclear', 'not_useful', 'slow', 'other')),
    model        TEXT NOT NULL DEFAULT '' CHECK (char_length(model) <= 100),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (value = 'down' OR reason = ''),
    UNIQUE (user_id, answer_id)
);
CREATE INDEX IF NOT EXISTS dash_ai_feedback_created ON dash_ai_feedback (created_at);
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS dash_ai_feedback;
