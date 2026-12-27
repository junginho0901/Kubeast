package main

import (
	"context"
	"strings"
	"testing"
)

// An answer past the output cap is cut holding one of the places for big answers, and gives it back.
func TestACutAnswerIsMaskedHoldingABigAnswerPlace(t *testing.T) {
	saved := outputMaxBytes
	outputMaxBytes = 64
	t.Cleanup(func() { outputMaxBytes = saved })
	long := strings.Repeat("word ", 40)
	fakeKubectl(t, func(args []string) (string, error) {
		if args[1] == "namespaces" {
			return "short", nil
		}
		return long, nil
	})
	var releases []func()
	for i := 0; i < bigAnswerSlots.Cap(); i++ {
		release, err := bigAnswerSlots.Take(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}
	free := func() {
		for _, release := range releases {
			release()
		}
		releases = nil
	}
	defer free()
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	for name, run := range map[string]func() (string, error){
		"run":        func() (string, error) { return runKubectl(gone, bearer(), "get", "pods") },
		"with input": func() (string, error) { return runKubectlWithInput(gone, bearer(), "x", "diff", "pods") },
	} {
		if out, err := run(); err == nil || !strings.Contains(err.Error(), "busy") {
			t.Errorf("%s with every place taken: %q, %v", name, out, err)
		}
	}
	// an answer under the cap asks for none
	if out, err := runKubectl(gone, bearer(), "get", "namespaces"); err != nil || out != "short" {
		t.Errorf("short: %q, %v", out, err)
	}
	free()
	for i := 0; i <= bigAnswerSlots.Cap(); i++ {
		if _, err := runKubectl(context.Background(), bearer(), "get", "pods"); err != nil {
			t.Fatal(err)
		}
	}
	if in := bigAnswerSlots.InUse(); in != 0 {
		t.Errorf("%d places still held", in)
	}
}
