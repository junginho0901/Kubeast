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
	if os.Getenv("KUBEAST_TEST_JQ_CHILD") == "1" {
		os.Args = append(os.Args, jqWorkerArg)
	}
	main()
}

// startServer starts the server in a process of its own and gives the lines it logged until it ended or wrote one
// holding until, and whether it ended by itself with a failure.
func startServer(t *testing.T, until string, env ...string) (lines []string, refused bool) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestServerProcess$")
	cmd.Env = append([]string{"KUBEAST_TEST_SERVER_PROCESS=1", "PORT=0", "TOOL_SERVER_KUBECTL_PROXY=false"}, env...)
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

func TestASharedSecretUnder32BytesIsTheFirstLineOfTheStart(t *testing.T) {
	short, long := strings.Repeat("zq", 10), strings.Repeat("k", 40)
	for name, env := range map[string][]string{
		"AI_APPROVAL_SECRET": {"AI_APPROVAL_SECRET=" + short, "INTERNAL_API_TOKEN=" + long},
		"INTERNAL_API_TOKEN": {"AI_APPROVAL_SECRET=" + long, "INTERNAL_API_TOKEN=" + short},
	} {
		lines, refused := startServer(t, "", env...)
		log := strings.Join(lines, "\n")
		if !refused || len(lines) == 0 {
			t.Fatalf("%s: the server did not stop by itself:\n%s", name, log)
		}
		if want := name + " is 20 bytes"; !strings.Contains(lines[0], "invalid shared secret") || !strings.Contains(lines[0], want) {
			t.Errorf("the first line does not say %q:\n%s", want, log)
		}
		if strings.Contains(log, short) {
			t.Errorf("%s: the log holds the value", name)
		}
	}
}

// The chart's secrets are 40 characters, install-docker.sh's 64.
func TestSharedSecretsLongEnoughStartTheServer(t *testing.T) {
	const listening = "tool-server listening"
	lines, refused := startServer(t, listening, "AI_APPROVAL_SECRET="+strings.Repeat("a", 64), "INTERNAL_API_TOKEN="+strings.Repeat("b", 40))
	if log := strings.Join(lines, "\n"); refused || !strings.Contains(log, listening) {
		t.Errorf("the server did not start:\n%s", log)
	}
}
