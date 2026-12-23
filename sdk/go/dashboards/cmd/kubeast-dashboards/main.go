// Command kubeast-dashboards keeps Kubeast dashboards as files: pull writes them, push saves them back, validate
// asks the service whether a file would be saved. The files are the dashboard documents as JSON, so they sit in Git
// and the pull request shows the change.
//
//	kubeast-dashboards pull [-o dir] <id>...
//	kubeast-dashboards push [-visibility private|shared] [-m message] <file>...
//	kubeast-dashboards validate <file>...
//
// The server is KUBEAST_URL (or -url) and the key KUBEAST_API_KEY. The key is read from the environment only, so it
// is not left in a shell history. A write needs resource.dashboard.write on the dashboard's cluster, as it does in
// the console.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/junginho0901/kubeast/sdk/go/dashboards"
)

func main() {
	os.Exit(run(context.Background(), os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

const usage = `usage:
  kubeast-dashboards pull [-url URL] [-o dir] <id>...
  kubeast-dashboards push [-url URL] [-visibility private|shared] [-m message] <file>...
  kubeast-dashboards validate [-url URL] <file>...
environment: KUBEAST_URL, KUBEAST_API_KEY
`

func run(ctx context.Context, args []string, env func(string) string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return 2
	}
	cmd, rest := args[0], args[1:]
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	url := fs.String("url", env("KUBEAST_URL"), "the server's address")
	out := fs.String("o", ".", "pull: the directory the files go to")
	visibility := fs.String("visibility", "", "push: private or shared (an update keeps its own when empty)")
	message := fs.String("m", "", "push: the version's message")
	switch cmd {
	case "pull", "push", "validate":
	default:
		fmt.Fprintf(stderr, "unknown command %q\n%s", cmd, usage)
		return 2
	}
	if err := fs.Parse(rest); err != nil {
		return 2
	}
	if fs.NArg() == 0 {
		fmt.Fprint(stderr, usage)
		return 2
	}
	if *url == "" || env("KUBEAST_API_KEY") == "" {
		fmt.Fprintln(stderr, "set KUBEAST_URL (or -url) and KUBEAST_API_KEY")
		return 2
	}
	c := &dashboards.Client{BaseURL: *url, APIKey: env("KUBEAST_API_KEY")}
	failed := false
	for _, arg := range fs.Args() {
		var err error
		switch cmd {
		case "pull":
			err = pull(ctx, c, arg, *out, stdout)
		case "push":
			err = push(ctx, c, arg, dashboards.SaveOptions{Visibility: *visibility, Message: *message}, stdout)
		case "validate":
			err = validate(ctx, c, arg, stdout)
		}
		if err != nil {
			fmt.Fprintf(stderr, "%s: %v\n", arg, err)
			failed = true
		}
	}
	if failed {
		return 1
	}
	return 0
}

func pull(ctx context.Context, c *dashboards.Client, id, dir string, stdout io.Writer) error {
	e, err := c.Get(ctx, id)
	if err != nil {
		return err
	}
	meta, err := dashboards.MetadataOf(e.Dashboard)
	if err != nil {
		return err
	}
	file, err := dashboards.FileForm(e.Dashboard)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, dashboards.FileName(meta))
	if err := os.WriteFile(path, file, 0o644); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "%s: version %d, %s\n", path, meta.Version, e.Visibility)
	return nil
}

func push(ctx context.Context, c *dashboards.Client, path string, opt dashboards.SaveOptions, stdout io.Writer) error {
	doc, err := readDocument(path)
	if err != nil {
		return err
	}
	e, err := c.Save(ctx, doc, opt)
	if err != nil {
		var se *dashboards.Error
		if errors.As(err, &se) && se.Conflict() {
			return fmt.Errorf("%w\n  pull it again and carry your change over", err)
		}
		return err
	}
	meta, _ := dashboards.MetadataOf(e.Dashboard)
	fmt.Fprintf(stdout, "%s: saved as version %d\n", path, meta.Version)
	return nil
}

func validate(ctx context.Context, c *dashboards.Client, path string, stdout io.Writer) error {
	doc, err := readDocument(path)
	if err != nil {
		return err
	}
	v, err := c.Validate(ctx, doc)
	if err != nil {
		return err
	}
	if v.Valid {
		fmt.Fprintf(stdout, "%s: valid\n", path)
		return nil
	}
	msg := "not valid"
	for _, p := range v.Problems {
		path := p.Path
		if path == "" {
			path = "-"
		}
		msg += fmt.Sprintf("\n  %s: %s", path, p.Message)
	}
	return errors.New(msg)
}

// readDocument reads a file, refusing one past the service's size before it is read whole.
func readDocument(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, dashboards.MaxDocumentBytes*2+1))
	if err != nil {
		return nil, err
	}
	return b, nil
}
