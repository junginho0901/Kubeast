package cluster

import "context"

// ClustersWithStores lists the clusters that have at least one store of the signal, by ID. A cluster whose only stores
// are not the default has empty old columns, so the columns alone do not say it has stores.
func (r *PostgresRegistry) ClustersWithStores(ctx context.Context, signal Signal) ([]ID, error) {
	rows, err := r.pool.Query(ctx, `SELECT DISTINCT cluster_id FROM cluster_stores WHERE signal = $1 ORDER BY cluster_id`, string(signal))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ID
	for rows.Next() {
		var id ID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ValidSourceName is whether name may name a store in a read (?source=): a store's name, or InstallStoreName for the
// install-wide store. ValidStoreName alone is the rule for registering one, where InstallStoreName is reserved.
func ValidSourceName(name string) error {
	if name == InstallStoreName {
		return nil
	}
	return ValidStoreName(name)
}
