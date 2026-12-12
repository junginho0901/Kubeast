-- +goose Up
-- A person's good or bad mark on an AI answer (ai-service). One row for each
-- answer and person; marking again changes the row. The mark is never sent to
-- a model. Deleting the answer's message, which session-service does when it
-- deletes a chat, takes the marks with it. model is the model that gave the
-- answer when it was marked, so the AI usage screen can count by model.
-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ai_answer_feedback (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    VARCHAR NOT NULL,
    value      VARCHAR NOT NULL CHECK (value IN ('up', 'down')),
    note       TEXT NOT NULL DEFAULT '',
    model      VARCHAR NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (message_id, user_id)
);
-- +goose StatementEnd
CREATE INDEX IF NOT EXISTS idx_ai_answer_feedback_model ON ai_answer_feedback(model, value);

-- +goose Down
DROP TABLE IF EXISTS ai_answer_feedback;
