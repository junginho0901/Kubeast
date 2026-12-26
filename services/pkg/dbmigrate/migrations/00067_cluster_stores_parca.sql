-- +goose Up
-- A profiles store may be a Parca server, beside Pyroscope.
ALTER TABLE cluster_stores DROP CONSTRAINT IF EXISTS cluster_stores_kind_check;
ALTER TABLE cluster_stores ADD CONSTRAINT cluster_stores_kind_check CHECK (
    (signal = 'logs' AND (kind IS NULL OR kind IN ('loki', 'victorialogs')))
    OR (signal = 'traces' AND kind IN ('tempo', 'jaeger', 'victoriatraces'))
    OR (signal = 'metrics' AND kind = 'prometheus')
    OR (signal = 'profiles' AND kind IN ('pyroscope', 'parca')));

-- +goose Down
-- The release before cannot save or read a Parca row, so the rows go. Their Secrets stay in the cluster.
DELETE FROM cluster_stores WHERE signal = 'profiles' AND kind = 'parca';
ALTER TABLE cluster_stores DROP CONSTRAINT IF EXISTS cluster_stores_kind_check;
ALTER TABLE cluster_stores ADD CONSTRAINT cluster_stores_kind_check CHECK (
    (signal = 'logs' AND (kind IS NULL OR kind IN ('loki', 'victorialogs')))
    OR (signal = 'traces' AND kind IN ('tempo', 'jaeger', 'victoriatraces'))
    OR (signal = 'metrics' AND kind = 'prometheus')
    OR (signal = 'profiles' AND kind = 'pyroscope'));
