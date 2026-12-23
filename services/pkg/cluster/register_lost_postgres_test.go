package cluster

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"net"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// cutProxy passes connections to a PostgreSQL server; once armed, the connection that sends a commit is closed on the
// client's side as the statement goes on to the server, so the answer is lost while the server stores the row.
type cutProxy struct {
	listener net.Listener
	server   string
	armed    atomic.Bool
	mu       sync.Mutex
	conns    []net.Conn
}

func newCutProxy(t *testing.T, server string) *cutProxy {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &cutProxy{listener: l, server: server}
	t.Cleanup(func() {
		l.Close()
		p.mu.Lock()
		defer p.mu.Unlock()
		for _, c := range p.conns {
			c.Close()
		}
	})
	go p.serve()
	return p
}

func (p *cutProxy) serve() {
	for {
		client, err := p.listener.Accept()
		if err != nil {
			return
		}
		server, err := net.Dial("tcp", p.server)
		if err != nil {
			client.Close()
			continue
		}
		p.mu.Lock()
		p.conns = append(p.conns, client, server)
		p.mu.Unlock()
		go func() { // server to client
			buf := make([]byte, 32<<10)
			for {
				n, err := server.Read(buf)
				if n > 0 {
					_, _ = client.Write(buf[:n])
				}
				if err != nil {
					client.Close()
					return
				}
			}
		}()
		go func() { // client to server
			buf := make([]byte, 32<<10)
			for {
				n, err := client.Read(buf)
				// pgx asks the server to cancel what a broken connection ran; on a network that dropped, that is lost too.
				if n == 16 && binary.BigEndian.Uint32(buf[4:8]) == 80877102 {
					client.Close()
					server.Close()
					return
				}
				if n > 0 {
					_, _ = server.Write(buf[:n])
					if bytes.Contains(buf[:n], []byte("commit\x00")) && p.armed.CompareAndSwap(true, false) {
						client.Close() // the server's side stays, so the commit runs to its end
						return
					}
				}
				if err != nil {
					server.Close()
					return
				}
			}
		}()
	}
}

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): the connection drops while the
// commit is being stored. The outcome is unknown and the Secret stays, so the row that turns up has it.
func TestPostgres_CommitAnswerLostKeepsTheSecret(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		CREATE FUNCTION slow_cluster() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NULL; END $$;
		CREATE CONSTRAINT TRIGGER slow_cluster AFTER INSERT ON clusters DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW EXECUTE FUNCTION slow_cluster()`); err != nil {
		t.Fatalf("trigger: %v", err)
	}
	config := pool.Config()
	proxy := newCutProxy(t, net.JoinHostPort(config.ConnConfig.Host, strconv.Itoa(int(config.ConnConfig.Port))))
	through := config.Copy()
	through.ConnConfig.Host = "127.0.0.1"
	through.ConnConfig.Port = uint16(proxy.listener.Addr().(*net.TCPAddr).Port)
	through.ConnConfig.TLSConfig, through.ConnConfig.Fallbacks = nil, nil
	cut, err := pgxpool.NewWithConfig(ctx, through)
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	defer cut.Close()

	secrets := &secretMap{onWrite: func() { proxy.armed.Store(true) }}
	_, err = NewPostgresRegistry(cut, nil).AddExternal(ctx, "Prod", "first", "", "", "me", secrets)
	if !errors.Is(err, ErrOutcomeUnknown) {
		t.Fatalf("err = %v, want ErrOutcomeUnknown", err)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if ok, _ := r.exists(ctx, "prod"); ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the row the server was storing never turned up: the test lost nothing")
		}
	}
	if v, ok := secrets.get(SecretName("prod")); !ok || v != "first" {
		t.Errorf("the saved row has no Secret (held %t, %q)", ok, v)
	}
}

// The caller leaving as the row is being stored does not end the registration.
func TestPostgres_CallerLeavingDuringCommitStillRegisters(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	secrets := &secretMap{onWrite: cancel}
	if _, err := r.AddExternal(ctx, "Prod", "first", "", "", "me", secrets); err != nil {
		t.Fatalf("AddExternal: %v", err)
	}
	if ok, err := r.exists(context.Background(), "prod"); !ok || err != nil {
		t.Errorf("row exists %t (%v), want the row", ok, err)
	}
}
