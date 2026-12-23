package registercode

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// DB is what PG uses of the database: the service's *pgxpool.Pool.
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// PG is the Store over the cluster_register_codes table.
type PG struct{ DB DB }

const columns = `id, display_name, created_by_id, created_by, created_at, expires_at, state, server_host, secret_name, cluster_id, read_proxy_yaml, failure, receives`

func scan(row pgx.Row) (Row, error) {
	var r Row
	err := row.Scan(&r.ID, &r.DisplayName, &r.CreatedByID, &r.CreatedBy, &r.CreatedAt, &r.ExpiresAt, &r.State, &r.ServerHost,
		&r.SecretName, &r.ClusterID, &r.ReadProxyYAML, &r.Failure, &r.Receives)
	if errors.Is(err, pgx.ErrNoRows) {
		return Row{}, ErrNotFound
	}
	return r, err
}

func (s PG) Create(ctx context.Context, row Row, hash []byte) error {
	_, err := s.DB.Exec(ctx, `INSERT INTO cluster_register_codes (id, code_hash, display_name, created_by_id, created_by, created_at, expires_at, state)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 'waiting')`,
		row.ID, hash, row.DisplayName, row.CreatedByID, row.CreatedBy, row.CreatedAt, row.ExpiresAt)
	return err
}

func (s PG) Delete(ctx context.Context, id string) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM cluster_register_codes WHERE id = $1`, id)
	return err
}

func (s PG) ByHash(ctx context.Context, hash []byte) (Row, error) {
	return scan(s.DB.QueryRow(ctx, `SELECT `+columns+` FROM cluster_register_codes WHERE code_hash = $1`, hash))
}

func (s PG) ByID(ctx context.Context, id string) (Row, error) {
	return scan(s.DB.QueryRow(ctx, `SELECT `+columns+` FROM cluster_register_codes WHERE id = $1`, id))
}

func (s PG) CountActive(ctx context.Context, createdByID string, now time.Time) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM cluster_register_codes WHERE created_by_id = $1 AND expires_at > $2 AND state <> 'registered'`,
		createdByID, now).Scan(&n)
	return n, err
}

// changed runs one conditional UPDATE and says whether it changed a row.
func (s PG) changed(ctx context.Context, sql string, args ...any) (bool, error) {
	tag, err := s.DB.Exec(ctx, sql, args...)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func (s PG) Receive(ctx context.Context, id, secretName, serverHost string, now time.Time) (bool, error) {
	return s.changed(ctx, `UPDATE cluster_register_codes SET state = 'received', secret_name = $2, server_host = $3, failure = '',
		receives = receives + 1
		WHERE id = $1 AND state IN ('waiting', 'failed') AND expires_at > $4 AND receives < $5`, id, secretName, serverHost, now, MaxReceives)
}

func (s PG) Unreceive(ctx context.Context, id, secretName string) (bool, error) {
	return s.changed(ctx, `UPDATE cluster_register_codes SET state = 'waiting', secret_name = '', server_host = '',
		receives = GREATEST(receives - 1, 0)
		WHERE id = $1 AND state = 'received' AND secret_name = $2`, id, secretName)
}

func (s PG) Claim(ctx context.Context, id string, now time.Time) (bool, error) {
	return s.changed(ctx, `UPDATE cluster_register_codes SET state = 'registering' WHERE id = $1 AND state = 'received' AND expires_at > $2`, id, now)
}

func (s PG) Unclaim(ctx context.Context, id string) error {
	_, err := s.DB.Exec(ctx, `UPDATE cluster_register_codes SET state = 'received' WHERE id = $1 AND state = 'registering'`, id)
	return err
}

func (s PG) Registered(ctx context.Context, id, clusterID, readProxyYAML string, secretGone bool) error {
	_, err := s.DB.Exec(ctx, `UPDATE cluster_register_codes SET state = 'registered', cluster_id = $2, read_proxy_yaml = $3, failure = '',
		secret_name = CASE WHEN $4 THEN '' ELSE secret_name END WHERE id = $1 AND state = 'registering'`, id, clusterID, readProxyYAML, secretGone)
	return err
}

func (s PG) Failed(ctx context.Context, id, reason string, secretGone bool) error {
	_, err := s.DB.Exec(ctx, `UPDATE cluster_register_codes SET state = 'failed', failure = $2,
		secret_name = CASE WHEN $3 THEN '' ELSE secret_name END WHERE id = $1 AND state = 'registering'`, id, reason, secretGone)
	return err
}

// sweepBatch bounds the rows one sweep takes.
const sweepBatch = 200

func (s PG) Sweep(ctx context.Context, now time.Time, deleteSecret func(ctx context.Context, name string) error) (int, int64, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, secret_name FROM cluster_register_codes WHERE expires_at <= $1 AND secret_name <> '' ORDER BY id LIMIT $2`, now, sweepBatch)
	if err != nil {
		return 0, 0, fmt.Errorf("register codes: expired secrets: %w", err)
	}
	type held struct{ id, secret string }
	var expired []held
	for rows.Next() {
		var h held
		if err := rows.Scan(&h.id, &h.secret); err != nil {
			rows.Close()
			return 0, 0, err
		}
		expired = append(expired, h)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, 0, err
	}
	var errs []error
	secrets := 0
	for _, h := range expired {
		if deleteSecret != nil {
			if err := deleteSecret(ctx, h.secret); err != nil {
				errs = append(errs, fmt.Errorf("delete secret of code %s: %w", h.id, err))
				continue
			}
		}
		if _, err := s.DB.Exec(ctx, `UPDATE cluster_register_codes SET secret_name = '' WHERE id = $1 AND secret_name = $2`, h.id, h.secret); err != nil {
			errs = append(errs, err)
			continue
		}
		secrets++
	}
	tag, err := s.DB.Exec(ctx, `DELETE FROM cluster_register_codes WHERE expires_at < $1 AND secret_name = ''`, now.Add(-Keep))
	if err != nil {
		errs = append(errs, err)
	}
	return secrets, tag.RowsAffected(), errors.Join(errs...)
}
