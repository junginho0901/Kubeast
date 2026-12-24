// Package registercode is the state of the one-time codes of the command-line cluster registration: a code is made by
// a signed-in person in the Register cluster window, the command-line tool sends the kubeconfig of the cluster with it,
// and the same window registers the cluster with it. Only the SHA-256 of a code is kept.
package registercode

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Prefix starts every code.
const Prefix = "kbr_"

// Header is the request header a code travels in, never the URL: an address is kept in logs and histories.
const Header = "X-Kubeast-Register-Code"

// SecretKey is the key of the secret that keeps the kubeconfig the tool sent.
const SecretKey = "kubeconfig"

// A code goes through these states. waiting: made, nothing sent. received: the tool sent a kubeconfig, which is in the
// secret store. registering: a registration with it is under way. registered: the cluster is registered, the code is
// used. failed: the registration did not go through, the kubeconfig is gone and the tool may send one again until the
// code expires.
const (
	StateWaiting     = "waiting"
	StateReceived    = "received"
	StateRegistering = "registering"
	StateRegistered  = "registered"
	StateFailed      = "failed"
)

// MaxReceives is how many kubeconfigs one code takes: a failed registration lets the same code take another, and a code
// that leaked must not be a way to try without end. Receive refuses the next one.
const MaxReceives = 3

// codeBytes is the randomness of a code: 256 bits.
const codeBytes = 32

// ErrNotFound is a code or a row nobody made.
var ErrNotFound = errors.New("register code not found")

// Row is one code as the database keeps it, without the code.
type Row struct {
	ID          string
	DisplayName string
	CreatedByID string
	CreatedBy   string
	CreatedAt   time.Time
	ExpiresAt   time.Time
	State       string
	ServerHost  string
	SecretName  string
	ClusterID   string
	// ReadProxyYAML is what the tool applies after the registration (the Read-proxy Role and RoleBinding of the store
	// Services the registered cluster has).
	ReadProxyYAML string
	Failure       string
	// Receives is how many kubeconfigs the code has taken (a failed registration lets it take another).
	Receives int
}

// Expired says whether the code can no longer be used at now. A registered code is used up rather than expired.
func (r Row) Expired(now time.Time) bool { return !now.Before(r.ExpiresAt) }

// New makes a code and the hash that is kept in its place.
func New() (code string, hash []byte, err error) {
	b := make([]byte, codeBytes)
	if _, err := rand.Read(b); err != nil {
		return "", nil, err
	}
	code = Prefix + base64.RawURLEncoding.EncodeToString(b)
	return code, Hash(code), nil
}

// Hash is what is kept of a code.
func Hash(code string) []byte {
	sum := sha256.Sum256([]byte(code))
	return sum[:]
}

// WellFormed says whether text can be a code made by New, so a request with anything else asks the database nothing.
func WellFormed(code string) bool {
	rest, ok := strings.CutPrefix(code, Prefix)
	if !ok || len(rest) != base64.RawURLEncoding.EncodedLen(codeBytes) {
		return false
	}
	for _, c := range rest {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_':
		default:
			return false
		}
	}
	return true
}

// SecretName is the name of the secret that keeps the kubeconfig the tool sent for the code with id. Each attempt has
// a name of its own (suffix), so of two tools that race the one that loses deletes its own secret and never the winner's.
func SecretName(id string) string { return "cluster-register-code-" + id }

// AttemptSecretName is SecretName with a random suffix, one per kubeconfig sent.
func AttemptSecretName(id string) string {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return fmt.Sprintf("%s-%x", SecretName(id), b)
}

// Store is what the handlers and the sweep use of the database. Each change of the state is one conditional statement,
// so of two requests that race one gets it (the bool).
type Store interface {
	Create(ctx context.Context, row Row, hash []byte) error
	Delete(ctx context.Context, id string) error
	ByHash(ctx context.Context, hash []byte) (Row, error)
	ByID(ctx context.Context, id string) (Row, error)
	// CountActive is the codes a person made that are neither expired nor registered.
	CountActive(ctx context.Context, createdByID string, now time.Time) (int, error)
	// Receive moves waiting or failed to received and names the secret and the host; false when the code is in another
	// state or expired.
	Receive(ctx context.Context, id, secretName, serverHost string, now time.Time) (bool, error)
	// Unreceive undoes Receive when its audit row could not be written: back to waiting, the secret and host forgotten.
	// false when the code has moved on (a registration claimed it), whose secret is then that registration's to delete.
	Unreceive(ctx context.Context, id, secretName string) (bool, error)
	// Claim moves received to registering.
	Claim(ctx context.Context, id string, now time.Time) (bool, error)
	// Unclaim moves registering back to received, when the registration could not start.
	Unclaim(ctx context.Context, id string) error
	// Registered moves registering to registered. secretGone says the kubeconfig's secret was deleted.
	Registered(ctx context.Context, id, clusterID, readProxyYAML string, secretGone bool) error
	// Failed moves registering to failed with the reason shown to the tool. secretGone as in Registered.
	Failed(ctx context.Context, id, reason string, secretGone bool) error
	// Sweep deletes, at now, the secrets of expired codes (named to deleteSecret, which a secret already gone passes)
	// and the rows that expired more than Keep ago.
	Sweep(ctx context.Context, now time.Time, deleteSecret func(ctx context.Context, name string) error) (secrets int, rows int64, err error)
}

// Keep is how long a row stays after its code expired, for the tool's last status read.
const Keep = 24 * time.Hour
