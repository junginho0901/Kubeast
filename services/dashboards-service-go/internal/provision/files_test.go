package provision

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

func put(t *testing.T, path string, content []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}
}

func link(t *testing.T, target, at string) {
	t.Helper()
	if err := os.Symlink(target, at); err != nil {
		t.Fatal(err)
	}
}

func names(entries []entry) (out []string) {
	for _, e := range entries {
		out = append(out, e.configMap+"/"+e.name)
	}
	return out
}

// kubeletFolder lays out a folder as the kubelet mounts a ConfigMap: ..<time>/files, ..data linking it and a link per file.
func kubeletFolder(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		put(t, filepath.Join(dir, "..2026_01", name), []byte(content))
	}
	link(t, "..2026_01", filepath.Join(dir, "..data"))
	for name := range files {
		link(t, filepath.Join("..data", name), filepath.Join(dir, name))
	}
}

func TestAMountedFolderGivesEachFileOnce(t *testing.T) {
	root := t.TempDir()
	kubeletFolder(t, filepath.Join(root, "platform", "one"), map[string]string{"b.dashboard.json": "B", "a.dashboard.json": "A", "readme": "x"})
	put(t, filepath.Join(root, "platform", "two", "a.dashboard.json"), []byte("A2"))
	put(t, filepath.Join(root, "platform", "two", "deeper", "c.dashboard.json"), []byte("C"))
	s := Source{Name: "platform", ConfigMaps: []string{"one", "two"}}
	files, ignored, err := list(root, s)
	if err != nil || ignored != 1 || !slices.Equal(names(files), []string{"one/a.dashboard.json", "one/b.dashboard.json", "two/a.dashboard.json"}) {
		t.Fatalf("%v %d %v", names(files), ignored, err)
	}
	if b, err := read(filepath.Join(root, "platform", "one"), "b.dashboard.json"); err != nil || string(b) != "B" {
		t.Fatalf("%q %v", b, err)
	}
	if _, _, err := list(root, Source{Name: "platform", ConfigMaps: []string{"gone"}}); err == nil {
		t.Fatal("a folder that is not there is no empty folder")
	}
}

func TestAFileThatIsNotOneIsRefusedWithoutWaiting(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "s", "cm")
	put(t, filepath.Join(root, "secret"), []byte("outside"))
	put(t, filepath.Join(dir, "large.dashboard.json"), []byte(strings.Repeat("x", maxBytes+1)))
	put(t, filepath.Join(dir, "full.dashboard.json"), []byte(strings.Repeat("x", maxBytes)))
	link(t, filepath.Join("..", "..", "secret"), filepath.Join(dir, "up.dashboard.json"))
	link(t, filepath.Join(root, "secret"), filepath.Join(dir, "absolute.dashboard.json"))
	link(t, "gone", filepath.Join(dir, "dangling.dashboard.json"))
	if err := syscall.Mkfifo(filepath.Join(dir, "pipe.dashboard.json"), 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for _, name := range []string{"large", "up", "absolute", "dangling", "pipe"} {
			if b, err := read(dir, name+".dashboard.json"); err == nil {
				t.Errorf("%s was read: %d bytes", name, len(b))
			} else if strings.Contains(err.Error(), root) {
				t.Errorf("%s: the failure names the path: %v", name, err)
			}
		}
		if b, err := read(dir, "full.dashboard.json"); err != nil || len(b) != maxBytes {
			t.Errorf("a file of the cap: %d %v", len(b), err)
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("a read waits")
	}
}

type lying struct {
	*os.Root
	size  int64
	opens int
}

type sized struct {
	fs.FileInfo
	size int64
}

func (s sized) Size() int64 { return s.size }

func (l *lying) Stat(name string) (fs.FileInfo, error) {
	info, err := l.Root.Stat(name)
	if err != nil {
		return nil, err
	}
	return sized{info, l.size}, nil
}

func (l *lying) OpenFile(name string, flag int, perm fs.FileMode) (*os.File, error) {
	l.opens++
	return l.Root.OpenFile(name, flag, perm)
}

func TestALargeFileIsNotOpenedAndAGrownOneIsNotReadPastTheCap(t *testing.T) {
	dir := t.TempDir()
	put(t, filepath.Join(dir, "f"), []byte(strings.Repeat("x", 2*maxBytes)))
	r, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()
	large := &lying{Root: r, size: 3 << 30}
	if _, err := readIn(large, "f"); !errors.Is(err, errTooLarge) || large.opens != 0 {
		t.Fatalf("%v, opened %d times", err, large.opens)
	}
	grown := &lying{Root: r, size: 1}
	if b, err := readIn(grown, "f"); !errors.Is(err, errTooLarge) || b != nil || grown.opens != 1 {
		t.Fatalf("%d %v", len(b), err)
	}
}

func TestOnlySoManyFilesAndEntriesAreTaken(t *testing.T) {
	root := t.TempDir()
	for i := range maxFiles + 1 {
		put(t, filepath.Join(root, "s", "cm", fmt.Sprintf("%04d.dashboard.json", i)), []byte("{}"))
	}
	s := Source{Name: "s", ConfigMaps: []string{"cm"}}
	files, _, err := list(root, s)
	if err != nil || len(files) != maxFiles+1 || files[maxFiles-1].past || !files[maxFiles].past {
		t.Fatalf("%d %v", len(files), err)
	}
	for i := range maxEntries {
		put(t, filepath.Join(root, "s", "cm", fmt.Sprintf("other-%04d", i)), nil)
	}
	if _, _, err := list(root, s); err == nil {
		t.Fatal("a folder past the entries was listed")
	}
}

func TestTheSettingsOfTheSources(t *testing.T) {
	got, err := ParseSources(`[{"name":"platform","configMaps":["a","b.c"]},{"name":"t","configMaps":["a"],"visibility":"team","teams":[3]}]`)
	if err != nil || len(got) != 2 || got[0].Visibility != "shared" || got[1].Teams[0] != 3 {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err := ParseSources("  "); err != nil || got != nil {
		t.Fatalf("%v %v", got, err)
	}
	one := func(rest string) string { return `[{"name":"a","configMaps":["c"]` + rest + `}]` }
	for _, bad := range []string{`{`, `{}`, `[]`, `null`, one(`,"other":1`), one(``) + `[]`,
		`[{"name":"A","configMaps":["c"]}]`, `[{"name":"../x","configMaps":["c"]}]`, `[{"name":"a","configMaps":[]}]`,
		`[{"name":"a","configMaps":["../c"]}]`, `[{"name":"a","configMaps":["c","c"]}]`,
		`[{"name":"a","configMaps":["c"]},{"name":"a","configMaps":["d"]}]`,
		one(`,"visibility":"private"`), one(`,"teams":[1]`), one(`,"visibility":"team"`), one(`,"visibility":"team","teams":[0]`),
		`[{"name":"a","configMaps":["1","2","3","4","5","6","7","8","9","10","11"]},{"name":"b","configMaps":["1","2","3","4","5","6","7","8","9","10"]}]`,
	} {
		if _, err := ParseSources(bad); err == nil {
			t.Errorf("taken: %s", bad)
		}
	}
	for _, minutes := range []int{-1, 1, 9} {
		if _, err := Reconcile(minutes); err == nil {
			t.Errorf("reconcile %d taken", minutes)
		}
	}
	if d, err := Reconcile(10); err != nil || d != 10*time.Minute {
		t.Fatal(d, err)
	}
}
