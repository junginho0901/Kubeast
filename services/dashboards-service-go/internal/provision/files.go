package provision

// The reading of the folders. A file is input nobody vouched for: it is opened under its folder only, must be a regular
// file, and is never read past the size of a save.

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

const (
	suffix = ".dashboard.json"
	// maxEntries is the most a folder may hold before its source is not read; maxFiles the dashboard files of one
	// source, in the order of its ConfigMaps and then by name.
	maxEntries = 1000
	maxFiles   = 200
	maxBytes   = limits.DefaultMaxBody
)

var (
	errNotRegular = errors.New("not a regular file")
	errTooLarge   = fmt.Errorf("larger than %d bytes", maxBytes)
	// ErrTooMany is the failure of a file past the files a source may hold.
	ErrTooMany = fmt.Errorf("past the %d dashboard files of a source", maxFiles)
)

// entry is one dashboard file of a source; past is set for those past maxFiles, which are not read.
type entry struct {
	configMap, name string
	past            bool
}

// list is the dashboard files of the source whose folders are under dir, and how many other files they hold. Names
// that start with a dot are the kubelet's own (..data and the folders it swaps) and are not looked at.
func list(dir string, s Source) (files []entry, ignored int, err error) {
	for _, cm := range s.ConfigMaps {
		names, err := folder(filepath.Join(dir, s.Name, cm))
		if err != nil {
			return nil, 0, fmt.Errorf("ConfigMap %s: %w", cm, err)
		}
		for _, name := range names {
			switch {
			case strings.HasPrefix(name, "."):
			case !strings.HasSuffix(name, suffix):
				ignored++
			default:
				files = append(files, entry{configMap: cm, name: name, past: len(files) >= maxFiles})
			}
		}
	}
	return files, ignored, nil
}

// folder is the names of the folder's entries, sorted; one level, never what a folder in it holds.
func folder(path string) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, unnamed(err)
	}
	defer func() { _ = f.Close() }()
	entries, err := f.ReadDir(maxEntries + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, unnamed(err)
	}
	if len(entries) > maxEntries {
		return nil, fmt.Errorf("more than %d entries", maxEntries)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	slices.Sort(names)
	return names, nil
}

// root is what reading a file asks of an *os.Root.
type root interface {
	Stat(name string) (fs.FileInfo, error)
	OpenFile(name string, flag int, perm fs.FileMode) (*os.File, error)
}

// read is the file name of the folder at path. A link that leaves the folder is not followed; a file that is not there
// (the kubelet is swapping the folder) is a failure as any other.
func read(path, name string) ([]byte, error) {
	r, err := os.OpenRoot(path)
	if err != nil {
		return nil, unnamed(err)
	}
	defer func() { _ = r.Close() }()
	return readIn(r, name)
}

func readIn(r root, name string) ([]byte, error) {
	// asked before the open: an open of a pipe waits for its writer, and a large file is not opened at all
	info, err := r.Stat(name)
	if err != nil {
		return nil, unnamed(err)
	}
	if !info.Mode().IsRegular() {
		return nil, errNotRegular
	}
	if info.Size() > maxBytes {
		return nil, errTooLarge
	}
	// O_NONBLOCK: a pipe put there since does not hold the scan
	f, err := r.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, unnamed(err)
	}
	defer func() { _ = f.Close() }()
	if info, err = f.Stat(); err != nil {
		return nil, unnamed(err)
	}
	if !info.Mode().IsRegular() {
		return nil, errNotRegular
	}
	// the file may have grown since it was asked its size
	b, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, unnamed(err)
	}
	if len(b) > maxBytes {
		return nil, errTooLarge
	}
	return b, nil
}

// unnamed is a file system's error without the path it names.
func unnamed(err error) error {
	var path *fs.PathError
	if errors.As(err, &path) {
		return path.Err
	}
	return err
}
