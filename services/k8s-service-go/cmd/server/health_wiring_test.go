package main

import (
	"os"
	"strings"
	"testing"
)

// Deferred calls run last first, and the lock's Close waits for a call in progress: main.go must defer the health
// checker's cancel after the Close, or a database that stopped answering holds the exit for that call's full timeouts.
func TestMainStopsTheHealthCheckerBeforeClosingItsLock(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	closes, cancels := strings.Index(string(src), "defer healthLock.Close()"), strings.Index(string(src), "defer hcCancel()")
	if closes < 0 || cancels < 0 || cancels < closes {
		t.Errorf("main.go: defer healthLock.Close() at %d, defer hcCancel() at %d: want the cancel deferred after the Close", closes, cancels)
	}
}
