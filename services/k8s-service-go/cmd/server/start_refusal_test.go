package main

import (
	"bufio"
	"os"
	"os/exec"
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
	cmd.Env = append([]string{"KUBEAST_TEST_SERVER_PROCESS=1", "REDIS_HOST=", "DATABASE_URL=postgresql://kubeast:x@127.0.0.1:1/kubeast"}, env...)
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

func TestAnInternalTokenUnder32BytesStopsTheStart(t *testing.T) {
	short := strings.Repeat("zq", 10)
	for _, debug := range []string{"DEBUG=false", "DEBUG=true"} {
		lines, refused := startServer(t, "", debug, "INTERNAL_API_TOKEN="+short)
		log := strings.Join(lines, "\n")
		if !refused {
			t.Fatalf("%s: the server did not stop by itself:\n%s", debug, log)
		}
		first := strings.Join(lines[:min(len(lines), 3)], "\n")
		for _, text := range []string{"invalid INTERNAL_API_TOKEN", "INTERNAL_API_TOKEN is 20 bytes", "32 bytes or more"} {
			if !strings.Contains(first, text) {
				t.Errorf("%s: the first three lines do not say %q:\n%s", debug, text, log)
			}
		}
		if strings.Contains(log, short) || strings.Contains(log, "database") {
			t.Errorf("%s: the log holds the value, or the start went on to the database:\n%s", debug, log)
		}
	}
}

// The chart's token is 40 characters, install-docker.sh's 64.
func TestAnInternalTokenOf32BytesOrMoreStarts(t *testing.T) {
	const database = `"database session limits"`
	for _, n := range []int{32, 40, 64} {
		lines, refused := startServer(t, database, "INTERNAL_API_TOKEN="+strings.Repeat("t", n))
		if log := strings.Join(lines, "\n"); refused || !strings.Contains(log, database) {
			t.Errorf("a %d-byte token:\n%s", n, log)
		}
	}
}
