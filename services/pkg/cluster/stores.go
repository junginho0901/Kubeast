package cluster

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Signal is the kind of data a store holds. The table takes all four; profiles are registered here and read by the
// profile reads of the dashboards module.
type Signal string

const (
	SignalLogs    Signal = "logs"
	SignalTraces  Signal = "traces"
	SignalMetrics Signal = "metrics"
	// SignalProfiles are the stores of continuous profiles: pyroscope or parca.
	SignalProfiles Signal = "profiles"
)

// StoreKindPrometheus is the one kind of a metrics store.
const StoreKindPrometheus = "prometheus"

// StoreKindPyroscope and StoreKindParca are the kinds of a profiles store.
const (
	StoreKindPyroscope = "pyroscope"
	StoreKindParca     = "parca"
)

const (
	// InstallStoreName is the name the install-wide store (features.logSearch, features.traceStore) has in a cluster's
	// list of stores. It is reserved: no row of cluster_stores carries it.
	InstallStoreName = "install"
	// DefaultStoreName is the name the store a cluster had before cluster_stores took it.
	DefaultStoreName = "default"
	// MaxStoresPerSignal is how many stores of one signal a cluster may have unless the install sets another number
	// (SetMaxStoresPerSignal, chart features.clusterStores.maxPerSignal).
	MaxStoresPerSignal = 5
	// StoreAuthKey is the key of a store's Secret that holds the Authorization header.
	StoreAuthKey = "authorization"
)

var (
	// ErrStoreNotFound is returned for a store the cluster does not have.
	ErrStoreNotFound = errors.New("cluster: store not found")
	// ErrStoreExists is returned for a name the cluster's signal already has.
	ErrStoreExists = errors.New("cluster: store already exists")
	// ErrTooManyStores is returned when a signal of the cluster already has as many stores as the install allows.
	ErrTooManyStores = errors.New("cluster: too many stores for a signal")
	// ErrStoreSecretInUse is returned for a Secret name another store already holds.
	ErrStoreSecretInUse = errors.New("cluster: the Secret name is already used by a store")
	// ErrStoreChanged is returned by ReplaceStore when the store is no longer the one the caller read (its version moved).
	ErrStoreChanged = errors.New("cluster: the store changed since it was read")
	// ErrAddressChanged is returned when a store's address is no longer the one the caller showed.
	ErrAddressChanged = errors.New("cluster: the address changed since it was shown")
)

// storeSecretIndex is the unique index of cluster_stores.auth_secret_name (00041).
const storeSecretIndex = "idx_cluster_stores_auth_secret"

// SetMaxStoresPerSignal sets how many stores of one signal a cluster may have, 1 to 10; another number leaves the
// default.
func (r *PostgresRegistry) SetMaxStoresPerSignal(n int) {
	if n >= 1 && n <= 10 {
		r.maxStores = n
	}
}

// MaxStores is how many stores of one signal a cluster may have.
func (r *PostgresRegistry) MaxStores() int {
	if r.maxStores > 0 {
		return r.maxStores
	}
	return MaxStoresPerSignal
}

func (r *PostgresRegistry) tooManyStores() error {
	return fmt.Errorf("%w: at most %d", ErrTooManyStores, r.MaxStores())
}

// storeInsertError turns a unique violation of an insert or update of a store into the error that says which.
func storeInsertError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		if pgErr.ConstraintName == storeSecretIndex {
			return ErrStoreSecretInUse
		}
		return ErrStoreExists
	}
	return err
}

