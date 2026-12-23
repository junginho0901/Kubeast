package grafana

import (
	"encoding/json"
	"errors"
	"runtime"
	"strings"
	"testing"
)

// allocated is the bytes fn allocates in all.
func allocated(fn func()) uint64 {
	var a, b runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&a)
	fn()
	runtime.ReadMemStats(&b)
	return b.TotalAlloc - a.TotalAlloc
}

// repeatedInputs is a file of at most some 64 KiB whose constants are written into its strings far more often than a
// stored dashboard holds: inputs names, each value 1000 four-byte runes, used in panels panels of uses uses each.
func repeatedInputs(t *testing.T, inputs, panels, uses int) []byte {
	t.Helper()
	var list []any
	var all string
	for i := range inputs {
		name := "A" + strings.Repeat("x", i)
		list = append(list, map[string]any{"type": "constant", "name": name, "value": strings.Repeat("\U0001F600", MaxInputValueRunes)})
		all += "${" + name + "}"
	}
	var ps []any
	for i := range panels {
		ps = append(ps, map[string]any{"type": "text", "id": i + 1, "title": strings.Repeat(all, uses),
			"options": map[string]any{"nested": []any{map[string]any{"content": all}}}})
	}
	b, err := json.Marshal(map[string]any{"title": "x", "schemaVersion": 39, "__inputs": list, "panels": ps})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Filling constants stops before the result passes what a stored dashboard may hold, whether one string repeats one
// input, many strings (nested too) do, or many inputs are used; what it allocates stays near the file's own size.
func TestFillingInputsIsBoundedByWhatADashboardHolds(t *testing.T) {
	for name, raw := range map[string][]byte{
		"one string":     repeatedInputs(t, 1, 1, 15000),
		"many strings":   repeatedInputs(t, 1, 300, 20),
		"several inputs": repeatedInputs(t, 10, 20, 20),
	} {
		var err error
		n := allocated(func() { _, _, err = fillInputs(raw, nil) })
		t.Logf("%s: a file of %d bytes allocated %d bytes", name, len(raw), n)
		var tooLarge *TooLargeError
		if !errors.As(err, &tooLarge) {
			t.Errorf("%s: err = %v, want a *TooLargeError", name, err)
		}
		if n > 32<<20 {
			t.Errorf("%s: allocated %d bytes for a file of %d", name, n, len(raw))
		}
	}
}

// A file within the bound is filled as before.
func TestFillingInputsWithinTheBound(t *testing.T) {
	out, infos, err := fillInputs(repeatedInputs(t, 2, 3, 2), map[string]string{"A": `<"&>`})
	if err != nil || len(infos) != 2 || !strings.Contains(string(out), `<\"&>`) || strings.Contains(string(out), "${A}") {
		t.Fatalf("err = %v, infos = %d, out = %.200s", err, len(infos), out)
	}
}
