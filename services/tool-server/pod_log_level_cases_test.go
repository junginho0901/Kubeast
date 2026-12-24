package main

import (
	"encoding/json"
	"os"
	"testing"
)

// The dashboards' logs panel and the console's log view colour a line by the level their code reads (frontend
// `utils/logLines/logLines.ts` logLevel).
// It must give the lines of logLevel.cases.json the level the AI log summary reads from their shape (levelOf), so the
// screen and the answer say the same: the frontend's logLines.test.ts runs the same file.
func TestLogLevelCasesMatchTheScreen(t *testing.T) {
	raw, err := os.ReadFile("../../frontend/src/utils/logLines/logLevel.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Line  string `json:"line"`
		Level string `json:"level"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	names := map[int]string{levelError: "error", levelWarn: "warn", levelOther: "other"}
	for _, c := range cases {
		if got := names[levelOf(podLineShape(c.Line, true))]; got != c.Level {
			t.Errorf("%q: levelOf says %s, the screen's cases say %s", c.Line, got, c.Level)
		}
	}
}