// FreeLegacySecretName is the Secret name the old PATCH gives the default store of a signal that has none: the cluster's
// own old name (LogSearchSecretName, TraceStoreSecretName) unless a store holds it already — a store that was the default
// before another took its place keeps it — then the StoreSecretName of the row the old PATCH will write: the signal's
// default row if it has one, else the row it makes ("default", or the first of "default-2" and on that is free).
func (r *PostgresRegistry) FreeLegacySecretName(ctx context.Context, signal Signal, id ID) (string, error) {
	candidates := []string{LogSearchSecretName(id)}
	switch signal {
	case SignalTraces:
		candidates = []string{TraceStoreSecretName(id)}
	case SignalMetrics:
		candidates = []string{PrometheusSecretName(id)}
	}
	var rowName string
	err := r.pool.QueryRow(ctx, `SELECT name FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND is_default`, id, string(signal)).Scan(&rowName)
	if errors.Is(err, pgx.ErrNoRows) {
		rows, qerr := r.pool.Query(ctx, `SELECT name FROM cluster_stores WHERE cluster_id = $1 AND signal = $2`, id, string(signal))
		if qerr != nil {
			return "", qerr
		}
		taken := map[string]bool{}
		for rows.Next() {
			var n string
			if serr := rows.Scan(&n); serr != nil {
				rows.Close()
				return "", serr
			}
			taken[n] = true
		}
		rows.Close()
		if rerr := rows.Err(); rerr != nil {
			return "", rerr
		}
		rowName = nextDefaultRowName(taken)
	} else if err != nil {
		return "", err
	}
	candidates = append(candidates, StoreSecretName(signal, id, rowName))
	for _, candidate := range candidates {
		var used bool
		if err := r.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cluster_stores WHERE auth_secret_name = $1)`, candidate).Scan(&used); err != nil {
			return "", err
		}
		if !used {
			return candidate, nil
		}
	}
	return "", ErrStoreSecretInUse
}

// nextDefaultRowName is the name of the row made for a default store of the old columns: "default", else the first of
// "default-2" and on that is not taken.
func nextDefaultRowName(taken map[string]bool) string {
	name := DefaultStoreName
	for i := 2; taken[name]; i++ {
		name = DefaultStoreName + "-" + strconv.Itoa(i)
	}
	return name
}

var storeNamePattern = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?$`)

// ValidStoreName refuses a name a query could not name a store by: a slug of at most 32 characters with no "--" (which
// keeps Secret names apart, StoreSecretName) and not the reserved InstallStoreName.
func ValidStoreName(name string) error {
	switch {
	case !storeNamePattern.MatchString(name):
		return errors.New("name: 1 to 32 characters, lowercase letters, digits and -, starting and ending with a letter or a digit")
	case strings.Contains(name, "--"):
		return errors.New(`name: no "--" in it`)
	case name == InstallStoreName:
		return errors.New("name: " + InstallStoreName + " is the install-wide store's name")
	}
	return nil
}

// Valid is whether s is one of the four signals.
func (s Signal) Valid() bool {
	return s == SignalLogs || s == SignalTraces || s == SignalMetrics || s == SignalProfiles
}

// StoreKinds are the kinds a store of the signal may be.
func StoreKinds(s Signal) []string {
	switch s {
	case SignalLogs:
		return []string{LogStoreKindLoki, LogStoreKindVictoriaLogs}
	case SignalTraces:
		return []string{TraceStoreKindTempo, TraceStoreKindJaeger, TraceStoreKindVictoriaTraces}
	case SignalMetrics:
		return []string{StoreKindPrometheus}
	case SignalProfiles:
		return []string{StoreKindPyroscope, StoreKindParca}
	}
	return nil
}

// StoreSecretName is the Secret that holds the Authorization header of cluster id's store name of the signal. It joins
// the two with "--", which neither a cluster id (Slugify) nor a store name (ValidStoreName) holds, so a store's Secret
// is never another cluster's, another store's or a cluster's own old Secret (LogSearchSecretName, TraceStoreSecretName).
func StoreSecretName(s Signal, id ID, name string) string {
	switch s {
	case SignalLogs:
		return "cluster-logsearch-" + string(id) + "--" + name
	case SignalTraces:
		return "cluster-tracestore-" + string(id) + "--" + name
	case SignalProfiles:
		return "cluster-profilestore-" + string(id) + "--" + name
	}
	return "cluster-prometheus-" + string(id) + "--" + name
}

