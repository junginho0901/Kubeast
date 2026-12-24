-- +goose NO TRANSACTION
-- +goose Up
-- A chat's messages are read newest first, a page at a time: ai-service's last
-- 100 of each turn (get_messages) and session-service's pages of 100
-- (GetMessages, and GetMessagesBefore's (created_at, id) below a message's),
-- each WHERE session_id = ... ORDER BY created_at DESC, id DESC LIMIT. Through
-- idx_messages_session_id each read fetched and sorted every message of the
-- chat; this index hands over the page in its order, whatever the chat's length.
-- It leads with session_id, so it serves what read through the old index too
-- (the chat's count, DeleteSession, the retention purge, the list's message
-- counts, the foreign key check of each DELETE FROM sessions), which goes.
-- CONCURRENTLY, so outside a transaction: the pods of the release before keep
-- writing messages while the migration runs, and a build inside a transaction
-- holds each new message past the services' 15 s lock_timeout. A build cut
-- short leaves an invalid index of its name and no recorded version, so the
-- next run drops it first and builds it again.
DROP INDEX CONCURRENTLY IF EXISTS idx_messages_session_id_created_at_id;
CREATE INDEX CONCURRENTLY idx_messages_session_id_created_at_id ON messages (session_id, created_at DESC, id DESC);
DROP INDEX CONCURRENTLY IF EXISTS idx_messages_session_id;

-- +goose Down
DROP INDEX CONCURRENTLY IF EXISTS idx_messages_session_id;
CREATE INDEX CONCURRENTLY idx_messages_session_id ON messages (session_id);
DROP INDEX CONCURRENTLY IF EXISTS idx_messages_session_id_created_at_id;
