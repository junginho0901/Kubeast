package cluster

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
)

// lockedRow is a transaction whose clusters row holds these six columns, in refuseMovedAuth's order.
type lockedRow struct {
	pgx.Tx
	columns [6]string
}

func (l lockedRow) QueryRow(context.Context, string, ...any) pgx.Row { return l }

func (l lockedRow) Scan(dest ...any) error {
	for i, d := range dest {
		v := l.columns[i]
		*d.(**string) = &v
	}
	return nil
}

// An auth given alone is for the address its request read: another one in the locked row refuses it.
func TestAuthGivenAloneIsHeldToTheAddressRead(t *testing.T) {
	read := &StoreAddresses{Prometheus: "http://prom.example.com:9090", LogSearch: "", TraceStore: "tempo+http://tempo.example.com:3200"}
	name, cleared := "s", ""
	other := "http://other.example.com:9090"
	row := func(prom, logs, trace string) lockedRow {
		return lockedRow{columns: [6]string{prom, "", logs, "", trace, ""}}
	}
	held := row(read.Prometheus, read.LogSearch, read.TraceStore)
	for _, c := range []struct {
		what    string
		patch   MetaPatch
		row     lockedRow
		refused bool
	}{
		{"metrics, moved", MetaPatch{PrometheusAuthSecretName: &name}, row(other, "", read.TraceStore), true},
		{"logs, set meanwhile", MetaPatch{LogSearchAuthSecretName: &name}, row(read.Prometheus, "loki+http://loki.example.com:3100", read.TraceStore), true},
		{"traces, moved", MetaPatch{TraceStoreAuthSecretName: &name}, row(read.Prometheus, "", "tempo+http://other.example.com:3200"), true},
		{"the same address", MetaPatch{PrometheusAuthSecretName: &name, TraceStoreAuthSecretName: &name}, held, false},
		{"cleared", MetaPatch{PrometheusAuthSecretName: &cleared}, row(other, "", ""), false},
		{"with an address", MetaPatch{PrometheusAuthSecretName: &name, PrometheusURL: &other}, row("http://third.example.com", "", ""), false},
		{"another store moved", MetaPatch{PrometheusAuthSecretName: &name}, row(read.Prometheus, "loki+http://loki.example.com:3100", ""), false},
	} {
		c.patch.AuthGivenFor = read
		err := c.patch.refuseMovedAuth(context.Background(), c.row, "c1")
		if c.refused != errors.Is(err, ErrStoreChanged) || !c.refused && err != nil {
			t.Errorf("%s: %v", c.what, err)
		}
	}
}

// A caller that says which address it showed: another one in the locked row refuses the whole change.
func TestSeenAddressIsHeldToTheRow(t *testing.T) {
	a, b, name, empty := "http://a.example.com", "http://b.example.com", "s", ""
	row := lockedRow{columns: [6]string{a, "", "loki+" + a, "", "", ""}}
	for _, c := range []struct {
		what    string
		patch   MetaPatch
		refused bool
	}{
		{"metrics, seen another", MetaPatch{Seen: &SeenAddresses{Prometheus: &b}, PrometheusAuthSecretName: &name}, true},
		{"metrics, a new address too", MetaPatch{Seen: &SeenAddresses{Prometheus: &b}, PrometheusURL: &b, PrometheusAuthSecretName: &name}, true},
		{"logs, seen none", MetaPatch{Seen: &SeenAddresses{LogSearch: &empty}}, true},
		{"traces, seen one that is gone", MetaPatch{Seen: &SeenAddresses{TraceStore: &b}}, true},
		{"seen as held", MetaPatch{Seen: &SeenAddresses{Prometheus: &a, TraceStore: &empty}, PrometheusAuthSecretName: &name}, false},
		{"not said", MetaPatch{PrometheusURL: &a}, false},
	} {
		err := c.patch.refuseMovedAuth(context.Background(), row, "c1")
		if c.refused != errors.Is(err, ErrAddressChanged) || !c.refused && err != nil {
			t.Errorf("%s: %v", c.what, err)
		}
	}
}