// Store is one of a cluster's stores. URL and Service are the address without the kind prefix the old columns of
// clusters kept; exactly one is set. Kind is "" only for a log store the install's backend decides the kind of.
type Store struct {
	ClusterID    ID     `json:"-"`
	Signal       Signal `json:"signal"`
	Name         string `json:"name"`
	DisplayName  string `json:"display_name,omitempty"`
	Kind         string `json:"kind,omitempty"`
	URL          string `json:"url,omitempty"`
	Service      string `json:"service,omitempty"`
	Tenant       string `json:"tenant,omitempty"`
	ClusterValue string `json:"cluster_value,omitempty"`
	IsDefault    bool   `json:"is_default"`
	// ScrapeInterval is how often a metrics store's series are scraped ("1m"); "" reads as 15s. Metrics stores only.
	ScrapeInterval string `json:"scrape_interval,omitempty"`
	// Version is taken from one sequence at each change of a row (and at its insert); ReplaceStore refuses a store whose
	// version is not the row's, a row deleted and added again under the same name included.
	Version   int64     `json:"-"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	// HasAuth is whether a Secret is named; the header itself never leaves the Secret.
	HasAuth bool `json:"auth"`
	// AuthSecretName names the Secret of the header; AuthHeader is the header GetStores read from it.
	AuthSecretName string `json:"-"`
	AuthHeader     string `json:"-"`
	// AuthUnreadable: GetStores could not read the Secret, so AuthHeader is empty.
	AuthUnreadable bool `json:"-"`
}

// legacyValue is the address as the old column keeps it: behind the kind's prefix, if the store has a kind. The old
// columns of the metrics store (prometheus_url, prometheus_service) never had a prefix.
func (s Store) legacyValue(address string) string {
	if s.Kind == "" || s.Signal == SignalMetrics {
		return address
	}
	return s.Kind + "+" + address
}

const storeColumns = `cluster_id, signal, name, COALESCE(display_name, ''), COALESCE(kind, ''), COALESCE(url, ''), COALESCE(service, ''),
	COALESCE(auth_secret_name, ''), COALESCE(tenant, ''), COALESCE(cluster_value, ''), is_default, version, created_at, updated_at, COALESCE(scrape_interval, '')`

func scanStore(row pgx.Row) (Store, error) {
	var s Store
	var signal string
	if err := row.Scan(&s.ClusterID, &signal, &s.Name, &s.DisplayName, &s.Kind, &s.URL, &s.Service,
		&s.AuthSecretName, &s.Tenant, &s.ClusterValue, &s.IsDefault, &s.Version, &s.CreatedAt, &s.UpdatedAt, &s.ScrapeInterval); err != nil {
		return Store{}, err
	}
	s.Signal = Signal(signal)
	s.HasAuth = s.AuthSecretName != ""
	return s, nil
}

// ListStores returns cluster id's stores, by signal, the default first, then by name. The Secrets are not read.
func (r *PostgresRegistry) ListStores(ctx context.Context, id ID) ([]Store, error) {
	rows, err := r.pool.Query(ctx, `SELECT `+storeColumns+` FROM cluster_stores WHERE cluster_id = $1
		ORDER BY signal, is_default DESC, name`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Store, 0)
	for rows.Next() {
		s, err := scanStore(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// GetStore returns the store of the cluster, signal and name together, or ErrStoreNotFound: a name another cluster has
// is not found here.
func (r *PostgresRegistry) GetStore(ctx context.Context, id ID, signal Signal, name string) (*Store, error) {
	s, err := scanStore(r.pool.QueryRow(ctx, `SELECT `+storeColumns+` FROM cluster_stores
		WHERE cluster_id = $1 AND signal = $2 AND name = $3`, id, string(signal), name))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrStoreNotFound
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}

// GetStores is ListStores with each store's Authorization header read from its Secret, for the service that connects to
// them. A Secret that cannot be read is logged and leaves the header empty, as for the old columns (the store answers 401
// and says so).
func (r *PostgresRegistry) GetStores(ctx context.Context, id ID) ([]Store, error) {
	stores, err := r.ListStores(ctx, id)
	if err != nil {
		return nil, err
	}
	if r.secrets == nil {
		return stores, nil
	}
	for i := range stores {
		if stores[i].AuthSecretName == "" {
			continue
		}
		h, err := r.secrets.ReadValue(ctx, stores[i].AuthSecretName, StoreAuthKey)
		if err != nil {
			slog.Warn("cluster: store auth secret unreadable", "id", id, "signal", stores[i].Signal, "store", stores[i].Name, "secret", stores[i].AuthSecretName, "err", err)
			stores[i].AuthUnreadable = true
			continue
		}
		stores[i].AuthHeader = h
	}
	return stores, nil
}

// StoreAuthHeader reads the Authorization header of the store of the cluster, signal and name together. The Secret is
// found through that row and no other way, so a store name of another cluster reads nothing (ErrStoreNotFound), and
// neither does a Secret name.
func (r *PostgresRegistry) StoreAuthHeader(ctx context.Context, id ID, signal Signal, name string) (string, error) {
	var secret *string
	err := r.pool.QueryRow(ctx, `SELECT auth_secret_name FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND name = $3`,
		id, string(signal), name).Scan(&secret)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrStoreNotFound
	}
	if err != nil {
		return "", err
	}
	if secret == nil || *secret == "" {
		return "", nil
	}
	if r.secrets == nil {
		return "", errors.New("cluster: no secret store configured")
	}
	return r.secrets.ReadValue(ctx, *secret, StoreAuthKey)
}

// storeSecretNames are the Secrets the cluster's stores name.
func (r *PostgresRegistry) storeSecretNames(ctx context.Context, id ID) ([]string, error) {
	rows, err := r.pool.Query(ctx, `SELECT auth_secret_name FROM cluster_stores WHERE cluster_id = $1 AND auth_secret_name IS NOT NULL AND auth_secret_name <> ''`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// bumpVersionSQL is the UPDATE of a store change: the clusters row gets a new config_version (changeRowIn adds
// RETURNING), so every k8s-service process drops the connection it built from the stores before.
const bumpVersionSQL = `UPDATE clusters SET config_version = nextval('cluster_config_version_seq'), updated_at = NOW() WHERE id = $1`

// AddStore adds s to its cluster in one transaction with a new config_version, the Secret writes of w and, when s is
// the default of its signal, the old columns of the cluster. The first store of a signal is its default whatever
// s.IsDefault says; a default one takes the place of the one before. ErrNotFound for a cluster that is gone,
// ErrStoreExists for a name taken, ErrTooManyStores at MaxStoresPerSignal.
func (r *PostgresRegistry) AddStore(ctx context.Context, s Store, w SecretWrites) (*Store, error) {
	err := r.changeRowIn(ctx, s.ClusterID, bumpVersionSQL, []any{s.ClusterID}, func(ctx context.Context, tx pgx.Tx) error {
		if err := reconcileBoth(ctx, tx, s.ClusterID, r.MaxStores()); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM cluster_stores WHERE cluster_id = $1 AND signal = $2`, s.ClusterID, string(s.Signal)).Scan(&n); err != nil {
			return err
		}
		if n >= r.MaxStores() {
			return r.tooManyStores()
		}
		isDefault := s.IsDefault || n == 0
		if isDefault {
			if err := demoteDefault(ctx, tx, s.ClusterID, s.Signal, ""); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO cluster_stores (cluster_id, signal, name, display_name, kind, url, service, auth_secret_name, tenant, cluster_value, is_default, scrape_interval)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
			s.ClusterID, string(s.Signal), s.Name, nullIfEmpty(s.DisplayName), nullIfEmpty(s.Kind), nullIfEmpty(s.URL), nullIfEmpty(s.Service),
			nullIfEmpty(s.AuthSecretName), nullIfEmpty(s.Tenant), nullIfEmpty(s.ClusterValue), isDefault, nullIfEmpty(s.ScrapeInterval))
		if err != nil {
			return storeInsertError(err)
		}
		return syncLegacyFromDefault(ctx, tx, s.ClusterID, s.Signal)
	}, w)
	if err != nil {
		return nil, err
	}
	return r.GetStore(ctx, s.ClusterID, s.Signal, s.Name)
}

