-- +goose Up
-- A cluster's stores, several per signal (logs, traces; metrics is allowed by the table and not used yet), one of
-- them the default of its signal. Each cluster's own log store and trace store of 00016, 00035 and 00038 becomes the
-- row named "default" below; those columns stay, and are written together with the default row (services/pkg/cluster),
-- so a rollback to the release before still reads the default store from them.
--
-- kind is the prefix the old columns kept in front of the address ("loki+", "tempo+" ...), as a column. NULL is for a
-- log store whose old value had no prefix: the install's backend (LOG_SEARCH_BACKEND) decides, as it did.
-- url and service hold the address without the prefix; exactly one is set. auth_secret_name is the Secret holding the
-- Authorization header (key "authorization"): the old name for a migrated row, cluster-logsearch-<id>--<name> or
-- cluster-tracestore-<id>--<name> for a new one ("--" cannot appear in a cluster id or a store name, so no two
-- stores and no old Secret share a name).
-- version comes from one sequence for every row and every change, so a store deleted and added again under the same name
-- never gets a version an earlier read of it holds.
CREATE SEQUENCE IF NOT EXISTS cluster_store_version_seq;
CREATE TABLE IF NOT EXISTS cluster_stores (
    cluster_id       VARCHAR   NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
    signal           VARCHAR   NOT NULL,
    name             VARCHAR   NOT NULL,
    display_name     VARCHAR,
    kind             VARCHAR,
    url              VARCHAR,
    service          VARCHAR,
    auth_secret_name VARCHAR,
    tenant           VARCHAR,
    cluster_value    VARCHAR,
    is_default       BOOLEAN   NOT NULL DEFAULT FALSE,
    version          BIGINT    NOT NULL DEFAULT nextval('cluster_store_version_seq'),
    created_at       TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (cluster_id, signal, name),
    CONSTRAINT cluster_stores_signal_check CHECK (signal IN ('logs', 'traces', 'metrics')),
    CONSTRAINT cluster_stores_name_check CHECK (name ~ '^[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?$' AND name !~ '--' AND name <> 'install'),
    CONSTRAINT cluster_stores_kind_check CHECK (
        (signal = 'logs' AND (kind IS NULL OR kind IN ('loki', 'victorialogs')))
        OR (signal = 'traces' AND kind IN ('tempo', 'jaeger', 'victoriatraces'))
        OR (signal = 'metrics' AND kind = 'prometheus')),
    CONSTRAINT cluster_stores_address_check CHECK ((url IS NOT NULL) <> (service IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cluster_stores_default ON cluster_stores (cluster_id, signal) WHERE is_default;

-- The log store a cluster names today becomes its default. URL comes before Service (the old reader's order); a
-- value whose prefix has nothing after it, or a second prefix, is not moved.
INSERT INTO cluster_stores (cluster_id, signal, name, kind, url, service, auth_secret_name, tenant, cluster_value, is_default)
SELECT t.id, 'logs', 'default', t.kind,
       CASE WHEN t.is_url THEN t.rest END,
       CASE WHEN NOT t.is_url THEN t.rest END,
       t.auth, t.tenant, t.cval, TRUE
FROM (
    SELECT s.id, s.is_url, s.kind, s.auth, s.tenant, s.cval,
           CASE WHEN s.kind IS NULL THEN s.v ELSE substring(s.v from '^(?:loki|victorialogs)\+(.+)$') END AS rest
    FROM (
        SELECT c.id,
               NULLIF(c.log_search_url, '') IS NOT NULL AS is_url,
               COALESCE(NULLIF(c.log_search_url, ''), NULLIF(c.log_search_service, '')) AS v,
               substring(COALESCE(NULLIF(c.log_search_url, ''), NULLIF(c.log_search_service, '')) from '^(loki|victorialogs)\+') AS kind,
               NULLIF(c.log_search_auth_secret_name, '') AS auth,
               NULLIF(c.log_search_tenant, '') AS tenant,
               NULLIF(c.log_search_cluster_label, '') AS cval
        FROM clusters c
    ) s
    WHERE s.v IS NOT NULL
) t
WHERE t.rest IS NOT NULL AND t.rest !~ '^(loki|victorialogs)\+'
ON CONFLICT DO NOTHING;

-- The trace store the same way. Its prefix is required, so a value without one, with nothing after it or with a second
-- one is not moved, and says so, as the reader of the old column does (it ignores the value and logs a warning).
-- +goose StatementBegin
DO $$
DECLARE
    bad RECORD;
BEGIN
    FOR bad IN
        SELECT c.id
        FROM clusters c
        WHERE COALESCE(NULLIF(c.trace_store_url, ''), NULLIF(c.trace_store_service, '')) IS NOT NULL
          AND NOT (COALESCE(NULLIF(c.trace_store_url, ''), NULLIF(c.trace_store_service, '')) ~ '^(tempo|jaeger|victoriatraces)\+.'
                   AND COALESCE(NULLIF(c.trace_store_url, ''), NULLIF(c.trace_store_service, '')) !~ '^(tempo|jaeger|victoriatraces)\+(tempo|jaeger|victoriatraces)\+')
    LOOP
        RAISE WARNING 'cluster_stores: the trace store of cluster % has no usable kind prefix and was not moved', bad.id;
    END LOOP;
END
$$;
-- +goose StatementEnd

INSERT INTO cluster_stores (cluster_id, signal, name, kind, url, service, auth_secret_name, tenant, cluster_value, is_default)
SELECT s.id, 'traces', 'default', s.kind,
       CASE WHEN s.is_url THEN s.rest END,
       CASE WHEN NOT s.is_url THEN s.rest END,
       s.auth, s.tenant, s.cval, TRUE
FROM (
    SELECT c.id,
           NULLIF(c.trace_store_url, '') IS NOT NULL AS is_url,
           substring(COALESCE(NULLIF(c.trace_store_url, ''), NULLIF(c.trace_store_service, '')) from '^(tempo|jaeger|victoriatraces)\+') AS kind,
           substring(COALESCE(NULLIF(c.trace_store_url, ''), NULLIF(c.trace_store_service, '')) from '^(?:tempo|jaeger|victoriatraces)\+(.+)$') AS rest,
           NULLIF(c.trace_store_auth_secret_name, '') AS auth,
           NULLIF(c.trace_store_tenant, '') AS tenant,
           NULLIF(c.trace_store_cluster_value, '') AS cval
    FROM clusters c
    WHERE COALESCE(NULLIF(c.trace_store_url, ''), NULLIF(c.trace_store_service, '')) IS NOT NULL
) s
WHERE s.kind IS NOT NULL AND s.rest IS NOT NULL AND s.rest !~ '^(tempo|jaeger|victoriatraces)\+'
ON CONFLICT DO NOTHING;

-- A Secret name belongs to one store: a name two stores hold would have one overwrite the other's header. Made after the
-- copies above, which take the names the old columns hold.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cluster_stores_auth_secret ON cluster_stores (auth_secret_name) WHERE auth_secret_name IS NOT NULL;

-- +goose Down
DROP TABLE IF EXISTS cluster_stores;
DROP SEQUENCE IF EXISTS cluster_store_version_seq;
