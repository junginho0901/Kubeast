package grafana

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

// addStored writes a stored dashboard that is not there yet. One already kept is never written again: the point of it is
// that the importer of its day made it.
func addStored(path string, b []byte) error {
	have, err := os.ReadFile(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return os.WriteFile(path, b, 0o644)
	case err != nil:
		return err
	case !bytes.Equal(have, b):
		return fmt.Errorf("%s is kept differently; a kept dashboard is not changed", path)
	}
	return nil
}

func storedBytes(t *testing.T, source []byte) []byte {
	t.Helper()
	d, _, err := ImportWith(t.Context(), source, nil)
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(asStored(t, d))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := json.Indent(&out, b, "", " "); err != nil {
		t.Fatal(err)
	}
	out.WriteByte('\n')
	return out.Bytes()
}

// TestSavedLookWrite writes the exports of testdata/saved-look/ again, only when asked (see saved_look_test.go). With
// KUBEAST_ADD_SAVED_LOOK=1 it first writes the stored dashboards that are not there yet.
func TestSavedLookWrite(t *testing.T) {
	adding := os.Getenv("KUBEAST_ADD_SAVED_LOOK") == "1"
	if !adding && os.Getenv("KUBEAST_WRITE_SAVED_LOOK") != "1" {
		t.Skip("set KUBEAST_WRITE_SAVED_LOOK=1 to write the exports again")
	}
	if adding {
		for name, source := range savedSources {
			path := filepath.Join(savedLookDir, name+".stored.json")
			if _, err := os.Stat(path); err == nil {
				continue
			}
			if err := addStored(path, storedBytes(t, source(t))); err != nil {
				t.Fatal(err)
			}
		}
	}
	// from the files as kept, as the comparing tests read them
	for _, name := range savedNames() {
		for file, b := range savedExports(t, name, readStored(t, name)) {
			if err := os.WriteFile(filepath.Join(savedLookDir, file), b, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestSavedLook_AKeptDashboardIsNotWrittenAgain(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.stored.json")
	if err := addStored(path, []byte("{}\n")); err != nil {
		t.Fatal(err)
	}
	if err := addStored(path, []byte("{}\n")); err != nil {
		t.Fatalf("the same bytes: %v", err)
	}
	if err := addStored(path, []byte(`{"a":1}`)); err == nil {
		t.Fatal("a kept dashboard was changed")
	}
	if got := mustRead(t, path); string(got) != "{}\n" {
		t.Fatalf("a kept dashboard reads %q", got)
	}
}
