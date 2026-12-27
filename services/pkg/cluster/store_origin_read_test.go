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