// ReplaceStore sets the changeable fields of the store (display name, kind, address, Secret name, tenant, cluster
// value, default) to those of s, as AddStore does for the rest. ErrStoreNotFound for a store the cluster does not have.
func (r *PostgresRegistry) ReplaceStore(ctx context.Context, s Store, w SecretWrites) (*Store, error) {
	if _, err := r.reconcileCluster(ctx, s.ClusterID); err != nil {
		return nil, err
	}
	err := r.changeRowIn(ctx, s.ClusterID, bumpVersionSQL, []any{s.ClusterID}, func(ctx context.Context, tx pgx.Tx) error {
		if err := reconcileBoth(ctx, tx, s.ClusterID, r.MaxStores()); err != nil {
			return err
		}
		var current int64
		err := tx.QueryRow(ctx, `SELECT version FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND name = $3 FOR UPDATE`,
			s.ClusterID, string(s.Signal), s.Name).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrStoreNotFound
		}
		if err != nil {
			return err
		}
		if current != s.Version {
			return ErrStoreChanged
		}
		if s.IsDefault {
			if err := demoteDefault(ctx, tx, s.ClusterID, s.Signal, s.Name); err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx, `
			UPDATE cluster_stores
			SET display_name = $4, kind = $5, url = $6, service = $7, auth_secret_name = $8, tenant = $9, cluster_value = $10,
			    is_default = $11, scrape_interval = $12, version = nextval('cluster_store_version_seq'), updated_at = NOW()
			WHERE cluster_id = $1 AND signal = $2 AND name = $3`,
			s.ClusterID, string(s.Signal), s.Name, nullIfEmpty(s.DisplayName), nullIfEmpty(s.Kind), nullIfEmpty(s.URL), nullIfEmpty(s.Service),
			nullIfEmpty(s.AuthSecretName), nullIfEmpty(s.Tenant), nullIfEmpty(s.ClusterValue), s.IsDefault, nullIfEmpty(s.ScrapeInterval))
		if err != nil {
			return storeInsertError(err)
		}
		if tag.RowsAffected() == 0 {
			return ErrStoreNotFound
		}
		return syncLegacyFromDefault(ctx, tx, s.ClusterID, s.Signal)
	}, w)
	if err != nil {
		return nil, err
	}
	return r.GetStore(ctx, s.ClusterID, s.Signal, s.Name)
}

