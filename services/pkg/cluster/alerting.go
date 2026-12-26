package cluster

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"k8s.io/apimachinery/pkg/util/validation"
)

// Alerting is where Kubeast writes one cluster's alert rules and receivers (alerting.mode b, table cluster_alerting).
type Alerting struct {
	ClusterID      ID     `json:"-"`
	WriteTarget    string `json:"write_target"`
	RuleNamespace  string `json:"rule_namespace"`
	RuleLabelKey   string `json:"rule_label_key"`
	RuleLabelValue string `json:"rule_label_value"`
	AMTarget       string `json:"am_target"`
	AMNamespace    string `json:"am_namespace"`
	RulerStore     string `json:"ruler_store"`
	Version        int64  `json:"version"`
}

// The write targets of rules and of receivers. WriteTargetPR is stored by a later build only: Validate refuses it.
const (
	WriteTargetDirect = "direct"
	WriteTargetPR     = "pr"
	WriteTargetExport = "export"

	AMTargetNone               = "none"
	AMTargetAlertmanagerConfig = "alertmanagerconfig"
	AMTargetMimir              = "mimir"
)

// ErrAlertingChanged: the row is not at the version the caller read.
var ErrAlertingChanged = errors.New("cluster: alerting settings changed")

// DefaultAlerting is a cluster without a row: rules are exported, receivers are not written.
func DefaultAlerting(id ID) Alerting {
	return Alerting{ClusterID: id, WriteTarget: WriteTargetExport, AMTarget: AMTargetNone}
}

// Validate holds the settings to their form; whether RulerStore is a store of the cluster is the caller's question. The
// error names the field and does not repeat the value.
func (a Alerting) Validate() error {
	switch a.WriteTarget {
	case WriteTargetDirect, WriteTargetExport:
	default:
		return errors.New("write_target: direct or export")
	}
	switch a.AMTarget {
	case AMTargetNone, AMTargetAlertmanagerConfig, AMTargetMimir:
	default:
		return errors.New("am_target: none, alertmanagerconfig or mimir")
	}
	for _, ns := range []struct{ field, value string }{{"rule_namespace", a.RuleNamespace}, {"am_namespace", a.AMNamespace}} {
		if ns.value != "" && len(validation.IsDNS1123Label(ns.value)) > 0 {
			return fmt.Errorf("%s: not a namespace name", ns.field)
		}
	}
	if a.RuleLabelKey == "" && a.RuleLabelValue != "" || a.RuleLabelKey != "" && a.RuleLabelValue == "" {
		return errors.New("rule_label_key and rule_label_value: set both or neither")
	}
	if a.RuleLabelKey != "" {
		if len(validation.IsQualifiedName(a.RuleLabelKey)) > 0 {
			return errors.New("rule_label_key: not a label key")
		}
		if len(validation.IsValidLabelValue(a.RuleLabelValue)) > 0 || strings.TrimSpace(a.RuleLabelValue) == "" {
			return errors.New("rule_label_value: not a label value")
		}
	}
	if a.RulerStore != "" && ValidStoreName(a.RulerStore) != nil {
		return errors.New("ruler_store: not a store name")
	}
	return nil
}

const alertingColumns = `write_target, COALESCE(rule_namespace, ''), COALESCE(rule_label_key, ''),
	COALESCE(rule_label_value, ''), am_target, COALESCE(am_namespace, ''), COALESCE(ruler_store, ''), version`

func scanAlerting(row pgx.Row, id ID) (Alerting, error) {
	a := Alerting{ClusterID: id}
	err := row.Scan(&a.WriteTarget, &a.RuleNamespace, &a.RuleLabelKey, &a.RuleLabelValue, &a.AMTarget, &a.AMNamespace,
		&a.RulerStore, &a.Version)
	return a, err
}

// GetAlerting reads a cluster's settings; without a row it answers DefaultAlerting, whether or not the cluster exists.
func (r *PostgresRegistry) GetAlerting(ctx context.Context, id ID) (Alerting, error) {
	a, err := scanAlerting(r.pool.QueryRow(ctx, `SELECT `+alertingColumns+` FROM cluster_alerting WHERE cluster_id = $1`, string(id)), id)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultAlerting(id), nil
	}
	if err != nil {
		return Alerting{}, err
	}
	return a, nil
}

// PutAlerting replaces a cluster's settings over the version the caller read (0: there was no row) and answers the row
// as stored. It answers ErrAlertingChanged when the row is at another version, ErrNotFound when the cluster is gone.
func (r *PostgresRegistry) PutAlerting(ctx context.Context, a Alerting) (Alerting, error) {
	args := []any{string(a.ClusterID), a.WriteTarget, nullIfEmpty(a.RuleNamespace), nullIfEmpty(a.RuleLabelKey),
		nullIfEmpty(a.RuleLabelValue), a.AMTarget, nullIfEmpty(a.AMNamespace), nullIfEmpty(a.RulerStore)}
	query := `INSERT INTO cluster_alerting (cluster_id, write_target, rule_namespace, rule_label_key, rule_label_value,
			am_target, am_namespace, ruler_store) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (cluster_id) DO NOTHING RETURNING ` + alertingColumns
	if a.Version != 0 {
		query = `UPDATE cluster_alerting SET write_target = $2, rule_namespace = $3, rule_label_key = $4,
				rule_label_value = $5, am_target = $6, am_namespace = $7, ruler_store = $8,
				version = nextval('cluster_alerting_version_seq'), updated_at = NOW()
			WHERE cluster_id = $1 AND version = $9 RETURNING ` + alertingColumns
		args = append(args, a.Version)
	}
	stored, err := scanAlerting(r.pool.QueryRow(ctx, query, args...), a.ClusterID)
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return Alerting{}, ErrAlertingChanged
	case errors.As(err, &pgErr) && pgErr.Code == "23503":
		return Alerting{}, ErrNotFound
	case err != nil:
		return Alerting{}, err
	}
	return stored, nil
}
