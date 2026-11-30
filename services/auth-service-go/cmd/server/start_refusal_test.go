package main

import (
	"bufio"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestServerProcess is the server itself, in the process startServer makes.
func TestServerProcess(t *testing.T) {
	if os.Getenv("KUBEAST_TEST_SERVER_PROCESS") != "1" {
		t.Skip("started by startServer")
	}
	os.Args = os.Args[:1]
	main()
}

// startServer starts the server in a process of its own, with no database behind it, and gives the lines it logged until
// it ended or wrote one holding until, and whether it ended by itself with a failure.
func startServer(t *testing.T, until string, env ...string) (lines []string, refused bool) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestServerProcess$")
	cmd.Env = append([]string{"KUBEAST_TEST_SERVER_PROCESS=1", "DEBUG=false", "DATABASE_URL=postgresql://kubeast:x@127.0.0.1:1/kubeast"}, env...)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	limit := time.AfterFunc(20*time.Second, func() { _ = cmd.Process.Kill() })
	defer limit.Stop()
	killed := false
	for sc := bufio.NewScanner(out); sc.Scan(); {
		lines = append(lines, sc.Text())
		if until != "" && strings.Contains(sc.Text(), until) {
			killed = true
			_ = cmd.Process.Kill()
			break
		}
	}
	_ = cmd.Wait()
	return lines, !killed && cmd.ProcessState.ExitCode() == 1
}

// signingKeyDir makes a key directory holding an RSA key of bits, and gives the key file's text too.
func signingKeyDir(t *testing.T, bits int) (dir, text string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatal(err)
	}
	b := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	dir = t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "jwt_private.pem"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	return dir, string(b)
}

// refusalWithin gives the first lines of a start that has to say text there.
func refusalWithin(t *testing.T, lines []string, refused bool, texts ...string) {
	t.Helper()
	log := strings.Join(lines, "\n")
	if !refused {
		t.Fatalf("the server did not stop by itself:\n%s", log)
	}
	first := strings.Join(lines[:min(len(lines), 3)], "\n")
	for _, text := range texts {
		if !strings.Contains(first, text) {
			t.Errorf("the first three lines do not say %q:\n%s", text, log)
		}
	}
	if strings.Contains(log, "database") {
		t.Errorf("the start went on to the database:\n%s", log)
	}
}

func TestASigningKeyUnder2048BitsStopsTheStartBeforeTheDatabase(t *testing.T) {
	dir, text := signingKeyDir(t, 1024)
	lines, refused := startServer(t, "", "KEY_DIR="+dir, "INTERNAL_API_TOKEN="+strings.Repeat("t", 40))
	refusalWithin(t, lines, refused, "failed to initialize JWT manager", "jwt_private.pem is a 1024-bit RSA key", "2048 bits or more")
	for _, l := range strings.Split(strings.TrimSpace(text), "\n") {
		if strings.Contains(strings.Join(lines, "\n"), l) {
			t.Fatal("the log holds a line of the key file")
		}
	}
}

func TestAnInternalTokenUnder32BytesStopsTheStartBeforeTheDatabase(t *testing.T) {
	dir, _ := signingKeyDir(t, 2048)
	short := strings.Repeat("zq", 10)
	lines, refused := startServer(t, "", "KEY_DIR="+dir, "INTERNAL_API_TOKEN="+short)
	refusalWithin(t, lines, refused, "invalid configuration", "INTERNAL_API_TOKEN is 20 bytes", "32 bytes or more")
	if strings.Contains(strings.Join(lines, "\n"), short) {
		t.Fatal("the log holds the value")
	}
}

// The chart's token is 40 characters and the key auth-service makes is 2048 bits: with an empty key directory the start
// makes its key and goes on to the database, and the migrations alone, which have no key mounted, go on without one.
func TestAStartWithLongEnoughValuesGoesOnToTheDatabase(t *testing.T) {
	const database = `"database session limits"`
	token := "INTERNAL_API_TOKEN=" + strings.Repeat("t", 40)
	dir := t.TempDir()
	lines, refused := startServer(t, database, "KEY_DIR="+dir, token)
	log := strings.Join(lines, "\n")
	if refused || !strings.Contains(log, "JWT keys loaded") || !strings.Contains(log, database) {
		t.Errorf("a start with no key file yet:\n%s", log)
	}
	if _, err := os.Stat(filepath.Join(dir, "jwt_private.pem")); err != nil {
		t.Errorf("no key was made: %v", err)
	}
	none := filepath.Join(t.TempDir(), "none")
	lines, refused = startServer(t, database, "MIGRATE_ONLY=true", "KEY_DIR="+none, token)
	log = strings.Join(lines, "\n")
	if refused || strings.Contains(log, "JWT") || !strings.Contains(log, database) {
		t.Errorf("a run of the migrations alone:\n%s", log)
	}
	if _, err := os.Stat(none); !os.IsNotExist(err) {
		t.Errorf("the migrations made a key directory: %v", err)
	}
}