// DeleteStore removes the store and returns it as it was, its Secret name with it, which the caller removes once the
// change has committed. Deleting a signal's default leaves it with none (its old columns are cleared, and the
// install-wide store is the default again); no other store takes its place.
func (r *PostgresRegistry) DeleteStore(ctx context.Context, id ID, signal Signal, name string, w SecretWrites) (*Store, error) {
	var deleted Store
	err := r.changeRowIn(ctx, id, bumpVersionSQL, []any{id}, func(ctx context.Context, tx pgx.Tx) error {
		if err := reconcileBoth(ctx, tx, id, r.MaxStores()); err != nil {
			return err
		}
		s, err := scanStore(tx.QueryRow(ctx, `DELETE FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND name = $3 RETURNING `+storeColumns,
			id, string(signal), name))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrStoreNotFound
		}
		if err != nil {
			return err
		}
		deleted = s
		return syncLegacyFromDefault(ctx, tx, id, signal)
	}, w)
	if err != nil {
		return nil, err
	}
	return &deleted, nil
}

// demoteDefault makes the signal's default store, but the one named keep, a plain one.
func demoteDefault(ctx context.Context, tx pgx.Tx, id ID, signal Signal, keep string) error {
	_, err := tx.Exec(ctx, `UPDATE cluster_stores SET is_default = FALSE, version = nextval('cluster_store_version_seq'), updated_at = NOW()
		WHERE cluster_id = $1 AND signal = $2 AND is_default AND name <> $3`, id, string(signal), keep)
	return err
}

// syncLegacyFromDefault writes the signal's default store into the old columns of the cluster (log_search_* or
// trace_store_*) as the release before reads them: the address behind the kind's prefix, the Secret name, the tenant and
// the cluster value (prometheus_* for metrics, which keep no prefix); a signal with no default store gets them cleared.
// Profiles keep no old columns.
func syncLegacyFromDefault(ctx context.Context, tx pgx.Tx, id ID, signal Signal) error {
	var url, svc, secret, tenant, value *string
	s, err := scanStore(tx.QueryRow(ctx, `SELECT `+storeColumns+` FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND is_default`, id, string(signal)))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return err
	default:
		if s.URL != "" {
			v := s.legacyValue(s.URL)
			url = &v
		} else {
			v := s.legacyValue(s.Service)
			svc = &v
		}
		secret, tenant, value = nullIfEmpty(s.AuthSecretName), nullIfEmpty(s.Tenant), nullIfEmpty(s.ClusterValue)
	}
	switch signal {
	case SignalLogs:
		_, err = tx.Exec(ctx, `UPDATE clusters SET log_search_url = $2, log_search_service = $3, log_search_auth_secret_name = $4,
			log_search_tenant = $5, log_search_cluster_label = $6 WHERE id = $1`, id, url, svc, secret, tenant, value)
	case SignalTraces:
		_, err = tx.Exec(ctx, `UPDATE clusters SET trace_store_url = $2, trace_store_service = $3, trace_store_auth_secret_name = $4,
			trace_store_tenant = $5, trace_store_cluster_value = $6 WHERE id = $1`, id, url, svc, secret, tenant, value)
	case SignalMetrics:
		if url == nil && svc == nil {
			// no default store: the label stays, which a cluster that reads the install's PROMETHEUS_URL holds with no store
			_, err = tx.Exec(ctx, `UPDATE clusters SET prometheus_url = NULL, prometheus_service = NULL, prometheus_auth_secret_name = NULL,
				prometheus_tenant = NULL WHERE id = $1`, id)
			break
		}
		_, err = tx.Exec(ctx, `UPDATE clusters SET prometheus_url = $2, prometheus_service = $3, prometheus_auth_secret_name = $4,
			prometheus_tenant = $5, prometheus_cluster_label = $6 WHERE id = $1`, id, url, svc, secret, tenant, value)
	default:
		return nil
	}
	return err
}

