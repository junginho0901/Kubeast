package main

import (
	"os"
	"strings"
	"testing"
)

// main.go gives the Resource Graph the reading of the memory: without this line a second large graph is always started,
// and the tests of the place give their own reading.
func TestMainWiresTheMemoryReadingOfTheResourceGraph(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	if want := "k8s.GraphMemoryFrom(ws.HeldAndLimit)"; !strings.Contains(string(src), want) {
		t.Errorf("main.go does not wire %q", want)
	}
}
