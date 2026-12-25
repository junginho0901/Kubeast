package storeurl

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// The address a name resolves to is checked before the connection is made.
func TestRuleChecksTheResolvedAddress(t *testing.T) {
	var accepted atomic.Int32
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	srv.Config.ConnState = func(_ net.Conn, s http.ConnState) {
		if s == http.StateNew {
			accepted.Add(1)
		}
	}
	srv.Start()
	defer srv.Close()
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	// localhost is a name that resolves to loopback.
	named := Rule{Setting: "a.list"}
	conn, err := named.Dial(context.Background(), "tcp", net.JoinHostPort("localhost", port))
	if err == nil {
		conn.Close()
	}
	var refused Refusal
	if !errors.As(err, &refused) || !strings.Contains(refused.Error(), "a.list") || accepted.Load() != 0 {
		t.Fatalf("error %v, %d accepted", err, accepted.Load())
	}
}

func TestRuleOfTheInstaller(t *testing.T) {
	var got atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { got.Add(1) }))
	defer srv.Close()
	get := func(r Rule) error {
		resp, err := (&http.Client{Transport: r.Transport()}).Get(srv.URL)
		if err == nil {
			resp.Body.Close()
		}
		return err
	}
	if err := get(Rule{Installer: true}); err != nil || got.Load() != 1 {
		t.Fatalf("installer: %v, %d requests", err, got.Load())
	}
	if err := get(Rule{Setting: "a.list"}); err == nil || got.Load() != 1 {
		t.Fatalf("no list: %v, %d requests", err, got.Load())
	}
	if err := get(Rule{Setting: "a.list", Allowed: func() []string { return []string{"127.0.0.1"} }}); err != nil || got.Load() != 2 {
		t.Fatalf("listed: %v, %d requests", err, got.Load())
	}
	for _, host := range []string{"metadata.google.internal", "Metadata.", "169.254.169.254", "::ffff:169.254.169.254", "fd00:ec2::254"} {
		if err := (Rule{Installer: true}).CheckHost(host); !errors.Is(err, errMetadata) {
			t.Errorf("installer, %s: %v", host, err)
		}
	}
	if _, err := (Rule{Installer: true}).Dial(context.Background(), "tcp", "169.254.169.254:80"); !errors.Is(err, errMetadata) {
		t.Errorf("installer dial: %v", err)
	}
}

// Transport checks again when it connects: a host that leaves the list after the check of it as written is refused.
func TestRuleTransportChecksWhenItConnects(t *testing.T) {
	var got atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { got.Add(1) }))
	defer srv.Close()
	var asked atomic.Int32
	rule := Rule{Setting: "a.list", Allowed: func() []string {
		if asked.Add(1) == 1 {
			return []string{"127.0.0.1"}
		}
		return nil
	}}
	resp, err := (&http.Client{Transport: rule.Transport()}).Get(srv.URL)
	if err == nil {
		resp.Body.Close()
	}
	var refused Refusal
	if !errors.As(err, &refused) || got.Load() != 0 {
		t.Fatalf("error %v, %d requests", err, got.Load())
	}
}

func TestRuleTransportKeepsTheProxy(t *testing.T) {
	transport := Rule{Installer: true}.Transport().(checkedTransport)
	if transport.next.(*http.Transport).Proxy == nil {
		t.Fatal("no proxy")
	}
}