// syncDefaultStores is the other way, for a patch of the old columns (the old PATCH of a cluster): the signals the patch
// touches have their default store set to what the columns hold after it, which is the whole state of the store the
// patch left: the row is updated, made when the signal has no default (named "default", or the first of "default-2"... that
// is free), or removed when the columns now name no store.
func (p MetaPatch) syncDefaultStores(ctx context.Context, tx pgx.Tx, id ID, max int) error {
	if p.PrometheusURL != nil || p.PrometheusService != nil || p.PrometheusAuthSecretName != nil || p.PrometheusTenant != nil || p.PrometheusClusterLabel != nil {
		if err := refuseUnnamedInUse(ctx, tx, id, SignalMetrics, p.PrometheusAuthUnnamed); err != nil {
			return err
		}
		if _, err := syncDefaultFromLegacy(ctx, tx, id, SignalMetrics, max, true); err != nil {
			return err
		}
	}
	if p.LogSearchURL != nil || p.LogSearchService != nil || p.LogSearchAuthSecretName != nil || p.LogSearchTenant != nil || p.LogSearchClusterLabel != nil {
		if err := refuseUnnamedInUse(ctx, tx, id, SignalLogs, p.LogSearchAuthUnnamed); err != nil {
			return err
		}
		if _, err := syncDefaultFromLegacy(ctx, tx, id, SignalLogs, max, true); err != nil {
			return err
		}
	}
	if p.TraceStoreURL != nil || p.TraceStoreService != nil || p.TraceStoreAuthSecretName != nil || p.TraceStoreTenant != nil || p.TraceStoreClusterValue != nil {
		if err := refuseUnnamedInUse(ctx, tx, id, SignalTraces, p.TraceStoreAuthUnnamed); err != nil {
			return err
		}
		_, err := syncDefaultFromLegacy(ctx, tx, id, SignalTraces, max, true)
		return err
	}
	return nil
}

