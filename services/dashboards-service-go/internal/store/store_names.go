package store

import "context"

// StoreName is a metrics, logs, traces or profiles store registered for a cluster (the core's table cluster_stores):
// its signal, its name, and whether it is read at an address of its own rather than through the cluster.
type StoreName struct {
	Signal   string
	Name     string
	External bool
}

// StoreNamer answers a cluster's registered stores. The module reads that core table and writes none of it.
type StoreNamer interface {
	StoreNames(ctx context.Context, cluster string) ([]StoreName, error)
}

var _ StoreNamer = PG{}

func (s PG) StoreNames(ctx context.Context, cluster string) ([]StoreName, error) {
	rows, err := s.Pool.Query(ctx, `SELECT signal, name, url IS NOT NULL FROM cluster_stores WHERE cluster_id = $1`, cluster)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []StoreName
	for rows.Next() {
		var n StoreName
		if err := rows.Scan(&n.Signal, &n.Name, &n.External); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}
