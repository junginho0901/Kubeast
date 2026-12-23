-- +goose Up
-- The panel editor's two transformation tasks (write_transform, explain_transform) take a good or bad mark like the other
-- tasks of 00055's dash_ai_feedback. The list in the task CHECK grows by those two values; the column and its rows stay.
-- +goose StatementBegin
ALTER TABLE dash_ai_feedback DROP CONSTRAINT IF EXISTS dash_ai_feedback_task_check;
ALTER TABLE dash_ai_feedback ADD CONSTRAINT dash_ai_feedback_task_check
    CHECK (task IN ('explain_panel', 'fix_query', 'write_query', 'adjust', 'write_transform', 'explain_transform'));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DELETE FROM dash_ai_feedback WHERE task IN ('write_transform', 'explain_transform');
ALTER TABLE dash_ai_feedback DROP CONSTRAINT IF EXISTS dash_ai_feedback_task_check;
ALTER TABLE dash_ai_feedback ADD CONSTRAINT dash_ai_feedback_task_check
    CHECK (task IN ('explain_panel', 'fix_query', 'write_query', 'adjust'));
-- +goose StatementEnd
