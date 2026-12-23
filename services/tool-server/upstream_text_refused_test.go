package main

import (
	"strings"
	"testing"
)

// kubectl's line for an API server that did not answer holds the server's address; the reason stays, the address does not.
func TestKubectlRefusedLineNamesNoServerAddress(t *testing.T) {
	err := kubectlFailed("The connection to the server 10.1.2.3:6443 was refused - did you specify the right host or port?")
	want := "kubectl failed: The connection to the server was refused - did you specify the right host or port?"
	if err.Error() != want {
		t.Errorf("got %q, want %q", err.Error(), want)
	}
	if strings.Contains(err.Error(), "10.1.2.3") {
		t.Errorf("address left in %q", err)
	}
	// data a command printed stays as it was
	data := kubectlFailed("pod/web The connection to the server x is a log line\nUnable to connect to the server: dial tcp 10.1.2.3:6443: i/o timeout")
	if !strings.Contains(data.Error(), "pod/web The connection to the server x is a log line") || strings.Contains(data.Error(), "10.1.2.3") {
		t.Errorf("%q", data)
	}
}
