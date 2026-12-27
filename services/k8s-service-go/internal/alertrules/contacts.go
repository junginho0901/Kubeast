package alertrules

// Where the engine sends (contact points) and the routing tree (alert_contact_points, alert_policies). A contact point
// holds no address and no secret: it names a Secret the chart mounts into the engine.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	MaxContactPoints = 50
	maxMailTo        = 50
	maxContactName   = 200
	maxClusterList   = 200
)

// The kinds a contact point may be. An alertmanager one is handed every alert of its clusters and is not named by the
// policy.
var contactKinds = []string{"json", "slack", "teams", "discord", "telegram", "pagerduty", "email", KindAlertmanager}

const KindAlertmanager = "alertmanager"

var (
	ErrContactNotFound = errors.New("contact point not found")
	ErrContactExists   = errors.New("a contact point of that name exists")
	ErrContactConflict = errors.New("the contact point changed")
	ErrContactInUse    = errors.New("the notification policy names this contact point")
	ErrContactLimit    = errors.New("the install holds as many contact points as it may")
	ErrPolicyConflict  = errors.New("the notification policy changed")
	ErrPolicyContact   = errors.New("the policy names a contact point that does not exist or takes no policy")
	ErrWatchdogExists  = errors.New("another contact point receives the Watchdog")
)

// ContactSettings is what a destination takes beside its address and secrets.
type ContactSettings struct {
	ChatID   string   `json:"chatId,omitempty"`
	Severity string   `json:"severity,omitempty"`
	From     string   `json:"from,omitempty"`
	To       []string `json:"to,omitempty"`
}

type ContactPoint struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Kind       string          `json:"kind"`
	SecretName string          `json:"secret_name"`
	Settings   ContactSettings `json:"settings"`
	// AllClusters false sends the alerts of Clusters only.
	AllClusters bool     `json:"all_clusters"`
	Clusters    []string `json:"clusters"`
	// Watchdog marks the one that is sent the Watchdog and nothing else.
	Watchdog bool `json:"watchdog"`
	// TestRequestedAt is a test the engine has not sent yet.
	TestRequestedAt *time.Time `json:"test_requested_at,omitempty"`
	// LastError is what the last send gave, "" after one that worked.
	LastError string    `json:"last_error"`
	Version   int       `json:"version"`
	CreatedBy string    `json:"created_by"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Takes reports whether the contact point may be told of an alert of the cluster.
func (c ContactPoint) Takes(clusterID string) bool {
	return c.AllClusters || slices.Contains(c.Clusters, clusterID)
}

// Unreached says for a cluster whether the policy hands its alerts to nobody: it names contact points, none of them
// takes the cluster, and no Alertmanager is handed the cluster's alerts beside it. With no policy, or one that names no
// contact point that is there, nothing is sent for any cluster, which the engine's status says.
func Unreached(tree *Route, contacts []ContactPoint) func(clusterID string) bool {
	var named, handed []ContactPoint
	if tree != nil {
		names := tree.ContactPoints()
		for _, c := range contacts {
			switch {
			case c.Watchdog:
			case c.Kind == KindAlertmanager:
				handed = append(handed, c)
			case slices.Contains(names, c.ID):
				named = append(named, c)
			}
		}
	}
	return func(clusterID string) bool {
		takes := func(c ContactPoint) bool { return c.Takes(clusterID) }
		return len(named) > 0 && !slices.ContainsFunc(named, takes) && !slices.ContainsFunc(handed, takes)
	}
}

// Validate checks a contact point before it is saved. The secret's name is checked against the chart's list by the
// caller, which knows it.
func (c ContactPoint) Validate() error {
	if n := utf8.RuneCountInString(c.Name); n < 1 || n > maxContactName || !plain(c.Name) {
		return errors.New("name is 1 to 200 characters on one line")
	}
	if !slices.Contains(contactKinds, c.Kind) {
		return errors.New("kind is one of " + strings.Join(contactKinds, ", "))
	}
	if !c.AllClusters && len(c.Clusters) == 0 {
		return errors.New("name the clusters, or set all_clusters")
	}
	if len(c.Clusters) > maxClusterList {
		return errors.New("too many clusters")
	}
	for _, id := range c.Clusters {
		if id == "" || len(id) > 200 || !plain(id) {
			return errors.New("clusters are cluster ids")
		}
	}
	s := c.Settings
	if s.ChatID != "" && (c.Kind != "telegram" || len(s.ChatID) > 200 || !plain(s.ChatID)) {
		return errors.New("chatId is telegram's, at most 200 characters")
	}
	if c.Kind == "telegram" && s.ChatID == "" {
		return errors.New("telegram needs chatId")
	}
	if s.Severity != "" && (c.Kind != "pagerduty" || !slices.Contains([]string{"info", "warning", "error", "critical"}, s.Severity)) {
		return errors.New("severity is pagerduty's: info, warning, error or critical")
	}
	if c.Kind != "email" {
		if s.From != "" || len(s.To) > 0 {
			return errors.New("from and to are email's")
		}
		return nil
	}
	if len(s.To) < 1 || len(s.To) > maxMailTo {
		return errors.New("email needs 1 to 50 addresses in to")
	}
	for _, a := range append([]string{s.From}, s.To...) {
		parsed, err := mail.ParseAddress(a)
		// the bare address: it is what goes into the SMTP commands
		if err != nil || parsed.Address != a || len(a) > 254 || !plain(a) {
			return errors.New("from and to are plain mail addresses")
		}
	}
	return nil
}

func plain(s string) bool { return utf8.ValidString(s) && !strings.ContainsAny(s, "\x00\r\n") }

const contactColumns = `id, name, kind, secret_name, settings, all_clusters, clusters, test_requested_at, last_error, version, created_by, updated_at, watchdog`

func scanContact(row pgx.CollectableRow) (ContactPoint, error) {
	var c ContactPoint
	err := row.Scan(&c.ID, &c.Name, &c.Kind, &c.SecretName, &c.Settings, &c.AllClusters, &c.Clusters, &c.TestRequestedAt, &c.LastError,
		&c.Version, &c.CreatedBy, &c.UpdatedAt, &c.Watchdog)
	return c, err
}

func contactValues(c ContactPoint) (settings, clusters []byte, err error) {
	if c.Clusters == nil {
		c.Clusters = []string{}
	}
	if settings, err = json.Marshal(c.Settings); err != nil {
		return nil, nil, err
	}
	clusters, err = json.Marshal(c.Clusters)
	return settings, clusters, err
}

func contactWritten(rows pgx.Rows, err error) (ContactPoint, error) {
	var out ContactPoint
	if err == nil {
		out, err = pgx.CollectExactlyOneRow(rows, scanContact)
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		if pg.ConstraintName == "alert_contact_points_watchdog" {
			return ContactPoint{}, ErrWatchdogExists
		}
		return ContactPoint{}, ErrContactExists
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return ContactPoint{}, ErrContactConflict
	}
	if err != nil {
		return ContactPoint{}, fmt.Errorf("write contact point: %w", err)
	}
	return out, nil
}

// ContactPoints is every contact point, the Watchdog's too; there are at most MaxContactPoints.
func (s *Store) ContactPoints(ctx context.Context) ([]ContactPoint, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+contactColumns+` FROM alert_contact_points ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("list contact points: %w", err)
	}
	out, err := pgx.CollectRows(rows, scanContact)
	if err != nil {
		return nil, fmt.Errorf("list contact points: %w", err)
	}
	return out, nil
}