// refuseUnnamedInUse is ErrStoreChanged for a clear of the auth whose caller read the Secret name (read, "" for none)
// outside the transaction when the signal's default store names another one now: the default moved or was replaced since,
// and the clear would take the auth of a store the caller did not read and leave its Secret undeleted. With no default
// row at all the name is the caller's to delete unless a store holds it, which is the same ErrStoreChanged: a read
// again finds the column cleared.
func refuseUnnamedInUse(ctx context.Context, tx pgx.Tx, id ID, signal Signal, read *string) error {
	if read == nil {
		return nil
	}
	var current string
	err := tx.QueryRow(ctx, `SELECT COALESCE(auth_secret_name, '') FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND is_default`,
		id, string(signal)).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		// No default row (an address cleared with the auth kept in the column): the name is the caller's to delete unless a
		// store holds it.
		if *read == "" {
			return nil
		}
		var held bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cluster_stores WHERE auth_secret_name = $1)`, *read).Scan(&held); err != nil {
			return err
		}
		if held {
			return ErrStoreChanged
		}
		return nil
	}
	if err != nil {
		return err
	}
	if current != *read {
		return ErrStoreChanged
	}
	return nil
}

// reconcileBoth makes each signal's default store what the old columns say, at the start of a change of the stores: a
// 0.8.4 pod that was still running when 0.9.0 came writes the old columns and not the stores (a rolling update), and
// whatever the change then reads must not be older than the columns. A signal that cannot take the columns (more stores
// than the install allows) is left as it was.
func reconcileBoth(ctx context.Context, tx pgx.Tx, id ID, max int) error {
	for _, signal := range []Signal{SignalLogs, SignalTraces, SignalMetrics} {
		if _, err := syncDefaultFromLegacy(ctx, tx, id, signal, max, false); err != nil {
			if errors.Is(err, ErrTooManyStores) {
				slog.Warn("cluster: the default store was not reconciled with the old columns, the signal has too many stores", "id", id, "signal", signal)
				continue
			}
			return err
		}
	}
	return nil
}

// ReconcileAllStores runs the reconcile for every cluster, once at the start of auth-service: a cluster whose old columns
// and default store differ gets the default store (and a new config_version) from the columns; the others are not touched.
func (r *PostgresRegistry) ReconcileAllStores(ctx context.Context) (int, error) {
	rows, err := r.pool.Query(ctx, `SELECT id FROM clusters`)
	if err != nil {
		return 0, err
	}
	var ids []ID
	for rows.Next() {
		var id ID
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	// Over all clusters together: with the table locked each would wait out its own lock limit, and the first run
	// is before the server listens.
	ctx, cancel := context.WithTimeout(ctx, reconcileAllWait)
	defer cancel()
	return reconcileEach(ctx, ids, r.reconcileCluster)
}

var reconcileAllWait = time.Minute

// reconcileEach reconciles every cluster of ids, one that fails keeping none of the others from its turn, and answers
// how many changed and the failures together.
func reconcileEach(ctx context.Context, ids []ID, reconcile func(context.Context, ID) (bool, error)) (int, error) {
	changed := 0
	var failed []error
	for _, id := range ids {
		if ctx.Err() != nil {
			failed = append(failed, fmt.Errorf("the rest, from cluster %s, not reconciled: %w", id, ctx.Err()))
			break
		}
		did, err := reconcile(ctx, id)
		if errors.Is(err, ErrNotFound) {
			continue
		}
		if err != nil {
			failed = append(failed, fmt.Errorf("cluster %s: %w", id, err))
			continue
		}
		if did {
			changed++
		}
	}
	return changed, errors.Join(failed...)
}

// reconcileCluster is the reconcile of one cluster in a transaction of its own, which commits whatever the change that
// asked for it does after: ReplaceStore runs it first, so a store read before the old columns moved is refused once
// (ErrStoreChanged) and the read after that is the reconciled row.
func (r *PostgresRegistry) reconcileCluster(ctx context.Context, id ID) (bool, error) {
	var did bool
	err := r.changeRowIn(ctx, id, `UPDATE clusters SET id = id WHERE id = $1`, []any{id}, func(ctx context.Context, tx pgx.Tx) error {
		for _, signal := range []Signal{SignalLogs, SignalTraces, SignalMetrics} {
			c, err := syncDefaultFromLegacy(ctx, tx, id, signal, r.MaxStores(), false)
			if errors.Is(err, ErrTooManyStores) {
				continue
			}
			if err != nil {
				return err
			}
			did = did || c
		}
		if did {
			_, err := tx.Exec(ctx, bumpVersionSQL, id)
			return err
		}
		return nil
	}, SecretWrites{})
	return did, err
}

// syncDefaultFromLegacy sets the default store of the signal to what the old columns hold and says whether that changed
// a row: nothing is written, updated_at included, when the row already reads as the columns. A Secret name another store
// holds is refused with ErrStoreSecretInUse when strict (the old PATCH, whose header would go into that Secret); else the
// default keeps its own Secret and the old column is written back to it (an old pod's write, reconcile).
func syncDefaultFromLegacy(ctx context.Context, tx pgx.Tx, id ID, signal Signal, max int, strict bool) (bool, error) {
	var query string
	switch signal {
	case SignalLogs:
		query = `SELECT log_search_url, log_search_service, log_search_auth_secret_name, log_search_tenant, log_search_cluster_label FROM clusters WHERE id = $1`
	case SignalTraces:
		query = `SELECT trace_store_url, trace_store_service, trace_store_auth_secret_name, trace_store_tenant, trace_store_cluster_value FROM clusters WHERE id = $1`
	case SignalMetrics:
		query = `SELECT prometheus_url, prometheus_service, prometheus_auth_secret_name, prometheus_tenant, prometheus_cluster_label FROM clusters WHERE id = $1`
	default:
		return false, nil
	}
	var url, svc, secret, tenant, value *string
	if err := tx.QueryRow(ctx, query, id).Scan(&url, &svc, &secret, &tenant, &value); err != nil {
		return false, err
	}
	address, isURL := "", false
	switch {
	case url != nil && *url != "":
		address, isURL = *url, true
	case svc != nil && *svc != "":
		address = *svc
	}
	if address == "" {
		tag, err := tx.Exec(ctx, `DELETE FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND is_default`, id, string(signal))
		return tag.RowsAffected() > 0, err
	}
	kind, rest := splitStoreKind(signal, address)
	if rest == "" || (signal == SignalTraces && kind == "") {
		slog.Warn("cluster: the old store columns hold no usable address, the default store was left as it was", "id", id, "signal", signal)
		return false, nil
	}
	var urlArg, svcArg *string
	if isURL {
		urlArg = &rest
	} else {
		svcArg = &rest
	}
	secretArg, tenantArg, valueArg := nullIfEmpty(deref(secret)), nullIfEmpty(deref(tenant)), nullIfEmpty(deref(value))
	// A Secret name another store holds is not taken over (an old pod's write of the cluster's own name, after another
	// store had it): the default keeps the Secret it has.
	var heldByOther bool
	if secretArg != nil {
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cluster_stores WHERE auth_secret_name = $3
			AND NOT (cluster_id = $1 AND signal = $2 AND is_default))`, id, string(signal), *secretArg).Scan(&heldByOther); err != nil {
			return false, err
		}
		if heldByOther && strict {
			return false, ErrStoreSecretInUse
		}
		if heldByOther {
			slog.Warn("cluster: the Secret name of the old store columns is another store's, the default store keeps its own", "id", id, "signal", signal)
		}
	}
	tag, err := tx.Exec(ctx, `
		UPDATE cluster_stores SET kind = $3, url = $4, service = $5,
		    auth_secret_name = CASE WHEN $9 THEN auth_secret_name ELSE $6 END, tenant = $7,
		    scrape_interval = CASE WHEN url IS DISTINCT FROM $4 OR service IS DISTINCT FROM $5 THEN NULL ELSE scrape_interval END, cluster_value = $8, version = nextval('cluster_store_version_seq'), updated_at = NOW()
		WHERE cluster_id = $1 AND signal = $2 AND is_default
		  AND (kind IS DISTINCT FROM $3 OR url IS DISTINCT FROM $4 OR service IS DISTINCT FROM $5
		       OR (NOT $9 AND auth_secret_name IS DISTINCT FROM $6) OR tenant IS DISTINCT FROM $7 OR cluster_value IS DISTINCT FROM $8)`,
		id, string(signal), nullIfEmpty(kind), urlArg, svcArg, secretArg, tenantArg, valueArg, heldByOther)
	if err != nil {
		return false, storeInsertError(err)
	}
	if tag.RowsAffected() > 0 {
		return true, columnsFollowDefault(ctx, tx, id, signal, heldByOther)
	}
	var hasDefault bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cluster_stores WHERE cluster_id = $1 AND signal = $2 AND is_default)`, id, string(signal)).Scan(&hasDefault); err != nil {
		return false, err
	}
	if hasDefault {
		// The columns were written back when heldByOther, which is a change for whoever reads them.
		return heldByOther, columnsFollowDefault(ctx, tx, id, signal, heldByOther)
	}
	if heldByOther {
		secretArg = nil
	}
	rows, err := tx.Query(ctx, `SELECT name FROM cluster_stores WHERE cluster_id = $1 AND signal = $2`, id, string(signal))
	if err != nil {
		return false, err
	}
	taken := map[string]bool{}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			rows.Close()
			return false, err
		}
		taken[n] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return false, err
	}
	if len(taken) >= max {
		return false, fmt.Errorf("%w: at most %d", ErrTooManyStores, max)
	}
	name := nextDefaultRowName(taken)
	_, err = tx.Exec(ctx, `
		INSERT INTO cluster_stores (cluster_id, signal, name, kind, url, service, auth_secret_name, tenant, cluster_value, is_default)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)`,
		id, string(signal), name, nullIfEmpty(kind), urlArg, svcArg, secretArg, tenantArg, valueArg)
	if err != nil {
		return false, storeInsertError(err)
	}
	return true, columnsFollowDefault(ctx, tx, id, signal, heldByOther)
}

// columnsFollowDefault writes the old columns from the default row when the columns held a Secret name the default could
// not take (another store's), so the columns and the default name one Secret again.
func columnsFollowDefault(ctx context.Context, tx pgx.Tx, id ID, signal Signal, heldByOther bool) error {
	if !heldByOther {
		return nil
	}
	return syncLegacyFromDefault(ctx, tx, id, signal)
}

// splitStoreKind splits the kind prefix off an old column's value; "" as the rest says the value is not usable (a prefix
// with nothing after it, or a second prefix).
func splitStoreKind(signal Signal, v string) (kind, rest string) {
	if signal == SignalMetrics {
		// the old columns of a metrics store hold the address alone: the one kind is prometheus
		return StoreKindPrometheus, v
	}
	split := SplitLogStoreKind
	if signal == SignalTraces {
		split = SplitTraceStoreKind
	}
	kind, rest = split(v)
	if again, _ := split(rest); again != "" {
		return "", ""
	}
	return kind, rest
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
