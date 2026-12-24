-- +goose Up
-- The metrics store a cluster names today becomes its default store of the signal "metrics", as 00046 did for logs and
-- traces, and the table takes a fourth signal, "profiles" (a Pyroscope store). The old columns prometheus_url,
-- prometheus_service, prometheus_tenant, prometheus_cluster_label and prometheus_auth_secret_name stay and are written
-- together with the default row (services/pkg/cluster), so a rollback to the release before still reads them.
-- The URL comes before the Service (the order the reader of the old columns takes); a cluster with neither names no
-- store of its own (it reads the install's PROMETHEUS_URL or finds one in the cluster) and gets no row. The address has
-- no kind prefix in the old columns, and the one kind of a metrics store is prometheus.
ALTER TABLE cluster_stores DROP CONSTRAINT IF EXISTS cluster_stores_signal_check;
ALTER TABLE cluster_stores ADD CONSTRAINT cluster_stores_signal_check CHECK (signal IN ('logs', 'traces', 'metrics', 'profiles'));
ALTER TABLE cluster_stores DROP CONSTRAINT IF EXISTS cluster_stores_kind_check;
ALTER TABLE cluster_stores ADD CONSTRAINT cluster_stores_kind_check CHECK (
    (signal = 'logs' AND (kind IS NULL OR kind IN ('loki', 'victorialogs')))
    OR (signal = 'traces' AND kind IN ('tempo', 'jaeger', 'victoriatraces'))
    OR (signal = 'metrics' AND kind = 'prometheus')
    OR (signal = 'profiles' AND kind = 'pyroscope'));

INSERT INTO cluster_stores (cluster_id, signal, name, kind, url, service, auth_secret_name, tenant, cluster_value, is_default)
SELECT c.id, 'metrics', 'default', 'prometheus',
       NULLIF(c.prometheus_url, ''),
       CASE WHEN NULLIF(c.prometheus_url, '') IS NULL THEN NULLIF(c.prometheus_service, '') END,
       NULLIF(c.prometheus_auth_secret_name, ''), NULLIF(c.prometheus_tenant, ''), NULLIF(c.prometheus_cluster_label, ''), TRUE
FROM clusters c
WHERE COALESCE(NULLIF(c.prometheus_url, ''), NULLIF(c.prometheus_service, '')) IS NOT NULL
ON CONFLICT DO NOTHING;

-- +goose Down
-- The rows of the two signals go and the checks are 00046's again; the old columns were written with the default row,
-- so the release before reads the same store.
DELETE FROM cluster_stores WHERE signal IN ('metrics', 'profiles');
ALTER TABLE cluster_stores DROP CONSTRAINT IF EXISTS cluster_stores_kind_check;
ALTER TABLE cluster_stores ADD CONSTRAINT cluster_stores_kind_check CHECK (
    (signal = 'logs' AND (kind IS NULL OR kind IN ('loki', 'victorialogs')))
    OR (signal = 'traces' AND kind IN ('tempo', 'jaeger', 'victoriatraces'))
    OR (signal = 'metrics' AND kind = 'prometheus'));
ALTER TABLE cluster_stores DROP CONSTRAINT IF EXISTS cluster_stores_signal_check;
ALTER TABLE cluster_stores ADD CONSTRAINT cluster_stores_signal_check CHECK (signal IN ('logs', 'traces', 'metrics'));