// ContactPoint is one contact point.
func (s *Store) ContactPoint(ctx context.Context, id string) (ContactPoint, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+contactColumns+` FROM alert_contact_points WHERE id = $1`, id)
	if err != nil {
		return ContactPoint{}, fmt.Errorf("read contact point: %w", err)
	}
	c, err := pgx.CollectExactlyOneRow(rows, scanContact)
	if errors.Is(err, pgx.ErrNoRows) {
		return ContactPoint{}, ErrContactNotFound
	}
	if err != nil {
		return ContactPoint{}, fmt.Errorf("read contact point: %w", err)
	}
	return c, nil
}

// notifyLock puts the writes of contact points and the policy in turn: the policy's names have no foreign key.
const notifyLock = `SELECT pg_advisory_xact_lock(hashtextextended('alert_notify_settings', 0))`

func (s *Store) notifyTx(ctx context.Context, write func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, notifyLock); err != nil {
			return fmt.Errorf("lock the notification settings: %w", err)
		}
		return write(tx)
	})
}

// CreateContactPoint stores a new one while there are fewer than MaxContactPoints.
func (s *Store) CreateContactPoint(ctx context.Context, c ContactPoint) (ContactPoint, error) {
	settings, clusters, err := contactValues(c)
	if err != nil {
		return ContactPoint{}, err
	}
	var out ContactPoint
	err = s.notifyTx(ctx, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM alert_contact_points`).Scan(&n); err != nil {
			return fmt.Errorf("write contact point: %w", err)
		}
		if n >= MaxContactPoints {
			return ErrContactLimit
		}
		out, err = contactWritten(tx.Query(ctx, `INSERT INTO alert_contact_points (id, name, kind, secret_name, settings, all_clusters, clusters, created_by, watchdog)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING `+contactColumns,
			c.ID, c.Name, c.Kind, c.SecretName, settings, c.AllClusters, clusters, c.CreatedBy, c.Watchdog))
		return err
	})
	if err != nil {
		return ContactPoint{}, err
	}
	return out, nil
}

// UpdateContactPoint writes c over the version it was read at. One the policy names cannot become the Watchdog's.
func (s *Store) UpdateContactPoint(ctx context.Context, c ContactPoint) (ContactPoint, error) {
	settings, clusters, err := contactValues(c)
	if err != nil {
		return ContactPoint{}, err
	}
	var out ContactPoint
	err = s.notifyTx(ctx, func(tx pgx.Tx) error {
		if c.Watchdog {
			policy, err := readPolicy(ctx, tx)
			if err != nil {
				return err
			}
			if policy.Tree != nil && slices.Contains(policy.Tree.ContactPoints(), c.ID) {
				return ErrContactInUse
			}
		}
		out, err = contactWritten(tx.Query(ctx, `UPDATE alert_contact_points SET name=$3, kind=$4, secret_name=$5, settings=$6, all_clusters=$7, clusters=$8,
			watchdog=$9, last_error='', version=version+1, updated_at=now() WHERE id=$1 AND version=$2 RETURNING `+contactColumns,
			c.ID, c.Version, c.Name, c.Kind, c.SecretName, settings, c.AllClusters, clusters, c.Watchdog))
		if err != nil || !c.Watchdog {
			return err
		}
		// a Watchdog contact point is told of no alert any more: what it was told before would hold those rows back
		if _, err := tx.Exec(ctx, `DELETE FROM alert_notify_log WHERE contact_point_id = $1`, c.ID); err != nil {
			return fmt.Errorf("delete the send log of a watchdog contact point: %w", err)
		}
		return nil
	})
	if err != nil {
		return ContactPoint{}, err
	}
	return out, nil
}

// DeleteContactPoint deletes one the policy does not name; its send log goes with it.
func (s *Store) DeleteContactPoint(ctx context.Context, id string, version int) error {
	return s.notifyTx(ctx, func(tx pgx.Tx) error {
		policy, err := readPolicy(ctx, tx)
		if err != nil {
			return err
		}
		if policy.Tree != nil && slices.Contains(policy.Tree.ContactPoints(), id) {
			return ErrContactInUse
		}
		tag, err := tx.Exec(ctx, `DELETE FROM alert_contact_points WHERE id = $1 AND version = $2`, id, version)
		if err != nil {
			return fmt.Errorf("delete contact point: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrContactConflict
		}
		return nil
	})
}

// RequestContactTest asks the engine to send a test message.
func (s *Store) RequestContactTest(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE alert_contact_points SET test_requested_at = now() WHERE id = $1`, id)
	if err != nil {
		return fmt.Errorf("request a contact point test: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrContactNotFound
	}
	return nil
}

// Policy is the stored tree; Tree is nil and Version 0 while none was saved.
type Policy struct {
	Tree      *Route     `json:"tree"`
	Version   int        `json:"version"`
	UpdatedBy string     `json:"updated_by,omitempty"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

type queryRower interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func readPolicy(ctx context.Context, q queryRower) (Policy, error) {
	var p Policy
	err := q.QueryRow(ctx, `SELECT tree, version, updated_by, updated_at FROM alert_policies WHERE id = 1`).Scan(&p.Tree, &p.Version, &p.UpdatedBy, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Policy{}, nil
	}
	if err != nil {
		return Policy{}, fmt.Errorf("read the notification policy: %w", err)
	}
	return p, nil
}

// Policy is the notification policy.
func (s *Store) Policy(ctx context.Context) (Policy, error) { return readPolicy(ctx, s.pool) }

// PutPolicy writes the tree over the version it was read at, 0 for the first.
func (s *Store) PutPolicy(ctx context.Context, tree Route, version int, by string) (Policy, error) {
	raw, err := json.Marshal(tree)
	if err != nil {
		return Policy{}, err
	}
	var out Policy
	err = s.notifyTx(ctx, func(tx pgx.Tx) error {
		current, err := readPolicy(ctx, tx)
		if err != nil {
			return err
		}
		if current.Version != version {
			return ErrPolicyConflict
		}
		names := tree.ContactPoints()
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM alert_contact_points WHERE id = ANY($1) AND NOT watchdog AND kind <> $2`, names, KindAlertmanager).Scan(&n); err != nil {
			return fmt.Errorf("write the notification policy: %w", err)
		}
		if n != len(names) {
			return ErrPolicyContact
		}
		if _, err := tx.Exec(ctx, `INSERT INTO alert_policies (id, tree, updated_by) VALUES (1, $1, $2)
			ON CONFLICT (id) DO UPDATE SET tree = excluded.tree, updated_by = excluded.updated_by, updated_at = now(), version = alert_policies.version + 1`, raw, by); err != nil {
			return fmt.Errorf("write the notification policy: %w", err)
		}
		out, err = readPolicy(ctx, tx)
		return err
	})
	if err != nil {
		return Policy{}, err
	}
	return out, nil
}
